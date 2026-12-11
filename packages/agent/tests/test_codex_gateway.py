"""Separate-origin consumer evidence for the production Codex gateway."""
import copy
import gzip
import http.client
import http.server
import json
import threading
import time
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

from packages.agent.runtimes.base import NativeServices, TurnContext
from packages.agent.runtimes.codex_gateway import CodexGateway, CodexResponseStream, MODEL_HEADER
from packages.agent.runtimes.native_protocol import NativeProtocolError
from packages.agent.tests import test_codex_journal as fixture
from packages.domain_api import invocation_channel, invoke, dispatch


def frame(kind, **fields):
    return ('event: '+kind+'\ndata: '+json.dumps({'type':kind,**fields})+'\n\n').encode()


def events(output, identity='response', model='model'):
    result = fixture.response(output,identity)
    result['model']=model
    parts = [frame('response.created',response={**result,'status':'in_progress','output':[]})]
    for index,item in enumerate(output):
        start = {**item,'status':'in_progress'}
        if item['type']=='function_call':start['arguments']=''
        if item['type']=='message':start['content']=[]
        parts.append(frame('response.output_item.added',output_index=index,item=start))
        if item['type']=='function_call':
            parts.append(frame('response.function_call_arguments.delta',output_index=index,item_id=item['id'],delta=item['arguments']))
        if item['type']=='message':
            for ci,block in enumerate(item['content']):
                parts.append(frame('response.content_part.added',output_index=index,item_id=item['id'],content_index=ci,part={**block,'text':''}))
                parts.append(frame('response.output_text.delta',output_index=index,item_id=item['id'],content_index=ci,delta=block['text']))
                parts.append(frame('response.content_part.done',output_index=index,item_id=item['id'],content_index=ci,part=block))
        parts.append(frame('response.output_item.done',output_index=index,item=item))
    parts.append(frame('response.completed',response=result))
    return parts


def message(text='Done.'):
    return {'type':'message','id':'message-done','status':'completed','role':'assistant',
            'content':[{'type':'output_text','text':text,'annotations':[]}]}


class CodexGatewayTests(unittest.TestCase):
    snapshot = fixture.CodexJournalTests.snapshot
    append_segment = fixture.CodexJournalTests.append_segment
    native = fixture.CodexJournalTests.native
    journal = fixture.CodexJournalTests.journal
    effect = fixture.CodexJournalTests.effect
    complete_turn = fixture.CodexJournalTests.complete_turn
    next_turn = fixture.CodexJournalTests.next_turn

    def setUp(self):
        fixture.CodexJournalTests.setUp(self)
        owner = self
        self.seen, self.effects = [], []
        self.output = [fixture.OPAQUE,fixture.call()]
        self.outputs = None
        self.status = 200
        self.streaming = False
        self.gzip_response = False
        self.release = threading.Event()
        class Origin(http.server.BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_POST(self):
                body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                owner.seen.append({'path':self.path,'body':body,
                    'dummy_auth_matches':self.headers.get('Authorization')==getattr(owner,'expected_auth','synthetic-consumer-auth'),
                    'private_header_absent':MODEL_HEADER not in self.headers})
                output=owner.output if owner.outputs is None else owner.outputs[len(owner.seen)-1]
                parts=events(output,'response-'+str(len(owner.seen)),model=getattr(owner,'response_model','model'))
                self.send_response(owner.status);self.send_header('Content-Type','text/event-stream')
                if owner.gzip_response:self.send_header('Content-Encoding','gzip')
                self.end_headers()
                try:
                    if owner.gzip_response:
                        encoded=gzip.compress(b''.join(parts))
                        self.wfile.write(encoded[:-8]);self.wfile.flush()
                        owner.release.wait(5)
                        self.wfile.write(encoded[-8:]);self.wfile.flush()
                        return
                    if owner.streaming:
                        for part in parts[:-2]:self.wfile.write(part);self.wfile.flush()
                        owner.release.wait(5)
                        parts=parts[-2:]
                    self.wfile.write(b''.join(parts));self.wfile.flush()
                except OSError:pass
        self.origin_server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Origin)
        self.origin='http://127.0.0.1:'+str(self.origin_server.server_port)+'/v1'
        threading.Thread(target=self.origin_server.serve_forever,daemon=True).start()
        self.addCleanup(self.origin_server.server_close);self.addCleanup(self.origin_server.shutdown)
        self.addCleanup(self.release.set)
        self.make_gateway()

    def make_gateway(self):
        owner=self
        class Ledger:
            def __init__(self):self.rows={}
            def lookup(self,identity):return self.rows.get(identity)
            def commit(self,record):
                self.rows[record['execution_id']]=copy.deepcopy(record)
                fields={'call_id':record['binding']['host_call_id']}
                if record['phase']=='begin':owner.store.append(owner.cid,owner.turn,'tool_call',**fields,name=record['name'],arguments=record['arguments'])
                else:owner.store.append(owner.cid,owner.turn,'tool_result',**fields,result=record['result'],outcome=record['outcome'])
        self.authority=invocation_channel.Authority(scope=self.scope,registry=invoke.Registry(),ledger=Ledger())
        self.channel=invocation_channel.Server(self.authority,'synthetic-channel');self.addCleanup(self.channel.close)
        self.services=NativeServices(invocation_env={'PA_INVOCATION_ADDRESS':self.channel.address,
            'PA_INVOCATION_TOKEN':'synthetic-channel','PA_INVOCATION_SCOPE':json.dumps(self.scope)},
            refresh_snapshot=self.snapshot,inspect_snapshot=self.snapshot,append_segment=self.append_segment,
            import_public_history=lambda **k:None,attest_history=lambda **k:None,finish_capture=lambda **k:self.finishes.append(k))
        context=TurnContext(self.cid,self.turn,self.root,self.root/'private','sink','token',native_services=self.services)
        self.gateway=CodexGateway(context,routes={'chatgpt':self.origin,'api':self.origin},selected_model='model',policy='Owned policy',
            context_update='UTC '+str(self.turn))
        self.addCleanup(self.gateway.close)
        self.gateway.bind('chatgpt',fixture.ACCOUNT)
        self.gateway.journal.bind_input(thread={'id':'thread','turns':[]},text=self.gateway.journal.user)
        self.gateway.journal.bind_turn('thread','native-turn-'+str(self.turn))

    def request(self,raw=None,*,authorized=True,read=True):
        endpoint=urlsplit(self.gateway.address)
        connection=http.client.HTTPConnection(endpoint.hostname,endpoint.port,timeout=3)
        headers={'Content-Type':'application/json','Authorization':'synthetic-consumer-auth'}
        if authorized:headers[MODEL_HEADER]=self.gateway._token
        connection.request('POST','/v1/responses',body=json.dumps(self.native(self.gateway.journal) if raw is None else raw),headers=headers)
        reply=connection.getresponse()
        if not read:return connection,reply
        result=reply.status,reply.read();connection.close();return result

    def params(self,item):
        return {'threadId':'thread','turnId':'native-turn-'+str(self.turn),'callId':item['call_id'],
                'tool':item['name'],'namespace':None,'arguments':json.loads(item['arguments'])}

    def counter(self,*args,**kwargs):
        records=self.store.records(self.cid)
        captures=[r for r in records if r.get('capture')]
        call=next(r for r in reversed(records) if r['type']=='tool_call')
        self.assertLess(captures[-1]['seq'],call['seq'])
        self.effects.append(call['call_id'])
        return Mock(wait=lambda:{'status':'completed','exit_code':0,'output':{'fixture':'counter-only'},'stderr':''})

    def test_preload_call_is_captured_and_acknowledged_before_exactly_one_effect(self):
        self.assertEqual(self.request()[0],200)
        self.assertEqual(self.effects,[])
        with patch.object(dispatch.execute,'start',side_effect=self.counter):
            first=self.gateway.invoke(self.params(fixture.call()))
            self.assertEqual(self.gateway.invoke(self.params(fixture.call())),first)
        self.assertTrue(first['success']);self.assertEqual(self.effects,['call-1'])
        self.assertEqual([t['name'] for t in self.seen[0]['body']['tools']],['expand_skill_details'])
        for row in self.store.records(self.cid):self.assertNotIn('synthetic-consumer-auth',json.dumps(row))
        for file in self.gateway._fragments.iterdir():self.assertNotIn(b'synthetic-consumer-auth',file.read_bytes())
        self.assertTrue(self.seen[0]['dummy_auth_matches']);self.assertTrue(self.seen[0]['private_header_absent'])

    def test_final_consumer_sees_full_prior_history_clock_opaque_and_cumulative_tools(self):
        self.gateway.close();self.channel.close()
        _,old,_=self.complete_turn();self.next_turn();self.make_gateway()
        load=fixture.call('expand_skill_details','current-load',{'name':'weather'})
        self.output=[load];self.assertEqual(self.request()[0],200)
        self.gateway.invoke(self.params(load))
        weather=fixture.call(identity='current-weather');self.output=[fixture.OPAQUE,weather]
        self.assertEqual(self.request()[0],200)
        with patch.object(dispatch.execute,'start',side_effect=self.counter):self.gateway.invoke(self.params(weather))
        self.output=[message()];self.assertEqual(self.request()[0],200)
        bodies=[r['body'] for r in self.seen]
        self.assertEqual([[t['name'] for t in b['tools']] for b in bodies],
            [['expand_skill_details'],['expand_skill_details','weather'],['expand_skill_details','weather']])
        for body in bodies:
            self.assertEqual(body['input'][:len(old['input'])],old['input'])
            self.assertEqual(sum(i=={'role':'user','content':'Second user'} for i in body['input']),1)
            at=body['input'].index({'role':'user','content':'Second user'})
            self.assertEqual(body['input'][at+1],{'role':'developer','content':'UTC 2'})
            self.assertEqual(sum(i=={'role':'developer','content':'UTC 2'} for i in body['input']),1)
        self.assertIn(fixture.OPAQUE,bodies[-1]['input'])
        self.assertEqual(self.effects,['current-weather'])
        self.assertEqual((self.gateway.originated_requests,self.gateway.forwarded_requests),(3,3))
        records=[r for r in self.store.records(self.cid) if r.get('capture') and r['turn']==2]
        captures=[r['capture'] for r in records if r['segment']['complete']]
        receipts=[r for r in records if not r['segment']['complete']]
        self.assertEqual(len(receipts),3)
        self.assertTrue(all(r['capture']['source_response']['type']=='codex_request_admission' for r in receipts))
        self.assertEqual([r['capture']['projected_prefix'] for r in receipts],
            [{k:b[k] for k in ('instructions','tools','input')} for b in bodies])
        self.assertEqual([c['projected_prefix'] for c in captures],
            [{k:b[k] for k in ('instructions','tools','input')} for b in bodies])

    def test_missing_route_authorization_has_no_origin_or_effect(self):
        self.assertEqual(self.request(authorized=False)[0],403)
        self.assertEqual(self.seen,[]);self.assertEqual(self.effects,[])

    def test_split_gzip_trailer_does_not_release_call_before_integrity_check(self):
        self.gzip_response=True
        connection,reply=self.request(read=False)
        received=[]
        reader=threading.Thread(target=lambda:received.append(reply.read()));reader.start()
        deadline=time.monotonic()+2
        while not self.gateway.journal.sequences and time.monotonic()<deadline:time.sleep(.01)
        self.assertEqual(len(self.gateway.journal.sequences),1)
        self.assertTrue(reader.is_alive());self.assertEqual(received,[]);self.assertEqual(self.effects,[])
        self.release.set();reader.join(2);connection.close()
        self.assertFalse(reader.is_alive())
        self.assertIn(b'response.completed',received[0])
        self.assertFalse(self.gateway.failed)

    def test_changed_typed_identity_namespace_or_scope_cannot_invoke(self):
        self.request()
        for field,value in (('callId','invented'),('tool','exec'),('namespace','functions'),('threadId','foreign'),('turnId','other')):
            params=self.params(fixture.call());params[field]=value
            with self.subTest(field=field),self.assertRaises(NativeProtocolError):self.gateway.invoke(params)
        self.assertEqual(self.effects,[])

    def test_unknown_later_user_and_missing_outcome_fail_closed(self):
        self.request();raw=self.native(self.gateway.journal)
        raw['input'].append({'role':'user','content':'unknown late input'})
        self.assertEqual(self.request(raw)[0],403)
        self.assertEqual(len(self.seen),1);self.assertEqual(self.effects,[])

    def test_post_success_admission_loss_does_not_forward_or_execute_again(self):
        self.output=[fixture.call('expand_skill_details','load',{'name':'weather'})]
        self.assertEqual(self.request()[0],200)
        self.gateway.invoke(self.params(self.output[0]))
        self.gateway.stop_admission()
        self.assertEqual(self.request()[0],403)
        self.assertEqual(len(self.seen),1);self.assertEqual(self.effects,[])
        with self.assertRaises(NativeProtocolError):self.gateway.invoke(self.params(self.output[0]))

    def test_origin_route_loss_has_no_fallback_or_effect(self):
        self.origin_server.shutdown();self.origin_server.server_close()
        self.assertEqual(self.request()[0],403)
        self.assertEqual(self.gateway.forwarded_requests,0)
        self.assertEqual(self.gateway.journal.sequences,[])
        self.assertEqual(self.seen,[]);self.assertEqual(self.effects,[])

    def test_text_streams_before_capture_and_stop_closes_listener_without_reply_completion(self):
        self.output=[message('early text')];self.streaming=True
        connection,reply=self.request(read=False)
        try:
            data=b''
            while b'early text' not in data:data+=reply.read1(4096)
            self.assertEqual(self.gateway.journal.sequences,[])
            start=time.monotonic();self.gateway.close()
            self.assertLess(time.monotonic()-start,2)
            self.assertFalse(self.gateway._thread.is_alive())
            self.assertFalse(any(r['type']=='end' for r in self.store.records(self.cid)))
        finally:connection.close();self.release.set()


class CodexGateTests(unittest.TestCase):
    def test_nonfinite_tool_arguments_never_reach_capture_or_execution(self):
        captures=[];calls=[]
        item={**fixture.call(),'arguments':'{"number":NaN}'}
        gate=CodexResponseStream({'weather'},'model',captures.append,calls.extend)
        with self.assertRaises(NativeProtocolError):gate.feed(b''.join(events([item])))
        self.assertEqual(captures,[]);self.assertEqual(calls,[])

    def test_twelve_forbidden_execution_forms_never_release_or_capture(self):
        valid=fixture.call()
        cases=[{**valid,'name':name} for name in ('exec','wait','spawn_agent','functions.exec','mcp__pa__weather')]
        cases += [{**valid,'namespace':ns} for ns in ('functions','collaboration')]
        cases += [{**valid,'type':kind} for kind in ('custom_tool_call','local_shell_call','computer_call','web_search_call','code_interpreter_call')]
        for item in cases:
            captures=[];calls=[];gate=CodexResponseStream({'weather'},'model',captures.append,calls.extend)
            with self.subTest(item=item),self.assertRaises(NativeProtocolError):gate.feed(b''.join(events([item])))
            self.assertEqual(captures,[]);self.assertEqual(calls,[])

    def test_capture_failure_and_duplicate_identity_keep_calls_inert(self):
        for broken in ('capture','duplicate'):
            calls=[]
            def fail(_):raise NativeProtocolError()
            gate=CodexResponseStream({'weather'},'model',fail if broken=='capture' else lambda _:None,calls.extend,
                fail if broken=='duplicate' else lambda _:None)
            with self.assertRaises(NativeProtocolError):gate.feed(b''.join(events([fixture.call()])))
            self.assertEqual(calls,[])


if __name__=='__main__':unittest.main()
