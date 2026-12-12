"""Provider-bound runner fixtures and conservative native history handoff checks."""
import json
import os
import signal
import sys
import threading
import unittest
from unittest.mock import Mock, patch

from packages.agent.tests.kit import REPO, Workspace, wait_until
from packages.agent.tests.test_api_loop import RUNTIMES, Scripted, reply
from packages.agent import procs, runtimes
from packages.agent.context import admission_seal_for, public_history
from packages.agent.credentials import ApiKey, ApiKeyRequired
from packages.agent.model_catalog import Catalogs
from packages.agent.runner import Turns, recover
from packages.agent.runtimes.base import Final, InvocationServices, Launch, Native, Text
from packages.agent.store import Store, messages
from packages.agent.server import Server
from packages.domain_api import execute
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


class OrdinaryCLITests(BindingCase):
    def test_normal_app_claude_launch_uses_mcp_for_the_first_weather_call(self):
        runtime = runtimes.get("claude-code-local")
        conversation = self.store.create("claude-code-local", "synthetic-model", "high")["id"]
        turns = self.turns(runtimes.get)
        # Only the vendor CLI, its model catalog answer, and the weather utility
        # are fixtures. The app resolver, turn driver, MCP and ledger are real.
        self.executable("claude", SCRIPTED_CLAUDE)
        self.executable("weather", 'import json, sys\n'
                        'assert sys.argv[1:] == ["search", "Fixture City"]\n'
                        'print(json.dumps({"locations": [{"name": "Fixture City"}]}))\n')
        server = Server(0, self.store, turns)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        launch_utility = execute.start
        utility_calls = []

        def weather_only(words, payload, sink, **options):
            self.assertEqual(words, ("bin/weather", "search", "Fixture City"))
            self.assertIsNone(payload)
            utility_calls.append(tuple(words))
            return launch_utility(words, payload, sink, **{**options, "root": self.ws.root})

        environment = {"PATH": str(self.ws.bin) + os.pathsep + os.environ["PATH"],
                       "UV_OFFLINE": "1", "UV_PROJECT_ENVIRONMENT": sys.prefix}
        with (patch.dict(os.environ, environment),
              patch.object(runtime, "_expected_model", return_value="synthetic-model"),
              patch.object(execute, "start", side_effect=weather_only),
              patch("packages.agent.runner.assistant_mode.context_update", return_value=CLI_CLOCK),
              httpx.Client(base_url=f"http://127.0.0.1:{server.server_port}", trust_env=False, timeout=15) as http):
            url = f"/v1/conversations/{conversation}/turns"
            response = http.post(url, json={"text": CLI_QUESTION})
            self.assertEqual(response.status_code, 200)
            first = self.store.records(conversation)
            self.assertIn("event: turn_completed", response.text, first)
            response = http.post(url, json={"text": "follow up"})
            self.assertIn('"error_code": "session_unavailable"', response.text)
        self.assertEqual(len(utility_calls), 1)
        self.assertEqual([r["turn"] for r in self.store.records(conversation) if r["type"] == "launch"], [1])
        launch = next(r for r in first if r["type"] == "launch")
        self.assertIs(launch["native_cli"], True)
        self.assertNotIn("native_pair", launch)
        self.assertEqual(launch["argv"][0], str(self.ws.bin / "claude"))
        self.assertEqual(self.store.native_state(conversation, runtime.name), {
            "data": {"session_id": "scripted-cli"}, "through_turn": 0, "input_accepted_through_turn": 0})
        history = public_history(first)
        self.assertEqual([e["type"] for e in history], [
            "user", "tool_call", "tool_result", "tool_call", "tool_result", "assistant", "turn_end"])
        self.assertEqual(history[1]["arguments"], {"operation": "search", "query": "Fixture City"})
        self.assertEqual(history[2]["result"]["data"]["locations"], [{"name": "Fixture City"}])
        self.assertEqual(history[1]["call_id"], history[2]["call_id"])
        self.assertEqual(history[-2]["text"], "A match for Fixture City.\n\n")
        self.assertTrue(all(launch["seq"] < r["seq"] for r in first
                            if r["type"] in ("tool_call", "tool_result", "native_cli_text")))
        self.assertIsNotNone(admission_seal_for(first, 1, ordinary_cli=True))
        changed = [{key: val for key, val in r.items() if key != "invocation"}
                   if r["type"] == "tool_result" else r for r in first]
        self.assertIsNone(admission_seal_for(changed, 1, ordinary_cli=True))
        self.assertIsNone(admission_seal_for(first, 1))
        self.assertIs(first[-1]["history_evidence"]["complete"], False)
        self.assertFalse(any(r["type"] == "private_segment" for r in first))
        self.assertTrue(all(not procs.owned(r["child"]) for r in first if "child" in r))
        self.assertFalse(list((self.store.root / "turns").glob("*.mcp.json")))

    def executable(self, name, script):
        path = self.ws.bin / name
        path.write_text(f"#!{sys.executable}\n" + script, encoding="utf-8")
        path.chmod(0o700)

    def test_stopped_ordinary_cli_keeps_observed_text_without_saving_a_reply(self):
        runtime = NativeFixture([])
        runtime.name = "codex-local"
        conversation = self.store.create(runtime.name, "synthetic-model", "high")["id"]
        turns = self.turns(lambda _: runtime)
        launch_input = []
        child = """
import json, signal, sys, time
assert sys.stdin.read() == 'exact user input'
def stopped(*_):
    print(json.dumps({"text": "late"}), flush=True)
    sys.exit(0)
signal.signal(signal.SIGTERM, stopped)
print(json.dumps({"native": {"thread_id": "scripted-thread"}}), flush=True)
print(json.dumps({"text": "seen"}), flush=True)
time.sleep(20)
"""

        def launch(model, effort, native, context):
            launch_input.append(context)
            return Launch(["-c", child])

        runtime.launch = launch
        stream = turns.start(conversation, "exact user input")
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5), ("text", {"turn": 1, "text": "seen"}))
        self.assertTrue(turns.cancel(conversation))
        self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
        self.assertIs(type(launch_input[0].native_services), InvocationServices)
        self.assertIsNone(launch_input[0].snapshot)
        records = self.store.records(conversation)
        witness = next(r for r in records if r["type"] == "native_text_witness")
        self.assertEqual(witness["chunks"], ["seen"])
        self.assertEqual([r["text"] for r in records if r["type"] == "native_cli_text"], ["seen"])
        self.assertLess(witness["seq"], records[-2]["seq"])
        self.assertIsNotNone(admission_seal_for(records, 1, ordinary_cli=True))
        self.assertNotIn("reply", records[-1])
        self.assertEqual(public_history(records)[1], {"type": "assistant", "turn": 1, "text": "seen"})
        self.assertEqual([row["role"] for row in messages(records)], ["user"])

    def test_ordinary_cli_reaps_its_group_before_losing_the_leader(self):
        for disposition, expected in (("normal", "turn_completed"), ("exception", "turn_failed"),
                                      ("stop", "turn_cancelled")):
            with self.subTest(disposition=disposition):
                events, records, writer = self.retained_cli_writer(disposition)
                self.assertEqual(events[-1][0], expected)
                wait_until(lambda: not procs.owned(writer), "the owned CLI pipe writer to exit", timeout=3)
                self.assertIsNotNone(admission_seal_for(records, 1, ordinary_cli=True))
                text = next(r for r in public_history(records) if r["type"] == "assistant")
                self.assertEqual(text["text"], "observed")
                result = next(r for r in records if r["type"] == "tool_result")
                self.assertEqual(result["outcome"], "completed")

    def test_ordinary_cli_does_not_award_completion_for_an_undrained_pipe(self):
        events, records, writer = self.retained_cli_writer("detached")
        self.assertEqual(events[-1][0], "turn_failed")
        self.assertEqual(events[-1][1]["error_code"], "runtime_failed")
        self.assertTrue(procs.owned(writer), "the runner must not signal another process group")
        self.assertNotIn("admission_seal", [r["type"] for r in records])
        self.assertNotIn("reply", records[-1])
        self.assertEqual(next(r["text"] for r in records if r["type"] == "native_cli_text"), "observed")
        self.assertEqual(next(r["outcome"] for r in records if r["type"] == "tool_result"), "completed")

    def test_ordinary_cli_reader_setup_failure_reaps_without_a_seal(self):
        runtime = NativeFixture([])
        runtime.name = "codex-local"
        conversation = self.store.create(runtime.name, "synthetic-model", "high")["id"]
        turns = self.turns(lambda _: runtime)
        with patch("packages.agent.runner._OrdinaryCLIPipes", side_effect=OSError("synthetic pipe error")):
            events = self.finish(turns.start(conversation, "question"))
        self.assertEqual(events[-1][0], "turn_failed")
        records = self.store.records(conversation)
        launch = next(r for r in records if r["type"] == "launch")
        self.assertFalse(procs.owned(launch["child"]))
        self.assertNotIn("admission_seal", [r["type"] for r in records])

    def retained_cli_writer(self, disposition):
        runtime = NativeFixture([])
        runtime.name = "codex-local"
        child = f"""
import json, os, signal, sys
from packages.domain_api.invocation_channel import Client
assert sys.stdin.read() == "question"
ready, confirmed = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(ready)
    signal.alarm(15)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    if {disposition == "detached"!r}:
        os.setsid()
    elif {disposition == "normal"!r}:
        os.close(1)
    os.write(confirmed, b"1")
    os.close(confirmed)
    while True:
        signal.pause()
os.close(confirmed)
assert os.read(ready, 1) == b"1"
os.close(ready)
print(json.dumps({{"writer": pid}}), flush=True)
assert Client.from_environment().begin("expand_skill_details", {{"name": "weather"}}, "loader").wait()
print(json.dumps({{"text": "observed"}}), flush=True)
if {disposition == "exception"!r}:
    print("bad stdout", flush=True)
elif {disposition == "stop"!r}:
    signal.alarm(15)
    signal.pause()
else:
    print(json.dumps({{"final": True}}), flush=True)
"""
        captured = []
        base_parse = runtime.parse

        def parse(line):
            frame = json.loads(line)
            if "writer" not in frame:
                return base_parse(line)
            writer = procs.identity(frame["writer"])
            self.assertIsNotNone(writer)
            captured.append(writer)
            self.addCleanup(self.kill_test_writer, writer)
            return []

        runtime.launch = lambda *_: Launch(["-c", child])
        runtime.parse = parse
        turns = self.turns(lambda _: runtime)
        conversation = self.store.create(runtime.name, "synthetic-model", "high")["id"]
        with patch.object(procs, "TERM_WAIT_SECONDS", 0.2):
            stream = turns.start(conversation, "question")
            events = []
            if disposition == "stop":
                while True:
                    event = stream.get(timeout=3)
                    self.assertIsNotNone(event, events)
                    events.append(event)
                    if event[0] == "text":
                        break
                stopper = threading.Thread(target=turns.cancel, args=(conversation,), daemon=True)
                stopper.start()
                stopper.join(4)
                self.assertFalse(stopper.is_alive(), "Stop did not settle")
            events.extend(self.finish(stream))
        [writer] = captured
        records = self.store.records(conversation)
        launch = next(r for r in records if r["type"] == "launch")
        self.assertFalse(procs.owned(launch["child"]), "the runner did not reap the CLI leader")
        self.assertEqual(writer["pgid"], writer["pid"] if disposition == "detached" else launch["child"]["pid"])
        return events, records, writer

    @staticmethod
    def kill_test_writer(writer):
        if procs.owned(writer):
            try:
                os.kill(writer["pid"], signal.SIGKILL)
            except ProcessLookupError:
                pass


CLI_CLOCK = "Current date and time (UTC): 2026-12-12T19:00:00Z\n"
CLI_QUESTION = "Weather for Fixture City?\nUse the place I named."
SCRIPTED_CLAUDE = f"""
import json, os, sys
from pathlib import Path
import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

assert sys.stdin.read() == {CLI_QUESTION!r}
arguments = sys.argv[1:]
assert {CLI_CLOCK.rstrip()!r} in arguments[arguments.index('--system-prompt') + 1]
config = json.loads(Path(arguments[arguments.index('--mcp-config') + 1]).read_text())
assert tuple(config['mcpServers']) == ('pa',)
server = config['mcpServers']['pa']
assert server['args'] == ['--require-invocation-channel', '--app-discovery']
print(json.dumps({{'type': 'system', 'subtype': 'init', 'session_id': 'scripted-cli'}}), flush=True)

async def run():
    parameters = StdioServerParameters(command=server['command'], args=server['args'],
                                       env={{**os.environ, **server['env']}})
    with anyio.fail_after(12):
        async with stdio_client(parameters) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                assert 'weather' not in {{tool.name for tool in (await session.list_tools()).tools}}
                request = {{'operation': 'search', 'query': 'Fixture City'}}
                answer = await session.call_tool('weather', request, meta={{'claudecode/toolUseId': 'weather-call'}})
                assert not answer.isError
                assert json.loads(answer.content[0].text)['data']['locations'] == [{{'name': 'Fixture City'}}]
                loaded = await session.call_tool('expand_skill_details', {{'name': 'weather'}},
                                                 meta={{'claudecode/toolUseId': 'weather-skill'}})
                assert not loaded.isError
                assert 'weather' in {{tool.name for tool in (await session.list_tools()).tools}}

anyio.run(run)
print(json.dumps({{'type': 'assistant', 'message': {{'id': 'one', 'content': [
    {{'type': 'text', 'text': 'A match for Fixture City.'}}]}}}}), flush=True)
print(json.dumps({{'type': 'result', 'subtype': 'success', 'is_error': False,
                  'terminal_reason': 'completed'}}), flush=True)
"""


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
