"""Private finalized admission receipts; no fixture executes a task."""
import copy
from pathlib import Path
import shutil
import unittest
import uuid
from unittest.mock import patch

from packages.agent.context import (
    admission_seal_for, build_context, build_history_snapshot, history_digest,
    history_evidence, history_import_fields, private_segment, public_history,
)
from packages.agent.runtimes.base import NativeCapture
from packages.agent.store import Store
from packages.domain_api.errors import not_started_summary
from packages.domain_api.invocation_channel import binding_for, execution_id

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "admission-seal-tests"
PAIR = {"provider": "anthropic", "wire_format": "anthropic-native-v1"}
TARGET = {**PAIR, "runtime": "claude-code-local"}


class AdmissionSealTests(unittest.TestCase):
    def records(self, *, admitted=False, outcome="completed", cid="synthetic-conversation"):
        scope = {"conversation_id": cid, "turn": 1, "launch_id": "synthetic-launch"}
        call = {"type": "tool_call", "call_id": "captured-call", "name": "weather",
                "arguments": {"location": "Synthetic place"}}
        output = [{"type": "tool_use", "id": call["call_id"], "name": call["name"], "input": call["arguments"]}]
        capture = NativeCapture(model="synthetic-model",
                                projected_prefix={"system": "policy", "tools": [],
                                                  "messages": [{"role": "user", "content": "Synthetic user"}]},
                                source_response={"content": output})
        records = [
            {"type": "user", "text": "Synthetic user"},
            {"type": "launch", "runtime": TARGET["runtime"], "launch_id": scope["launch_id"],
             "native_pair": PAIR, "invocation_scope": scope},
            {"type": "private_segment", "source_turn": 1, "capture": capture.to_dict(),
             "segment": private_segment(**TARGET, source_id="synthetic-source", compatible_runtimes=(TARGET["runtime"],),
                                        response={"anchor": 1, "public": [call], "output": output}, complete=True)},
        ]
        identity = execution_id(binding_for(scope, call["call_id"]))
        if admitted:
            begin = {"version": 1, "execution_id": identity, "binding": binding_for(scope, call["call_id"]),
                     "name": call["name"], "arguments": call["arguments"], "phase": "begin"}
            result = None if outcome == "uncertain" else {"status": "ok", "value": "Synthetic result"}
            terminal = {**begin, "phase": "result", "result": result, "outcome": outcome}
            records.extend([{**call, "invocation": begin},
                            {"type": "tool_result", "call_id": call["call_id"], "result": result,
                             "outcome": outcome, "invocation": terminal}])
        records.append({"type": "admission_seal", "launch_id": scope["launch_id"],
                        "seal": {"version": 1, "scope": scope, "drained": True,
                                 "admitted": [identity] if admitted else [], "through_seq": len(records)}})
        records.append({"type": "end", "status": "cancelled"})
        saved = [copy.deepcopy({"seq": i, "turn": 1, **record}) for i, record in enumerate(records, 1)]
        saved[-1]["history_evidence"] = history_evidence(
            saved, turn=1, source_id="provisional-proof", complete=False, segment_sequences=(3,))
        return saved

    def rebind_seal_reference(self, records):
        """Keep the commit valid when testing other seal/ledger conditions."""
        seal = next(record for record in records if record["type"] == "admission_seal")
        end = next(record for record in records if record["type"] == "end")
        references = end["history_evidence"]["source_records"]
        end["history_evidence"]["source_records"] = [
            ref for ref in references if ref["seq"] != seal["seq"]
        ] + [{"seq": seal["seq"], "digest": history_digest(seal)}]

    def import_fields(self, records, *, result=None, outcome="cancelled"):
        call = records[2]["segment"]["response"]["public"][0]
        entries = [{"type": "user", "text": "Synthetic user"}, call,
                   {"type": "tool_result", "call_id": call["call_id"],
                    "result": not_started_summary() if result is None else result, "outcome": outcome},
                   {"type": "turn_end", "status": "cancelled"}]
        return history_import_fields(records, target_turn=1, source_id="verified-export", entries=entries,
                                     capture_sequences=(3,), through_seq=records[-1]["seq"])

    def test_finalized_empty_and_admitted_seals_are_private_copies(self):
        for admitted in (False, True):
            records = self.records(admitted=admitted)
            before = copy.deepcopy(records)
            seal = admission_seal_for(records, 1)
            self.assertEqual(seal, records[-2]["seal"])
            seal["scope"]["conversation_id"] = "changed returned copy"
            self.assertEqual(records, before)
            self.assertIsNone(admission_seal_for(records[:-1], 1))
            self.assertEqual(admission_seal_for(records[:-1] + [records[-1]], 1), records[-2]["seal"])

    def test_incomplete_provisional_manifest_accepts_only_exact_end_and_commit(self):
        records = self.records()
        end = copy.deepcopy(records[-1])
        self.assertFalse(end["history_evidence"]["complete"])
        self.assertEqual(admission_seal_for(records[:-1] + [end], 1), records[-2]["seal"])
        self.assertIsNone(admission_seal_for(records[:-1], 1))
        end["seq"] += 1
        self.assertIsNone(admission_seal_for(records[:-1] + [end], 1))
        seal_ref = {"seq": records[-2]["seq"], "digest": history_digest(records[-2])}
        self.assertIn(seal_ref, records[-1]["history_evidence"]["source_records"])
        self.assertEqual(build_context(records), build_context(records[:-2] + [records[-1]]))

    def test_recovered_orphan_seal_stays_unknown_even_with_a_matching_manifest(self):
        records = self.records()
        orphan = records[:-1]
        self.assertIsNone(admission_seal_for(orphan, 1))
        recovered_end = {**copy.deepcopy(records[-1]), "recovered": True}
        recovered = orphan + [recovered_end]
        recovered_end["history_evidence"] = history_evidence(
            recovered, turn=1, source_id="recovery-cannot-certify", complete=False, segment_sequences=(3,))
        self.assertIsNone(admission_seal_for(recovered, 1))
        with self.assertRaises(ValueError):
            self.import_fields(recovered)

    def test_missing_malformed_or_wrong_end_seal_commitment_is_refused(self):
        for change in ("missing_evidence", "missing_refs", "wrong_type", "missing_seal",
                       "wrong_digest", "wrong_seq", "extra_ref_field"):
            records = self.records()
            end = records[-1]
            if change == "missing_evidence":
                end.pop("history_evidence")
            elif change == "missing_refs":
                end["history_evidence"].pop("source_records")
            elif change == "wrong_type":
                end["history_evidence"]["source_records"] = {}
            else:
                references = end["history_evidence"]["source_records"]
                reference = next(ref for ref in references if ref["seq"] == records[-2]["seq"])
                if change == "missing_seal":
                    references.remove(reference)
                elif change == "wrong_digest":
                    reference["digest"] = "wrong"
                elif change == "wrong_seq":
                    reference["seq"] += 10
                else:
                    reference["extra"] = None
            self.assertIsNone(admission_seal_for(records, 1), change)
            with self.assertRaises(ValueError):
                self.import_fields(records)

    def test_untagged_anthropic_and_tagged_openai_use_their_outer_launch_pair(self):
        for admitted in (False, True):
            records = self.records(admitted=admitted)
            original_capture = copy.deepcopy(records[2]["capture"])
            self.assertIsNone(NativeCapture.from_dict(original_capture).declared_pair)
            self.assertIsNotNone(admission_seal_for(records, 1))
            self.assertEqual(records[2]["capture"], original_capture)
            pair = {"provider": "openai", "wire_format": "openai-native-v1"}
            records[1].update(native_pair=pair, runtime="codex-local")
            segment = records[2]["segment"]
            segment.update(**pair, runtime="codex-local", compatible_runtimes=["codex-local"],
                           required_runtimes=["codex-local"])
            call = segment["response"]["public"][0]
            output = [{"type": "function_call", "id": "output-id", "call_id": call["call_id"],
                       "name": call["name"], "arguments": '{"location":"Synthetic place"}'}]
            segment["response"]["output"] = output
            records[2]["capture"] = NativeCapture(
                **pair, model="synthetic-model",
                projected_prefix={"instructions": "policy", "tools": [],
                                  "input": [{"role": "user", "content": "Synthetic user"}]},
                source_response={"output": output}).to_dict()
            self.assertIsNotNone(admission_seal_for(records, 1))
            if not admitted:
                self.assertEqual(self.import_fields(records)["entries"][2]["result"], not_started_summary())

    def test_empty_admission_still_requires_exact_scope_and_native_launch(self):
        for key, value in (("conversation_id", "other"), ("turn", 2), ("launch_id", "other")):
            records = self.records()
            records[-2]["seal"]["scope"][key] = value
            self.rebind_seal_reference(records)
            self.assertIsNone(admission_seal_for(records, 1), key)
        for change in ("no_scope", "no_pair", "api_pair", "launch_id", "record_launch", "scope_turn"):
            records = self.records()
            if change == "no_scope":
                records[1].pop("invocation_scope")
            elif change == "no_pair":
                records[1].pop("native_pair")
            elif change == "api_pair":
                records[1]["native_pair"] = {"provider": "anthropic", "wire_format": "messages-2026-10-21"}
            elif change == "launch_id":
                records[1]["launch_id"] = "other"
            elif change == "record_launch":
                records[-2]["launch_id"] = "other"
            else:
                records[1]["invocation_scope"]["turn"] = True
            self.rebind_seal_reference(records)
            self.assertIsNone(admission_seal_for(records, 1), change)

    def test_invalid_seal_version_drain_fence_position_or_duplicate_is_refused(self):
        for key, value in (("version", 2), ("version", True), ("drained", False), ("drained", 1),
                           ("through_seq", 1), ("through_seq", True), ("admitted", ["unknown"]),
                           ("admitted", ["x", "x"]), ("admitted", ["z", "a"]), ("extra", None)):
            records = self.records()
            records[-2]["seal"][key] = value
            self.rebind_seal_reference(records)
            self.assertIsNone(admission_seal_for(records, 1), (key, value))
        for kind in ("usage", "admission_seal", "launch", "end"):
            records = self.records()
            inserted = {"seq": 5, "turn": 1, "type": kind}
            records.insert(-1, inserted)
            records[-1]["seq"] = 6
            self.assertIsNone(admission_seal_for(records, 1), kind)
        records = self.records()
        records[-1]["status"] = "running"
        self.assertIsNone(admission_seal_for(records, 1))

    def test_admitted_set_requires_all_bound_begins_terminal_results_and_captured_calls(self):
        for change in ("missing_result", "unknown_outcome", "extra_result", "late_call", "wrong_scope",
                       "bool_turn", "wrong_id", "wrong_name", "wrong_args", "uncaptured_call",
                       "incomplete_capture", "missing_capture", "wrong_pair", "raw_capture_changed",
                       "unlisted_begin", "listed_unknown", "result_changed"):
            records = self.records(admitted=True)
            call, result, seal = records[3:6]
            if change == "missing_result":
                records.pop(4)
            elif change == "unknown_outcome":
                result["outcome"] = "unknown"
            elif change == "extra_result":
                records.insert(5, {**copy.deepcopy(result), "seq": result["seq"]})
            elif change == "late_call":
                records.append({**copy.deepcopy(call), "seq": 8})
            elif change == "wrong_scope":
                call["invocation"]["binding"]["conversation_id"] = "other"
            elif change == "bool_turn":
                call["invocation"]["binding"]["turn"] = True
            elif change == "wrong_id":
                call["invocation"]["execution_id"] = "other"
            elif change == "wrong_name":
                call["invocation"]["name"] = "other"
            elif change == "wrong_args":
                call["invocation"]["arguments"] = {"location": "other"}
            elif change == "uncaptured_call":
                records[2]["segment"]["response"]["public"] = []
            elif change == "incomplete_capture":
                records[2]["segment"]["complete"] = False
            elif change == "missing_capture":
                records[2].pop("capture")
            elif change == "wrong_pair":
                records[2]["segment"]["wire_format"] = "other"
            elif change == "raw_capture_changed":
                records[2]["capture"]["source_response"]["content"] = []
            elif change == "unlisted_begin":
                seal["seal"]["admitted"] = []
            elif change == "listed_unknown":
                seal["seal"]["admitted"].append("unknown")
                seal["seal"]["admitted"].sort()
            else:
                result["invocation"]["result"] = "other"
            if change in ("missing_result", "extra_result"):
                # Preserve a valid record/fence layout to isolate ledger defects.
                for sequence, record in enumerate(records, 1):
                    record["seq"] = sequence
                    if record["type"] == "admission_seal":
                        record["seal"]["through_seq"] = sequence - 1
            self.rebind_seal_reference(records)
            self.assertIsNone(admission_seal_for(records, 1), change)

    def test_durable_uncertainty_stays_uncertain_and_cannot_be_imported_as_not_started(self):
        records = self.records(admitted=True, outcome="uncertain")
        self.assertIsNotNone(admission_seal_for(records, 1))
        records[4].pop("invocation")  # Existing runner settlement can record null uncertainty.
        self.assertIsNotNone(admission_seal_for(records, 1))
        self.assertEqual(public_history(records)[2]["outcome"], "uncertain")
        with self.assertRaises(ValueError):
            self.import_fields(records)

    def test_only_excluded_complete_captured_call_gets_exact_not_started_outcome(self):
        records = self.records()
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("must remain inert")):
            fields = self.import_fields(records)
        seal = records[-2]
        self.assertEqual(fields["admission_seal"], {"seq": seal["seq"], "digest": history_digest(seal)})
        self.assertEqual(fields["entries"][2]["result"], not_started_summary())
        for result, outcome in ((not_started_summary(), "failed"), (not_started_summary(), "uncertain"),
                                ({**not_started_summary(), "message": "different"}, "cancelled"),
                                ({**not_started_summary(), "extra": None}, "cancelled"),
                                ({"status": "error", "error": "stopped"}, "cancelled")):
            with self.subTest(result=result, outcome=outcome), self.assertRaises(ValueError):
                self.import_fields(records, result=result, outcome=outcome)
        for change in ("missing_seal", "incomplete_capture", "unknown_scope"):
            changed = copy.deepcopy(records)
            if change == "missing_seal":
                changed.pop(-2)
            elif change == "incomplete_capture":
                changed[2]["segment"]["complete"] = False
            else:
                changed[1].pop("invocation_scope")
            with self.assertRaises(ValueError):
                self.import_fields(changed)

    def test_sealed_not_started_import_preserves_captured_argument_types(self):
        variants = ((1, True), (0, False), (True, 1), (1, 1.0), (1, "1"),
                    ({"nested": [1, False]}, {"nested": [True, 0]}))
        for original, substituted in variants:
            with self.subTest(original=original, substituted=substituted):
                records = self.records()
                arguments = {"latitude": original}
                source = records[2]
                source["segment"]["response"]["public"][0]["arguments"] = copy.deepcopy(arguments)
                source["segment"]["response"]["output"][0]["input"] = copy.deepcopy(arguments)
                source["capture"]["source_response"]["content"][0]["input"] = copy.deepcopy(arguments)
                records[-1]["history_evidence"] = history_evidence(
                    records, turn=1, source_id="typed-source", complete=False, segment_sequences=(3,))
                before = history_digest(records)
                valid = self.import_fields(records)
                self.assertIn("admission_seal", valid)
                entries = copy.deepcopy(valid["entries"])
                entries[1]["arguments"]["latitude"] = substituted
                with self.assertRaises(ValueError):
                    history_import_fields(records, target_turn=1, source_id="typed-import", entries=entries,
                                          capture_sequences=(3,), through_seq=records[-1]["seq"])
                self.assertEqual(history_digest(records), before)

    def test_import_preserves_durable_completed_result_types_without_refinement(self):
        for original, substituted in ((1, True), (0, False), (False, 0), (1, 1.0),
                                      ({"nested": [1]}, {"nested": [True]})):
            with self.subTest(original=original, substituted=substituted):
                records = self.records(admitted=True)
                result = {"value": original}
                records[4]["result"] = copy.deepcopy(result)
                records[4]["invocation"]["result"] = copy.deepcopy(result)
                records[-1]["history_evidence"] = history_evidence(
                    records, turn=1, source_id="typed-ledger", complete=False, segment_sequences=(3,))
                before = history_digest(records)
                valid = self.import_fields(records, result=result, outcome="completed")
                self.assertEqual(valid["refines"], [])
                with self.assertRaises(ValueError):
                    self.import_fields(records, result={"value": substituted}, outcome="completed")
                self.assertEqual(history_digest(records), before)

    def test_source_import_object_key_order_is_irrelevant_and_inputs_stay_unchanged(self):
        records = self.records(admitted=True)
        arguments = {"latitude": 1, "options": {"enabled": True, "limit": 2}}
        source = records[2]
        source["segment"]["response"]["public"][0]["arguments"] = copy.deepcopy(arguments)
        source["segment"]["response"]["output"][0]["input"] = copy.deepcopy(arguments)
        source["capture"]["source_response"]["content"][0]["input"] = copy.deepcopy(arguments)
        records[3]["arguments"] = copy.deepcopy(arguments)
        records[3]["invocation"]["arguments"] = copy.deepcopy(arguments)
        records[4]["invocation"]["arguments"] = copy.deepcopy(arguments)
        result = {"value": 1, "details": {"enabled": False, "count": 0}}
        records[4]["result"] = copy.deepcopy(result)
        records[4]["invocation"]["result"] = copy.deepcopy(result)
        records[-1]["history_evidence"] = history_evidence(
            records, turn=1, source_id="ordered-source", complete=False, segment_sequences=(3,))
        valid = self.import_fields(records, result=result, outcome="completed")
        entries = copy.deepcopy(valid["entries"])
        entries[1]["arguments"] = {"options": {"limit": 2, "enabled": True}, "latitude": 1}
        entries[2]["result"] = {"details": {"count": 0, "enabled": False}, "value": 1}
        before = history_digest({"records": records, "entries": entries})
        reordered = history_import_fields(
            records, target_turn=1, source_id=valid["source_id"], entries=entries,
            capture_sequences=(3,), through_seq=records[-1]["seq"])
        self.assertEqual(reordered["reconciliation_digest"], valid["reconciliation_digest"])
        self.assertEqual(history_digest({"records": records, "entries": entries}), before)

    def test_saved_end_exchange_cannot_hide_a_type_changed_call(self):
        records = self.records()
        source = records[2]
        source["segment"]["response"]["public"][0]["arguments"] = {"latitude": True}
        source["segment"]["response"]["output"][0]["input"] = {"latitude": True}
        source["capture"]["source_response"]["content"][0]["input"] = {"latitude": True}
        fields = self.import_fields(records)
        records[-1].update(status="completed", reply="", history=copy.deepcopy(fields["entries"][1:-1]))
        records[-1]["history"][0]["arguments"] = {"latitude": 1}
        entries = copy.deepcopy(fields["entries"])
        entries[-1]["status"] = "completed"
        with self.assertRaises(ValueError):
            history_import_fields(records, target_turn=1, source_id="typed-end", entries=entries,
                                  capture_sequences=(3,), through_seq=records[-1]["seq"])

    def test_captured_not_started_text_does_not_replace_a_seal(self):
        records = self.records()
        records.pop(-2)
        import json
        content = json.dumps({"result": not_started_summary(), "outcome": "cancelled"},
                             ensure_ascii=False, separators=(",", ":"))
        records[2]["capture"]["projected_prefix"]["messages"].append({
            "role": "user", "content": [{"type": "tool_result", "tool_use_id": "captured-call",
                                        "content": content, "is_error": True}]})
        with self.assertRaises(ValueError):
            self.import_fields(records)

    def test_seal_is_committed_in_end_evidence_without_changing_public_context(self):
        records = self.records()
        without_seal = [record for record in records if record["type"] != "admission_seal"]
        self.assertEqual(public_history(records), public_history(without_seal))
        self.assertEqual(history_digest(public_history(records)), history_digest(public_history(without_seal)))
        self.assertEqual(build_context(records), build_context(without_seal))
        evidence = history_evidence(records, turn=1, source_id="proof", complete=True, segment_sequences=(3,))
        self.assertIn(records[-2]["seq"], [ref["seq"] for ref in evidence["source_records"]])
        records[-1]["history_evidence"] = evidence
        for change in ("mutated", "removed"):
            changed = copy.deepcopy(records)
            if change == "mutated":
                changed[-2]["seal"]["drained"] = False
            else:
                changed.pop(-2)
            snapshot = build_history_snapshot(changed, **TARGET)
            self.assertIn("turn:1:source_evidence_changed", snapshot.issues)

    def test_import_commitment_rejects_seal_mutation_removal_and_later_seal(self):
        records = self.records()
        fields = self.import_fields(records)
        records.append({"seq": 6, "turn": 1, "type": "history_import", **fields})
        self.assertEqual(public_history(records)[2]["result"], not_started_summary())
        for change in ("mutation", "removal", "late", "reference", "reference_removed"):
            changed = copy.deepcopy(records)
            if change == "mutation":
                changed[3]["seal"]["scope"]["conversation_id"] = "other"
            elif change == "removal":
                changed.pop(3)
            elif change == "late":
                changed.append({**copy.deepcopy(changed[3]), "seq": 7})
            elif change == "reference":
                changed[-1]["admission_seal"]["digest"] = "other"
            else:
                changed[-1].pop("admission_seal")
            with self.subTest(change=change), self.assertRaises(ValueError):
                public_history(changed)

    def test_store_binds_actual_conversation_and_restores_dependent_import(self):
        root = ROOT / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        cid = store.create(TARGET["runtime"], "synthetic-model", "high")["id"]
        records = self.records(cid=cid)
        for record in records:
            store.append(cid, record["turn"], record["type"],
                         **{k: v for k, v in record.items() if k not in ("seq", "turn", "type")})
        fields = self.import_fields(records)
        args = {key: fields[key] for key in ("target_turn", "source_id", "entries", "capture_sequences",
                                           "through_seq", "refines")}
        imported = store.import_public_history(cid, **args)
        self.assertEqual(Store(root).import_public_history(cid, **args), imported)
        self.assertEqual(public_history(Store(root).records(cid))[2]["result"], not_started_summary())
        other = store.create(TARGET["runtime"], "synthetic-model", "high")["id"]
        for record in records:
            store.append(other, record["turn"], record["type"],
                         **{k: v for k, v in record.items() if k not in ("seq", "turn", "type")})
        before = store.records(other)
        with self.assertRaises(ValueError):
            store.import_public_history(other, **args)
        self.assertEqual(store.records(other), before)


if __name__ == "__main__":
    unittest.main()
