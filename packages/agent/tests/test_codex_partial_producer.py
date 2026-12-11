"""Production receipts and partial captures from an isolated loopback consumer."""
import base64
import copy
import json
import threading
import time
import unittest
import zlib
from unittest.mock import Mock, patch

from packages.agent.context import NativeHistoryUnavailable, history_digest
from packages.agent.runtimes.base import NativeServices
from packages.agent.runtimes import codex_partial as codec
from packages.agent.runtimes import codex_journal
from packages.agent.runtimes.native_protocol import NativeProtocolError
from packages.agent.tests import test_codex_gateway as fixture
from packages.agent.tests.test_codex_partial import created, encode, reasoning_events, text_events
from packages.domain_api import dispatch


def services_with(original, **changes):
    fields={name:getattr(original,name) for name in ('invocation_env','refresh_snapshot','inspect_snapshot',
        'append_segment','import_public_history','attest_history','finish_capture')}
    return NativeServices(**{**fields,**changes})


def prefix(*, completed=True):
    values=[created(),*reasoning_events(summary='Observed summary',done=completed)]
    if completed:values+=text_events(index=1,text='c1')
    return encode(values)


class PartialProducerTests(unittest.TestCase):
    def setUp(self):
        self.case=fixture.CodexGatewayTests();self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.payload=prefix()
        self.sent=threading.Event()

    def source(self):
        return [r for r in self.case.store.records(self.case.cid)
                if r.get('capture',{}).get('source_response',{}).get('type')==codec.TYPE]

    def stream(self):
        owner=self
        def serve(handler):
            body=json.loads(handler.rfile.read(int(handler.headers['Content-Length'])))
            owner.case.seen.append({'body':body})
            handler.send_response(owner.case.status);handler.send_header('Content-Type','text/event-stream')
            payload=owner.payload
            if owner.case.gzip_response:
                handler.send_header('Content-Encoding','gzip')
                compressor=zlib.compressobj(wbits=16+zlib.MAX_WBITS)
                payload=compressor.compress(payload)+compressor.flush(zlib.Z_SYNC_FLUSH)
            handler.end_headers()
            try:
                handler.wfile.write(payload);handler.wfile.flush();owner.sent.set()
                owner.case.release.wait(5)
            except OSError:pass
        p=patch.object(self.case.origin_server.RequestHandlerClass,'do_POST',serve)
        p.start();self.addCleanup(p.stop)

    def stopped(self, *, durable=True, status='cancelled'):
        self.stream()
        connection,response=self.case.request(read=False)
        self.assertTrue(self.sent.wait(2))
        received=b''
        target=b'c1' if b'c1' in self.payload else b'Observed summary'
        while target not in received:
            chunk=response.read1(65536)
            if not chunk:break
            received+=chunk
        stop=self.case.store.append(self.case.cid,1,'stop',status=status) if durable else None
        self.case.gateway.stop_admission()
        try:self.case.gateway.close()
        finally:
            self.case.release.set();response.close();connection.close()
        return stop,received

    def test_first_receipt_precedes_forward_and_partial_has_exact_closed_source(self):
        stop,received=self.stopped()
        self.assertIn(b'c1',received)
        record=self.source()[0];source=record['capture']['source_response']
        rows=self.case.store.records(self.case.cid)
        receipt=next(r for r in rows if r.get('capture',{}).get('source_response',{}).get('type')==codec.ADMISSION_TYPE)
        self.assertEqual(source['request_admission'],{'seq':receipt['seq'],'digest':history_digest(receipt)})
        self.assertEqual(source['generation'],receipt['capture']['source_response']['generation'])
        self.assertEqual(source['generation']['request'],self.case.seen[0]['body'])
        self.assertEqual(source['closure']['stop'],{'seq':stop['seq'],'digest':history_digest(stop)})
        self.assertEqual(base64.b64decode(source['fragment']['data']),self.payload)
        self.assertEqual(codec.validate_observation(source),source['observation'])
        self.assertEqual(source['observation']['public'],[
            {'type':'assistant_observation','kind':'reasoning_summary','text':'Observed summary','status':'interrupted'},
            {'type':'assistant','text':'c1'}])
        self.assertEqual(record['segment']['response']['output'],[])
        self.assertFalse(record['segment']['complete'])
        self.assertFalse(self.case.finishes[-1]['complete'])
        self.assertFalse(self.case.gateway.failed)
        self.assertEqual(self.case.gateway.journal.sequences,[])
        self.assertEqual(self.case.effects,[])
        self.assertFalse(self.case.gateway._handlers)
        self.assertFalse(self.case.gateway._thread.is_alive())
        self.assertFalse(any(r['type'] in ('end','history_import','history_evidence') for r in rows))

    def test_open_summary_is_saved_without_replayable_encrypted_fragment(self):
        self.payload=prefix(completed=False)
        self.stopped(status='interrupted')
        source=self.source()[0]['capture']['source_response']
        self.assertEqual(source['observation']['completed_reasoning'],[])
        self.assertEqual(source['observation']['assistant_chunks'],[])

    def test_stopped_gzip_prefix_preserves_exact_decoded_source_without_claiming_completion(self):
        self.case.gzip_response=True
        self.stopped()
        record=self.source()[0]
        self.assertEqual(base64.b64decode(record['capture']['source_response']['fragment']['data']),self.payload)
        self.assertFalse(record['segment']['complete'])
        self.assertEqual(self.case.gateway._captured_response_count,0)
        self.assertFalse(self.case.finishes[-1]['complete'])

    def test_later_generation_preserves_prior_opaque_actual_result_and_one_effect(self):
        self.assertEqual(self.case.request()[0],200)
        with patch.object(dispatch.execute,'start',side_effect=self.case.counter):
            self.case.gateway.invoke(self.case.params(fixture.fixture.call()))
        self.stopped()
        source=self.source()[0]['capture']['source_response']
        self.assertEqual(source['generation']['ordinal'],2)
        self.assertEqual(len(source['generation']['prior_captures']),1)
        items=source['generation']['request']['input']
        self.assertIn(fixture.fixture.OPAQUE,items)
        self.assertEqual([i['call_id'] for i in items if i.get('type')=='function_call_output'],['call-1'])
        self.assertEqual(self.case.effects,['call-1'])
        rows=self.case.store.records(self.case.cid)
        receipts=[r for r in rows if r.get('capture',{}).get('source_response',{}).get('type')==codec.ADMISSION_TYPE]
        self.assertEqual(len(receipts),2)
        self.assertNotEqual(receipts[0]['segment']['source_id'],receipts[1]['segment']['source_id'])

    def test_receipt_ack_write_and_race_failures_never_forward(self):
        for defect in ('write','wrong-ack','bool-ack','race'):
            with self.subTest(defect=defect):
                case=fixture.CodexGatewayTests();case.setUp()
                try:
                    append=case.gateway.journal.services.append_segment
                    def changed(**fields):
                        if defect=='write':raise OSError('synthetic failure')
                        seq=append(**fields)
                        if defect=='race':case.store.append(case.cid,1,'stop',status='cancelled')
                        return True if defect=='bool-ack' else seq+1 if defect=='wrong-ack' else seq
                    case.gateway.journal.services=services_with(case.services,append_segment=changed)
                    self.assertEqual(case.request()[0],403)
                    self.assertEqual(case.seen,[]);self.assertEqual(case.effects,[])
                    self.assertTrue(case.gateway.failed)
                    self.assertEqual(len([r for r in case.store.records(case.cid) if r.get('capture')]),int(defect!='write'))
                finally:case.doCleanups()

    def test_without_durable_stop_generic_cleanup_retains_raw_but_not_observation(self):
        self.stopped(durable=False)
        self.assertEqual(self.source(),[])
        self.assertTrue(self.case.gateway.failed)
        self.assertTrue(any(p.read_bytes()==self.payload for p in self.case.gateway._fragments.iterdir()))

    def test_parser_failure_stays_fatal_after_later_stop(self):
        self.payload+=encode([{'type':'unknown_event'}]);self.stream();self.case.release.set()
        self.assertEqual(self.case.request()[0],200)
        self.assertTrue(self.case.gateway.failed)
        self.case.store.append(self.case.cid,1,'stop',status='cancelled')
        self.case.gateway.close()
        self.assertEqual(self.source(),[])
        self.assertTrue(any(b'unknown_event' in p.read_bytes() for p in self.case.gateway._fragments.iterdir()))

    def test_partial_write_failure_keeps_fsynced_bytes_and_no_success_proof(self):
        append=self.case.gateway.journal.services.append_segment
        def changed(**fields):
            if fields['capture'].source_response.get('type')==codec.TYPE:raise OSError('synthetic partial failure')
            return append(**fields)
        self.case.gateway.journal.services=services_with(self.case.services,append_segment=changed)
        with self.assertRaises(OSError):self.stopped()
        self.assertEqual(self.source(),[]);self.assertEqual(self.case.finishes,[])
        self.assertTrue(self.case.gateway.failed)
        self.assertTrue(any(p.read_bytes()==self.payload for p in self.case.gateway._fragments.iterdir()))

    def test_non200_and_incomplete_drain_do_not_certify_partial(self):
        self.case.status=503;self.case.release.set()
        self.assertEqual(self.case.request()[0],503)
        self.case.store.append(self.case.cid,1,'stop',status='cancelled');self.case.gateway.close()
        self.assertTrue(self.case.gateway.failed);self.assertEqual(self.source(),[])

    def test_complete_capture_wrong_ack_cannot_release_executable_frames(self):
        append=self.case.gateway.journal.services.append_segment
        def changed(**fields):
            seq=append(**fields)
            return seq+1 if fields['complete'] else seq
        self.case.gateway.journal.services=services_with(self.case.services,append_segment=changed)
        status,raw=self.case.request()
        self.assertEqual(status,200)
        self.assertNotIn(b'function_call',raw)
        self.assertTrue(self.case.gateway.failed)
        self.assertEqual(self.case.effects,[])
        with self.assertRaises(NativeProtocolError):self.case.gateway.invoke(self.case.params(fixture.fixture.call()))

    def test_generation_changed_after_admission_cannot_append_partial(self):
        capture=self.case.gateway.journal.capture_partial
        def changed(**fields):
            self.case.gateway.journal.generation['scope']['launch_id']='foreign'
            return capture(**fields)
        with patch.object(self.case.gateway.journal,'capture_partial',side_effect=changed),self.assertRaises(NativeHistoryUnavailable):
            self.stopped()
        self.assertEqual(self.source(),[])
        self.assertTrue(self.case.gateway.failed)

    def test_trailing_unknown_bytes_and_executable_partial_refuse_classification(self):
        journal=self.case.gateway.journal
        journal.assemble(self.case.native(journal));journal.admit_generation('classified.sse')
        self.case.store.append(self.case.cid,1,'stop',status='cancelled')
        values=[self.payload+b'event: response.output_text.delta\ndata: {',
                self.payload+encode([{'type':'unknown_event'}]),
                encode([created(),{'type':'response.output_item.added','output_index':0,
                    'item':{**fixture.fixture.call(),'status':'in_progress','arguments':''}}])]
        for raw in values:
            with self.subTest(size=len(raw)),self.assertRaises(ValueError):
                self.case.gateway._stopped_prefix(raw,'classified.sse','identity')
        self.assertIsNone(self.case.gateway._partial_pending)
        self.assertEqual(self.source(),[])

    def test_tool_projection_reuse_never_crosses_validation_calls(self):
        journal=self.case.gateway.journal
        journal.assemble(self.case.native(journal));journal.admit_generation('tools.sse')
        snapshot=journal.admission
        original=codex_journal.visible_tools
        with patch.object(codex_journal,'visible_tools',wraps=original) as project:
            codex_journal.validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence)
            codex_journal.validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence)
            self.assertEqual(project.call_count,2)
        def changed(public):
            tools=copy.deepcopy(original(public));tools[0]['description']='changed maintained declaration'
            return tools
        with patch.object(codex_journal,'visible_tools',side_effect=changed),self.assertRaises(NativeHistoryUnavailable):
            codex_journal.validate_admitted_request(snapshot,receipt_sequence=snapshot.sequence)
        self.assertEqual(self.case.seen,[])

    def test_stalled_write_deadline_and_stop_both_prevent_late_sends(self):
        conn=Mock();conn.sock.send.side_effect=BlockingIOError()
        with patch('packages.agent.runtimes.codex_gateway.select.select',return_value=([],[],[])):
            with self.assertRaises(TimeoutError):self.case.gateway._send(conn,b'payload',time.monotonic()+.01)
        self.assertGreater(conn.sock.send.call_count,0)
        conn.sock.send.reset_mock()
        self.case.gateway.stop_admission()
        with self.assertRaises(NativeProtocolError):self.case.gateway._send(conn,b'payload',time.monotonic()+1)
        conn.sock.send.assert_not_called()

    def test_unconfirmed_handler_drain_retains_partial_candidate_without_appending(self):
        release=threading.Event();worker=threading.Thread(target=release.wait)
        worker.start();self.case.gateway._handlers.add(worker)
        self.addCleanup(worker.join);self.addCleanup(release.set)
        try:
            with patch('packages.agent.runtimes.codex_gateway.DRAIN_SECONDS',.05),self.assertRaises(RuntimeError):self.stopped()
            self.assertEqual(self.source(),[])
            self.assertTrue(self.case.gateway.failed)
            self.assertTrue(any(p.read_bytes()==self.payload for p in self.case.gateway._fragments.iterdir()))
        finally:
            self.case.gateway._handlers.discard(worker)


class ReconciliationFailureTests(unittest.TestCase):
    def fixture(self):
        from packages.agent.tests import test_history_codex_partial as reader
        source=reader.CodexPartialHistoryTests();self.addCleanup(source.doCleanups)
        case,_,_,_=source.fixture(completed_reasoning=True)
        case.turn=2;case.scope={**case.scope,'turn':2,'launch_id':'launch-2'}
        case.store.append(case.cid,2,'launch',runtime='codex-local',model='model',launch_id='launch-2',
            native_pair={'provider':'openai','wire_format':'openai-native-v1'},invocation_scope=case.scope)
        def importer(**fields):return case.store.import_public_history(case.cid,**fields)['seq']
        def attester(**fields):
            from packages.agent.context import history_evidence
            turn=fields.pop('target_turn');supersedes=fields.pop('supersedes')
            evidence=history_evidence(case.store.records(case.cid),turn=turn,**fields)
            return case.store.attest_history(case.cid,turn,evidence,supersedes=supersedes)['seq']
        case.services=services_with(case.services,import_public_history=importer,attest_history=attester)
        return case

    def test_failed_import_preserves_sources_and_propagates_without_retry(self):
        case=self.fixture();before=case.store.records(case.cid)
        with patch.object(case.store,'import_public_history',side_effect=OSError('synthetic import failure')) as callback:
            with self.assertRaises(OSError):case.journal()
            self.assertEqual(callback.call_count,1)
        self.assertEqual(case.store.records(case.cid),before)

    def test_failed_attestation_keeps_import_and_next_preparation_refuses_retry(self):
        case=self.fixture();before=case.store.records(case.cid)
        with patch.object(case.store,'attest_history',side_effect=OSError('synthetic attestation failure')) as callback:
            with self.assertRaises(OSError):case.journal()
            self.assertEqual(callback.call_count,1)
        after=case.store.records(case.cid)
        self.assertEqual(after[:len(before)],before)
        self.assertEqual(after[-1]['type'],'history_import')
        with patch.object(case.store,'import_public_history') as importer,patch.object(case.store,'attest_history') as attester:
            with self.assertRaises(NativeHistoryUnavailable):case.journal()
            importer.assert_not_called();attester.assert_not_called()
        self.assertEqual(case.store.records(case.cid),after)


if __name__=='__main__':unittest.main()
