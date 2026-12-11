"""Pure admission validation over actual Store snapshots and paired outcomes."""
import copy
from dataclasses import replace
import json
import unittest
from unittest.mock import patch
import uuid

from packages.agent.context import NativeHistoryUnavailable, history_digest
from packages.agent.runtimes import codex_partial as codec
from packages.agent.runtimes.base import NativeCapture
from packages.agent.runtimes.codex_journal import PROVIDER, WIRE_FORMAT, validate_admitted_request
from packages.agent.tests import test_codex_journal as fixtures
from packages.agent.tests.test_codex_journal import OPAQUE, call, response
from packages.domain_api import invoke


class AdmittedRequestTests(unittest.TestCase):
    def setUp(self):
        self.case = fixtures.CodexJournalTests()
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)

    def receipt(self, journal, ordinal=1, change=None):
        snapshot = self.case.snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
        ref = lambda r: {'seq': r['seq'], 'digest': r['digest']}
        generation = {'id': str(uuid.uuid4()), 'ordinal': ordinal, 'scope': copy.deepcopy(self.case.scope),
            'launch': ref(next(r for r in snapshot.source_records if r['type']=='launch' and r['turn']==self.case.turn)),
            'request': copy.deepcopy(journal.body), 'request_digest': codec.digest(journal.body),
            'admission': {'sequence': snapshot.sequence, 'digest': snapshot.digest, 'snapshot': json.loads(snapshot.payload)},
            'prior_captures': [{'seq':r['seq'],'digest':history_digest(r)} for r in snapshot.source_private_segments if r['segment']['complete']],
            'account_binding': journal.account, 'origin_digest': journal.origin_id, 'fragment_id':'fixture.sse',
            'context_updates': copy.deepcopy(journal.updates), 'context_bindings': copy.deepcopy(journal.bindings)}
        if change:
            change(generation)
        generation['request_digest'] = codec.digest(generation['request'])
        generation['admission']['digest'] = codec.digest(generation['admission']['snapshot'])
        source = codec.make_request_admission(generation=generation,
            user=ref(next(r for r in snapshot.source_records if r['type']=='user' and r['turn']==self.case.turn)))
        capture=NativeCapture(model=generation['request']['model'], provider=PROVIDER, wire_format=WIRE_FORMAT,
            projected_prefix={k:generation['request'][k] for k in ('instructions','tools','input')},
            source_response=source, context_updates=tuple(generation['context_updates']),
            context_bindings=tuple(generation['context_bindings']), account_binding=generation['account_binding'])
        identity=(f"codex-request-v1:{generation['origin_digest']}:{history_digest(generation['scope'])}:"
                  f"{generation['launch']['digest']}:{self.case.turn}:{uuid.UUID(generation['id']).hex}")
        seq=self.case.append_segment(provider=PROVIDER, wire_format=WIRE_FORMAT, source_id=identity,
            compatible_runtimes=('codex-local',), required_runtimes=(), complete=False, capture=capture,
            response={'anchor':sum(e['type']!='assistant' for e in snapshot.public_history+snapshot.current_exchange),
                      'public':[], 'output':[]})
        actual=self.case.snapshot(provider=PROVIDER, wire_format=WIRE_FORMAT)
        self.assertEqual(seq, actual.sequence)
        return actual, generation

    def first(self):
        journal=self.case.journal()
        journal.assemble(self.case.native(journal))
        return journal

    def linked_capture(self, journal, generation, output):
        # Exercise the real complete-capture writer with the approved new UUID
        # linkage. Production receipt allocation/coupling is a later node.
        with patch('packages.agent.runtimes.codex_journal.uuid.uuid4', return_value=uuid.UUID(generation['id'])):
            journal.capture(response(output))

    def later(self, *, result=None):
        journal=self.first()
        snapshot, first=self.receipt(journal)
        self.assertEqual(validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence),first)
        item=call('expand_skill_details','load',{'name':'weather'})
        self.linked_capture(journal,first,[OPAQUE,item])
        self.case.effect(item, invoke.expand_skill_details({'name':'weather'}) if result is None else result)
        journal.assemble(self.case.native(journal))
        return journal

    def validate(self, snapshot):
        return validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence)

    def test_first_actual_receipt_is_copied_and_validation_has_no_writes_or_identity_allocation(self):
        journal=self.first(); snapshot,generation=self.receipt(journal)
        before=self.case.store.records(self.case.cid)
        with patch('packages.agent.runtimes.codex_journal.uuid.uuid4', side_effect=AssertionError('allocated identity')):
            result=self.validate(snapshot)
        self.assertEqual(result,generation)
        result['request']['input'].clear()
        self.assertEqual(self.validate(snapshot),generation)
        self.assertEqual(self.case.store.records(self.case.cid),before)
        self.assertEqual(generation['request']['input'],[{'role':'user','content':self.case.user},{'role':'developer','content':'UTC 1'}])

    def test_later_generation_restores_opaque_call_ids_actual_result_and_loaded_schema(self):
        journal=self.later(); snapshot,generation=self.receipt(journal,2)
        self.assertEqual(self.validate(snapshot),generation)
        self.assertEqual(generation['request']['input'][2],OPAQUE)
        self.assertEqual([t['name'] for t in generation['request']['tools']],['expand_skill_details','weather'])
        self.assertEqual([i['call_id'] for i in generation['request']['input'] if i.get('type')=='function_call_output'],['load'])
        self.assertEqual(len([r for r in self.case.store.records(self.case.cid) if r['type']=='tool_call']),1)

    def test_multiple_legacy_prior_captures_and_current_generation_preserve_exact_prefix(self):
        _,previous,_=self.case.complete_turn(); self.case.next_turn()
        journal=self.first(); snapshot,generation=self.receipt(journal)
        self.assertEqual(self.validate(snapshot),generation)
        self.assertEqual(generation['request']['input'][:len(previous['input'])],previous['input'])
        self.assertEqual([e['text'] for e in snapshot.public_history if e['type']=='assistant'],['Done.\n\n'])
        messages=[i for i in generation['request']['input'] if i.get('type')=='message']
        self.assertEqual([i['id'] for i in messages],['message-done'])
        self.assertEqual(messages[0]['content'][0]['text'],'Done.')
        self.assertEqual(generation['request']['input'][-2:],[{'role':'user','content':'Second user'},{'role':'developer','content':'UTC 2'}])

    def test_coherently_rehashed_opaque_result_and_combined_omissions_refuse(self):
        for omitted in ({'reasoning'},{'function_call_output'},{'reasoning','function_call_output'}):
            with self.subTest(omitted=omitted):
                case=AdmittedRequestTests(); case.setUp()
                try:
                    journal=case.later()
                    def change(g):g['request']['input'][:]=[i for i in g['request']['input'] if i.get('type') not in omitted]
                    snapshot,_=case.receipt(journal,2,change)
                    with self.assertRaises(NativeHistoryUnavailable):case.validate(snapshot)
                finally:case.doCleanups()

    def test_changed_policy_clock_user_tools_and_order_refuse_against_independent_sources(self):
        for defect in ('policy','clock','user','tools','order','result'):
            with self.subTest(defect=defect):
                case=AdmittedRequestTests(); case.setUp()
                try:
                    journal=case.later(result={'integer':1})
                    def change(g):
                        body=g['request']
                        if defect=='policy':body['instructions']='different'
                        elif defect=='clock':
                            body['input'][1]['content']='different'; g['context_updates'][0]['text']='different'
                        elif defect=='user':body['input'][0]['content']='different'
                        elif defect=='tools':body['tools']=[]
                        elif defect=='order':body['input'][2:]=list(reversed(body['input'][2:]))
                        else:body['input'][-1]['output']='{"integer":true}'
                    snapshot,_=case.receipt(journal,2,change)
                    with self.assertRaises(NativeHistoryUnavailable):case.validate(snapshot)
                finally:case.doCleanups()

    def test_origin_scope_model_and_account_change_with_required_current_opaque_refuse(self):
        for defect in ('origin','scope','model','account','prior','ordinal'):
            with self.subTest(defect=defect):
                case=AdmittedRequestTests(); case.setUp()
                try:
                    journal=case.later()
                    def change(g):
                        if defect=='origin':g['origin_digest']='0'*64
                        elif defect=='scope':g['scope']['launch_id']='other'
                        elif defect=='model':g['request']['model']='other'
                        elif defect=='account':g['account_binding']=None
                        elif defect=='prior':g['prior_captures']=[]
                        else:g['ordinal']=3
                    snapshot,_=case.receipt(journal,2,change)
                    with self.assertRaises(NativeHistoryUnavailable):case.validate(snapshot)
                finally:case.doCleanups()

    def test_optional_historical_opaque_policy_matches_ordinary_reconstruction(self):
        self.case.complete_turn(); self.case.next_turn()
        journal=self.case.journal(account=None); journal.assemble(self.case.native(journal))
        snapshot,generation=self.receipt(journal)
        self.assertEqual(self.validate(snapshot),generation)
        self.assertFalse(any(i.get('type')=='reasoning' for i in generation['request']['input']))
        self.assertTrue(any(r['segment']['response']['output'] for r in snapshot.source_private_segments))
        item=call(identity='current')
        self.linked_capture(journal,generation,[item]); self.case.effect(item)
        journal.assemble(self.case.native(journal)); later,current=self.receipt(journal,2)
        self.assertEqual(self.validate(later),current)
        self.assertFalse(any(i.get('type')=='reasoning' for i in current['request']['input']))

    def test_two_current_captures_and_second_skill_union_preserve_each_original_request(self):
        journal=self.later(); snapshot,second=self.receipt(journal,2)
        self.assertEqual(self.validate(snapshot),second)
        item=call('expand_skill_details','load-two',{'name':'place-info'})
        self.linked_capture(journal,second,[item]); self.case.effect(item,invoke.expand_skill_details({'name':'place-info'}))
        journal.assemble(self.case.native(journal)); actual,third=self.receipt(journal,3)
        self.assertEqual(self.validate(actual),third)
        self.assertEqual(third['request']['input'][:len(second['request']['input'])],second['request']['input'])
        self.assertEqual([t['name'] for t in third['request']['tools']],['expand_skill_details','map','weather'])

    def test_typed_call_arguments_cannot_match_boolean_to_integer(self):
        journal=self.first(); _,first=self.receipt(journal)
        item=call(arguments={'value':1})
        self.linked_capture(journal,first,[item])
        wrong=copy.deepcopy(item); wrong['arguments']='{"value":true}'
        self.case.effect(wrong)
        # Native assembly's older structural comparison is insufficient evidence
        # for this pure validator's strict typed argument requirement.
        journal.assemble(self.case.native(journal)); actual,_=self.receipt(journal,2)
        with self.assertRaises(NativeHistoryUnavailable):self.validate(actual)

    def test_exact_snapshot_fence_no_candidate_only_record_and_typed_sequences(self):
        journal=self.first(); snapshot,_=self.receipt(journal)
        for sequence in (True,snapshot.sequence-1,snapshot.sequence+1):
            with self.subTest(sequence=sequence),self.assertRaises(NativeHistoryUnavailable):
                validate_admitted_request(snapshot,receipt_sequence=sequence)
        for defect in ('fingerprint','record','preappend','typedseq'):
            document=json.loads(snapshot.payload)
            if defect=='fingerprint':document['source_records'][-1]['digest']='0'*64
            elif defect=='record':document['source_private_segments']=[]
            elif defect=='typedseq':document['source_records'][0]['seq']=True
            else:
                g=document['source_private_segments'][-1]['capture']['source_response']['generation']
                g['admission']['snapshot']['current_exchange'][0]['text']='copied impostor'
                g['admission']['digest']=codec.digest(g['admission']['snapshot'])
                document['source_records'][-1]['digest']=history_digest(document['source_private_segments'][-1])
            mutated=replace(snapshot,payload=json.dumps(document).encode(),digest=history_digest(document))
            with self.subTest(defect=defect),self.assertRaises(NativeHistoryUnavailable):self.validate(mutated)
        self.case.store.append(self.case.cid,1,'stop',reason='cancelled')
        newer=self.case.snapshot(provider=PROVIDER,wire_format=WIRE_FORMAT)
        with self.assertRaises(NativeHistoryUnavailable):validate_admitted_request(newer,receipt_sequence=snapshot.sequence)

    def test_missing_actual_outcome_and_unlinked_complete_source_refuse(self):
        journal=self.first(); _,generation=self.receipt(journal)
        item=call()
        self.linked_capture(journal,generation,[OPAQUE,item])
        self.case.store.append(self.case.cid,1,'tool_call',call_id=item['call_id'],name=item['name'],arguments=json.loads(item['arguments']))
        # A well-shaped request cannot authorize continuation without the result.
        snapshot,_=self.receipt(journal,2)
        with self.assertRaises(NativeHistoryUnavailable):self.validate(snapshot)

    def test_complete_capture_uuid_link_is_not_inferred_from_adjacent_records(self):
        journal=self.first(); self.receipt(journal)
        item=call(); journal.capture(response([OPAQUE,item])); self.case.effect(item)
        journal.assemble(self.case.native(journal)); snapshot,_=self.receipt(journal,2)
        with self.assertRaises(NativeHistoryUnavailable):self.validate(snapshot)

    def test_later_receipt_cannot_reuse_generation_uuid_with_all_other_facts_unchanged(self):
        journal=self.later()
        first=self.case.snapshot(provider=PROVIDER,wire_format=WIRE_FORMAT).source_private_segments[0]
        identity=first['capture']['source_response']['generation']['id']
        snapshot,generation=self.receipt(journal,2,lambda g:g.update(id=identity))
        self.assertEqual(snapshot.source_private_segments[-1]['segment']['source_id'],first['segment']['source_id'])
        self.assertEqual(generation['request'],journal.body)
        self.assertEqual(generation['ordinal'],2)
        with self.assertRaises(NativeHistoryUnavailable):self.validate(snapshot)

    def test_historical_required_opaque_still_refuses_unknown_account(self):
        # Establish the existing completed tool-loop source, then make a receipt
        # against that actual history rather than inventing a shadow history.
        journal=self.first(); journal.admit()
        item=call(); journal.capture(response([OPAQUE,item])); self.case.effect(item)
        saved=self.case.store.records(self.case.cid)
        from packages.agent.context import history_evidence
        fields={'status':'failed','next_actor':'user'}
        end={'seq':saved[-1]['seq']+1,'turn':1,'type':'end',**fields}
        fields['history_evidence']=history_evidence([*saved,end],turn=1,source_id='fixture-open-loop',
            complete=True,segment_sequences=journal.sequences)
        self.case.store.append(self.case.cid,1,'end',**fields); self.case.next_turn()
        current=self.first()
        snapshot,_=self.receipt(current,change=lambda g:g.update(account_binding=None))
        with self.assertRaises(NativeHistoryUnavailable):self.validate(snapshot)


if __name__=='__main__':unittest.main()
