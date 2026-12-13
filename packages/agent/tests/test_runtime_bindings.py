"""Provider-bound runner fixtures and conservative native history handoff checks."""
import copy
import json
import os
import signal
import socket
import sys
import threading
import unittest
from unittest.mock import Mock, patch

from packages.agent.tests.kit import REPO, Workspace, wait_until
from packages.agent.tests.test_api_loop import RUNTIMES, Scripted, reply
from packages.agent import cli_history, procs, runtimes
from packages.agent.context import (NativeHistoryUnavailable, admission_seal_for, build_history_snapshot,
                                    history_digest, history_evidence, public_history)
from packages.agent.credentials import ApiKey, ApiKeyRequired
from packages.agent.model_catalog import Catalogs
from packages.agent.runner import EventSink, Turns, _Turn, recover
from packages.agent.runtimes.base import (AssistantMessage, Final, InvocationServices, Launch, Native, NativeInputReceipt,
                                         NativeObservation, NativeObservationGap, Text)
from packages.agent.store import Store, messages
from packages.agent.server import Server
from packages.domain_api import execute
from packages.domain_api.invocation_channel import execution_id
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


class EventSinkHandshakeTests(unittest.TestCase):
    def test_invalid_hello_closes_without_dispatch_and_valid_hello_still_delivers(self):
        class ManualAcceptSink(EventSink):
            def _accept(self):
                pass  # The test owns each accept and joins its reader.

        sink = ManualAcceptSink()
        turn = _Turn("fixture", 1)
        token = sink.open(turn)
        errors = []
        event = b'{"kind":"progress","stage":"started","call_id":"fixture-call"}\n'

        def send(hello):
            with socket.create_connection(sink._server.getsockname(), timeout=3) as writer:
                connection, _ = sink._server.accept()
                with connection:
                    connection.settimeout(3)
                    with sink._changed:
                        sink._open[connection] = None
                    reader = threading.Thread(target=sink._read, args=(connection,))
                    writer.sendall(hello + b"\n" + event)
                    writer.shutdown(socket.SHUT_WR)
                    reader.start()
                    reader.join(3)
                    self.assertFalse(reader.is_alive())
                    self.assertEqual(writer.recv(1), b"")
            with sink._changed:
                self.assertEqual(sink._open, {})

        with sink._server, patch.object(threading, "excepthook", side_effect=lambda error: errors.append(error.exc_type)):
            for hello in (b'{"token":', b'"not an object"', b'[]', b'null', b'{"sink":1,"token":"unknown"}'):
                with self.subTest(hello=hello):
                    send(hello)
                    self.assertTrue(turn.events.empty())
                    self.assertEqual(turn.calls, set())
                    self.assertIs(sink._turns[token], turn)
            send(json.dumps({"sink": 1, "token": token}).encode())
        self.assertEqual(errors, [])
        self.assertEqual(turn.events.get_nowait(), ("tool_progress", {"turn": 1, "call_id": "fixture-call"}))
        self.assertTrue(turn.events.empty())
        self.assertEqual(turn.calls, {"fixture-call"})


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
        # Only the vendor CLI, its model catalog answer, and the weather utility
        # are fixtures. The app resolver, turn driver, MCP and ledger are real.
        self.executable("claude", SCRIPTED_CLAUDE)
        self.executable("weather", 'import json, sys\n'
                        'assert sys.argv[1:] == ["search", "Fixture City"]\n'
                        'print(json.dumps({"locations": [{"name": "Fixture City"}]}))\n')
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
              patch("packages.agent.runner.assistant_mode.context_update", side_effect=[CLI_CLOCK, CLI_RESUME_CLOCK])):
            response = self.send_cli_turn(conversation, CLI_QUESTION)
            self.assertEqual(response.status_code, 200)
            first = self.store.records(conversation)
            self.assertIn("event: turn_completed", response.text, first)
            self.store = Store(self.ws.home)
            response = self.send_cli_turn(conversation, "follow up")
            self.assertIn("event: turn_completed", response.text)
        self.assertEqual(len(utility_calls), 1)
        saved = self.store.records(conversation)
        launches = [r for r in saved if r["type"] == "launch"]
        self.assertEqual([r["turn"] for r in launches], [1, 2])
        self.assertEqual([r["native_input"]["mode"] for r in launches], ["fresh", "resume"])
        self.assertEqual([r["native_input"]["clock"] for r in launches], [CLI_CLOCK, CLI_RESUME_CLOCK])
        self.assertFalse(any(r["turn"] == 2 and r["type"] == "tool_call" for r in saved))
        launch = next(r for r in first if r["type"] == "launch")
        self.assertIs(launch["native_cli"], True)
        self.assertNotIn("native_pair", launch)
        self.assertEqual(launch["argv"][0], str(self.ws.bin / "claude"))
        self.assertEqual(self.store.native_state(conversation, runtime.name), {
            "data": {"session_id": "scripted-cli"}, "through_turn": 0, "input_accepted_through_turn": 2})
        history = public_history(first)
        self.assertEqual([e["type"] for e in history], [
            "user", "native_tool_attempt", "native_tool_result", "tool_call", "tool_result",
            "tool_call", "tool_result", "assistant", "turn_end"])
        self.assertEqual(history[1]["name"], "weather")
        self.assertEqual(history[2]["content"], "No such tool: weather")
        self.assertIs(history[2]["is_error"], True)
        self.assertFalse(any(r.get("call_id") == history[1]["call_id"] for r in first))
        self.assertEqual(history[3]["arguments"], {"operation": "search", "query": "Fixture City"})
        self.assertEqual(history[4]["result"]["data"]["locations"], [{"name": "Fixture City"}])
        self.assertEqual(history[3]["call_id"], history[4]["call_id"])
        self.assertEqual({r["invocation"]["identity_origin"] for r in first
                          if r["type"] in ("tool_call", "tool_result")}, {"native"})
        self.assertEqual(history[-2]["text"], "A match for Fixture City.\n\n")
        self.assertTrue(all(launch["seq"] < r["seq"] for r in first
                            if r["type"] in ("tool_call", "tool_result", "native_cli_text")))
        self.assertIsNotNone(admission_seal_for(first, 1, ordinary_cli=True))
        changed = [{key: val for key, val in r.items() if key != "invocation"}
                   if r["type"] == "tool_result" else r for r in first]
        self.assertIsNone(admission_seal_for(changed, 1, ordinary_cli=True))
        self.assertIsNone(admission_seal_for(first, 1))
        self.assertIs(first[-1]["history_evidence"]["complete"], False)
        self.assertIsNotNone(cli_history.validated_terminal(first, first[-1]))
        self.assertIsNotNone(cli_history.validated_terminal(saved, saved[-1]))
        self.assertFalse(any(r["type"] == "private_segment" for r in first))
        self.assertTrue(all(not procs.owned(r["child"]) for r in first if "child" in r))
        self.assertFalse(list((self.store.root / "turns").glob("*.mcp.json")))

    def send_cli_turn(self, conversation, text):
        turns = self.turns(runtimes.get)
        with Server(0, self.store, turns) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                with httpx.Client(base_url=f"http://127.0.0.1:{server.server_port}",
                                  trust_env=False, timeout=15) as http:
                    return http.post(f"/v1/conversations/{conversation}/turns", json={"text": text})
            finally:
                server.shutdown()
                worker.join()
                turns.shutdown()

    def executable(self, name, script):
        path = self.ws.bin / name
        path.write_text(f"#!{sys.executable}\n" + script, encoding="utf-8")
        path.chmod(0o700)

    def test_registered_codex_reuses_saved_thread_and_surfaces_vendor_session_loss(self):
        conversation = self.store.create("codex-local", "synthetic-model", "high")["id"]
        vendor_state = self.ws.stub_dir / "vendor-thread"
        self.executable("codex", SCRIPTED_CODEX_RESUME)
        with (patch.dict(os.environ, {"PATH": str(self.ws.bin) + os.pathsep + os.environ["PATH"],
                                     "PA_FIXTURE_VENDOR_THREAD": str(vendor_state),
                                     "UV_OFFLINE": "1", "UV_PROJECT_ENVIRONMENT": sys.prefix}),
              patch("packages.agent.runner.assistant_mode.context_update",
                    side_effect=[CLI_CLOCK, CLI_RESUME_CLOCK, CLI_RESUME_CLOCK, CLI_RESUME_CLOCK])):
            first = self.send_cli_turn(conversation, "first")
            self.assertIn("event: turn_completed", first.text)
            self.store = Store(self.ws.home)
            followup = self.send_cli_turn(conversation, "follow up")
            self.assertIn("event: turn_completed", followup.text)
            self.assertIn("Remembered from the vendor thread.", followup.text)
            vendor_state.unlink()
            for _ in range(2):
                lost = self.send_cli_turn(conversation, "lost session")
                self.assertIn('"error_code": "session_unavailable"', lost.text)
        self.assertFalse(vendor_state.exists())
        self.assertEqual(self.store.native_state(conversation, "codex-local")["data"],
                         {"thread_id": "fixture-thread"})
        saved = self.store.records(conversation)
        launches = [r for r in saved if r["type"] == "launch"]
        self.assertEqual(len(launches), 4)
        self.assertEqual(launches[0]["argv"][-1], "-")
        self.assertTrue(all(r["argv"][-3:] == ["resume", "fixture-thread", "-"] for r in launches[1:]))
        self.assertFalse(any(r["type"] == "native_cli_input_accepted" for r in saved))
        call, result = [r for r in saved if r["type"] in ("tool_call", "tool_result")]
        self.assertEqual((call["turn"], result["turn"], call["name"], result["outcome"]),
                         (1, 1, "expand_skill_details", "completed"))
        self.assertEqual(call["call_id"], result["call_id"])
        self.assertTrue(call["call_id"].startswith("app-mcp-"))
        self.assertEqual({row["invocation"]["identity_origin"] for row in (call, result)}, {"app_mcp"})
        self.assertEqual(call["invocation"]["execution_id"], execution_id(call["invocation"]["binding"]))
        self.assertEqual(admission_seal_for(saved, 1, ordinary_cli=True)["admitted"],
                         [call["invocation"]["execution_id"]])
        snapshot = self.store.snapshot(conversation, **CLIPublicSnapshotTests.target)
        self.assertFalse(snapshot.complete)
        self.assertEqual([(fact["turn"], fact["runtime"]) for fact in snapshot.cli_public_sources],
                         [(1, "codex-local"), (2, "codex-local")])
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": CLI_CLOCK},
                                                          {"turn": 2, "text": CLI_RESUME_CLOCK}])
        self.assertEqual(["codex_input_transport" in row for row in saved if row["type"] == "end"],
                         [True, True, False, False])
        for key in ("clock", "transport", "seal", "text", "call", "result", "source"):
            with self.subTest(damage=key):
                mutated = copy.deepcopy(saved)
                launch = next(row for row in mutated if row["type"] == "launch")
                end = next(row for row in mutated if row["type"] == "end")
                if key == "clock":
                    launch["codex_input"].pop("clock")
                elif key == "transport":
                    end["codex_input_transport"]["wire_digest"] = "0" * 64
                elif key == "seal":
                    next(row for row in mutated if row["type"] == "admission_seal")["seal"]["drained"] = False
                elif key == "text":
                    text_row = next(row for row in mutated if row["type"] == "native_cli_text")
                    text_row["launch_id"] = "other launch"
                elif key == "call":
                    next(row for row in mutated if row["type"] == "tool_call")["arguments"] = {"name": "calendar"}
                elif key == "result":
                    next(row for row in mutated if row["type"] == "tool_result")["outcome"] = "uncertain"
                elif key == "source":
                    mutated[0]["text"] = "changed earlier user line"
                self.assertIsNone(cli_history.snapshot_public_source(mutated, launch, end,
                                                                      snapshot.cli_public_sources[0]["public_digest"]))

    def test_registered_codex_bootstraps_exact_api_history_then_resumes_only_current_input(self):
        api = self.runtime(RUNTIMES[0], reply("openai", [("load", "expand_skill_details", {"name": "weather"})]),
                           reply("openai", ["Earlier answer."]))
        conversation = self.create(api)
        self.assertEqual(self.finish(self.turns(lambda _: api).start(conversation, "earlier question"))[-1][0],
                         "turn_completed")
        original = self.store.records(conversation)
        prior = public_history(original)
        self.assertEqual([row["type"] for row in prior], ["user", "tool_call", "tool_result", "assistant", "turn_end"])
        self.store.set_settings(conversation, "synthetic-model", "high", runtime="codex-local")
        consumed = self.ws.stub_dir / "codex-inputs.jsonl"
        self.executable("codex", SCRIPTED_CODEX_HANDOFF)
        with (patch.dict(os.environ, {"PATH": str(self.ws.bin) + os.pathsep + os.environ["PATH"],
                                     "PA_FIXTURE_CODEX_INPUTS": str(consumed)}),
              patch("packages.agent.runner.assistant_mode.context_update", side_effect=[CLI_CLOCK, CLI_RESUME_CLOCK])):
            response = self.send_cli_turn(conversation, "new question")
            self.assertIn("event: turn_completed", response.text)
            self.store = Store(self.ws.home)
            response = self.send_cli_turn(conversation, "only next question")
            self.assertIn("event: turn_completed", response.text)
        first, resumed = [json.loads(line) for line in consumed.read_text().splitlines()]
        envelope = {"version": 1, "history": prior, "current_user": {"turn": 2, "type": "user", "text": "new question"}}
        self.assertEqual(json.loads(first["stdin"]), envelope)
        self.assertIn(cli_history.HISTORY_INSTRUCTION, first["policy"])
        self.assertIn(CLI_CLOCK, first["policy"])
        self.assertEqual(resumed["resume"], ["resume", "handoff-thread", "-"])
        self.assertEqual(resumed["stdin"], "only next question")
        self.assertIn(CLI_RESUME_CLOCK, resumed["policy"])
        self.assertNotIn(cli_history.HISTORY_INSTRUCTION, resumed["policy"])
        saved = self.store.records(conversation)
        self.assertEqual(saved[:len(original)], original)
        self.assertFalse(any(row["type"] in ("tool_call", "tool_result", "native_cli_input_accepted")
                             for row in saved[len(original):]))
        launch = next(row for row in saved if row["turn"] == 2 and row["type"] == "launch")
        end = next(row for row in saved if row["turn"] == 2 and row["type"] == "end")
        self.assertEqual(end["codex_input_transport"], {"version": 1, "launch_id": launch["launch_id"],
                     "thread_id": "handoff-thread", "wire_digest": cli_history.wire_digest(first["stdin"])})
        self.assertEqual(self.store.native_state(conversation, "codex-local")["data"], {"thread_id": "handoff-thread"})

    def test_codex_partial_stdin_does_not_create_a_cursor_or_retry_a_handoff(self):
        api = self.runtime(RUNTIMES[0], reply("openai", ["earlier reply"]))
        conversation = self.create(api)
        self.assertEqual(self.finish(self.turns(lambda _: api).start(conversation, "earlier question"))[-1][0],
                         "turn_completed")
        self.store.set_settings(conversation, "synthetic-model", "high", runtime="codex-local")
        self.executable("codex", '''import json, sys
assert sys.stdin.buffer.read(1) == b'{'
print(json.dumps({"type": "thread.started", "thread_id": "partial-thread"}), flush=True)
print(json.dumps({"type": "turn.completed"}), flush=True)
''')
        with patch.dict(os.environ, {"PATH": str(self.ws.bin) + os.pathsep + os.environ["PATH"]}):
            turns = self.turns(runtimes.get)
            failed = self.finish(turns.start(conversation, "large input " + "x" * (256 * 1024)))
            self.assertEqual(failed[-1][1]["error_code"], "session_unavailable")
            self.assertEqual(self.finish(turns.start(conversation, "next question"))[-1][1]["error_code"],
                             "session_unavailable")
        saved = self.store.records(conversation)
        self.assertEqual([row["turn"] for row in saved if row["type"] == "launch"], [1, 2])
        self.assertFalse(any("codex_input_transport" in row for row in saved))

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

        def resume(model, effort, native, context):
            self.assertEqual(native, {"thread_id": "scripted-thread"})
            self.assertEqual(context.history, [])
            return Launch(["-c", """
import json, sys
assert sys.stdin.read() == 'new question'
print(json.dumps({"native": {"thread_id": "scripted-thread"}}))
print(json.dumps({"text": "new answer"}))
print(json.dumps({"final": True}))
"""])

        self.store = Store(self.ws.home)
        runtime.launch = resume
        resumed = self.finish(self.turns(lambda _: runtime).start(conversation, "new question"))
        self.assertEqual(resumed[-1][0], "turn_completed")
        self.assertFalse(any(r["turn"] == 2 and r["type"] == "tool_call" for r in self.store.records(conversation)))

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


class ReceiptFixture(NativeFixture):
    """Separate ordinary child checks exact logical context before producing an echo."""
    name = "claude-code-local"

    def __init__(self, expected, *, fault=None, output_gaps=()):
        super().__init__([])
        self.expected, self.fault = expected, fault
        self.output_gaps = output_gaps

    def launch(self, model, effort, native, context):
        self.contexts.append(context)
        plan = context.native_input
        request = {"type": "user", "uuid": plan.message_id, "session_id": native.get("session_id", ""),
                   "parent_tool_use_id": None, "message": {"role": "user", "content": plan.text}}
        if self.fault == "changed_stdin":
            request["message"]["content"] = "different"
        child = f"""
import json, signal, sys, time
message = json.loads(sys.stdin.read())
assert message['message']['content'] == {self.expected!r}
session = message['session_id'] or 'scripted-receipt'
def emit(event):
    print(json.dumps(event), flush=True)
echo = {{'receipt': message['uuid'], 'session': session, 'text': message['message']['content']}}
if {self.fault == "foreign"!r}:
    echo['session'] = 'foreign-session'
if {self.fault == "changed"!r}:
    echo['text'] = 'different'
if {self.fault != "missing"!r}:
    emit(echo)  # Exercise the case where the echo precedes init.
emit({{'native': {{'session_id': session}}}})
if {self.fault == "duplicate"!r}:
    emit(echo)
if {self.fault == "fail_after_receipt"!r}:
    emit({{'failed': 'runtime_failed'}})
    sys.exit(1)
if {self.fault == "duplicate_on_stop"!r}:
    def stopped(*_):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        emit(echo)
        sys.exit(0)
    signal.signal(signal.SIGTERM, stopped)
if {self.fault == "loader_without_observation"!r}:
    from packages.domain_api.invocation_channel import Client
    assert Client.from_environment().begin('expand_skill_details', {{'name': 'weather'}}, 'saved-loader').wait()
if {self.fault == "resume_inventory"!r}:
    from packages.domain_api import generate, invoke
    from packages.domain_api.mcp_server import ToolServer
    inventory = ToolServer(require_invocation_channel=True).tools()
    expected = [*generate.tools_document()['tools'], invoke.loader_definition()]
    assert [(tool.name, tool.description, tool.inputSchema, tool.annotations.readOnlyHint) for tool in inventory] == [
        (entry['name'], entry['description'], entry['input_schema'], entry.get('effect', 'read') == 'read')
        for entry in expected]
if {self.fault in ("native_rejected", "wrong_tool_result", "app_origin_collision")!r}:
    app_origin = {self.fault == "app_origin_collision"!r}
    registered = {self.fault != "native_rejected"!r}
    name = 'mcp__pa__expand_skill_details' if registered else 'weather'
    tool_args = {{'name': 'weather'}} if registered else {{'operation': 'search', 'query': 'Fixture City'}}
    tool_id = 'app-mcp-00000000000000000000000000000001' if app_origin else 'attempt'
    emit({{'observed': session, 'frame_id': 'native-call', 'kind': 'assistant',
           'blocks': [{{'type': 'tool_use', 'id': tool_id, 'name': name, 'input': tool_args}}]}})
    if registered:
        from packages.domain_api.invocation_channel import Client
        content = Client.from_environment().begin(
            'expand_skill_details', tool_args, tool_id, identity_origin='app_mcp' if app_origin else 'native').wait()
        assert content
    if not app_origin:
        content = 'different result' if registered else 'No such tool: weather'
    emit({{'observed': session, 'frame_id': 'native-result', 'kind': 'tool_results',
           'blocks': [{{'type': 'tool_result', 'tool_use_id': tool_id, 'content': content,
                       'is_error': not registered}}]}})
for output_gap in {self.output_gaps!r}:
    emit({{'observation_gap': output_gap}})
emit({{'text': 'native answer' + ('' if {self.fault in ("partial", "late_effect")!r} else '\\n\\n')}})
if {self.fault in ("partial", "duplicate_on_stop")!r}:
    time.sleep(15)
elif {self.fault == "late_effect"!r}:
    from packages.domain_api.invocation_channel import Client
    Client.from_environment().begin('calendar_write', {{'operation': 'create_event', 'title': 'Once'}}, 'write').wait()
elif {self.fault in ("loader_without_observation", "resume_inventory")!r}:
    emit({{'final': True}})
else:
    blocks = [{{'type': 'thinking'}}] if {self.fault == "opaque"!r} else []
    emit({{'observed': session, 'frame_id': 'assistant-source', 'kind': 'assistant',
           'blocks': blocks + [{{'type': 'text', 'text': 'native answer'}}]}})
    emit({{'final': True}})
"""
        return Launch(["-c", child], stdin=json.dumps(request, ensure_ascii=False) + "\n")

    def parse(self, line):
        frame = json.loads(line)
        if "receipt" in frame:
            return [NativeInputReceipt(frame["receipt"], frame["session"], frame["text"])]
        if "failed" in frame:
            return [Final(False, frame["failed"])]
        if "observation_gap" in frame:
            gap = frame["observation_gap"]
            return [NativeObservationGap(gap["session_id"], gap["message_id"], gap["kind"], tuple(gap["blocks"]))]
        if "observed" in frame:
            return [NativeObservation(frame["observed"], frame["frame_id"], frame["kind"],
                                      tuple(frame["blocks"]))]
        return super().parse(line)


class CLIReceiptTests(BindingCase):
    def bootstrap(self, *, fault=None):
        api = self.runtime(RUNTIMES[0], reply("openai", ["already said"]))
        conversation = self.create(api)
        turns = self.turns(lambda _: api)
        self.assertEqual(self.finish(turns.start(conversation, "earlier question"))[-1][0], "turn_completed")
        self.store.set_settings(conversation, "fixture", "high", runtime=ReceiptFixture.name)
        text = "new question\nwith a separate line"
        previous = [
            {"turn": 1, "type": "user", "text": "earlier question"},
            {"turn": 1, "type": "assistant", "text": "already said"},
            {"turn": 1, "type": "turn_end", "status": "completed"},
        ]
        expected = {"version": 1, "history": previous, "current_user": {"turn": 2, "type": "user", "text": text}}
        runtime = ReceiptFixture(json.dumps(expected, ensure_ascii=False, separators=(",", ":")), fault=fault)
        return conversation, self.turns(lambda _: runtime), runtime, text

    def test_api_public_history_bootstraps_and_reopens_a_claude_session(self):
        conversation, turns, runtime, text = self.bootstrap()
        self.assertEqual(self.finish(turns.start(conversation, text))[-1][0], "turn_completed")
        records = self.store.records(conversation)
        self.assertTrue(runtime.contexts[0].native_input.history_instruction)
        self.assertIsNotNone(cli_history.validated_terminal(records, records[-1]))
        reopened = ReceiptFixture("remember the old messages?")
        self.assertEqual(self.finish(self.turns(lambda _: reopened).start(
            conversation, "remember the old messages?"))[-1][0], "turn_completed")
        self.assertEqual(reopened.contexts[0].native_input.history_instruction, "")
        self.assertEqual(self.store.native_state(conversation, runtime.name)["data"],
                         {"session_id": "scripted-receipt"})

    def test_accepted_foreign_input_can_resume_after_failure_or_stop(self):
        for fault, expected in (("fail_after_receipt", "turn_failed"), ("partial", "turn_cancelled")):
            with self.subTest(fault=fault):
                conversation, turns, runtime, text = self.bootstrap(fault=fault)
                stream = turns.start(conversation, text)
                if fault == "partial":
                    self.assertEqual(stream.get(timeout=5)[0], "turn_started")
                    self.assertEqual(stream.get(timeout=5)[0], "text")
                    self.assertTrue(turns.cancel(conversation))
                events = self.finish(stream)
                self.assertEqual(events[-1][0], expected)
                if fault == "fail_after_receipt":
                    self.assertEqual(events[-1][1]["error_code"], "runtime_failed")
                before = self.store.records(conversation)
                self.assertNotIn("native_cli_history", before[-1])
                self.assertNotIn("reply", before[-1])
                self.assertEqual(self.store.native_state(conversation, runtime.name)[
                    "input_accepted_through_turn"], 2)
                self.store = Store(self.ws.home)
                followup = ReceiptFixture("only the new question", fault="missing")
                resumed = self.finish(self.turns(lambda _: followup).start(conversation, "only the new question"))
                self.assertEqual(resumed[-1][0], "turn_completed")
                after = self.store.records(conversation)
                self.assertEqual(after[:len(before)], before)
                self.assertEqual(next(row["native_input"]["resume_session"] for row in after
                                      if row["type"] == "launch" and row["turn"] == 3), "scripted-receipt")
                self.assertFalse(any(row["type"] == "tool_call" for row in after))

    def test_unverified_echo_or_adapted_input_refuses_handoff(self):
        for fault in ("missing", "foreign", "duplicate", "changed", "changed_stdin"):
            with self.subTest(fault=fault):
                conversation, turns, runtime, text = self.bootstrap(fault=fault)
                events = self.finish(turns.start(conversation, text))
                self.assertEqual(events[-1][1]["error_code"], "session_unavailable")
                records = self.store.records(conversation)
                self.assertNotIn("native_cli_history", records[-1])
                self.assertNotEqual(self.store.native_state(conversation, runtime.name)[
                    "input_accepted_through_turn"], 2)
                if fault == "changed_stdin":
                    self.assertFalse(any(r["turn"] == 2 and r["type"] == "launch" for r in records))
                followup = ReceiptFixture("next")
                refused = self.finish(self.turns(lambda _: followup).start(conversation, "next"))
                self.assertEqual(refused[-1][1]["error_code"], "session_unavailable")
                self.assertEqual(followup.contexts, [])

    def test_cancelled_handoff_refuses_if_receipt_became_contradictory(self):
        conversation, turns, runtime, text = self.bootstrap(fault="duplicate_on_stop")
        stream = turns.start(conversation, text)
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5)[0], "text")
        self.assertTrue(turns.cancel(conversation))
        self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
        rows = self.store.records(conversation)
        self.assertEqual(len([row for row in rows if row["type"] == "native_cli_input_accepted"]), 1)
        self.assertNotEqual(self.store.native_state(conversation, runtime.name)["input_accepted_through_turn"], 2)
        followup = ReceiptFixture("next")
        refused = self.finish(self.turns(lambda _: followup).start(conversation, "next"))
        self.assertEqual(refused[-1][1]["error_code"], "session_unavailable")
        self.assertEqual(followup.contexts, [])

    def test_history_source_mutation_keeps_native_resume_but_refuses_cross_backend_proof(self):
        runtime = ReceiptFixture("first")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, "first"))[-1][0],
                         "turn_completed")
        records = self.store.records(conversation)
        current = {"seq": records[-1]["seq"] + 1, "turn": 2, "type": "user", "text": "next"}
        state = self.store.native_state(conversation, runtime.name)["data"]
        self.assertEqual(cli_history.plan_input([*records, current], state).input.text, "next")
        changed = copy.deepcopy(records)
        changed[0]["text"] = "not what the process received"
        self.assertEqual(cli_history.plan_input([*changed, current], state).input.text, "next")
        self.assertIsNone(cli_history.validated_terminal(changed, changed[-1]))
        with self.assertRaises(NativeHistoryUnavailable):
            cli_history.plan_input([*changed, current], {})
        for prefix in (list(reversed(records)), records[1:]):
            with self.assertRaises(NativeHistoryUnavailable):
                cli_history.plan_input([*prefix, current], state)

    def test_native_opaque_state_stays_with_its_verified_session(self):
        runtime = ReceiptFixture("first", fault="opaque")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, "first"))[-1][0],
                         "turn_completed")
        records = self.store.records(conversation)
        self.assertIs(cli_history.validated_terminal(records, records[-1])["opaque"], True)
        current = {"seq": records[-1]["seq"] + 1, "turn": 2, "type": "user", "text": "next"}
        with self.assertRaises(NativeHistoryUnavailable):
            cli_history.plan_input([*records, current], {})
        native = self.store.native_state(conversation, runtime.name)["data"]
        self.assertEqual(cli_history.plan_input([*records, current], native).input.text, "next")

    def test_uncertain_effect_is_context_for_the_new_session_without_another_execution(self):
        arguments = {"operation": "create_event", "title": "Once"}
        result = {"status": "error", "error": "unknown_error", "uncertain": True, "created_id": "maybe"}
        registry = Mock()
        registry.begin.return_value.wait.return_value = result
        api = self.runtime(RUNTIMES[0], reply("openai", [("write", "calendar_write", arguments)]),
                           reply("openai", ["Outcome is uncertain."]), registry=registry)
        conversation = self.create(api)
        self.assertEqual(self.finish(self.turns(lambda _: api).start(conversation, "make one"))[-1][0],
                         "turn_completed")
        prior = [
            {"turn": 1, "type": "user", "text": "make one"},
            {"turn": 1, "type": "tool_call", "call_id": "write", "name": "calendar_write", "arguments": arguments},
            {"turn": 1, "type": "tool_result", "call_id": "write", "result": result, "outcome": "uncertain"},
            {"turn": 1, "type": "assistant", "text": "Outcome is uncertain."},
            {"turn": 1, "type": "turn_end", "status": "completed"},
        ]
        current = {"turn": 2, "type": "user", "text": "what happened?"}
        self.store.set_settings(conversation, "fixture", "high", runtime=ReceiptFixture.name)
        runtime = ReceiptFixture(json.dumps({"version": 1, "history": prior, "current_user": current},
                                            ensure_ascii=False, separators=(",", ":")))
        self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, current["text"]))[-1][0],
                         "turn_completed")
        self.assertEqual(registry.begin.call_count, 1)
        self.assertEqual(len([r for r in self.store.records(conversation) if r["type"] == "tool_call"]), 1)

    def test_cli_rejections_are_observations_and_mismatches_keep_actual_tool_results(self):
        for fault in ("native_rejected", "wrong_tool_result"):
            with self.subTest(fault=fault):
                runtime = ReceiptFixture("first", fault=fault)
                conversation = self.store.create(runtime.name, "fixture", "high")["id"]
                self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, "first"))[-1][0],
                                 "turn_completed")
                records = self.store.records(conversation)
                history = public_history(records)
                observation = next(entry for entry in history if entry["type"] == "native_tool_result")
                actual = [entry for entry in history if entry["type"] == "tool_result"]
                if fault == "native_rejected":
                    self.assertTrue(observation["is_error"])
                    self.assertEqual(next(entry["name"] for entry in history
                                          if entry["type"] == "native_tool_attempt"), "weather")
                    self.assertEqual(actual, [])
                    self.assertIsNotNone(cli_history.validated_terminal(records, records[-1]))
                else:
                    self.assertEqual(observation["content"], "different result")
                    self.assertEqual(actual[0]["outcome"], "completed")
                    self.assertIn("weather", actual[0]["result"].lower())
                    self.assertIsNone(cli_history.validated_terminal(records, records[-1]))

    def test_app_origin_collision_keeps_effects_but_proves_neither_history_nor_delivery(self):
        runtime = ReceiptFixture("first", fault="app_origin_collision")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, "first"))[-1][0],
                         "turn_completed")
        saved = self.store.records(conversation)
        result = next(row for row in saved if row["type"] == "tool_result")
        history = public_history(saved)
        observed = next(row for row in history if row["type"] == "native_tool_result")
        self.assertEqual((result["call_id"], result["result"]), (observed["call_id"], observed["content"]))
        self.assertIsNotNone(admission_seal_for(saved, 1, ordinary_cli=True))
        self.assertIsNone(cli_history.validated_terminal(saved, saved[-1]))
        self.assertEqual(self.store.snapshot(conversation, **CLIPublicSnapshotTests.target).cli_public_sources, [])
        self.assertFalse(any("identity_origin" in row or "invocation" in row for row in history))

        # Reuse the exact source observations in a stopped-ledger counterexample.
        # For app-origin, even a matching frame after the ledger result cannot
        # establish vendor delivery of that result.
        stopped = copy.deepcopy(saved)
        stopped.insert(result["seq"] - 1, {"turn": 1, "type": "stop", "status": "cancelled"})
        for sequence, row in enumerate(stopped, 1):
            row["seq"] = sequence
        stopped[-1].update(status="cancelled", next_actor="agent")
        stopped[-1].pop("reply")
        current = {"seq": len(stopped) + 1, "turn": 2, "type": "user", "text": "next"}
        state = {"session_id": "scripted-receipt"}
        with self.assertRaises(NativeHistoryUnavailable):
            cli_history.resume_session([*stopped, current], state, runtime.name, runtime.name)
        for row in stopped:
            if "invocation" in row:
                row["invocation"].pop("identity_origin")  # Old native records retain their meaning.
        self.assertEqual(cli_history.resume_session([*stopped, current], state, runtime.name, runtime.name),
                         state["session_id"])
        delivery = next(row for row in stopped if row["type"] == "native_cli_observation"
                        and row["kind"] == "tool_results")
        delivery.update(type="native_cli_observation_gap", message_id=None)
        with self.assertRaises(NativeHistoryUnavailable):
            cli_history.resume_session([*stopped, current], state, runtime.name, runtime.name)

        for replacement in ("native", "unknown", None):
            with self.subTest(replacement=replacement):
                changed = copy.deepcopy(saved)
                changed[result["seq"] - 1]["invocation"]["identity_origin"] = replacement
                self.assertIsNone(admission_seal_for(changed, 1, ordinary_cli=True))
        legacy = copy.deepcopy(saved)
        for row in legacy:
            if row["type"] == "tool_call":
                row["invocation"].pop("identity_origin")
            elif row["type"] == "tool_result":
                row["invocation"]["identity_origin"] = "native"
        self.assertIsNotNone(admission_seal_for(legacy, 1, ordinary_cli=True))

    def test_cli_observation_gaps_keep_reply_and_resume_without_handoff(self):
        assistant = {"session_id": "scripted-receipt", "message_id": None, "kind": "assistant", "blocks": [
            {"type": "text", "text": "native answer"}, {"type": "thinking"}, {"type": "redacted_thinking"},
            {"type": "tool_use", "id": "attempt", "name": "mcp__pa__weather", "input": {"query": "Fixture City"}},
            {"type": "unsupported"},
        ]}
        result = {"session_id": None, "message_id": "native-error", "kind": "tool_results", "blocks": [
            {"type": "tool_result", "tool_use_id": "attempt", "content": "No such tool", "is_error": True},
        ]}
        runtime = ReceiptFixture("first", output_gaps=(assistant, result))
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        with patch("packages.domain_api.invoke.Registry.begin") as execute:
            events = self.finish(self.turns(lambda _: runtime).start(conversation, "first"))
            self.assertEqual(events[-1][0], "turn_completed")
            self.assertEqual([event[1]["text"] for event in events if event[0] == "text"], ["native answer\n\n"])
            saved = self.store.records(conversation)
            launch = next(row for row in saved if row["type"] == "launch")
            gaps = [row for row in saved if row["type"] == "native_cli_observation_gap"]
            self.assertEqual(gaps, [
                {"seq": gaps[0]["seq"] + index, "turn": 1, "type": "native_cli_observation_gap",
                 "launch_id": launch["launch_id"], **gap}
                for index, gap in enumerate((assistant, result))
            ])
            text = next(row for row in saved if row["type"] == "native_cli_text")
            self.assertEqual(gaps[-1]["seq"] + 1, text["seq"])
            self.assertEqual(saved[-1]["reply"], "native answer\n\n")
            self.assertEqual([row for row in public_history(saved) if row["type"] == "assistant"],
                             [{"turn": 1, "type": "assistant", "text": "native answer\n\n"}])
            self.assertIsNotNone(admission_seal_for(saved, 1, ordinary_cli=True))
            self.assertNotIn("native_cli_history", saved[-1])
            snapshot = self.store.snapshot(conversation, **CLIPublicSnapshotTests.target)
            self.assertEqual(snapshot.cli_public_sources, [])
            self.assertEqual(snapshot.issues, ("turn:1:capture_incomplete",))
            for gap in gaps:
                self.assertIn({"seq": gap["seq"], "digest": history_digest(gap)},
                              saved[-1]["history_evidence"]["source_records"])
            mutated = copy.deepcopy(saved)
            mutated[gaps[0]["seq"] - 1]["blocks"][0]["text"] = "changed source"
            snapshot = build_history_snapshot(mutated, **CLIPublicSnapshotTests.target)
            self.assertIn("turn:1:source_evidence_changed", snapshot.issues)
            self.assertEqual(snapshot.cli_public_sources, [])

            self.store = Store(self.ws.home)
            resumed = ReceiptFixture("new question")
            self.assertEqual(self.finish(self.turns(lambda _: resumed).start(conversation, "new question"))[-1][0],
                             "turn_completed")
            after = self.store.records(conversation)
            self.assertEqual(after[:len(saved)], saved)
            self.assertEqual(next(row["native_input"]["resume_session"] for row in after
                                  if row["type"] == "launch" and row["turn"] == 2), "scripted-receipt")
            for cls in RUNTIMES:
                api = self.runtime(cls, reply(cls.provider, ["must not run"]))
                model = api.catalog[0]
                self.store.set_settings(conversation, model.id, model.default_effort, runtime=api.name)
                outcome = self.finish(self.turns(lambda _: api).start(conversation, "try a different backend"))
                self.assertEqual((outcome[-1][0], outcome[-1][1]["error_code"]),
                                 ("turn_failed", "session_unavailable"))
                self.assertFalse(api.transport.requests)
            execute.assert_not_called()

    def test_cli_observation_gap_does_not_mask_conflicting_present_identifiers(self):
        for session, message, error in (("wrong-session", None, "session_unavailable"),
                                        (None, "assistant-source", "session_unavailable"),
                                        (None, "", "runtime_failed"),
                                        ("scripted-receipt", "known", "runtime_failed")):
            with self.subTest(session=session, message=message):
                runtime = ReceiptFixture("first", output_gaps=(
                    {"session_id": session, "message_id": message, "kind": "assistant", "blocks": []},))
                conversation = self.store.create(runtime.name, "fixture", "high")["id"]
                events = self.finish(self.turns(lambda _: runtime).start(conversation, "first"))
                self.assertEqual((events[-1][0], events[-1][1]["error_code"]), ("turn_failed", error))
                saved = self.store.records(conversation)
                self.assertNotIn("reply", saved[-1])
                self.assertNotIn("native_cli_history", saved[-1])
                self.assertEqual(sum(row["type"] == "native_cli_observation_gap" for row in saved),
                                 int(message == "assistant-source"))

    def test_cli_observation_gap_journal_failure_blocks_later_output(self):
        gap = {"session_id": None, "message_id": None, "kind": "assistant", "blocks": [{"type": "unsupported"}]}
        runtime = ReceiptFixture("first", output_gaps=(gap,))
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        append = self.store.append

        def refuse_gap(conversation_id, turn, kind, **fields):
            if kind == "native_cli_observation_gap":
                raise OSError("fixture write refused")
            return append(conversation_id, turn, kind, **fields)

        with patch.object(self.store, "append", side_effect=refuse_gap):
            events = self.finish(self.turns(lambda _: runtime).start(conversation, "first"))
        self.assertEqual((events[-1][0], events[-1][1]["error_code"]), ("turn_failed", "runtime_failed"))
        self.assertFalse(any(kind == "text" for kind, _ in events))
        saved = self.store.records(conversation)
        self.assertFalse(any(row["type"] == "native_cli_text" for row in saved))
        self.assertNotIn("reply", saved[-1])
        self.assertNotIn("native_cli_history", saved[-1])

    def test_late_cli_observation_gap_invalidates_terminal_and_snapshot_proofs(self):
        runtime = ReceiptFixture("first")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, "first"))[-1][0],
                         "turn_completed")
        saved = self.store.records(conversation)
        end = saved[-1]
        self.assertIsNotNone(cli_history.validated_terminal(saved, end))
        self.assertEqual(len(self.store.snapshot(conversation, **CLIPublicSnapshotTests.target).cli_public_sources), 1)
        launch = next(row for row in saved if row["type"] == "launch")
        self.store.append(conversation, 1, "native_cli_observation_gap", launch_id=launch["launch_id"],
                          session_id=None, message_id="later", kind="assistant", blocks=[{"type": "thinking"}])
        changed = self.store.records(conversation)
        self.assertEqual(changed[:-1], saved)
        self.assertEqual(public_history(changed), public_history(saved))
        self.assertIsNone(cli_history.validated_terminal(changed, end))
        snapshot = self.store.snapshot(conversation, **CLIPublicSnapshotTests.target)
        self.assertEqual(snapshot.cli_public_sources, [])
        self.assertIn("turn:1:source_evidence_changed", snapshot.issues)


    def test_interrupted_cli_keeps_visible_text_and_input_receipt_without_claiming_history(self):
        gap = {"session_id": "scripted-receipt", "message_id": None, "kind": "assistant", "blocks": [
            {"type": "text", "text": "native answer"},
        ]}
        runtime = ReceiptFixture("first", fault="partial", output_gaps=(gap,))
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        turns = self.turns(lambda _: runtime)
        stream = turns.start(conversation, "first")
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5)[0], "text")
        self.assertTrue(turns.cancel(conversation))
        self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
        records = self.store.records(conversation)
        self.assertTrue(any(r["type"] == "native_cli_input_accepted" for r in records))
        self.assertEqual([r["text"] for r in public_history(records) if r["type"] == "assistant"], ["native answer"])
        self.assertTrue(any(r["type"] == "native_cli_observation_gap" for r in records))
        self.assertNotIn("native_cli_history", records[-1])
        self.store = Store(self.ws.home)
        reopened = ReceiptFixture("follow up", fault="missing")
        resumed = self.turns(lambda _: reopened)
        self.assertEqual(self.finish(resumed.start(conversation, "follow up"))[-1][0], "turn_completed")
        saved = self.store.records(conversation)
        launch = next(r for r in saved if r["turn"] == 2 and r["type"] == "launch")
        self.assertEqual(launch["native_input"]["resume_session"], "scripted-receipt")
        self.assertFalse(any(r["turn"] == 2 and r["type"] == "tool_call" for r in saved))
        self.assertNotIn("native_cli_history", saved[-1])  # Missing echo affects evidence, not the native outcome.

    def test_incomplete_cli_observations_do_not_hide_durable_loader_on_reopen(self):
        initial = ReceiptFixture("load it", fault="loader_without_observation")
        conversation = self.store.create(initial.name, "fixture", "high")["id"]
        self.assertEqual(self.finish(self.turns(lambda _: initial).start(conversation, "load it"))[-1][0],
                         "turn_completed")
        first = self.store.records(conversation)
        self.assertNotIn("native_cli_history", first[-1])
        self.store = Store(self.ws.home)
        resumed = ReceiptFixture("follow up", fault="resume_inventory")
        self.assertEqual(self.finish(self.turns(lambda _: resumed).start(conversation, "follow up"))[-1][0],
                         "turn_completed")
        saved = self.store.records(conversation)
        calls = [(r["turn"], r["name"]) for r in saved if r["type"] == "tool_call"]
        self.assertEqual(calls, [(1, "expand_skill_details")])
        self.assertEqual(self.store.native_state(conversation, initial.name)["data"],
                         {"session_id": "scripted-receipt"})

    def test_resume_refuses_foreign_suffix_without_dispatching_or_replacing_session(self):
        runtime = ReceiptFixture("first")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        native_turns = self.turns(lambda _: runtime)
        self.assertEqual(self.finish(native_turns.start(conversation, "first"))[-1][0], "turn_completed")

        class Foreign:
            def run(self, request, callbacks, cancel):
                callbacks.event(AssistantMessage("Foreign reply"))
                return Final(True)

        self.store.set_settings(conversation, "fixture", "high", runtime="openai-api")
        foreign_turns = self.turns(lambda _: Foreign())
        self.assertEqual(self.finish(foreign_turns.start(conversation, "foreign question"))[-1][0],
                         "turn_completed")
        self.store.set_settings(conversation, "fixture", "high", runtime=runtime.name)
        refused = self.finish(native_turns.start(conversation, "next"))
        self.assertEqual(refused[-1][1]["error_code"], "session_unavailable")
        self.assertEqual(len(runtime.contexts), 1)
        self.assertEqual(self.store.native_state(conversation, runtime.name)["data"],
                         {"session_id": "scripted-receipt"})
        self.assertTrue(any(r.get("reply") == "Foreign reply" for r in self.store.records(conversation)))

    def test_late_uncertain_app_effect_remains_saved_and_refuses_an_uninformed_resume(self):
        cancelled = threading.Event()
        entered = threading.Event()
        actual = {"status": "error", "error": "unknown_error", "uncertain": True, "created_id": "maybe"}

        class PendingWrite:
            def wait(self):
                entered.set()
                if not cancelled.wait(5):
                    raise RuntimeError("fixture did not receive Stop")
                return actual

            def cancel(self):
                cancelled.set()

        runtime = ReceiptFixture("do it", fault="late_effect")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        turns = self.turns(lambda _: runtime)
        with patch("packages.domain_api.invoke.Registry.begin", return_value=PendingWrite()) as execute:
            stream = turns.start(conversation, "do it")
            self.assertTrue(entered.wait(5))
            self.assertTrue(turns.cancel(conversation))
            self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
            refused = self.finish(turns.start(conversation, "what happened?"))
            self.assertEqual(refused[-1][1]["error_code"], "session_unavailable")
            execute.assert_called_once()
        records = self.store.records(conversation)
        result = next(r for r in records if r["type"] == "tool_result")
        stop = next(r for r in records if r["type"] == "stop")
        self.assertGreater(result["seq"], stop["seq"])
        self.assertEqual((result["outcome"], result["result"]), ("uncertain", actual))
        self.assertFalse(any(r["turn"] == 2 and r["type"] == "launch" for r in records))
        self.assertEqual(next(r for r in public_history(records) if r["type"] == "tool_result")["result"], actual)


CLI_CLOCK = "Current date and time (UTC): 2026-12-12T19:00:00Z\n"
CLI_RESUME_CLOCK = "Current date and time (UTC): 2026-12-13T19:00:00Z\n"
CLI_QUESTION = "Weather for Fixture City?\nUse the place I named."
SCRIPTED_CODEX_RESUME = f"""
import json, os, sys
from pathlib import Path
import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from packages.domain_api import generate

def configured(name):
    return next(json.loads(arg.partition('=')[2]) for arg in arguments
                if arg.startswith('mcp_servers.pa.' + name + '='))

async def tool_session(load):
    env = {{key: os.environ[key] for key in configured('env_vars') if key in os.environ}}
    env.update({{key: os.environ[key] for key in ('UV_OFFLINE', 'UV_PROJECT_ENVIRONMENT')}})
    parameters = StdioServerParameters(command=configured('command'), args=configured('args'), env=env)
    with anyio.fail_after(12):
        async with stdio_client(parameters) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                visible = [tool.name for tool in (await session.list_tools()).tools]
                assert visible == [entry['name'] for entry in generate.tools_document()['tools']] + ['expand_skill_details']
                if load:
                    learned = await session.call_tool('expand_skill_details', {{'name': 'weather'}})
                    assert not learned.isError and learned.content
                assert [tool.name for tool in (await session.list_tools()).tools] == visible

state = Path(os.environ['PA_FIXTURE_VENDOR_THREAD'])
question = sys.stdin.read()
arguments = sys.argv[1:]
if question == 'first':
    assert 'resume' not in arguments and not state.exists()
    assert {CLI_CLOCK.rstrip()!r} in next(json.loads(arg.partition('=')[2]) for arg in arguments
                                         if arg.startswith('developer_instructions='))
    anyio.run(tool_session, True)
    state.write_text('from the vendor thread')
    answer = 'First answer.'
else:
    assert arguments[-3:] == ['resume', 'fixture-thread', '-']
    if not state.exists():
        assert question == 'lost session'
        sys.stderr.write('no rollout found for thread id fixture-thread\\n')
        sys.exit(1)
    assert question == 'follow up'
    policy = next(json.loads(arg.partition('=')[2]) for arg in arguments
                  if arg.startswith('developer_instructions='))
    assert {CLI_RESUME_CLOCK.rstrip()!r} in policy and {CLI_CLOCK.rstrip()!r} not in policy
    anyio.run(tool_session, False)
    answer = 'Remembered ' + state.read_text() + '.'
print(json.dumps({{'type': 'thread.started', 'thread_id': 'fixture-thread'}}))
print(json.dumps({{'type': 'item.completed', 'item': {{'type': 'agent_message', 'text': answer}}}}))
print(json.dumps({{'type': 'turn.completed'}}))
"""
SCRIPTED_CODEX_HANDOFF = """
import json, os, sys
from pathlib import Path

state = Path(os.environ['PA_FIXTURE_CODEX_INPUTS'])
stdin = sys.stdin.read()
argv = sys.argv[1:]
policy = next(json.loads(arg.partition('=')[2]) for arg in argv if arg.startswith('developer_instructions='))
if state.exists():
    assert argv[-3:] == ['resume', 'handoff-thread', '-'] and stdin == 'only next question'
else:
    assert 'resume' not in argv and json.loads(stdin)['current_user']['text'] == 'new question'
with state.open('a') as handle:
    handle.write(json.dumps({'stdin': stdin, 'policy': policy, 'resume': argv[-3:]}) + '\\n')
print(json.dumps({'type': 'thread.started', 'thread_id': 'handoff-thread'}))
print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'Codex answer.'}}))
print(json.dumps({'type': 'turn.completed'}))
"""
SCRIPTED_CLAUDE = f"""
import json, os, sys, uuid
from pathlib import Path
import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from packages.domain_api import generate, invoke

arguments = sys.argv[1:]
request = json.loads(sys.stdin.read())
question = request['message']['content']
resuming = '--resume' in arguments
assert question == ('follow up' if resuming else {CLI_QUESTION!r})
if resuming:
    assert arguments[arguments.index('--resume') + 1] == request['session_id'] == 'scripted-cli'
assert '--replay-user-messages' in arguments
clock = {CLI_RESUME_CLOCK.rstrip()!r} if resuming else {CLI_CLOCK.rstrip()!r}
assert clock in arguments[arguments.index('--system-prompt') + 1]
config = json.loads(Path(arguments[arguments.index('--mcp-config') + 1]).read_text())
assert tuple(config['mcpServers']) == ('pa',)
server = config['mcpServers']['pa']
assert server['args'] == ['--require-invocation-channel']
print(json.dumps({{'type': 'system', 'subtype': 'init', 'session_id': 'scripted-cli'}}), flush=True)
print(json.dumps({{**request, 'session_id': 'scripted-cli', 'isReplay': True}}), flush=True)

def frame(kind, blocks):
    identity = str(uuid.uuid4())
    print(json.dumps({{'type': kind, 'session_id': 'scripted-cli', 'uuid': identity,
                       'parent_tool_use_id': None, 'message': {{'id': identity, 'role': kind,
                       'content': blocks}}}}), flush=True)

def use(identity, name, arguments):
    frame('assistant', [{{'type': 'tool_use', 'id': identity, 'name': name, 'input': arguments}}])

def result(identity, content, *, error=False):
    block = {{'type': 'tool_result', 'tool_use_id': identity, 'content': content}}
    if error:
        block['is_error'] = True
    frame('user', [block])

async def run():
    parameters = StdioServerParameters(command=server['command'], args=server['args'],
                                       env={{**os.environ, **server['env']}})
    with anyio.fail_after(12):
        async with stdio_client(parameters) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                visible = [tool.name for tool in (await session.list_tools()).tools]
                assert visible == [entry['name'] for entry in generate.tools_document()['tools']] + ['expand_skill_details']
                if resuming:
                    return
                arguments = {{'operation': 'search', 'query': 'Fixture City'}}
                use('unknown-call', 'weather', arguments)
                result('unknown-call', 'No such tool: weather', error=True)
                use('weather-call', 'mcp__pa__weather', arguments)
                answer = await session.call_tool('weather', arguments, meta={{'claudecode/toolUseId': 'weather-call'}})
                assert not answer.isError
                assert json.loads(answer.content[0].text)['data']['locations'] == [{{'name': 'Fixture City'}}]
                result('weather-call', [{{'type': 'text', 'text': answer.content[0].text}}])
                use('weather-skill', 'mcp__pa__expand_skill_details', {{'name': 'weather'}})
                loaded = await session.call_tool('expand_skill_details', {{'name': 'weather'}},
                                                 meta={{'claudecode/toolUseId': 'weather-skill'}})
                assert not loaded.isError
                result('weather-skill', [{{'type': 'text', 'text': loaded.content[0].text}}])
                assert [tool.name for tool in (await session.list_tools()).tools] == visible

anyio.run(run)
frame('assistant', [{{'type': 'text', 'text': 'Still here.' if resuming else 'A match for Fixture City.'}}])
print(json.dumps({{'type': 'result', 'subtype': 'success', 'is_error': False,
                  'terminal_reason': 'completed'}}), flush=True)
"""


class CLIPublicSnapshotTests(BindingCase):
    target = {"provider": "openai", "runtime": "openai-api", "wire_format": "responses-v1"}

    def complete_cli(self, *, clock=CLI_CLOCK, fault="native_rejected"):
        runtime = ReceiptFixture("first", fault=fault)
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        with patch("packages.agent.assistant_mode.context_update", return_value=clock):
            self.assertEqual(self.finish(self.turns(lambda _: runtime).start(conversation, "first"))[-1][0],
                             "turn_completed")
        return conversation, self.store.records(conversation)

    def test_locked_snapshot_binds_fresh_and_resumed_turns_without_exporting_opaque_state(self):
        conversation, _ = self.complete_cli(fault="opaque")
        with patch("packages.agent.assistant_mode.context_update", return_value=CLI_RESUME_CLOCK):
            turns = self.turns(lambda _: ReceiptFixture("next"))
            self.assertEqual(self.finish(turns.start(conversation, "next"))[-1][0], "turn_completed")
        saved = self.store.records(conversation)
        meta = self.store.meta(conversation)
        snapshot = self.store.snapshot(conversation, **self.target)
        self.assertEqual(snapshot.issues, ("turn:1:capture_incomplete", "turn:2:capture_incomplete"))
        self.assertFalse(snapshot.complete)
        self.assertEqual(snapshot.private_segments, [])
        self.assertEqual(snapshot.source_private_segments, [])
        self.assertEqual(snapshot.source_continuations, {})
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": CLI_CLOCK},
                                                          {"turn": 2, "text": CLI_RESUME_CLOCK}])
        expected = []
        for turn, clock in enumerate((CLI_CLOCK, CLI_RESUME_CLOCK), start=1):
            launch, end = [row for row in saved if row["turn"] == turn and row["type"] in ("launch", "end")]
            public = [entry for entry in public_history(saved) if entry["turn"] == turn]
            expected.append({
                "version": 1, "turn": turn, "runtime": "claude-code-local",
                "launch_ref": {"seq": launch["seq"], "digest": history_digest(launch)},
                "end_ref": {"seq": end["seq"], "digest": history_digest(end)},
                "terminal_source_digest": end["native_cli_history"]["source_digest"],
                "public_digest": history_digest(public), "clock_digest": history_digest(clock),
            })
        self.assertEqual(snapshot.cli_public_sources, expected)
        self.assertEqual(snapshot.source_records, [
            {"seq": row["seq"], "turn": row["turn"], "type": row["type"], "digest": history_digest(row)}
            for row in saved])
        self.assertNotIn("scripted-receipt", json.dumps(snapshot.cli_public_sources))
        snapshot.cli_public_sources[0]["launch_ref"]["digest"] = "tampered"
        snapshot.owned_context_updates[0]["text"] = "tampered"
        self.assertEqual(snapshot.cli_public_sources, expected)
        self.assertEqual(snapshot.digest, history_digest(json.loads(snapshot.payload)))
        self.assertEqual(self.store.records(conversation), saved)
        self.assertEqual(self.store.meta(conversation), meta)

    def test_tampered_terminal_or_source_never_exports_a_fact(self):
        _, saved = self.complete_cli()
        for damage in ("source", "receipt", "seal", "session", "proof_type", "order", "clock"):
            with self.subTest(damage=damage):
                records = copy.deepcopy(saved)
                end = records[-1]
                launch = next(row for row in records if row["type"] == "launch")
                receipt = next(row for row in records if row["type"] == "native_cli_input_accepted")
                seal = next(row for row in records if row["type"] == "admission_seal")
                if damage == "source":
                    records[0]["text"] = "Changed user input"
                elif damage == "receipt":
                    receipt["message_id"] = "unrelated"
                elif damage == "seal":
                    seal["seal"]["drained"] = False
                elif damage == "session":
                    receipt["session_id"] = "unrelated"
                elif damage == "proof_type":
                    end["native_cli_history"]["version"] = True
                elif damage == "order":
                    i, j, _ = [i for i, row in enumerate(records) if row["type"] == "native_cli_observation"]
                    records[i], records[j] = records[j], records[i]
                    records[i]["seq"], records[j]["seq"] = records[j]["seq"], records[i]["seq"]
                else:
                    launch["native_input"]["clock"] = CLI_RESUME_CLOCK
                # Consistent legacy manifests cannot replace a validated CLI terminal proof.
                end["history_evidence"] = history_evidence(records, turn=1, source_id=launch["launch_id"],
                                                           complete=False, segment_sequences=())
                snapshot = build_history_snapshot(records, **self.target)
                self.assertEqual(snapshot.cli_public_sources, [])
                self.assertEqual(snapshot.owned_context_updates, [])
                self.assertIn("turn:1:capture_incomplete", snapshot.issues)

    def test_missing_or_unknown_opaque_marker_and_invalid_clock_refuse(self):
        _, saved = self.complete_cli(fault="opaque")
        for replacement in ([], [{"type": "unsupported"}]):
            records = copy.deepcopy(saved)
            observation = next(row for row in records if row["type"] == "native_cli_observation")
            observation["blocks"][:1] = replacement
            snapshot = build_history_snapshot(records, **self.target)
            self.assertEqual(snapshot.cli_public_sources, [])
            self.assertEqual(snapshot.public_history, public_history(saved))
        _, invalid = self.complete_cli(clock="Current date and time (UTC): 2026-02-30T19:00:00Z\n")
        self.assertIsNotNone(cli_history.validated_terminal(invalid, invalid[-1]))
        self.assertEqual(build_history_snapshot(invalid, **self.target).cli_public_sources, [])

    def test_conflicting_owned_clock_retains_refusal(self):
        _, cli = self.complete_cli(fault=None)
        api = self.runtime(RUNTIMES[0], reply("openai", ["native answer\n\n"]))
        conversation = self.create(api)
        with patch("packages.agent.assistant_mode.context_update", return_value=CLI_RESUME_CLOCK):
            self.assertEqual(self.finish(self.turns(lambda _: api).start(conversation, "first"))[-1][0],
                             "turn_completed")
        state = self.store.continuation(conversation, "openai")
        snapshot = build_history_snapshot(cli, **self.target, continuations={"openai": state})
        self.assertIn("turn:1:owned_context_conflict", snapshot.issues)
        self.assertIn("turn:1:capture_incomplete", snapshot.issues)
        self.assertNotEqual(snapshot.cli_public_sources[0]["clock_digest"],
                            history_digest(snapshot.owned_context_updates[0]["text"]))

    def test_stopped_cli_keeps_observed_text_without_a_snapshot_fact(self):
        runtime = ReceiptFixture("first", fault="partial")
        conversation = self.store.create(runtime.name, "fixture", "high")["id"]
        turns = self.turns(lambda _: runtime)
        stream = turns.start(conversation, "first")
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5)[0], "text")
        self.assertTrue(turns.cancel(conversation))
        self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
        snapshot = self.store.snapshot(conversation, **self.target)
        self.assertEqual(snapshot.cli_public_sources, [])
        self.assertEqual(snapshot.owned_context_updates, [])
        self.assertIn("turn:1:capture_incomplete", snapshot.issues)
        self.assertIn({"turn": 1, "type": "assistant", "text": "native answer"}, snapshot.public_history)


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
