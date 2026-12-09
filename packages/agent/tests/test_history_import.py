"""Append-only public recovery from complete synthetic native captures."""
import copy
from pathlib import Path
import shutil
import threading
import unittest
import uuid
from unittest.mock import patch

from packages.agent.context import build_history_snapshot, history_evidence, public_history
from packages.agent.runtimes.base import NativeCapture
from packages.agent.store import Store

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "history-import-tests"
TARGET = {"provider": "anthropic", "runtime": "claude-code-local", "wire_format": "anthropic-messages-v1"}


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create("claude-code-local", "model", "high")["id"]
        self.call = {"type": "tool_call", "call_id": "call-1", "name": "weather", "arguments": {"q": "literal"}}
        self.result = {"type": "tool_result", "call_id": "call-1", "result": "exact result", "outcome": "completed"}
        self.reply = {"type": "assistant", "text": "answer"}
        self.entries = [{"type": "user", "text": "question"}, self.call, self.result, self.reply,
                        {"type": "turn_end", "status": "completed"}]

    def append(self, kind, **fields):
        return self.store.append(self.cid, 1, kind, **fields)

    def seed(self, *, known=False, uncertain=False, partial=None, status="completed"):
        self.append("user", text="question")
        self.append("launch", runtime="claude-code-local", model="model")
        self.old_call = self.old_result = None
        if known or uncertain:
            self.old_call = self.append("tool_call", **{k: v for k, v in self.call.items() if k != "type"})
        if uncertain:
            self.old_result = self.append("tool_result", call_id="call-1", result=partial, outcome="uncertain")
        self.append("end", status=status, **({"reply": "answer"} if status == "completed" else {}))
        self.store.append(self.cid, 2, "user", text="current durable input")
        prefix = {"system": "policy", "tools": [], "messages": [{"role": "user", "content": "question"}]}
        output1 = [{"type": "tool_use", "id": "call-1", "name": "weather", "input": {"q": "literal"}}]
        first = self.store.append_private_segment(
            self.cid, 2, **TARGET, source_turn=1, source_id="first", compatible_runtimes=["claude-code-local"],
            response={"anchor": 1, "public": [self.call], "output": output1}, complete=True,
            capture=NativeCapture(model="model", projected_prefix=prefix, source_response={"content": output1}))
        prefix["messages"].extend([{"role": "assistant", "content": output1},
                                   {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "call-1",
                                                                  "content": "exact result", "is_error": False}]}])
        output2 = [{"type": "text", "text": "answer"}]
        second = self.store.append_private_segment(
            self.cid, 2, **TARGET, source_turn=1, source_id="second", compatible_runtimes=["claude-code-local"],
            response={"anchor": 3, "public": [self.reply], "output": output2}, complete=True,
            capture=NativeCapture(model="model", projected_prefix=prefix, source_response={"content": output2}))
        self.sequences = (first["seq"], second["seq"])
        if status != "completed":
            self.entries = [e for e in self.entries if e["type"] != "assistant"]
            self.entries[-1] = {"type": "turn_end", "status": status}
        return first, second

    def import_(self, **changes):
        args = dict(target_turn=1, source_id="independent-export", entries=tuple(self.entries),
                    capture_sequences=self.sequences, through_seq=self.store.records(self.cid)[-1]["seq"])
        args.update(changes)
        return self.store.import_public_history(self.cid, **args)

    def test_late_import_is_inert_once_and_requires_separate_attestation_after_restart(self):
        first, second = self.seed()
        old = self.store.records(self.cid)
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("must remain inert")):
            imported = self.import_()
            public = public_history(self.store.records(self.cid))
            self.assertEqual([e for e in public if e["turn"] == 1],
                             [{"turn": 1, **e} for e in self.entries])
            self.assertEqual(public[-1], {"turn": 2, "type": "user", "text": "current durable input"})
        self.assertEqual(self.store.records(self.cid)[:-1], old)
        self.assertEqual(imported["turn"], 2)
        self.assertEqual(imported["target_turn"], 1)
        self.assertEqual(self.import_(through_seq=old[-1]["seq"]), imported)
        self.assertEqual(len(self.store.records(self.cid)), len(old) + 1)
        reopened = Store(self.root)
        self.assertFalse(reopened.snapshot(self.cid, **TARGET, through_turn=1).complete)
        records = reopened.records(self.cid)
        evidence = history_evidence(records, turn=1, source_id="verified-export", complete=True,
                                    segment_sequences=self.sequences)
        reopened.attest_history(self.cid, 1, evidence)
        snapshot = reopened.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.source_private_segments[0]["capture"], first["capture"])
        self.assertEqual(snapshot.source_private_segments[1]["capture"], second["capture"])
        self.assertIn(imported["seq"], [r["seq"] for r in evidence["source_records"]])
        self.assertEqual(Store(self.root).snapshot(self.cid, **TARGET, through_turn=1), snapshot)

    def test_changed_source_and_competing_imports_refuse_without_append(self):
        self.seed()
        self.import_()
        before = self.store.records(self.cid)
        for changes in ({"source_id": "competing"}, {"entries": tuple([{**self.entries[0], "text": "changed"},
                                                                       *self.entries[1:]])}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.import_(**changes)
        self.assertEqual(self.store.records(self.cid), before)

    def test_null_uncertainty_requires_explicit_source_bound_refinement(self):
        self.seed(uncertain=True)
        with self.assertRaises(ValueError):
            self.import_()
        imported = self.import_(refines=(self.old_result["seq"],))
        self.assertEqual(imported["refines"], [self.old_result["seq"]])
        self.assertIn(self.old_result, self.store.records(self.cid))
        self.assertEqual(next(e for e in public_history(self.store.records(self.cid))
                              if e["type"] == "tool_result")["result"], "exact result")

    def test_missing_result_uncertainty_refines_by_durable_call_sequence(self):
        self.seed(known=True)
        with self.assertRaises(ValueError):
            self.import_()
        self.import_(refines=(self.old_call["seq"],))
        self.assertEqual(next(e for e in public_history(self.store.records(self.cid))
                              if e["type"] == "tool_result")["outcome"], "completed")

    def test_nonnull_partial_result_cannot_be_replaced_even_with_refinement(self):
        self.seed(uncertain=True, partial={"created_id": "known"})
        before = self.store.records(self.cid)
        with self.assertRaises(ValueError):
            self.import_(refines=(self.old_result["seq"],))
        self.assertEqual(self.store.records(self.cid), before)

    def test_stale_fence_and_incomplete_source_refuse_without_append(self):
        self.seed()
        before = self.store.records(self.cid)
        for changes in ({"through_seq": before[-1]["seq"] - 1}, {"capture_sequences": self.sequences[:1]}):
            with self.assertRaises(ValueError):
                self.import_(**changes)
        self.assertEqual(self.store.records(self.cid), before)

    def test_cancelled_import_preserves_outcome_and_has_no_reply(self):
        self.seed(status="cancelled")
        self.import_()
        history = [e for e in public_history(self.store.records(self.cid)) if e["turn"] == 1]
        self.assertNotIn("assistant", [e["type"] for e in history])
        self.assertEqual(history[-1]["status"], "cancelled")

    def test_contradictory_user_reply_results_and_known_call_order_refuse(self):
        self.seed(known=True)
        before = self.store.records(self.cid)
        variants = []
        for index, changes in ((0, {"text": "different"}), (2, {"result": "invented"}), (3, {"text": "other"})):
            entries = copy.deepcopy(self.entries)
            entries[index].update(changes)
            variants.append(entries)
        variants.append([self.entries[0], self.entries[2], self.entries[1], *self.entries[3:]])
        for entries in variants:
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                self.import_(entries=entries, refines=(self.old_call["seq"],))
        self.assertEqual(self.store.records(self.cid), before)

    def test_capture_mutation_or_later_public_fact_cannot_silently_change_import(self):
        self.seed()
        self.import_()
        records = self.store.records(self.cid)
        changed = copy.deepcopy(records)
        changed[-2]["capture"]["model"] = "other"
        with self.assertRaises(ValueError):
            public_history(changed)
        changed = copy.deepcopy(records)
        changed.append({"seq": changed[-1]["seq"] + 1, "turn": 1, "type": "tool_result",
                        "call_id": "call-1", "outcome": "failed", "result": "new fact"})
        with self.assertRaises(ValueError):
            public_history(changed)

    def test_append_cannot_race_between_import_validation_and_commit(self):
        self.seed()
        entered, release, append_started, appended = (threading.Event() for _ in range(4))
        outputs, errors = {}, []
        original = self.store._append_log

        def held(log, saved, turn, kind, **fields):
            if kind == "history_import":
                entered.set()
                if not release.wait(5):
                    raise AssertionError("test did not release import")
            return original(log, saved, turn, kind, **fields)

        def import_worker():
            try:
                outputs["import"] = self.import_()
            except Exception as error:
                errors.append(error)

        def append_worker():
            append_started.set()
            try:
                outputs["append"] = self.store.append(self.cid, 2, "usage", data={})
                appended.set()
            except Exception as error:
                errors.append(error)

        with patch.object(self.store, "_append_log", held):
            first = threading.Thread(target=import_worker)
            second = threading.Thread(target=append_worker)
            first.start()
            try:
                self.assertTrue(entered.wait(5))
                second.start()
                self.assertTrue(append_started.wait(5))
                self.assertFalse(appended.wait(0.05))
            finally:
                release.set()
                first.join(5)
                if second.ident is not None:
                    second.join(5)
        self.assertFalse(first.is_alive())
        self.assertFalse(second.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(outputs["append"]["seq"], outputs["import"]["seq"] + 1)
        self.assertEqual(public_history(self.store.records(self.cid))[2]["result"], "exact result")

    def test_capture_bound_order_rejects_result_moved_after_final_reply(self):
        self.seed()
        entries = copy.deepcopy(self.entries)
        entries[2], entries[3] = entries[3], entries[2]
        with self.assertRaises(ValueError):
            self.import_(entries=entries)

    def test_unmatched_native_activity_prevents_complete_import(self):
        self.append("user", text="question")
        self.append("native_tool_start", call_id="unmapped-private-id")
        self.append("end", status="completed", reply="answer")
        # Reuse only the complete capture records from a separate synthetic chat.
        original = self.cid
        self.cid = self.store.create("claude-code-local", "model", "high")["id"]
        first, second = self.seed()
        self.cid = original
        self.store.append(self.cid, 2, "user", text="current")
        sequences = []
        for source in (first, second):
            record = self.store.append(self.cid, 2, "private_segment", source_turn=1,
                                       segment=source["segment"], capture=source["capture"])
            sequences.append(record["seq"])
        with self.assertRaises(ValueError):
            self.import_(capture_sequences=sequences)


if __name__ == "__main__":
    unittest.main()
