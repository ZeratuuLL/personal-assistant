"""Production journal reconstruction against the real snapshot/capture store."""
import copy
import json
import shutil
import unittest
import uuid
from pathlib import Path

from packages.agent.context import NativeHistoryUnavailable, history_evidence
from packages.agent.runtimes.base import NativeServices
from packages.agent.runtimes.native_journal import NativeJournal, PROVIDER, RUNTIME, WIRE_FORMAT
from packages.agent.store import Store
from packages.domain_api import generate, invoke

ROOT=Path(__file__).resolve().parents[3]/".dev"/"native-journal-tests"
OPAQUE={"type":"thinking","thinking":"/Users/example/inert","signature":"synthetic-signature+/="}
CALL={"type":"tool_call","call_id":"host-1","name":"weather","arguments":{"operation":"search","query":"Seattle","country":"US"}}
BINDING="native-account-v1:sha256:"+"a"*64
RESULT={"type":"tool_result","call_id":"host-1","result":{"status":"ok","literal":"cwd=literal"},"outcome":"completed"}


class NativeJournalTests(unittest.TestCase):
    def setUp(self):
        self.root=ROOT/uuid.uuid4().hex
        self.store=Store(self.root)
        self.addCleanup(shutil.rmtree,self.root)
        self.cid=self.store.create(RUNTIME,"model","high")["id"]
        self.turn=1
        self.user_text=getattr(self,"user_text","First /Users/example/user")
        self.store.append(self.cid,1,"user",text=self.user_text,next_actor="agent")
        self.store.append(self.cid,1,"launch",runtime=RUNTIME,model="model",effort="high")
        self.finishes=[]
        self.services=NativeServices(invocation_env={"PA_INVOCATION_ADDRESS":"127.0.0.1:1","PA_INVOCATION_TOKEN":"fixture","PA_INVOCATION_SCOPE":"{}"},
            refresh_snapshot=self.snapshot,inspect_snapshot=self.snapshot,append_segment=self.append_segment,
            import_public_history=lambda **k:None,attest_history=lambda **k:None,
            finish_capture=lambda **k:self.finishes.append(k))

    def snapshot(self,*,provider,wire_format):
        return self.store.snapshot(self.cid,provider=provider,runtime=RUNTIME,wire_format=wire_format,through_turn=self.turn-1)

    def append_segment(self,**fields):
        return self.store.append_private_segment(self.cid,self.turn,runtime=RUNTIME,**fields)["seq"]

    def native(self,text,model="model"):
        return {"model":model,"system":[{"type":"text","text":"native machine context"}],
                "tools":[],"metadata":{"user_id":"native-machine-metadata"},
                "messages":[{"role":"user","content":text},{"role":"system","content":"native cwd"}],
                "max_tokens":2048,"stream":True}

    def receipt(self,journal,text=None):
        return {"binding":journal.input_binding,"count":1,"origin":{"kind":"sdk"},
                "text":journal.user_text if text is None else text,"forbidden":[]}

    def assemble(self,journal,body):
        result=journal.assemble(body,input_receipt=self.receipt(journal),account_binding=BINDING)
        journal.admit_request(self.snapshot(provider=PROVIDER,wire_format=WIRE_FORMAT).digest)
        return result

    def response(self,content,reason):
        return {"id":"response-"+uuid.uuid4().hex,"type":"message","role":"assistant","model":"model",
                "content":content,"stop_reason":reason,"stop_sequence":None,"usage":{"input_tokens":1,"output_tokens":1}}

    def complete_first_turn(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,policy="owned policy",context_update="UTC first")
        first=self.assemble(journal,self.native("First /Users/example/user"))
        output=[copy.deepcopy(OPAQUE),{"type":"tool_use","id":"host-1","name":"weather","input":CALL["arguments"]}]
        journal.capture(self.response(output,"tool_use"))
        self.store.append(self.cid,1,"tool_call",**{k:v for k,v in CALL.items() if k!="type"})
        self.store.append(self.cid,1,"tool_result",**{k:v for k,v in RESULT.items() if k!="type"})
        second=self.assemble(journal,self.native("First /Users/example/user"))
        journal.capture(self.response([{"type":"text","text":"Done."}],"end_turn"))
        journal.finish(complete=True)
        saved=self.store.records(self.cid)
        fields={"status":"completed","next_actor":"user","reply":"Done.\n\n",
                "history":[CALL,RESULT,{"type":"assistant","text":"Done.\n\n"}]}
        provisional={"seq":saved[-1]["seq"]+1,"turn":1,"type":"end",**fields}
        fields["history_evidence"]=history_evidence([*saved,provisional],turn=1,source_id="fixture-complete",
            complete=True,segment_sequences=journal.sequences)
        self.store.append(self.cid,1,"end",**fields)
        return first,second,journal

    def next_turn(self,text="Second user"):
        self.turn=2
        self.store.append(self.cid,2,"user",text=text,next_actor="agent")
        self.store.append(self.cid,2,"launch",runtime=RUNTIME,model="model",effort="high")

    def test_restores_exact_opaque_prefix_after_restart_and_appends_context_once(self):
        first,second,old=self.complete_first_turn()
        self.next_turn()
        resumed=NativeJournal(self.services,selected_model="model",turn=2,policy="new policy must not replace old",context_update="UTC second")
        body=self.assemble(resumed,self.native("Second user"))
        self.assertEqual(body["system"],first["system"])
        self.assertEqual(body["tools"],first["tools"])
        self.assertEqual(body["messages"][:len(second["messages"])],second["messages"])
        self.assertEqual(body["messages"][2]["content"][0],OPAQUE)
        self.assertEqual(body["messages"][-2:],[{"role":"user","content":"Second user"},{"role":"system","content":"UTC second"}])
        self.assertNotIn("metadata",body)
        self.assertEqual([u["turn"] for u in resumed.updates],[1,2])
        self.assertEqual([r["call_id"] for r in self.store.records(self.cid) if r["type"]=="tool_call"],["host-1"])

    def test_current_call_result_is_inert_exact_and_not_duplicated(self):
        first,second,journal=self.complete_first_turn()
        self.assertEqual(second["messages"][2]["content"][1]["id"],"host-1")
        result=second["messages"][3]["content"]
        self.assertEqual(len(result),1)
        self.assertEqual({k:v for k,v in result[0].items() if k!="content"},{"type":"tool_result","tool_use_id":"host-1","is_error":False})
        self.assertEqual(json.loads(result[0]["content"]),RESULT["result"])
        self.assertEqual(self.finishes[0]["segment_sequences"],tuple(journal.sequences))

    def test_different_model_omits_optional_opaque_without_claiming_compatibility(self):
        self.complete_first_turn();self.next_turn()
        journal=NativeJournal(self.services,selected_model="other-model",turn=2,policy="policy",context_update="UTC second")
        body=self.assemble(journal,self.native("Second user",model="other-model"))
        self.assertFalse(any(b.get("type")=="thinking" for m in body["messages"] if isinstance(m["content"],list) for b in m["content"]))
        self.assertTrue(any(r.get("capture",{}).get("source_response",{}).get("content",[{}])[0].get("type")=="thinking" for r in self.store.records(self.cid)))

    def test_current_input_mismatch_stops_before_capture(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,policy="policy",context_update="UTC first")
        with self.assertRaises(NativeHistoryUnavailable):
            journal.assemble(self.native("different current input"),
                input_receipt=self.receipt(journal,"different current input"))
        self.assertEqual(journal.sequences,[])

    def test_unknown_native_catalog_outside_tools_is_not_forwarded(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,policy="policy",context_update="UTC first")
        body=self.native("First /Users/example/user");body["additional_tools"]=[{"name":"exec"}]
        with self.assertRaises(NativeHistoryUnavailable):
            self.assemble(journal,body)

    def test_user_text_equal_to_owned_update_keeps_explicit_positions(self):
        self.complete_first_turn();self.next_turn("UTC second")
        journal=NativeJournal(self.services,selected_model="model",turn=2,policy="policy",context_update="UTC second")
        body=self.assemble(journal,self.native("UTC second"))
        self.assertEqual(body["messages"][-2:],[{"role":"user","content":"UTC second"},{"role":"system","content":"UTC second"}])
        self.assertEqual(journal.bindings[-1]["update_message_index"],journal.bindings[-1]["user_message_index"]+1)

    def test_missing_result_acknowledgment_prevents_next_model_request(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,policy="policy",context_update="UTC first")
        self.assemble(journal,self.native("First /Users/example/user"))
        journal.capture(self.response([{"type":"tool_use","id":"host-1","name":"weather","input":CALL["arguments"]}],"tool_use"))
        self.store.append(self.cid,1,"tool_call",**{k:v for k,v in CALL.items() if k!="type"})
        with self.assertRaises(NativeHistoryUnavailable):
            self.assemble(journal,self.native("First /Users/example/user"))

    def test_admitted_response_capture_survives_stop_but_next_request_is_refused(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,policy="policy",context_update="UTC first")
        self.assemble(journal,self.native("First /Users/example/user"))
        from unittest.mock import patch
        with patch.object(NativeJournal,"_snapshot",side_effect=NativeHistoryUnavailable):
            journal.capture(self.response([{"type":"text","text":"Admitted before Stop."}],"end_turn"))
            with self.assertRaises(NativeHistoryUnavailable):
                journal.admit_request("previous receipt")
            journal.finish(complete=True)
        self.assertEqual(self.finishes[-1]["through_seq"],self.store.records(self.cid)[-1]["seq"])
        saved=[r for r in self.store.records(self.cid) if r.get("capture")]
        self.assertEqual(len(saved),1)
        self.assertEqual(saved[0]["capture"]["source_response"]["content"],
                         [{"type":"text","text":"Admitted before Stop."}])

    def test_unknown_cross_launch_account_omits_optional_source_but_retains_public(self):
        self.complete_first_turn();self.next_turn()
        journal=NativeJournal(self.services,selected_model="model",turn=2,policy="policy",context_update="UTC second")
        body=journal.assemble(self.native("Second user"),input_receipt=self.receipt(journal))
        blocks=[b for m in body["messages"] if isinstance(m["content"],list) for b in m["content"]]
        self.assertFalse(any(b.get("type")=="thinking" for b in blocks))
        self.assertEqual([b["id"] for b in blocks if b.get("type")=="tool_use"],["host-1"])
        self.assertEqual([b["tool_use_id"] for b in blocks if b.get("type")=="tool_result"],["host-1"])

    def test_changed_captured_prefix_or_public_projection_refuses_without_store_changes(self):
        from packages.agent.runtimes.base import NativeCapture
        self.complete_first_turn();self.next_turn()
        before=copy.deepcopy(self.store.records(self.cid))
        for defect in ("prefix","public","output","duplicate_id"):
            with self.subTest(defect=defect):
                journal=NativeJournal(self.services,selected_model="model",turn=2,policy="policy",context_update="UTC second")
                segment,capture=journal.captures[-1]
                segment=copy.deepcopy(segment)
                saved=capture.to_dict()
                if defect=="prefix":
                    saved["projected_prefix"]["system"]=[{"type":"text","text":"changed bootstrap"}]
                elif defect=="public":
                    segment["response"]["public"]=[{"type":"assistant","text":"changed public\n\n"}]
                elif defect=="output":
                    segment["response"]["output"]=[{"type":"text","text":"changed output"}]
                else:
                    segment["response"]["output"]=[{"type":"tool_use","id":"host-1",
                        "name":"weather","input":CALL["arguments"]}]
                    segment["response"]["public"]=[copy.deepcopy(CALL)]
                journal.captures[-1]=(segment,NativeCapture.from_dict(saved))
                with self.assertRaises(NativeHistoryUnavailable):
                    self.assemble(journal,self.native("Second user"))
                self.assertEqual(journal.sequences,[])
                self.assertEqual(self.store.records(self.cid),before)

    def test_omitted_optional_capture_has_no_invented_continuation(self):
        from unittest.mock import patch
        from packages.agent.api import wire
        self.complete_first_turn();self.next_turn()
        journal=NativeJournal(self.services,selected_model="model",turn=2,policy="policy",context_update="UTC second")
        saved=[capture.payload for _,capture in journal.captures]
        with patch.object(wire,"initial_native_anthropic",wraps=wire.initial_native_anthropic) as restore:
            body=journal.assemble(self.native("Second user"),input_receipt=self.receipt(journal))
        self.assertIsNone(restore.call_args.args[1])
        self.assertEqual(restore.call_args.kwargs["target"]["protocol"],"anthropic-native-v1")
        self.assertEqual(restore.call_args.kwargs["owned_context_updates"],[{"turn":1,"text":"UTC first"}])
        self.assertEqual([capture.payload for _,capture in journal.captures],saved)
        self.assertEqual(body["messages"][-1],{"role":"system","content":"UTC second"})

    def test_required_incompatible_opaque_refuses_before_reconstruction(self):
        from unittest.mock import patch
        from packages.agent.api import wire
        self.complete_first_turn();self.next_turn()
        journal=NativeJournal(self.services,selected_model="model",turn=2,policy="policy",context_update="UTC second")
        # Retain only the source whose response is still in a tool-use phase.
        journal.captures=journal.captures[:1]
        with patch.object(wire,"initial_native_anthropic") as restore:
            with self.assertRaises(NativeHistoryUnavailable):
                journal.assemble(self.native("Second user"),input_receipt=self.receipt(journal))
        restore.assert_not_called()
        self.assertEqual(journal.sequences,[])

    def test_all_retained_opaque_stays_account_bound_across_plain_or_unknown_intermediary(self):
        for intermediary in (BINDING,None):
            with self.subTest(intermediary=intermediary):
                # Independent conversation state for each account observation.
                case=NativeJournalTests()
                case.setUp()
                try:
                    journal=NativeJournal(case.services,selected_model="model",turn=1,
                        policy="owned policy",context_update="UTC first")
                    def assemble(binding):
                        body=journal.assemble(case.native(case.user_text),
                            input_receipt=case.receipt(journal),account_binding=binding)
                        journal.admit_request(case.snapshot(provider=PROVIDER,wire_format=WIRE_FORMAT).digest)
                        return body
                    for index,binding in enumerate((BINDING,intermediary),1):
                        assemble(binding)
                        call_id="tool-"+str(index)
                        blocks=([copy.deepcopy(OPAQUE)] if index==1 else [])+[
                            {"type":"tool_use","id":call_id,"name":"weather","input":CALL["arguments"]}]
                        journal.capture(case.response(blocks,"tool_use"))
                        case.store.append(case.cid,1,"tool_call",call_id=call_id,name="weather",arguments=CALL["arguments"])
                        case.store.append(case.cid,1,"tool_result",call_id=call_id,result={"status":"ok"},outcome="completed")
                    saved=copy.deepcopy(case.store.records(case.cid))
                    with self.assertRaises(NativeHistoryUnavailable):
                        assemble("native-account-v1:sha256:"+"b"*64)
                    self.assertEqual(case.store.records(case.cid),saved)
                    self.assertEqual(len(journal.sequences),2)
                    body=assemble(BINDING)
                    opaque=[b for m in body["messages"] if isinstance(m["content"],list)
                            for b in m["content"] if b.get("type")=="thinking"]
                    self.assertEqual(opaque,[OPAQUE])
                    captures=[r["capture"] for r in saved if r.get("capture")]
                    self.assertEqual(captures[-1].get("account_binding"),intermediary)
                finally:
                    case.doCleanups()

    def test_first_wire_model_must_equal_selected_model_without_alias_guessing(self):
        from unittest.mock import patch
        from packages.agent.api import wire
        journal=NativeJournal(self.services,selected_model="model",turn=1,
            policy="policy",context_update="UTC first")
        with patch.object(wire,"initial_native_anthropic") as restore:
            with self.assertRaises(NativeHistoryUnavailable):
                self.assemble(journal,self.native(self.user_text,model="other-model"))
        restore.assert_not_called()
        self.assertIsNone(journal.model)
        self.assertEqual(journal.sequences,[])

    def load_skill(self,journal,skill,call_id,*,outcome="completed"):
        arguments={"name":skill}
        journal.capture(self.response([{"type":"tool_use","id":call_id,
            "name":"expand_skill_details","input":arguments}],"tool_use"))
        self.store.append(self.cid,self.turn,"tool_call",call_id=call_id,
            name="expand_skill_details",arguments=arguments)
        result=invoke.Registry().begin("expand_skill_details",arguments).wait()
        self.store.append(self.cid,self.turn,"tool_result",call_id=call_id,result=result,outcome=outcome)
        return self.assemble(journal,self.native(self.user_text))

    def loaded_turn(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,
            policy="owned policy",context_update="UTC first")
        first=self.assemble(journal,self.native(self.user_text))
        second=self.load_skill(journal,"weather","load-weather")
        third=self.load_skill(journal,"place-info","load-place")
        journal.capture(self.response([copy.deepcopy(OPAQUE),{"type":"text","text":"Loaded."}],"end_turn"))
        journal.finish(complete=True)
        saved=self.store.records(self.cid)
        history=[{k:v for k,v in record.items() if k not in ("seq","turn")}
                 for record in saved if record["type"] in ("tool_call","tool_result")]
        history.append({"type":"assistant","text":"Loaded.\n\n"})
        fields={"status":"completed","next_actor":"user","reply":"Loaded.\n\n","history":history}
        provisional={"seq":saved[-1]["seq"]+1,"turn":1,"type":"end",**fields}
        fields["history_evidence"]=history_evidence([*saved,provisional],turn=1,
            source_id="loaded-complete",complete=True,segment_sequences=journal.sequences)
        self.store.append(self.cid,1,"end",**fields)
        return first,second,third

    def test_visible_definitions_grow_in_turn_and_captures_keep_original_lists(self):
        first,second,third=self.loaded_turn()
        self.assertEqual([t["name"] for t in first["tools"]],["expand_skill_details"])
        self.assertEqual([t["name"] for t in second["tools"]],["expand_skill_details","weather"])
        self.assertEqual([t["name"] for t in third["tools"]],["expand_skill_details","map","weather"])
        weather=next(t for t in generate.tools_document()["tools"] if t["name"]=="weather")
        self.assertEqual(second["tools"][1],{**weather,"strict":False})
        self.assertEqual(third["tools"][2],second["tools"][1])
        captures=[r["capture"]["projected_prefix"] for r in self.store.records(self.cid) if r.get("capture")]
        self.assertEqual(captures,[{k:body[k] for k in ("system","tools","messages")} for body in (first,second,third)])
        self.assertEqual(third["messages"][:len(second["messages"])],second["messages"])

    def test_completed_loads_survive_restart_without_rewriting_capture_or_opaque(self):
        _,_,last=self.loaded_turn()
        saved=copy.deepcopy(self.store.records(self.cid))
        self.next_turn()
        journal=NativeJournal(self.services,selected_model="model",turn=2,
            policy="new policy cannot replace original",context_update="UTC second")
        body=self.assemble(journal,self.native("Second user"))
        self.assertEqual(body["tools"],last["tools"])
        self.assertEqual(body["messages"][:len(last["messages"])],last["messages"])
        self.assertEqual(body["messages"][len(last["messages"])]["content"][0],OPAQUE)
        self.assertEqual(self.store.records(self.cid)[:len(saved)],saved)

    def test_failed_load_does_not_disclose_and_other_conversation_starts_empty(self):
        journal=NativeJournal(self.services,selected_model="model",turn=1,policy="policy",context_update="UTC first")
        self.assemble(journal,self.native(self.user_text))
        body=self.load_skill(journal,"weather","failed-load",outcome="failed")
        self.assertEqual([t["name"] for t in body["tools"]],["expand_skill_details"])
        case=NativeJournalTests();case.setUp()
        try:
            other=NativeJournal(case.services,selected_model="model",turn=1,policy="policy",context_update="UTC first")
            fresh=case.assemble(other,case.native(case.user_text))
            self.assertEqual([t["name"] for t in fresh["tools"]],["expand_skill_details"])
        finally:
            case.doCleanups()

    def test_each_historical_catalog_is_validated_against_its_own_prefix(self):
        from packages.agent.runtimes.base import NativeCapture
        self.loaded_turn();self.next_turn()
        before=copy.deepcopy(self.store.records(self.cid))
        for defect in ("premature","missing","schema"):
            with self.subTest(defect=defect):
                journal=NativeJournal(self.services,selected_model="model",turn=2,
                    policy="policy",context_update="UTC second")
                index=0 if defect=="premature" else 1
                segment,capture=journal.captures[index]
                saved=capture.to_dict()
                tools=saved["projected_prefix"]["tools"]
                if defect=="premature":tools.extend(copy.deepcopy(journal.captures[1][1].projected_prefix["tools"][1:]))
                elif defect=="missing":tools.pop()
                else:tools[1]["input_schema"]={"type":"object"}
                journal.captures[index]=(segment,NativeCapture.from_dict(saved))
                with self.assertRaises(NativeHistoryUnavailable):
                    self.assemble(journal,self.native("Second user"))
                self.assertEqual(journal.sequences,[])
                self.assertEqual(self.store.records(self.cid),before)


if __name__=="__main__":
    unittest.main()
