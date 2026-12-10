"""Prospective runner evidence exercised against real native settlement."""
import json
import shutil
import sys
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from packages.agent.context import NativeHistoryUnavailable, admission_seal_for
from packages.agent.runner import Turns, recover
from packages.agent.runtimes.base import Final, Launch, NativeCapture
from packages.agent.store import Store
from packages.domain_api.invocation_channel import SCOPE_ENV, Authority, binding_for, execution_id

ROOT = Path(__file__).resolve().parents[3]
PAIR = {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
CALL = {"type": "tool_call", "call_id": "lookup", "name": "expand_skill_details", "arguments": {"name": "weather"}}
CALL_SCRIPT = """from packages.domain_api.invocation_channel import Client
Client.from_environment().begin('expand_skill_details', {'name': 'weather'}, 'lookup').wait()
print('final')
"""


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
        events = turns.start(self.cid, "synthetic question")
        while events.get(timeout=10) is not None:
            pass
        return self.store.records(self.cid)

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
