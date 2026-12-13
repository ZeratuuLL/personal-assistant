"""Fixed-session resume and process lifetime through one scripted vendor CLI."""
import json
import os
import shlex
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from kit import REPO, Workspace, wait_until
from packages.agent import procs, runtimes
from packages.agent.context import public_history
from packages.agent.runner import Turns
from packages.agent.store import Store


def fixture(mode):
    root = Path(os.environ["FIXTURE_ROOT"])
    if mode == "utility":
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.alarm(10)
        (root / "stub/hold-utility.pid").write_text(str(os.getpid()))
        time.sleep(10)
    elif mode == "mcp":
        from packages.domain_api import execute, mcp_server

        class Registry(mcp_server.invoke.Registry):
            def begin(self, name, arguments, sink, call_id):
                assert name == "weather" and arguments == {}
                return execute.start(["bin/fixture-utility"], None, sink, call_id=call_id,
                                     root=root, terminate_after=0, kill_after=.25)

        mcp_server.invoke.Registry = Registry
        raise SystemExit(mcp_server.main())
    else:
        vendor_cli(root)


def vendor_cli(root):
    assert not any(key.startswith("PA_INVOCATION_") for key in os.environ)
    prompt = sys.stdin.read()
    initial = prompt in ("first question", "start fixture task", "first pinned question")
    if initial:
        assert "resume" not in sys.argv
    else:
        assert sys.argv[-3:] == ["resume", "saved-thread", "-"]
    model = sys.argv[sys.argv.index("--model") + 1]
    effective = os.environ["FIXTURE_ALIAS_TARGET"] if model == "fixture-alias" else model
    with (root / "stub/input.jsonl").open("a") as log:
        log.write(json.dumps([prompt, model, effective]) + "\n")

    def emit(event):
        print(json.dumps(event), flush=True)

    if effective == os.environ.get("FIXTURE_REJECT_MODEL"):
        emit({"type": "turn.failed", "error": {"message": '{"error":{"code":"model_not_found"}}'}})
        return
    emit({"type": "thread.started", "thread_id": "saved-thread"})
    stopping = prompt == "start fixture task"
    emit({"type": "item.completed", "item": {"type": "agent_message",
                                             "text": "visible partial" if stopping else "native reply"}})
    if stopping:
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
    else:
        emit({"type": "turn.completed"})
        if prompt == "first question":
            # The child still holds the output pipes when its leader exits.
            ready, notify = os.pipe()
            if os.fork() == 0:
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                os.write(notify, b"x")
                time.sleep(12)
                os._exit(0)
            os.read(ready, 1)


class NativeLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        for program, mode in (("codex", "cli"), ("fixture-utility", "utility")):
            path = self.ws.bin / program
            path.write_text("#!/bin/sh\n" + shlex.join(["exec", sys.executable, str(Path(__file__).resolve()), mode])
                            + ' "$@"\n')
            path.chmod(0o700)
        self.enterContext(patch.dict(os.environ, PATH=str(self.ws.bin) + os.pathsep + os.environ["PATH"],
                                     FIXTURE_ROOT=str(self.ws.root)))
        self.store = Store(self.ws.home)
        self.cid = self.store.create("codex-local", "fixture", "high")["id"]

    def run_driver(self):
        turns = Turns(self.store, str(REPO), runtimes.get)
        self.addCleanup(turns.shutdown)
        return turns

    def completion(self, stream, status="completed"):
        events = list(iter(lambda: stream.get(timeout=8), None))
        self.assertEqual(events[-1][0], "turn_" + status, events)
        return events[-1][1]

    def test_new_native_turn_writes_only_current_question_after_reopen(self):
        self.completion(self.run_driver().start(self.cid, "first question"))
        _, prefix = self.ws.saved(self.cid)
        # Older metadata may keep the selected ID only in its per-backend map.
        meta = self.store.meta(self.cid)
        native = meta.pop("native")
        meta["native_backends"] = {"codex-local": {"data": native},
                                   "claude-code-local": {"data": {"session_id": "older-session"}}}
        (self.store.conversations / self.cid / "meta.json").write_text(json.dumps(meta))
        self.store = Store(self.ws.home)
        self.completion(self.run_driver().start(self.cid, "current question only"))
        sent = list(map(json.loads, (self.ws.stub_dir / "input.jsonl").read_text().splitlines()))
        self.assertEqual(sent, [["first question", "fixture", "fixture"],
                                ["current question only", "fixture", "fixture"]])
        self.assertTrue(self.ws.saved(self.cid)[1].startswith(prefix))
        saved = self.store.meta(self.cid)
        self.assertEqual(saved["native"], {"thread_id": "saved-thread"})
        self.assertEqual(saved["native_backends"], meta["native_backends"])

    def test_known_model_is_pinned_on_fresh_launch_and_resume_without_fallback(self):
        pin = "gpt-6.2-sol"
        cid = self.store.create("codex-local", "fixture-alias", "high",
                                model_family="gpt", model_identity=pin)["id"]
        with patch.dict(os.environ, FIXTURE_ALIAS_TARGET=pin):
            self.completion(self.run_driver().start(cid, "first pinned question"))
        self.store = Store(self.ws.home)
        turns = self.run_driver()
        with patch.dict(os.environ, FIXTURE_ALIAS_TARGET="claude-sonnet-5-5"):
            self.completion(turns.start(cid, "continue pinned session"))
            with patch.dict(os.environ, FIXTURE_REJECT_MODEL=pin):
                end = self.completion(turns.start(cid, "rejected pinned model"), "failed")
        self.assertEqual(end["error_code"], "model_or_effort_rejected")
        sent = list(map(json.loads, (self.ws.stub_dir / "input.jsonl").read_text().splitlines()))
        self.assertEqual(sent, [[prompt, pin, pin] for prompt in
                                ("first pinned question", "continue pinned session", "rejected pinned model")])
        launches = [row for row in self.store.records(cid) if row["type"] == "launch"]
        self.assertEqual([row["model"] for row in launches], ["fixture-alias"] * 3)
        meta = self.store.meta(cid)
        self.assertEqual((meta["model"], meta["model_identity"], meta["native"]),
                         ("fixture-alias", pin, {"thread_id": "saved-thread"}))

    def test_invalid_known_model_pin_refuses_before_native_launch(self):
        turns = self.run_driver()
        for identity in (None, [], "-gpt-6.2-sol", "gpt-unverified", "claude-sonnet-5-5"):
            with self.subTest(identity=identity):
                meta = self.store.create("codex-local", "fixture-alias", "high",
                                         model_family="gpt", model_identity="gpt-6.2-sol")
                cid = meta["id"]
                if identity is None:
                    del meta["model_identity"]
                else:
                    meta["model_identity"] = identity
                path = self.store.conversations / cid / "meta.json"
                saved = json.dumps(meta)
                path.write_text(saved)
                end = self.completion(turns.start(cid, "first pinned question"), "failed")
                self.assertEqual(end["error_code"], "model_or_effort_rejected")
                self.assertEqual([row["type"] for row in self.store.records(cid)], ["user", "end"])
                self.assertTrue(self.store.records(cid)[-1]["pre_launch"])
                self.assertEqual(path.read_text(), saved)
        self.assertFalse((self.ws.stub_dir / "input.jsonl").exists())

    def test_native_stop_gives_ordinary_mcp_time_to_end_its_separate_task_group(self):
        turns = self.run_driver()
        with patch.object(procs, "TERM_WAIT_SECONDS", .08):
            stream = turns.start(self.cid, "start fixture task")
            pid = self.ws.hold_pid("utility")
            identity = procs.identity(pid)
            self.assertEqual(identity["pgid"], pid)
            self.addCleanup(procs.terminate_owned, identity)
            wait_until(lambda: any(row["type"] == "assistant_fragment" for row in self.store.records(self.cid)),
                       "visible partial reply", timeout=3)
            self.assertTrue(turns.cancel(self.cid))
            self.completion(stream, "cancelled")
            self.completion(turns.start(self.cid, "follow up after stop"))
        self.assertFalse(procs.owned(identity))
        records = self.store.records(self.cid)
        self.assertNotIn("reply", next(row for row in records if row["type"] == "end"))
        self.assertEqual([row["text"] for row in public_history(records)
                          if row["type"] == "assistant" and row["turn"] == 1], ["visible partial\n\n"])
        self.assertFalse(any(row["type"] in ("tool_call", "tool_result") for row in records))


if __name__ == "__main__":
    fixture(sys.argv[1])
