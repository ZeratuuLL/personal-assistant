"""Managed drivers use the same durable turn and cancellation boundary as native drivers."""
import contextlib
import io
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import unittest
from unittest.mock import patch

from kit import Workspace, REPO, wait_until
from packages.agent import cli, procs
from packages.agent.context import build_context
from packages.agent.runner import Busy, Turns, recover
from packages.agent.runtimes.base import (AssistantMessage, CatalogModel, Continuation, Final,
                                        Text, ToolCall, ToolResult, Usage)
from packages.agent.store import Store
from packages.domain_api import execute


class Managed:
    name = "fake-api"
    provider = "fake"
    efforts = ("high",)
    catalog = (CatalogModel("model", efforts=efforts, default_effort="high"),)

    def __init__(self, action):
        self.action = action
        self.requests = []

    def run(self, request, callbacks, cancel):
        self.requests.append(request)
        return self.action(request, callbacks, cancel)


class ManagedLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.store = Store(self.ws.home)

    def driver(self, action):
        runtime = Managed(action)
        turns = Turns(self.store, str(REPO), lambda name: runtime)
        self.addCleanup(turns.shutdown)
        conversation = self.store.create(runtime.name, "model", "high")["id"]
        return turns, runtime, conversation

    def finish(self, events):
        result = []
        while (event := events.get(timeout=5)) is not None:
            result.append(event)
        return result

    def test_ordered_history_full_results_usage_and_restart_without_replay(self):
        exact = "Full skill text\n" + "z" * 120000
        def run(request, callbacks, cancel):
            if request.turn == 1:
                callbacks.event(Text("before "))
                callbacks.event(AssistantMessage("before "))
                callbacks.event(ToolCall("one", "expand_skill_details", {"name": "weather"}))
                self.assertEqual(self.store.records(request.conversation_id)[-1]["type"], "tool_call")
                callbacks.event(ToolResult("one", exact))
                self.assertEqual(self.store.records(request.conversation_id)[-1]["result"], exact)
                callbacks.event(Text("after"))
                callbacks.event(AssistantMessage("after"))
                callbacks.event(Usage({"input_tokens": 1, "cost_usd": "0.001"}))
                callbacks.event(Continuation("fake", {"opaque": "unchanged"}))
            else:
                self.assertEqual(request.history[:-1], build_context(self.store.records(request.conversation_id)[:-2]))
                self.assertEqual(request.continuation, {"opaque": "unchanged"})
                callbacks.event(Text("next"))
                callbacks.event(AssistantMessage("next"))
            return Final(True)
        turns, runtime, conversation = self.driver(run)
        events = self.finish(turns.start(conversation, "question"))
        self.assertEqual([event[0] for event in events], ["turn_started", "text", "text", "turn_completed"])
        records = self.store.records(conversation)
        self.assertEqual(records[-1]["reply"], "before after")
        self.assertEqual([r["type"] for r in records[-1]["history"]],
                         ["assistant", "tool_call", "tool_result", "assistant"])
        self.assertEqual(records[-1]["history"][2]["result"], exact)
        self.assertEqual(records[0]["runtime"], "fake-api")
        self.assertEqual(records[1]["runtime"], "fake-api")
        resumed = Turns(Store(self.ws.home), str(REPO), lambda name: runtime)
        self.addCleanup(resumed.shutdown)
        recover(resumed.store)
        self.assertEqual(self.finish(resumed.start(conversation, "followup"))[-1][0], "turn_completed")
        self.assertEqual(len([r for r in self.store.records(conversation) if r["type"] == "tool_call"]), 1)

    def test_missing_rejected_context_and_exception_fail_without_reply_or_secret_log(self):
        for code in ("api_key_required", "api_key_rejected", "context_limit_exceeded", "raise"):
            with self.subTest(code=code):
                def run(request, callbacks, cancel):
                    callbacks.event(Text("partial"))
                    callbacks.event(AssistantMessage("partial"))
                    if code == "raise":
                        raise RuntimeError("synthetic-secret-do-not-log")
                    return Final(False, code)
                turns, _, conversation = self.driver(run)
                output = io.StringIO()
                with contextlib.redirect_stderr(output):
                    events = self.finish(turns.start(conversation, "question"))
                end = self.store.records(conversation)[-1]
                self.assertEqual(end["status"], "failed")
                self.assertNotIn("reply", end)
                self.assertNotIn("history", end)
                self.assertNotIn("synthetic-secret", output.getvalue())
                self.assertEqual(events[-1][1]["error_code"], "runtime_failed" if code == "raise" else code)

    def test_cancel_interrupt_shutdown_abort_and_reject_late_events(self):
        for operation, status in (("cancel", "cancelled"), ("interrupt", "interrupted"), ("shutdown", "interrupted")):
            with self.subTest(operation=operation):
                started, aborted = threading.Event(), threading.Event()
                callbacks_saved = []
                def run(request, callbacks, cancel):
                    callbacks_saved.append(callbacks)
                    callbacks.event(ToolCall("write", "task", {"value": 1}))
                    cancel.register(aborted.set)
                    callbacks.event(Text("partial"))
                    started.set()
                    if not aborted.wait(5):
                        raise AssertionError("cancel did not propagate")
                    callbacks.event(AssistantMessage("late"))
                    callbacks.event(Text("late"))
                    callbacks.event(ToolResult("write", None, "uncertain"))
                    callbacks.tool_event({"kind": "readiness", "call_id": "write", "message": "late sign-in"})
                    return Final(True)
                turns, _, conversation = self.driver(run)
                stream = turns.start(conversation, "write once")
                self.assertTrue(started.wait(5))
                with self.assertRaises(Busy):
                    turns.start(conversation, "repeat")
                with self.assertRaises(Busy):
                    turns.when_idle(conversation, lambda: self.store.set_settings(conversation, "other", "high"))
                getattr(turns, operation)(*(() if operation == "shutdown" else (conversation,)))
                events = self.finish(stream)
                self.assertTrue(aborted.is_set())
                end = self.store.records(conversation)[-1]
                self.assertEqual(end["status"], status)
                self.assertNotIn("reply", end)
                self.assertNotIn("history", end)
                before = self.store.records(conversation)
                callbacks_saved[0].event(Text("late after settlement"))
                self.assertEqual(self.store.records(conversation), before)
                self.assertEqual([data["text"] for kind, data in events if kind == "text"], ["partial"])
                self.assertFalse(any(kind == "tool_readiness" for kind, _ in events))
                self.assertEqual(before[-2]["outcome"], "uncertain")
                self.assertFalse(turns.cancel(conversation))

    def test_callback_final_is_not_a_success(self):
        def run(request, callbacks, cancel):
            callbacks.event(Final(True))
            return Final(True)
        turns, _, conversation = self.driver(run)
        self.assertEqual(self.finish(turns.start(conversation, "q"))[-1][0], "turn_failed")

    def test_child_barrier_persists_identity_before_execution_and_refuses_untracked_work(self):
        marker = self.ws.root / "effect"
        utility = self.ws.bin / "owned"
        utility.write_text('#!/bin/sh\nprintf done > "' + str(marker) + '"\n')
        utility.chmod(0o755)
        def run(request, callbacks, cancel):
            callbacks.event(ToolCall("child", "task", {}))
            def child(info):
                self.assertFalse(marker.exists())
                callbacks.on_child(info)
                record = self.store.records(request.conversation_id)[-1]
                self.assertEqual(record["type"], "child")
                self.assertTrue(procs.owned(record["child"]))
            operation = execute.start(["bin/owned"], None, None, call_id="child", root=self.ws.root, on_child=child)
            outcome = operation.wait()
            callbacks.event(ToolResult("child", {"exit_code": outcome["exit_code"]}))
            return Final(True)
        turns, _, conversation = self.driver(run)
        self.assertEqual(self.finish(turns.start(conversation, "execute"))[-1][0], "turn_completed")
        self.assertEqual(marker.read_text(), "done")
        marker.unlink()
        with patch.object(procs, "identity", return_value=None):
            self.assertEqual(self.finish(turns.start(conversation, "refuse"))[-1][0], "turn_failed")
        self.assertFalse(marker.exists())
        self.assertEqual(self.store.records(conversation)[-2]["outcome"], "uncertain")

    def test_recovery_checks_each_child_identity_and_preserves_uncertain_calls(self):
        conversation = self.store.create("fake-api", "model", "high")["id"]
        self.store.append(conversation, 1, "user", text="once", next_actor="agent")
        self.store.append(conversation, 1, "launch", runtime="fake-api", model="model", effort="high")
        self.store.append(conversation, 1, "tool_call", call_id="c", name="task", arguments={})
        child = {"pid": 123, "pgid": 123, "start_sec": 9, "start_usec": 0}
        self.store.append(conversation, 1, "child", call_id="c", child=child)
        with patch.object(procs, "identity", return_value={**child, "start_sec": 10}), patch.object(procs, "_signal_group") as kill:
            recover(self.store)
        kill.assert_not_called()
        records = self.store.records(conversation)
        self.assertEqual(records[-2]["outcome"], "uncertain")
        self.assertEqual(records[-1]["status"], "interrupted")
        recover(self.store)
        self.assertEqual(self.store.records(conversation), records)
    def test_failed_and_cancelled_write_evidence_reaches_next_request_without_replay(self):
        dispatched = []
        for mode in ("failed", "cancelled"):
            started, aborted = threading.Event(), threading.Event()
            def run(request, callbacks, cancel):
                if request.turn == 1:
                    dispatched.append(mode)
                    callbacks.event(ToolCall("write", "calendar_write", {"title": "once"}))
                    callbacks.event(AssistantMessage("not saved"))
                    if mode == "cancelled":
                        cancel.register(aborted.set)
                        started.set()
                        self.assertTrue(aborted.wait(5))
                        callbacks.event(ToolResult("write", {"may_have_changed": True}, "uncertain"))
                    return Final(False, "runtime_failed")
                self.assertEqual([r["type"] for r in request.history],
                                 ["user", "tool_call", "tool_result", "turn_end", "user"])
                self.assertEqual(request.history[1]["arguments"], {"title": "once"})
                self.assertEqual(request.history[2]["outcome"], "uncertain")
                self.assertEqual(request.history[3]["status"], mode)
                return Final(True)
            turns, _, conversation = self.driver(run)
            first = turns.start(conversation, "change once")
            if mode == "cancelled":
                self.assertTrue(started.wait(5))
                self.assertTrue(turns.cancel(conversation))
            self.finish(first)
            resumed = Turns(Store(self.ws.home), str(REPO), lambda name: turns.lookup(name))
            self.addCleanup(resumed.shutdown)
            self.assertEqual(self.finish(resumed.start(conversation, "what happened?"))[-1][0], "turn_completed")
        self.assertEqual(dispatched, ["failed", "cancelled"])

    def test_parent_death_before_launch_release_does_not_execute_utility(self):
        marker, ready = self.ws.root / "untracked-effect", self.ws.root / "barrier-ready"
        utility = self.ws.bin / "owned"
        utility.write_text('#!/bin/sh\nprintf done > "' + str(marker) + '"\n')
        utility.chmod(0o755)
        script = """import json, os, pathlib, signal, sys
from packages.domain_api import execute
from packages.agent import procs
def blocked(child):
    pathlib.Path(sys.argv[2]).write_text(json.dumps(procs.identity(child['pid'])))
    os.kill(os.getpid(), signal.SIGKILL)
execute.start(['bin/owned'], None, None, root=sys.argv[1], on_child=blocked)
"""
        parent = subprocess.Popen([sys.executable, '-c', script, str(self.ws.root), str(ready)], cwd=REPO)
        self.addCleanup(lambda: parent.poll() is None and parent.kill())
        self.assertEqual(parent.wait(timeout=5), -signal.SIGKILL)
        child = json.loads(ready.read_text())
        self.assertIsNotNone(child)
        wait_until(lambda: not procs.owned(child), "blocked child exit after parent loss")
        self.assertFalse(marker.exists())
