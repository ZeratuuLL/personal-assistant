"""Claude S4 with actual production admission receipts and Store authority."""
import copy
from dataclasses import replace
import json
import unittest
from unittest.mock import patch

from packages.agent.context import NativeHistoryUnavailable, admission_seal_for, history_evidence
from packages.agent.runner import _InvocationLedger
from packages.agent.tests import test_native_journal as fixture
from packages.domain_api.invocation_channel import Authority


class ClaudeSealedReceiptTests(unittest.TestCase):
    def setUp(self):
        self.case=fixture.SealedJournalTests();self.case.setUp()
        self.addCleanup(self.case.doCleanups)

    def seed(self, *, defect=None):
        case=self.case
        case.begin_turn(1)
        journal=case.journal();case.assemble(journal)
        journal.admit_generation(journal._snapshot().digest,case.turn.invocation_scope)
        output=[copy.deepcopy(fixture.OPAQUE),{'type':'tool_use','id':fixture.CALL['call_id'],
            'name':fixture.CALL['name'],'input':copy.deepcopy(fixture.CALL['arguments'])}]
        journal.capture({'id':'response','type':'message','role':'assistant','model':'model',
            'content':output,'stop_reason':'tool_use','stop_sequence':None,'usage':{}})
        case.output=copy.deepcopy(output)
        case.store.append(case.cid,1,'stop')
        authority=Authority(scope=case.turn.invocation_scope,ledger=_InvocationLedger(case.store,case.turn))
        certified=authority.seal(.1)
        self.assertIsNotNone(certified)
        self.assertEqual(certified['admitted'],[])
        saved=case.store.records(case.cid)
        case.store.append(case.cid,1,'admission_seal',launch_id=case.turn.launch_id,
                          seal={'version':1,**certified,'through_seq':saved[-1]['seq']})
        saved=case.store.records(case.cid)
        end={'seq':saved[-1]['seq']+1,'turn':1,'type':'end','status':'cancelled'}
        evidence=history_evidence(saved+[end],turn=1,source_id='original-incomplete',complete=False,
            segment_sequences=(journal.request_admission['seq'],*journal.sequences))
        case.store.append(case.cid,1,'end',status='cancelled',history_evidence=evidence)
        self.assertIsNotNone(admission_seal_for(case.store.records(case.cid),1))
        if defect is not None:
            saved=case.store.records(case.cid)
            receipt=next(r for r in saved if r.get('capture',{}).get('source_response',{}).get('type')=='native_request_admission')
            complete=next(r for r in saved if r['type']=='private_segment' and r['segment']['complete'])
            capture=receipt['capture'];generation=capture['source_response']['generation']
            if defect=='version':capture['source_response']['version']=True
            elif defect=='prefix':capture['projected_prefix']['system']='changed policy'
            elif defect=='original_user':generation['admission']['snapshot']['current_exchange'][0]['text']='changed user'
            elif defect=='uuid':complete['segment']['source_id']='native-response-'+'0'*32
            elif defect=='account':complete['capture']['account_binding']='native-account-v1:sha256:'+'b'*64
            elif defect=='typed':generation['context_bindings'][0]['turn']=True
            elif defect=='tagged':capture['provider']='anthropic'
            elif defect=='duplicate':saved.insert(saved.index(complete),copy.deepcopy(receipt))
            elif defect=='orphan':saved.remove(complete)
            elif defect=='source_order':
                i,j=saved.index(receipt),saved.index(complete)
                saved[i],saved[j]=saved[j],saved[i]
            elif defect=='required':receipt['segment']['required_runtimes']=[case.runtime]
            elif defect=='compatible':receipt['segment']['compatible_runtimes'].append('codex-local')
            elif defect=='complete':receipt['segment']['complete']=True
            elif defect=='manifest':pass
            else:raise AssertionError(defect)
            for seq,record in enumerate(saved,1):record['seq']=seq
            seal=next(r for r in saved if r['type']=='admission_seal')
            seal['seal']['through_seq']=seal['seq']-1
            saved[-1]['history_evidence']=history_evidence(saved,turn=1,source_id='changed-incomplete',complete=False,
                segment_sequences=tuple(r['seq'] for r in saved if r['type']=='private_segment'
                                        and not (defect=='manifest' and r is receipt)))
            case.write_records(saved)
        case.original=case.store.records(case.cid)
        case.begin_turn(2)
        case.before=case.store.records(case.cid)

    def test_actual_receipt_exclusion_reuses_unchanged_full_history_oracle(self):
        case=self.case;case.seed=self.seed
        case.test_sealed_exclusion_imports_once_with_real_runner_callbacks_and_exact_opaque()
        sources=[r['seq'] for r in case.before if r['type']=='private_segment']
        records=case.store.records(case.cid)
        self.assertEqual(records[-2]['capture_sequences'],sources)
        self.assertEqual([r['seq'] for r in records[-1]['evidence']['private_segments']],sources)
        self.assertEqual(case.snapshot().source_private_segments,[r for r in case.before if r['type']=='private_segment'])

    def test_separate_consumer_receives_not_started_once_with_original_thinking(self):
        self.case.seed=self.seed
        self.case.test_separate_consumer_receives_not_started_once_through_production_gateway()

    def test_changed_receipt_response_manifest_or_shape_refuses_without_append(self):
        for defect in ('version','prefix','original_user','uuid','account','typed','tagged','duplicate','orphan',
                       'source_order','required','compatible','complete','manifest'):
            with self.subTest(defect=defect):
                test=type(self)();test.setUp()
                try:
                    test.seed(defect=defect)
                    with self.assertRaises(NativeHistoryUnavailable):test.case.journal()
                    self.assertEqual(test.case.store.records(test.case.cid),test.case.before)
                    test.case.effects.assert_not_called()
                finally:test.doCleanups()

    def test_receipt_fingerprint_mutation_refuses_before_import(self):
        self.seed();case=self.case
        snapshot=case.snapshot();data=json.loads(snapshot.payload)
        receipt_seq=next(r['seq'] for r in data['source_private_segments'] if not r['segment']['complete'])
        next(r for r in data['source_records'] if r['seq']==receipt_seq)['digest']='0'*64
        with patch.object(case.runner,'_native_snapshot',return_value=replace(snapshot,payload=json.dumps(data).encode())), \
                patch.object(case.runner,'_import_native_history',wraps=case.runner._import_native_history) as importer:
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        importer.assert_not_called()
        self.assertEqual(case.store.records(case.cid),case.before)

    def test_store_revalidates_receipt_under_lock_before_import_write(self):
        self.seed();case=self.case
        original=case.runner._import_native_history;changed=[]
        def race(*args,**kwargs):
            saved=case.store.records(case.cid)
            receipt=next(r for r in saved if r.get('capture',{}).get('source_response',{}).get('type')=='native_request_admission')
            receipt['capture']['source_response']['generation']['scope']['launch_id']='different-launch'
            case.write_records(saved);changed.extend(saved)
            return original(*args,**kwargs)
        with patch.object(case.runner,'_import_native_history',side_effect=race) as importer:
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        importer.assert_called_once()
        self.assertEqual(case.store.records(case.cid),changed)
        self.assertFalse(any(r['type']=='history_import' for r in changed))

    def test_import_write_failure_preserves_all_sources(self):
        self.seed();case=self.case
        with patch.object(case.store,'_append_log',side_effect=OSError('synthetic write failure')):
            with self.assertRaises(OSError):case.journal()
        self.assertEqual(case.store.records(case.cid),case.before)
        case.effects.assert_not_called()

    def test_attestation_failure_preserves_import_and_refuses_retry(self):
        self.case.seed=self.seed
        self.case.test_callback_failure_keeps_import_and_refuses_retry()

    def test_wrong_supersession_cannot_authorize_continuation(self):
        self.case.seed=self.seed
        self.case.test_wrong_supersession_appends_unusable_evidence_and_refuses()

    def test_refreshed_incomplete_snapshot_cannot_authorize_continuation(self):
        self.seed();case=self.case
        original=case.runner._native_snapshot
        def unavailable(*args,**kwargs):
            actual=original(*args,**kwargs)
            if any(r['type']=='history_evidence' for r in case.store.records(case.cid)):
                return replace(actual,complete=False)
            return actual
        with patch.object(case.runner,'_native_snapshot',side_effect=unavailable):
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
        records=case.store.records(case.cid)
        self.assertEqual(records[:len(case.before)],case.before)
        self.assertEqual([r['type'] for r in records[len(case.before):]],['history_import','history_evidence'])
        case.effects.assert_not_called()


if __name__=='__main__':unittest.main()
