"""Visible handoffs and process lifetime through the ordinary CLI path."""
import json
import os
import socket
import sys
import threading
import unittest
from unittest.mock import patch

from kit import REPO, Workspace, wait_until
from packages.agent import procs, runtimes
from packages.agent.context import owned_clocks, public_history
from packages.agent.runner import EventSink, Turns, _Turn
from packages.agent.runtimes.base import AssistantMessage, Final, Text, ToolCall, ToolResult
from packages.agent.store import Store


class HandoffTests(unittest.TestCase):
    def test_native_api_native_appends_only_the_foreign_suffix(self):
        ws = Workspace()
        self.addCleanup(ws.remove)
        stored = ws.stub_dir / "input.jsonl"
        child = ws.bin / "codex"
        child.write_text(f'#!{sys.executable}\n' + '''import json, os, signal, sys, time
assert not any(key.startswith('PA_INVOCATION_') for key in os.environ)
prompt = sys.stdin.read()
with open(os.environ['FIXTURE_INPUT'], 'a') as log:
    log.write(json.dumps([prompt, sys.argv[-3:]]) + '\\n')
if prompt == 'first question':
    assert 'resume' not in sys.argv
else:
    assert sys.argv[-3:] == ['resume', 'saved-thread', '-']
for row in ({'type': 'thread.started', 'thread_id': 'saved-thread'},
            {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'native reply'}},
            {'type': 'turn.completed'}):
    print(json.dumps(row), flush=True)
if prompt == 'first question':
    # Retain the output pipes after the leader exits, even across TERM.
    ready, notify = os.pipe()
    if os.fork() == 0:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        os.write(notify, b'x')
        time.sleep(12)
        os._exit(0)
    os.read(ready, 1)
''')
        child.chmod(0o700)
        store = Store(ws.home)
        conversation = store.create("codex-local", "fixture", "high")["id"]
        requests = []

        class Api:
            provider = "openai"

            def run(self, request, callbacks, cancel):
                requests.append(request)
                callbacks.event(ToolCall("api-call", "weather", {"hour": 16}))
                callbacks.event(ToolResult("api-call", {"temperature": 70.5}))
                for message in ("first API part", "second API part"):
                    callbacks.event(Text(message))
                    callbacks.event(AssistantMessage(message))
                return Final(True)

        def send(store, question):
            turns = Turns(store, str(REPO), lambda name: Api() if name == "openai-api" else runtimes.get(name))
            try:
                events = turns.start(conversation, question)
                rows = list(iter(lambda: events.get(timeout=8), None))
                self.assertEqual(rows[-1][0], "turn_completed", rows)
            finally:
                turns.shutdown()

        clock = "Current date and time (UTC): 2026-12-13T02:00:00Z\n"
        with (patch.dict(os.environ, {"PATH": str(ws.bin) + os.pathsep + os.environ["PATH"],
                                     "FIXTURE_INPUT": str(stored)}),
              patch("packages.agent.runner.assistant_mode.context_update", return_value=clock)):
            send(store, "first question")
            original = store.records(conversation)
            store.set_settings(conversation, "fixture", "high", runtime="openai-api")
            send(store, "API question")
            store = Store(ws.home)
            store.set_settings(conversation, "fixture", "high", runtime="codex-local")
            send(store, "return to native")
            send(store, "current question only")

        first, imported, followup = [json.loads(line) for line in stored.read_text().splitlines()]
        self.assertEqual(first[0], "first question")
        self.assertEqual(followup[0], "current question only")
        saved = store.records(conversation)
        public = public_history(saved)
        self.assertEqual(json.loads(imported[0]), {"version": 1, "history": [r for r in public if r["turn"] == 2],
                         "current_user": {"turn": 3, "type": "user", "text": "return to native"}})
        self.assertEqual([r["text"] for r in public if r["turn"] == 2 and r["type"] == "assistant"],
                         ["first API part", "second API part"])
        self.assertEqual([(r["turn"], r["name"]) for r in public if r["type"] == "tool_call"], [(2, "weather")])
        self.assertEqual(requests[0].history[:-1], public_history(original))
        self.assertEqual(requests[0].context_updates, owned_clocks(saved[:len(original) + 2], {}))
        self.assertEqual(saved[:len(original)], original)
        self.assertEqual(store.meta(conversation)["native"], {"thread_id": "saved-thread"})

    def test_native_stop_gives_ordinary_mcp_time_to_end_its_separate_task_group(self):
        ws = Workspace()
        self.addCleanup(ws.remove)
        marker = ws.stub_dir / "utility-pid"
        utility = ws.bin / "fixture-utility"
        utility.write_text(f'#!{sys.executable}\n' + '''import os, signal, time
from pathlib import Path
signal.signal(signal.SIGINT, signal.SIG_IGN)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
signal.alarm(10)
Path(os.environ['FIXTURE_UTILITY']).write_text(str(os.getpid()))
time.sleep(10)
''')
        utility.chmod(0o700)
        mcp_fixture = ws.stub_dir / "fixture_mcp_server.py"
        mcp_fixture.write_text('''import os
from pathlib import Path
from packages.domain_api import execute, mcp_server

class Registry(mcp_server.invoke.Registry):
    def refusal(self, name, arguments):
        assert name == 'weather' and arguments == {}

    def begin(self, name, arguments, sink, call_id):
        return execute.start(['bin/fixture-utility'], None, sink, call_id=call_id,
                             root=Path(os.environ['FIXTURE_UTILITY']).parents[1], terminate_after=0, kill_after=.25)

mcp_server.invoke.Registry = Registry
raise SystemExit(mcp_server.main([]))
''')
        cli = ws.bin / "codex"
        cli.write_text(f'#!{sys.executable}\n' + '''import json, os, subprocess, sys, time
prompt = sys.stdin.read()
if prompt == 'follow up after stop':
    assert sys.argv[-3:] == ['resume', 'stop-thread', '-']
    print(json.dumps({'type': 'thread.started', 'thread_id': 'stop-thread'}))
    print(json.dumps({'type': 'turn.completed'}))
    sys.exit(0)
assert prompt == 'start fixture task'
assert not any(key.startswith('PA_INVOCATION_') for key in os.environ)
server = subprocess.Popen([sys.executable, os.environ['FIXTURE_MCP']], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True)
for msg in (
    {'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05', 'capabilities': {},
                                               'clientInfo': {'name': 'fixture', 'version': '1'}}},
    {'method': 'notifications/initialized'},
    {'id': 2, 'method': 'tools/call', 'params': {'name': 'weather', 'arguments': {}}},
):
    server.stdin.write(json.dumps({'jsonrpc': '2.0', **msg}) + '\\n')
    server.stdin.flush()
    if msg.get('id') == 1:
        assert 'result' in json.loads(server.stdout.readline())
print(json.dumps({'type': 'thread.started', 'thread_id': 'stop-thread'}), flush=True)
print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'visible partial'}}), flush=True)
reply = json.loads(server.stdout.readline())
assert not reply.get('error') and not reply['result'].get('isError'), reply
time.sleep(10)
''')
        cli.chmod(0o700)
        store = Store(ws.home)
        conversation = store.create("codex-local", "fixture", "high")["id"]
        turns = Turns(store, str(REPO), runtimes.get)
        self.addCleanup(turns.shutdown)
        with (patch.dict(os.environ, {"PATH": str(ws.bin) + os.pathsep + os.environ["PATH"],
                                     "PYTHONPATH": str(REPO), "FIXTURE_MCP": str(mcp_fixture),
                                     "FIXTURE_UTILITY": str(marker)}), patch.object(procs, "TERM_WAIT_SECONDS", .08)):
            stream = turns.start(conversation, "start fixture task")
            pid = int(wait_until(lambda: marker.exists() and marker.read_text(), "the task's identity", timeout=5))
            identity = procs.identity(pid)
            self.assertEqual(identity["pgid"], pid)
            self.addCleanup(procs.terminate_owned, identity)
            wait_until(lambda: any(row["type"] == "assistant_fragment" for row in store.records(conversation)),
                       "visible partial reply", timeout=3)
            self.assertTrue(turns.cancel(conversation))
            followup = turns.start(conversation, "follow up after stop")
            self.assertEqual(list(iter(lambda: followup.get(timeout=3), None))[-1][0], "turn_completed")
        self.assertFalse(procs.owned(identity))
        self.assertEqual(list(iter(lambda: stream.get(timeout=3), None))[-1][0], "turn_cancelled")
        records = store.records(conversation)
        self.assertNotIn("reply", next(row for row in records if row["type"] == "end"))
        self.assertIn({"turn": 1, "type": "assistant", "text": "visible partial\n\n"}, public_history(records))
        self.assertFalse(any(row["type"] in ("tool_call", "tool_result") for row in records))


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
