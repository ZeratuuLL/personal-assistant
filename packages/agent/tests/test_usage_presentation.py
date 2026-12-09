"""Usage is projected from durable snapshots, never added to model history."""
import contextlib
import json
import subprocess
import sys
import threading
import unittest
from unittest.mock import patch

import httpx

from packages.agent import chat, runtimes
from packages.agent.context import build_context
from packages.agent.runner import Turns, recover
from packages.agent.runtimes.base import AssistantMessage, CatalogModel, Final, Text, ToolCall, ToolResult, Usage
from packages.agent.server import Server
from packages.agent.store import Store
from packages.agent.tests.kit import REPO, Workspace

COMPLETE = {'requests': 2, 'complete': True, 'input_tokens': 300, 'cache_read_tokens': 20,
            'cache_write_tokens': 10, 'output_tokens': 40, 'reasoning_tokens': 10, 'cost_usd': '0.000000001234'}
PROJECTED_COMPLETE = {**COMPLETE, 'cost_usd': '1.234E-9'}
PARTIAL = {**COMPLETE, 'requests': 3, 'complete': False, 'cost_usd': None}


class UsageRuntime:
    name, provider, efforts = 'usage-fixture', 'fixture', ('high',)
    catalog = (CatalogModel('model', efforts=efforts, default_effort='high'),)

    def __init__(self):
        self.started, self.stopped = threading.Event(), threading.Event()
        self.requests = []

    def run(self, request, callbacks, cancel):
        self.requests.append(request)
        command = request.history[-1]['text']
        if command != 'missing':
            callbacks.event(Usage({**COMPLETE, 'requests': 1, 'input_tokens': 100, 'cost_usd': '0.0000000004'}))
            callbacks.event(Usage(dict(COMPLETE)))
        if command in ('partial', 'cancel', 'interrupt'):
            callbacks.event(Usage(dict(PARTIAL)))
            callbacks.event(Text('unfinished'))
            callbacks.event(AssistantMessage('unfinished'))
            if command != 'partial':
                callbacks.event(ToolCall('write', 'calendar_write', {'title': 'once'}))
                cancel.register(self.stopped.set)
                self.started.set()
                if not self.stopped.wait(5):
                    raise AssertionError('cancellation not propagated')
                callbacks.event(ToolResult('write', {'uncertain': True}, 'uncertain'))
            return Final(False, 'runtime_failed')
        if command == 'unpriced':
            callbacks.event(Usage({**COMPLETE, 'cost_usd': None}))
        callbacks.event(Text('answer'))
        callbacks.event(AssistantMessage('answer'))
        return Final(True)


class UsagePresentationTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.store = Store(self.ws.home)
        self.runtime = UsageRuntime()

    @contextlib.contextmanager
    def server(self):
        store = Store(self.ws.home)
        recover(store)
        turns = Turns(store, str(REPO), lambda _: self.runtime)
        with patch.object(runtimes, '_replaced', {self.runtime.name: self.runtime}):
            server = Server(0, store, turns)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                with httpx.Client(base_url='http://127.0.0.1:' + str(server.server_port), trust_env=False) as client:
                    yield client, server
            finally:
                turns.shutdown()
                server.shutdown()
                server.server_close()
                worker.join()

    def create(self, client):
        response = client.post('/v1/conversations', json={'runtime': self.runtime.name, 'model': self.runtime.catalog[0].id,
                                                                      'effort': self.runtime.catalog[0].default_effort})
        self.assertEqual(response.status_code, 201)
        return '/v1/conversations/' + response.json()['id']

    def turn(self, client, url, text):
        response = client.post(url + '/turns', json={'text': text})
        self.assertEqual(response.status_code, 200)
        return list(chat._events(response))[-1]

    def terminal(self, server, url, *lines):
        return subprocess.run([sys.executable, '-m', 'packages.agent.cli', 'chat', '--port', str(server.server_port),
                               '--resume', url.rsplit('/', 1)[-1]], cwd=REPO, input=''.join(line + '\n' for line in lines),
                              text=True, capture_output=True, timeout=10)

    def test_last_snapshot_matches_final_get_and_reopened_terminal_without_double_count(self):
        with self.server() as (client, server):
            url = self.create(client)
            event, final = self.turn(client, url, 'complete')
            self.assertEqual(event, 'turn_completed')
            self.assertEqual(final['usage'], PROJECTED_COMPLETE)
            saved = client.get(url).json()
            self.assertEqual(saved['turns'][0]['usage'], PROJECTED_COMPLETE)
            self.assertEqual(saved['usage'], {'reported_turns': 1, 'unreported_turns': 0, 'totals': PROJECTED_COMPLETE})
            self.assertEqual(final['conversation_usage'], saved['usage'])
            self.assertEqual(saved['messages'][-1]['text'], 'answer')
        with self.server() as (client, server):
            self.assertEqual(client.get(url).json(), saved)
            resumed = self.terminal(server, url)
            self.assertEqual(resumed.returncode, 0, resumed.stderr)
            self.assertIn('[turn 1: usage; uncached input 300; cache read 20; cache write 10; output 40;', resumed.stdout)
            self.assertIn('reasoning 10 (included in output)', resumed.stdout)
            self.assertIn('cost USD 1.234E-9', resumed.stdout)
            self.assertNotIn('uncached input 400', resumed.stdout)
            self.assertEqual(len(self.runtime.requests), 1)

    def test_streamed_terminal_prints_server_usage_after_answer(self):
        with self.server() as (client, server):
            url = self.create(client)
            result = self.terminal(server, url, 'complete')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('answer\n[turn 1: usage;', result.stdout)
            self.assertIn('cost USD 1.234E-9', result.stdout)
            self.assertIn('reported turns 1; unreported turns 0', result.stdout)
            records = self.store.records(url.rsplit('/', 1)[-1])
            self.assertEqual(records[-1]['reply'], 'answer')
            self.assertNotIn('cost USD', json.dumps(build_context(records)))
            self.assertNotIn('usage', json.dumps(records[-1]['history']))

    def test_incomplete_unpriced_and_missing_are_distinct_and_dismissal_keeps_subtotals(self):
        with self.server() as (client, server):
            url = self.create(client)
            _, failed = self.turn(client, url, 'partial')
            self.assertEqual(failed['usage'], PARTIAL)
            self.assertNotIn('reply', self.store.records(url.rsplit('/', 1)[-1])[-1])
            client.post(url + '/dismiss', json={'turn': 1})
            _, unpriced = self.turn(client, url, 'unpriced')
            self.assertTrue(unpriced['usage']['complete'])
            self.assertIsNone(unpriced['usage']['cost_usd'])
            _, missing = self.turn(client, url, 'missing')
            self.assertIsNone(missing['usage'])
            saved = client.get(url).json()
            self.assertTrue(saved['turns'][0]['dismissed'])
            self.assertEqual(saved['usage']['reported_turns'], 2)
            self.assertEqual(saved['usage']['unreported_turns'], 1)
            self.assertEqual(saved['usage']['totals']['input_tokens'], 600)
            self.assertFalse(saved['usage']['totals']['complete'])
            self.assertIsNone(saved['usage']['totals']['cost_usd'])
            self.assertEqual(missing['conversation_usage'], saved['usage'])
        with self.server() as (client, server):
            output = self.terminal(server, url).stdout
            self.assertIn('[turn 1: observed usage; incomplete;', output)
            self.assertIn('[turn 2: usage;', output)
            self.assertIn('[turn 3: usage unavailable]', output)
            self.assertIn('reported turns 2; unreported turns 1', output)
            self.assertIn('observed usage subtotals; incomplete', output)
            self.assertIn('cost unknown', output)
            self.assertEqual(len(self.runtime.requests), 3)

    def test_cancel_and_interrupt_keep_observed_usage_without_reply_or_replay(self):
        for command in ('cancel', 'interrupt'):
            with self.subTest(command=command):
                self.runtime = UsageRuntime()
                with self.server() as (client, server):
                    url = self.create(client)
                    cid = url.rsplit('/', 1)[-1]
                    stream = server.turns.start(cid, command)
                    self.assertTrue(self.runtime.started.wait(5))
                    if command == 'cancel':
                        self.assertEqual(client.post(url + '/cancel', json={}).status_code, 200)
                    else:
                        self.assertTrue(server.turns.interrupt(cid))
                    events = []
                    while (event := stream.get(timeout=5)) is not None:
                        events.append(event)
                    if command == 'cancel':
                        self.assertEqual(events[-1][1]['usage'], PARTIAL)
                    saved = client.get(url).json()
                    self.assertEqual(saved['turns'][0]['usage'], PARTIAL)
                    self.assertEqual(saved['usage']['totals'], PARTIAL)
                    self.assertNotIn('reply', self.store.records(cid)[-1])
                with self.server() as (client, server):
                    output = self.terminal(server, url).stdout
                    self.assertIn('observed usage; incomplete', output)
                    self.assertIn('cost unknown', output)
                    self.assertEqual(client.get(url).json(), saved)
                    self.assertEqual(len(self.runtime.requests), 1)

    def test_mixed_native_legacy_missing_turns_never_claim_complete_conversation_cost(self):
        cid = self.store.create(self.runtime.name, 'model', 'high')['id']
        self.store.append(cid, 1, 'user', text='native question', runtime='codex-local', next_actor='agent')
        self.store.append(cid, 1, 'end', status='completed', reply='native answer', next_actor='user')
        self.store.append(cid, 2, 'user', text='old API question', next_actor='agent')
        self.store.append(cid, 2, 'usage', data={'input_tokens': 7, 'requests': 1, 'cost_usd': '0.1'})
        self.store.append(cid, 2, 'end', status='failed', next_actor='agent')
        with self.server() as (client, server):
            url = '/v1/conversations/' + cid
            _, final = self.turn(client, url, 'complete')
            saved = client.get(url).json()
            self.assertIsNone(saved['turns'][0]['usage'])
            self.assertEqual(saved['turns'][1]['usage'], {'input_tokens': 7, 'requests': 1, 'complete': False, 'cost_usd': None})
            self.assertEqual(final['conversation_usage'], saved['usage'])
            self.assertEqual(saved['usage']['totals']['input_tokens'], 307)
            self.assertFalse(saved['usage']['totals']['complete'])
            self.assertIsNone(saved['usage']['totals']['cost_usd'])
            output = self.terminal(server, url).stdout
            self.assertIn('[turn 1: usage unavailable]', output)
            self.assertIn('observed usage subtotals; incomplete', output)

    def test_real_provider_loop_second_request_failure_is_incomplete_on_every_surface(self):
        from packages.agent.tests.test_api_loop import RUNTIMES, reply, runtime_for
        from packages.agent.api.transport import ProviderError
        for cls in RUNTIMES:
            with self.subTest(provider=cls.provider):
                self.runtime = runtime_for(cls, reply(cls.provider, [('load', 'expand_skill_details', {'name': 'weather'})]),
                                           ProviderError())
                with self.server() as (client, server):
                    url = self.create(client)
                    event, final = self.turn(client, url, 'question')
                    self.assertEqual(event, 'turn_failed')
                    self.assertFalse(final['usage']['complete'])
                    self.assertEqual(final['usage']['requests'], 2)
                    self.assertEqual(final['usage']['input_tokens'], 100)
                    self.assertIsNone(final['usage']['cost_usd'])
                    saved = client.get(url).json()
                    self.assertEqual(saved['turns'][0]['usage'], final['usage'])
                    self.assertEqual(saved['usage'], final['conversation_usage'])
                with self.server() as (client, server):
                    output = self.terminal(server, url).stdout
                    self.assertIn('observed usage; incomplete', output)
                    self.assertIn('uncached input 100', output)
                    self.assertIn('cost unknown', output)
                    self.assertEqual(len(self.runtime.transport.requests), 2)
                    records = self.store.records(url.rsplit('/', 1)[-1])
                    self.assertEqual(len([r for r in records if r['type'] == 'tool_call']), 1)
                    self.assertNotIn('reply', records[-1])
