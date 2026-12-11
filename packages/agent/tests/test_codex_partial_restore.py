"""Native partial restoration from real reader-validated imports/attestations."""
import copy
from dataclasses import replace
import json
import unittest
from unittest.mock import patch

from packages.agent.api import wire
from packages.agent.context import NativeHistoryUnavailable, history_digest, history_evidence
from packages.agent.runtimes.codex_journal import CodexJournal, PROVIDER, WIRE_FORMAT, response_public, validate_admitted_request
from packages.agent.tests import test_history_codex_partial as reader
from packages.agent.tests import test_codex_admitted_request as admitted
from packages.agent.tests.test_codex_journal import ACCOUNT, OPAQUE, call


class PartialRestoreTests(unittest.TestCase):
    def fixture(self, *, completed=True, later=False, account=ACCOUNT, model='model', origin=None, reconcile=True):
        source=reader.CodexPartialHistoryTests()
        self.addCleanup(source.doCleanups)
        case,entries,sequences,sequence=source.fixture(summary=True,completed_reasoning=completed,later=later)
        if reconcile:source.reconcile(case,entries,sequences)
        case.turn=2; case.scope={**case.scope,'turn':2,'launch_id':'launch-2'}
        case.store.append(case.cid,2,'launch',runtime='codex-local',model=model,launch_id='launch-2',
                          native_pair={'provider':PROVIDER,'wire_format':WIRE_FORMAT},invocation_scope=case.scope)
        original=case.store.records(case.cid)
        journal=CodexJournal(case.services,turn=2,selected_model=model,policy='new candidate policy',
                             context_update='UTC 2',scope=case.scope)
        journal.bind_source(origin=case.origin if origin is None else origin,account_binding=account)
        journal.bind_input(thread={'id':'new-thread','turns':[]},text=journal.user)
        journal.bind_turn('new-thread','new-turn')
        raw=case.native(journal);raw['model']=model
        body=journal.assemble(raw)
        return case,journal,body,original,sequence

    def test_compatible_completed_item_restored_exactly_and_summary_consumed_once(self):
        with patch('packages.domain_api.invoke.Registry.begin',side_effect=AssertionError('replayed effect')):
            case,journal,body,original,seq=self.fixture()
        source=next(r for r in original if r['seq']==seq)
        observed=source['capture']['source_response']['observation']
        self.assertEqual([i for i in body['input'] if i.get('type')=='reasoning'],observed['completed_reasoning'])
        self.assertEqual(body['instructions'],'Owned policy')
        self.assertEqual(body['input'][2],observed['completed_reasoning'][0])
        self.assertEqual(body['input'][3],{'role':'assistant','content':'c1'})
        self.assertFalse(any('assistant_observation' in str(i.get('content','')) for i in body['input']))
        self.assertEqual(source['segment']['response']['output'],[])
        self.assertFalse(source['segment']['complete'])
        self.assertEqual(case.store.records(case.cid),original)
        self.assertEqual(body['input'][-2:],[{'role':'user','content':'Continue'},{'role':'developer','content':'UTC 2'}])

    def test_open_reasoning_never_replays_encrypted_added_item_and_summary_renders_once(self):
        _,_,body,original,seq=self.fixture(completed=False)
        self.assertFalse(any(i.get('type')=='reasoning' for i in body['input']))
        generic=[i for i in body['input'] if 'assistant_observation' in str(i.get('content',''))]
        self.assertEqual(len(generic),1)
        self.assertEqual(json.loads(generic[0]['content']),{'turn':1,'type':'assistant_observation',
            'kind':'reasoning_summary','text':'Observed summary','status':'interrupted'})
        self.assertNotIn('incomplete-private',str(body))
        self.assertIn('incomplete-private',str(next(r for r in original if r['seq']==seq)['capture']))

    def test_incompatible_completed_reasoning_keeps_one_generic_summary_and_source(self):
        for options in ({'account':None},{'account':'native-account-v1:sha256:'+'b'*64},
                        {'model':'other-model'},{'origin':'http://127.0.0.1:23456/v1'}):
            with self.subTest(options=options):
                _,_,body,original,seq=self.fixture(**options)
                self.assertFalse(any(i.get('type')=='reasoning' for i in body['input']))
                self.assertEqual(sum('assistant_observation' in str(i.get('content','')) for i in body['input']),1)
                self.assertTrue(next(r for r in original if r['seq']==seq)['capture']['source_response']['observation']['completed_reasoning'])

    def test_prior_required_opaque_uncertain_result_and_partial_item_are_preserved_without_replay(self):
        case,journal,body,original,seq=self.fixture(later=True)
        reasoning=[i for i in body['input'] if i.get('type')=='reasoning']
        source=next(r for r in original if r['seq']==seq)
        self.assertEqual(reasoning,[OPAQUE,*source['capture']['source_response']['observation']['completed_reasoning']])
        actual=next(e for e in journal.snapshot.public_history if e['type']=='tool_result')
        result=next(i for i in body['input'] if i.get('type')=='function_call_output')
        self.assertEqual(result['output'],wire.result_text(actual))
        self.assertEqual(actual['outcome'],'uncertain')
        self.assertEqual(len([r for r in case.store.records(case.cid) if r['type']=='tool_call']),1)
        self.assertEqual(case.store.records(case.cid),original)

    def test_current_receipts_and_complete_capture_keep_restored_partial_prefix(self):
        for account in (ACCOUNT,None):
            with self.subTest(account=account):
                case,journal,body,_,_=self.fixture(account=account)
                helper=admitted.AdmittedRequestTests();helper.case=case
                snapshot,first=helper.receipt(journal)
                self.assertEqual(validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence),first)
                item=call(identity='current-call')
                helper.linked_capture(journal,first,[item]);case.effect(item)
                second=journal.assemble(case.native(journal)); actual,generation=helper.receipt(journal,2)
                self.assertEqual(validate_admitted_request(actual,receipt_sequence=actual.sequence),generation)
                self.assertEqual(second['input'][:len(body['input'])],body['input'])

    def test_raw_unimported_or_unattested_partial_cannot_be_restored(self):
        with self.assertRaises(NativeHistoryUnavailable):self.fixture(reconcile=False)
        source=reader.CodexPartialHistoryTests();self.addCleanup(source.doCleanups)
        case,entries,sequences,_=source.fixture(completed_reasoning=True)
        records=case.store.records(case.cid)
        case.store.import_public_history(case.cid,target_turn=1,source_id='import-only',entries=entries,
            capture_sequences=sequences,through_seq=records[-1]['seq'])
        self.assertFalse(case.store.snapshot(case.cid,**reader.TARGET,through_turn=1).complete)

    def test_later_completed_prefix_is_validated_with_its_original_account_compatibility(self):
        case,journal,_,_,_=self.fixture(account=None)
        helper=admitted.AdmittedRequestTests();helper.case=case
        _,generation=helper.receipt(journal)
        output=[{'type':'message','id':'later-message','role':'assistant','status':'completed',
                 'content':[{'type':'output_text','text':'Later answer','annotations':[]}]}]
        helper.linked_capture(journal,generation,output)
        saved=case.store.records(case.cid)
        fields={'status':'completed','next_actor':'user','reply':'Later answer\n\n','history':response_public(output)}
        end={'seq':saved[-1]['seq']+1,'turn':2,'type':'end',**fields}
        sequences=tuple(r['seq'] for r in saved if r['type']=='private_segment' and r['source_turn']==2)
        fields['history_evidence']=history_evidence([*saved,end],turn=2,source_id='later-completed',
            complete=True,segment_sequences=sequences)
        case.store.append(case.cid,2,'end',**fields)
        case.turn=3;case.scope={**case.scope,'turn':3,'launch_id':'launch-3'}
        case.store.append(case.cid,3,'user',text='Third user')
        case.store.append(case.cid,3,'launch',runtime='codex-local',model='model',launch_id='launch-3',
            native_pair={'provider':PROVIDER,'wire_format':WIRE_FORMAT},invocation_scope=case.scope)
        current=case.journal();body=current.assemble(case.native(current))
        self.assertEqual(len([i for i in body['input'] if i.get('type')=='reasoning']),1)
        self.assertFalse(any('assistant_observation' in str(i.get('content','')) for i in body['input']))
        self.assertEqual([i['id'] for i in body['input'] if i.get('type')=='message'],['later-message'])
        snapshot,receipt=helper.receipt(current)
        self.assertEqual(validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence),receipt)

    def test_changed_source_fingerprint_or_public_order_is_not_authority(self):
        case,journal,_,_,seq=self.fixture()
        original=journal.snapshot
        for defect in ('source','public','order','receipt','missing-import','missing-attestation'):
            document=json.loads(original.payload)
            source=next(r for r in document['source_private_segments'] if r['seq']==seq)
            if defect=='source':source['capture']['source_response']['observation']['completed_reasoning'][0]['encrypted_content']='changed'
            elif defect=='public':
                next(e for e in document['public_history'] if e['type']=='assistant_observation')['text']='changed'
            elif defect=='order':document['public_history'][1:3]=list(reversed(document['public_history'][1:3]))
            elif defect=='receipt':source['capture']['source_response']['request_admission']['digest']='0'*64
            else:document['source_records']=[r for r in document['source_records'] if r['type']!=('history_import' if defect=='missing-import' else 'history_evidence')]
            changed=replace(original,payload=json.dumps(document).encode(),digest=history_digest(document))
            journal.snapshot=changed
            journal.history=changed.public_history
            journal.initial=changed.public_history+changed.current_exchange
            with self.subTest(defect=defect),self.assertRaises(NativeHistoryUnavailable):journal._initial()
        journal.snapshot=original
        journal.history=original.public_history
        journal.initial=original.public_history+original.current_exchange


if __name__=='__main__':unittest.main()
