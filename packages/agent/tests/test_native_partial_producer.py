"""Actual local transport closure produces evidence, never a completed reply."""
import base64
import unittest
from unittest.mock import Mock

from packages.agent import native_partial
from packages.agent.context import history_digest
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.base import NativeServices
from packages.agent.tests import test_native_gateway as fixture
from packages.agent.tests.test_native_protocol import frame


def prefix():
    return b''.join([
        frame('message_start',message={'id':'synthetic-partial','type':'message','role':'assistant',
            'model':'model','content':[],'usage':{},'stop_reason':None,'stop_sequence':None}),
        frame('content_block_start',index=0,content_block={'type':'text','text':''}),
        frame('content_block_delta',index=0,delta={'type':'text_delta','text':'c1'}),
        frame('content_block_stop',index=0),
        frame('content_block_start',index=1,content_block={'type':'text','text':''}),
        frame('content_block_delta',index=1,delta={'type':'text_delta','text':'open suffix'}),
    ])


class PartialProducerTests(unittest.TestCase):
    setUp = fixture.GatewayTests.setUp
    snapshot = fixture.GatewayTests.snapshot
    append_segment = fixture.GatewayTests.append_segment
    native = fixture.GatewayTests.native
    request = fixture.GatewayTests.request
    source = fixture.GatewayTests.source
    assembled = fixture.GatewayTests.assembled
    tool_round = fixture.GatewayTests.tool_round

    def stopped(self, *, status='cancelled', durable=True):
        self.streaming=True
        self.partial_prefix=prefix()
        connection,response=self.request('/v1/messages',self.assembled(),read=False)
        received=b''
        while b'open suffix' not in received:
            received+=response.read1(4096)
        stop = self.store.append(self.cid,1,'stop',status=status) if durable else None
        try:
            self.gateway.close()
        finally:
            self.release.set();response.close();connection.close()
        return stop

    def partials(self):
        return [r for r in self.store.records(self.cid)
                if r.get('capture',{}).get('source_response',{}).get('type')==native_partial.TYPE]

    def services_with(self, **changes):
        fields={name:getattr(self.services,name) for name in (
            'invocation_env','refresh_snapshot','inspect_snapshot','append_segment',
            'import_public_history','attest_history','finish_capture')}
        return NativeServices(**{**fields,**changes})

    def test_durable_cancel_produces_exact_prefix_only_after_drain(self):
        stop=self.stopped()
        records=self.partials()
        self.assertEqual(len(records),1)
        record=records[0];source=record['capture']['source_response']
        self.assertEqual(source['closure']['stop'],{'seq':stop['seq'],'digest':history_digest(stop)})
        self.assertEqual(base64.b64decode(source['fragment']['data']),prefix())
        self.assertEqual(source['observation']['public'],[
            {'type':'assistant','text':'c1\n\n'},{'type':'assistant','text':'open suffix'}])
        self.assertEqual(native_partial.validate_observation(source),source['observation'])
        self.assertFalse(record['segment']['complete'])
        self.assertEqual(record['segment']['response']['output'],[])
        self.assertEqual(self.gateway.journal.sequences,[])
        self.assertEqual(self.gateway._captured_response_count,0)
        self.assertFalse(self.finishes[-1]['complete'])
        self.assertIn(record['seq'],self.finishes[-1]['segment_sequences'])
        self.assertFalse(self.gateway._thread.is_alive())
        self.assertEqual(self.executions,[])
        self.assertFalse(any(r['type'] in ('history_import','history_evidence','end') for r in self.store.records(self.cid)))

    def test_durable_interruption_uses_its_actual_stop_reference(self):
        stop=self.stopped(status='interrupted')
        self.assertEqual(self.partials()[0]['capture']['source_response']['closure']['stop']['seq'],stop['seq'])

    def test_generic_cleanup_without_durable_stop_cannot_become_partial(self):
        self.stopped(durable=False)
        self.assertEqual(self.partials(),[])
        self.assertTrue(self.gateway.failed)
        self.assertTrue(list(self.gateway._fragments.iterdir()))

    def test_prior_actual_effect_is_not_replayed_by_partial_capture(self):
        call=self.tool_round('weather',{'operation':'search','query':'Seattle'},'before-partial')
        self.assertEqual(self.request('/invoke',call,authorized=True)[0],200)
        self.assertEqual(len(self.executions),1)
        self.stopped()
        source=self.partials()[0]['capture']['source_response']
        self.assertEqual(source['generation']['ordinal'],2)
        self.assertEqual(len(source['generation']['prior_captures']),1)
        messages=source['generation']['request']['messages']
        results=[b for m in messages if isinstance(m['content'],list)
                 for b in m['content'] if b.get('type')=='tool_result']
        self.assertEqual([b['tool_use_id'] for b in results],[call['call_id']])
        self.assertEqual(len(self.executions),1)
        self.assertFalse(self.finishes[-1]['complete'])

    def test_parser_failure_remains_fatal_after_later_stop(self):
        self.payload=prefix()+frame('unknown_event',private='synthetic')
        status,_=self.request('/v1/messages',self.assembled())
        self.assertEqual(status,200)
        self.assertTrue(self.gateway.failed)
        self.store.append(self.cid,1,'stop',status='cancelled')
        self.gateway.close()
        self.assertEqual(self.partials(),[])
        self.assertTrue(any(b'unknown_event' in path.read_bytes() for path in self.gateway._fragments.iterdir()))

    def test_opaque_tool_and_trailing_bytes_refuse_classification(self):
        # These cases are pure classification over actual admitted source. No
        # record is appended merely because a Stop exists.
        self.assembled()
        snapshot=self.snapshot(provider='anthropic',wire_format='anthropic-native-v1')
        self.gateway.journal.admit_generation(snapshot.digest, self.scope)
        self.store.append(self.cid,1,'stop',status='cancelled')
        additions=[frame('content_block_start',index=2,content_block={'type':'thinking','thinking':'private','signature':'sig'}),
                   frame('content_block_start',index=2,content_block={'type':'tool_use','id':'unexecuted','name':'weather','input':{}}),
                   b'event: content_block_delta\ndata: {']
        for extra in additions:
            with self.subTest(extra_kind=extra[:25]),self.assertRaises(ValueError):
                self.gateway._stopped_prefix(prefix()+frame('content_block_stop',index=1)+extra,'retained.sse','identity')
        self.assertIsNone(self.gateway._partial_pending)
        self.assertEqual(self.partials(),[])
        self.assertEqual(self.executions,[])

    def test_partial_append_failure_keeps_raw_fragment_and_cannot_finish(self):
        append=self.gateway.journal.services.append_segment
        def failed(**fields):
            if fields['capture'].source_response.get('type')==native_partial.TYPE:
                raise OSError('synthetic storage failure')
            return append(**fields)
        self.gateway.journal.services=self.services_with(append_segment=failed)
        with self.assertRaises(OSError):
            self.stopped()
        self.assertEqual(self.partials(),[])
        self.assertEqual(self.finishes,[])
        self.assertTrue(any(path.read_bytes()==prefix() for path in self.gateway._fragments.iterdir()))
        self.assertFalse(self.gateway._thread.is_alive())
        self.assertEqual(self.executions,[])

    def test_non200_then_later_stop_never_becomes_observation(self):
        self.upstream_status=503
        self.assertEqual(self.request('/v1/messages',self.assembled())[0],503)
        self.store.append(self.cid,1,'stop',status='cancelled')
        self.gateway.close()
        self.assertTrue(self.gateway.failed)
        self.assertEqual(self.partials(),[])
        self.assertFalse(self.finishes[-1]['complete'])
        self.assertEqual(self.executions,[])

    def test_partial_without_reader_witness_and_seal_cannot_reconcile(self):
        self.stopped()
        self.store.append(self.cid,1,'end',status='cancelled',next_actor='user')
        self.store.append(self.cid,2,'user',text='next input',next_actor='agent')
        self.turn=2
        from packages.agent.runtimes.native_journal import prepare_snapshot
        imported,attested=Mock(),Mock()
        services=self.services_with(import_public_history=imported,attest_history=attested)
        with self.assertRaises(NativeHistoryUnavailable):
            prepare_snapshot(services,turn=2,provider='anthropic',runtime='claude-code-local',
                wire_format='anthropic-native-v1',validate_captures=self.gateway.journal._captures)
        imported.assert_not_called()
        attested.assert_not_called()


if __name__=='__main__':
    unittest.main()
