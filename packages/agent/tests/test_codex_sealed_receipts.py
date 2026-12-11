"""Receipt-aware sealed proposals using actual Store and runner callbacks."""
import copy
from dataclasses import replace
import json
import unittest
from unittest.mock import Mock, patch

from packages.agent.context import NativeHistoryUnavailable, admission_seal_for, history_digest, history_evidence
from packages.agent.runner import _InvocationLedger
from packages.agent.tests import test_codex_journal as fixture
from packages.agent.tests.test_codex_journal import call, response, OPAQUE
from packages.domain_api.errors import not_started_summary
from packages.domain_api.invocation_channel import Authority, binding_for


class CodexSealedReceiptTests(unittest.TestCase):
    def setUp(self):
        self.case=fixture.CodexSealedJournalTests();self.case.setUp()
        self.addCleanup(self.case.doCleanups)

    def seed(self, *, result=None, mixed=False, defect=None):
        case=self.case
        case.begin_turn(1)
        journal=case.journal();case.assemble(journal)
        journal.admit_generation('sealed-request.sse')
        output=[copy.deepcopy(OPAQUE),call(identity='host-1')]
        if mixed:output.append(call(identity='host-2'))
        journal.capture(response(output))
        case.output=copy.deepcopy(output)
        self.registry=Mock()
        self.registry.begin.return_value.wait.return_value=result
        authority=Authority(scope=case.turn.invocation_scope,ledger=_InvocationLedger(case.store,case.turn),
                            registry=self.registry)
        if result is not None:
            item=output[-1]
            authority.invoke(binding_for(case.turn.invocation_scope,item['call_id']),item['name'],
                             json.loads(item['arguments']))
        certified=authority.seal(.1)
        self.assertIsNotNone(certified)
        saved=case.store.records(case.cid)
        case.store.append(case.cid,1,'admission_seal',launch_id=case.turn.launch_id,
                          seal={'version':1,**certified,'through_seq':saved[-1]['seq']})
        saved=case.store.records(case.cid)
        end={'seq':saved[-1]['seq']+1,'turn':1,'type':'end','status':'cancelled'}
        evidence=history_evidence(saved+[end],turn=1,source_id='original-incomplete',complete=False,
                                  segment_sequences=tuple(sorted(journal.receipt_sequences+journal.sequences)))
        case.store.append(case.cid,1,'end',status='cancelled',history_evidence=evidence)
        self.assertIsNotNone(admission_seal_for(case.store.records(case.cid),1))
        if defect is not None:
            saved=case.store.records(case.cid)
            receipt=next(r for r in saved if r.get('capture',{}).get('source_response',{}).get('type')=='codex_request_admission')
            complete=next(r for r in saved if r['type']=='private_segment' and r['segment']['complete'])
            if defect=='version':receipt['capture']['source_response']['version']=True
            elif defect=='changed':receipt['capture']['source_response']['generation']['request']['instructions']='changed'
            elif defect=='duplicate':saved.insert(saved.index(complete),copy.deepcopy(receipt))
            elif defect=='orphan':saved.remove(complete)
            elif defect=='mismatch':complete['segment']['source_id']=complete['segment']['source_id'][:-32]+'0'*32
            elif defect=='seal':next(r for r in saved if r['type']=='admission_seal')['seal']['drained']=False
            elif defect=='recovered':saved[-1]['recovered']=True
            else:raise AssertionError(defect)
            for seq,record in enumerate(saved,1):record['seq']=seq
            seal=next(r for r in saved if r['type']=='admission_seal')
            seal['seal']['through_seq']=seal['seq']-1
            saved[-1]['history_evidence']=history_evidence(saved,turn=1,source_id='changed-incomplete',complete=False,
                segment_sequences=tuple(r['seq'] for r in saved if r['type']=='private_segment'))
            case.write_records(saved)
        case.original=case.store.records(case.cid)
        case.begin_turn(2)
        case.before=case.store.records(case.cid)

    def test_excluded_proposal_imports_all_sources_and_retains_exact_opaque(self):
        self.seed()
        case=self.case
        body=case.assemble(case.journal())
        snapshot=case.snapshot()
        self.assertTrue(snapshot.complete)
        self.assertEqual(body['input'][2:4],case.output)
        results=[e for e in snapshot.public_history if e['type']=='tool_result']
        self.assertEqual(results,[{'turn':1,'type':'tool_result','call_id':'host-1',
            'result':not_started_summary(),'outcome':'cancelled'}])
        records=case.store.records(case.cid)
        self.assertEqual(records[:len(case.before)],case.before)
        self.assertEqual([r['type'] for r in records[len(case.before):]],['history_import','history_evidence'])
        sources=[r['seq'] for r in case.before if r['type']=='private_segment']
        self.assertEqual(records[-2]['capture_sequences'],sources)
        self.assertEqual([r['seq'] for r in records[-1]['evidence']['private_segments']],sources)
        self.assertEqual(snapshot.source_private_segments,[r for r in case.before if r['type']=='private_segment'])
        case.assemble(case.journal())
        self.assertEqual(case.store.records(case.cid),records)
        self.registry.begin.assert_not_called();case.effects.assert_not_called()
        for private in ('admission_seal','execution_id','codex_request_admission'):
            self.assertNotIn(private,json.dumps(body))

    def test_separate_consumer_gets_exact_not_started_once(self):
        # Reuse the existing unchanged production-gateway consumer oracle with
        # only its producer upgraded to create an actual admission receipt.
        self.case.seed=self.seed
        self.case.test_separate_consumer_receives_not_started_once_through_production_gateway()
        self.registry.begin.assert_not_called()

    def test_invalid_receipts_and_seals_never_append(self):
        for defect in ('version','changed','duplicate','orphan','mismatch','seal','recovered'):
            with self.subTest(defect=defect):
                test=type(self)();test.setUp()
                try:
                    test.seed(defect=defect)
                    with self.assertRaises(NativeHistoryUnavailable):test.case.journal()
                    self.assertEqual(test.case.store.records(test.case.cid),test.case.before)
                    test.registry.begin.assert_not_called();test.case.effects.assert_not_called()
                finally:test.doCleanups()

    def test_receipt_fingerprint_mutation_refuses_before_import(self):
        self.seed();case=self.case
        snapshot=case.snapshot();data=json.loads(snapshot.payload)
        receipt_seq=next(r['seq'] for r in data['source_private_segments'] if not r['segment']['complete'])
        next(r for r in data['source_records'] if r['seq']==receipt_seq)['digest']='0'*64
        altered=replace(snapshot,payload=json.dumps(data).encode())
        with patch.object(case.runner,'_native_snapshot',return_value=altered), \
                patch.object(case.runner,'_import_native_history',wraps=case.runner._import_native_history) as importer:
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        importer.assert_not_called()
        self.assertEqual(case.store.records(case.cid),case.before)

    def test_actual_admitted_uncertainty_is_never_not_started(self):
        value={'status':'error','error':'outcome_unknown','uncertain':True}
        self.seed(result=value)
        with self.assertRaises(NativeHistoryUnavailable):self.case.journal()
        self.assertEqual(self.case.store.records(self.case.cid),self.case.before)
        result=next(e for e in self.case.snapshot().public_history if e['type']=='tool_result')
        self.assertEqual((result['result'],result['outcome']),(value,'uncertain'))
        self.registry.begin.assert_called_once();self.case.effects.assert_not_called()

    def test_known_and_uncertain_results_stay_exact_beside_excluded_proposal(self):
        for value in ({'status':'ok','count':1,'flag':True}, {'status':'error','uncertain':True}):
            with self.subTest(value=value):
                test=type(self)();test.setUp()
                try:
                    test.seed(result=value,mixed=True);case=test.case
                    case.assemble(case.journal())
                    results={e['call_id']:e for e in case.snapshot().public_history if e['type']=='tool_result'}
                    self.assertEqual(history_digest(results['host-2']['result']),history_digest(value))
                    self.assertEqual(results['host-2']['outcome'],'uncertain' if value.get('uncertain') else 'completed')
                    self.assertEqual(results['host-1']['result'],not_started_summary())
                    test.registry.begin.assert_called_once();case.effects.assert_not_called()
                finally:test.doCleanups()

    def test_import_failure_appends_nothing(self):
        self.seed();case=self.case
        with patch.object(case.runner,'_import_native_history',side_effect=ValueError('synthetic import failure')) as importer:
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        importer.assert_called_once()
        self.assertEqual(case.store.records(case.cid),case.before)

    def test_store_revalidates_actual_receipt_after_preparation_before_write(self):
        self.seed();case=self.case
        original=case.runner._import_native_history
        changed=[]
        def race(*args,**kwargs):
            saved=case.store.records(case.cid)
            receipt=next(r for r in saved if r.get('capture',{}).get('source_response',{}).get('type')=='codex_request_admission')
            receipt['capture']['source_response']['generation']['origin_digest']='0'*64
            case.write_records(saved)
            changed.extend(saved)
            return original(*args,**kwargs)
        with patch.object(case.runner,'_import_native_history',side_effect=race) as importer:
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        importer.assert_called_once()
        self.assertEqual(case.store.records(case.cid),changed)
        self.assertFalse(any(r['type']=='history_import' for r in changed))
        self.registry.begin.assert_not_called();case.effects.assert_not_called()

    def test_attestation_failure_preserves_import_and_refuses_retry(self):
        self.seed();case=self.case
        with patch.object(case.runner,'_attest_native_history',side_effect=ValueError('synthetic attestation failure')):
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        after=case.store.records(case.cid)
        self.assertEqual([r['type'] for r in after[len(case.before):]],['history_import'])
        with self.assertRaises(NativeHistoryUnavailable):case.journal()
        self.assertEqual(case.store.records(case.cid),after)

    def test_wrong_supersession_keeps_evidence_but_cannot_authorize_continuation(self):
        self.case.seed=self.seed
        self.case.test_wrong_supersession_appends_unusable_evidence_and_refuses()
        self.registry.begin.assert_not_called()


if __name__=='__main__':unittest.main()
