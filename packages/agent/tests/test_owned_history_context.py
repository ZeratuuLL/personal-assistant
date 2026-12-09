"""Explicit context declarations and unchanged private continuation sources."""
import copy
import hashlib
import json
from pathlib import Path
import shutil
import unittest
import uuid

from packages.agent.context import NativeHistoryUnavailable, build_history_snapshot, history_evidence
from packages.agent.runtimes.base import NativeCapture
from packages.agent.store import Store

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "owned-history-context-tests"
TARGET = {"provider": "anthropic", "runtime": "anthropic-api", "wire_format": "messages-2026-10-21"}


class OwnedHistoryTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create("anthropic-api", "model", "high")["id"]
        self.user = "Current UTC: exact same literal timestamp"
        self.clock = self.user
        self.messages = [{"role": "user", "content": self.user},
                         {"role": "system", "content": self.clock}]
        self.output = [{"type": "thinking", "thinking": "private", "signature": "opaque"},
                       {"type": "text", "text": "answer"}]
        self.public = [{"type": "assistant", "text": "answer"}]

    def seed(self):
        self.store.append(self.cid, 1, "user", text=self.user)
        capture = NativeCapture(
            model="model", projected_prefix={"system": "policy", "tools": [], "messages": self.messages},
            source_response={"content": self.output},
            context_updates=({"turn": 1, "text": self.clock},),
            context_bindings=({"turn": 1, "user_message_index": 0, "update_message_index": 1},))
        segment = self.store.append_private_segment(
            self.cid, 1, **TARGET, source_id="response", compatible_runtimes=("anthropic-api",),
            response={"anchor": 1, "public": self.public, "output": self.output}, complete=True,
            capture=capture)
        saved = self.store.records(self.cid)
        fields = {"status": "completed", "reply": "answer", "history": self.public}
        pending = {"seq": saved[-1]["seq"] + 1, "turn": 1, "type": "end", **fields}
        evidence = history_evidence([*saved, pending], turn=1, source_id="source", complete=True,
                                    segment_sequences=(segment["seq"],))
        self.store.append(self.cid, 1, "end", **fields, history_evidence=evidence)
        state = {"version": 3, "provider": "anthropic",
                 "target": {"model": "model", "protocol": "messages-2026-10-21",
                            "credential_binding": "synthetic-private-binding"},
                 "bootstrap": {"system": "policy", "tools": []},
                 "updates": [{"turn": 1, "anchor": 1, "item": self.messages[1]}],
                 "context_updates": [{"turn": 1, "text": self.clock}],
                 "responses": [{"anchor": 1, "public": self.public, "input": self.messages,
                                "output": self.output, "output_digest": hashlib.sha256(json.dumps(
                                    self.output, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()}],
                 "input": self.messages}
        self.store.set_continuation(self.cid, "anthropic", state)
        return segment, state

    def test_capture_and_v3_sources_restart_exactly_with_owned_updates_once(self):
        segment, state = self.seed()
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.continuation, state)
        self.assertEqual(snapshot.source_private_segments[0]["capture"], segment["capture"])
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": self.clock}])
        self.assertEqual(snapshot.public_history[0]["text"], self.user)
        snapshot.owned_context_updates[0]["text"] = "changed"
        snapshot.continuation["input"].clear()
        snapshot.source_private_segments[0]["capture"]["source_response"].clear()
        self.assertEqual(Store(self.root).snapshot(self.cid, **TARGET), snapshot)
        self.assertNotIn("synthetic-private-binding", repr(snapshot))

    def test_foreign_target_receives_neutral_declaration_and_retains_original_signed_prefix(self):
        _, state = self.seed()
        before = self.store.records(self.cid)
        foreign = self.store.snapshot(self.cid, provider="openai", runtime="openai-api", wire_format="responses-v1")
        self.assertTrue(foreign.complete, foreign.issues)
        self.assertEqual(foreign.owned_context_updates, [{"turn": 1, "text": self.clock}])
        self.assertEqual(foreign.source_continuations["anthropic"], state)
        self.assertEqual(foreign.private_segments, [])
        self.assertEqual(foreign.public_history[0]["text"], self.user)
        self.assertEqual(self.store.records(self.cid), before)

    def test_prefix_and_model_mutations_change_digest_and_invalidate_bound_capture_evidence(self):
        self.seed()
        records = self.store.records(self.cid)
        original = self.store.snapshot(self.cid, **TARGET)
        for field, value in (("model", "different"), ("projected_prefix", {"system": "other", "tools": [], "messages": self.messages}),
                             ("source_response", {"content": []})):
            changed = copy.deepcopy(records)
            changed[1]["capture"][field] = value
            result = build_history_snapshot(changed, **TARGET, continuations=original.source_continuations)
            self.assertFalse(result.complete)
            self.assertNotEqual(result.digest, original.digest)

    def test_wrong_context_indices_and_same_turn_text_conflict_refuse(self):
        self.seed()
        records = self.store.records(self.cid)
        bad = copy.deepcopy(records)
        bad[1]["capture"]["context_bindings"][0]["user_message_index"] = 1
        result = build_history_snapshot(bad, **TARGET)
        self.assertFalse(result.complete)
        state = self.store.continuation(self.cid, "anthropic")
        state["context_updates"][0]["text"] = "different app value"
        state["updates"][0]["item"]["content"] = "different app value"
        state["responses"][0]["input"][1]["content"] = "different app value"
        state["input"][1]["content"] = "different app value"
        result = build_history_snapshot(records, **TARGET, continuations={"anthropic": state})
        self.assertFalse(result.complete)
        self.assertTrue(any("owned_context_invalid" in issue for issue in result.issues))

    def test_missing_declaration_does_not_reclassify_user_timestamp(self):
        self.store.append(self.cid, 1, "user", text=self.user)
        snapshot = self.store.snapshot(self.cid, **TARGET, through_turn=0)
        self.assertTrue(snapshot.complete)
        self.assertEqual(snapshot.owned_context_updates, [])
        self.assertEqual(snapshot.current_exchange, [{"turn": 1, "type": "user", "text": self.user}])

    def test_changed_v3_output_digest_or_prefix_is_incomplete_without_flattening(self):
        _, state = self.seed()
        for mutation in ("digest", "prefix"):
            changed = copy.deepcopy(state)
            if mutation == "digest":
                changed["responses"][0]["output"][0]["signature"] = "wrong"
            else:
                changed["input"] = [*changed["input"], {"role": "user", "content": "invented"}]
            result = build_history_snapshot(self.store.records(self.cid), **TARGET,
                                            continuations={"anthropic": changed})
            self.assertFalse(result.complete)
            self.assertEqual(result.source_continuations["anthropic"], changed)
            with self.assertRaises(NativeHistoryUnavailable):
                _ = result.continuation

    def test_active_v3_prefix_is_source_only_and_changes_digest(self):
        _, state = self.seed()
        original = self.store.snapshot(self.cid, **TARGET)
        self.store.append(self.cid, 2, "user", text="current")
        state["updates"].append({"turn": 2, "anchor": 3, "item": {"role": "system", "content": "new clock"}})
        state["context_updates"].append({"turn": 2, "text": "new clock"})
        state["input"] = [*self.messages, {"role": "assistant", "content": self.output},
                          {"role": "user", "content": "outcome"},
                          {"role": "user", "content": "current"},
                          {"role": "system", "content": "new clock"}]
        self.store.set_continuation(self.cid, "anthropic", state)
        snapshot = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.source_continuations["anthropic"], state)
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": self.clock},
                                                         {"turn": 2, "text": "new clock"}])
        self.assertTrue(json.loads(snapshot.payload)["continuation_source_only"])
        with self.assertRaises(NativeHistoryUnavailable):
            _ = snapshot.continuation
        self.assertNotEqual(snapshot.digest, original.digest)
        self.assertEqual(snapshot.current_exchange, [{"turn": 2, "type": "user", "text": "current"}])


if __name__ == "__main__":
    unittest.main()
