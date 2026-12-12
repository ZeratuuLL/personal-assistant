"""Real gateway, capture store and acknowledged invocation channel; loopback only."""
import copy
import gzip
import hashlib
from dataclasses import replace
import http.client
import http.server
import json
import threading
import time
import unittest
import zlib

import httpx
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

from packages.agent.runtimes.base import NativeServices, TurnContext
from packages.agent.runtimes.native_gateway import NativeGateway
from packages.agent.tests import test_native_journal as journal_fixture
from packages.agent.tests.test_native_protocol import events, frame
from packages.domain_api import invocation_channel, invoke, dispatch


class GatewayTests(unittest.TestCase):
    snapshot = journal_fixture.NativeJournalTests.snapshot
    append_segment = journal_fixture.NativeJournalTests.append_segment
    def native(self,text,model="model"):
        body=journal_fixture.NativeJournalTests.native(self,text,model)
        body.pop("metadata")  # Absent attribution, not the journal fixture's malformed string.
        return body

    def setUp(self):
        journal_fixture.NativeJournalTests.setUp(self)
        owner = self
        self.executions = []
        class Registry(invoke.Registry):
            def begin(self, name, arguments, *args, **kwargs):
                if name == invoke.EXPAND_SKILL_DETAILS:
                    return super().begin(name, arguments, *args, **kwargs)
                owner.executions.append((name,copy.deepcopy(arguments)))
                return dispatch.Dispatched("fixture-trace",settled={"status":"ok","literal":arguments.get("query")})
        self.registry = Registry()
        class Ledger:
            def __init__(self):
                self.records = {}
            def lookup(self,identity):
                return self.records.get(identity)
            def commit(self,record):
                self.records[record["execution_id"]] = copy.deepcopy(record)
                if record["phase"] == "begin":
                    owner.store.append(owner.cid,owner.turn,"tool_call",call_id=record["binding"]["host_call_id"],
                                       name=record["name"],arguments=record["arguments"])
                else:
                    owner.store.append(owner.cid,owner.turn,"tool_result",call_id=record["binding"]["host_call_id"],
                                       result=record["result"],outcome=record["outcome"])
        self.cid = self.store.create(journal_fixture.RUNTIME,"model","high")["id"]
        self.scope = {"conversation_id":self.cid,"turn":1,"launch_id":"fixture-launch"}
        self.store.append(self.cid,1,"user",text=self.user_text,next_actor="agent")
        self.store.append(self.cid,1,"launch",runtime=journal_fixture.RUNTIME,model="model",effort="high",
            launch_id=self.scope["launch_id"],invocation_scope=self.scope,
            native_pair={"provider":journal_fixture.PROVIDER,"wire_format":journal_fixture.WIRE_FORMAT})
        authority=invocation_channel.Authority(scope=self.scope,registry=self.registry,ledger=Ledger())
        self.invocations=invocation_channel.Server(authority,"fixture-channel-token")
        self.addCleanup(self.invocations.close)
        self.services=NativeServices(invocation_env={
            "PA_INVOCATION_ADDRESS":self.invocations.address,"PA_INVOCATION_TOKEN":"fixture-channel-token",
            "PA_INVOCATION_SCOPE":json.dumps(self.scope)},refresh_snapshot=self.snapshot,inspect_snapshot=self.snapshot,
            append_segment=self.append_segment,import_public_history=lambda **k:None,
            attest_history=lambda **k:None,finish_capture=lambda **k:self.finishes.append(k))
        self.payload=b"".join(events())
        self.upstream_status=200
        self.upstream_headers={}
        self.upstream_content_type="text/event-stream"
        self.seen=[]
        self.seen_raw=[]
        self.release=threading.Event()
        self.streaming=False
        class Upstream(http.server.BaseHTTPRequestHandler):
            def log_message(self,*args):
                pass
            def do_POST(self):
                raw=self.rfile.read(int(self.headers["Content-Length"]))
                owner.seen_raw.append(raw)
                body=json.loads(raw)
                owner.seen.append((self.path,body,self.headers.get("Authorization")))
                self.send_response(owner.upstream_status)
                self.send_header("Content-Type",owner.upstream_content_type)
                for key,value in owner.upstream_headers.items():
                    self.send_header(key,value)
                if owner.upstream_status==302:
                    self.send_header("Location","http://127.0.0.1:1/forbidden")
                self.end_headers()
                try:
                    if owner.streaming:
                        prefix=frame("message_start",message={"id":"m","type":"message","role":"assistant","model":"model","content":[],"usage":{},"stop_reason":None})
                        prefix+=frame("content_block_start",index=0,content_block={"type":"text","text":""})
                        prefix+=frame("content_block_delta",index=0,delta={"type":"text_delta","text":"early"})
                        prefix=getattr(owner,"partial_prefix",prefix)
                        self.wfile.write(prefix);self.wfile.flush()
                        owner.release.wait(5)
                        self.wfile.write(frame("content_block_stop",index=0)+frame("message_delta",delta={"stop_reason":"end_turn","stop_sequence":None})+frame("message_stop"))
                    elif owner.upstream_headers.get("Transfer-Encoding")=="chunked":
                        self.wfile.write(f"{len(owner.payload):x}\r\n".encode()+owner.payload+b"\r\n0\r\n\r\n")
                    else:
                        self.wfile.write(owner.payload)
                except OSError:
                    pass
        self.upstream=http.server.ThreadingHTTPServer(("127.0.0.1",0),Upstream)
        self.server_thread=threading.Thread(target=self.upstream.serve_forever,daemon=True)
        self.server_thread.start()
        self.addCleanup(self.upstream.server_close)
        self.addCleanup(self.upstream.shutdown)
        self.addCleanup(self.release.set)
        context=TurnContext(self.cid,1,self.root,self.root/"private","sink","sink-token",native_services=self.services)
        self.gateway=NativeGateway(context,expected_model="model",upstream="http://127.0.0.1:"+str(self.upstream.server_port),
                                   policy="owned policy",context_update="UTC first",registry=self.registry)
        self.addCleanup(self.gateway.close)

    def request(self,path,body,*,authorized=False,read=True,headers=None):
        endpoint=urlsplit(self.gateway.address)
        connection=http.client.HTTPConnection(endpoint.hostname,endpoint.port,timeout=3)
        data=body if isinstance(body,bytes) else json.dumps(body).encode()
        supplied={"content-type":"application/json",**(headers or {})}
        if authorized:
            supplied["x-pa-bridge"]=self.gateway._token
        connection.request("POST",path,body=data,headers=supplied)
        response=connection.getresponse()
        if not read:
            return connection,response
        status,payload=response.status,response.read()
        connection.close()
        return status,payload

    def source(self):
        return {"compose":True,"context":True,"input":{
            "binding":self.gateway.journal.input_binding,"count":1,"origin":{"kind":"sdk"},
            "text":self.gateway.journal.user_text,"forbidden":[]}}

    def assembled(self):
        status,payload=self.request("/assemble",{"source":self.source(),
                         "raw":self.native("First /Users/example/user")},authorized=True)
        self.assertEqual(status,200)
        return json.loads(payload)["body"].encode()

    def attributed_assembled(self):
        # Preserve whitespace and an unknown inner field, not a guessed keyset.
        self.attribution=json.dumps({"account_uuid":"11111111-1111-4111-8111-111111111111",
                                     "opaque_extension":"attribution-only-canary"},indent=2)
        native=self.native(self.gateway.journal.user_text)
        native["metadata"]={"user_id":self.attribution}
        status,payload=self.request("/assemble",{"source":self.source(),"raw":native},authorized=True)
        self.assertEqual(status,200)
        return json.loads(payload)["body"].encode()

    def assert_attribution_not_persisted(self):
        self.assertNotIn("attribution-only-canary",json.dumps(self.store.records(self.cid)))
        for path in self.root.rglob("*"):
            if path.is_file():
                self.assertNotIn(b"attribution-only-canary",path.read_bytes())
        self.assertNotIn("metadata",self.gateway.journal.body)

    def test_attribution_reaches_final_guard_and_consumer_after_canonical_admission(self):
        canonical=self.attributed_assembled()
        receipt=next(iter(self.gateway._receipts.values()))
        observed=[]
        forward=self.gateway._forward
        def final_guard(handler,raw):
            self.assertIsNotNone(self.gateway.journal.admission)
            self.assertEqual(self.gateway.journal.admitted_generations,1)
            self.assertEqual(self.gateway._receipts,{})
            self.assertEqual(hashlib.sha256(raw).hexdigest(),receipt.wire_digest)
            body=json.loads(raw)
            self.assertEqual(body.pop("metadata"),{"user_id":self.attribution})
            self.assertEqual(body,json.loads(canonical))
            self.assert_attribution_not_persisted()
            observed.append(raw)
            return forward(handler,raw)
        with patch.object(self.gateway,"_forward",final_guard):
            self.assertEqual(self.request("/v1/messages?beta=true",canonical,
                             headers={"Authorization":"synthetic-auth"})[0],200)
        self.assertEqual(self.seen_raw,observed)
        self.assertEqual(self.seen[0][2],"synthetic-auth")
        self.assertEqual(self.executions,[])
        self.assertEqual(self.request("/v1/messages?beta=true",canonical)[0],403)
        self.assertEqual(len(self.seen),1)
        self.assert_attribution_not_persisted()

    def test_invalid_or_unbound_attribution_never_creates_a_receipt(self):
        account={"account_uuid":"11111111-1111-4111-8111-111111111111"}
        invalid=[None,{}, {"user_id":None},{"user_id":""},{"user_id":"x"*513},
                 {"user_id":"not json"},{"user_id":json.dumps({})},
                 {"user_id":json.dumps({"account_uuid":"00000000-0000-0000-0000-000000000000"})},
                 {"user_id":json.dumps(account),"extra":"not allowed"}]
        for metadata in invalid:
            with self.subTest(metadata=metadata):
                native=self.native(self.gateway.journal.user_text);native["metadata"]=metadata
                self.assertEqual(self.request("/assemble",{"source":self.source(),"raw":native},authorized=True)[0],403)
                self.assertEqual(self.gateway._receipts,{})
                self.assertIsNone(self.gateway.journal.body)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.executions,[])

    def test_opaque_attribution_accepts_exact_documented_length_limit(self):
        user_id=json.dumps({"account_uuid":"11111111-1111-4111-8111-111111111111"})
        user_id += " "*(512-len(user_id))
        native=self.native(self.gateway.journal.user_text);native["metadata"]={"user_id":user_id}
        status,payload=self.request("/assemble",{"source":self.source(),"raw":native},authorized=True)
        self.assertEqual(status,200)
        self.assertEqual(self.request("/v1/messages",json.loads(payload)["body"].encode())[0],200)
        self.assertEqual(self.seen[0][1]["metadata"],{"user_id":user_id})

    def test_client_cannot_inject_or_replace_attribution_on_canonical_post(self):
        canonical=self.attributed_assembled()
        changed=json.loads(canonical);changed["metadata"]={"user_id":self.attribution}
        self.assertEqual(self.request("/v1/messages",changed)[0],403)
        self.assertEqual(self.seen,[])

    def test_mutated_same_account_attribution_fails_wire_commitment(self):
        canonical=self.attributed_assembled()
        key=hashlib.sha256(canonical).hexdigest();receipt=self.gateway._receipts[key]
        self.gateway._receipts[key]=replace(receipt,user_id=receipt.user_id+" ")
        self.assertEqual(self.request("/v1/messages",canonical)[0],403)
        self.assertEqual(self.seen,[])
        self.assert_attribution_not_persisted()

    def test_stale_foreign_launch_receipt_is_refused_before_admission(self):
        canonical=self.attributed_assembled()
        key=hashlib.sha256(canonical).hexdigest();receipt=self.gateway._receipts[key]
        scope=json.loads(receipt.scope);scope["launch_id"]="another-launch"
        self.gateway._receipts[key]=replace(receipt,scope=json.dumps(scope).encode())
        self.assertEqual(self.request("/v1/messages",canonical)[0],403)
        self.assertEqual(self.gateway.journal.admitted_generations,0)
        self.assertEqual(self.seen,[])

    def test_changed_origin_receipt_is_refused_before_admission(self):
        canonical=self.attributed_assembled()
        key=hashlib.sha256(canonical).hexdigest();receipt=self.gateway._receipts[key]
        self.gateway._receipts[key]=replace(receipt,origin="http://127.0.0.1:1")
        self.assertEqual(self.request("/v1/messages",canonical)[0],403)
        self.assertEqual(self.gateway.journal.admitted_generations,0)
        self.assertEqual(self.seen,[])

    def test_mismatched_account_receipt_is_refused_before_admission(self):
        canonical=self.attributed_assembled()
        key=hashlib.sha256(canonical).hexdigest();receipt=self.gateway._receipts[key]
        self.gateway._receipts[key]=replace(receipt,account="native-account-v1:sha256:"+"a"*64)
        self.assertEqual(self.request("/v1/messages",canonical)[0],403)
        self.assertEqual(self.gateway.journal.admitted_generations,0)
        self.assertEqual(self.seen,[])

    def test_stop_during_admission_prevents_final_body_forwarding(self):
        canonical=self.attributed_assembled()
        entered,release=threading.Event(),threading.Event()
        admit=self.gateway.journal.admit_generation
        def paused_admission(*args):
            admit(*args)
            entered.set()
            if not release.wait(3):raise RuntimeError("fixture admission was not released")
        outcomes=[]
        def request():
            try:outcomes.append(self.request("/v1/messages",canonical)[0])
            except (OSError,http.client.HTTPException):outcomes.append("closed")
        with patch.object(self.gateway.journal,"admit_generation",paused_admission):
            worker=threading.Thread(target=request)
            closer=threading.Thread(target=self.gateway.close)
            worker.start()
            try:
                self.assertTrue(entered.wait(2))
                self.store.append(self.cid,1,"stop",status="cancelled")
                closer.start()
                self.assertTrue(self.gateway._closed_event.wait(2))
            finally:
                release.set()
                worker.join(3)
                if closer.ident is not None:closer.join(3)
        self.assertFalse(worker.is_alive())
        self.assertFalse(closer.is_alive())
        self.assertIn(outcomes,[['closed'],[403]])
        self.assertEqual(self.seen,[])
        self.assertEqual(self.executions,[])
        self.assertEqual(self.gateway._receipts,{})
        self.assert_attribution_not_persisted()

    def test_close_releases_unsent_attribution(self):
        self.attributed_assembled()
        self.assertTrue(self.gateway._receipts)
        self.gateway.close()
        self.assertEqual(self.gateway._receipts,{})
        self.assertEqual(self.seen,[])
        self.assert_attribution_not_persisted()

    def error_response(self,encoding,*,auto_decode):
        expected={"type":"error","error":{"type":"rate_limit_error","message":"Synthetic limit — retry later."}}
        plain=json.dumps(expected,ensure_ascii=False).encode()
        self.upstream_status=429
        self.upstream_content_type="application/json"
        self.payload={None:lambda x:x,"gzip":gzip.compress,"deflate":zlib.compress}[encoding](plain)
        self.upstream_headers={"Connection":"close","x-pa-bridge":"private-error-canary"}
        if encoding is not None:
            # Mixed case tests HTTP header-name handling, not just one spelling.
            self.upstream_headers["cOnTeNt-EnCoDiNg"]=encoding
            self.upstream_headers["Transfer-Encoding"]="chunked"
        else:
            self.upstream_headers["Content-Length"]=str(len(self.payload))
        body=self.assembled()
        if auto_decode:
            with httpx.Client(trust_env=False,timeout=3) as client:
                response=client.post(self.gateway.address+"/v1/messages?beta=true",content=body,
                                     headers={"Content-Type":"application/json","Authorization":"synthetic-auth"})
            self.assertEqual(response.status_code,429)
            self.assertEqual(response.json(),expected)
            self.assertEqual(response.content,plain)
            headers=response.headers
            self.assertEqual(headers.get_list("content-length"),[str(len(self.payload))])
        else:
            connection,response=self.request("/v1/messages?beta=true",body,read=False,
                                              headers={"Authorization":"synthetic-auth"})
            try:
                self.assertEqual(response.status,429)
                self.assertEqual(response.read(),self.payload)
                self.assertEqual(response.headers.get_all("Content-Length"),[str(len(self.payload))])
                headers=response.headers
            finally:
                connection.close()
        self.assertEqual(headers.get("Content-Encoding"),encoding)
        self.assertEqual(headers.get("Content-Type"),"application/json")
        for name in ("Transfer-Encoding","Connection","x-pa-bridge"):
            self.assertIsNone(headers.get(name))
        self.gateway.close()
        self.assertTrue(self.gateway.failed)
        self.assertEqual(self.seen,[("/v1/messages?beta=true",json.loads(body),"synthetic-auth")])
        self.assertEqual(self.executions,[])
        self.assertFalse(any(r["segment"]["complete"] for r in self.store.records(self.cid)
                             if r["type"]=="private_segment"))
        self.assertEqual(list(self.gateway._fragments.iterdir()),[])
        self.assertFalse(self.finishes[-1]["complete"])

    def test_uncompressed_error_wire_bytes_and_headers(self):
        self.error_response(None,auto_decode=False)

    def test_gzip_error_wire_bytes_and_headers(self):
        self.error_response("gzip",auto_decode=False)

    def test_deflate_error_wire_bytes_and_headers(self):
        self.error_response("deflate",auto_decode=False)

    def test_uncompressed_error_reaches_auto_decoding_http_client(self):
        self.error_response(None,auto_decode=True)

    def test_gzip_error_reaches_auto_decoding_http_client(self):
        self.error_response("gzip",auto_decode=True)

    def test_deflate_error_reaches_auto_decoding_http_client(self):
        self.error_response("deflate",auto_decode=True)

    def test_valid_preload_call_is_captured_then_executed_through_shared_channel_once(self):
        body=self.assembled()
        status,payload=self.request("/v1/messages",body,headers={"Authorization":"synthetic-auth"})
        self.assertEqual(status,200)
        self.assertIn(b"mcp__pa_native__weather",payload)
        self.assertEqual(self.executions,[])
        segments = [r for r in self.store.records(self.cid) if r["type"]=="private_segment"]
        self.assertEqual(len([r for r in segments if r["segment"]["complete"]]),1)
        self.assertEqual(len([r for r in segments if r["capture"]["source_response"].get("type")=="native_request_admission"]),1)
        call={"call_id":"host-call","name":"weather","arguments":{"operation":"search","query":"/Users/example/literal"}}
        for _ in range(2):
            status,result=self.request("/invoke",call,authorized=True)
            self.assertEqual(status,200)
            self.assertEqual(json.loads(json.loads(result)["result"])["literal"],"/Users/example/literal")
        self.assertEqual(len(self.executions),1)
        self.assertEqual(self.seen[0][2],"synthetic-auth")
        self.assertEqual([t["name"] for t in self.seen[0][1]["tools"]],["expand_skill_details"])
        self.assertNotIn("metadata",self.seen[0][1])
        for path in self.gateway._fragments.iterdir():
            self.assertNotIn(b"synthetic-auth",path.read_bytes())

    def test_forced_hidden_builtin_never_reaches_sdk_or_execution_channel(self):
        self.payload=b"".join(events("Bash"))
        status,payload=self.request("/v1/messages",self.assembled())
        self.assertEqual(status,200)
        self.assertNotIn(b"Bash",payload)
        status,_=self.request("/invoke",{"call_id":"host-call","name":"Bash","arguments":{}},authorized=True)
        self.assertEqual(status,403)
        self.assertEqual(self.executions,[])
        self.assertEqual(self.gateway.journal.sequences,[])

    def tool_round(self,name,arguments,call_id):
        parts=events(name,call_id)
        parts[2]=frame("content_block_delta",index=0,
            delta={"type":"input_json_delta","partial_json":json.dumps(arguments)})
        self.payload=b"".join(parts)
        status,payload=self.request("/v1/messages",self.assembled())
        self.assertEqual(status,200)
        self.assertIn(self.gateway.names.wire(name).encode(),payload)
        return {"call_id":call_id,"name":name,"arguments":arguments}

    def test_real_registry_preload_call_has_durable_capture_and_ack_before_one_effect(self):
        self.invocations.authority.registry=invoke.Registry()
        arguments={"operation":"search","query":"Seattle","country":"US"}
        call=self.tool_round("weather",arguments,"registered-before-load")
        self.assertEqual([t["name"] for t in self.seen[-1][1]["tools"]],["expand_skill_details"])
        def start(*args,**kwargs):
            records=self.store.records(self.cid)
            self.assertEqual(len([r for r in records if r.get("capture") and r["segment"]["complete"]]),1)
            self.assertEqual(len([r for r in records if r.get("capture",{}).get("source_response",{}).get("type")=="native_request_admission"]),1)
            self.assertEqual([r["call_id"] for r in records if r["type"]=="tool_call"],[call["call_id"]])
            self.assertFalse(any(r["type"]=="tool_result" for r in records))
            return Mock(wait=lambda:{"status":"completed","exit_code":0,
                "output":{"fixture":"counter-only"},"stderr":""})
        with patch.object(dispatch.execute,"start",side_effect=start) as effects:
            first=self.request("/invoke",call,authorized=True)
            duplicate=self.request("/invoke",call,authorized=True)
        self.assertEqual(first,duplicate)
        self.assertEqual(first[0],200)
        self.assertEqual(json.loads(json.loads(first[1])["result"]),
            {"status":"ok","data":{"fixture":"counter-only"}})
        self.assertEqual(effects.call_count,1)
        results=[r for r in self.store.records(self.cid) if r["type"]=="tool_result"]
        self.assertEqual([(r["call_id"],r["outcome"]) for r in results],[(call["call_id"],"completed")])

    def test_acknowledged_loads_change_next_wire_catalog_cumulatively(self):
        self.invocations.authority.registry=invoke.Registry()
        for skill,expected in (("weather",["expand_skill_details"]),
                ("place-info",["expand_skill_details","weather"])):
            call=self.tool_round("expand_skill_details",{"name":skill},"load-"+skill)
            self.assertEqual([t["name"] for t in self.seen[-1][1]["tools"]],expected)
            status,payload=self.request("/invoke",call,authorized=True)
            self.assertEqual(status,200)
            self.assertEqual(json.loads(payload)["result"],invoke.expand_skill_details({"name":skill}))
        body=json.loads(self.assembled())
        self.assertEqual([t["name"] for t in body["tools"]],["expand_skill_details","map","weather"])
        self.assertTrue(all(t["input_schema"]["properties"] for t in body["tools"]))
        captures=[r["capture"]["projected_prefix"]["tools"] for r in self.store.records(self.cid) if r.get("capture") and r["segment"]["complete"]]
        self.assertEqual([[t["name"] for t in tools] for tools in captures],
            [["expand_skill_details"],["expand_skill_details","weather"]])
        self.assertFalse(any(t["name"].startswith("mcp__pa__") for t in body["tools"]))
        self.assertEqual(self.executions,[])

    def test_standalone_namespace_cannot_reach_the_app_effect_channel(self):
        self.payload=b"".join(events("mcp__pa__weather"))
        _,payload=self.request("/v1/messages",self.assembled())
        self.assertNotIn(b"tool_use",payload)
        status,_=self.request("/invoke",{"call_id":"host-call","name":"mcp__pa__weather",
            "arguments":{"operation":"search","query":"Seattle","country":"US"}},authorized=True)
        self.assertEqual(status,403)
        self.assertEqual(self.executions,[])
        self.assertEqual(self.gateway.journal.sequences,[])

    def test_missing_wrong_and_consumed_receipts_have_no_upstream(self):
        body=self.assembled()
        changed=json.loads(body);changed["model"]="changed"
        self.assertEqual(self.request("/v1/messages",changed)[0],403)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.request("/v1/messages",body)[0],200)
        self.assertEqual(self.request("/v1/messages",body)[0],403)
        self.assertEqual(len(self.seen),1)

    def test_second_assembly_cannot_replace_an_outstanding_admission(self):
        original=self.assembled()
        status,_=self.request("/assemble",{"source":self.source(),
            "raw":self.native("First /Users/example/user",model="other-model")},authorized=True)
        self.assertEqual(status,403)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.request("/v1/messages",original)[0],200)
        self.assertEqual(self.seen[0][1]["model"],"model")
        record=[r for r in self.store.records(self.cid) if r.get("capture")][0]
        self.assertEqual(record["capture"]["model"],"model")

    def test_invalid_typed_input_provenance_never_forwards_or_executes(self):
        variants=[("count",0),("count",2),("count",True),("text","changed"),
                  ("origin",{"kind":"composer"}),("binding",{"launch":"foreign","user":{}}),
                  ("forbidden",["command"]),("forbidden",["isMeta"]),
                  ("forbidden",["attachments"]),("forbidden",["turnId"]),("missing",None)]
        for field,value in variants:
            # Each defect starts with a fresh bound journal so a previous
            # invalidation cannot accidentally make a later assertion pass.
            self.gateway.journal=journal_fixture.NativeJournal(self.services,expected_model="model",turn=1,
                policy="owned policy",context_update="UTC first",names=self.gateway.names)
            original=self.source()
            source=copy.deepcopy(original)
            if field=="missing":source["input"]=None
            else:source["input"][field]=value
            with self.subTest(field=field,value=value):
                self.assertEqual(self.request("/assemble",{"source":source,
                    "raw":self.native(self.gateway.journal.user_text)},authorized=True)[0],403)
                self.assertEqual(self.request("/assemble",{"source":original,
                    "raw":self.native(self.gateway.journal.user_text)},authorized=True)[0],403)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.executions,[])

    def test_native_added_blocks_do_not_replace_typed_user_input(self):
        raw=self.native(self.gateway.journal.user_text)
        raw["messages"][0]["content"]=[{"type":"text","text":"unowned native attachment"},
            {"type":"text","text":self.gateway.journal.user_text}]
        status,payload=self.request("/assemble",{"source":self.source(),"raw":raw},authorized=True)
        self.assertEqual(status,200)
        body=json.loads(json.loads(payload)["body"])
        self.assertEqual(body["messages"][0],{"role":"user","content":self.gateway.journal.user_text})
        self.assertEqual(sum(m.get("content")==self.gateway.journal.user_text for m in body["messages"]),1)

    def test_unacknowledged_or_changed_call_identity_never_executes(self):
        call={"call_id":"invented","name":"weather","arguments":{"operation":"search"}}
        self.assertEqual(self.request("/invoke",call,authorized=True)[0],403)
        self.assertEqual(self.request("/invoke",call)[0],403)
        self.assertEqual(self.executions,[])

    def test_incomplete_tool_response_cannot_execute(self):
        self.payload=b"".join(events()[:-1])
        status,payload=self.request("/v1/messages",self.assembled())
        self.assertNotIn(b"tool_use",payload)
        self.assertEqual(self.gateway.journal.sequences,[])
        self.assertEqual(self.gateway._pending,{})
        self.assertEqual(self.executions,[])

    def test_redirect_is_not_followed(self):
        self.upstream_status=302
        self.assertEqual(self.request("/v1/messages",self.assembled())[0],403)
        self.assertEqual(len(self.seen),1)
        self.assertEqual(self.executions,[])

    def test_text_arrives_before_upstream_completion_and_capture(self):
        self.streaming=True
        connection,response=self.request("/v1/messages",self.assembled(),read=False)
        try:
            received=b""
            while b"early" not in received:
                received+=response.read1(4096)
            self.assertFalse(self.release.is_set())
            self.assertEqual(self.gateway.journal.sequences,[])
            self.release.set()
            response.read()
        finally:
            self.release.set();connection.close()
        self.assertEqual(len(self.gateway.journal.sequences),1)

    def test_changed_current_facts_invalidate_assembled_receipt(self):
        body=self.assembled()
        self.store.append(self.cid,1,"tool_call",call_id="late-source",name="weather",arguments={"operation":"search"})
        self.assertEqual(self.request("/v1/messages",body)[0],403)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.executions,[])

    def test_stop_while_forwarding_closes_promptly_without_capture_or_late_effect(self):
        self.streaming=True
        connection,response=self.request("/v1/messages",self.assembled(),read=False)
        received=b""
        while b"early" not in received:
            received+=response.read1(4096)
        started=time.monotonic()
        try:
            self.gateway.close()
            self.assertLess(time.monotonic()-started,2)
        finally:
            self.release.set()
            response.close()
            connection.close()
        self.assertEqual(self.gateway.journal.sequences,[])
        self.assertEqual(self.executions,[])
        self.assertFalse(self.finishes[0]["complete"])

    def test_close_is_idempotent_and_prevents_late_effect(self):
        self.gateway.close()
        self.gateway.close()
        self.assertEqual(len(self.finishes),1)
        self.assertFalse(self.finishes[0]["complete"])
        self.assertEqual(self.executions,[])

    def test_close_during_connection_setup_is_bounded_and_never_sends_later(self):
        self._assert_close_while_connecting()

    def test_cancel_next_connection_preserves_prior_capture_and_latest_result_fence(self):
        self.assertEqual(self.request("/v1/messages",self.assembled())[0],200)
        self.assertEqual(self.request("/invoke",{"call_id":"host-call","name":"weather",
            "arguments":{"operation":"search","query":"/Users/example/literal"}},authorized=True)[0],200)
        self._assert_close_while_connecting()

    def _assert_close_while_connecting(self):
        from unittest.mock import patch
        prior_seen=copy.deepcopy(self.seen)
        prior_executions=copy.deepcopy(self.executions)
        prior_sequences=list(self.gateway.journal.sequences)
        entered,release,closed=threading.Event(),threading.Event(),threading.Event()
        original=http.client.HTTPConnection.connect
        def connect(connection):
            if connection.port==self.upstream.server_port:
                entered.set()
                if not release.wait(8):
                    raise OSError("fixture connect not released")
            return original(connection)
        body=self.assembled()
        results=[]
        def request():
            try:results.append(self.request("/v1/messages",body))
            except OSError:pass
        def close():
            try:self.gateway.close()
            finally:closed.set()
        with patch.object(http.client.HTTPConnection,"connect",connect):
            requester=threading.Thread(target=request)
            requester.start()
            closer=None
            try:
                self.assertTrue(entered.wait(2))
                closer=threading.Thread(target=close)
                closer.start()
                self.assertTrue(closed.wait(1.5),"close waited for connection establishment")
                self.assertEqual(self.seen,prior_seen)
                self.assertFalse(self.finishes[0]["complete"])
            finally:
                release.set()
                requester.join(2)
                if closer is not None:closer.join(2)
                deadline=time.monotonic()+2
                while self.gateway._connectors and time.monotonic()<deadline:
                    time.sleep(0.01)
            self.assertFalse(requester.is_alive())
            self.assertFalse(self.gateway._connectors)
        self.assertEqual(self.seen,prior_seen,"a late connection sent an upstream request after close")
        self.assertEqual(self.executions,prior_executions)
        self.assertEqual(self.gateway.journal.sequences,prior_sequences)
        receipt=self.gateway.journal.request_admission
        self.assertIsNotNone(receipt)
        self.assertEqual(self.finishes[0]["segment_sequences"],tuple(sorted([receipt["seq"],*prior_sequences])))
        self.assertEqual(self.finishes[0]["through_seq"],self.store.records(self.cid)[-1]["seq"])

    def test_first_wire_model_mismatch_has_zero_upstream_requests(self):
        raw=self.native(self.gateway.journal.user_text,model="other-model")
        status,_=self.request("/assemble",{"source":self.source(),"raw":raw},authorized=True)
        self.assertEqual(status,403)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.executions,[])

    def _receipt_failure_has_no_forward(self, *, race):
        body = self.attributed_assembled()
        original = self.services.append_segment
        def append(**fields):
            sequence = original(**fields)
            if race:
                self.store.append(self.cid, self.turn, 'progress', text='synthetic concurrent row')
                return sequence
            raise OSError('synthetic lost receipt ACK')
        self.gateway.journal.services = NativeServices(invocation_env=self.services.invocation_env,
            refresh_snapshot=self.services.refresh_snapshot, inspect_snapshot=self.services.inspect_snapshot,
            append_segment=append, import_public_history=self.services.import_public_history,
            attest_history=self.services.attest_history, finish_capture=self.services.finish_capture)
        self.assertEqual(self.request('/v1/messages',body)[0],403)
        self.assertEqual(self.seen,[])
        self.assertEqual(self.executions,[])
        self.assertEqual(self.gateway.journal.admitted_generations,0)
        self.assertIsNone(self.gateway.journal.admission)
        self.assert_attribution_not_persisted()
        self.assertEqual(len([r for r in self.store.records(self.cid) if r.get('capture')]),1)

    def test_lost_request_receipt_ack_has_zero_forward_and_effect(self):
        self._receipt_failure_has_no_forward(race=False)

    def test_race_after_request_receipt_has_zero_forward_and_effect(self):
        self._receipt_failure_has_no_forward(race=True)

    def test_connected_peer_that_stops_reading_hits_write_deadline_without_stop(self):
        import socket
        from unittest.mock import patch
        from packages.agent.runtimes import native_gateway
        listener=socket.socket()
        listener.bind(("127.0.0.1",0))
        listener.listen()
        listener.settimeout(2)
        accepted,release,timed_out=threading.Event(),threading.Event(),threading.Event()
        def peer():
            connection=None
            try:
                connection,_=listener.accept()
                connection.setsockopt(socket.SOL_SOCKET,socket.SO_RCVBUF,4096)
                accepted.set()
                release.wait(5)  # Deliberately never consume request bytes.
            finally:
                if connection is not None:connection.close()
        peer_thread=threading.Thread(target=peer)
        peer_thread.start()
        self.gateway.endpoint=urlsplit("http://127.0.0.1:"+str(listener.getsockname()[1]))
        self.gateway.journal.policy="Owned fixture policy "+("x"*(4*1024*1024))
        body=self.assembled()
        connect=self.gateway._connect
        send=self.gateway._send
        def small_buffer(connection):
            connect(connection)
            connection.sock.setsockopt(socket.SOL_SOCKET,socket.SO_SNDBUF,8192)
        def observed_send(connection,data,deadline):
            try:return send(connection,data,deadline)
            except TimeoutError:
                timed_out.set()
                raise
        try:
            with patch.object(native_gateway,"WRITE_TIMEOUT_SECONDS",0.15),patch.object(self.gateway,"_connect",small_buffer),patch.object(self.gateway,"_send",observed_send):
                started=time.monotonic()
                status,_=self.request("/v1/messages",body)
                self.assertEqual(status,403)
                self.assertTrue(accepted.is_set())
                self.assertTrue(timed_out.is_set(),"failure was not the bounded write deadline")
                self.assertLess(time.monotonic()-started,2)
                self.assertFalse(self.gateway._closing,"deadline must work without Stop")
            self.assertTrue(self.gateway.failed)
            self.assertEqual(self.gateway.journal.sequences,[])
            self.assertEqual(self.executions,[])
            self.assertFalse(self.gateway._connections)
        finally:
            release.set()
            peer_thread.join(2)
            listener.close()
        self.assertFalse(peer_thread.is_alive())



if __name__=="__main__":
    unittest.main()
