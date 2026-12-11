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
        journal=NativeJournal(self.services,expected_model="model",turn=1,policy="owned policy",context_update="UTC first")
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
        resumed=NativeJournal(self.services,expected_model="model",turn=2,policy="new policy must not replace old",context_update="UTC second")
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
        journal=NativeJournal(self.services,expected_model="other-model",turn=2,policy="policy",context_update="UTC second")
        body=self.assemble(journal,self.native("Second user",model="other-model"))
        self.assertFalse(any(b.get("type")=="thinking" for m in body["messages"] if isinstance(m["content"],list) for b in m["content"]))
        self.assertTrue(any(r.get("capture",{}).get("source_response",{}).get("content",[{}])[0].get("type")=="thinking" for r in self.store.records(self.cid)))

    def test_current_input_mismatch_stops_before_capture(self):
        journal=NativeJournal(self.services,expected_model="model",turn=1,policy="policy",context_update="UTC first")
        with self.assertRaises(NativeHistoryUnavailable):
            journal.assemble(self.native("different current input"),
                input_receipt=self.receipt(journal,"different current input"))
        self.assertEqual(journal.sequences,[])

    def test_unknown_native_catalog_outside_tools_is_not_forwarded(self):
        journal=NativeJournal(self.services,expected_model="model",turn=1,policy="policy",context_update="UTC first")
        body=self.native("First /Users/example/user");body["additional_tools"]=[{"name":"exec"}]
        with self.assertRaises(NativeHistoryUnavailable):
            self.assemble(journal,body)

    def test_user_text_equal_to_owned_update_keeps_explicit_positions(self):
        self.complete_first_turn();self.next_turn("UTC second")
        journal=NativeJournal(self.services,expected_model="model",turn=2,policy="policy",context_update="UTC second")
        body=self.assemble(journal,self.native("UTC second"))
        self.assertEqual(body["messages"][-2:],[{"role":"user","content":"UTC second"},{"role":"system","content":"UTC second"}])
        self.assertEqual(journal.bindings[-1]["update_message_index"],journal.bindings[-1]["user_message_index"]+1)

    def test_missing_result_acknowledgment_prevents_next_model_request(self):
        journal=NativeJournal(self.services,expected_model="model",turn=1,policy="policy",context_update="UTC first")
        self.assemble(journal,self.native("First /Users/example/user"))
        journal.capture(self.response([{"type":"tool_use","id":"host-1","name":"weather","input":CALL["arguments"]}],"tool_use"))
        self.store.append(self.cid,1,"tool_call",**{k:v for k,v in CALL.items() if k!="type"})
        with self.assertRaises(NativeHistoryUnavailable):
            self.assemble(journal,self.native("First /Users/example/user"))

    def test_admitted_response_capture_survives_stop_but_next_request_is_refused(self):
        journal=NativeJournal(self.services,expected_model="model",turn=1,policy="policy",context_update="UTC first")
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
        journal=NativeJournal(self.services,expected_model="model",turn=2,policy="policy",context_update="UTC second")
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
                journal=NativeJournal(self.services,expected_model="model",turn=2,policy="policy",context_update="UTC second")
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
        journal=NativeJournal(self.services,expected_model="model",turn=2,policy="policy",context_update="UTC second")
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
        journal=NativeJournal(self.services,expected_model="model",turn=2,policy="policy",context_update="UTC second")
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
                    journal=NativeJournal(case.services,expected_model="model",turn=1,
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

    def test_first_wire_model_must_equal_expected_model_without_alias_guessing(self):
        from unittest.mock import patch
        from packages.agent.api import wire
        journal=NativeJournal(self.services,expected_model="model",turn=1,
            policy="policy",context_update="UTC first")
        with patch.object(wire,"initial_native_anthropic") as restore:
            with self.assertRaises(NativeHistoryUnavailable):
                self.assemble(journal,self.native(self.user_text,model="other-model"))
        restore.assert_not_called()
        self.assertIsNone(journal.model)
        self.assertEqual(journal.sequences,[])

    def test_explicit_resolved_wire_is_exact_and_capture_keeps_actual_model(self):
        from unittest.mock import patch
        from packages.agent.api import wire
        resolved = 'resolved-model-20990101'
        journal = NativeJournal(self.services, expected_model=resolved, turn=1,
                                policy='policy', context_update='UTC first')
        for wrong in ('model', 'resolved-model', resolved+'-suffix', 'prefix-'+resolved, 'other-model'):
            with self.subTest(wire=wrong), patch.object(wire, 'initial_native_anthropic') as restore:
                with self.assertRaises(NativeHistoryUnavailable):
                    self.assemble(journal, self.native(self.user_text, model=wrong))
                restore.assert_not_called()
                self.assertIsNone(journal.model)
                self.assertEqual(journal.sequences, [])
        body = self.assemble(journal, self.native(self.user_text, model=resolved))
        self.assertEqual(body['model'], resolved)
        reply = self.response([copy.deepcopy(OPAQUE), {'type':'tool_use','id':'host-1','name':'weather',
                              'input':CALL['arguments']}], 'tool_use')
        reply['model'] = resolved
        journal.capture(reply)
        captured = next(r['capture'] for r in self.store.records(self.cid) if r['type']=='private_segment')
        self.assertEqual((journal.model, captured['model'], captured['source_response']['model']),
                         (resolved, resolved, resolved))
        self.assertEqual(self.store.meta(self.cid)['model'], 'model')

    def test_same_saved_alias_cannot_make_required_opaque_from_old_wire_compatible(self):
        old_wire, new_wire = 'resolved-old', 'resolved-new'
        journal = NativeJournal(self.services, expected_model=old_wire, turn=1,
                                policy='policy', context_update='UTC first')
        self.assemble(journal, self.native(self.user_text, model=old_wire))
        reply = self.response([copy.deepcopy(OPAQUE), {'type':'tool_use','id':'host-1','name':'weather',
                              'input':CALL['arguments']}], 'tool_use')
        reply['model'] = old_wire
        journal.capture(reply)
        self.store.append(self.cid,1,'tool_call',**{k:v for k,v in CALL.items() if k!='type'})
        self.store.append(self.cid,1,'tool_result',**{k:v for k,v in RESULT.items() if k!='type'})
        saved = self.store.records(self.cid)
        fields = {'status':'cancelled','next_actor':'agent'}
        end = {'seq':saved[-1]['seq']+1,'turn':1,'type':'end',**fields}
        fields['history_evidence'] = history_evidence([*saved,end],turn=1,source_id='complete-source',
                                                     complete=True,segment_sequences=journal.sequences)
        self.store.append(self.cid,1,'end',**fields)
        self.next_turn()
        before = self.store.records(self.cid)
        resumed = NativeJournal(self.services, expected_model=new_wire, turn=2,
                                policy='policy', context_update='UTC second')
        with self.assertRaises(NativeHistoryUnavailable):
            self.assemble(resumed, self.native('Second user', model=new_wire))
        self.assertEqual(self.store.records(self.cid), before)
        self.assertEqual(self.store.meta(self.cid)['model'], 'model')
        self.assertEqual(next(r['capture']['model'] for r in before if r['type']=='private_segment'), old_wire)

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
        journal=NativeJournal(self.services,expected_model="model",turn=1,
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
        journal=NativeJournal(self.services,expected_model="model",turn=2,
            policy="new policy cannot replace original",context_update="UTC second")
        body=self.assemble(journal,self.native("Second user"))
        self.assertEqual(body["tools"],last["tools"])
        self.assertEqual(body["messages"][:len(last["messages"])],last["messages"])
        self.assertEqual(body["messages"][len(last["messages"])]["content"][0],OPAQUE)
        self.assertEqual(self.store.records(self.cid)[:len(saved)],saved)

    def test_failed_load_does_not_disclose_and_other_conversation_starts_empty(self):
        journal=NativeJournal(self.services,expected_model="model",turn=1,policy="policy",context_update="UTC first")
        self.assemble(journal,self.native(self.user_text))
        body=self.load_skill(journal,"weather","failed-load",outcome="failed")
        self.assertEqual([t["name"] for t in body["tools"]],["expand_skill_details"])
        case=NativeJournalTests();case.setUp()
        try:
            other=NativeJournal(case.services,expected_model="model",turn=1,policy="policy",context_update="UTC first")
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
                journal=NativeJournal(self.services,expected_model="model",turn=2,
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


class SealedJournalTests(unittest.TestCase):
    """Real Store and runner callbacks, shared by the two native journals."""
    provider, runtime, wire_format = PROVIDER, RUNTIME, WIRE_FORMAT

    def setUp(self):
        from packages.agent.runner import Turns
        from unittest.mock import patch
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create(self.runtime, 'model', 'high')['id']
        self.runner = object.__new__(Turns)
        self.runner.store = self.store
        blocked = patch('packages.domain_api.invoke.Registry.begin', side_effect=AssertionError('must remain inert'))
        self.effects = blocked.start()
        self.addCleanup(blocked.stop)
        self.origin = 'http://127.0.0.1:12345'
        self.account = BINDING

    def begin_turn(self, number):
        from packages.agent.runner import _Turn
        self.turn = _Turn(self.cid, number)
        self.turn.meta = self.store.meta(self.cid)
        self.turn.native_pair = (self.provider, self.wire_format)
        self.turn.launch_acknowledged = True
        self.store.append(self.cid, number, 'user', text='first user' if number == 1 else 'second user')
        self.store.append(self.cid, number, 'launch', runtime=self.runtime, model='model', effort='high',
            launch_id=self.turn.launch_id, invocation_scope=self.turn.invocation_scope,
            native_pair={'provider': self.provider, 'wire_format': self.wire_format})
        self.services = self.runner._native_services(self.turn, {
            'PA_INVOCATION_ADDRESS':'127.0.0.1:1', 'PA_INVOCATION_TOKEN':'fixture',
            'PA_INVOCATION_SCOPE':json.dumps(self.turn.invocation_scope)})

    def journal(self):
        if self.provider == 'anthropic':
            return NativeJournal(self.services, turn=self.turn.number, expected_model='model',
                                 policy='owned policy', context_update='UTC '+str(self.turn.number))
        from packages.agent.runtimes.codex_journal import CodexJournal
        journal = CodexJournal(self.services, turn=self.turn.number, selected_model='model',
            policy='owned policy', context_update='UTC '+str(self.turn.number), scope=self.turn.invocation_scope)
        journal.bind_source(origin=self.origin,account_binding=self.account)
        journal.bind_input(thread={'id':'synthetic-thread','turns':[]}, text=journal.user)
        return journal

    def raw(self, journal):
        if self.provider == 'anthropic':
            return {'model':'model','messages':[], 'tools':[], 'system':'native harness', 'stream':True}
        return {'model':'model','input':[{'role':'user','content':[{'type':'input_text','text':journal.user}]}],
                'tools':[], 'stream':True}

    def assemble(self, journal):
        if self.provider == 'anthropic':
            receipt = {'binding':journal.input_binding,'count':1,'origin':{'kind':'sdk'},
                       'text':journal.user_text,'forbidden':[]}
            body = journal.assemble(self.raw(journal), input_receipt=receipt, account_binding=self.account)
            journal.admit_request(journal._snapshot().digest)
            return body
        body = journal.assemble(self.raw(journal)); journal.admit()
        return body

    def seed(self, *, admitted=False, defect=None, mixed=False, recorded_result=None):
        from packages.agent.runner import _InvocationLedger
        from packages.domain_api.invocation_channel import Authority, binding_for, execution_id
        self.begin_turn(1)
        journal = self.journal(); self.assemble(journal)
        calls = [copy.deepcopy(CALL)]
        if defect == 'typed_args':
            calls[0]['arguments']['country'] = 1
        if mixed:
            calls.append({**copy.deepcopy(CALL), 'call_id':'host-2'})
        if self.provider == 'anthropic':
            output = [copy.deepcopy(OPAQUE), *[{'type':'tool_use','id':c['call_id'],
                       'name':c['name'],'input':c['arguments']} for c in calls]]
            response = {'id':'response','type':'message','role':'assistant','model':'model',
                        'content':output,'stop_reason':'tool_use','stop_sequence':None,'usage':{}}
        else:
            output = [{'type':'reasoning','id':'reasoning-id','summary':[], 'encrypted_content':'inert+/='},
                      *[{'type':'function_call','id':'item-'+c['call_id'],'call_id':c['call_id'],
                         'name':c['name'],'arguments':json.dumps(c['arguments']), 'status':'completed'} for c in calls]]
            response = {'id':'response','object':'response','status':'completed','model':'model','output':output}
        journal.capture(response)
        self.output = copy.deepcopy(output)
        ledger = _InvocationLedger(self.store, self.turn)
        authority = Authority(scope=self.turn.invocation_scope, ledger=ledger)
        certified = authority.seal(.1)
        if admitted or mixed:
            call = calls[-1]
            binding = binding_for(self.turn.invocation_scope, call['call_id'])
            identity = execution_id(binding)
            begin = {'version':1,'phase':'begin','execution_id':identity,'binding':binding,
                     'name':call['name'],'arguments':call['arguments']}
            ledger.commit(begin)
            ledger.commit({**begin,'phase':'result','result':recorded_result,
                           'outcome':'uncertain' if recorded_result is None else 'completed'})
            certified['admitted'] = [identity]
        saved = self.store.records(self.cid)
        seal = {'version':1, **certified, 'through_seq':saved[-1]['seq']}
        self.store.append(self.cid, 1, 'admission_seal', launch_id=self.turn.launch_id, seal=seal)
        saved = self.store.records(self.cid)
        end = {'seq':saved[-1]['seq']+1,'turn':1,'type':'end','status':'cancelled'}
        saved.append(end)
        if defect == 'wrong_conversation':
            saved[-2]['seal']['scope']['conversation_id'] = 'other'
        elif defect == 'wrong_launch':
            saved[-2]['launch_id'] = 'other'
        elif defect == 'recovered':
            end['recovered'] = True
        elif defect == 'missing_seal':
            saved.pop(-2); end['seq'] -= 1
        elif defect in ('wrong_args','typed_args'):
            saved[2]['segment']['response']['public'][0]['arguments']['country'] = True
        elif defect == 'capture_gap':
            saved[2]['segment']['complete'] = False
        elif defect == 'missing_result':
            saved[:] = [r for r in saved if r['type'] != 'tool_result']
            for seq, record in enumerate(saved, 1):
                record['seq'] = seq
            saved[-2]['seal']['through_seq'] = saved[-3]['seq']
        end['history_evidence'] = history_evidence(saved, turn=1, source_id='original-incomplete',
            complete=False, segment_sequences=journal.sequences)
        self.write_records(saved)
        self.original = copy.deepcopy(saved)
        self.begin_turn(2)
        self.before = self.store.records(self.cid)

    def write_records(self, records):
        path = self.store._dir(self.cid) / 'turns.jsonl'
        path.write_text(''.join(json.dumps(r)+'\n' for r in records))

    def snapshot(self):
        return self.services.refresh_snapshot(provider=self.provider, wire_format=self.wire_format)

    def test_sealed_exclusion_imports_once_with_real_runner_callbacks_and_exact_opaque(self):
        from packages.domain_api.errors import not_started_summary
        self.seed()
        journal = self.journal(); body = self.assemble(journal)
        snapshot = self.snapshot()
        self.assertTrue(snapshot.complete)
        calls = [e for e in snapshot.public_history if e['type']=='tool_call']
        results = [e for e in snapshot.public_history if e['type']=='tool_result']
        self.assertEqual(calls, [{'turn':1, **CALL}])
        self.assertEqual(results, [{'turn':1,'type':'tool_result','call_id':'host-1',
                                   'result':not_started_summary(),'outcome':'cancelled'}])
        items = body['messages'] if self.provider == 'anthropic' else body['input']
        if self.provider == 'anthropic':
            self.assertEqual(items[2]['content'], self.output)
        else:
            self.assertEqual(items[2:4], self.output)
        self.assertEqual(self.store.records(self.cid)[:len(self.before)], self.before)
        self.assertEqual([r['type'] for r in self.store.records(self.cid)[len(self.before):]],
                         ['history_import','history_evidence'])
        before = self.store.records(self.cid)
        self.assemble(self.journal())
        self.assertEqual(self.store.records(self.cid), before)
        for private in ('invocation_scope','admission_seal','execution_id',self.turn.launch_id):
            self.assertNotIn(private, json.dumps(body))
            self.assertNotIn(private, json.dumps(snapshot.public_history))
        self.effects.assert_not_called()

    def test_initial_invalid_seal_or_capture_refuses_without_append(self):
        for defect in ('wrong_conversation','wrong_launch','recovered','missing_seal','wrong_args','typed_args','capture_gap'):
            with self.subTest(defect=defect):
                case = type(self)(); case.setUp()
                try:
                    case.seed(defect=defect)
                    with case.assertRaises(NativeHistoryUnavailable):case.journal()
                    case.assertEqual(case.store.records(case.cid), case.before)
                    case.effects.assert_not_called()
                finally:case.doCleanups()

    def test_admitted_uncertainty_is_not_reclassified(self):
        self.seed(admitted=True)
        with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid), self.before)
        result = next(e for e in self.snapshot().public_history if e['type']=='tool_result')
        self.assertEqual((result['outcome'],result['result']), ('uncertain',None))

    def test_admitted_begin_without_terminal_record_remains_unknown_and_refused(self):
        self.seed(admitted=True, defect='missing_result')
        self.assertFalse(any(r['type']=='tool_result' for r in self.original))
        with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid), self.before)
        projected = next(e for e in self.snapshot().public_history if e['type']=='tool_result')
        self.assertEqual((projected['outcome'],projected['result']), ('uncertain',None))
        self.effects.assert_not_called()

    def test_mixed_admitted_unknown_is_preserved_beside_excluded_call(self):
        self.seed(mixed=True)
        self.assemble(self.journal())
        results = {e['call_id']:e for e in self.snapshot().public_history if e['type']=='tool_result'}
        self.assertEqual((results['host-2']['outcome'],results['host-2']['result']), ('uncertain',None))
        self.assertEqual(results['host-1']['result']['error'], 'not_started')
        self.effects.assert_not_called()

    def test_recorded_typed_result_preserved_and_changed_boolean_refused(self):
        from dataclasses import replace
        from unittest.mock import patch
        from packages.agent.context import history_digest
        value = {'count':1,'flag':True}
        self.seed(mixed=True, recorded_result=value)
        snapshot = self.snapshot()
        data = json.loads(snapshot.payload)
        next(e for e in data['public_history'] if e['type']=='tool_result')['result']['count'] = True
        altered = replace(snapshot,payload=json.dumps(data).encode())
        with patch.object(self.runner, '_native_snapshot', return_value=altered):
            with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid),self.before)
        self.assemble(self.journal())
        result = next(e for e in self.snapshot().public_history if e.get('call_id')=='host-2' and e['type']=='tool_result')
        self.assertEqual(history_digest(result['result']),history_digest(value))
        self.assertIs(type(result['result']['count']),int)
        self.assertIs(type(result['result']['flag']),bool)
        self.effects.assert_not_called()

    def test_callback_failure_keeps_import_and_refuses_retry(self):
        from unittest.mock import patch
        self.seed()
        with patch.object(self.runner, '_attest_native_history', side_effect=ValueError('fixture')):
            with self.assertRaises(NativeHistoryUnavailable):self.journal()
        after = self.store.records(self.cid)
        self.assertEqual(after[-1]['type'], 'history_import')
        with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid), after)

    def test_wrong_supersession_appends_unusable_evidence_and_refuses(self):
        from unittest.mock import patch
        self.seed()
        original = self.runner._attest_native_history
        def wrong(*args, **kwargs):
            return original(*args, **{**kwargs, 'supersedes':1})
        with patch.object(self.runner, '_attest_native_history', side_effect=wrong):
            with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid)[-1]['type'], 'history_evidence')
        self.assertIn('turn:1:conflicting_evidence', self.snapshot().issues)

    def test_prior_later_evidence_refuses(self):
        self.seed()
        self.services.attest_history(target_turn=1,source_id='previous-attempt',complete=False,
            segment_sequences=(3,),supersedes=self.original[-1]['seq'])
        before = self.store.records(self.cid)
        with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid), before)

    def test_mutated_seal_invalidates_reconciled_snapshot(self):
        self.seed(); self.journal()
        records = self.store.records(self.cid)
        next(r for r in records if r['type']=='admission_seal')['seal']['drained'] = False
        self.write_records(records)
        with self.assertRaises(ValueError):self.snapshot()
        with self.assertRaises(NativeHistoryUnavailable):self.journal()

    def test_required_opaque_still_refuses_unknown_account_after_reconciliation(self):
        self.seed()
        self.account = None
        with self.assertRaises(NativeHistoryUnavailable):self.assemble(self.journal())
        self.assertEqual(self.store.records(self.cid)[2], self.original[2])
        self.effects.assert_not_called()

    def test_mutated_capture_ref_refuses_before_callbacks(self):
        from dataclasses import replace
        from unittest.mock import patch
        self.seed()
        snapshot = self.snapshot()
        data = json.loads(snapshot.payload)
        next(r for r in data['source_records'] if r['type']=='private_segment')['digest'] = '0'*64
        altered = replace(snapshot, payload=json.dumps(data).encode())
        with patch.object(self.runner, '_native_snapshot', return_value=altered):
            with self.assertRaises(NativeHistoryUnavailable):self.journal()
        self.assertEqual(self.store.records(self.cid), self.before)

    def test_separate_consumer_receives_not_started_once_through_production_gateway(self):
        import http.client
        import http.server
        import threading
        from urllib.parse import urlsplit
        from packages.agent.api import wire
        from packages.agent.runtimes.base import TurnContext
        from packages.agent.runtimes.native_gateway import NativeGateway
        from packages.agent.runtimes.native_identity import account_binding
        from packages.agent.tests.test_native_protocol import frame
        from packages.domain_api.errors import not_started_summary
        observed = []
        if self.provider == 'anthropic':
            payload = b''.join([
                frame('message_start', message={'id':'done','type':'message','role':'assistant',
                      'model':'model','content':[],'stop_reason':None,'usage':{}}),
                frame('content_block_start', index=0,content_block={'type':'text','text':'Done.'}),
                frame('content_block_stop', index=0),
                frame('message_delta', delta={'stop_reason':'end_turn','stop_sequence':None}),
                frame('message_stop')])
        else:
            from packages.agent.tests.test_codex_gateway import events, message
            payload = b''.join(events([message()]))
        class Consumer(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):pass
            def do_POST(self):
                observed.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
                self.send_response(200); self.send_header('Content-Type','text/event-stream')
                self.end_headers(); self.wfile.write(payload)
        server = http.server.ThreadingHTTPServer(('127.0.0.1',0), Consumer)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        self.origin = 'http://127.0.0.1:'+str(server.server_port)
        metadata = {'user_id':json.dumps({'account_uuid':'11111111-1111-4111-8111-111111111111'})}
        self.account = account_binding({'metadata':metadata}, self.origin)
        self.seed()
        context = TurnContext(self.cid,2,self.root,self.root/'private','fixture-sink','fixture-token',
                              native_services=self.services)
        if self.provider == 'anthropic':
            gateway = NativeGateway(context,upstream=self.origin,expected_model='model',
                                    policy='owned policy',context_update='UTC 2')
        else:
            from packages.agent.runtimes.codex_gateway import CodexGateway
            gateway = CodexGateway(context,routes={'chatgpt':self.origin,'api':self.origin},selected_model='model',
                policy='owned policy',context_update='UTC 2')
            gateway.bind('chatgpt',self.account)
            gateway.journal.bind_input(thread={'id':'thread','turns':[]},text='second user')
        self.addCleanup(gateway.close)
        def post(path, body, headers):
            endpoint = urlsplit(gateway.address)
            conn = http.client.HTTPConnection(endpoint.hostname,endpoint.port,timeout=3)
            try:
                conn.request('POST',path,body=body,headers={'Content-Type':'application/json',**headers})
                reply = conn.getresponse(); data = reply.read()
                self.assertEqual(reply.status,200)
                return data
            finally:conn.close()
        raw = self.raw(gateway.journal)
        if self.provider == 'anthropic':
            raw['metadata'] = metadata
            receipt = {'binding':gateway.journal.input_binding,'count':1,'origin':{'kind':'sdk'},
                       'text':'second user','forbidden':[]}
            reply = post('/assemble',json.dumps({'source':{'compose':True,'context':True,'input':receipt},'raw':raw}),
                         {'x-pa-bridge':gateway._token})
            post('/v1/messages',json.loads(reply)['body'],{})
        else:
            post('/v1/responses',json.dumps(raw),{'x-pa-native':gateway._token})
        self.assertEqual(len(observed),1)
        body = observed[0]
        items = body['messages'] if self.provider == 'anthropic' else body['input']
        # Store snapshots canonicalize object keys before wire.result_text.
        # Assert those exact bytes, without normalizing the observed body.
        canonical = json.loads(json.dumps(not_started_summary(), sort_keys=True))
        result = {'type':'tool_result','call_id':'host-1','result':canonical,'outcome':'cancelled'}
        if self.provider == 'anthropic':
            self.assertEqual(items[2]['content'],self.output)
            outcomes = [b for m in items if isinstance(m.get('content'),list) for b in m['content'] if b.get('type')=='tool_result']
            self.assertEqual(outcomes,[{'type':'tool_result','tool_use_id':'host-1','content':wire.result_text(result),'is_error':True}])
        else:
            self.assertEqual(items[2:4],self.output)
            self.assertEqual([i for i in items if i.get('type')=='function_call_output'],
                             [{'type':'function_call_output','call_id':'host-1','output':wire.result_text(result)}])
        for private in ('admission_seal','invocation_scope','execution_id','account_uuid'):
            self.assertNotIn(private,json.dumps(body))
        self.assertEqual(self.store.records(self.cid)[:len(self.before)],self.before)
        self.effects.assert_not_called()


if __name__=="__main__":
    unittest.main()
