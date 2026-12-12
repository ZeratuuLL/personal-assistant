"""Runner-owned native invocation facts, barriers and settlement with real utilities."""
import json
from pathlib import Path
import sys
import threading
from unittest.mock import patch

from packages.agent.context import build_context
from packages.agent.runner import Turns, _InvocationLedger, _Turn, recover
from packages.agent.runtimes.base import Final, Launch, Text
from packages.agent.store import Store
from packages.domain_api import invoke
from packages.domain_api.invocation_channel import (
    ADDRESS_ENV, TOKEN_ENV, SCOPE_ENV, Authority, ChannelError, Client, binding_for, execution_id,
)
from packages.domain_api.tests.test_dispatch import DispatchCase
from packages.domain_api.tests.test_invocation_channel import Background

ARGS = {"operation": "write", "stdout_text": '{"facts":[1,2]}'}


class NativeAuthorityTests(DispatchCase):
    def setUp(self):
        super().setUp()
        self.store = Store(self.scratch / "agent")
        self.cid = self.store.create("synthetic-native", "synthetic-model", "medium")["id"]
        self.turn = _Turn(self.cid, 1)
        self.turn.meta = self.store.meta(self.cid)
        self.store.append(self.cid, 1, "user", text="synthetic input", next_actor="agent")
        self.turns = Turns(self.store, str(self.root), lambda _: None)
        self.registry = invoke.Registry(definitions=self.definitions, root=self.root)
        self.env = self.turns._open_invocations(self.turn, registry=self.registry)
        self.channel = self.turn.invocation_server
        self.addCleanup(self.channel.close)
        self.client = Client(self.env[ADDRESS_ENV], self.env[TOKEN_ENV], json.loads(self.env[SCOPE_ENV]))

    def call(self, call_id="host-call", arguments=None):
        return self.client.begin("probe_write", ARGS if arguments is None else arguments, call_id).wait()

    def test_begin_and_result_are_durable_before_effect_and_delivery(self):
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        append = self.store.append

        def gated(cid, turn, kind, **fields):
            result = append(cid, turn, kind, **fields)
            if kind == "tool_call":
                self.assertEqual(self.launches(), [])
            if kind == "tool_result":
                self.assertEqual(len(self.launches()), 1)
                entered.set()
                self.assertTrue(release.wait(5))
            return result

        with patch.object(self.store, "append", side_effect=gated):
            work = Background(self.call)
            self.assertTrue(entered.wait(5))
            self.assertFalse(work.ended.is_set(), "native client cannot receive an unacknowledged result")
            durable = Store(self.store.root).records(self.cid)
            self.assertEqual([r["type"] for r in durable], ["user", "tool_call", "child", "tool_result"])
            self.assertEqual(durable[-1]["invocation"]["result"], durable[-1]["result"])
            release.set()
            self.assertEqual(work.result(), durable[-1]["result"])
        public = build_context(durable)
        self.assertEqual([r["type"] for r in public], ["user", "tool_call", "tool_result"])
        self.assertNotIn("invocation", json.dumps(public))
        self.assertNotIn(self.env[TOKEN_ENV], json.dumps(durable))

    def test_duplicate_distinct_and_conflicting_calls(self):
        result = self.call()
        self.assertEqual(self.call(), result)
        self.assertEqual(len(self.launches()), 1)
        with self.assertRaises(ChannelError):
            self.call(arguments={**ARGS, "stdout_text": "changed"})
        self.call("second-host-call")
        self.assertEqual(len(self.launches()), 2)
        self.assertEqual(len([r for r in self.store.records(self.cid) if r["type"] == "tool_call"]), 2)

    def test_failed_begin_ack_and_missing_child_identity_cannot_execute(self):
        with patch.object(self.store, "append", side_effect=OSError("synthetic failed ack")):
            with self.assertRaises(ChannelError):
                self.call("no-ack")
        self.assertEqual(self.launches(), [])
        with patch("packages.agent.runner.procs.identity", return_value=None):
            result = self.call("no-owner")
        self.assertEqual(result["status"], "error")
        self.assertEqual(self.launches(), [])

    def test_orphan_begin_and_restart_are_uncertain_without_replay(self):
        binding = binding_for(self.client.scope, "orphan")
        record = {"version": 1, "execution_id": execution_id(binding), "binding": binding,
                  "name": "probe_write", "arguments": ARGS, "phase": "begin"}
        ledger = _InvocationLedger(self.store, self.turn)
        ledger.commit(record)
        self.assertTrue(self.call("orphan")["uncertain"])
        self.assertEqual(self.launches(), [])
        saved = self.store.records(self.cid)
        self.assertEqual(saved[-2]["invocation"], record)
        self.assertNotIn("identity_origin", saved[-2]["invocation"])
        self.assertEqual(saved[-1]["outcome"], "uncertain")
        terminal = ledger.lookup(record["execution_id"])
        self.assertEqual((terminal["phase"], terminal["identity_origin"]), ("result", "native"))
        self.assertIsNone(self.channel.authority.seal(1), "a recovered orphan cannot certify admission")

    def test_recovery_retains_durable_stop_and_orphan_identity(self):
        binding = binding_for(self.client.scope, "orphan")
        record = {"version": 1, "execution_id": execution_id(binding), "binding": binding,
                  "name": "probe_write", "arguments": ARGS, "phase": "begin"}
        _InvocationLedger(self.store, self.turn).commit(record)
        self.store.append(self.cid, 1, "stop", status="cancelled")
        recover(Store(self.store.root))
        saved = self.store.records(self.cid)
        self.assertEqual(saved[-1]["status"], "cancelled")
        self.assertNotIn("reply", saved[-1])
        recovered = _InvocationLedger(Store(self.store.root), self.turn)
        authority = Authority(scope=self.client.scope, ledger=recovered, registry=self.registry)
        answer = authority.invoke(binding, "probe_write", ARGS)
        self.assertEqual(answer, {"result": None, "outcome": "uncertain"})
        self.assertEqual(self.launches(), [])
        self.assertEqual(len([r for r in saved if r["type"] == "tool_result"]), 1)

    def test_stop_before_dispatch_refuses_without_effect(self):
        self.turn.stop = "cancelled"
        self.turn.cancel.cancel()
        with self.assertRaises(ChannelError):
            self.call()
        self.assertEqual(self.launches(), [])
        self.assertEqual([r["type"] for r in self.store.records(self.cid)], ["user"])

    def test_stop_before_delivery_keeps_exact_result(self):
        reached, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        original = self.channel.authority.ledger.commit

        def delayed(record):
            if record["phase"] == "result":
                reached.set()
                self.assertTrue(release.wait(5))
            original(record)

        with patch.object(self.channel.authority.ledger, "commit", side_effect=delayed):
            work = Background(self.call)
            self.assertTrue(reached.wait(5))
            self.turn.stop = "cancelled"
            self.turn.cancel.cancel()
            self.turn.driver_done = True
            release.set()
            result = work.result()
        saved = self.store.records(self.cid)
        self.assertEqual(saved[-1]["result"], result)
        self.assertEqual(saved[-1]["outcome"], "completed")
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.turn.pending, set())

    def test_loader_full_text_is_recorded_and_duplicate_does_not_read_again(self):
        first = self.client.begin("expand_skill_details", {"name": "weather"}, "loader").wait()
        self.assertIsInstance(first, str)
        with patch("packages.domain_api.invoke.expand_skill_details", side_effect=AssertionError("replayed")):
            self.assertEqual(self.client.begin("expand_skill_details", {"name": "weather"}, "loader").wait(), first)
        saved = self.store.records(self.cid)
        self.assertEqual(saved[-1]["result"], first)
        self.assertEqual(self.launches(), [])

    def native_runner(self):
        registry = self.registry
        root = str(Path(__file__).resolve().parents[3])

        class Runtime:
            executable, name = sys.executable, "synthetic-native"

            def launch(self, model, effort, native, context):
                return Launch(["-c", '''
import json, sys
from packages.domain_api.invocation_channel import Client
request = json.loads(sys.stdin.read())
print(json.dumps({"text": "provisional"}), flush=True)
result = Client.from_environment().begin("probe_write", request, "native-call").wait()
print(json.dumps({"text": "finished"}), flush=True)
print(json.dumps({"ok": True}), flush=True)
'''])

            def parse(self, line):
                item = json.loads(line)
                return [Text(item["text"])] if "text" in item else [Final(item["ok"])]

            def exit_error(self, *_):
                return "runtime_failed"

        class OwnedTurns(Turns):
            def _open_invocations(self, turn, **options):
                return super()._open_invocations(turn, registry=registry)

        turns = OwnedTurns(self.store, root, lambda _: Runtime())
        self.addCleanup(turns.shutdown)
        cid = self.store.create("synthetic-native", "synthetic-model", "medium")["id"]
        return turns, cid

    def finish(self, stream):
        events = []
        while (event := stream.get(timeout=10)) is not None:
            events.append(event)
        return events

    def test_native_completed_reply_and_public_exchange_survive_channel_cleanup(self):
        turns, cid = self.native_runner()
        events = self.finish(turns.start(cid, json.dumps(ARGS)))
        self.assertEqual(events[-1][0], "turn_completed")
        records = self.store.records(cid)
        self.assertEqual(records[-1]["reply"], "provisionalfinished")
        history = build_context(records)
        self.assertEqual([r["type"] for r in history],
                         ["user", "tool_call", "tool_result", "assistant", "turn_end"])
        self.assertEqual(history[1]["arguments"], ARGS)
        self.assertEqual(history[2]["result"]["data"], {"facts": [1, 2]})
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(turns._running, {})

    def test_runner_stop_after_effect_before_delivery_keeps_result_and_no_reply(self):
        turns, cid = self.native_runner()
        reached, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        commit = _InvocationLedger.commit

        def gated(ledger, record):
            if record["phase"] == "result":
                reached.set()
                self.assertTrue(release.wait(5))
            return commit(ledger, record)

        with patch.object(_InvocationLedger, "commit", new=gated):
            stream = turns.start(cid, json.dumps(ARGS))
            self.assertTrue(reached.wait(5))
            self.assertEqual(len(self.launches()), 1)
            stopped = Background(lambda: turns.cancel(cid))
            # A stop must be durably recorded before its caller waits for settlement.
            for _ in range(100):
                if any(r["type"] == "stop" for r in self.store.records(cid)):
                    break
                threading.Event().wait(.01)
            self.assertTrue(any(r["type"] == "stop" for r in self.store.records(cid)))
            self.assertFalse(stopped.ended.is_set())
            release.set()
            self.assertTrue(stopped.result())
            events = self.finish(stream)
        self.assertEqual(events[-1][0], "turn_cancelled")
        saved = self.store.records(cid)
        self.assertNotIn("reply", saved[-1])
        results = [r for r in saved if r["type"] == "tool_result"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["outcome"], "completed")
        self.assertEqual(results[0]["result"]["data"], {"facts": [1, 2]})
        recovered = Store(self.store.root)
        recover(recovered)
        history = build_context(recovered.records(cid))
        self.assertEqual([r["type"] for r in history], ["user", "tool_call", "tool_result", "turn_end"])
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(recovered.records(cid), saved)

    def test_stream_interruption_drains_active_write_and_retains_uncertainty(self):
        turns, cid = self.native_runner()
        stream = turns.start(cid, json.dumps({"operation": "slow_write", "seconds": 60}))
        for _ in range(300):
            if self.launches():
                break
            threading.Event().wait(.01)
        self.assertEqual(len(self.launches()), 1)
        self.assertTrue(turns.interrupt(cid))
        self.assertFalse(any(name == "turn_completed" for name, _ in self.finish(stream)))
        saved = self.store.records(cid)
        self.assertEqual(saved[-1]["status"], "interrupted")
        self.assertNotIn("reply", saved[-1])
        results = [r for r in saved if r["type"] == "tool_result"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["outcome"], "uncertain")
        self.assertTrue(results[0]["result"]["uncertain"])
        for record in saved:
            if record["type"] == "child":
                from packages.agent import procs
                self.assertFalse(procs.owned(record["child"]))
        self.assertEqual([r["type"] for r in build_context(Store(self.store.root).records(cid))],
                         ["user", "tool_call", "tool_result", "turn_end"])

    def test_failed_result_ack_settles_as_uncertain_with_private_dedupe(self):
        turns, cid = self.native_runner()
        append = self.store.append
        failed = []

        def fail_once(cid, turn, kind, **fields):
            if kind == "tool_result" and not failed:
                failed.append(True)
                raise OSError("synthetic result acknowledgment failure")
            return append(cid, turn, kind, **fields)

        with patch.object(self.store, "append", side_effect=fail_once):
            events = self.finish(turns.start(cid, json.dumps(ARGS)))
        self.assertEqual(events[-1][0], "turn_failed")
        saved = self.store.records(cid)
        results = [r for r in saved if r["type"] == "tool_result"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["outcome"], "uncertain")
        self.assertEqual(results[0]["invocation"]["phase"], "result")
        self.assertEqual(results[0]["invocation"]["outcome"], "uncertain")
        self.assertNotIn("reply", saved[-1])
        self.assertEqual(len(self.launches()), 1)

    def test_snapshot_keeps_current_exchange_separate_and_capture_cannot_claim_ack(self):
        before = self.turns._native_snapshot(self.turn, provider="synthetic-provider", wire_format="synthetic-wire")
        self.assertTrue(before.complete)  # No previous turns, not proof of current consumption.
        self.assertEqual(before.public_history, [])
        self.assertEqual(before.current_exchange, [{"turn": 1, "type": "user", "text": "synthetic input"}])
        self.call()
        response = {"anchor": 1, "public": [], "output": [{"opaque": "synthetic signed block"}]}
        seq = self.turns._append_native_segment(
            self.turn, provider="synthetic-provider", wire_format="synthetic-wire", source_id="capture-1",
            compatible_runtimes=("synthetic-native",), required_runtimes=("synthetic-native",),
            response=response, complete=False)
        after = self.turns._native_snapshot(self.turn, provider="synthetic-provider", wire_format="synthetic-wire")
        self.assertEqual(after.sequence, seq)
        self.assertNotEqual(before.digest, after.digest)
        self.assertEqual(len(before.current_exchange), 1)
        self.assertEqual([r["type"] for r in after.current_exchange], ["user", "tool_call", "tool_result"])
        self.assertEqual(after.private_segments, [])
        self.assertEqual(after.source_private_segments[-1]["segment"]["response"], response)
        self.assertEqual(self.store.meta(self.cid)["native"], {})
        self.turn.driver_done = True
        from packages.agent.context import NativeHistoryUnavailable
        with self.assertRaises(NativeHistoryUnavailable):
            self.turns._native_snapshot(self.turn, provider="synthetic-provider", wire_format="synthetic-wire")

    def test_native_settlement_evidence_is_incomplete_until_authoritative_capture(self):
        turns, cid = self.native_runner()
        self.finish(turns.start(cid, json.dumps(ARGS)))
        records = self.store.records(cid)
        evidence = records[-1]["history_evidence"]
        self.assertFalse(evidence["complete"])
        self.assertEqual([r["seq"] for r in records if r["type"] in ("user", "launch", "tool_call", "tool_result", "native_tool_start", "end")],
                         [r["seq"] for r in evidence["source_records"]])
        snapshot = self.store.snapshot(cid, provider="synthetic-provider", runtime="synthetic-native",
                                       wire_format="synthetic-wire", through_turn=1)
        self.assertFalse(snapshot.complete)
        self.assertEqual(len([r for r in snapshot.public_history if r["type"] == "tool_result"]), 1)

    def test_result_written_before_ack_failure_is_not_replaced_with_uncertainty(self):
        turns, cid = self.native_runner()
        append = self.store.append
        failed = []

        def fail_after_write(cid, turn, kind, **fields):
            saved = append(cid, turn, kind, **fields)
            if kind == "tool_result" and not failed:
                failed.append(True)
                raise OSError("synthetic acknowledgment lost after write")
            return saved

        with patch.object(self.store, "append", side_effect=fail_after_write):
            events = self.finish(turns.start(cid, json.dumps(ARGS)))
        self.assertEqual(events[-1][0], "turn_failed")
        results = [r for r in self.store.records(cid) if r["type"] == "tool_result"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["outcome"], "completed")
        self.assertEqual(results[0]["result"]["data"], {"facts": [1, 2]})
        self.assertEqual(len(self.launches()), 1)

    def test_stop_inspection_sees_admitted_result_and_capture_fence_without_admission(self):
        from packages.agent.context import NativeHistoryUnavailable
        services = self.turns._native_services(self.turn, self.env)
        reached, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        original = self.channel.authority.ledger.commit
        def delayed(record):
            if record["phase"] == "result":
                reached.set()
                self.assertTrue(release.wait(5))
            original(record)
        target = {"provider": "synthetic-provider", "wire_format": "synthetic-wire"}
        with patch.object(self.channel.authority.ledger, "commit", side_effect=delayed):
            work = Background(self.call)
            self.assertTrue(reached.wait(5))
            self.turn.stop = "cancelled"
            self.turn.cancel.cancel()
            self.turn.driver_done = True
            with self.assertRaises(NativeHistoryUnavailable):
                services.refresh_snapshot(**target)
            with self.assertRaises(ChannelError):
                self.call("after-stop")
            release.set()
            result = work.result()
        before = self.store.records(self.cid)
        snapshot = services.inspect_snapshot(**target)
        self.assertEqual(self.store.records(self.cid), before, "inspection is read-only")
        self.assertEqual(snapshot.current_exchange[-1]["result"], result)
        seq = services.append_segment(**target, source_id="drained-capture",
            compatible_runtimes=("synthetic-native",), required_runtimes=("synthetic-native",),
            response={"anchor": 1, "public": [], "output": []}, complete=False)
        with self.assertRaises(NativeHistoryUnavailable):
            services.finish_capture(source_id="stale", complete=False, segment_sequences=(seq,),
                                    through_seq=snapshot.sequence)
        latest = services.inspect_snapshot(**target)
        self.assertEqual(latest.sequence, seq)
        self.assertNotEqual(snapshot.digest, latest.digest)
        services.finish_capture(source_id="drained", complete=False, segment_sequences=(seq,), through_seq=seq)
        self.turn.native_service_key = None
        callbacks = [lambda: services.inspect_snapshot(**target), lambda: services.refresh_snapshot(**target),
            lambda: services.append_segment(**target, source_id="late", compatible_runtimes=(),
                required_runtimes=(), response={}, complete=False),
            lambda: services.import_public_history(target_turn=1, source_id="late", entries=(),
                capture_sequences=(), through_seq=seq),
            lambda: services.attest_history(target_turn=1, source_id="late", complete=False, segment_sequences=()),
            lambda: services.finish_capture(source_id="late", complete=False, segment_sequences=(), through_seq=seq)]
        saved = self.store.records(self.cid)
        for callback in callbacks:
            with self.assertRaises(NativeHistoryUnavailable):
                callback()
        self.assertEqual(self.store.records(self.cid), saved)
        self.assertEqual(len(self.launches()), 1)
