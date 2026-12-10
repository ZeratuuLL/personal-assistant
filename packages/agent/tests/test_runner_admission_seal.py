"""Prospective runner evidence exercised against real native settlement."""
import json
import shutil
import socket
import sys
import threading
import time
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from packages.agent import procs
from packages.agent.context import NativeHistoryUnavailable, admission_seal_for
from packages.agent.runner import DRAIN_SECONDS, EventSink, Turns, recover
from packages.agent.runtimes.base import Final, Launch, NativeCapture, Text
from packages.agent.store import Store
from packages.domain_api.invocation_channel import (
    ADDRESS_ENV, SCOPE_ENV, TOKEN_ENV, Authority, ChannelError, Client, Server, binding_for, execution_id,
)

ROOT = Path(__file__).resolve().parents[3]
PAIR = {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
CALL = {"type": "tool_call", "call_id": "lookup", "name": "expand_skill_details", "arguments": {"name": "weather"}}
CALL_SCRIPT = """from packages.domain_api.invocation_channel import Client
Client.from_environment().begin('expand_skill_details', {'name': 'weather'}, 'lookup').wait()
print('final')
"""


class SinkDrainTests(unittest.TestCase):
    def test_a_sent_and_read_marker_certifies_a_drained_sink(self):
        sink = EventSink()
        token = sink.open(SimpleNamespace())
        self.assertTrue(sink.drain(token, lambda: True, certify=True))
        self.assertFalse(sink.drain(sink.open(SimpleNamespace()), lambda: True))

    def test_an_unsent_marker_does_not_certify_an_empty_sink(self):
        sink = EventSink()
        token = sink.open(SimpleNamespace())
        with patch("packages.agent.runner.socket.create_connection", side_effect=OSError("synthetic failure")):
            self.assertFalse(sink.drain(token, lambda: False, certify=True))

    def test_bridge_drain_waits_after_stop_and_times_out_if_a_connection_stays_open(self):
        sink = EventSink()
        host, port = sink.address.split(":")
        for certify in (False, True):
            with self.subTest(certify=certify):
                token = sink.open(SimpleNamespace())
                checked_stop = []

                def stopped():
                    checked_stop.append(True)
                    return True

                with socket.create_connection((host, int(port)), timeout=1) as writer:
                    writer.sendall((json.dumps({"token": token}) + "\n").encode())
                    with patch("packages.agent.runner.DRAIN_SECONDS", 0.25):
                        start = time.monotonic()
                        self.assertFalse(sink.drain(token, stopped, certify=certify))
                    if certify:
                        self.assertGreaterEqual(time.monotonic() - start, 0.2)
                self.assertEqual(bool(checked_stop), not certify)


class AdmissionSettlementTests(unittest.TestCase):
    def setUp(self):
        folder = ROOT / ".dev" / "runner-admission-tests" / uuid.uuid4().hex
        folder.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, folder)
        self.store = Store(folder)
        self.cid = self.store.create("synthetic-native", "synthetic-model", "high")["id"]
        self.scope = None

    def runtime(self, *, bridge=True, invoke=False, late_fact=False, close_failure=False, omit_capture=False):
        def launch(model, _effort, _native, context):
            services = context.native_services
            self.scope = json.loads(services.invocation_env[SCOPE_ENV])

            def close():
                if close_failure:
                    raise OSError("synthetic cleanup failure")
                captures_call = invoke and not omit_capture
                output = [{"type": "tool_use", "id": CALL["call_id"], "name": CALL["name"],
                           "input": CALL["arguments"]}] if captures_call else []
                capture = NativeCapture(model=model, projected_prefix={"system": "fixture", "tools": [],
                                        "messages": [{"role": "user", "content": "synthetic question"}]},
                                        source_response={"content": output})
                seq = services.append_segment(
                    **PAIR, source_id="capture", compatible_runtimes=("synthetic-native",),
                    required_runtimes=(), response={"anchor": 1, "public": [CALL] if captures_call else [],
                                                    "output": output},
                    complete=True, capture=capture)
                services.finish_capture(source_id="capture", complete=True, segment_sequences=(seq,), through_seq=seq)
                if late_fact:
                    self.store.append(self.cid, 1, "native_tool_start", call_id="late")

            argv = ["-c", CALL_SCRIPT if invoke else "print('final')"]
            return Launch(argv, close=close if bridge else None)

        runtime = SimpleNamespace(executable=sys.executable, launch=launch, parse=lambda _: [Final(True)],
                                  exit_error=lambda *_: "runtime_failed")
        if bridge:
            runtime.provider, runtime.history_wire_format = PAIR["provider"], PAIR["wire_format"]
        return runtime

    def run_turn(self, runtime):
        turns = Turns(self.store, str(ROOT), lambda _: runtime)
        return self.finish_turn(turns.start(self.cid, "synthetic question"))

    def finish_turn(self, events):
        while events.get(timeout=10) is not None:
            pass
        return self.store.records(self.cid)

    def start_waiting_native(self):
        runtime = self.runtime()
        launch = runtime.launch

        def launch_waiting(*args):
            prepared = launch(*args)
            return Launch(["-c", "import time; print('ready', flush=True); time.sleep(30)"], close=prepared.close)

        runtime.launch = launch_waiting
        runtime.parse = lambda line: [Text(line)]
        turns = Turns(self.store, str(ROOT), lambda _: runtime)
        self.addCleanup(turns.shutdown)
        events = turns.start(self.cid, "synthetic question")
        self.assertEqual(events.get(timeout=5)[0], "turn_started")
        self.assertEqual(events.get(timeout=5), ("text", {"turn": 1, "text": "ready"}))
        return turns, events

    def test_bridge_launch_seal_and_proof_bind_the_same_scope_and_fence(self):
        records = self.run_turn(self.runtime(invoke=True))
        launch = next(record for record in records if record["type"] == "launch")
        self.assertEqual(launch["native_pair"], PAIR)
        self.assertEqual(launch["invocation_scope"], self.scope)
        self.assertEqual(self.scope, {"conversation_id": self.cid, "turn": 1, "launch_id": launch["launch_id"]})
        result = next(record for record in records if record["type"] == "tool_result")
        self.assertEqual(result["outcome"], "completed")
        self.assertIsInstance(result["result"], str)
        capture, record, end = records[-3:]
        self.assertEqual([capture["type"], record["type"], end["type"]],
                         ["private_segment", "admission_seal", "end"])
        self.assertLess(result["seq"], capture["seq"])
        self.assertEqual(record["launch_id"], launch["launch_id"])
        self.assertEqual(record["seal"], {"version": 1, "scope": self.scope, "drained": True,
            "admitted": [execution_id(binding_for(self.scope, CALL["call_id"]))], "through_seq": capture["seq"]})
        self.assertEqual(admission_seal_for(records, 1), record["seal"])
        self.assertTrue(end["history_evidence"]["complete"])
        self.assertIn(record["seq"], [source["seq"] for source in end["history_evidence"]["source_records"]])

    def test_an_intervening_fact_keeps_capture_proof_stale_even_with_a_valid_seal(self):
        records = self.run_turn(self.runtime(late_fact=True))
        late, seal, end = records[-3:]
        self.assertEqual(late["type"], "native_tool_start")
        self.assertEqual(seal["seal"]["through_seq"], late["seq"])
        self.assertEqual(admission_seal_for(records, 1), seal["seal"])
        self.assertFalse(end["history_evidence"]["complete"])

    def test_unvalidated_seal_cannot_advance_an_exact_proof_fence(self):
        records = self.run_turn(self.runtime(invoke=True, omit_capture=True))
        capture, seal, end = records[-3:]
        self.assertEqual(seal["type"], "admission_seal")
        self.assertEqual(seal["seal"]["through_seq"], capture["seq"])
        self.assertIsNone(admission_seal_for(records, 1))
        self.assertFalse(end["history_evidence"]["complete"])

    def test_undrained_authority_and_cleanup_failure_cannot_write_a_seal(self):
        for undrained in (True, False):
            with self.subTest(undrained=undrained):
                self.cid = self.store.create("synthetic-native", "synthetic-model", "high")["id"]
                runtime = self.runtime(close_failure=not undrained)
                if undrained:
                    with patch.object(Authority, "seal", return_value=None) as seal:
                        records = self.run_turn(runtime)
                    seal.assert_called_once()
                else:
                    records = self.run_turn(runtime)
                    self.assertEqual(records[-1]["status"], "failed")
                self.assertNotIn("admission_seal", [record["type"] for record in records])

    def test_unconfirmed_sink_or_invocation_close_cannot_write_a_seal(self):
        close = Server.close
        seal = Authority.seal
        request_stop = Authority.request_stop
        budgets, elapsed = {}, {}

        def track_stop(authority, timeout):
            if "stop" in budgets:
                return request_stop(authority, timeout)
            budgets["stop"] = timeout
            started = time.monotonic()
            time.sleep(0.02)
            delivered = request_stop(authority, timeout)
            elapsed["stop"] = time.monotonic() - started
            return delivered

        def track_seal(authority, timeout):
            budgets["seal"] = timeout
            started = time.monotonic()
            time.sleep(0.02)
            receipt = seal(authority, timeout)
            elapsed["seal"] = time.monotonic() - started
            return receipt

        def unconfirmed_close(server, timeout=None):
            budgets["close"] = timeout
            close(server, timeout=timeout)
            return False

        with (patch.object(Authority, "request_stop", new=track_stop),
              patch.object(Authority, "seal", new=track_seal),
              patch.object(Server, "close", new=unconfirmed_close)):
            records = self.run_turn(self.runtime())
        self.assertEqual(records[-1]["status"], "completed")
        self.assertNotIn("admission_seal", [record["type"] for record in records])
        self.assertEqual(budgets["stop"], DRAIN_SECONDS)
        self.assertLessEqual(budgets["seal"], budgets["stop"] - elapsed["stop"])
        self.assertLessEqual(budgets["close"], budgets["seal"] - elapsed["seal"])
        self.assertGreaterEqual(budgets["close"], 0)

        self.cid = self.store.create("synthetic-native", "synthetic-model", "high")["id"]
        with patch.object(EventSink, "drain", return_value=False) as drain:
            records = self.run_turn(self.runtime())
        self.assertIs(drain.call_args.kwargs["certify"], True)
        self.assertEqual(records[-1]["status"], "completed")
        self.assertNotIn("admission_seal", [record["type"] for record in records])

    @patch("packages.agent.runner.DRAIN_SECONDS", 0.35)
    def test_stop_can_terminate_native_process_with_authority_lock_held(self):
        entered, release = threading.Event(), threading.Event()
        terminating, stopped = threading.Event(), threading.Event()
        terminate = procs.terminate

        def wait_for_result():
            entered.set()
            if not release.wait(6):
                raise TimeoutError("fixture did not release invocation")
            return {"status": "ok", "data": "late synthetic outcome"}

        def end_native(proc):
            terminating.set()
            terminate(proc)

        turns, events = self.start_waiting_native()
        turn = turns._running[self.cid]
        authority = turn.invocation_server.authority
        binding = binding_for(authority.scope, CALL["call_id"])
        cancellations = []

        def invoke():
            try:
                authority.invoke(binding, CALL["name"], CALL["arguments"])
            except ChannelError:
                pass

        def stop():
            try:
                cancellations.append(turns.cancel(self.cid))
            finally:
                stopped.set()

        call = SimpleNamespace(wait=wait_for_result, cancel=lambda: None)
        caller, stopper = threading.Thread(target=invoke), threading.Thread(target=stop)
        with (patch("packages.domain_api.invoke.Registry.begin", return_value=call),
              patch("packages.agent.runner.procs.terminate", new=end_native)):
            caller.start()
            try:
                self.assertTrue(entered.wait(5))
                with authority._lock:
                    stopper.start()
                    self.assertTrue(terminating.wait(2), "Stop did not reach native termination")
                    self.assertTrue(stopped.wait(3), "settlement waited for the Authority lock")
            finally:
                release.set()
                caller.join(6)
                if stopper.ident is not None:
                    stopper.join(6)
        records = self.finish_turn(events)
        self.assertFalse(caller.is_alive())
        self.assertFalse(stopper.is_alive())
        self.assertEqual(cancellations, [True])
        self.assertEqual(records[-1]["status"], "cancelled")
        [result] = [record for record in records if record["type"] == "tool_result"]
        self.assertEqual((result["call_id"], result["outcome"], result["result"]), (CALL["call_id"], "uncertain", None))
        self.assertNotIn("admission_seal", [record["type"] for record in records])

    def test_admission_is_closed_after_bridge_stop_before_native_termination(self):
        before_termination, finish_termination = threading.Event(), threading.Event()
        terminate = procs.terminate
        turns, events = self.start_waiting_native()
        authority = turns._running[self.cid].invocation_server.authority
        binding = binding_for(authority.scope, CALL["call_id"])

        def gate_termination(proc):
            before_termination.set()
            if not finish_termination.wait(5):
                raise TimeoutError("fixture did not release termination")
            terminate(proc)

        with patch("packages.agent.runner.procs.terminate", new=gate_termination):
            stopper = threading.Thread(target=turns.cancel, args=(self.cid,))
            stopper.start()
            try:
                self.assertTrue(before_termination.wait(5))
                with self.assertRaisesRegex(ChannelError, "admission_closed"):
                    authority.invoke(binding, CALL["name"], CALL["arguments"])
            finally:
                finish_termination.set()
                stopper.join(6)
        self.assertFalse(stopper.is_alive())
        records = self.finish_turn(events)
        self.assertEqual(records[-1]["status"], "cancelled")
        self.assertNotIn("tool_call", [record["type"] for record in records])
        self.assertEqual(admission_seal_for(records, 1)["admitted"], [])

    def test_bridge_preparation_cannot_admit_a_tool_before_native_launch(self):
        runtime = self.runtime(invoke=True)
        launch = runtime.launch

        def try_early(model, effort, native, context):
            env = context.native_services.invocation_env
            client = Client(env[ADDRESS_ENV], env[TOKEN_ENV], json.loads(env[SCOPE_ENV]))
            with self.assertRaises(ChannelError):
                client.begin(CALL["name"], CALL["arguments"], "early").wait()
            return launch(model, effort, native, context)

        runtime.launch = try_early
        records = self.run_turn(runtime)
        self.assertEqual(records[-1]["status"], "completed")
        self.assertEqual([record["call_id"] for record in records if record["type"] == "tool_call"], [CALL["call_id"]])
        self.assertLess(next(record["seq"] for record in records if record["type"] == "launch"),
                        next(record["seq"] for record in records if record["type"] == "tool_call"))

    def test_spawn_guard_is_held_through_durable_launch_acknowledgment(self):
        runtime = self.runtime(invoke=True)
        turns = Turns(self.store, str(ROOT), lambda _: runtime)
        entered, release = threading.Event(), threading.Event()
        append = self.store.append

        def wait_before_launch_ack(cid, turn, kind, **fields):
            if kind == "launch":
                entered.set()
                if not release.wait(5):
                    raise TimeoutError("fixture did not release launch")
            return append(cid, turn, kind, **fields)

        with patch.object(self.store, "append", side_effect=wait_before_launch_ack):
            events = turns.start(self.cid, "synthetic question")
            try:
                self.assertTrue(entered.wait(5))
                guard = turns._running[self.cid].guard
                acquired = guard.acquire(blocking=False)
                if acquired:
                    guard.release()
                self.assertFalse(acquired)
                self.assertEqual([record["type"] for record in self.store.records(self.cid)], ["user"])
            finally:
                release.set()
            records = self.finish_turn(events)
        self.assertEqual(records[-1]["status"], "completed")
        self.assertIsNotNone(admission_seal_for(records, 1))

    def test_receipt_cannot_omit_a_durable_begin(self):
        seal = Authority.seal

        def omit_admission(authority, timeout):
            return {**seal(authority, timeout), "admitted": []}

        with patch.object(Authority, "seal", new=omit_admission):
            records = self.run_turn(self.runtime(invoke=True))
        self.assertIn("tool_result", [record["type"] for record in records])
        self.assertNotIn("admission_seal", [record["type"] for record in records])

    def test_begin_written_before_failed_ack_is_settled_as_uncertain(self):
        append = self.store.append

        def fail_after_begin(cid, turn, kind, **fields):
            record = append(cid, turn, kind, **fields)
            if kind == "tool_call":
                raise OSError("synthetic begin acknowledgment failure")
            return record

        with patch.object(self.store, "append", side_effect=fail_after_begin):
            records = self.run_turn(self.runtime(invoke=True))
        [call] = [record for record in records if record["type"] == "tool_call"]
        [result] = [record for record in records if record["type"] == "tool_result"]
        self.assertEqual((result["call_id"], result["outcome"], result["result"]),
                         (call["call_id"], "uncertain", None))
        self.assertEqual(result["invocation"]["execution_id"], call["invocation"]["execution_id"])
        self.assertEqual((call["name"], call["arguments"]), (CALL["name"], CALL["arguments"]))
        self.assertEqual((result["invocation"]["name"], result["invocation"]["arguments"]),
                         (call["name"], call["arguments"]))
        self.assertNotIn("admission_seal", [record["type"] for record in records])

    def test_legacy_and_managed_launches_do_not_claim_bridge_evidence(self):
        managed = SimpleNamespace(run=lambda *_: Final(False, "runtime_failed"))
        for runtime in (self.runtime(bridge=False), managed):
            with self.subTest(managed=runtime is managed):
                self.cid = self.store.create("synthetic-native", "synthetic-model", "high")["id"]
                records = self.run_turn(runtime)
                launch = next(record for record in records if record["type"] == "launch")
                self.assertNotIn("native_pair", launch)
                self.assertNotIn("invocation_scope", launch)
                self.assertNotIn("admission_seal", [record["type"] for record in records])
                self.assertNotIn("pre_launch", records[-1])

    def test_pre_launch_requires_affirmative_no_entry_before_effect_capable_preparation(self):
        missing = self.runtime()
        missing.executable = str(self.store.root / "absent")
        user, end = self.run_turn(missing)
        self.assertEqual((user["type"], end["error_code"]), ("user", "runtime_not_installed"))
        self.assertIs(end["pre_launch"], True)
        self.assertTrue(end["history_evidence"]["complete"])
        self.assertEqual(end["history_evidence"]["private_segments"], [])
        snapshot = self.store.snapshot(self.cid, **PAIR, runtime="synthetic-native", through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual([record["type"] for record in snapshot.public_history], ["user", "turn_end"])

        def refuse_after_entry(*_):
            raise NativeHistoryUnavailable()

        self.cid = self.store.create("synthetic-native", "synthetic-model", "high")["id"]
        entered = self.runtime()
        entered.launch = refuse_after_entry
        records = self.run_turn(entered)
        self.assertEqual([record["type"] for record in records], ["user", "end"])
        self.assertEqual(records[-1]["error_code"], "session_unavailable")
        self.assertNotIn("pre_launch", records[-1])

    def test_restart_before_seal_can_only_close_the_open_turn(self):
        self.store.append(self.cid, 1, "user", text="synthetic question", next_actor="agent")
        scope = {"conversation_id": self.cid, "turn": 1, "launch_id": "saved-launch"}
        self.store.append(self.cid, 1, "launch", launch_id=scope["launch_id"],
                          invocation_scope=scope, native_pair=PAIR)
        recover(self.store)
        records = self.store.records(self.cid)
        self.assertEqual([record["type"] for record in records], ["user", "launch", "end"])
        self.assertEqual(records[-1]["status"], "interrupted")
        self.assertNotIn("pre_launch", records[-1])
        self.assertNotIn("recovered", records[-1])

    def test_restart_after_an_orphan_seal_marks_the_recovery_end(self):
        self.store.append(self.cid, 1, "user", text="synthetic question", next_actor="agent")
        scope = {"conversation_id": self.cid, "turn": 1, "launch_id": "saved-launch"}
        launch = self.store.append(self.cid, 1, "launch", launch_id=scope["launch_id"],
                                   invocation_scope=scope, native_pair=PAIR)
        self.store.append(self.cid, 1, "admission_seal", launch_id=scope["launch_id"],
                          seal={"version": 1, "scope": scope, "drained": True, "admitted": [],
                                "through_seq": launch["seq"]})
        recover(self.store)
        records = self.store.records(self.cid)
        self.assertEqual([record["type"] for record in records], ["user", "launch", "admission_seal", "end"])
        self.assertEqual(records[-1]["status"], "interrupted")
        self.assertIs(records[-1]["recovered"], True)
        self.assertIsNone(admission_seal_for(records, 1))
