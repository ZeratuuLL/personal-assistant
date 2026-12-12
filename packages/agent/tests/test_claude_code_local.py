"""claude-code-local checks: the real server and description against a stand-in ``claude``.

Each test starts the ordinary server as a subprocess with a stand-in ``claude``
first on a ``PATH`` that leaves the installed CLI out, so no test can reach the
real Claude Code. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v

The stand-in is this file run as ``test_claude_code_local.py --stand-in-claude ARGS...``.
It answers in Claude Code's own output format, taken from ``profiles/claude.json``.
Ordinary turns submit their actual stdin receipt to the generated local bridge,
then consume gateway SSE from a separate synthetic model listener. The fake
client resolves the selected alias through its own catalog, just as declared by
that fixture. Profile replays remain parser-only examples, not history evidence.
It appends its arguments, prompt, folder and which of the two key variables it was
given (names only) to ``$STUB_DIR/invocations.jsonl``, and keeps a session file per
session under ``$STUB_DIR/sessions/``; resuming a session whose file is gone fails
the way Claude Code does. The prompt is either ``replay:RUN``, one whole captured
run from the profile, or space-separated steps:

- ``say:WORD``   one whole reply message ``WORD``
- ``count``      a reply message ``turns=N``, N being the earlier turns of this session
- ``hold:NAME``  write ``hold-NAME.pid`` and wait for ``release-NAME`` in ``$STUB_DIR``
- ``final``      Claude Code's line for a completed turn, repeating the last message
- ``final:FIELD=JSON``  that line with one field changed: made up here, never captured
- ``empty``      the empty ``result`` line Claude Code can print before the real one
- ``exit:N``     exit at once with status N

Started with ``--input-format stream-json`` it is not a turn. It answers the
``initialize`` control request Claude Code is asked for its models with, from the
synthetic ``profiles/claude_catalog.json``, and keeps reading until its input
ends. Such a start is recorded apart from turns, in
``$STUB_DIR/catalog-starts.jsonl``, and every message it was sent in
``catalog-messages.jsonl``, so the counts and arguments in ``invocations.jsonl``
stay those of turns alone. The server lets a conversation select only a model that
answer offers, with one of that model's efforts; the profile's models are
``model-low`` (low, medium), ``model-high`` (medium, high), ``model-x`` (low,
medium, high, xhigh, max), ``model-plain`` (no effort), ``model-untold`` (nothing
said about effort) and the ``default`` alias.
"""
import http.client
import http.server
import json
import os
import re
import shutil
import sys
import threading
import time
import unittest
import uuid
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch

from kit import REASONS, REPO, Server, Workspace, asked, pid_alive, replied, saved_turn, wait_until

from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.base import CatalogModel, TurnContext
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.domain_api import definition, generate

STAND_IN = "--stand-in-claude"
PROFILE = json.loads((Path(__file__).parent / "profiles" / "claude.json").read_text(encoding="utf-8"))
CATALOG = json.loads((Path(__file__).parent / "profiles" / "claude_catalog.json").read_text(encoding="utf-8"))
KEY_NAMES = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")
EFFORTS = ["low", "medium", "high", "xhigh", "max"]
FINALS = {"turn_completed", "turn_failed", "turn_cancelled"}
# Personal-assistant mode, spelled out here rather than taken from the code under test.
MODE_ENV = ("ENABLE_CLAUDEAI_MCP_SERVERS", "MCP_TOOL_TIMEOUT", "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT", "PA_EVENT_SINK",
            "PA_EVENT_TOKEN")
CALL_LIMIT_MS = 64_800 * 1000


def _print(event: dict, **values: str) -> None:
    line = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
    for name, value in values.items():
        line = line.replace(f"<{name}>", value)
    sys.stdout.buffer.write(line.encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def _replay(run: dict, session: str) -> int:
    sys.stderr.write(run.get("stderr", "").replace("<session>", session))
    sys.stderr.flush()
    for event in run["stdout"]:
        _print(event, session=session)
    return run["exit"]


def list_models(argv: list[str], stub_dir: Path) -> int:
    """Started for stream-json input: answer the ``initialize`` control request until the input ends; never a turn."""
    # Both records are written as things happen: the server ends this process once it has its answer.
    with open(stub_dir / "catalog-starts.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({"argv": argv, "cwd": os.getcwd(),
                              "key_names": [name for name in KEY_NAMES if name in os.environ]}) + "\n")
    session = str(uuid.uuid4())
    for line in sys.stdin:
        message = json.loads(line)
        with open(stub_dir / "catalog-messages.jsonl", "a", encoding="utf-8") as log:
            log.write(json.dumps(message) + "\n")
        if message.get("type") == "control_request" and message["request"].get("subtype") == "initialize":
            for event in CATALOG["lines"]:  # what Claude Code prints before it answers
                _print(event, session=session)
            _print({"type": "control_response", "response": {
                "subtype": "success", "request_id": message["request_id"], "response": CATALOG["response"]}})
    return 0


def model_reply(argv: list[str], prompt: str, session: str, earlier: int) -> str:
    """Stand-in engine: current stdin -> owned bridge -> consumed provider SSE.

    Read only the generated plugin constants and our own session state. The
    child never reads app records, synthesizes captures, or attests history.
    """
    plugin = Path(argv[argv.index("--plugin-dir") + 1])
    module = (plugin / "hooks/register.ts").read_text()
    constants = {}
    for name in ("base", "token", "binding"):
        match = re.search(r"^const " + name + r": [^=]+ = (.+);$", module, re.MULTILINE)
        if match is None:
            raise ValueError("missing synthetic plugin binding")
        constants[name] = json.loads(match[1])
    endpoint = urlsplit(constants["base"])
    if endpoint.hostname != "127.0.0.1" or os.environ["ANTHROPIC_BASE_URL"] != constants["base"]:
        raise ValueError("fixture requires its owned loopback bridge")
    source = {"compose": True, "context": True, "input": {
        "binding": constants["binding"], "count": 1, "origin": {"kind": "sdk"},
        "text": prompt, "forbidden": []}}
    selected = argv[argv.index("--model") + 1]
    catalog_model = next(model for model in CATALOG["response"]["models"] if model["value"] == selected)
    wire_model = catalog_model.get("resolvedModel", selected)
    raw = {"model": wire_model, "stream": True, "max_tokens": 2048,
           "system": "synthetic native harness", "tools": [],
           "messages": [{"role": "user", "content": prompt}]}
    bridge = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=15)
    try:
        bridge.request("POST", "/assemble", json.dumps({"source": source, "raw": raw}),
                       {"Content-Type": "application/json", "x-pa-bridge": constants["token"]})
        response = bridge.getresponse()
        reply = response.read()
        if response.status != 200:
            raise ValueError("synthetic input was refused")
        body = json.loads(reply)["body"]
        bridge.request("POST", "/v1/messages", body.encode("utf-8"), {
            "Content-Type": "application/json", "x-fixture-pid": str(os.getpid()),
            "x-fixture-earlier": str(earlier)})
        response = bridge.getresponse()
        if response.status != 200:
            raise ValueError("synthetic request was refused")
        text, last, stopped = {}, "", False
        for line in response:
            if not line.startswith(b"data: "):
                continue
            event = json.loads(line[6:])
            kind = event["type"]
            if kind == "content_block_start":
                block = event["content_block"]
                if block["type"] != "text":
                    raise ValueError("fixture cannot execute a provider tool")
                text[event["index"]] = block["text"]
            elif kind == "content_block_delta":
                text[event["index"]] += event["delta"]["text"]
            elif kind == "content_block_stop":
                last = text.pop(event["index"])
                _print(PROFILE["lines"]["assistant_text"], session=session, text=last)
            elif kind == "message_stop":
                stopped = True
        if not stopped:
            raise ValueError("synthetic response was incomplete")
        return last
    finally:
        bridge.close()


def stand_in(argv: list[str]) -> int:
    stub_dir = Path(os.environ["STUB_DIR"])
    if "--input-format" in argv:
        return list_models(argv, stub_dir)
    prompt = sys.stdin.read()
    # The per-turn tool configuration as it is while the turn runs, and what the launch set in the environment.
    config = Path(argv[argv.index("--mcp-config") + 1])
    with open(stub_dir / "invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({"argv": argv, "prompt": prompt, "pid": os.getpid(), "cwd": os.getcwd(),
                              "key_names": [name for name in KEY_NAMES if name in os.environ],
                              "config": json.loads(config.read_text(encoding="utf-8")),
                              "config_mode": oct(config.stat().st_mode & 0o777),
                              "env": {name: os.environ.get(name) for name in MODE_ENV}}) + "\n")

    sessions = stub_dir / "sessions"
    if "--resume" in argv:
        session = argv[argv.index("--resume") + 1]
        if not (sessions / f"{session}.json").exists():
            return _replay(PROFILE["runs"]["lost-session"], session)
        earlier = json.loads((sessions / f"{session}.json").read_text())["turns"]
    else:
        session, earlier = str(uuid.uuid4()), 0
    sessions.mkdir(exist_ok=True)
    (sessions / f"{session}.json").write_text(json.dumps({"turns": earlier + 1}))

    if prompt.startswith("replay:"):
        return _replay(PROFILE["runs"][prompt.strip()[len("replay:"):]], session)
    lines = PROFILE["lines"]
    _print(lines["init"], session=session)
    _print(lines["commands_changed"], session=session)
    last = model_reply(argv, prompt, session, earlier)
    for step in prompt.split():
        kind, _, value = step.partition(":")
        if kind == "final":
            field, _, changed = value.partition("=")
            _print(lines["rate_limit_event"], session=session)
            _print({**lines["result"], **({field: json.loads(changed)} if field else {})}, session=session, text=last)
        elif kind == "empty":
            _print(lines["empty_result"], session=session)
        elif kind == "exit":
            return int(value)
    return 0


def said(*messages: str) -> str:
    """Reply text for whole Claude Code messages: each one ends its own paragraph."""
    return "".join(message + "\n\n" for message in messages)


def replies(run: str) -> list[str]:
    """The text Claude Code itself said in a captured run, message by message."""
    return [block["text"] for event in PROFILE["runs"][run]["stdout"] if event["type"] == "assistant"
            for block in event["message"]["content"] if block["type"] == "text"]


def turn_config(home: Path, conversation: str, turn: int) -> Path:
    return Path(home) / "turns" / f"{conversation}-{turn}.mcp.json"


def bridge_launch_line(config: Path, plugin: str, model: str, effort: str,
                       session: str | None = None) -> list[str]:
    """Exact native argv, separate from the mandatory OS wrapper and private path."""
    names = sorted(["expand_skill_details", *(tool["name"] for tool in generate.tools_document()["tools"])])
    bindings = ["mcp__pa_native__" + name for name in names]
    resume = ["--resume", session] if session else []
    return ["-p", *resume, "--model", model, "--effort", effort,
            "--permission-mode", "dontAsk", "--permission-prompts", "none",
            "--setting-sources", "", "--plugin-dir", plugin,
            "--mcp-config", str(config), "--strict-mcp-config",
            "--tools", ",".join(bindings), "--allowedTools", *bindings,
            "--disallowedTools", "mcp__claude_ai_*", "Bash", "Read", "Edit", "Write", "NotebookEdit",
            "--output-format", "stream-json", "--verbose", "--include-partial-messages"]


class ClaudeCase(unittest.TestCase):
    def setUp(self):
        hermetic = patch.dict(os.environ, {"PATH": "/usr/bin:/bin"})  # the installed claude is not on it
        hermetic.start()
        self.addCleanup(hermetic.stop)
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_held_stand_ins)
        self.claude = self.ws.bin / "claude"
        self.claude.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{Path(__file__).resolve()}" {STAND_IN} "$@"\n')
        self.claude.chmod(0o755)
        self.consumer_requests = []
        self.consumer_stop = threading.Event()
        owner = self
        class Consumer(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                earlier = int(self.headers["x-fixture-earlier"])
                pid = int(self.headers["x-fixture-pid"])
                owner.consumer_requests.append({"body": body, "earlier": earlier})
                # Interpret only the current user input. Prior DSL is inert
                # provider history and is never replayed by this consumer.
                prompt = next(m["content"] for m in reversed(body["messages"]) if m["role"] == "user")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                def emit(kind, **fields):
                    self.wfile.write(("event: " + kind + "\ndata: " + json.dumps({"type":kind, **fields}) + "\n\n").encode())
                    self.wfile.flush()
                try:
                    emit("message_start", message={"id":uuid.uuid4().hex,"type":"message","role":"assistant",
                        "model":body["model"],"content":[],"stop_reason":None,"stop_sequence":None,"usage":{}})
                    index = 0
                    for step in prompt.split():
                        kind, _, value = step.partition(":")
                        if kind in ("say", "count"):
                            text = value if kind == "say" else f"turns={earlier}"
                            emit("content_block_start", index=index, content_block={"type":"text","text":text})
                            emit("content_block_stop", index=index)
                            index += 1
                        elif kind == "hold":
                            (owner.ws.stub_dir / f"hold-{value}.pid").write_text(str(pid))
                            deadline = time.monotonic() + 15
                            while not (owner.ws.stub_dir / f"release-{value}").exists():
                                if owner.consumer_stop.wait(.02) or not pid_alive(pid) or time.monotonic() >= deadline:
                                    return  # Truly partial SSE; do not emit message_stop.
                        elif kind == "exit":
                            break
                    emit("message_delta", delta={"stop_reason":"end_turn","stop_sequence":None})
                    emit("message_stop")
                except (BrokenPipeError, ConnectionResetError):
                    pass
        self.consumer = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Consumer)
        self.consumer_thread = threading.Thread(target=self.consumer.serve_forever, daemon=True)
        self.consumer_thread.start()
        self.addCleanup(self.close_consumer)

    def close_consumer(self):
        self.consumer_stop.set()
        self.consumer.shutdown()
        self.consumer.server_close()
        self.consumer_thread.join(2)

    def end_held_stand_ins(self):
        for marker in self.ws.stub_dir.glob("hold-*.pid"):
            try:
                os.kill(int(marker.read_text()), 9)
            except ProcessLookupError:
                pass

    def serve(self, **options) -> Server:
        env = {**options.pop("env", {}), "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{self.consumer.server_port}"}
        server = Server(self.ws, neutral=False, env=env, **options).start()
        self.addCleanup(server.stop)
        return server

    def launches(self, conversation):
        return [record for record in self.ws.records(conversation) if record["type"] == "launch"]

    def native(self, conversation) -> dict:
        return json.loads((self.ws.home / "conversations" / conversation / "meta.json").read_text())["native"]

    def sessions(self) -> list[str]:
        return sorted(path.stem for path in (self.ws.stub_dir / "sessions").glob("*.json"))

    def _recorded(self, name: str) -> list[dict]:
        path = self.ws.stub_dir / name
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def catalog_starts(self) -> list[dict]:
        """One record per time the stand-in was started to list models; never a turn."""
        return self._recorded("catalog-starts.jsonl")

    def catalog_messages(self) -> list[dict]:
        return self._recorded("catalog-messages.jsonl")

    def assert_launch(self, invocation, conversation, turn, model, effort, session=None, launch=None):
        plugin = invocation["argv"][invocation["argv"].index("--plugin-dir") + 1]
        self.assertTrue(Path(plugin).is_relative_to(self.ws.home / "turns"))
        expected = bridge_launch_line(turn_config(self.ws.home, conversation, turn), plugin, model, effort, session)
        self.assertEqual(invocation["argv"], expected)
        if launch is not None:
            self.assertEqual(launch["argv"][:2], ["/usr/bin/sandbox-exec", "-p"])
            self.assertIn("(deny network*)", launch["argv"][2])
            self.assertEqual(launch["argv"][3:], [str(self.claude), *expected])

    def public_turn_log(self, conversation, turn):
        # The original user/launch/end assertions remain exact. Private source
        # captures and admission receipts now have separate protocol checks.
        return [r for r in self.ws.turn_log(conversation, turn)
                if r["type"] not in ("private_segment", "admission_seal")]


class AssistantModeTests(ClaudeCase):
    def test_each_turn_gets_a_private_configuration_with_its_own_token_and_the_one_call_limit(self):
        # Exact native argv and the OS wrapper are checked independently below.
        server = self.serve()
        conversation = server.create("claude-code-local", "model-x", "low")
        self.assertEqual(server.turn(conversation, "say:a final").names()[-1], "turn_completed")
        held = server.stream(conversation, "say:b hold:mode final")
        self.ws.hold_pid("mode")
        self.assertEqual(oct(turn_config(self.ws.home, conversation, 2).stat().st_mode & 0o777), "0o600")
        self.ws.release("mode")
        held.finish()
        self.assertEqual([p.name for p in (self.ws.home / "turns").iterdir()], ["native-captures"],
                         "private response evidence persists; launch configs and plugins are removed")
        first, second = self.ws.invocations()
        configs = [call["config"]["mcpServers"]["pa"]["env"] for call in (first, second)]
        tokens = [config["PA_EVENT_TOKEN"] for config in configs]
        self.assertRegex(tokens[0], r"^[0-9a-f]{32}$")
        self.assertNotEqual(*tokens)
        self.assertNotIn(tokens[0], " ".join(first["argv"]))  # in the private file, not on the command line
        self.assertEqual([call["env"]["PA_EVENT_TOKEN"] for call in (first, second)], tokens)
        self.assertEqual(first["config"], {"mcpServers": {"pa": {
            "command": str(REPO / "bin" / "pa-tools"), "args": ["--require-invocation-channel"],
            "timeout": CALL_LIMIT_MS, "env": configs[0]}}})
        for number, config in enumerate(configs, 1):
            self.assertEqual(set(config), {"PA_EVENT_SINK", "PA_EVENT_TOKEN", "PA_INVOCATION_ADDRESS",
                                          "PA_INVOCATION_TOKEN", "PA_INVOCATION_SCOPE"})
            scope = json.loads(config["PA_INVOCATION_SCOPE"])
            self.assertEqual(scope, self.launches(conversation)[number-1]["invocation_scope"])
            self.assertEqual((scope["conversation_id"],scope["turn"]), (conversation,number))
            self.assertNotIn(config["PA_INVOCATION_TOKEN"], " ".join((first,second)[number-1]["argv"]))
        self.assertNotEqual(configs[0]["PA_INVOCATION_TOKEN"], configs[1]["PA_INVOCATION_TOKEN"])
        self.assertEqual({first["env"][name] for name in ("MCP_TOOL_TIMEOUT", "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT")},
                         {str(CALL_LIMIT_MS)})
        self.assertEqual(first["env"]["ENABLE_CLAUDEAI_MCP_SERVERS"], "false")
        # The one limit, strictly above every bound a tool definition declares.
        definition.check_call_limit(CALL_LIMIT_MS // 1000, definition.load_all(require_bound=True))


class HistoryGuardTests(unittest.TestCase):
    def setUp(self):
        # Launch construction has no model transport or native process to fake.
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)

    def test_imported_history_is_refused_before_launch_preparation(self):
        entries = [{"type": "user", "text": "Prior question"},
                   {"type": "tool_result", "call_id": "write-1",
                    "result": {"event_id": "event-1"}, "outcome": "uncertain"}]
        for native in ({}, {"session_id": "existing-session"}):
            for entry in entries:
                with self.subTest(native=native, entry=entry["type"]):
                    history = [entry]
                    before = json.dumps([native, history])
                    context = TurnContext("guard", 2, REPO, self.ws.home / "turns",
                                          "sink", "token", history=history,
                                          history_through_turn=1, input_accepted_through_turn=1)
                    with patch("packages.agent.runtimes.claude_code_local.assistant_mode.write_config") as prepare:
                        with self.assertRaises(NativeHistoryUnavailable) as error:
                            ClaudeCodeLocal().launch("model-x", "high", native, context)
                    self.assertEqual(error.exception.code, "session_unavailable")
                    prepare.assert_not_called()
                    self.assertEqual(json.dumps([native, history]), before)
        self.assertFalse((self.ws.home / "turns").exists())
        self.assertEqual(self.ws.invocations(), [])

    def test_empty_imported_history_preserves_fresh_and_saved_session_launch(self):
        from packages.agent.runner import Turns, _Turn
        from packages.agent.store import Store
        store = Store(self.ws.home)
        conversation = store.create("claude-code-local", "model-x", "high")["id"]
        store.append(conversation, 1, "user", text="ordinary current input")
        store.append(conversation, 1, "launch", runtime="claude-code-local", model="model-x", effort="high")
        runner = object.__new__(Turns)
        runner.store = store
        turn = _Turn(conversation, 1)
        turn.meta = store.meta(conversation)
        turn.native_pair = ("anthropic", "anthropic-native-v1")
        services = runner._native_services(turn, {
            "PA_INVOCATION_ADDRESS": "127.0.0.1:1", "PA_INVOCATION_TOKEN": "synthetic-invocation",
            "PA_INVOCATION_SCOPE": json.dumps(turn.invocation_scope)})
        context = TurnContext(conversation, 1, REPO, self.ws.home / "turns", "sink", "token",
                              native_services=services, history=[], history_through_turn=0)
        runtime = ClaudeCodeLocal()
        runtime.catalog_refresh_end(runtime.catalog_refresh_begin(),
                                    (CatalogModel('model-x', resolved_id='model-x-20990101'),))
        for session in (None, "existing-session"):
            with self.subTest(session=session):
                native = {"session_id": session} if session else {}
                launched = runtime.launch("model-x", "high", native, context)
                try:
                    self.assertEqual(launched.command_prefix, ())
                    self.assertIsNone(launched.close)
                    self.assertNotIn("--plugin-dir", launched.argv)
                    self.assertEqual(launched.argv[launched.argv.index("--model") + 1], "model-x")
                    self.assertEqual(launched.argv[launched.argv.index("--effort") + 1], "high")
                    self.assertEqual(launched.argv[launched.argv.index("--tools") + 1], "")
                    if session:
                        self.assertEqual(launched.argv[launched.argv.index("--resume") + 1], session)
                    else:
                        self.assertNotIn("--resume", launched.argv)
                    self.assertEqual(launched.files, (turn_config(self.ws.home, conversation, 1),))
                    self.assertTrue(launched.files[0].is_file())
                    self.assertEqual(native, {"session_id": session} if session else {})
                finally:
                    for config in launched.files:
                        config.unlink()
                self.assertFalse(launched.files[0].exists())
        self.assertEqual(self.ws.invocations(), [])


class LaunchTests(ClaudeCase):
    def test_launch_carries_the_exact_model_and_effort_and_later_turns_resume(self):
        server = self.serve()
        [listed] = [runtime for runtime in server.get("/v1/runtimes").json()["runtimes"]
                    if runtime["name"] == "claude-code-local"]
        self.assertEqual(listed, {"name": "claude-code-local", "efforts": EFFORTS, "installed": True})

        sessions = []
        for effort in ("low", "high"):
            model = f"model-{effort}"
            conversation = server.create("claude-code-local", model, effort)
            first = server.turn(conversation, "say:hello final")
            # the result line repeats "hello"; it is delivered once
            self.assertEqual((first.names(), first.text()), (["turn_started", "text", "turn_completed"], said("hello")))
            [launch] = self.launches(conversation)
            self.assertEqual((launch["model"], launch["effort"]), (model, effort))
            invocation = self.ws.invocations()[-1]
            self.assert_launch(invocation, conversation, 1, model, effort, launch=launch)
            self.assertEqual(Path(invocation["cwd"]), REPO)

            session = self.native(conversation)["session_id"]
            sessions.append(session)
            second = server.turn(conversation, "count say:again final")
            self.assertEqual((second.names()[-1], second.text()), ("turn_completed", said("turns=1", "again")))
            self.assert_launch(self.ws.invocations()[-1], conversation, 2, model, effort, session,
                               launch=self.launches(conversation)[1])
            self.assertEqual(self.native(conversation), {"session_id": session})
        self.assertEqual(self.sessions(), sorted(sessions))  # one session per conversation, none started by a resume

        # Claude Code would run an unknown effort at its default, so the server refuses it at creation.
        for effort in ("bogus", "minimal"):
            invalid = server.post("/v1/conversations",
                                  {"runtime": "claude-code-local", "model": "model-x", "effort": effort})
            self.assertEqual((invalid.status_code, invalid.json()["error"]["code"]), (400, "effort_invalid"))
        self.assertEqual(len(self.ws.invocations()), 4)
        self.assertEqual(len(self.catalog_starts()), 1)  # the models were listed once for all four selections

    def test_models_are_listed_by_claude_code_itself_without_a_turn(self):
        server = self.serve()
        self.assertEqual(self.catalog_starts(), [])  # listing the runtimes asked nothing of Claude Code
        catalog = server.get("/v1/runtimes/claude-code-local/models")
        self.assertEqual(catalog.status_code, 200, catalog.text)
        self.assertEqual(catalog.json(), {"runtime": "claude-code-local", "status": "ok", "reason": None, "models": [
            {"id": "model-low", "label": "Model Low", "resolved_id": "model-low-20990101",
             "efforts": ["low", "medium"], "default_effort": None},
            {"id": "model-high", "label": "Model High", "resolved_id": "model-high-20990101",
             "efforts": ["medium", "high"], "default_effort": None},
            {"id": "model-x", "label": "Model X", "resolved_id": "model-x-20990101",
             "efforts": ["low", "medium", "high", "xhigh", "max"], "default_effort": None},
            {"id": "model-plain", "label": "Model Plain", "resolved_id": "model-plain-20990101",
             "efforts": [], "default_effort": None},  # says it takes no effort
            {"id": "model-untold", "label": "Model Untold", "resolved_id": None,
             "efforts": None, "default_effort": None}]})  # says nothing: unknown, not guessed; no "default" alias
        self.assertNotIn("synthetic-account", catalog.text)  # the account details beside the models are dropped

        [start] = self.catalog_starts()
        self.assertEqual((start["argv"], start["key_names"], Path(start["cwd"])), (
            ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
             "--permission-mode", "plan", "--tools", "", "--no-session-persistence"], [], REPO))
        [message] = self.catalog_messages()  # one control request and no user message, so no model was called
        self.assertEqual((message["type"], message["request"]), ("control_request", {"subtype": "initialize"}))

        # Only a listed model with one of its own efforts can be selected, whatever Claude Code takes in general.
        for model, effort, code in (("default", "low", "model_not_in_catalog"),
                                    ("model-x-20990101", "low", "model_not_in_catalog"),  # a resolved id is not an id
                                    ("claude-free-text", "low", "model_not_in_catalog"),
                                    ("model-low", "high", "effort_invalid"), ("model-high", "low", "effort_invalid"),
                                    ("model-plain", "low", "effort_invalid"), ("model-untold", "low", "effort_invalid")):
            with self.subTest(model=model, effort=effort):
                refused = server.post("/v1/conversations",
                                      {"runtime": "claude-code-local", "model": model, "effort": effort})
                self.assertEqual((refused.status_code, refused.json()["error"]["code"]), (400, code))
        self.assertEqual(server.get("/v1/conversations").json(), {"conversations": []})
        self.assertEqual(len(self.catalog_starts()), 1)  # the kept listing answered them all
        self.assertEqual(self.ws.invocations(), [])  # and no turn was ever started

    def test_the_key_variables_never_reach_claude(self):
        secrets = {"OPENAI_API_KEY": "synthetic-openai-51c07e", "ANTHROPIC_API_KEY": "synthetic-anthropic-9ab4d2"}
        server = self.serve(env=secrets)
        conversation = server.create("claude-code-local", "model-x", "low")
        self.assertEqual(server.turn(conversation, "say:hi final").names()[-1], "turn_completed")
        self.assertEqual(server.turn(conversation, "replay:not-logged-in").names()[-1], "turn_failed")
        self.assertEqual([invocation["key_names"] for invocation in self.ws.invocations()], [[], []])
        self.assertEqual([start["key_names"] for start in self.catalog_starts()], [[]])  # nor when listing models
        server.stop()
        for path in self.ws.root.rglob("*"):
            if path.is_file():
                for value in secrets.values():
                    self.assertNotIn(value.encode(), path.read_bytes(), path)


class ConsumerEvidenceTests(ClaudeCase):
    def test_resolved_wire_and_full_history_reach_separate_consumer_from_actual_child(self):
        server = self.serve()
        conversation = server.create("claude-code-local", "model-x", "high")
        prompts = ("say:first final", "count say:second final")
        self.assertEqual(server.turn(conversation, prompts[0]).text(), said("first"))
        first_records = self.ws.records(conversation)
        self.assertEqual(server.turn(conversation, prompts[1]).text(), said("turns=1", "second"))
        records = self.ws.records(conversation)
        self.assertEqual(records[:len(first_records)], first_records)
        self.assertEqual(len(self.consumer_requests), 2)
        self.assertEqual(len(self.ws.invocations()), 2)
        self.assertEqual([request["earlier"] for request in self.consumer_requests], [0, 1])
        segments = [record for record in records if record["type"] == "private_segment"]
        receipts = [record for record in segments
                    if record["capture"]["source_response"].get("type") == "native_request_admission"]
        captures = [record for record in segments if record["segment"]["complete"]]
        self.assertEqual(len(segments), 4)
        self.assertEqual(len(receipts), 2)
        self.assertEqual(len(captures), 2)
        for number, (observed, record) in enumerate(zip(self.consumer_requests, captures), 1):
            body, capture = observed["body"], record["capture"]
            receipt = receipts[number-1]
            self.assertEqual(receipt["turn"], number)
            self.assertLess(receipt["seq"], record["seq"])
            self.assertFalse(receipt["segment"]["complete"])
            self.assertEqual(receipt["segment"]["response"]["public"], [])
            self.assertEqual(receipt["segment"]["response"]["output"], [])
            generation = receipt["capture"]["source_response"]["generation"]
            self.assertEqual(receipt["capture"]["source_response"]["version"], 1)
            self.assertEqual(generation["ordinal"], 1)
            self.assertEqual(generation["scope"]["turn"], number)
            self.assertEqual(generation["request"], body)
            self.assertEqual(receipt["capture"]["projected_prefix"], capture["projected_prefix"])
            self.assertEqual(record["segment"]["source_id"], "native-response-"+uuid.UUID(generation["id"]).hex)
            self.assertEqual((body["model"], capture["model"], capture["source_response"]["model"]),
                             ("model-x-20990101",) * 3)
            self.assertEqual(capture["projected_prefix"],
                             {key: body[key] for key in ("system", "tools", "messages")})
            expected_users = [prompts[0]] if number == 1 else [
                prompts[0], '{"type":"turn_end","status":"completed"}', prompts[1]]
            self.assertEqual([entry["content"] for entry in body["messages"] if entry["role"] == "user"],
                             expected_users)
            self.assertEqual([tool["name"] for tool in body["tools"]], ["expand_skill_details"])
            self.assertEqual(len(capture["context_bindings"]), number)
            for binding in capture["context_bindings"]:
                user_index, update_index = binding["user_message_index"], binding["update_message_index"]
                self.assertEqual(update_index, user_index+1)
                self.assertEqual(body["messages"][user_index]["role"], "user")
                self.assertEqual(body["messages"][update_index]["role"], "system")
            self.assertEqual(record["turn"], number)
            self.assertLess(record["seq"], next(r["seq"] for r in records
                                                if r["turn"] == number and r["type"] == "end"))
        first, second = [request["body"] for request in self.consumer_requests]
        self.assertEqual(second["messages"][:-2], [*first["messages"], {
            "role":"assistant", "content":captures[0]["capture"]["source_response"]["content"]},
            {"role":"user", "content":'{"type":"turn_end","status":"completed"}'}])
        self.assertEqual(self.ws.meta(conversation)["model"], "model-x")
        self.assertEqual([call["prompt"] for call in self.ws.invocations()], list(prompts))
        self.assertFalse(any(record["type"] in ("tool_call", "tool_result", "invoke_begin") for record in records))


class SessionTests(ClaudeCase):
    def test_a_lost_session_is_an_explicit_error_and_never_a_fresh_session(self):
        server = self.serve()
        conversation = server.create("claude-code-local", "model-x", "high")
        server.turn(conversation, "say:alpha final")
        self.assertEqual(server.turn(conversation, "count say:beta final").text(), said("turns=1", "beta"))
        session = self.native(conversation)["session_id"]
        read_before = server.read(conversation)
        self.assertEqual([message["text"] for message in read_before["messages"]],
                         ["say:alpha final", said("alpha"), "count say:beta final", said("turns=1", "beta")])

        server.stop()
        shutil.rmtree(self.ws.stub_dir / "sessions")  # Claude Code's own record of the session is gone
        server = self.serve()
        self.assertEqual(server.read(conversation), read_before)
        invocation_count = len(self.ws.invocations())
        launch_count = len(self.launches(conversation))
        request_count = len(self.consumer_requests)
        prompt = "say:fabricated final"
        # The resumed client detects the loss on turn 3. Incomplete history blocks turn 4 before launch.
        for _ in range(2):
            lost = server.turn(conversation, prompt)
            self.assertEqual(lost.names(), ["turn_started", "turn_failed"])
            failure = lost.events[-1][1]
            self.assertEqual((failure["error_code"], failure["reason"], failure["next_actor"]),
                             ("session_unavailable", "runtime session unavailable", "agent"))
            self.assertEqual(len(self.ws.invocations()), invocation_count + 1)
            self.assertEqual(len(self.launches(conversation)), launch_count + 1)
            self.assertEqual(len(self.consumer_requests), request_count)
        launch, invocation = self.launches(conversation)[-1], self.ws.invocations()[-1]
        self.assertEqual(launch["turn"], 3)
        self.assertEqual(invocation["prompt"], prompt)
        self.assert_launch(invocation, conversation, 3, "model-x", "high", session, launch)
        self.assertEqual(self.sessions(), [])
        self.assertEqual(self.native(conversation), {"session_id": session})
        read = server.read(conversation)  # the earlier messages, then two unanswered ones and no reply
        self.assertEqual(read["messages"], [*read_before["messages"],
                                            asked(3, prompt, "failed", "session_unavailable"),
                                            asked(4, prompt, "failed", "session_unavailable")])
        self.assertEqual(read["next_actor"], "agent")

        self.claude.unlink()  # and now the CLI itself
        launched = len(self.ws.invocations())
        gone = server.turn(conversation, prompt)
        self.assertEqual((gone.names(), gone.events[-1][1]["error_code"]),
                         (["turn_started", "turn_failed"], "runtime_not_installed"))
        self.assertEqual(len(self.ws.invocations()), launched)


class OutcomeTests(ClaudeCase):
    def test_only_a_completed_result_and_a_clean_exit_complete_the_turn(self):
        server = self.serve()
        # What Claude Code said, never the skill text, a tool's output or the repeat in the result line.
        self.assertEqual(replies("skill-run"), ["PROBE_TOKEN=N0B-DELTA-f7350eb23f11"])
        self.assertEqual(replies("stopped-task-resumed"), ["The code word is **BASALT-4410**."])
        self.assertEqual(replies("not-logged-in"), ["Not logged in · Please run /login"])
        cases = [  # prompt, final event, error code, text delivered
            ("say:ok final", "turn_completed", None, said("ok")),
            ("say:note say:answer final", "turn_completed", None, said("note", "answer")),
            ("replay:skill-run", "turn_completed", None, said(*replies("skill-run"))),
            ("replay:tool-denied", "turn_completed", None, said(*replies("tool-denied"))),  # a denied tool ends nothing
            # the empty result before the real one is neither the end of the turn nor a second ending
            ("replay:stopped-task-resumed", "turn_completed", None, said(*replies("stopped-task-resumed"))),
            ("empty say:ok final", "turn_completed", None, said("ok")),
            # both of these carry `subtype: success`; Claude Code's own notice is delivered, never saved as a reply
            ("replay:not-logged-in", "turn_failed", "runtime_not_logged_in", said(*replies("not-logged-in"))),
            ("replay:model-not-found", "turn_failed", "model_or_effort_rejected", said(*replies("model-not-found"))),
            ("say:part empty", "turn_failed", "runtime_failed", said("part")),  # a success subtype is not completion
            # nor is a result line that misses any one of the three marks of a completed turn
            ("say:part final:is_error=true", "turn_failed", "runtime_failed", said("part")),
            ('say:part final:terminal_reason="api_error"', "turn_failed", "runtime_failed", said("part")),
            ('say:part final:subtype="error_during_execution"', "turn_failed", "runtime_failed", said("part")),
            ("say:part exit:1", "turn_failed", "runtime_failed", said("part")),
            ("say:part final exit:1", "turn_failed", "runtime_failed", said("part")),
            ("say:part", "turn_failed", "runtime_failed", said("part")),
        ]
        for prompt, final, code, text in cases:
            with self.subTest(prompt=prompt):
                conversation = server.create("claude-code-local", "model-x", "medium")
                stream = server.turn(conversation, prompt)
                self.assertEqual([name for name in stream.names() if name in FINALS], [final])
                self.assertEqual((stream.names()[-1], stream.events[-1][1].get("error_code")), (final, code))
                self.assertEqual(stream.text(), text)
                read = server.read(conversation)
                if final == "turn_completed":
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt), replied(1, text)], "user"))
                    self.assertEqual(self.public_turn_log(conversation, 1), saved_turn(prompt, reply=text))
                else:  # whatever was delivered before the failure is not saved as a reply
                    self.assertEqual(stream.events[-1][1]["reason"], REASONS[code])
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt, "failed", code)], "agent"))
                    self.assertEqual(self.public_turn_log(conversation, 1), saved_turn(prompt, "failed", code))
                self.assertEqual(len(self.launches(conversation)), 1)
        self.assertEqual(len(self.ws.invocations()), len(cases))  # one launch per request, none retried


class LifecycleTests(ClaudeCase):
    def test_simultaneous_turns_and_resume_after_a_cancelled_first_turn(self):
        server = self.serve()
        a, b = (server.create("claude-code-local", "model-x", "low") for _ in range(2))
        stream_a = server.stream(a, "say:a1 hold:a say:a2 final")
        stream_b = server.stream(b, "say:b1 hold:b say:b2 final")
        pids = self.ws.hold_pid("a"), self.ws.hold_pid("b")
        stream_a.wait_for("text"), stream_b.wait_for("text")
        self.assertTrue(all(map(pid_alive, pids)))  # both are waiting at the same time
        self.ws.release("a"), self.ws.release("b")
        for stream, text in ((stream_a.finish(), said("a1", "a2")), (stream_b.finish(), said("b1", "b2"))):
            self.assertEqual(stream.names(), ["turn_started", "text", "text", "turn_completed"])
            self.assertEqual(stream.text(), text)  # each conversation received only its own text
        self.assertNotEqual(self.native(a), self.native(b))

        c = server.create("claude-code-local", "model-x", "low")
        held = server.stream(c, "say:c1 hold:c say:c2 final")
        held.wait_for("text")
        pid = self.ws.hold_pid("c")
        self.assertEqual(server.post(f"/v1/conversations/{c}/cancel").status_code, 200)
        self.assertEqual(held.text(), said("c1"))  # delivered before the cancel, and not saved as a reply
        saved = server.read(c)
        self.assertEqual((saved["messages"], saved["next_actor"]),
                         ([asked(1, "say:c1 hold:c say:c2 final", "cancelled")], "agent"))
        wait_until(lambda: not pid_alive(pid), "the cancelled stand-in to be gone")
        self.assertEqual(held.finish().names(), ["turn_started", "text", "turn_cancelled"])

        session = self.native(c)["session_id"]  # saved from Claude Code's first line, before the turn was cancelled
        after = server.turn(c, "count say:d final")
        self.assertEqual((after.names()[-1], after.text()), ("turn_completed", said("turns=1", "d")))
        self.assert_launch(self.ws.invocations()[-1], c, 2, "model-x", "low", session)


if __name__ == "__main__":
    if sys.argv[1:2] == [STAND_IN]:
        sys.exit(stand_in(sys.argv[2:]))
    unittest.main()
