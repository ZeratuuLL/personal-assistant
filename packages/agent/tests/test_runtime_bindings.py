"""Provider-bound runner fixtures and conservative native history handoff checks."""
import json
import sys
import threading
import unittest
from unittest.mock import Mock, patch

from packages.agent.tests.kit import REPO, Workspace
from packages.agent.tests.test_api_loop import RUNTIMES, Scripted, reply
from packages.agent import runtimes
from packages.agent.credentials import ApiKey, ApiKeyRequired
from packages.agent.model_catalog import Catalogs
from packages.agent.runner import Turns, recover
from packages.agent.runtimes.base import Final, Launch, Native, Text
from packages.agent.store import Store
from packages.agent.server import Server
import httpx


class BindingCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.store = Store(self.ws.home)

    def turns(self, lookup):
        turns = Turns(self.store, str(REPO), lookup)
        self.addCleanup(turns.shutdown)
        return turns

    def finish(self, stream):
        events = []
        while (event := stream.get(timeout=5)) is not None:
            events.append(event)
        return events

    def runtime(self, cls, *scripts, **options):
        return cls(transport=Scripted(*scripts), evidence=lambda *_: None,
                   key_loader=lambda _: ApiKey('fixture-secret'), **options)

    def create(self, runtime):
        model = runtime.catalog[0]
        return self.store.create(runtime.name, model.id, model.default_effort)['id']


class ProviderBindingTests(BindingCase):
    def test_both_offline_catalogs_are_registered_without_reading_keys(self):
        with patch.object(runtimes, '_replaced', None), patch('packages.agent.credentials.get_api_key') as keys:
            listed = {r.name: r for r in runtimes.available()}
            self.assertIn('openai-api', listed)
            self.assertIn('anthropic-api', listed)
            catalogs = Catalogs(runtimes.get, str(REPO))
            for name in ('openai-api', 'anthropic-api'):
                catalog = catalogs.get(name)
                self.assertEqual(catalog['status'], 'ok')
                self.assertTrue(catalog['models'])
                self.assertEqual(catalog['models'][0]['id'], listed[name].catalog[0].id)
            keys.assert_not_called()

    def test_missing_key_then_replacement_same_chat_and_real_loop_history(self):
        for cls in RUNTIMES:
            with self.subTest(provider=cls.provider):
                runtime = self.runtime(cls, reply(cls.provider, ['before ', ('load', 'expand_skill_details', {'name': 'weather'})]),
                                       reply(cls.provider, ['after']))
                runtime.key_loader = Mock(side_effect=[ApiKeyRequired(), ApiKey('fixture-secret')])
                turns = self.turns(lambda _: runtime)
                conversation = self.create(runtime)
                first = self.finish(turns.start(conversation, 'question'))
                self.assertEqual(first[-1][1]['error_code'], 'api_key_required')
                self.assertEqual(runtime.transport.requests, [])
                second = self.finish(turns.start(conversation, 'try now'))
                self.assertEqual(second[-1][0], 'turn_completed')
                records = self.store.records(conversation)
                end = records[-1]
                self.assertEqual(end['reply'], 'before after')
                self.assertEqual([e['type'] for e in end['history']], ['assistant', 'tool_call', 'tool_result', 'assistant'])
                self.assertTrue(any(r['type'] == 'usage' and r['data']['cost_usd'] for r in records))
                self.assertNotIn('fixture-secret', json.dumps(records))
                self.assertEqual(runtime.key_loader.call_count, 2)

    def test_registered_provider_http_selection_and_missing_key_stream(self):
        live = {cls.name: self.runtime(cls, reply(cls.provider, ['answer'])) for cls in RUNTIMES}
        for runtime in live.values():
            runtime.key_loader = Mock(side_effect=[ApiKeyRequired(), ApiKey('fixture-secret')])
        turns = self.turns(live.get)
        with patch.object(runtimes, '_replaced', live):
            server = Server(0, self.store, turns)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                with httpx.Client(base_url='http://127.0.0.1:' + str(server.server_port), trust_env=False) as client:
                    self.assertTrue(all(r['installed'] for r in client.get('/v1/runtimes').json()['runtimes']))
                    first = live['openai-api'].catalog[0]
                    created = client.post('/v1/conversations', json={'runtime': 'openai-api',
                                          'model': first.id, 'effort': first.default_effort})
                    self.assertEqual(created.status_code, 201)
                    url = '/v1/conversations/' + created.json()['id']
                    for name, runtime in live.items():
                        model = runtime.catalog[0]
                        changed = client.post(url + '/settings', json={'runtime': name, 'model': model.id,
                                                                      'effort': model.default_effort})
                        self.assertEqual(changed.status_code, 200)
                        failed = client.post(url + '/turns', json={'text': 'question'})
                        self.assertIn('"error_code": "api_key_required"', failed.text)
                        self.assertEqual(runtime.transport.requests, [])
                        success = client.post(url + '/turns', json={'text': 'try now'})
                        self.assertIn('event: turn_completed', success.text)
                        self.assertIn('event: text', success.text)
            finally:
                server.shutdown()
                server.server_close()
                worker.join()

    def test_provider_switch_and_restart_preserve_public_history_without_replay(self):
        live = {cls.name: self.runtime(cls, reply(cls.provider, ['answer ' + cls.provider]),
                                     reply(cls.provider, ['followup'])) for cls in RUNTIMES}
        first = live['openai-api']
        conversation = self.create(first)
        turns = self.turns(live.get)
        self.finish(turns.start(conversation, 'first question'))
        for name in ('anthropic-api', 'openai-api'):
            runtime = live[name]
            model = runtime.catalog[0]
            self.store.set_settings(conversation, model.id, model.default_effort, runtime=name)
            resumed = self.turns(live.get)
            recover(self.store)
            self.assertEqual(self.finish(resumed.start(conversation, 'compare'))[-1][0], 'turn_completed')
            payload = json.dumps(runtime.transport.requests[-1])
            self.assertIn('first question', payload)
            self.assertIn('answer openai', payload)
        self.assertIn('answer anthropic', json.dumps(first.transport.requests[-1]))
        self.assertEqual(len([r for r in self.store.records(conversation) if r['type'] == 'end']), 3)

    def test_stop_preserves_partial_write_result_and_next_provider_request(self):
        for cls in RUNTIMES:
            with self.subTest(provider=cls.provider):
                started, stopped = threading.Event(), threading.Event()
                partial = {'status': 'error', 'error': 'cancelled', 'uncertain': True, 'created_id': 'once'}
                class Call:
                    def cancel(self):
                        stopped.set()
                    def wait(self):
                        started.set()
                        if not stopped.wait(5):
                            raise AssertionError('stop not delivered')
                        return partial
                registry = Mock()
                registry.begin.return_value = Call()
                runtime = self.runtime(cls, reply(cls.provider, [('write', 'calendar_write', {'title': 'once'})]),
                                       reply(cls.provider, ['checked']), registry=registry)
                turns = self.turns(lambda _: runtime)
                conversation = self.create(runtime)
                stream = turns.start(conversation, 'write once')
                self.assertTrue(started.wait(5))
                self.assertTrue(turns.cancel(conversation))
                self.assertEqual(self.finish(stream)[-1][0], 'turn_cancelled')
                records = self.store.records(conversation)
                result = next(r for r in records if r['type'] == 'tool_result')
                self.assertEqual(result['result'], partial)
                self.assertEqual(result['outcome'], 'uncertain')
                self.assertNotIn('reply', records[-1])
                self.assertNotIn('history', records[-1])
                self.assertEqual(self.finish(turns.start(conversation, 'what happened?'))[-1][0], 'turn_completed')
                self.assertIn('created_id', json.dumps(runtime.transport.requests[-1]))
                self.assertIn('once', json.dumps(runtime.transport.requests[-1]))
                self.assertEqual(registry.begin.call_count, 1)


class NativeFixture:
    name, executable = 'fixture-native', sys.executable

    def __init__(self, events):
        self.events, self.contexts = events, []

    def launch(self, model, effort, native, context):
        self.contexts.append(context)
        lines = [json.dumps(e) for e in self.events]
        return Launch(['-c', 'import sys; sys.stdin.read(); print(' + repr('\n'.join(lines)) + ')'])

    def parse(self, line):
        event = json.loads(line)
        if 'native' in event:
            return [Native(event['native'], event.get('accepted', False), event.get('covered'))]
        if 'text' in event:
            return [Text(event['text'])]
        return [Final(True)]

    def exit_error(self, code, stderr):
        return 'runtime_failed'


class NativeHandoffTests(BindingCase):
    def fixture(self, events):
        runtime = NativeFixture(events)
        conversation = self.store.create(runtime.name, 'model', 'high')['id']
        return runtime, self.turns(lambda _: runtime), conversation

    def test_input_ack_does_not_claim_finalized_history_or_allow_replay(self):
        runtime, turns, conversation = self.fixture([{'native': {'session': 'one'}, 'accepted': True, 'covered': 0},
                                                     {'text': 'answer'}, {'final': True}])
        self.assertEqual(self.finish(turns.start(conversation, 'q'))[-1][0], 'turn_completed')
        state = self.store.native_state(conversation, runtime.name)
        self.assertEqual((state['through_turn'], state['input_accepted_through_turn']), (0, 1))
        self.assertEqual(runtime.contexts[0].history, [])
        self.store.append(conversation, 2, 'user', text='foreign question', runtime='other', next_actor='agent')
        self.store.append(conversation, 2, 'end', status='completed', reply='foreign answer', next_actor='user')
        self.assertEqual(self.finish(turns.start(conversation, 'next'))[-1][1]['error_code'], 'session_unavailable')
        self.assertEqual(len(runtime.contexts), 1)

    def test_unknown_lineage_and_interrupted_native_tool_fail_before_prompt(self):
        for legacy in (False, True):
            runtime, turns, conversation = self.fixture([{'native': {'session': 'one'}}, {'final': True}])
            if legacy:
                self.store.set_native(conversation, {'session': 'old'})
            else:
                self.assertEqual(self.finish(turns.start(conversation, 'first'))[-1][0], 'turn_completed')
                self.store.append(conversation, 2, 'user', text='tool action', runtime=runtime.name, next_actor='agent')
                self.store.append(conversation, 2, 'launch', runtime=runtime.name)
                self.store.append(conversation, 2, 'native_tool_start', call_id='private-native-call')
                self.store.append(conversation, 2, 'end', status='interrupted', next_actor='agent')
            count = len(runtime.contexts)
            self.assertEqual(self.finish(turns.start(conversation, 'next'))[-1][1]['error_code'], 'session_unavailable')
            self.assertEqual(len(runtime.contexts), count)

    def test_ordinary_native_continuation_preserves_session_and_unknown_boundaries(self):
        for legacy in (False, True):
            runtime, turns, conversation = self.fixture([{'native': {'session': 'one'}}, {'text': 'answer'}, {'final': True}])
            if legacy:
                self.store.set_native(conversation, {'session': 'one'})
                self.store.append(conversation, 1, 'user', text='old input', next_actor='agent')
                self.store.append(conversation, 1, 'launch')
                self.store.append(conversation, 1, 'end', status='completed', reply='old reply', next_actor='user')
            else:
                self.assertEqual(self.finish(turns.start(conversation, 'first'))[-1][0], 'turn_completed')
            before = self.store.native_state(conversation, runtime.name)
            self.assertEqual(self.finish(turns.start(conversation, 'next'))[-1][0], 'turn_completed')
            self.assertEqual(self.store.native_state(conversation, runtime.name), before)
            self.assertEqual(runtime.contexts[-1].history, [])
            self.assertEqual(runtime.contexts[-1].history_through_turn, 0)

    def test_fresh_backend_gets_complete_finalized_snapshot_and_separate_ack(self):
        runtime, turns, conversation = self.fixture([{'native': {'session': 'one'}, 'accepted': True, 'covered': 1},
                                                     {'final': True}])
        self.store.append(conversation, 1, 'user', text='earlier', runtime='other', next_actor='agent')
        self.store.append(conversation, 1, 'end', status='completed', reply='answer', next_actor='user')
        self.assertEqual(self.finish(turns.start(conversation, 'next'))[-1][0], 'turn_completed')
        context = runtime.contexts[0]
        self.assertEqual([e['type'] for e in context.history], ['user', 'assistant', 'turn_end'])
        self.assertEqual(context.history_through_turn, 1)
        state = self.store.native_state(conversation, runtime.name)
        self.assertEqual((state['through_turn'], state['input_accepted_through_turn']), (1, 2))

    def test_previous_launch_and_post_settlement_native_acknowledgments_are_ignored(self):
        runtime, turns, conversation = self.fixture([{'native': {'session': 'one'}}, {'final': True}])
        original = runtime.launch
        owned = []
        def launch(*args):
            owned.append(turns._running[conversation])
            return original(*args)
        runtime.launch = launch
        self.finish(turns.start(conversation, 'q'))
        turn, context = owned[0], runtime.contexts[0]
        before = self.store.meta(conversation)
        turns._native_event(turn, context, Native({'session': 'one'}, True, 0))
        self.assertEqual(self.store.meta(conversation), before)
        # Even a still-active object must match the exact context object of its launch.
        from dataclasses import replace
        turn.driver_done, turn.settled, turn.proc = False, False, object()
        turns._native_event(turn, replace(context), Native({'session': 'one'}, True, 0))
        self.assertEqual(self.store.meta(conversation), before)
        turn.driver_done, turn.settled, turn.proc = True, True, None

    def test_current_turn_coverage_or_changed_session_is_refused(self):
        for events in ([{'native': {'session': 'one'}, 'accepted': True, 'covered': 1}],
                       [{'native': {'session': 'one'}}, {'native': {'session': 'two'}, 'accepted': True}]):
            runtime, turns, conversation = self.fixture([*events, {'final': True}])
            self.assertEqual(self.finish(turns.start(conversation, 'q'))[-1][1]['error_code'], 'session_unavailable')
            state = self.store.native_state(conversation, runtime.name)
            self.assertEqual(state['input_accepted_through_turn'], 0)
            self.assertEqual(state['through_turn'], 0)
