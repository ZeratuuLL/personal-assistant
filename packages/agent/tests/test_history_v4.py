"""Neutral v4 source metadata cannot manufacture semantic coverage or execution."""
import copy
import hashlib
import json
import unittest
from unittest.mock import patch

from packages.agent.context import (
    NativeHistoryUnavailable, build_history_snapshot, history_digest,
    history_evidence, migrate_continuation_v3, private_segment, public_history,
)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                                    allow_nan=False).encode()).hexdigest()


class V4SourceTests(unittest.TestCase):
    def legacy(self, provider="anthropic", text='{"text":"literal old JSON","calls":[]}'):
        self.provider = provider
        self.target = {"provider": provider, "runtime": provider + "-api",
                       "wire_format": "messages-2026-10-21" if provider == "anthropic" else "responses-v1"}
        self.user = "Return the required JSON response object."
        self.clock = {"role": "system" if provider == "anthropic" else "developer", "content": "UTC sample"}
        bootstrap = ({"system": "original policy", "tools": []} if provider == "anthropic"
                     else {"prefix": [{"role": "developer", "content": "original policy"}], "tools": []})
        source_input = [*bootstrap.get("prefix", []), {"role": "user", "content": self.user}, self.clock]
        output = ([{"type": "thinking", "signature": "original-signature", "thinking": "retained"},
                   {"type": "text", "text": text}] if provider == "anthropic"
                  else [{"type": "message", "id": "original-output-id", "role": "assistant",
                         "content": [{"type": "output_text", "text": text}]}])
        projected = [{"type": "assistant", "text": text}]
        response = {"anchor": 1, "public": projected, "input": source_input,
                    "output": output, "output_digest": digest(output)}
        state = {"version": 3, "provider": provider, "target": {"model": "original-model", "protocol": self.target["wire_format"]},
                 "bootstrap": bootstrap, "updates": [{"turn": 1, "anchor": 1, "item": self.clock}],
                 "context_updates": [{"turn": 1, "text": self.clock["content"]}],
                 "responses": [response], "input": source_input}
        segment = private_segment(**self.target, source_id="original-source", compatible_runtimes=(self.target["runtime"],),
                                  response={k: response[k] for k in ("anchor", "public", "output")}, complete=True)
        records = [{"seq": 1, "turn": 1, "type": "user", "text": self.user},
                   {"seq": 2, "turn": 1, "type": "private_segment", "source_turn": 1, "segment": segment},
                   {"seq": 3, "turn": 1, "type": "end", "status": "completed", "reply": text, "history": projected}]
        records[-1]["history_evidence"] = history_evidence(
            records, turn=1, source_id="original-proof", complete=True, segment_sequences=(2,))
        return records, state

    def snapshot(self, records, state, **kwargs):
        return build_history_snapshot(records, **self.target, continuations={self.provider: state}, **kwargs)

    def fresh(self, codec="named-json-v1"):
        records, old = self.legacy(text="answer")
        state = copy.deepcopy(old)
        state.update(version=4, protocol_config={"format": {"type": "json_schema"}, "tool_choice": "none"},
                     protocol_updates=[], generations=[
                         {"id": "12345678-1234-4234-8234-123456789abc", "codec": codec, "turn": 1, "anchor": 1}])
        state["responses"][0].update(codec=codec, generation_id=state["generations"][0]["id"])
        return records, state

    def test_v3_migration_retains_exact_source_bytes_ids_and_digests_without_decoding_json_text(self):
        records, original = self.legacy()
        before = json.dumps(original, separators=(",", ":"), ensure_ascii=False)
        old_snapshot = self.snapshot(records, original)
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("history is inert")):
            migrated = migrate_continuation_v3(self.provider, original, public_history(records))
            snapshot = self.snapshot(records, migrated)
        self.assertTrue(old_snapshot.complete, old_snapshot.issues)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(json.dumps(original, separators=(",", ":"), ensure_ascii=False), before)
        self.assertEqual(json.dumps(migrated["migration"]["source"], separators=(",", ":"), ensure_ascii=False), before)
        self.assertEqual(migrated["migration"]["digest"], history_digest(original))
        self.assertEqual(migrated["responses"][0], {**original["responses"][0],
                                                   "codec": "provider-native-v1", "generation_id": None})
        self.assertEqual(snapshot.public_history, old_snapshot.public_history)
        self.assertEqual(snapshot.public_history[1]["text"], '{"text":"literal old JSON","calls":[]}')
        self.assertEqual(snapshot.continuation, migrated)
        self.assertEqual(self.snapshot(records, json.loads(json.dumps(migrated))), snapshot)

    def test_declared_codec_never_forges_coverage_even_with_attested_canonical_facts(self):
        for codec in ("named-json-v1", "provider-native-v1"):
            records, state = self.fresh(codec)
            snapshot = self.snapshot(records, state)
            self.assertFalse(snapshot.complete)
            self.assertIn("continuation:anthropic:codec_projection_unverified", snapshot.issues)
            self.assertEqual(snapshot.source_continuations["anthropic"], state)
            with self.assertRaises(NativeHistoryUnavailable):
                _ = snapshot.continuation

    def test_unknown_or_missing_codecs_and_unallocated_generation_refuse(self):
        records, state = self.fresh()
        mutations = [
            lambda s: s["responses"][0].pop("codec"),
            lambda s: s["responses"][0].update(codec="guessed-from-json"),
            lambda s: s["responses"][0].update(generation_id=None),
            lambda s: s["generations"].clear(),
            lambda s: s["generations"][0].update(id="not-a-uuid"),
            lambda s: s["generations"][0].update(anchor=True),
            lambda s: s["generations"][0].update(turn=2),
            lambda s: s["generations"].append(copy.deepcopy(s["generations"][0])),
            lambda s: s["responses"].append(copy.deepcopy(s["responses"][0])),
        ]
        for mutate in mutations:
            changed = copy.deepcopy(state)
            mutate(changed)
            snapshot = self.snapshot(records, changed)
            self.assertFalse(snapshot.complete)
            self.assertIn("continuation:anthropic:invalid_v4_source", snapshot.issues)
            self.assertEqual(snapshot.source_continuations["anthropic"], changed)

    def test_migration_cannot_rewrite_legacy_prefix_projection_or_identifiers(self):
        records, original = self.legacy("openai")
        state = migrate_continuation_v3(self.provider, original, public_history(records))
        mutations = [
            lambda s: s["responses"][0]["output"][0].update(id="changed"),
            lambda s: s["responses"][0]["public"][0].update(text="decoded new meaning"),
            lambda s: s["responses"][0].update(generation_id="12345678-1234-4234-8234-123456789abc"),
            lambda s: s["bootstrap"]["prefix"][0].update(content="new bootstrap"),
            lambda s: s["input"].insert(1, {"role": "developer", "content": "inserted into old prefix"}),
            lambda s: s["migration"].update(digest="wrong"),
            lambda s: s["responses"].clear(),
        ]
        for mutate in mutations:
            changed = copy.deepcopy(state)
            mutate(changed)
            snapshot = self.snapshot(records, changed)
            self.assertFalse(snapshot.complete)
            self.assertIn("continuation:openai:invalid_v4_source", snapshot.issues)
        self.assertEqual(original["responses"][0]["output"][0]["id"], "original-output-id")

    def transition(self):
        records, original = self.legacy("openai", text="prior answer")
        state = migrate_continuation_v3(self.provider, original, public_history(records))
        records.append({"seq": 4, "turn": 2, "type": "user", "text": "next actual user"})
        output = original["responses"][0]["output"]
        prefix = [*original["input"], *output, {"role": "user", "content": "saved outcome"}]
        position = len(prefix)
        config = {"type": "configuration_update", "text": {"format": {"type": "json_schema"}}}
        clock = {"role": "developer", "content": "UTC next"}
        instruction = {"role": "developer", "content": self.user}
        state["input"] = [*prefix, config, {"role": "user", "content": "next actual user"}, clock, instruction]
        state["updates"].append({"turn": 2, "anchor": 3, "item": clock})
        state["context_updates"].append({"turn": 2, "text": "UTC next"})
        state["protocol_updates"] = [
            {"turn": 2, "anchor": 3, "kind": "configuration", "input_index": position, "item": config},
            {"turn": 2, "anchor": 3, "kind": "instruction", "input_index": position + 3, "item": instruction}]
        state["generations"] = [{"id": "abcdef01-2345-4678-9234-123456789abc",
                                 "codec": "named-json-v1", "turn": 2, "anchor": 3}]
        return records, state

    def test_configuration_before_next_user_and_instruction_after_utc_remain_in_original_positions(self):
        records, state = self.transition()
        snapshot = self.snapshot(records, state, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.source_continuations["openai"], state)
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": "UTC sample"},
                                                         {"turn": 2, "text": "UTC next"}])
        self.assertEqual([e["text"] for e in snapshot.current_exchange], ["next actual user"])
        self.assertEqual(snapshot.public_history[0]["text"], self.user)
        self.assertTrue(json.loads(snapshot.payload)["continuation_source_only"])
        with self.assertRaises(NativeHistoryUnavailable):
            _ = snapshot.continuation
        for index in (0, 1):
            bad = copy.deepcopy(state)
            bad["protocol_updates"][index]["input_index"] += 1
            result = self.snapshot(records, bad, through_turn=1)
            self.assertFalse(result.complete)
            self.assertIn("continuation:openai:invalid_v4_source", result.issues)

    def test_pending_generation_survives_crash_and_finalized_uncertainty_stays_unsettled(self):
        records, state = self.transition()
        before = self.snapshot(records, state, through_turn=1)
        restored = self.snapshot(json.loads(json.dumps(records)), json.loads(json.dumps(state)), through_turn=1)
        self.assertEqual(restored, before)
        records.append({"seq": 5, "turn": 2, "type": "end", "status": "interrupted"})
        snapshot = self.snapshot(records, state)
        self.assertFalse(snapshot.complete)
        self.assertIn("continuation:openai:generation_unsettled", snapshot.issues)
        self.assertEqual(snapshot.source_continuations["openai"]["generations"], state["generations"])
        self.assertEqual(snapshot.public_history[-1]["status"], "interrupted")

    def test_partial_rejected_and_refused_raw_responses_never_gain_a_reply_or_coverage(self):
        for disposition in ("incomplete", "protocol_error", "refused"):
            records, state = self.transition()
            output = [{"type": "message", "role": "assistant",
                       "content": [{"type": "output_text", "text": '{"text":"partial","calls":['}]}]
            response = {"anchor": 3, "public": [], "input": copy.deepcopy(state["input"]), "output": output,
                        "output_digest": digest(output), "codec": "named-json-v1",
                        "generation_id": state["generations"][0]["id"], "disposition": disposition}
            state["responses"].append(response)
            records.append({"seq": 5, "turn": 2, "type": "end", "status": "cancelled"})
            snapshot = self.snapshot(records, state)
            self.assertFalse(snapshot.complete)
            self.assertIn("continuation:openai:response_incomplete", snapshot.issues)
            self.assertEqual(snapshot.source_continuations["openai"]["responses"][-1], response)
            self.assertFalse(any(e["type"] == "assistant" and e["turn"] == 2 for e in snapshot.public_history))
            bad = copy.deepcopy(state)
            bad["responses"][-1]["public"] = [{"type": "assistant", "text": "invented reply"}]
            self.assertIn("continuation:openai:invalid_v4_source", self.snapshot(records, bad).issues)

    def test_v3_does_not_accept_v4_fields_and_unknown_version_never_migrates(self):
        records, old = self.legacy()
        changed = copy.deepcopy(old)
        changed["responses"][0]["codec"] = "named-json-v1"
        self.assertIn("continuation:anthropic:invalid_v3_source", self.snapshot(records, changed).issues)
        with self.assertRaises(ValueError):
            migrate_continuation_v3(self.provider, changed, public_history(records))
        changed = copy.deepcopy(old)
        changed["version"] = 5
        self.assertFalse(self.snapshot(records, changed).complete)

    def test_protocol_metadata_changes_digest_without_becoming_neutral_utc(self):
        records, state = self.fresh()
        original = self.snapshot(records, state)
        changed = copy.deepcopy(state)
        changed["protocol_config"]["tool_choice"] = "different"
        updated = self.snapshot(records, changed)
        self.assertNotEqual(updated.digest, original.digest)
        self.assertEqual(updated.owned_context_updates, original.owned_context_updates)
        self.assertEqual(updated.public_history, original.public_history)


if __name__ == "__main__":
    unittest.main()
