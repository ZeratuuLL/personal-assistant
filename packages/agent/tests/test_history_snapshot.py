"""Authoritative snapshot boundaries using complete synthetic capture evidence."""
import copy
from dataclasses import FrozenInstanceError
import json
from pathlib import Path
import shutil
import unittest
import uuid

from packages.agent.api import wire
from packages.agent.context import (
    NativeHistoryUnavailable, build_history_snapshot, history_evidence, public_history,
)
from packages.agent.store import Store, open_turn

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "snapshot-tests"
TARGET = {"provider": "anthropic", "runtime": "claude-code-local", "wire_format": "anthropic-messages-v1"}


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree, self.root)
        self.cid = self.store.create("claude-code-local", "model", "high")["id"]

    def append(self, kind, **fields):
        return self.store.append(self.cid, 1, kind, **fields)

    def segment(self, response, source_id="response-1", complete=True):
        return self.store.append_private_segment(
            self.cid, 1, provider="anthropic", runtime="claude-code-local",
            wire_format="anthropic-messages-v1", source_id=source_id,
            compatible_runtimes=["claude-code-local", "anthropic-api"],
            response=response, complete=complete)

    def finish(self, exchange, segment_sequences, status="completed"):
        saved = self.store.records(self.cid)
        fields = {"status": status, "next_actor": "user" if status == "completed" else "agent"}
        if status == "completed":
            fields.update(reply="".join(e["text"] for e in exchange if e["type"] == "assistant"), history=exchange)
        pending = {"seq": saved[-1]["seq"] + 1, "turn": 1, "type": "end", **fields}
        evidence = history_evidence([*saved, pending], turn=1, source_id="captured-exchange",
                                    complete=True, segment_sequences=segment_sequences)
        return self.append("end", **fields, history_evidence=evidence)

    def seed_complete(self):
        self.append("user", text="Read exact instructions", next_actor="agent")
        self.append("launch", runtime="claude-code-local", model="model", effort="high")
        call = {"type": "tool_call", "call_id": "public-call", "name": "expand_skill_details",
                "arguments": {"name": "weather"}}
        first_public = [{"type": "assistant", "text": "Checking."}, call]
        first_output = [{"type": "thinking", "thinking": "private reasoning", "signature": "opaque-signature"},
                        {"type": "text", "text": "Checking."},
                        {"type": "tool_use", "id": "public-call", "name": "expand_skill_details",
                         "input": {"name": "weather"}}]
        first = self.segment({"anchor": 1, "public": first_public, "output": first_output})
        self.append("tool_call", **{key: value for key, value in call.items() if key != "type"})
        skill = "# weather\n  exact spacing\n雪\u2028" + "x" * 600_000
        result = {"type": "tool_result", "call_id": "public-call", "result": skill, "outcome": "completed"}
        self.append("tool_result", **{key: value for key, value in result.items() if key != "type"})
        second_public = [{"type": "assistant", "text": "Finished."}]
        second = self.segment({"anchor": 3, "public": second_public,
                               "output": [{"type": "text", "text": "Finished."}]}, "response-2")
        self.finish([*first_public, result, *second_public], [first["seq"], second["seq"]])
        return skill, first, second

    def test_snapshot_is_immutable_complete_and_restart_preserves_exact_wire_order(self):
        skill, first, second = self.seed_complete()
        before_meta = self.store.meta(self.cid)
        before_records = self.store.records(self.cid)
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.sequence, before_records[-1]["seq"])
        self.assertEqual(snapshot.public_history, public_history(before_records))
        self.assertEqual([s["source_id"] for s in snapshot.private_segments], ["response-1", "response-2"])
        self.assertEqual(snapshot.private_segments[0]["response"], first["segment"]["response"])
        self.assertEqual(snapshot.private_segments[1]["response"], second["segment"]["response"])
        public, native, responses = wire.initial("anthropic", snapshot.public_history, snapshot.continuation)
        self.assertEqual(native[1]["content"], first["segment"]["response"]["output"])
        self.assertEqual(native[2]["content"][0]["content"], skill)
        self.assertEqual(native[3]["content"], second["segment"]["response"]["output"])
        self.assertEqual(sum(e["type"] == "tool_call" for e in public), 1)
        self.assertEqual(len(responses), 2)
        with self.assertRaises(FrozenInstanceError):
            snapshot.digest = "mutated"
        snapshot.public_history[0]["text"] = "mutated"
        snapshot.private_segments[0]["response"]["output"][0]["signature"] = "mutated"
        snapshot.continuation["responses"].clear()
        self.assertEqual(Store(self.root).snapshot(self.cid, **TARGET), snapshot)
        self.assertEqual(self.store.meta(self.cid), before_meta)  # no manufactured ack/cursor
        self.assertEqual(self.store.records(self.cid), before_records)

    def test_foreign_provider_receives_public_facts_and_keeps_all_source_identities(self):
        self.seed_complete()
        own = self.store.snapshot(self.cid, **TARGET)
        foreign = self.store.snapshot(self.cid, provider="openai", runtime="openai-api", wire_format="responses-v1")
        self.assertTrue(foreign.complete, foreign.issues)
        self.assertEqual(foreign.public_history, own.public_history)
        self.assertEqual(foreign.source_records, own.source_records)
        self.assertEqual(foreign.private_segments, [])
        self.assertEqual(foreign.continuation, {"version": 2, "provider": "openai", "responses": []})
        self.assertNotIn("opaque-signature", json.dumps(foreign.public_history))
        self.assertNotEqual(own.digest, foreign.digest)

    def test_required_source_changes_invalidate_evidence_and_change_digest(self):
        self.seed_complete()
        original = self.store.records(self.cid)
        snapshot = build_history_snapshot(original, **TARGET)
        mutations = (
            lambda rows: rows[0].update(text="different user content"),
            lambda rows: rows[1].update(model="different selection"),
            lambda rows: rows[2]["segment"]["response"]["output"][0].update(signature="changed"),
            lambda rows: rows[2]["segment"].update(source_id="different provenance"),
            lambda rows: rows[4].update(result="truncated skill"),
            lambda rows: rows[-1]["history"][0].update(text="changed assistant content"),
        )
        for change in mutations:
            with self.subTest(change=change):
                altered = copy.deepcopy(original)
                change(altered)
                result = build_history_snapshot(altered, **TARGET)
                self.assertFalse(result.complete)
                self.assertNotEqual(result.digest, snapshot.digest)

    def test_missing_truncated_or_incompatible_private_material_is_explicitly_incomplete(self):
        self.seed_complete()
        original = self.store.records(self.cid)
        variants = []
        missing = copy.deepcopy(original)
        del missing[2]
        variants.append(missing)
        partial = copy.deepcopy(original)
        partial[2]["segment"]["complete"] = False
        variants.append(partial)
        malformed = copy.deepcopy(original)
        malformed[2]["segment"].pop("response")
        variants.append(malformed)
        unknown = copy.deepcopy(original)
        unknown[-1].pop("history_evidence")
        variants.append(unknown)
        for records in variants:
            with self.subTest(records=[r["type"] for r in records]):
                snapshot = build_history_snapshot(records, **TARGET)
                self.assertFalse(snapshot.complete)
                self.assertTrue(snapshot.issues)
                with self.assertRaises(NativeHistoryUnavailable):
                    _ = snapshot.continuation
        incompatible = self.store.snapshot(self.cid, **{**TARGET, "wire_format": "unsupported-wire-format"})
        self.assertFalse(incompatible.complete)
        self.assertTrue(any("incompatible_private_material" in issue for issue in incompatible.issues))

    def test_omitted_private_segment_cannot_be_declared_complete(self):
        self.append("user", text="hello", next_actor="agent")
        first = self.segment({"anchor": 1, "public": [], "output": [{"type": "thinking", "signature": "one"}]})
        self.segment({"anchor": 1, "public": [], "output": [{"type": "thinking", "signature": "two"}]}, "response-2")
        self.finish([], [first["seq"]])
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertFalse(snapshot.complete)
        self.assertTrue(any("required_private_material_missing" in issue for issue in snapshot.issues))

    def test_cancelled_uncertain_write_stays_in_public_snapshot_without_a_reply(self):
        self.append("user", text="create once", next_actor="agent")
        self.append("launch", runtime="claude-code-local")
        call = {"type": "tool_call", "call_id": "write", "name": "calendar_create", "arguments": {}}
        segment = self.segment({"anchor": 1, "public": [call],
                                "output": [{"type": "tool_use", "id": "write", "name": "calendar_create", "input": {}}]})
        self.append("tool_call", call_id="write", name="calendar_create", arguments={})
        self.finish([], [segment["seq"]], status="cancelled")
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual([e["type"] for e in snapshot.public_history], ["user", "tool_call", "tool_result", "turn_end"])
        self.assertEqual(snapshot.public_history[2]["outcome"], "uncertain")
        _, native, _ = wire.initial("anthropic", snapshot.public_history, snapshot.continuation)
        self.assertIn("uncertain", native[2]["content"][0]["content"])
        self.assertEqual(len([r for r in self.store.records(self.cid) if r["type"] == "tool_call"]), 1)

    def test_later_authoritative_legacy_source_can_establish_completeness(self):
        self.append("user", text="old request", next_actor="agent")
        self.append("launch", runtime="claude-code-local")
        self.append("end", status="completed", reply="old answer", next_actor="user")
        self.store.set_native(self.cid, {"session_id": "legacy"})
        self.assertFalse(self.store.snapshot(self.cid, **TARGET).complete)
        segment = self.segment({"anchor": 1, "public": [{"type": "assistant", "text": "old answer"}],
                                "output": [{"type": "text", "text": "old answer"}]}, "proven-export-response")
        records = self.store.records(self.cid)
        evidence = history_evidence(records, turn=1, source_id="authoritative-export",
                                    complete=True, segment_sequences=[segment["seq"]])
        self.store.attest_history(self.cid, 1, evidence)
        snapshot = Store(self.root).snapshot(self.cid, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertIsNone(open_turn(self.store.records(self.cid)))
        self.assertIsNone(self.store.native_state(self.cid, "claude-code-local")["through_turn"])

    def test_conflicting_evidence_requires_explicit_supersession(self):
        self.seed_complete()
        records = self.store.records(self.cid)
        sequences = [r["seq"] for r in records if r["type"] == "private_segment"]
        evidence = history_evidence(records, turn=1, source_id="independent-export", complete=True,
                                    segment_sequences=sequences)
        end_seq = records[-1]["seq"]
        self.store.attest_history(self.cid, 1, evidence, supersedes=end_seq)
        self.assertTrue(self.store.snapshot(self.cid, **TARGET).complete)
        self.store.attest_history(self.cid, 1, evidence)  # no silent last-writer-wins
        self.assertFalse(self.store.snapshot(self.cid, **TARGET).complete)

    def test_same_provider_inapplicable_material_does_not_block_public_handoff(self):
        self.append("user", text="hello", next_actor="agent")
        captured = self.store.append_private_segment(
            self.cid, 1, provider="anthropic", runtime="claude-code-local",
            wire_format="native-specific-format", source_id="native-only",
            compatible_runtimes=["claude-code-local"], required_runtimes=["claude-code-local"],
            response={"anchor": 1, "public": [], "output": [{"opaque": "native-only-bytes"}]}, complete=True)
        self.finish([], [captured["seq"]])
        api = self.store.snapshot(self.cid, provider="anthropic", runtime="anthropic-api",
                                  wire_format="anthropic-messages-v1")
        self.assertTrue(api.complete, api.issues)
        self.assertEqual(api.private_segments, [])
        self.assertEqual(api.source_private_segments[0]["segment"]["response"]["output"],
                         [{"opaque": "native-only-bytes"}])
        altered = self.store.records(self.cid)
        altered[1]["segment"]["response"]["output"] = [{"fragment": "incomplete native-only material"}]
        altered[1]["segment"]["complete"] = False
        other = build_history_snapshot(altered, provider="anthropic", runtime="anthropic-api",
                                       wire_format="anthropic-messages-v1")
        self.assertTrue(other.complete, other.issues)
        self.assertNotEqual(other.digest, api.digest)
        own = build_history_snapshot(altered, provider="anthropic", runtime="claude-code-local",
                                     wire_format="native-specific-format")
        self.assertFalse(own.complete)

    def test_required_cross_runtime_material_needs_explicit_compatibility(self):
        self.append("user", text="hello", next_actor="agent")
        captured = self.store.append_private_segment(
            self.cid, 1, provider="anthropic", runtime="claude-code-local",
            wire_format="anthropic-messages-v1", source_id="requires-api-proof",
            compatible_runtimes=["claude-code-local"], required_runtimes=["claude-code-local", "anthropic-api"],
            response={"anchor": 1, "public": [], "output": [{"type": "thinking", "signature": "opaque"}]},
            complete=True)
        self.finish([], [captured["seq"]])
        api = self.store.snapshot(self.cid, provider="anthropic", runtime="anthropic-api",
                                  wire_format="anthropic-messages-v1")
        self.assertFalse(api.complete)
        self.assertTrue(any("incompatible_private_material" in issue for issue in api.issues))

    def test_source_declared_cross_runtime_compatibility_preserves_opaque_blocks(self):
        self.seed_complete()  # synthetic capture explicitly declares both paths compatible/required
        native = self.store.snapshot(self.cid, **TARGET)
        api = self.store.snapshot(self.cid, **{**TARGET, "runtime": "anthropic-api"})
        self.assertTrue(api.complete, api.issues)
        self.assertEqual(api.continuation, native.continuation)
        self.assertEqual(api.public_history, native.public_history)

    def test_unproven_legacy_continuation_is_preserved_and_never_inferred_complete(self):
        self.seed_complete()
        own = self.store.snapshot(self.cid, **TARGET)
        legacy = copy.deepcopy(own.continuation)
        legacy["responses"][0]["output"][0]["signature"] = "different-opaque-state"
        self.store.set_continuation(self.cid, "anthropic", legacy)
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertFalse(snapshot.complete)
        self.assertEqual(snapshot.source_continuations, {"anthropic": legacy})
        self.assertNotEqual(own.digest, snapshot.digest)
        self.store.set_continuation(self.cid, "anthropic", own.continuation)
        established = self.store.snapshot(self.cid, **TARGET)
        self.assertTrue(established.complete, established.issues)
        self.assertEqual(established.continuation, own.continuation)

    def test_sequence_snapshot_remains_fixed_while_next_turn_is_appended(self):
        self.seed_complete()
        first = self.store.snapshot(self.cid, **TARGET)
        self.store.append(self.cid, 2, "user", text="new user input", next_actor="agent")
        self.assertEqual(self.store.snapshot(self.cid, **TARGET, through_seq=first.sequence), first)
        current = self.store.snapshot(self.cid, **TARGET)
        self.assertFalse(current.complete)
        self.assertNotEqual(current.sequence, first.sequence)
        self.assertNotEqual(current.digest, first.digest)
        self.assertEqual(current.public_history[-1]["text"], "new user input")

    def test_late_import_uses_logical_turn_order_and_preserves_source_ids(self):
        for turn, text in ((1, "first"), (2, "second")):
            self.store.append(self.cid, turn, "user", text=text, next_actor="agent")
            self.store.append(self.cid, turn, "end", status="completed", reply=text, next_actor="user")
        captures = {}
        for source_turn, anchor, text in ((2, 3, "second"), (1, 1, "first")):
            response = {"anchor": anchor, "public": [{"type": "assistant", "text": text}],
                        "output": [{"type": "thinking", "signature": f"signature-{source_turn}"},
                                   {"type": "text", "text": text}]}
            captures[source_turn] = self.store.append_private_segment(
                self.cid, 2, source_turn=source_turn, provider="anthropic", runtime="claude-code-local",
                wire_format="anthropic-messages-v1", source_id=f"response-{source_turn}",
                compatible_runtimes=["claude-code-local", "anthropic-api"],
                response=response, complete=True)
            evidence = history_evidence(self.store.records(self.cid), turn=source_turn,
                                        source_id=f"proven-export-{source_turn}", complete=True,
                                        segment_sequences=[captures[source_turn]["seq"]])
            self.store.attest_history(self.cid, source_turn, evidence)
        continuation = {"version": 2, "provider": "anthropic",
                        "responses": [captures[turn]["segment"]["response"] for turn in (1, 2)]}
        self.store.set_continuation(self.cid, "anthropic", continuation)
        before = self.store.records(self.cid)
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual([(s["source_turn"], s["response"]["anchor"]) for s in snapshot.private_segments],
                         [(1, 1), (2, 3)])
        self.assertEqual([s["seq"] for s in snapshot.private_segments],
                         [captures[1]["seq"], captures[2]["seq"]])
        self.assertEqual([s["source_id"] for s in snapshot.private_segments], ["response-1", "response-2"])
        self.assertEqual([r["seq"] for r in snapshot.source_private_segments],
                         [captures[2]["seq"], captures[1]["seq"]])
        self.assertEqual(snapshot.continuation, continuation)
        _, native, _ = wire.initial("anthropic", snapshot.public_history, snapshot.continuation)
        self.assertEqual([block["signature"] for item in native if isinstance(item.get("content"), list)
                          for block in item["content"] if block["type"] == "thinking"],
                         ["signature-1", "signature-2"])
        self.assertEqual(Store(self.root).snapshot(self.cid, **TARGET), snapshot)
        self.assertEqual(self.store.records(self.cid), before)

    def test_attested_within_turn_order_can_differ_from_append_sequence(self):
        self.append("user", text="question", next_actor="agent")
        call = {"type": "tool_call", "call_id": "call", "name": "weather", "arguments": {}}
        result = {"type": "tool_result", "call_id": "call", "result": "full result", "outcome": "completed"}
        self.append("tool_call", **{k: v for k, v in call.items() if k != "type"})
        self.append("tool_result", **{k: v for k, v in result.items() if k != "type"})
        reply = {"type": "assistant", "text": "answer"}
        later = self.segment({"anchor": 3, "public": [reply], "output": [{"type": "text", "text": "answer"}]},
                             "later-response")
        earlier = self.segment({"anchor": 1, "public": [call],
                                "output": [{"type": "tool_use", "id": "call", "name": "weather", "input": {}}]},
                               "earlier-response")
        self.finish([call, result, reply], [earlier["seq"], later["seq"]])
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual([s["source_id"] for s in snapshot.private_segments],
                         ["earlier-response", "later-response"])
        _, native, _ = wire.initial("anthropic", snapshot.public_history, snapshot.continuation)
        self.assertEqual(native[1]["content"][0]["id"], "call")
        self.assertEqual(native[2]["content"][0]["content"], "full result")

        records = self.store.records(self.cid)
        conflicting = copy.deepcopy(records)
        conflicting[-1]["history_evidence"]["private_segments"].reverse()
        result = build_history_snapshot(conflicting, **TARGET)
        self.assertFalse(result.complete)
        self.assertTrue(any("invalid_response_order" in issue for issue in result.issues))
        duplicate = copy.deepcopy(records)
        duplicate[-1]["history_evidence"]["private_segments"].append(
            duplicate[-1]["history_evidence"]["private_segments"][0])
        result = build_history_snapshot(duplicate, **TARGET)
        self.assertFalse(result.complete)
        self.assertTrue(any("private_source_order_ambiguous" in issue for issue in result.issues))

    def test_attested_anchor_cannot_claim_another_turn_position(self):
        self.append("user", text="first", next_actor="agent")
        self.append("end", status="completed", reply="first", next_actor="user")
        segment = self.segment({"anchor": 3, "public": [{"type": "assistant", "text": "first"}],
                                "output": [{"type": "text", "text": "first"}]}, "misplaced-response")
        evidence = history_evidence(self.store.records(self.cid), turn=1, source_id="export",
                                    complete=True, segment_sequences=[segment["seq"]])
        self.store.attest_history(self.cid, 1, evidence)
        snapshot = self.store.snapshot(self.cid, **TARGET)
        self.assertFalse(snapshot.complete)
        self.assertTrue(any("invalid_response_order" in issue for issue in snapshot.issues))

    def test_settled_selector_accepts_late_proof_after_durable_current_input(self):
        self.append("user", text="prior input", next_actor="agent")
        self.append("end", status="completed", reply="prior answer", next_actor="user")
        current = self.store.append(self.cid, 2, "user", text="current input", next_actor="agent")
        before_proof = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertFalse(before_proof.complete)
        segment = self.store.append_private_segment(
            self.cid, 2, source_turn=1, provider="anthropic", runtime="claude-code-local",
            wire_format="anthropic-messages-v1", source_id="late-prior-response",
            compatible_runtimes=["claude-code-local"], complete=True,
            response={"anchor": 1, "public": [{"type": "assistant", "text": "prior answer"}],
                      "output": [{"type": "text", "text": "prior answer"}]})
        evidence = history_evidence(self.store.records(self.cid), turn=1, source_id="late-export",
                                    complete=True, segment_sequences=[segment["seq"]])
        self.store.attest_history(self.cid, 1, evidence)
        records = self.store.records(self.cid)
        metadata = self.store.meta(self.cid)
        snapshot = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.history_through_turn, 1)
        self.assertEqual(snapshot.sequence, records[-1]["seq"])
        self.assertEqual([entry["turn"] for entry in snapshot.public_history], [1, 1, 1])
        self.assertEqual(snapshot.current_exchange, [{"type": "user", "turn": 2, "text": "current input"}])
        self.assertEqual([ref["seq"] for ref in snapshot.source_records], [r["seq"] for r in records])
        self.assertEqual(snapshot.private_segments[0]["seq"], segment["seq"])
        self.assertEqual(self.store.records(self.cid), records)
        self.assertEqual(self.store.meta(self.cid), metadata)
        self.assertFalse(self.store.snapshot(self.cid, **TARGET, through_seq=current["seq"], through_turn=1).complete)
        self.assertFalse(self.store.snapshot(self.cid, **TARGET).complete)  # default still requires every turn settled
        self.assertEqual(Store(self.root).snapshot(self.cid, **TARGET, through_turn=1), snapshot)

    def test_current_input_calls_and_results_are_separate_once_and_digest_bound(self):
        self.seed_complete()
        prior = self.store.snapshot(self.cid, **TARGET)
        self.store.append(self.cid, 2, "user", text="create once", next_actor="agent")
        first = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.store.append(self.cid, 2, "tool_call", call_id="current-write",
                          name="calendar_create", arguments={"summary": "once"})
        self.store.append(self.cid, 2, "tool_result", call_id="current-write",
                          result={"id": "known-event", "partial": True}, outcome="uncertain")
        snapshot = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.public_history, prior.public_history)
        self.assertEqual(snapshot.continuation, prior.continuation)
        self.assertEqual([entry["type"] for entry in snapshot.current_exchange], ["user", "tool_call", "tool_result"])
        self.assertEqual(snapshot.current_exchange[-1]["result"], {"id": "known-event", "partial": True})
        self.assertEqual(snapshot.current_exchange[-1]["outcome"], "uncertain")
        self.assertNotEqual(snapshot.digest, first.digest)
        snapshot.current_exchange[0]["text"] = "caller mutation"
        self.assertEqual(snapshot.current_exchange[0]["text"], "create once")
        modified = copy.deepcopy(self.store.records(self.cid))
        next(record for record in modified if record["turn"] == 2 and record["type"] == "user")["text"] = "changed input"
        changed = build_history_snapshot(modified, **TARGET, through_turn=1)
        self.assertTrue(changed.complete, changed.issues)
        self.assertNotEqual(changed.digest, snapshot.digest)
        self.assertFalse(any(r["turn"] == 2 and r["type"] == "end" for r in self.store.records(self.cid)))

    def test_current_opaque_is_retained_but_not_historical_capture_evidence(self):
        self.seed_complete()
        prior = self.store.snapshot(self.cid, **TARGET)
        self.store.append(self.cid, 2, "user", text="current", next_actor="agent")
        anchor = sum(entry["type"] != "assistant" for entry in prior.public_history) + 1
        current_response = {"anchor": anchor, "public": [], "output": [{"fragment": "current incomplete opaque"}]}
        segment = self.store.append_private_segment(
            self.cid, 2, provider="anthropic", runtime="claude-code-local",
            wire_format="anthropic-messages-v1", source_id="current-fragment",
            compatible_runtimes=["claude-code-local"], response=current_response, complete=False)
        continuation = {**prior.continuation, "responses": [*prior.continuation["responses"], current_response]}
        self.store.set_continuation(self.cid, "anthropic", continuation)
        snapshot = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.continuation, prior.continuation)
        self.assertNotIn(segment["seq"], [s["seq"] for s in snapshot.private_segments])
        self.assertEqual(snapshot.source_private_segments[-1]["segment"]["response"], current_response)
        self.assertEqual(snapshot.source_continuations["anthropic"], continuation)
        # Current body verification is a separate owner claim. Changes still invalidate the receipt.
        altered = copy.deepcopy(continuation)
        altered["responses"][-1]["output"] = [{"fragment": "changed current opaque"}]
        self.store.set_continuation(self.cid, "anthropic", altered)
        changed = self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.assertTrue(changed.complete, changed.issues)
        self.assertNotEqual(snapshot.digest, changed.digest)
        # Current source declarations cannot hide a changed required historical block.
        altered["responses"][0]["output"][0]["signature"] = "changed historical signature"
        self.store.set_continuation(self.cid, "anthropic", altered)
        self.assertFalse(self.store.snapshot(self.cid, **TARGET, through_turn=1).complete)

    def test_current_capture_cannot_satisfy_missing_required_prior_source(self):
        self.seed_complete()
        self.store.append(self.cid, 2, "user", text="current", next_actor="agent")
        records = self.store.records(self.cid)
        next(record for record in records if record["type"] == "private_segment")["source_turn"] = 2
        snapshot = build_history_snapshot(records, **TARGET, through_turn=1)
        self.assertFalse(snapshot.complete)
        self.assertTrue(any("required_private_material_missing" in issue for issue in snapshot.issues))
        self.assertEqual(snapshot.current_exchange, [{"type": "user", "turn": 2, "text": "current"}])

    def test_zero_selector_before_first_settlement_does_not_fabricate_an_end(self):
        self.append("user", text="first current input", next_actor="agent")
        records = self.store.records(self.cid)
        selected = self.store.snapshot(self.cid, **TARGET, through_turn=0)
        self.assertTrue(selected.complete, selected.issues)
        self.assertEqual(selected.history_through_turn, 0)
        self.assertEqual(selected.public_history, [])
        self.assertEqual(selected.continuation["responses"], [])
        self.assertEqual(selected.current_exchange, [{"type": "user", "turn": 1, "text": "first current input"}])
        self.assertFalse(self.store.snapshot(self.cid, **TARGET).complete)
        self.assertEqual(self.store.records(self.cid), records)

    def test_selector_rejects_excluded_settled_turns_or_multiple_active_turns(self):
        self.seed_complete()
        before = self.store.records(self.cid)
        for invalid in (0, 2, -1, True):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.store.snapshot(self.cid, **TARGET, through_turn=invalid)
        self.assertEqual(self.store.records(self.cid), before)
        self.store.append(self.cid, 2, "user", text="later", next_actor="agent")
        self.store.append(self.cid, 2, "end", status="cancelled", next_actor="agent")
        with self.assertRaises(ValueError):
            self.store.snapshot(self.cid, **TARGET, through_turn=1)
        self.store.append(self.cid, 3, "user", text="active one", next_actor="agent")
        self.store.append(self.cid, 4, "user", text="active two", next_actor="agent")
        with self.assertRaises(ValueError):
            self.store.snapshot(self.cid, **TARGET, through_turn=2)
        self.assertFalse(self.store.snapshot(self.cid, **TARGET).complete)

    def test_selector_rejects_unsettled_turn_inside_selected_history(self):
        self.append("user", text="never ended", next_actor="agent")
        self.store.append(self.cid, 2, "user", text="later", next_actor="agent")
        self.store.append(self.cid, 2, "end", status="interrupted", next_actor="agent")
        records = self.store.records(self.cid)
        with self.assertRaises(ValueError):
            self.store.snapshot(self.cid, **TARGET, through_turn=2)
        self.assertEqual(self.store.records(self.cid), records)

    def test_transport_headers_are_not_a_private_response_capture(self):
        before = self.store.records(self.cid)
        with self.assertRaises(ValueError):
            self.segment({"anchor": 0, "public": [], "output": [], "headers": {"Authorization": "synthetic"}})
        self.assertEqual(self.store.records(self.cid), before)


if __name__ == "__main__":
    unittest.main()
