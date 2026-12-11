"""Codex partial imports from actual stored receipts, streams and settlement."""
import base64
import copy
import json
from pathlib import Path
import shutil
import unittest
import uuid
from unittest.mock import patch

from packages.agent.context import (
    build_history_snapshot, history_digest, history_evidence, history_import_fields,
    public_entry, public_history,
)
from packages.agent.runtimes import codex_partial as codec
from packages.agent.api.wire import result_text
from packages.agent.runtimes.base import NativeCapture, NativeServices
from packages.agent.store import Store, messages
from packages.agent.tests import test_codex_admitted_request as admitted_fixtures
from packages.agent.tests import test_codex_journal as journal_fixtures
from packages.agent.tests.test_codex_journal import OPAQUE, call
from packages.agent.tests.test_codex_partial import created, encode, reasoning_events, text_events
from packages.domain_api.invocation_channel import binding_for, execution_id

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "codex-partial-reader-tests"
TARGET = {"provider": "openai", "runtime": "codex-local", "wire_format": "openai-native-v1"}


def ref(record):
    return {"seq": record["seq"], "digest": history_digest(record)}


class CodexPartialHistoryTests(unittest.TestCase):
    def fixture(self, *, later=False, summary=False, completed_reasoning=False, refusal=False, shown=None,
                status="cancelled", required_foreign=False):
        case = journal_fixtures.CodexJournalTests()
        case.root = ROOT / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, case.root, ignore_errors=True)
        case.store = Store(case.root)
        case.cid = case.store.create("codex-local", "model", "high")["id"]
        case.turn, case.user, case.origin = 1, "Synthetic user", "http://127.0.0.1:12345/v1"
        case.scope = {"conversation_id": case.cid, "turn": 1, "launch_id": "launch-1"}
        case.store.append(case.cid, 1, "user", text=case.user)
        case.store.append(case.cid, 1, "launch", runtime="codex-local", model="model", launch_id="launch-1",
                          native_pair={"provider": "openai", "wire_format": "openai-native-v1"},
                          invocation_scope=case.scope)
        case.finishes = []
        append_segment = case.append_segment
        def append(fields):
            if required_foreign and fields["complete"]:
                fields["required_runtimes"] = ("codex-local", "anthropic-api")
            return append_segment(**fields)
        case.append_segment = lambda **fields: append(fields)
        case.services = NativeServices(invocation_env={"PA_INVOCATION_ADDRESS": "127.0.0.1:1",
            "PA_INVOCATION_TOKEN": "synthetic-channel", "PA_INVOCATION_SCOPE": json.dumps(case.scope)}, refresh_snapshot=case.snapshot,
            inspect_snapshot=case.snapshot, append_segment=case.append_segment,
            import_public_history=lambda **k: None, attest_history=lambda **k: None,
            finish_capture=lambda **k: case.finishes.append(k))
        helper = admitted_fixtures.AdmittedRequestTests()
        helper.case = case
        journal = helper.first()
        _, generation = helper.receipt(journal)
        entries = [{"type": "user", "text": case.user}]
        if later:
            item = call(identity="actual-call")
            helper.linked_capture(journal, generation, [OPAQUE, item])
            arguments = json.loads(item["arguments"])
            binding = binding_for(case.scope, item["call_id"])
            invocation = {"version": 1, "phase": "begin", "binding": binding,
                          "execution_id": execution_id(binding), "name": item["name"], "arguments": arguments}
            public_call = {"type": "tool_call", "call_id": item["call_id"], "name": item["name"], "arguments": arguments}
            result = {"type": "tool_result", "call_id": item["call_id"], "result": {"value": 1}, "outcome": "uncertain"}
            case.store.append(case.cid, 1, "tool_call", **{k: v for k, v in public_call.items() if k != "type"}, invocation=invocation)
            case.store.append(case.cid, 1, "tool_result", **{k: v for k, v in result.items() if k != "type"},
                              invocation={**invocation, "phase": "result", "result": result["result"], "outcome": "uncertain"})
            entries.extend([public_call, result])
            native = case.native(journal)
            next(i for i in native["input"] if i.get("type") == "function_call_output")["output"] = result_text(result)
            journal.assemble(native)
            _, generation = helper.receipt(journal, 2)
        receipt = case.store.records(case.cid)[-1]
        stop = case.store.append(case.cid, 1, "stop", status=status)
        events = [created()]
        if summary or completed_reasoning:
            events += reasoning_events(summary="Observed summary", done=completed_reasoning)
        if not summary or completed_reasoning:
            events += text_events(index=1 if completed_reasoning else 0, text="c1", refusal=refusal)
        raw = encode(events)
        source = codec.make_observation(generation=generation, raw=raw, request_admission=ref(receipt),
            closure={"reason": "stop", "stop": ref(stop), "http_status": 200, "admission_closed": True,
                     "handler_ended": True, "admitted_request_count": generation["ordinal"]})
        original = NativeCapture.from_dict(receipt["capture"])
        capture = NativeCapture(model=original.model, provider="openai", wire_format="openai-native-v1",
            projected_prefix=original.projected_prefix, source_response=source, account_binding=original.account_binding,
            context_updates=original.context_updates, context_bindings=original.context_bindings)
        sequence = case.append_segment(provider="openai", wire_format="openai-native-v1",
            source_id=receipt["segment"]["source_id"].replace("codex-request-v1:", "codex-partial-v1:", 1),
            compatible_runtimes=("codex-local",), required_runtimes=(), complete=False, capture=capture,
            response={"anchor": sum(e["type"] != "assistant" for e in entries),
                      "public": source["observation"]["public"], "output": []})
        case.store.append(case.cid, 1, "native_text_witness", version=1, launch_id="launch-1", scope=case.scope,
                          chunks=source["observation"]["assistant_chunks"] if shown is None else shown, through_seq=sequence)
        records = case.store.records(case.cid)
        admitted = [r["invocation"]["execution_id"] for r in records if r["type"] == "tool_call"]
        case.store.append(case.cid, 1, "admission_seal", launch_id="launch-1",
            seal={"version": 1, "scope": case.scope, "drained": True, "admitted": sorted(admitted), "through_seq": records[-1]["seq"]})
        records = case.store.records(case.cid)
        sequences = tuple(r["seq"] for r in records if r["type"] == "private_segment")
        end = {"seq": records[-1]["seq"] + 1, "turn": 1, "type": "end", "status": status}
        evidence = history_evidence([*records, end], turn=1, source_id="closed-codex", complete=False,
                                    segment_sequences=sequences)
        case.store.append(case.cid, 1, "end", status=status, history_evidence=evidence)
        case.store.append(case.cid, 2, "user", text="Continue")
        entries.extend([*source["observation"]["public"], {"type": "turn_end", "status": status}])
        return case, entries, sequences, sequence

    def reconcile(self, case, entries, sequences):
        records = case.store.records(case.cid)
        case.store.import_public_history(case.cid, target_turn=1, source_id="validated-codex", entries=entries,
            capture_sequences=sequences, through_seq=records[-1]["seq"])
        self.assertFalse(case.store.snapshot(case.cid, **TARGET, through_turn=1).complete)
        evidence = history_evidence(case.store.records(case.cid), turn=1, source_id="reconciled-codex", complete=True,
                                    segment_sequences=sequences)
        case.store.attest_history(case.cid, 1, evidence, supersedes=next(r["seq"] for r in records if r["type"] == "end"))
        return Store(case.root).snapshot(case.cid, **TARGET, through_turn=1)

    def test_first_partial_answer_imports_once_without_saved_reply_or_replay(self):
        case, entries, sequences, _ = self.fixture(shown=["c"])
        original = case.store.records(case.cid)
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("replay")):
            snapshot = self.reconcile(case, entries, sequences)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.public_history, [{"turn": 1, **e} for e in entries])
        self.assertEqual(snapshot.private_segments, [])
        self.assertEqual(case.store.records(case.cid)[:len(original)], original)
        self.assertEqual([m["role"] for m in messages(case.store.records(case.cid))], ["user", "user"])
        self.assertNotIn("reply", next(r for r in original if r["type"] == "end"))

    def test_summary_and_completed_reasoning_remain_distinct_source_evidence(self):
        for completed in (False, True):
            with self.subTest(completed=completed):
                case, entries, sequences, sequence = self.fixture(summary=True, completed_reasoning=completed, status="interrupted")
                snapshot = self.reconcile(case, entries, sequences)
                self.assertTrue(snapshot.complete, snapshot.issues)
                observation = next(e for e in snapshot.public_history if e["type"] == "assistant_observation")
                self.assertEqual(observation, {"turn": 1, "type": "assistant_observation", "kind": "reasoning_summary",
                                               "text": "Observed summary", "status": "interrupted"})
                source = next(r for r in snapshot.source_private_segments if r["seq"] == sequence)
                parsed = source["capture"]["source_response"]["observation"]
                self.assertEqual(len(parsed["completed_reasoning"]), int(completed))
                self.assertEqual(source["segment"]["response"]["output"], [])
                self.assertEqual(snapshot.private_segments, [])

    def test_later_generation_preserves_required_opaque_and_uncertain_actual_result(self):
        case, entries, sequences, _ = self.fixture(later=True, required_foreign=True)
        snapshot = self.reconcile(case, entries, sequences)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.private_segments[0]["response"]["output"][0], OPAQUE)
        self.assertEqual([e for e in snapshot.public_history if e["type"] == "tool_result"],
                         [{"turn": 1, **next(e for e in entries if e["type"] == "tool_result")}])
        foreign = case.store.snapshot(case.cid, provider="anthropic", runtime="anthropic-api", wire_format="messages-v1", through_turn=1)
        self.assertFalse(foreign.complete)
        self.assertTrue(any("incompatible_private_material" in issue for issue in foreign.issues))

    def test_refusal_is_observed_text_without_success_or_saved_assistant(self):
        case, entries, sequences, _ = self.fixture(refusal=True)
        snapshot = self.reconcile(case, entries, sequences)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(entries[-2], {"type": "assistant", "text": "c1"})
        self.assertEqual(entries[-1], {"type": "turn_end", "status": "cancelled"})

    def test_closed_observation_cannot_be_injected_via_ordinary_history(self):
        value = {"type": "assistant_observation", "kind": "reasoning_summary", "text": "observed", "status": "interrupted"}
        self.assertEqual(public_entry(value), value)
        for key, changed in (("kind", "reasoning"), ("status", "completed"), ("text", 1), ("private", "opaque")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                public_entry({**value, key: changed})
        with self.assertRaises(ValueError):
            public_history([{"seq": 1, "turn": 1, "type": "user", "text": "u"},
                {"seq": 2, "turn": 1, "type": "end", "status": "completed", "reply": "", "history": [value]}])

    def test_changed_bytes_generation_scope_stop_witness_or_finalization_refuse(self):
        for defect in ("bytes", "public", "scope", "origin", "account", "prefix", "anchor", "stop", "witness", "drain", "recovered", "extra_receipt"):
            case, entries, sequences, sequence = self.fixture()
            records = case.store.records(case.cid)
            partial = next(r for r in records if r["seq"] == sequence)
            source = partial["capture"]["source_response"]
            if defect == "bytes":
                source["fragment"]["data"] = base64.b64encode(b"invalid").decode()
            elif defect == "public":
                partial["segment"]["response"]["public"][0]["text"] = "invented"
            elif defect == "scope":
                source["generation"]["scope"]["conversation_id"] = "other"
            elif defect == "origin":
                source["generation"]["origin_digest"] = "0" * 64
            elif defect == "account":
                partial["capture"]["account_binding"] = None
            elif defect == "prefix":
                partial["capture"]["projected_prefix"]["instructions"] = "other"
            elif defect == "anchor":
                partial["segment"]["response"]["anchor"] += 1
            elif defect == "stop":
                source["closure"]["stop"]["digest"] = "0" * 64
            elif defect == "witness":
                next(r for r in records if r["type"] == "native_text_witness")["chunks"] = ["invented"]
            elif defect == "drain":
                source["closure"]["handler_ended"] = False
            elif defect == "recovered":
                next(r for r in records if r["type"] == "end")["recovered"] = True
            else:
                duplicate = copy.deepcopy(records[2]); duplicate["seq"] = len(records) + 1
                records.append(duplicate); sequences += (duplicate["seq"],)
            end = next(r for r in records if r["type"] == "end")
            end["history_evidence"] = history_evidence(records, turn=1, source_id="mutated", complete=False, segment_sequences=sequences)
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                history_import_fields(records, target_turn=1, source_id="reject", entries=entries,
                                      capture_sequences=sequences, through_seq=records[-1]["seq"])

    def test_failed_import_or_attestation_cannot_establish_completeness(self):
        case, entries, sequences, _ = self.fixture()
        before = case.store.records(case.cid)
        with patch.object(case.store, "_append_log", side_effect=OSError("synthetic append failure")):
            with self.assertRaises(OSError):
                self.reconcile(case, entries, sequences)
        self.assertEqual(case.store.records(case.cid), before)
        with patch.object(case.store, "attest_history", side_effect=OSError("synthetic attestation failure")):
            with self.assertRaises(OSError):
                self.reconcile(case, entries, sequences)
        self.assertFalse(case.store.snapshot(case.cid, **TARGET, through_turn=1).complete)

    def test_later_receipt_cannot_coherently_drop_opaque_or_actual_result(self):
        for omitted in ({"reasoning"}, {"function_call_output"}, {"reasoning", "function_call_output"}):
            case, entries, sequences, sequence = self.fixture(later=True)
            records = case.store.records(case.cid)
            partial = next(r for r in records if r["seq"] == sequence)
            receipt = next(r for r in records if r["seq"] == partial["capture"]["source_response"]["request_admission"]["seq"])
            generation = receipt["capture"]["source_response"]["generation"]
            generation["request"]["input"] = [i for i in generation["request"]["input"] if i.get("type") not in omitted]
            generation["request_digest"] = codec.digest(generation["request"])
            receipt["capture"]["projected_prefix"]["input"] = copy.deepcopy(generation["request"]["input"])
            partial["capture"]["projected_prefix"] = copy.deepcopy(receipt["capture"]["projected_prefix"])
            partial["capture"]["source_response"]["generation"] = copy.deepcopy(generation)
            partial["capture"]["source_response"]["request_admission"] = ref(receipt)
            end = next(r for r in records if r["type"] == "end")
            end["history_evidence"] = history_evidence(records, turn=1, source_id="recommitted", complete=False, segment_sequences=sequences)
            with self.subTest(omitted=omitted), self.assertRaisesRegex(ValueError, "authoritative reconstruction"):
                history_import_fields(records, target_turn=1, source_id="reject", entries=entries,
                                      capture_sequences=sequences, through_seq=records[-1]["seq"])

    def test_receipts_cannot_reuse_generation_identity(self):
        case, entries, sequences, sequence = self.fixture(later=True)
        records = case.store.records(case.cid)
        receipts = [r for r in records if r.get("capture", {}).get("source_response", {}).get("type") == codec.ADMISSION_TYPE]
        first, second = receipts
        second["capture"]["source_response"]["generation"]["id"] = first["capture"]["source_response"]["generation"]["id"]
        second["segment"]["source_id"] = first["segment"]["source_id"]
        partial = next(r for r in records if r["seq"] == sequence)
        partial["capture"]["source_response"]["generation"] = copy.deepcopy(second["capture"]["source_response"]["generation"])
        partial["capture"]["source_response"]["request_admission"] = ref(second)
        partial["segment"]["source_id"] = second["segment"]["source_id"].replace("codex-request-v1:", "codex-partial-v1:", 1)
        end = next(r for r in records if r["type"] == "end")
        end["history_evidence"] = history_evidence(records, turn=1, source_id="recommitted", complete=False, segment_sequences=sequences)
        with self.assertRaisesRegex(ValueError, "repeated identity"):
            history_import_fields(records, target_turn=1, source_id="reject", entries=entries,
                                  capture_sequences=sequences, through_seq=records[-1]["seq"])


if __name__ == "__main__":
    unittest.main()
