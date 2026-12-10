"""Tagged capture containers and generic history checks, not native activation."""
import copy
from dataclasses import FrozenInstanceError
import hashlib
import json
from pathlib import Path
import shutil
import unittest
import uuid
from unittest.mock import patch

from packages.agent.context import (
    build_history_snapshot, history_evidence, history_import_fields, private_segment,
)
from packages.agent.runtimes.base import NativeCapture, native_item_matches
from packages.agent.store import Store

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "openai-capture-tests"
PAIR = {"provider": "openai", "wire_format": "openai-native-v1"}
TARGET = {**PAIR, "runtime": "codex-local"}


class OpenAICaptureTests(unittest.TestCase):
    user = "Synthetic request"
    clock = "Current date and time (UTC): 2026-12-10T01:02:03Z"

    def capture(self, **changes):
        reasoning = {"type": "reasoning", "id": "reasoning-original", "summary": [],
                     "encrypted_content": "synthetic-opaque"}
        message = {"type": "message", "id": "message-original", "status": "completed", "role": "assistant",
                   "content": [{"type": "output_text", "text": "Synthetic answer", "annotations": []}]}
        values = dict(
            **PAIR, model="synthetic-model",
            projected_prefix={"instructions": "synthetic policy", "tools": [],
                              "input": [{"role": "user", "content": self.user},
                                        {"role": "developer", "content": self.clock}]},
            source_response={"id": "response-original", "object": "response", "status": "completed",
                             "model": "synthetic-model", "output": [reasoning, message],
                             "usage": {"input_tokens": 2, "output_tokens": 3, "total_tokens": 5}},
            context_updates=({"turn": 1, "text": self.clock},),
            context_bindings=({"turn": 1, "user_message_index": 0, "update_message_index": 1},))
        values.update(changes)
        return NativeCapture(**values)

    def records(self, capture=None):
        capture = self.capture() if capture is None else capture
        public = [{"type": "assistant", "text": "Synthetic answer"}]
        segment = private_segment(
            **TARGET, source_id="source-original", compatible_runtimes=("codex-local",),
            response={"anchor": 1, "public": public, "output": capture.source_response["output"]}, complete=True)
        records = [{"seq": 1, "turn": 1, "type": "user", "text": self.user},
                   {"seq": 2, "turn": 1, "type": "private_segment", "source_turn": 1,
                    "segment": segment, "capture": capture.to_dict()},
                   {"seq": 3, "turn": 1, "type": "end", "status": "completed",
                    "reply": "Synthetic answer", "history": public}]
        self.attest(records)
        return records

    def attest(self, records):
        records[2]["history_evidence"] = history_evidence(
            records, turn=1, source_id="exact-source", complete=True, segment_sequences=(2,))

    def test_v1_bytes_defaults_and_legacy_prefix_are_unchanged(self):
        document = {"version": 1, "model": "legacy-model", "projected_prefix": {
                        "system": "old policy", "tools": [], "messages": [{"role": "user", "content": "old user"}]},
                    "source_response": {"content": []}, "context_updates": [], "context_bindings": []}
        expected = json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                              allow_nan=False).encode()
        restored = NativeCapture.from_dict(document)
        explicit_default = NativeCapture(
            **{k: v for k, v in document.items() if k != "version"}, provider=None, wire_format=None)
        self.assertEqual(restored.payload, expected)
        self.assertEqual(explicit_default.payload, expected)
        self.assertEqual(hashlib.sha256(restored.payload).digest(), hashlib.sha256(expected).digest())
        self.assertIsNone(restored.declared_pair)
        self.assertFalse(hasattr(restored, "provider"))
        self.assertFalse(hasattr(restored, "wire_format"))
        self.assertEqual(restored.items, document["projected_prefix"]["messages"])
        self.assertNotIn("provider", restored.to_dict())
        self.assertNotIn("wire_format", restored.to_dict())

    def test_v2_round_trip_accessors_and_snapshot_retain_exact_opaque_and_source(self):
        capture = self.capture(account_binding="native-account-v1:sha256:" + "a" * 64)
        restored = NativeCapture.from_dict(json.loads(capture.payload))
        self.assertEqual(restored, capture)
        self.assertEqual(restored.to_dict()["version"], 2)
        self.assertEqual(restored.declared_pair, ("openai", "openai-native-v1"))
        self.assertEqual(restored.user_text(0), self.user)
        self.assertEqual(restored.update_text(1), self.clock)
        self.assertIsNone(restored.user_text(1))
        self.assertIsNone(restored.update_text(0))
        self.assertIsNone(restored.user_text(-1))
        self.assertIsNone(restored.user_text(True))
        self.assertIsNone(restored.update_text(99))
        restored.items[0]["content"] = "mutation"
        restored.source_response["output"][0]["encrypted_content"] = "mutation"
        self.assertEqual(restored.payload, capture.payload)
        self.assertNotIn("synthetic-opaque", repr(capture))
        with self.assertRaises(FrozenInstanceError):
            capture.payload = b"changed"
        records = self.records(capture)
        snapshot = build_history_snapshot(records, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": self.clock}])
        self.assertEqual(snapshot.source_private_segments[0]["capture"], capture.to_dict())
        self.assertEqual(snapshot.continuation["responses"][0]["output"], capture.source_response["output"])
        self.assertEqual(build_history_snapshot(json.loads(json.dumps(records)), **TARGET), snapshot)

    def test_wrong_pair_prefix_version_or_response_shape_is_rejected(self):
        for pair in ((None, "openai-native-v1"), ("openai", None), ("openai", "responses-v1"),
                     ("anthropic", "anthropic-native-v1")):
            with self.subTest(pair=pair), self.assertRaises(ValueError):
                self.capture(provider=pair[0], wire_format=pair[1])
        for changes in (
                {"projected_prefix": {"system": "wrong", "tools": [], "messages": []}},
                {"projected_prefix": {"instructions": [], "tools": [], "input": []}},
                {"projected_prefix": {"instructions": "policy", "tools": [], "input": [], "messages": []}},
                {"source_response": {"content": []}}, {"source_response": {"output": {}}}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.capture(**changes)
        for changes in ({"version": 3}, {"version": True}, {"version": 1},
                        {"provider": "anthropic"}, {"wire_format": "responses-v1"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                NativeCapture.from_dict({**self.capture().to_dict(), **changes})

    def test_wrong_bound_item_shapes_are_invalid_source_without_normalization(self):
        variants = [
            (0, {"role": "user", "content": [{"type": "input_text", "text": self.user}]}),
            (0, {"type": "message", "role": "user", "content": self.user}),
            (0, {"role": "user", "content": self.user, "metadata": {}}),
            (1, {"role": "system", "content": self.clock}),
            (1, {"role": "developer", "content": [{"type": "input_text", "text": self.clock}]}),
            (1, {"role": "developer", "content": self.clock, "type": "message"}),
        ]
        for index, item in variants:
            with self.subTest(index=index, item=item):
                records = self.records()
                records[1]["capture"]["projected_prefix"]["input"][index] = item
                # Rebind the synthetic evidence to isolate shape validation.
                self.attest(records)
                capture = NativeCapture.from_dict(records[1]["capture"])
                self.assertIsNone(capture.user_text(index) if index == 0 else capture.update_text(index))
                snapshot = build_history_snapshot(records, **TARGET)
                self.assertFalse(snapshot.complete)
                self.assertIn("segment:2:owned_context_invalid", snapshot.issues)
                self.assertEqual(snapshot.source_private_segments[0]["capture"], records[1]["capture"])

    def test_explicit_capture_tags_must_match_outer_segment_even_without_clock_bindings(self):
        for bindings in (True, False):
            for changes in ({"provider": "anthropic"}, {"wire_format": "responses-v1"}):
                with self.subTest(bindings=bindings, changes=changes):
                    capture = self.capture() if bindings else self.capture(context_updates=(), context_bindings=())
                    records = self.records(capture)
                    records[1]["segment"].update(changes)
                    self.attest(records)
                    snapshot = build_history_snapshot(records, **{**TARGET, **changes})
                    self.assertFalse(snapshot.complete)
                    self.assertIn("segment:2:owned_context_invalid", snapshot.issues)
                    self.assertEqual(snapshot.source_private_segments[0]["capture"], capture.to_dict())

    def test_openai_native_outer_pair_requires_tagged_capture_and_import_rejects_mismatch(self):
        records = self.records()
        capture = records[1]["capture"]
        legacy = NativeCapture(
            model=capture["model"], projected_prefix={"system": "legacy", "tools": [],
                "messages": [{"role": "user", "content": self.user}]},
            source_response=capture["source_response"])
        records[1]["capture"] = legacy.to_dict()
        self.attest(records)
        snapshot = build_history_snapshot(records, **TARGET)
        self.assertFalse(snapshot.complete)
        self.assertIn("segment:2:owned_context_invalid", snapshot.issues)
        self.assertEqual(snapshot.source_private_segments[0]["capture"], legacy.to_dict())
        entries = ({"type": "user", "text": self.user},
                   {"type": "assistant", "text": "Synthetic answer"},
                   {"type": "turn_end", "status": "completed"})
        for saved in (records, self.records()):
            if saved is not records:
                saved[1]["segment"]["wire_format"] = "responses-v1"
                self.attest(saved)
            with self.assertRaises(ValueError):
                history_import_fields(saved, target_turn=1, source_id="mismatched-import",
                                      entries=entries, capture_sequences=(2,), through_seq=3)

    def test_only_observed_reasoning_null_addition_is_equivalent_and_original_is_unchanged(self):
        original = self.capture().source_response["output"][0]
        observed = {**original, "content": None}
        before = copy.deepcopy(original)
        self.assertTrue(native_item_matches(original, original))
        self.assertTrue(native_item_matches(original, observed))
        self.assertFalse(native_item_matches(observed, original))
        variants = [{**observed, "id": "other"}, {**observed, "summary": [{"text": "other"}]},
                    {**observed, "encrypted_content": "other"}, {**observed, "content": []},
                    {**observed, "extra": None}, {**observed, "type": "message"}]
        for variant in variants:
            self.assertFalse(native_item_matches(original, variant))
        missing_identity = {k: v for k, v in original.items() if k != "id"}
        self.assertFalse(native_item_matches(missing_identity, {**missing_identity, "content": None}))
        self.assertFalse(native_item_matches({**original, "extra": 0}, {**observed, "extra": False}))
        self.assertEqual(original, before)
        self.assertNotIn("content", original)

    def test_reasoning_id_omission_with_optional_null_content_is_pure(self):
        original = {**self.capture().source_response["output"][0], "status": "completed"}
        for additions in ({}, {"content": None}):
            observed = {key: value for key, value in original.items() if key != "id"} | additions
            before = copy.deepcopy((original, observed))
            self.assertTrue(native_item_matches(original, observed))
            self.assertEqual((original, observed), before)
            self.assertEqual(original["id"], "reasoning-original")
            self.assertFalse(native_item_matches(observed, original))

    def test_reasoning_id_omission_preserves_preexisting_content_exactly(self):
        for content in (None, [], [{"type": "reasoning_text", "text": "Synthetic reasoning"}]):
            original = {**self.capture().source_response["output"][0], "content": content}
            observed = {key: value for key, value in original.items() if key != "id"}
            self.assertTrue(native_item_matches(original, observed))
            self.assertFalse(native_item_matches(
                original, {key: value for key, value in observed.items() if key != "content"}))
            self.assertFalse(native_item_matches(original, {**observed, "content": "changed"}))

    def test_reasoning_id_omission_requires_nonempty_identity_encryption_and_summary(self):
        valid = self.capture().source_response["output"][0]
        for key in ("id", "encrypted_content"):
            for value in ("", None, 0, False, [], {}):
                original = {**valid, key: value}
                for additions in ({}, {"content": None}):
                    observed = {k: v for k, v in original.items() if k != "id"} | additions
                    with self.subTest(key=key, value=value, additions=additions):
                        self.assertFalse(native_item_matches(original, observed))
        for key in ("encrypted_content", "summary"):
            original = {k: v for k, v in valid.items() if k != key}
            for additions in ({}, {"content": None}):
                observed = {k: v for k, v in original.items() if k != "id"} | additions
                self.assertFalse(native_item_matches(original, observed))
        no_id = {k: v for k, v in valid.items() if k != "id"}
        self.assertFalse(native_item_matches(no_id, {**no_id, "content": None}))

    def test_reasoning_id_omission_cannot_drop_add_or_change_other_fields(self):
        original = {**self.capture().source_response["output"][0], "status": "completed", "extra": 0}
        without_id = {key: value for key, value in original.items() if key != "id"}
        for additions in ({}, {"content": None}):
            observed = without_id | additions
            for key in without_id:
                with self.subTest(omitted=key, additions=additions):
                    self.assertFalse(native_item_matches(
                        original, {k: v for k, v in observed.items() if k != key}))
            for changes in ({"id": "other-id"}, {"summary": [{"text": "changed"}]},
                            {"encrypted_content": "changed"}, {"status": "incomplete"},
                            {"new_field": None}, {"extra": False}, {"type": "message"},
                            {"content": []}):
                with self.subTest(changes=changes, additions=additions):
                    self.assertFalse(native_item_matches(original, observed | changes))
        self.assertFalse(native_item_matches(original, {**original, "id": "other-id"}))

    def function_call(self):
        return {"type": "function_call", "id": "output-id", "call_id": "call-id",
                "name": "weather", "arguments": '{"location":"Synthetic place","units":"metric"}',
                "status": "completed"}

    def test_function_call_output_id_may_be_omitted_without_mutating_either_item(self):
        for has_status in (True, False):
            original = self.function_call()
            if not has_status:
                original.pop("status")
            observed = {key: value for key, value in original.items() if key != "id"}
            before = copy.deepcopy((original, observed))
            self.assertTrue(native_item_matches(original, observed))
            self.assertEqual((original, observed), before)
            self.assertEqual(original["id"], "output-id")

    def test_function_call_id_change_or_reverse_addition_is_not_equivalent(self):
        original = self.function_call()
        self.assertFalse(native_item_matches(original, {**original, "id": "different-id"}))
        self.assertFalse(native_item_matches(
            {key: value for key, value in original.items() if key != "id"}, original))

    def test_function_call_omitting_status_or_any_other_key_is_not_equivalent(self):
        original = self.function_call()
        for omitted in set(original) - {"id"}:
            with self.subTest(omitted=omitted):
                self.assertFalse(native_item_matches(
                    original, {key: value for key, value in original.items() if key not in ("id", omitted)}))

    def test_function_call_adding_or_changing_any_other_field_is_not_equivalent(self):
        original = self.function_call()
        observed = {key: value for key, value in original.items() if key != "id"}
        for changes in ({"extra": None}, {"status": "incomplete"}, {"call_id": "other-call"},
                        {"name": "other-name"}, {"type": "message"}):
            with self.subTest(changes=changes):
                self.assertFalse(native_item_matches(original, {**observed, **changes}))
        self.assertFalse(native_item_matches(
            {**original, "extra": 0}, {**observed, "extra": False}))

    def test_function_call_argument_bytes_cannot_be_normalized(self):
        original = self.function_call()
        observed = {key: value for key, value in original.items() if key != "id"}
        for arguments in ('{"location": "Synthetic place", "units": "metric"}',
                          '{"units":"metric","location":"Synthetic place"}',
                          '{"location":"Different place","units":"metric"}'):
            with self.subTest(arguments=arguments):
                self.assertFalse(native_item_matches(original, {**observed, "arguments": arguments}))

    def test_other_item_types_cannot_omit_id(self):
        for item_type in ("reasoning", "message", "function_call_output"):
            original = {**self.function_call(), "type": item_type}
            observed = {key: value for key, value in original.items() if key != "id"}
            self.assertFalse(native_item_matches(original, observed))

    def test_function_call_missing_or_invalid_identity_and_arguments_cannot_omit_id(self):
        for field in ("id", "call_id", "name", "arguments"):
            values = (None, 0, False, [], {}) if field == "arguments" else ("", None, 0, False, [], {})
            for value in values:
                with self.subTest(field=field, value=value):
                    original = {**self.function_call(), field: value}
                    observed = {key: value for key, value in original.items() if key != "id"}
                    self.assertFalse(native_item_matches(original, observed))
            if field != "id":
                original = self.function_call()
                original.pop(field)
                observed = {key: value for key, value in original.items() if key != "id"}
                self.assertFalse(native_item_matches(original, observed))

    def test_v2_import_reads_exact_user_and_result_items_then_restores_without_execution(self):
        root = ROOT / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        cid = store.create("codex-local", "synthetic-model", "high")["id"]
        store.append(cid, 1, "user", text=self.user)
        store.append(cid, 1, "end", status="completed", reply="Synthetic answer")
        store.append(cid, 2, "user", text="Next actual user")
        call = {"type": "tool_call", "call_id": "historic-call", "name": "weather",
                "arguments": {"location": "Synthetic place"}}
        result = {"type": "tool_result", "call_id": call["call_id"], "result": "Synthetic result", "outcome": "completed"}
        reply = {"type": "assistant", "text": "Synthetic answer"}
        output = [{"type": "reasoning", "id": "historic-reasoning", "summary": [], "encrypted_content": "retained"},
                  {"type": "function_call", "id": "historic-output-id", "status": "completed", "call_id": call["call_id"],
                   "name": call["name"], "arguments": json.dumps(call["arguments"])}]
        prefix = self.capture().projected_prefix
        first_capture = self.capture(projected_prefix=prefix, source_response={"output": output})
        first = store.append_private_segment(
            cid, 2, **TARGET, source_turn=1, source_id="first", compatible_runtimes=("codex-local",),
            response={"anchor": 1, "public": [call], "output": output}, complete=True, capture=first_capture)
        prefix["input"].extend([*output, {"type": "function_call_output", "call_id": call["call_id"],
                                         "output": result["result"]}])
        second_capture = self.capture(projected_prefix=prefix)
        second = store.append_private_segment(
            cid, 2, **TARGET, source_turn=1, source_id="second", compatible_runtimes=("codex-local",),
            response={"anchor": 3, "public": [reply], "output": second_capture.source_response["output"]},
            complete=True, capture=second_capture)
        records = store.records(cid)
        entries = ({"type": "user", "text": self.user}, call, result, reply,
                   {"type": "turn_end", "status": "completed"})
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("history is inert")):
            store.import_public_history(cid, target_turn=1, source_id="captured-source", entries=entries,
                                        capture_sequences=(first["seq"], second["seq"]), through_seq=records[-1]["seq"])
            evidence = history_evidence(store.records(cid), turn=1, source_id="captured-proof", complete=True,
                                        segment_sequences=(first["seq"], second["seq"]))
            store.attest_history(cid, 1, evidence)
            snapshot = Store(root).snapshot(cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.public_history, [{"turn": 1, **entry} for entry in entries])
        self.assertEqual(store.records(cid)[:len(records)], records)
        self.assertEqual(snapshot.source_private_segments, [first, second])
        self.assertEqual(snapshot.owned_context_updates, [{"turn": 1, "text": self.clock}])
        self.assertEqual(Store(root).snapshot(cid, **TARGET, through_turn=1), snapshot)


if __name__ == "__main__":
    unittest.main()
