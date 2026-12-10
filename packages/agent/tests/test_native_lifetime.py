"""Bound native services and resource lifetime through actual runner settlement."""
import json
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

from packages.agent.context import NativeHistoryUnavailable, build_context
from packages.agent.runner import Turns
from packages.agent.runtimes.base import Final, Launch, NativeCapture, Text
from packages.agent.store import Store
from packages.agent.tests.kit import REPO, Workspace, wait_until

TARGET = {"provider": "anthropic", "wire_format": "anthropic-messages-v1"}


class Runtime:
    name, executable = "synthetic-native", sys.executable

    def __init__(self, prepare):
        self.prepare = prepare
        self.context = None

    def launch(self, model, effort, native, context):
        self.context = context
        return self.prepare(context)

    def parse(self, line):
        item = json.loads(line)
        return [Text(item["text"])] if "text" in item else [Final(item["ok"])]

    def exit_error(self, *_):
        return "runtime_failed"


def command():
    return ["-c", 'import json,sys; sys.stdin.read(); print(json.dumps({"text":"answer"})); print(json.dumps({"ok":True}))']


class NativeLifetimeTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.store = Store(self.ws.home)
        self.closed = []

    def runner(self, prepare):
        runtime = Runtime(prepare)
        turns = Turns(self.store, str(REPO), lambda _: runtime)
        self.addCleanup(turns.shutdown)
        cid = self.store.create(runtime.name, "model", "medium")["id"]
        return turns, runtime, cid

    def finish(self, stream):
        events = []
        while (event := stream.get(timeout=10)) is not None:
            events.append(event)
        return events

    def capture(self, services, *, source_turn=None, text="answer"):
        output = [{"type": "text", "text": text}]
        return services.append_segment(
            **TARGET, source_id="captured-response", compatible_runtimes=("synthetic-native",),
            required_runtimes=("synthetic-native",), source_turn=source_turn,
            response={"anchor": 1, "public": [{"type": "assistant", "text": text}], "output": output},
            complete=True, capture=NativeCapture(model="model", projected_prefix={"system": "policy", "tools": [],
                "messages": [{"role": "user", "content": "question"}]}, source_response={"content": output}))

    def test_wrapper_executes_resolved_native_and_close_captures_before_revocation(self):
        def prepare(context):
            services = context.native_services
            self.assertEqual(services.refresh_snapshot(**TARGET).current_exchange[0]["text"], "question")
            def close():
                turn = turns._running[cid]
                self.assertTrue(turn.guard.acquire(blocking=False), "close must run outside turn lock")
                turn.guard.release()
                self.assertTrue(turn.driver_done)
                seq = self.capture(services)
                with self.assertRaises(NativeHistoryUnavailable):
                    services.refresh_snapshot(**TARGET)
                before = self.store.records(cid)
                inspected = services.inspect_snapshot(**TARGET)
                self.assertEqual(inspected.sequence, seq)
                self.assertEqual(self.store.records(cid), before)
                services.finish_capture(source_id="verified", complete=True, segment_sequences=(seq,),
                                        through_seq=inspected.sequence)
                self.closed.append(True)
            return Launch(command(), command_prefix=(sys.executable, "-c",
                          'import os,sys; os.execv(sys.argv[1],sys.argv[1:])'), close=close)
        turns, runtime, cid = self.runner(prepare)
        events = self.finish(turns.start(cid, "question"))
        self.assertEqual(events[-1][0], "turn_completed")
        self.assertEqual(self.closed, [True])
        records = self.store.records(cid)
        self.assertEqual(records[-1]["reply"], "answer")
        self.assertTrue(records[-1]["history_evidence"]["complete"])
        launch = next(r for r in records if r["type"] == "launch")
        self.assertEqual(launch["argv"][3], sys.executable)
        self.assertIn("child", launch)
        self.assertEqual(launch["child"]["pid"], launch["child"]["pgid"])
        services = runtime.context.native_services
        self.assertNotIn(services.invocation_env["PA_INVOCATION_TOKEN"], repr(runtime.context))
        with self.assertRaises(NativeHistoryUnavailable):
            services.refresh_snapshot(**TARGET)
        with self.assertRaises(NativeHistoryUnavailable):
            self.capture(services)
        snapshot = self.store.snapshot(cid, runtime=runtime.name, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)

    def test_missing_wrapper_or_spawn_failure_closes_once_without_fallback(self):
        for mode in ("missing-wrapper", "spawn-failed", "bad-environment"):
            with self.subTest(mode=mode):
                closed = []
                file = self.ws.home / (mode + ".json")
                def prepare(context):
                    file.write_text("synthetic")
                    return Launch(command(), files=(file,), close=lambda: closed.append(True),
                                  command_prefix=("/nonexistent-synthetic-wrapper",) if mode == "missing-wrapper" else ())
                turns, runtime, cid = self.runner(prepare)
                if mode == "spawn-failed":
                    with patch("packages.agent.runner.procs.spawn", side_effect=OSError("synthetic failure")) as spawn:
                        events = self.finish(turns.start(cid, "question"))
                    self.assertEqual(spawn.call_count, 1)
                elif mode == "bad-environment":
                    with patch("packages.agent.runner.procs.clean_env", side_effect=ValueError("synthetic failure")):
                        events = self.finish(turns.start(cid, "question"))
                else:
                    events = self.finish(turns.start(cid, "question"))
                self.assertEqual(events[-1][0], "turn_failed")
                self.assertEqual(closed, [True])
                self.assertFalse(file.exists())
                self.assertFalse(any(r["type"] == "launch" for r in self.store.records(cid)))
                with self.assertRaises(NativeHistoryUnavailable):
                    runtime.context.native_services.refresh_snapshot(**TARGET)

    def test_missing_native_never_prepares_gateway(self):
        turns, runtime, cid = self.runner(lambda _: self.fail("native absent must not prepare"))
        runtime.executable = "/nonexistent-synthetic-native"
        events = self.finish(turns.start(cid, "question"))
        self.assertEqual(events[-1][1]["error_code"], "runtime_not_installed")
        self.assertIsNone(runtime.context)

    def test_throwing_close_fails_completion_and_still_removes_files_and_revokes(self):
        file = self.ws.home / "prepared.json"
        def prepare(context):
            file.write_text("synthetic")
            def close():
                self.closed.append(True)
                self.capture(context.native_services)
                raise RuntimeError("synthetic close failure")
            return Launch(command(), files=(file,), close=close)
        turns, runtime, cid = self.runner(prepare)
        events = self.finish(turns.start(cid, "question"))
        self.assertEqual(events[-1][0], "turn_failed")
        self.assertEqual(self.closed, [True])
        self.assertFalse(file.exists())
        self.assertNotIn("reply", self.store.records(cid)[-1])
        self.assertTrue(any(r["type"] == "private_segment" for r in self.store.records(cid)))
        with self.assertRaises(NativeHistoryUnavailable):
            runtime.context.native_services.refresh_snapshot(**TARGET)

    def test_stop_during_prepare_owns_returned_close_and_keeps_capture(self):
        prepared, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def prepare(context):
            prepared.set()
            self.assertTrue(release.wait(5))
            def close():
                with self.assertRaises(NativeHistoryUnavailable):
                    context.native_services.refresh_snapshot(**TARGET)
                self.capture(context.native_services)
                self.closed.append(True)
                raise RuntimeError("synthetic close failure after Stop")
            return Launch(command(), close=close)
        turns, runtime, cid = self.runner(prepare)
        stream = turns.start(cid, "question")
        self.assertTrue(prepared.wait(5))
        stop = threading.Thread(target=lambda: turns.cancel(cid))
        stop.start()
        wait_until(lambda: any(r["type"] == "stop" for r in self.store.records(cid)), "durable stop")
        release.set()
        events = self.finish(stream)
        stop.join(5)
        self.assertFalse(stop.is_alive())
        self.assertEqual(events[-1][0], "turn_cancelled")
        self.assertEqual(self.closed, [True])
        records = self.store.records(cid)
        self.assertFalse(any(r["type"] == "launch" for r in records))
        self.assertEqual(sum(r["type"] == "private_segment" for r in records), 1)
        self.assertNotIn("reply", records[-1])

    def test_finish_capture_rejects_stale_fence_and_later_facts_invalidate_proof(self):
        def prepare(context):
            services = context.native_services
            def close():
                seq = self.capture(services)
                with self.assertRaises(NativeHistoryUnavailable):
                    services.finish_capture(source_id="stale", complete=True, segment_sequences=(seq,), through_seq=seq-1)
                services.finish_capture(source_id="verified", complete=True, segment_sequences=(seq,), through_seq=seq)
                self.capture(services)
            return Launch(command(), close=close)
        turns, runtime, cid = self.runner(prepare)
        self.assertEqual(self.finish(turns.start(cid, "question"))[-1][0], "turn_completed")
        self.assertFalse(self.store.records(cid)[-1]["history_evidence"]["complete"])

    def test_explicit_managed_wire_format_gets_snapshot_without_provider_inference(self):
        for declared in (False, True):
            with self.subTest(declared=declared):
                seen = []
                class Managed:
                    name, provider = "synthetic-api", "synthetic-provider"
                    def run(self, request, callbacks, cancel):
                        seen.append(request)
                        return Final(True)
                managed = Managed()
                if declared:
                    managed.history_wire_format = "synthetic-wire"
                turns = Turns(self.store, str(REPO), lambda _: managed)
                self.addCleanup(turns.shutdown)
                cid = self.store.create(managed.name, "model", "medium")["id"]
                self.assertEqual(self.finish(turns.start(cid, "question"))[-1][0], "turn_completed")
                snapshot = seen[0].snapshot
                if declared:
                    self.assertEqual(snapshot.history_through_turn, 0)
                    self.assertEqual(snapshot.public_history, [])
                    self.assertEqual(snapshot.current_exchange, [{"turn": 1, "type": "user", "text": "question"}])
                    self.assertEqual(snapshot.sequence, 2)
                else:
                    self.assertIsNone(snapshot)

    def test_service_replacement_revokes_previous_launch_capabilities(self):
        def prepare(context):
            turn = turns._running[cid]
            old = context.native_services
            fresh = turns._native_services(turn, old.invocation_env)
            with self.assertRaises(NativeHistoryUnavailable):
                old.append_segment(**TARGET, source_id="stale", compatible_runtimes=(runtime.name,),
                    required_runtimes=(runtime.name,), response={"anchor": 0, "public": [], "output": []}, complete=False)
            copied = fresh.invocation_env
            copied["PA_INVOCATION_TOKEN"] = "changed"
            self.assertNotEqual(fresh.invocation_env["PA_INVOCATION_TOKEN"], "changed")
            with self.assertRaises(NativeHistoryUnavailable):
                fresh.attest_history(target_turn=turn.number, source_id="wrong-turn", complete=True,
                                     segment_sequences=())
            return Launch(command())
        turns, runtime, cid = self.runner(prepare)
        self.assertEqual(self.finish(turns.start(cid, "question"))[-1][0], "turn_completed")

    def test_launch_record_failure_reaps_started_wrapper_and_closes_gateway(self):
        from packages.agent import procs
        processes = []
        spawn, append = procs.spawn, self.store.append
        def owned_spawn(*args):
            proc = spawn(*args)
            processes.append(proc)
            return proc
        def failing_append(cid, turn, kind, **fields):
            if kind == "launch":
                raise OSError("synthetic launch acknowledgment failure")
            return append(cid, turn, kind, **fields)
        turns, runtime, cid = self.runner(lambda _: Launch(command(), close=lambda: self.closed.append(True)))
        with patch("packages.agent.runner.procs.spawn", side_effect=owned_spawn), patch.object(
                self.store, "append", side_effect=failing_append):
            events = self.finish(turns.start(cid, "question"))
        self.assertEqual(events[-1][0], "turn_failed")
        self.assertEqual(self.closed, [True])
        self.assertEqual(len(processes), 1)
        self.assertIsNotNone(processes[0].poll())
        self.assertTrue(all(stream.closed for stream in (processes[0].stdin, processes[0].stdout, processes[0].stderr)))

    def test_late_public_import_and_attestation_use_bound_effective_store_facts(self):
        from packages.agent.tests.test_history_import import ImportTests
        from packages.agent.runner import _Turn
        fixture = ImportTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        first, second = fixture.seed()
        turns = Turns(fixture.store, str(REPO), lambda _: None)
        self.addCleanup(turns.shutdown)
        turn = _Turn(fixture.cid, 2)
        turn.meta = fixture.store.meta(fixture.cid)
        services = turns._native_services(turn, {
            "PA_INVOCATION_ADDRESS": "127.0.0.1:1", "PA_INVOCATION_TOKEN": "synthetic-only",
            "PA_INVOCATION_SCOPE": json.dumps({"conversation_id": fixture.cid, "turn": 2, "launch_id": turn.launch_id})})
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("historical execution")):
            seq = services.import_public_history(target_turn=1, source_id="verified-export",
                entries=tuple(fixture.entries), capture_sequences=fixture.sequences,
                through_seq=second["seq"])
            before_attestation = services.refresh_snapshot(**TARGET)
            self.assertFalse(before_attestation.complete)
            evidence_seq = services.attest_history(target_turn=1, source_id="verified-export", complete=True,
                                                    segment_sequences=fixture.sequences)
            snapshot = services.refresh_snapshot(**TARGET)
        self.assertGreater(evidence_seq, seq)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.public_history, [{"turn": 1, **entry} for entry in fixture.entries])
        self.assertEqual(snapshot.current_exchange, [{"turn": 2, "type": "user", "text": "current durable input"}])
        self.assertEqual(snapshot.source_private_segments[0]["capture"], first["capture"])
        self.assertEqual(fixture.store.native_state(fixture.cid, "claude-code-local")["through_turn"], None)

    def test_stop_of_running_wrapper_reaps_before_capture_close_and_no_reply_revives(self):
        from packages.agent import procs
        def prepare(context):
            def close():
                records = self.store.records(cid)
                child = next(r["child"] for r in records if r["type"] == "launch")
                self.assertFalse(procs.owned(child))
                self.assertEqual(turns._running[cid].invocation_server.authority._active, {})
                self.capture(context.native_services)
                self.closed.append(True)
            return Launch(["-c", 'import json,sys,time; sys.stdin.read(); print(json.dumps({"text":"partial"}),flush=True); time.sleep(60)'],
                          command_prefix=(sys.executable, "-c", 'import os,sys; os.execv(sys.argv[1],sys.argv[1:])'), close=close)
        turns, runtime, cid = self.runner(prepare)
        stream = turns.start(cid, "question")
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5)[0], "text")
        self.assertTrue(turns.interrupt(cid))
        self.assertEqual(self.finish(stream), [])
        records = self.store.records(cid)
        self.assertEqual(records[-1]["status"], "interrupted")
        self.assertNotIn("reply", records[-1])
        self.assertEqual(self.closed, [True])
        self.assertEqual(sum(r["type"] == "private_segment" for r in records), 1)
        with self.assertRaises(NativeHistoryUnavailable):
            self.capture(runtime.context.native_services)

    def test_exact_claude_descriptor_reaches_reconstruction_with_incomplete_source(self):
        observed = []
        def prepare(context):
            observed.append(context)
            self.assertFalse(context.snapshot.complete)
            self.assertEqual(context.snapshot.history_through_turn, 1)
            self.assertEqual(context.history, context.snapshot.public_history)
            self.assertEqual(context.snapshot.current_exchange, [{"turn": 2, "type": "user", "text": "current"}])
            # The bridge must establish source completeness before forwarding.
            raise NativeHistoryUnavailable()
        turns, runtime, cid = self.runner(prepare)
        runtime.provider, runtime.history_wire_format = "anthropic", "anthropic-native-v1"
        self.store.append(cid, 1, "user", text="earlier")
        self.store.append(cid, 1, "launch", runtime=runtime.name)
        self.store.append(cid, 1, "end", status="failed", error_code="runtime_failed")
        before = self.store.native_state(cid, runtime.name)
        with patch("packages.agent.runner.procs.spawn", side_effect=AssertionError("unverified source forwarded")):
            events = self.finish(turns.start(cid, "current"))
        self.assertEqual(events[-1][1]["error_code"], "session_unavailable")
        self.assertEqual(len(observed), 1)
        self.assertEqual(self.store.native_state(cid, runtime.name), before)
        with self.assertRaises(NativeHistoryUnavailable):
            observed[0].native_services.inspect_snapshot(**TARGET)

    def test_nonmatching_or_missing_descriptor_keeps_strict_native_guard(self):
        for provider, wire_format in ((None, None), ("anthropic", "anthropic-messages-v1"),
                                      ("openai", "anthropic-native-v1")):
            with self.subTest(provider=provider, wire_format=wire_format):
                turns, runtime, cid = self.runner(lambda _: self.fail("unproved legacy import reached launch"))
                if provider is not None:
                    runtime.provider, runtime.history_wire_format = provider, wire_format
                self.store.append(cid, 1, "user", text="earlier")
                self.store.append(cid, 1, "launch", runtime=runtime.name)
                self.store.append(cid, 1, "end", status="failed", error_code="runtime_failed")
                events = self.finish(turns.start(cid, "current"))
                self.assertEqual(events[-1][1]["error_code"], "session_unavailable")
                self.assertIsNone(runtime.context)
