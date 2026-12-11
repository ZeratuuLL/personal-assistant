"""Bound native services and resource lifetime through actual runner settlement."""
import json
import os
from pathlib import Path
import signal
import sys
import threading
import unittest
from unittest.mock import patch

from packages.agent import procs
from packages.agent.context import NativeHistoryUnavailable, admission_seal_for, build_context
from packages.agent.runner import SINK_ENV, TOKEN_ENV, Turns
from packages.agent.runtimes.base import Final, Launch, NativeCapture, Text, ToolCall
from packages.agent.store import Store, messages
from packages.agent.tests.kit import REPO, Workspace, asked, wait_until
from packages.domain_api.invocation_channel import ADDRESS_ENV, SCOPE_ENV, TOKEN_ENV as INVOCATION_TOKEN_ENV, Client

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

    def controller_runner(self, drive, *, command=None, close=None, env=None):
        turns, runtime, cid = self.runner(lambda _: Launch(
            command if command is not None else ["-c", "import sys; sys.stdin.read()"],
            drive=drive, close=close, env={} if env is None else env))
        runtime.provider, runtime.history_wire_format = "openai", "openai-native-v1"
        return turns, runtime, cid

    def test_native_controller_drives_the_recorded_child_with_a_clean_environment(self):
        private_env = (ADDRESS_ENV, SCOPE_ENV, INVOCATION_TOKEN_ENV, SINK_ENV, TOKEN_ENV)
        stripped = (*private_env, "OPENAI_API_KEY", "ANTHROPIC_API_KEY")
        ambient = {name: "synthetic-ambient" for name in stripped}
        overlay = {name: "synthetic-launch" for name in stripped}
        overlay["PA_TEST_KEEP"] = "kept"
        peer = ["-c", f"""
import json, os, sys
sys.stderr.write("fixture stderr\\n" * 18000)
sys.stderr.flush()
print(json.dumps([sorted(set({stripped!r}) & os.environ.keys()), os.environ["PA_TEST_KEEP"],
                  sys.stdin.readline()]), flush=True)
sys.stdin.read()
"""]
        owned = []

        def drive(process, prompt, emit, cancel):
            owned.append(process)
            launch = self.store.records(cid)[-1]
            self.assertEqual(launch["type"], "launch")
            self.assertEqual(launch["child"], procs.identity(process.pid))
            self.assertEqual(launch["child"]["pgid"], process.pid)
            self.assertEqual(launch["native_pair"], {"provider": "openai", "wire_format": "openai-native-v1"})
            self.assertEqual(launch["invocation_scope"],
                             {"conversation_id": cid, "turn": 1, "launch_id": launch["launch_id"]})
            self.assertTrue(turns._running[cid].launch_acknowledged)
            self.assertIs(turns._running[cid].proc, process)
            self.assertEqual(prompt, "question")
            self.assertIs(cancel, turns._running[cid].cancel)
            process.stdin.write("fixture control\n")
            process.stdin.flush()
            self.assertEqual(json.loads(process.stdout.readline()), [[], "kept", "fixture control\n"])
            emit(Text("controller reply"))
            return Final(True)

        def close():
            [proc] = owned
            self.assertIsNotNone(proc.poll())
            self.assertTrue(all(stream.closed for stream in (proc.stdin, proc.stdout, proc.stderr)))
            self.closed.append(True)

        turns, runtime, cid = self.controller_runner(drive, command=peer, close=close, env=overlay)
        with patch.dict(os.environ, ambient), patch.object(runtime, "parse", side_effect=AssertionError("parsed peer output")):
            events = self.finish(turns.start(cid, "question"))
        self.assertEqual([name for name, _ in events], ["turn_started", "text", "turn_completed"])
        self.assertEqual(self.closed, [True])
        records = self.store.records(cid)
        self.assertEqual(records[-1]["reply"], "controller reply")
        self.assertNotIn("native_text_witness", [record["type"] for record in records])

    def test_controller_without_native_pair_releases_prepared_resources_without_spawn(self):
        file = self.ws.home / "prepared-controller.json"

        def prepare(_context):
            file.write_text("synthetic")
            return Launch(command(), files=(file,), close=lambda: self.closed.append(True),
                          drive=lambda *_: self.fail("unbound controller ran"))

        turns, _, cid = self.runner(prepare)
        with patch("packages.agent.runner.procs.spawn", side_effect=AssertionError("unbound child spawned")) as spawn:
            events = self.finish(turns.start(cid, "question"))
        spawn.assert_not_called()
        self.assertEqual(events[-1][1]["error_code"], "session_unavailable")
        self.assertEqual(self.closed, [True])
        self.assertFalse(file.exists())
        self.assertEqual([record["type"] for record in self.store.records(cid)], ["user", "end"])

    def test_native_controller_never_enters_without_acknowledged_launch_and_identity(self):
        for fault in ("identity", "launch acknowledgement"):
            with self.subTest(fault=fault):
                processes = []
                spawn, append = procs.spawn, self.store.append

                def owned_spawn(*args):
                    proc = spawn(*args)
                    processes.append(proc)
                    return proc

                def failing_append(cid, turn, kind, **fields):
                    saved = append(cid, turn, kind, **fields)
                    if kind == "launch" and fault == "launch acknowledgement":
                        raise OSError("synthetic failure after launch write")
                    return saved

                def drive(*_):
                    self.fail("controller entered without a durable launch acknowledgement")

                closed = []
                turns, _, cid = self.controller_runner(drive, close=lambda: closed.append(True))
                identity = procs.identity
                with (patch("packages.agent.runner.procs.spawn", side_effect=owned_spawn),
                      patch("packages.agent.runner.procs.identity",
                            side_effect=lambda pid: None if fault == "identity" else identity(pid)),
                      patch.object(self.store, "append", side_effect=failing_append)):
                    events = self.finish(turns.start(cid, "question"))
                self.assertEqual(events[-1][0], "turn_failed")
                self.assertEqual(closed, [True])
                [proc] = processes
                self.assertIsNotNone(proc.poll())
                self.assertTrue(all(stream.closed for stream in (proc.stdin, proc.stdout, proc.stderr)))
                kinds = [record["type"] for record in self.store.records(cid)]
                self.assertEqual(kinds, ["user", "end"] if fault == "identity" else ["user", "launch", "end"])

    def test_native_controller_failure_does_not_publish_nontext_or_save_a_reply(self):
        for fault in ("throw", "non-Text", "non-Final"):
            with self.subTest(fault=fault):
                processes = []

                def drive(process, _prompt, emit, _cancel):
                    processes.append(process)
                    emit(Text("provisional"))
                    if fault == "throw":
                        raise RuntimeError("synthetic controller failure")
                    if fault == "non-Text":
                        try:
                            emit(ToolCall("unowned", "fake", {}))
                        except ValueError:
                            pass  # A controller cannot suppress the invalid-event failure.
                        return Final(True)
                    return [Final(True)]

                turns, _, cid = self.controller_runner(drive)
                events = self.finish(turns.start(cid, "question"))
                self.assertEqual([name for name, _ in events], ["turn_started", "text", "turn_failed"])
                self.assertEqual(events[-1][1]["error_code"], "runtime_failed")
                [proc] = processes
                self.assertIsNotNone(proc.poll())
                records = self.store.records(cid)
                self.assertNotIn("tool_call", [record["type"] for record in records])
                self.assertNotIn("reply", records[-1])

    def test_stop_of_native_controller_keeps_authority_result_and_refuses_false_drain(self):
        children, result = [], []
        aborted = threading.Event()

        def prepare(context):
            env = context.native_services.invocation_env

            def drive(proc, _prompt, emit, cancel):
                children.append(proc)
                unregister = cancel.register(aborted.set)
                try:
                    client = Client(env[ADDRESS_ENV], env[INVOCATION_TOKEN_ENV], json.loads(env[SCOPE_ENV]))
                    result.append(client.begin("expand_skill_details", {"name": "weather"}, "lookup").wait())
                    emit(Text("partial"))
                    proc.stdout.read()
                finally:
                    unregister()
                return Final(True)

            def close():
                [proc] = children
                self.assertIsNotNone(proc.poll())
                self.assertTrue(all(stream.closed for stream in (proc.stdin, proc.stdout, proc.stderr)))
                self.closed.append(True)

            return Launch(["-c", "import sys; sys.stdin.read()"], drive=drive, close=close)

        turns, runtime, cid = self.runner(prepare)
        runtime.provider, runtime.history_wire_format = "openai", "openai-native-v1"
        with patch.object(turns.sink, "drain", return_value=False) as drain:
            stream = turns.start(cid, "question")
            self.assertEqual(stream.get(timeout=5)[0], "turn_started")
            self.assertEqual(stream.get(timeout=5), ("text", {"turn": 1, "text": "partial"}))
            self.assertTrue(turns.cancel(cid))
            self.assertEqual(self.finish(stream)[-1][0], "turn_cancelled")
        self.assertTrue(drain.call_args.kwargs["certify"])
        self.assertTrue(aborted.is_set())
        self.assertEqual(self.closed, [True])
        records = self.store.records(cid)
        [saved] = [record for record in records if record["type"] == "tool_result"]
        self.assertEqual((saved["call_id"], saved["outcome"], saved["result"]), ("lookup", "completed", result[0]))
        [witness] = [record for record in records if record["type"] == "native_text_witness"]
        self.assertEqual(witness["chunks"], ["partial"])
        self.assertNotIn("admission_seal", [record["type"] for record in records])
        self.assertNotIn("reply", records[-1])

    def test_native_text_witness_preserves_enqueued_chunks_and_fences_settlement(self):
        for status, chunks in (("cancelled", ["left", "", "\n\n", "right"]), ("interrupted", [])):
            with self.subTest(status=status):
                ready = threading.Event()
                emitted_late = []

                def drive(proc, _prompt, emit, _cancel):
                    for chunk in chunks:
                        emit(Text(chunk))
                    ready.set()
                    proc.stdout.read()
                    emit(Text("suppressed after stop"))
                    emitted_late.append(True)
                    return Final(True)

                turns, _, cid = self.controller_runner(drive)
                stream = turns.start(cid, "question")
                self.assertTrue(ready.wait(5))
                stop = turns.cancel if status == "cancelled" else turns.interrupt
                self.assertTrue(stop(cid))
                self.assertEqual(emitted_late, [True])
                events = self.finish(stream)
                expected = ["turn_started", *(["text"] * len(chunks))]
                if status == "cancelled":
                    expected.append("turn_cancelled")
                self.assertEqual([name for name, _ in events], expected)
                self.assertEqual([data["text"] for name, data in events if name == "text"], chunks)

                records = self.store.records(cid)
                self.assertEqual([r["type"] for r in records],
                                 ["user", "launch", "stop", "native_text_witness", "admission_seal", "end"])
                _, launch, stop_record, witness, seal, end = records
                self.assertEqual(witness, {
                    "seq": stop_record["seq"] + 1, "turn": 1, "type": "native_text_witness",
                    "version": 1, "launch_id": launch["launch_id"], "scope": launch["invocation_scope"],
                    "chunks": chunks, "through_seq": stop_record["seq"],
                })
                self.assertEqual(seal["seal"]["through_seq"], witness["seq"])
                self.assertEqual(admission_seal_for(records, 1), seal["seal"])
                self.assertEqual(end["status"], status)
                self.assertNotIn("reply", end)
                self.assertFalse(end["history_evidence"]["complete"])
                self.assertEqual(messages(records), [asked(1, "question", status)])

    def test_exact_witness_and_seal_preserve_complete_capture_after_stop(self):
        pair = {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
        for fault in (None, "stale capture", "unconfirmed drain", "foreign scope", "changed chunks", "wrong type"):
            with self.subTest(fault=fault):
                captured = []

                def prepare(context):
                    if context.turn == 2:
                        self.assertTrue(context.snapshot.complete, context.snapshot.issues)
                        return Launch(command())

                    def drive(proc, _prompt, emit, _cancel):
                        captured.append(proc.stdout.readline().rstrip("\n"))
                        emit(Text(captured[0]))
                        proc.stdout.read()
                        return Final(True)

                    def close():
                        services = context.native_services
                        output = [{"type": "text", "text": captured[0]}]
                        capture = NativeCapture(model="model",
                            projected_prefix={"system": "fixture", "tools": [],
                                              "messages": [{"role": "user", "content": "question"}]},
                            source_response={"content": output})
                        seq = services.append_segment(**pair, source_id="stopped-complete-response",
                            compatible_runtimes=("synthetic-native",), required_runtimes=(),
                            response={"anchor": 1, "public": [{"type": "assistant", "text": captured[0]}],
                                      "output": output}, complete=True, capture=capture)
                        services.finish_capture(source_id="stopped-complete-response", complete=True,
                                                segment_sequences=(seq,), through_seq=seq)
                        if fault == "stale capture":
                            self.store.append(cid, 1, "native_tool_start", call_id="late")

                    return Launch(["-c", "import sys; print('observed', flush=True); sys.stdin.read()"],
                                  close=close, drive=drive)

                turns, runtime, cid = self.runner(prepare)
                runtime.provider, runtime.history_wire_format = pair["provider"], pair["wire_format"]
                append, drain = self.store.append, turns.sink.drain

                def append_witness(conversation, number, kind, **fields):
                    if kind == "native_text_witness" and fault == "changed chunks":
                        saved = append(conversation, number, kind, **{**fields, "chunks": ["changed"]})
                        return {**saved, **fields}
                    saved = append(conversation, number, kind, **fields)
                    if kind == "native_text_witness" and fault == "foreign scope":
                        return {**saved, "scope": {**saved["scope"], "conversation_id": "foreign"}}
                    if kind == "native_text_witness" and fault == "wrong type":
                        return {**saved, "version": True}
                    return saved

                def check_drain(*args, **kwargs):
                    drained = drain(*args, **kwargs)
                    return drained and fault != "unconfirmed drain"

                with (patch.object(self.store, "append", side_effect=append_witness),
                      patch.object(turns.sink, "drain", side_effect=check_drain)):
                    stream = turns.start(cid, "question")
                    self.assertEqual(stream.get(timeout=5)[0], "turn_started")
                    self.assertEqual(stream.get(timeout=5), ("text", {"turn": 1, "text": "observed"}))
                    self.assertTrue(turns.cancel(cid))
                    self.assertEqual([name for name, _ in self.finish(stream)], ["turn_cancelled"])

                records = self.store.records(cid)
                end = records[-1]
                self.assertEqual(end["history_evidence"]["complete"], fault is None)
                self.assertEqual(admission_seal_for(records, 1) is not None, fault in (None, "stale capture"))
                self.assertNotIn("reply", end)
                if fault is None:
                    continued = self.finish(turns.start(cid, "another question"))
                    self.assertEqual(continued[-1][0], "turn_completed")

    def test_unacknowledged_witness_keeps_cleanup_and_actual_effect_outcome(self):
        for written in (False, True):
            with self.subTest(witness_reached_disk=written):
                owned, closed, results = [], [], []

                def prepare(context):
                    def drive(proc, _prompt, emit, _cancel):
                        owned.append(proc)
                        env = context.native_services.invocation_env
                        client = Client(env[ADDRESS_ENV], env[INVOCATION_TOKEN_ENV], json.loads(env[SCOPE_ENV]))
                        results.append(client.begin("expand_skill_details", {"name": "weather"}, "lookup").wait())
                        emit(Text("partial"))
                        proc.stdout.read()
                        return Final(True)

                    def close():
                        [proc] = owned
                        self.assertIsNotNone(proc.returncode)
                        self.assertTrue(all(s.closed for s in (proc.stdin, proc.stdout, proc.stderr)))
                        closed.append(True)

                    return Launch(["-c", "import sys; sys.stdin.read()"], drive=drive, close=close)

                turns, runtime, cid = self.runner(prepare)
                runtime.provider, runtime.history_wire_format = "openai", "openai-native-v1"
                append = self.store.append

                def fail_witness(conversation, number, kind, **fields):
                    if kind != "native_text_witness":
                        return append(conversation, number, kind, **fields)
                    if written:
                        append(conversation, number, kind, **fields)
                    raise OSError("synthetic witness acknowledgment failure")

                with patch.object(self.store, "append", side_effect=fail_witness):
                    stream = turns.start(cid, "question")
                    self.assertEqual(stream.get(timeout=5)[0], "turn_started")
                    self.assertEqual(stream.get(timeout=5), ("text", {"turn": 1, "text": "partial"}))
                    self.assertTrue(turns.cancel(cid))
                    self.assertEqual([name for name, _ in self.finish(stream)], ["turn_cancelled"])
                self.assertEqual(closed, [True])
                records = self.store.records(cid)
                [result] = [record for record in records if record["type"] == "tool_result"]
                self.assertEqual((result["call_id"], result["outcome"], result["result"]),
                                 ("lookup", "completed", results[0]))
                self.assertEqual(sum(r["type"] == "native_text_witness" for r in records), int(written))
                self.assertNotIn("admission_seal", [record["type"] for record in records])
                self.assertFalse(records[-1]["history_evidence"]["complete"])
                self.assertNotIn("reply", records[-1])

    def test_stopped_managed_runtime_does_not_persist_a_native_text_witness(self):
        class Managed:
            provider, history_wire_format = "openai", "openai-native-v1"

            def run(self, _request, callbacks, cancel):
                stopped = threading.Event()
                unregister = cancel.register(stopped.set)
                try:
                    callbacks.event(Text("managed"))
                    if not stopped.wait(5):
                        raise TimeoutError("fixture did not receive Stop")
                finally:
                    unregister()
                return Final(True)

        turns = Turns(self.store, str(REPO), lambda _: Managed())
        self.addCleanup(turns.shutdown)
        cid = self.store.create("synthetic-api", "model", "medium")["id"]
        stream = turns.start(cid, "question")
        self.assertEqual(stream.get(timeout=5)[0], "turn_started")
        self.assertEqual(stream.get(timeout=5), ("text", {"turn": 1, "text": "managed"}))
        self.assertTrue(turns.cancel(cid))
        self.assertEqual([name for name, _ in self.finish(stream)], ["turn_cancelled"])
        records = self.store.records(cid)
        self.assertEqual([r["type"] for r in records], ["user", "launch", "stop", "end"])
        self.assertNotIn("reply", records[-1])

    def controller_with_retained_stderr(self, *, detached=False):
        return ["-c", f"""
import os, signal, sys
ready, confirmed = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(ready)
    if {detached!r}:
        os.setsid()
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    os.close(0)
    os.close(1)
    os.write(confirmed, b"1")
    os.close(confirmed)
    while True:
        signal.pause()
os.close(confirmed)
assert os.read(ready, 1) == b"1"
os.close(ready)
print(pid, flush=True)
sys.stdin.read()
"""]

    def check_stderr_writer(self, proc, *, detached=False):
        pid = int(proc.stdout.readline())
        identity = procs.identity(pid)
        self.assertIsNotNone(identity)

        def remove_writer():
            if procs.owned(identity):
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

        self.addCleanup(remove_writer)
        self.assertEqual(identity["pgid"], pid if detached else proc.pid)
        return identity

    def test_native_controller_cleans_owned_stderr_writer_after_leader_exits(self):
        for disposition, ended in (("normal", "turn_completed"), ("exception", "turn_failed"),
                                   ("Stop", "turn_cancelled")):
            with self.subTest(disposition=disposition):
                reached = threading.Event()
                owned, closed = [], []

                def drive(proc, _prompt, emit, _cancel):
                    owned.append((proc, self.check_stderr_writer(proc)))
                    reached.set()
                    if disposition == "exception":
                        raise RuntimeError("synthetic controller failure")
                    if disposition == "Stop":
                        proc.stdout.read()
                    emit(Text("controller reply"))
                    return Final(True)

                def close():
                    [(proc, _)] = owned
                    self.assertIsNotNone(proc.returncode, "the runner must reap its leader before close")
                    self.assertTrue(proc.stderr.closed)
                    closed.append(True)

                turns, _, cid = self.controller_runner(
                    drive, command=self.controller_with_retained_stderr(), close=close)
                with patch.object(procs, "TERM_WAIT_SECONDS", 0.3):
                    stream = turns.start(cid, "question")
                    self.assertTrue(reached.wait(5))
                    if disposition == "Stop":
                        self.assertTrue(turns.cancel(cid))
                    events = self.finish(stream)
                self.assertEqual(events[-1][0], ended)
                self.assertEqual(closed, [True])
                [(_, writer)] = owned
                wait_until(lambda: not procs.owned(writer), "the owned stderr writer to exit", timeout=3)

    def test_native_controller_cannot_certify_an_unconfirmed_stderr_drain(self):
        writer = []

        def drive(proc, _prompt, emit, _cancel):
            writer.append(self.check_stderr_writer(proc, detached=True))
            emit(Text("provisional"))
            return Final(True)

        turns, _, cid = self.controller_runner(drive, command=self.controller_with_retained_stderr(detached=True))
        with patch.object(procs, "TERM_WAIT_SECONDS", 0.3):
            events = self.finish(turns.start(cid, "question"))
        self.assertEqual(events[-1][0], "turn_failed")
        self.assertEqual(events[-1][1]["error_code"], "runtime_failed")
        [escaped] = writer
        self.assertTrue(procs.owned(escaped), "the runner must not signal a foreign process group")
        records = self.store.records(cid)
        self.assertNotIn("admission_seal", [record["type"] for record in records])
        self.assertFalse(records[-1]["history_evidence"]["complete"])
        self.assertNotIn("reply", records[-1])

    def test_native_controller_cleanup_never_signals_an_already_reaped_group(self):
        owned = []

        def drive(proc, _prompt, _emit, _cancel):
            owned.append(proc)
            proc.stdin.close()
            proc.wait(timeout=3)
            return Final(True)

        turns, _, cid = self.controller_runner(drive)
        with patch.object(os, "killpg", wraps=os.killpg) as signal_group:
            events = self.finish(turns.start(cid, "question"))
        [process] = owned
        self.assertIsNotNone(process.returncode)
        self.assertFalse(any(call.args[0] == process.pid for call in signal_group.call_args_list))
        self.assertEqual(events[-1][1]["error_code"], "runtime_failed")
        self.assertNotIn("admission_seal", [record["type"] for record in self.store.records(cid)])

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
        self.assertNotIn("native_text_witness", [record["type"] for record in records])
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
