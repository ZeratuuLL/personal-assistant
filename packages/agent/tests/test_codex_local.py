"""codex-local checks: the real server and description against a stand-in ``codex``.

Each test starts the ordinary server as a subprocess with a stand-in ``codex``
first on a ``PATH`` that leaves the installed CLI out, so no test can reach the
real Codex. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v

The stand-in is this file run as ``test_codex_local.py --stand-in-codex ARGS...``.
It answers in Codex's own output format, taken from ``profiles/codex.json``. It
appends its arguments, prompt, folder and which of the two key variables it was
given (names only) to ``$STUB_DIR/invocations.jsonl``, and keeps a session file per
thread under ``$STUB_DIR/sessions/``; resuming a thread whose file is gone fails
the way Codex does. The prompt is either ``replay:RUN``, one whole captured run
from the profile, or space-separated steps:

- ``say:WORD``   one whole reply message ``WORD``
- ``count``      a reply message ``turns=N``, N being the earlier turns of this thread
- ``hold:NAME``  write ``hold-NAME.pid`` and wait for ``release-NAME`` in ``$STUB_DIR``
- ``final``      Codex's line for a completed turn
- ``exit:N``     exit at once with status N

Started as ``codex app-server`` it is not a turn. It answers Codex's own exchange
for listing models (``initialize``, ``initialized``, ``model/list`` page by page)
from the synthetic ``profiles/codex_catalog.json`` and keeps reading until its
input ends. Such a start is recorded apart from turns, in
``$STUB_DIR/catalog-starts.jsonl``, and every message it was sent in
``catalog-messages.jsonl``, so the counts and arguments in ``invocations.jsonl``
stay those of turns alone. The server lets
a conversation select only a model that listing offers, with one of that model's
efforts; the profile's models are ``model-low`` (low, medium), ``model-high``
(medium, high) and ``model-x`` (low, medium, high, xhigh), and a hidden one.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import unittest
import uuid
from pathlib import Path

from kit import NativeCase, REASONS, REPO, asked, pid_alive, replied, saved_turn, wait_until

from packages.agent import procs
from packages.agent.context import public_history
from packages.agent.store import Store
from packages.domain_api import generate

STAND_IN = "--stand-in-codex"
PROFILE = json.loads((Path(__file__).parent / "profiles" / "codex.json").read_text(encoding="utf-8"))
CATALOG = json.loads((Path(__file__).parent / "profiles" / "codex_catalog.json").read_text(encoding="utf-8"))
KEY_NAMES = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")
EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
FINALS = {"turn_completed", "turn_failed", "turn_cancelled"}
# Personal-assistant mode, spelled out here rather than taken from the code under test.
CALL_LIMIT_SECONDS = 64800
BINDINGS = ["expand_skill_details", *(tool["name"] for tool in generate.tools_document()["tools"])]
SKILLS = generate.skills_document()["skills"]
MODE_TEXT = (
    (REPO / "packages" / "agent" / "assistant-mode.md").read_text(encoding="utf-8").rstrip("\n") + "\n\n## Skills\n\n"
    "Use `expand_skill_details` with a canonical `name` below to read its full instructions.\n\n"
    + "\n".join(f"- `{entry['id']}`: {entry['description']}" for entry in SKILLS) + "\n")


def _print(event: dict, **values: str) -> None:
    line = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
    for name, value in values.items():
        line = line.replace(f"<{name}>", value)
    sys.stdout.buffer.write(line.encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def _replay(run: dict, thread: str) -> int:
    sys.stderr.write(run.get("stderr", PROFILE["stderr"]).replace("<thread>", thread))
    sys.stderr.flush()
    for event in run["stdout"]:
        _print(event, thread=thread)
    return run["exit"]


def list_models(argv: list[str], stub_dir: Path) -> int:
    """``codex app-server``: answer the model listing exchange until the input ends; never a turn."""
    # Both records are written as things happen: the server ends this process once it has its answer.
    with open(stub_dir / "catalog-starts.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({"argv": argv, "cwd": os.getcwd(),
                              "key_names": [name for name in KEY_NAMES if name in os.environ]}) + "\n")
    models, size = CATALOG["models"], CATALOG["page_size"]
    for line in sys.stdin:
        message = json.loads(line)
        with open(stub_dir / "catalog-messages.jsonl", "a", encoding="utf-8") as log:
            log.write(json.dumps(message) + "\n")
        if message.get("method") == "initialize":
            _print({"id": message["id"], "result": CATALOG["initialize"]})
        elif message.get("method") == "model/list":
            start = int(message["params"].get("cursor") or 0)
            page = [model for model in models[start:start + size]
                    if message["params"].get("includeHidden") or not model["hidden"]]
            more = str(start + size) if start + size < len(models) else None
            _print({"id": message["id"], "result": {"data": page, "nextCursor": more}})
    return 0


def mcp_fixture(mode):
    root = Path(os.environ["STUB_DIR"]).parent
    if mode == "utility":
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.alarm(30)  # outlives the test deadline: cleanup cannot pass by natural exit
        (root / "stub/hold-utility.pid").write_text(str(os.getpid()))
        time.sleep(30)
    elif mode == "mcp":
        from packages.domain_api import execute, mcp_server

        class Registry(mcp_server.invoke.Registry):
            def begin(self, name, arguments, sink, call_id):
                assert name == "weather" and arguments == {}
                return execute.start(["bin/fixture-utility"], None, sink, call_id=call_id,
                                     root=root, terminate_after=0, kill_after=.25)

        mcp_server.invoke.Registry = Registry
        raise SystemExit(mcp_server.main())


def stand_in(argv: list[str]) -> int:
    stub_dir = Path(os.environ["STUB_DIR"])
    if argv[:1] == ["app-server"]:
        return list_models(argv, stub_dir)
    assert not any(key.startswith("PA_INVOCATION_") for key in os.environ)
    prompt = sys.stdin.read()
    model = argv[argv.index("--model") + 1]
    effective = os.environ["FIXTURE_ALIAS_TARGET"] if model == "fixture-alias" else model
    with open(stub_dir / "invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({"argv": argv, "prompt": prompt, "pid": os.getpid(), "cwd": os.getcwd(),
                              "key_names": [name for name in KEY_NAMES if name in os.environ],
                              "resolved_model": effective}) + "\n")

    sessions = stub_dir / "sessions"
    if "resume" in argv:
        thread = argv[argv.index("resume") + 1]
        if not (sessions / f"{thread}.json").exists():
            return _replay(PROFILE["runs"]["lost-session"], thread)
        earlier = json.loads((sessions / f"{thread}.json").read_text())["turns"]
    else:
        thread, earlier = str(uuid.uuid4()), 0
    sessions.mkdir(exist_ok=True)
    (sessions / f"{thread}.json").write_text(json.dumps({"turns": earlier + 1}))

    if prompt.startswith("reject ") and effective == os.environ.get("FIXTURE_REJECT_MODEL"):
        return _replay(PROFILE["runs"]["model-not-found"], thread)
    if prompt.startswith("replay:"):
        return _replay(PROFILE["runs"][prompt.strip()[len("replay:"):]], thread)
    sys.stderr.write(PROFILE["stderr"])
    sys.stderr.flush()
    lines = PROFILE["lines"]
    _print(lines["thread_started"], thread=thread)
    _print(lines["turn_started"])
    for number, step in enumerate(prompt.split()):
        kind, _, value = step.partition(":")
        if kind == "say":
            _print(lines["agent_message"], n=str(number), text=value)
        elif kind == "count":
            _print(lines["agent_message"], n=str(number), text=f"turns={earlier}")
        elif kind == "hold":
            (stub_dir / f"hold-{value}.pid").write_text(str(os.getpid()))
            while not (stub_dir / f"release-{value}").exists():
                time.sleep(0.02)
        elif kind == "mcp":
            (stub_dir / "hold-c.pid").write_text(str(os.getpid()))
            server = subprocess.Popen([sys.executable, __file__, "mcp"], stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, text=True)
            for message in (
                {"id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                    "clientInfo": {"name": "fixture", "version": "1"}}},
                {"method": "notifications/initialized"},
                {"id": 2, "method": "tools/call", "params": {"name": "weather", "arguments": {}}},
            ):
                server.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
                server.stdin.flush()
                if message.get("id") == 1:
                    assert "result" in json.loads(server.stdout.readline())
            reply = json.loads(server.stdout.readline())
            assert not reply.get("error") and not reply["result"].get("isError"), reply
            time.sleep(10)
        elif kind == "retain":
            # A descendant keeps the native output pipes after its leader exits.
            ready, notify = os.pipe()
            if os.fork() == 0:
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                (stub_dir / "hold-retained.pid").write_text(str(os.getpid()))
                os.write(notify, b"x")
                time.sleep(12)
                os._exit(0)
            os.read(ready, 1)
        elif kind == "final":
            _print(lines["turn_completed"])
        elif kind == "exit":
            return int(value)
    return 0


def said(*messages: str) -> str:
    """Reply text for whole Codex messages: each one ends its own paragraph."""
    return "".join(message + "\n\n" for message in messages)


def launch_line(model: str, effort: str, thread: str | None = None, *, clock: str = "") -> list[str]:
    """The arguments Codex must be given, after the executable itself."""
    session = ["resume", thread] if thread else []
    policy = MODE_TEXT + ("\n" + clock if clock else "")
    return ["exec", "--json", "--model", model, "-c", f'model_reasoning_effort="{effort}"',
            "--ignore-user-config", "--ignore-rules",
            "-c", f'mcp_servers.pa.command="{REPO}/bin/pa-tools"',
            "-c", 'mcp_servers.pa.args=[]',
            "-c", 'mcp_servers.pa.env_vars=["PA_EVENT_SINK", "PA_EVENT_TOKEN"]',
            "-c", "mcp_servers.pa.enabled_tools=" + json.dumps(BINDINGS),
            "-c", f"mcp_servers.pa.tool_timeout_sec={CALL_LIMIT_SECONDS}",
            "-c", "mcp_servers.pa.startup_timeout_sec=60",
            "-c", 'mcp_servers.pa.default_tools_approval_mode="approve"',
            "-c", 'approval_policy="never"',
            "-c", 'web_search="disabled"',
            "-c", 'features.code_mode.direct_only_tool_namespaces=["mcp__pa", "mcp__pa__", "pa"]',
            "-s", "read-only",
            "-c", "developer_instructions=" + json.dumps(policy),
            "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "plugins",
            "--disable", "code_mode_host", "--disable", "multi_agent", "--disable", "image_generation",
            "--disable", "goals", "--disable", "view_image", "--disable", "sleep_tool",
            "-C", str(REPO), *session, "-"]


class CodexCase(NativeCase):
    def setUp(self):
        super().setUp()
        self.codex = self.ws.install_stub("codex", script=Path(__file__).resolve(), argument=STAND_IN)

    def assert_turn_argv(self, argv, model, effort, thread=None):
        [instructions] = [arg for arg in argv if arg.startswith("developer_instructions=")]
        policy = json.loads(instructions.split("=", 1)[1])
        self.assertTrue(policy.startswith(MODE_TEXT + "\n"))
        clock = policy[len(MODE_TEXT) + 1:]
        self.assertRegex(clock, r"\ACurrent date and time \(UTC\): \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n\Z")
        self.assertEqual(argv, launch_line(model, effort, thread, clock=clock))
        self.assertFalse(any("mcp_tool_list_changed" in arg or "--app-discovery" in arg for arg in argv))


class LaunchTests(CodexCase):
    def test_launch_carries_the_exact_model_and_effort_and_later_turns_resume(self):
        server = self.serve()
        [listed] = [runtime for runtime in server.get("/v1/runtimes").json()["runtimes"]
                    if runtime["name"] == "codex-local"]
        self.assertEqual(listed, {"name": "codex-local", "efforts": EFFORTS, "installed": True})

        threads = []
        for effort in ("low", "high"):
            model = f"model-{effort}"
            conversation = server.create("codex-local", model, effort)
            first = server.turn(conversation, "say:hello\nfinal retain")
            self.assertEqual((first.names(), first.text()), (["turn_started", "text", "turn_completed"], said("hello")))
            [launch] = self.launches(conversation)
            self.assertEqual(launch["argv"][0], str(self.codex))
            self.assert_turn_argv(launch["argv"][1:], model, effort)
            self.assertEqual((launch["model"], launch["effort"]), (model, effort))
            invocation = self.ws.invocations()[-1]
            self.assertEqual((invocation["argv"], Path(invocation["cwd"])), (launch["argv"][1:], REPO))
            self.assertEqual(invocation["prompt"], "say:hello\nfinal retain")

            thread = self.native(conversation)["thread_id"]
            threads.append(thread)
            _, prefix = self.ws.saved(conversation)
            server.stop()
            meta = self.ws.meta(conversation)
            meta["native_backends"] = {"codex-local": {"data": meta.pop("native")},
                                       "claude-code-local": {"data": {"session_id": "older-session"}}}
            (self.ws.home / "conversations" / conversation / "meta.json").write_text(json.dumps(meta))
            server = self.serve()
            second = server.turn(conversation, "count say:again final")
            self.assertEqual((second.names()[-1], second.text()), ("turn_completed", said("turns=1", "again")))
            resumed = self.launches(conversation)[1]["argv"]
            self.assertEqual(resumed[0], str(self.codex))
            self.assert_turn_argv(resumed[1:], model, effort, thread)
            invocation = self.ws.invocations()[-1]
            self.assertEqual(invocation["argv"], resumed[1:])
            self.assertEqual(invocation["prompt"], "count say:again final")
            self.assertEqual(self.native(conversation), {"thread_id": thread})
            self.assertEqual(self.ws.meta(conversation)["native_backends"], meta["native_backends"])
            self.assertTrue(self.ws.saved(conversation)[1].startswith(prefix))
        self.assertEqual(self.sessions(), sorted(threads))  # one session per conversation, none started by a resume

        invalid = server.post("/v1/conversations", {"runtime": "codex-local", "model": "model-x", "effort": "bogus"})
        self.assertEqual((invalid.status_code, invalid.json()["error"]["code"]), (400, "effort_invalid"))
        self.assertEqual(len(self.ws.invocations()), 4)
        self.assertEqual(len(self.catalog_starts()), 3)  # each server lifetime lists once, never for resume

    def test_known_model_is_pinned_on_fresh_launch_and_resume_without_fallback(self):
        store = Store(self.ws.home)
        pin = "gpt-6.2-sol"
        cid = store.create("codex-local", "fixture-alias", "high",
                           model_family="gpt", model_identity=pin)["id"]
        server = self.serve(env={"FIXTURE_ALIAS_TARGET": pin})
        first = server.turn(cid, "say:first final")
        self.assertEqual(first.names()[-1], "turn_completed")
        thread = self.native(cid)["thread_id"]
        server.stop()
        server = self.serve(env={"FIXTURE_ALIAS_TARGET": "claude-sonnet-5-5", "FIXTURE_REJECT_MODEL": pin})
        self.assertEqual(server.turn(cid, "count final").text(), said("turns=1"))
        failed = server.turn(cid, "reject final")
        self.assertEqual(failed.names()[-1], "turn_failed")
        end = failed.events[-1][1]
        self.assertEqual(end["error_code"], "model_or_effort_rejected")
        sent = self.ws.invocations()
        self.assertEqual([[row["prompt"], row["argv"][row["argv"].index("--model") + 1], row["resolved_model"]]
                          for row in sent], [[prompt, pin, pin] for prompt in
                                             ("say:first final", "count final", "reject final")])
        launches = [row for row in store.records(cid) if row["type"] == "launch"]
        self.assertEqual([row["model"] for row in launches], ["fixture-alias"] * 3)
        meta = store.meta(cid)
        self.assertEqual((meta["model"], meta["model_identity"], meta["native"]),
                         ("fixture-alias", pin, {"thread_id": thread}))

    def test_invalid_known_model_pin_refuses_before_native_launch(self):
        store = Store(self.ws.home)
        server = self.serve()
        for identity in (None, [], "-gpt-6.2-sol", "gpt-unverified", "claude-sonnet-5-5"):
            with self.subTest(identity=identity):
                meta = store.create("codex-local", "fixture-alias", "high",
                                    model_family="gpt", model_identity="gpt-6.2-sol")
                cid = meta["id"]
                if identity is None:
                    del meta["model_identity"]
                else:
                    meta["model_identity"] = identity
                path = store.conversations / cid / "meta.json"
                saved = json.dumps(meta)
                path.write_text(saved)
                failed = server.turn(cid, "say:first final")
                self.assertEqual(failed.names()[-1], "turn_failed")
                end = failed.events[-1][1]
                self.assertEqual(end["error_code"], "model_or_effort_rejected")
                self.assertEqual([row["type"] for row in store.records(cid)], ["user", "end"])
                self.assertTrue(store.records(cid)[-1]["pre_launch"])
                self.assertEqual(path.read_text(), saved)
        self.assertEqual(self.ws.invocations(), [])

    def test_models_are_listed_by_codex_itself_without_a_turn(self):
        server = self.serve()
        self.assertEqual(self.catalog_starts(), [])  # listing the runtimes asked nothing of Codex
        catalog = server.get("/v1/runtimes/codex-local/models")
        self.assertEqual(catalog.status_code, 200, catalog.text)
        self.assertEqual(catalog.json(), {"runtime": "codex-local", "status": "ok", "reason": None, "models": [
            {"id": "model-low", "label": "Model Low", "resolved_id": None,
             "efforts": ["low", "medium"], "family": None, "default_effort": "low"},
            {"id": "model-high", "label": "Model High", "resolved_id": None,
             "efforts": ["medium", "high"], "family": None, "default_effort": "medium"},
            {"id": "model-x", "label": "Model X", "resolved_id": None,
             "efforts": ["low", "medium", "high", "xhigh"], "family": None, "default_effort": "medium"}]})  # the hidden model is not offered

        [start] = self.catalog_starts()
        self.assertEqual((start["argv"], start["key_names"], Path(start["cwd"])), (["app-server"], [], REPO))
        messages = self.catalog_messages()  # Codex's own exchange, every page, and nothing that starts a turn
        self.assertEqual([message.get("method") for message in messages],
                         ["initialize", "initialized", "model/list", "model/list"])
        self.assertEqual([message["params"] for message in messages[2:]],
                         [{"includeHidden": False, "limit": 100}, {"includeHidden": False, "limit": 100, "cursor": "2"}])

        # Only a listed model with one of its own efforts can be selected, whatever Codex takes in general.
        for model, effort, code in (("model-hidden", "low", "model_not_in_catalog"),
                                    ("gpt-free-text", "low", "model_not_in_catalog"),
                                    ("model-low", "high", "effort_invalid"), ("model-high", "low", "effort_invalid")):
            with self.subTest(model=model, effort=effort):
                refused = server.post("/v1/conversations", {"runtime": "codex-local", "model": model, "effort": effort})
                self.assertEqual((refused.status_code, refused.json()["error"]["code"]), (400, code))
        self.assertEqual(server.get("/v1/conversations").json(), {"conversations": []})
        self.assertEqual(len(self.catalog_starts()), 1)  # the kept listing answered them all
        self.assertEqual(self.ws.invocations(), [])  # and no turn was ever started

    def test_the_key_variables_never_reach_codex(self):
        secrets = {"OPENAI_API_KEY": "synthetic-openai-51c07e", "ANTHROPIC_API_KEY": "synthetic-anthropic-9ab4d2"}
        server = self.serve(env=secrets)
        conversation = server.create("codex-local", "model-x", "low")
        self.assertEqual(server.turn(conversation, "say:hi final").names()[-1], "turn_completed")
        self.assertEqual(server.turn(conversation, "replay:not-logged-in").names()[-1], "turn_failed")
        self.assertEqual([invocation["key_names"] for invocation in self.ws.invocations()], [[], []])
        self.assertEqual([start["key_names"] for start in self.catalog_starts()], [[]])  # nor when listing models
        server.stop()
        for path in self.ws.root.rglob("*"):
            if path.is_file():
                for value in secrets.values():
                    self.assertNotIn(value.encode(), path.read_bytes(), path)


class SessionTests(CodexCase):
    def test_a_lost_session_is_an_explicit_error_and_never_a_fresh_session(self):
        server = self.serve()
        conversation = server.create("codex-local", "model-x", "high")
        server.turn(conversation, "say:alpha final")
        self.assertEqual(server.turn(conversation, "count say:beta final").text(), said("turns=1", "beta"))
        thread = self.native(conversation)["thread_id"]
        read_before = server.read(conversation)
        self.assertEqual([message["text"] for message in read_before["messages"]],
                         ["say:alpha final", said("alpha"), "count say:beta final", said("turns=1", "beta")])

        server.stop()
        shutil.rmtree(self.ws.stub_dir / "sessions")  # Codex's own record of the thread is gone
        server = self.serve()
        self.assertEqual(server.read(conversation), read_before)
        invocation_count = len(self.ws.invocations())
        launch_count = len(self.launches(conversation))
        for offset in (1, 2):  # Each explicit send attempts the same saved session exactly once.
            lost = server.turn(conversation, "say:fabricated final")
            self.assertEqual(lost.names(), ["turn_started", "turn_failed"])
            failure = lost.events[-1][1]
            self.assertEqual((failure["error_code"], failure["reason"], failure["next_actor"]),
                             ("session_unavailable", "runtime session unavailable", "agent"))
            self.assertEqual(len(self.ws.invocations()), invocation_count + offset)
            self.assertEqual(len(self.launches(conversation)), launch_count + offset)
            self.assert_turn_argv(self.ws.invocations()[-1]["argv"], "model-x", "high", thread)
        self.assertEqual(self.sessions(), [])
        self.assertEqual(self.native(conversation), {"thread_id": thread})
        read = server.read(conversation)  # the earlier messages, then two unanswered ones and no reply
        self.assertEqual(read["messages"], [*read_before["messages"],
                                            asked(3, "say:fabricated final", "failed", "session_unavailable"),
                                            asked(4, "say:fabricated final", "failed", "session_unavailable")])
        self.assertEqual(read["next_actor"], "agent")

        self.codex.unlink()  # and now the CLI itself
        launched = len(self.ws.invocations())
        gone = server.turn(conversation, "say:fabricated final")
        self.assertEqual((gone.names(), gone.events[-1][1]["error_code"]),
                         (["turn_started", "turn_failed"], "runtime_not_installed"))
        self.assertEqual(len(self.ws.invocations()), launched)


class OutcomeTests(CodexCase):
    def test_only_codex_own_end_of_turn_line_decides_the_outcome(self):
        server = self.serve()
        progress = [event["item"]["text"] for event in PROFILE["runs"]["command-failed"]["stdout"]
                    if event.get("item", {}).get("type") == "agent_message"]
        cases = [  # prompt, final event, error code, text delivered
            ("say:ok final", "turn_completed", None, said("ok")),
            ("replay:command-failed", "turn_completed", None, said(*progress)),  # a failed command ends nothing
            ("replay:not-logged-in", "turn_failed", "runtime_not_logged_in", ""),  # nor do its reconnect errors
            ("replay:model-not-found", "turn_failed", "model_or_effort_rejected", ""),
            ("replay:effort-unsupported", "turn_failed", "effort_unsupported", ""),
            ("replay:effort-invalid-value", "turn_failed", "model_or_effort_rejected", ""),
            ("say:part exit:1", "turn_failed", "runtime_failed", said("part")),
            ("say:part final exit:1", "turn_failed", "runtime_failed", said("part")),
            ("say:part", "turn_failed", "runtime_failed", said("part")),
        ]
        self.assertEqual(len(progress), 2)
        for prompt, final, code, text in cases:
            with self.subTest(prompt=prompt):
                conversation = server.create("codex-local", "model-x", "medium")
                stream = server.turn(conversation, prompt)
                self.assertEqual([name for name in stream.names() if name in FINALS], [final])
                self.assertEqual((stream.names()[-1], stream.events[-1][1].get("error_code")), (final, code))
                self.assertEqual(stream.text(), text)
                read = server.read(conversation)
                raw = self.ws.records(conversation)
                [launch] = self.launches(conversation)
                fragments = [row for row in raw if row["type"] == "assistant_fragment"]
                self.assertEqual("".join(row["text"] for row in fragments), text)
                self.assertTrue(all(launch["seq"] < row["seq"] < raw[-1]["seq"] for row in fragments))
                outcome_log = [row for row in self.ws.turn_log(conversation, 1)
                               if row["type"] != "assistant_fragment"]
                if final == "turn_completed":
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt), replied(1, text)], "user"))
                    self.assertEqual(outcome_log, saved_turn(prompt, reply=text))
                else:  # whatever was delivered before the failure is not saved as a reply
                    self.assertEqual(stream.events[-1][1]["reason"], REASONS[code])
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt, "failed", code)], "agent"))
                    self.assertEqual(outcome_log, saved_turn(prompt, "failed", code))
                self.assertEqual(len(self.launches(conversation)), 1)
        self.assertEqual(len(self.ws.invocations()), len(cases))  # one launch per request, none retried


class LifecycleTests(CodexCase):
    def test_simultaneous_turns_and_resume_after_a_cancelled_first_turn(self):
        server = self.serve()
        a, b = (server.create("codex-local", "model-x", "low") for _ in range(2))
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

        c = server.create("codex-local", "model-x", "low")
        self.ws.install_stub("fixture-utility", script=Path(__file__).resolve(), argument="utility")
        held = server.stream(c, "say:c1 mcp say:c2 final")
        held.wait_for("text")
        pid = self.ws.hold_pid("c")
        identity = procs.identity(self.ws.hold_pid("utility"))
        self.assertEqual(identity["pgid"], identity["pid"])
        self.addCleanup(procs.terminate_owned, identity)
        self.assertEqual(server.post(f"/v1/conversations/{c}/cancel").status_code, 200)
        self.assertEqual(held.text(), said("c1"))  # delivered before the cancel, and not saved as a reply
        saved = server.read(c)
        self.assertEqual((saved["messages"], saved["next_actor"]),
                         ([asked(1, "say:c1 mcp say:c2 final", "cancelled")], "agent"))
        wait_until(lambda: not pid_alive(pid), "the cancelled stand-in to be gone")
        self.assertEqual(held.finish().names(),
                         ["turn_started", "text", "tool_progress", "tool_result", "turn_cancelled"])

        self.assertFalse(procs.owned(identity))
        records = self.ws.records(c)
        self.assertNotIn("reply", next(row for row in records if row["type"] == "end"))
        self.assertEqual([row["text"] for row in public_history(records)
                          if row["type"] == "assistant" and row["turn"] == 1], [said("c1")])
        self.assertFalse(any(row["type"] in ("tool_call", "tool_result") for row in records))
        thread = self.native(c)["thread_id"]  # saved from Codex's first line, before the turn was cancelled
        after = server.turn(c, "count say:d final")
        self.assertEqual((after.names()[-1], after.text()), ("turn_completed", said("turns=1", "d")))
        self.assert_turn_argv(self.ws.invocations()[-1]["argv"], "model-x", "low", thread)


if __name__ == "__main__":
    if sys.argv[1:2] == [STAND_IN]:
        sys.exit(stand_in(sys.argv[2:]))
    if sys.argv[1:2] in (["mcp"], ["utility"]):
        sys.exit(mcp_fixture(sys.argv[1]))
    unittest.main()
