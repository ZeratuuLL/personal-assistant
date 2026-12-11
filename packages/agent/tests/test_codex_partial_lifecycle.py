"""Actual Turns/child/consumer Stop and continuation, with synthetic transport."""
import json
import threading
import unittest
from unittest.mock import patch

from packages.agent.runtimes import codex_partial as codec
from packages.agent.tests import test_codex_app_server as controller
from packages.agent.tests import test_codex_gateway as gateway
from packages.agent.tests.test_codex_partial_producer import prefix
from packages.domain_api import dispatch


# The child consumes actual gateway frames incrementally. It never reads Store,
# constructs an app history, or emits a capture/consumption acknowledgement.
STREAMING_READ = '''reply=c.getresponse();data=b'';pending=b''
 while True:
  chunk=reply.read1(65536)
  if not chunk:break
  data+=chunk;pending+=chunk
  while b'\\n' in pending:
   line,pending=pending.split(b'\\n',1)
   if not line.startswith(b'data: '):continue
   event=json.loads(line[6:])
   if event['type'] in ('response.output_text.delta','response.refusal.delta'):
    send({'method':'item/agentMessage/delta','params':{'threadId':'thread','turnId':'native-turn-1','itemId':event['item_id'],'delta':event['delta']}})
 c.close()'''
STREAMING_SDK=controller.SDK.replace('reply=c.getresponse();data=reply.read();c.close()',STREAMING_READ)
STREAMING_SDK=STREAMING_SDK.replace("  for delta in (text[:2],text[2:]):\n   send({'method':'item/agentMessage/delta','params':{'threadId':'thread','turnId':'native-turn-1','itemId':item['id'],'delta':delta}})\n",'')


class PartialLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.case=controller.CodexControllerTests();self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.turns=self.case.runner_fixture()
        self.case.program.write_text(STREAMING_SDK)
        self.sent=threading.Event()

    def run_case(self, *, later=False, completed=True, status='cancelled'):
        case=self.case
        partial_number=2 if later else 1
        case.outputs=([[gateway.fixture.OPAQUE,gateway.fixture.call()]] if later else []) + [[],[gateway.message('Recovered')]]
        original=case.origin_server.RequestHandlerClass.do_POST
        raw=prefix(completed=completed)
        def serve(handler):
            if len(case.seen)+1 != partial_number:return original(handler)
            body=json.loads(handler.rfile.read(int(handler.headers['Content-Length'])))
            case.seen.append({'body':body})
            handler.send_response(200);handler.send_header('Content-Type','text/event-stream');handler.end_headers()
            try:
                handler.wfile.write(raw);handler.wfile.flush();self.sent.set()
                case.release.wait(8)
            except OSError:pass
        with patch.object(case.origin_server.RequestHandlerClass,'do_POST',serve), \
                patch.object(dispatch.execute,'start',side_effect=case.counter),patch.object(dispatch.trace,'record'):
            first=self.turns.start(case.cid,case.user)
            seen=[]
            if completed:
                while True:
                    item=first.get(timeout=10)
                    self.assertIsNotNone(item)
                    seen.append(item)
                    if item[0]=='text' and 'c1' in item[1]['text']:break
            else:self.assertTrue(self.sent.wait(5))
            self.assertTrue(self.turns._stop(case.cid,status))
            seen.extend(case.finished(first));case.release.set()
            records=case.store.records(case.cid)
            self.assertEqual(records[-1]['status'],status)
            self.assertNotIn('reply',records[-1])
            self.assertFalse(records[-1]['history_evidence']['complete'])
            partials=[r for r in records if r.get('capture',{}).get('source_response',{}).get('type')==codec.TYPE]
            self.assertEqual(len(partials),1,[(r['type'],r.get('error_code')) for r in records])
            self.assertFalse(case.controllers[0].gateway.failed)
            self.assertEqual(partials[0]['capture']['source_response']['generation']['ordinal'],partial_number)
            witnesses=[r for r in records if r['type']=='native_text_witness']
            self.assertEqual(len(witnesses),1)
            self.assertEqual(''.join(witnesses[0]['chunks']),'c1' if completed else '')
            self.assertEqual(case.effects,['call-1'] if later else [])
            old=list(records)
            next_events=case.finished(self.turns.start(case.cid,'Next user'))
        self.assertEqual(next_events[-1][0],'turn_completed',next_events)
        records=case.store.records(case.cid)
        self.assertEqual(records[:len(old)],old)
        self.assertEqual(len([r for r in records if r['type']=='history_import']),1)
        self.assertEqual(len([r for r in records if r['type']=='history_evidence']),1)
        self.assertEqual(records[-1]['reply'],'Recovered\n\n')
        self.assertTrue(records[-1]['history_evidence']['complete'])
        body=case.seen[-1]['body']
        self.assertEqual(sum(i=={'role':'assistant','content':'c1'} for i in body['input']),int(completed))
        generic=[i for i in body['input'] if 'assistant_observation' in str(i.get('content',''))]
        self.assertEqual(len(generic),int(not completed))
        source=partials[0]['capture']['source_response']['observation']
        for item in source['completed_reasoning']:self.assertEqual(sum(i==item for i in body['input']),1)
        self.assertEqual(sum(i=={'role':'user','content':'Next user'} for i in body['input']),1)
        if later:
            self.assertEqual(sum(i==gateway.fixture.OPAQUE for i in body['input']),1)
            self.assertEqual([i['call_id'] for i in body['input'] if i.get('type')=='function_call_output'],['call-1'])
        self.assertEqual(case.effects,['call-1'] if later else [])
        self.assertEqual(len(case.seen),partial_number+1)
        self.assertTrue(all(c.gateway.originated_requests==c.gateway.forwarded_requests for c in case.controllers))
        case.assert_runner_closed()

    def test_first_completed_reasoning_then_partial_text_stop_and_normal_next_send(self):
        self.run_case()

    def test_later_partial_keeps_prior_opaque_result_and_effect_once(self):
        self.run_case(later=True)

    def test_open_summary_interruption_is_generic_once_on_normal_next_send(self):
        self.run_case(completed=False,status='interrupted')

    def test_complete_capture_cancel_during_effect_keeps_known_outcome_on_next_send(self):
        case=self.case
        case.outputs=[[gateway.fixture.OPAQUE,gateway.fixture.call()],[gateway.message('Recovered')]]
        started,release=threading.Event(),threading.Event()
        self.addCleanup(release.set)
        class Running:
            def cancel(self):release.set()
            def wait(self):
                started.set();release.wait(5)
                return {'status':'cancelled','exit_code':130,'output':{},'stderr':''}
        def begin(*args,**kwargs):
            case.effects.append('call-1');return Running()
        with patch.object(dispatch.execute,'start',side_effect=begin),patch.object(dispatch.trace,'record'):
            stream=self.turns.start(case.cid,case.user)
            self.assertTrue(started.wait(5))
            self.turns.cancel(case.cid);case.finished(stream)
            old=case.store.records(case.cid)
            self.assertEqual(old[-1]['status'],'cancelled')
            self.assertNotIn('reply',old[-1])
            self.assertFalse(any(r.get('capture',{}).get('source_response',{}).get('type')==codec.TYPE for r in old))
            self.assertEqual(len([r for r in old if r['type']=='tool_result']),1)
            events=case.finished(self.turns.start(case.cid,'Next user'))
        self.assertEqual(events[-1][0],'turn_completed',events)
        self.assertEqual(case.effects,['call-1'])
        final=case.seen[-1]['body']['input']
        self.assertEqual(sum(i==gateway.fixture.OPAQUE for i in final),1)
        self.assertEqual([i['call_id'] for i in final if i.get('type')=='function_call_output'],['call-1'])
        self.assertEqual(case.store.records(case.cid)[:len(old)],old)
        case.assert_runner_closed()


class ControllerCancellationTests(unittest.TestCase):
    def setUp(self):
        self.case=controller.CodexControllerTests();self.case.setUp()
        self.addCleanup(self.case.doCleanups)

    def test_plain_controller_stop_is_unsuccessful_but_not_protocol_fatal(self):
        self.case.program.write_text('import sys,time\nsys.stdin.readline()\ntime.sleep(5)\n')
        timer=threading.Timer(.05,self.case.driver.cancel);timer.start();self.addCleanup(timer.join)
        final=self.case.run_driver([])
        self.assertFalse(final.ok)
        self.assertFalse(self.case.driver.gateway.failed)
        self.assertEqual(self.case.seen,[])

    def test_parser_failure_latched_before_finally_receives_later_stop(self):
        self.case.program.write_text("import sys\nsys.stdin.readline()\nprint('not-json',flush=True)\n")
        import selectors
        factory=selectors.DefaultSelector
        def selector():
            value=factory();close=value.close
            def stopped_close():
                self.case.driver.cancel();close()
            value.close=stopped_close
            return value
        with patch('packages.agent.runtimes.codex_app_server.selectors.DefaultSelector',side_effect=selector):
            self.assertFalse(self.case.run_driver([]).ok)
        self.assertTrue(self.case.driver.gateway.failed)
        self.assertEqual(self.case.seen,[])

    def test_confirm_completion_storage_failure_after_stop_remains_fatal(self):
        case=self.case
        case.outputs=[[gateway.message('Captured answer')]]
        model_gateway=case.driver.gateway
        confirm=model_gateway.confirm_completion
        def unavailable():
            case.driver.cancel()
            raise OSError('synthetic source storage unavailable')
        def confirmation(*args):
            with patch.object(model_gateway.journal,'inspect',side_effect=unavailable) as inspect:
                try:return confirm(*args)
                finally:inspect.assert_called_once_with()
        with patch.object(model_gateway,'confirm_completion',side_effect=confirmation), \
                patch.object(model_gateway.journal,'finish',wraps=model_gateway.journal.finish) as finish:
            final=case.run_driver([])
        self.assertFalse(final.ok)
        self.assertTrue(case.driver._cancel.is_set())
        self.assertTrue(model_gateway.failed)
        finish.assert_called_once_with(complete=False)
        self.assertEqual(len(case.seen),1)
        self.assertEqual(case.effects,[])
        self.assertEqual(len(case.captured_responses(case.store.records(case.cid))),1)
        self.assertFalse(model_gateway._thread.is_alive())
        self.assertIsNotNone(case.child.poll())

    def test_eof_without_stop_is_fatal(self):
        self.case.program.write_text('import sys\nsys.stdin.readline()\n')
        self.assertFalse(self.case.run_driver([]).ok)
        self.assertTrue(self.case.driver.gateway.failed)
        self.assertFalse(self.case.driver._cancel.is_set())

    def test_setup_timeout_without_stop_is_fatal(self):
        self.case.program.write_text('import sys,time\nsys.stdin.readline()\ntime.sleep(5)\n')
        with patch('packages.agent.runtimes.codex_app_server.SETUP_SECONDS',.01):
            self.assertFalse(self.case.run_driver([]).ok)
        self.assertTrue(self.case.driver.gateway.failed)
        self.assertFalse(self.case.driver._cancel.is_set())


if __name__=='__main__':unittest.main()
