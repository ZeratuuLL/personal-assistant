"""Source-bound partial text recovery, without a producer or live-runtime claim."""
import base64
import copy
import hashlib
import json
from pathlib import Path
import shutil
import unittest
import uuid
from unittest.mock import patch

from packages.agent.context import (
    admission_seal_for, build_context, build_history_snapshot, history_digest, history_evidence,
    history_import_fields, private_segment, public_history, _request_admission_for, _request_admission_accounted,
)
from packages.agent.native_partial import (
    decode_text_prefix, make_observation, validate_observation, make_request_admission, validate_request_admission,
)
from packages.agent.runtimes.base import NativeCapture
from packages.agent.runtimes.native_journal import _visible_tools
from packages.agent.store import Store, messages
from packages.domain_api.invocation_channel import binding_for, execution_id

ROOT = Path(__file__).resolve().parents[3] / ".dev" / "partial-history-tests"
TARGET = {"provider": "anthropic", "runtime": "claude-code-local", "wire_format": "anthropic-native-v1"}
MODEL = "synthetic-model"
ACCOUNT = "native-account-v1:sha256:" + "a" * 64


def frame(kind, **fields):
    return ("event: " + kind + "\ndata: " + json.dumps({"type": kind, **fields}) + "\n\n").encode()


def raw_prefix(*, stopped=True):
    raw = frame("message_start", message={"id": "synthetic-response", "type": "message",
                "role": "assistant", "model": MODEL, "content": [], "stop_reason": None,
                "stop_sequence": None, "usage": {}})
    raw += frame("ping")
    raw += frame("content_block_start", index=0, content_block={"type": "text", "text": "c"})
    raw += frame("content_block_delta", index=0, delta={"type": "text_delta", "text": "1"})
    if stopped:
        raw += frame("content_block_stop", index=0)
    return raw


def reference(record):
    return {"seq": record["seq"], "digest": history_digest(record)}


class PartialHistoryTests(unittest.TestCase):
    def fixture(self, *, cid="synthetic-cid", prior=False, stopped=True, shown=None, required=None, selection=MODEL):
        scope = {"conversation_id": cid, "turn": 1, "launch_id": "synthetic-launch"}
        records = []
        def append(kind, **fields):
            record = {"seq": len(records) + 1, "turn": 1, "type": kind, **copy.deepcopy(fields)}
            records.append(record)
            return record
        user = append("user", text="Synthetic user")
        launch = append("launch", runtime=TARGET["runtime"], model=selection, launch_id=scope["launch_id"],
                        invocation_scope=scope, native_pair={k: TARGET[k] for k in ("provider", "wire_format")})
        updates = [{"turn": 1, "text": "Synthetic UTC update"}]
        bindings = [{"turn": 1, "user_message_index": 0, "update_message_index": 1}]
        request = {"model": MODEL, "system": "Synthetic policy", "tools": _visible_tools([]), "stream": True,
                   "messages": [{"role": "user", "content": user["text"]},
                                {"role": "system", "content": updates[0]["text"]}]}
        entries = [{"type": "user", "text": user["text"]}]
        before = build_history_snapshot(records, **TARGET, through_turn=0)
        first_generation = {"id": str(uuid.UUID(int=1)), "ordinal": 1, "scope": scope,
                            "launch": reference(launch), "request": copy.deepcopy(request),
                            "request_digest": history_digest(request),
                            "admission": {"sequence": before.sequence, "digest": before.digest,
                                          "snapshot": json.loads(before.payload)},
                            "prior_captures": [], "account_binding": ACCOUNT,
                            "context_updates": updates, "context_bindings": bindings}
        receipt_capture = NativeCapture(
            model=MODEL, account_binding=ACCOUNT,
            projected_prefix={k: request[k] for k in ("system", "tools", "messages")},
            source_response=make_request_admission(generation=first_generation, user=reference(user)),
            context_updates=tuple(updates), context_bindings=tuple(bindings))
        receipt = append("private_segment", source_turn=1,
                         segment=private_segment(**TARGET, source_id="request-source",
                             compatible_runtimes=(TARGET["runtime"],), required_runtimes=(),
                             response={"anchor": 1, "public": [], "output": []}, complete=False),
                         capture=receipt_capture.to_dict())
        prior_records = []
        if prior:
            call = {"type": "tool_call", "call_id": "actual-call", "name": "weather",
                    "arguments": {"location": "Synthetic place"}}
            output = [{"type": "text", "text": "before"},
                      {"type": "thinking", "thinking": "private synthetic", "signature": "unchanged-signature"},
                      {"type": "tool_use", "id": call["call_id"], "name": call["name"], "input": call["arguments"]}]
            first_public = [{"type": "assistant", "text": "before\n\n"}, call]
            capture = NativeCapture(model=MODEL, account_binding=ACCOUNT,
                                    projected_prefix={k: request[k] for k in ("system", "tools", "messages")},
                                    source_response={"id": "complete-response", "model": MODEL, "content": output,
                                                     "stop_reason": "tool_use"},
                                    context_updates=tuple(updates), context_bindings=tuple(bindings))
            segment = private_segment(**TARGET, source_id="native-response-" + uuid.UUID(first_generation["id"]).hex,
                                      compatible_runtimes=(TARGET["runtime"],),
                                      required_runtimes=required,
                                      response={"anchor": 1, "public": first_public, "output": output}, complete=True)
            prior_records.append(append("private_segment", source_turn=1, segment=segment, capture=capture.to_dict()))
            binding = binding_for(scope, call["call_id"])
            begin = {"version": 1, "phase": "begin", "binding": binding, "execution_id": execution_id(binding),
                     "name": call["name"], "arguments": call["arguments"]}
            append("tool_call", **{k: v for k, v in call.items() if k != "type"}, invocation=begin)
            result = {"type": "tool_result", "call_id": call["call_id"], "result": {"value": 1}, "outcome": "completed"}
            append("tool_result", **{k: v for k, v in result.items() if k != "type"},
                   invocation={**begin, "phase": "result", "result": result["result"], "outcome": "completed"})
            request["messages"].extend([{"role": "assistant", "content": copy.deepcopy(output)},
                                        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": call["call_id"],
                                          "content": '{"value":1}', "is_error": False}]}])
            entries.extend([*first_public, result])
        snapshot = build_history_snapshot(records, **TARGET, through_turn=0)
        self.assertTrue(snapshot.complete, snapshot.issues)
        generation = {"id": str(uuid.UUID(int=2 if prior else 1)), "ordinal": len(prior_records) + 1, "scope": scope,
                      "launch": reference(launch), "request": request, "request_digest": history_digest(request),
                      "admission": {"sequence": snapshot.sequence, "digest": snapshot.digest,
                                    "snapshot": json.loads(snapshot.payload)},
                      "prior_captures": [reference(r) for r in prior_records], "account_binding": ACCOUNT,
                      "context_updates": updates, "context_bindings": bindings}
        stop = append("stop", status="cancelled")
        source = make_observation(generation=generation, raw=raw_prefix(stopped=stopped), fragment_id="synthetic.sse",
                                  request_admission=reference(receipt),
                                  closure={"reason": "stop", "http_status": 200, "admission_closed": True,
                                           "handler_ended": True, "admitted_request_count": generation["ordinal"],
                                           "stop": reference(stop)})
        capture = NativeCapture(model=MODEL, account_binding=ACCOUNT,
                                projected_prefix={k: request[k] for k in ("system", "tools", "messages")},
                                source_response=source, context_updates=tuple(updates), context_bindings=tuple(bindings))
        segment = private_segment(**TARGET, source_id="partial-source", compatible_runtimes=(TARGET["runtime"],),
                                  required_runtimes=(), response={"anchor": sum(e["type"] != "assistant" for e in entries),
                                      "public": source["observation"]["public"], "output": []}, complete=False)
        partial = append("private_segment", source_turn=1, segment=segment, capture=capture.to_dict())
        chunks = (["before\n\n"] if prior else []) + source["observation"]["chunks"]
        append("native_text_witness", version=1, launch_id=scope["launch_id"], scope=scope,
               chunks=chunks if shown is None else shown, through_seq=records[-1]["seq"])
        admitted = [r["invocation"]["execution_id"] for r in records if r["type"] == "tool_call"]
        append("admission_seal", launch_id=scope["launch_id"],
               seal={"version": 1, "scope": scope, "drained": True, "admitted": sorted(admitted),
                     "through_seq": records[-1]["seq"]})
        end = append("end", status="cancelled")
        sequences = tuple(r["seq"] for r in [receipt, *prior_records, partial])
        end["history_evidence"] = history_evidence(
            records, turn=1, source_id="closed-source", complete=False, segment_sequences=sequences)
        entries.extend([*source["observation"]["public"], {"type": "turn_end", "status": "cancelled"}])
        records.append({"seq": len(records) + 1, "turn": 2, "type": "user", "text": "Continue"})
        return records, entries, sequences, partial

    def import_fields(self, records, entries, sequences):
        return history_import_fields(records, target_turn=1, source_id="partial-reconciliation",
                                     entries=entries, capture_sequences=sequences, through_seq=records[-1]["seq"])

    def persist(self, *, prior=False, **options):
        root = ROOT / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        cid = store.create(TARGET["runtime"], MODEL, "high")["id"]
        records, entries, sequences, partial = self.fixture(cid=cid, prior=prior, **options)
        for record in records:
            store.append(cid, record["turn"], record["type"],
                         **{k: v for k, v in record.items() if k not in ("seq", "turn", "type")})
        return store, cid, records, entries, sequences, partial

    def test_stopped_c1_imported_once_before_cancelled_end_without_saved_reply(self):
        store, cid, records, entries, sequences, partial = self.persist()
        before = copy.deepcopy(records)
        snapshot = store.snapshot(cid, **TARGET, through_turn=1)
        self.assertFalse(snapshot.complete)
        self.assertIn(f"segment:{partial['seq']}:partial_observation_unreconciled", snapshot.issues)
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("history must not execute")):
            imported = store.import_public_history(cid, target_turn=1, source_id="partial-reconciliation", entries=entries,
                                                   capture_sequences=sequences, through_seq=records[-1]["seq"])
            self.assertFalse(store.snapshot(cid, **TARGET, through_turn=1).complete)
            evidence = history_evidence(store.records(cid), turn=1, source_id="validated-reconciliation",
                                        complete=True, segment_sequences=sequences)
            end = next(r for r in records if r["type"] == "end")
            store.attest_history(cid, 1, evidence, supersedes=end["seq"])
            restored = Store(store.root).snapshot(cid, **TARGET, through_turn=1)
        self.assertTrue(restored.complete, restored.issues)
        self.assertEqual(restored.public_history, [{"turn": 1, **entry} for entry in entries])
        self.assertEqual([e["text"] for e in build_context(store.records(cid)) if e["type"] == "assistant"], ["c1\n\n"])
        self.assertEqual(restored.private_segments, [])
        self.assertEqual(restored.source_private_segments, [r for r in records if r["type"] == "private_segment"])
        self.assertEqual(store.records(cid)[:len(before)], before)
        self.assertNotIn("reply", next(r for r in store.records(cid) if r["type"] == "end"))
        self.assertEqual(messages(store.records(cid)), [
            {"turn": 1, "role": "user", "text": "Synthetic user", "status": "cancelled"},
            {"turn": 2, "role": "user", "text": "Continue", "status": "running"}])
        self.assertEqual(imported["partial_observation"]["emitted_characters"], len("c1\n\n"))

    def test_open_block_has_no_invented_stop_and_unshown_suffix_is_preserved(self):
        records, entries, sequences, partial = self.fixture(stopped=False, shown=["c"])
        fields = self.import_fields(records, entries, sequences)
        self.assertEqual(fields["entries"][1], {"type": "assistant", "text": "c1"})
        self.assertEqual(fields["partial_observation"]["emitted_characters"], 1)
        self.assertEqual(validate_observation(partial["capture"]["source_response"])["blocks"],
                         [{"index": 0, "text": "c1", "stopped": False}])

    def test_interrupted_outcome_is_preserved_and_failed_or_completed_refused(self):
        records, entries, sequences, _ = self.fixture()
        end = next(r for r in records if r["type"] == "end")
        end["status"] = entries[-1]["status"] = "interrupted"
        stop = next(r for r in records if r["type"] == "stop")
        stop["status"] = "interrupted"
        partial = next(r for r in records if r["type"] == "private_segment"
                       and r["capture"]["source_response"].get("type") == "native_partial_stream")
        partial["capture"]["source_response"]["closure"]["stop"] = reference(stop)
        self.recommit(records, sequences)
        fields = self.import_fields(records, entries, sequences)
        self.assertEqual(fields["entries"][-1]["status"], "interrupted")
        for status in ("failed", "completed"):
            end["status"] = entries[-1]["status"] = status
            with self.assertRaises(ValueError):
                self.import_fields(records, entries, sequences)

    def test_prior_complete_opaque_and_real_result_survive_with_no_replay(self):
        store, cid, records, entries, sequences, partial = self.persist(prior=True)
        fields = self.import_fields(records, entries, sequences)
        self.assertEqual(fields["entries"], entries)
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("no repeat effect")):
            store.import_public_history(cid, target_turn=1, source_id="partial-reconciliation", entries=entries,
                                        capture_sequences=sequences, through_seq=records[-1]["seq"])
            evidence = history_evidence(store.records(cid), turn=1, source_id="validated", complete=True,
                                        segment_sequences=sequences)
            store.attest_history(cid, 1, evidence, supersedes=next(r["seq"] for r in records if r["type"] == "end"))
            snapshot = store.snapshot(cid, **TARGET, through_turn=1)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(len(snapshot.private_segments), 1)
        self.assertEqual(snapshot.private_segments[0]["response"]["output"],
                         next(r["segment"]["response"]["output"] for r in records
                              if r["type"] == "private_segment" and r["segment"]["complete"]))
        self.assertEqual(snapshot.source_private_segments[-1], partial)
        self.assertEqual(len([r for r in store.records(cid) if r["type"] == "tool_call"]), 1)
        altered = copy.deepcopy(entries)
        next(e for e in altered if e["type"] == "tool_result")["result"] = {"value": True}
        with self.assertRaises(ValueError):
            self.import_fields(records, altered, sequences)

    def test_required_opaque_incompatibility_is_not_waived_by_partial_import(self):
        records, entries, sequences, _ = self.fixture(prior=True, required=("claude-code-local", "openai-api"))
        fields = self.import_fields(records, entries, sequences)
        records.append({"seq": len(records) + 1, "turn": 2, "type": "history_import", **fields})
        evidence = history_evidence(records, turn=1, source_id="validated", complete=True, segment_sequences=sequences)
        records.append({"seq": len(records) + 1, "turn": 2, "type": "history_evidence", "target_turn": 1,
                        "evidence": evidence, "supersedes": next(r["seq"] for r in records if r["type"] == "end")})
        snapshot = build_history_snapshot(records, provider="openai", runtime="openai-api",
                                          wire_format="responses-v1", through_turn=1)
        self.assertFalse(snapshot.complete)
        complete_seq = next(r["seq"] for r in records if r["type"] == "private_segment" and r["segment"]["complete"])
        self.assertIn(f"segment:{complete_seq}:incompatible_private_material", snapshot.issues)

    def test_mutated_bytes_text_fences_scope_request_counts_witness_or_seal_refuse(self):
        for change in ("bytes", "text", "prefix", "scope", "admission", "ordinal", "request_count",
                       "closed", "handler", "non200", "reason", "seal", "witness", "manifest", "required"):
            records, entries, sequences, partial = self.fixture()
            source = partial["capture"]["source_response"]
            if change == "bytes":
                source["fragment"]["data"] = base64.b64encode(raw_prefix() + b"x").decode()
            elif change == "text":
                partial["segment"]["response"]["public"][0]["text"] = "invented"
            elif change == "prefix":
                partial["capture"]["projected_prefix"]["messages"][0]["content"] = "other"
            elif change == "scope":
                source["generation"]["scope"]["conversation_id"] = "other"
            elif change == "admission":
                source["generation"]["admission"]["sequence"] -= 1
            elif change == "ordinal":
                source["generation"]["ordinal"] += 1
                source["closure"]["admitted_request_count"] += 1
            elif change == "request_count":
                source["closure"]["admitted_request_count"] += 1
            elif change == "closed":
                source["closure"]["admission_closed"] = False
            elif change == "handler":
                source["closure"]["handler_ended"] = False
            elif change == "non200":
                source["closure"]["http_status"] = 429
            elif change == "reason":
                source["closure"]["reason"] = "parser_error"
            elif change == "seal":
                next(r for r in records if r["type"] == "admission_seal")["seal"]["drained"] = False
            elif change == "witness":
                next(r for r in records if r["type"] == "native_text_witness")["chunks"] = ["c2\n\n"]
            elif change == "manifest":
                next(r for r in records if r["type"] == "end")["history_evidence"]["private_segments"] = []
            else:
                partial["segment"]["required_runtimes"] = ["claude-code-local"]
            # Recommit this synthetic mutation so the negative exercises its
            # specific source rule, rather than only a stale private digest.
            end = next(r for r in records if r["type"] == "end")
            if change != "manifest":
                end["history_evidence"] = history_evidence(
                    records, turn=1, source_id="mutated-source", complete=False, segment_sequences=sequences)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.import_fields(records, entries, sequences)
            snapshot = build_history_snapshot(records, **TARGET, through_turn=1)
            self.assertIn(f"segment:{partial['seq']}:partial_observation_invalid", snapshot.issues)

    def test_self_consistent_request_change_cannot_rebind_the_actual_current_user(self):
        records, entries, sequences, partial = self.fixture()
        source = partial["capture"]["source_response"]
        source["generation"]["request"]["messages"][0]["content"] = "foreign user"
        source["generation"]["request_digest"] = history_digest(source["generation"]["request"])
        partial["capture"]["projected_prefix"]["messages"][0]["content"] = "foreign user"
        end = next(r for r in records if r["type"] == "end")
        end["history_evidence"] = history_evidence(
            records, turn=1, source_id="mutated-request", complete=False, segment_sequences=sequences)
        with self.assertRaises(ValueError):
            self.import_fields(records, entries, sequences)

    def test_ordinary_incomplete_or_multiple_pending_observations_are_not_accepted(self):
        records, entries, sequences, partial = self.fixture()
        partial["capture"]["source_response"] = {"content": []}
        with self.assertRaises(ValueError):
            self.import_fields(records, entries, sequences)
        records, entries, sequences, partial = self.fixture()
        duplicate = copy.deepcopy(partial)
        duplicate["seq"] = len(records) + 1
        records.append(duplicate)
        with self.assertRaises(ValueError):
            self.import_fields(records, entries, (*sequences, duplicate["seq"]))

    def recommit(self, records, sequences, *, complete=False):
        end = next(record for record in records if record["type"] == "end")
        end["history_evidence"] = history_evidence(
            records, turn=1, source_id="recommitted-source", complete=complete, segment_sequences=sequences)

    def test_ordinary_nonrequired_incomplete_capture_cannot_make_snapshot_complete(self):
        records, _, sequences, partial = self.fixture()
        partial["capture"]["source_response"] = {"content": []}
        self.recommit(records, sequences, complete=True)
        snapshot = build_history_snapshot(records, **TARGET, through_turn=1)
        self.assertFalse(snapshot.complete)
        self.assertIn(f"segment:{partial['seq']}:capture_incomplete", snapshot.issues)
        self.assertEqual(snapshot.source_private_segments, [r for r in records if r["type"] == "private_segment"])

    def test_partial_requires_original_claude_launch_even_with_recomputed_commitments(self):
        records, entries, sequences, partial = self.fixture()
        launch = next(record for record in records if record["type"] == "launch")
        launch["runtime"] = "codex-local"
        launch["native_pair"] = {"provider": "openai", "wire_format": "openai-native-v1"}
        generation = partial["capture"]["source_response"]["generation"]
        generation["launch"] = reference(launch)
        prefix = [record for record in records if record["seq"] <= generation["admission"]["sequence"]]
        snapshot = build_history_snapshot(prefix, **TARGET, through_turn=0)
        generation["admission"].update(digest=snapshot.digest, snapshot=json.loads(snapshot.payload))
        self.recommit(records, sequences)
        with self.assertRaises(ValueError):
            self.import_fields(records, entries, sequences)

    def test_partial_request_cannot_drop_prior_opaque_and_actual_result(self):
        for omission in ("both", "opaque", "result"):
            records, entries, sequences, partial = self.fixture(prior=True)
            generation = partial["capture"]["source_response"]["generation"]
            if omission == "both":
                generation["request"]["messages"] = generation["request"]["messages"][:2]
            elif omission == "opaque":
                generation["request"]["messages"][2]["content"] = [
                    block for block in generation["request"]["messages"][2]["content"] if block["type"] != "thinking"]
            else:
                generation["request"]["messages"].pop()
            generation["request_digest"] = history_digest(generation["request"])
            partial["capture"]["projected_prefix"]["messages"] = copy.deepcopy(generation["request"]["messages"])
            self.recommit(records, sequences)
            with self.subTest(omission=omission), self.assertRaises(ValueError):
                self.import_fields(records, entries, sequences)

    def test_import_and_attestation_failures_leave_evidence_without_completeness(self):
        store, cid, records, entries, sequences, _ = self.persist()
        with patch.object(store, "_append_log", side_effect=OSError("synthetic append failure")):
            with self.assertRaises(OSError):
                store.import_public_history(cid, target_turn=1, source_id="partial-reconciliation", entries=entries,
                                            capture_sequences=sequences, through_seq=records[-1]["seq"])
        self.assertEqual(store.records(cid), records)
        store.import_public_history(cid, target_turn=1, source_id="partial-reconciliation", entries=entries,
                                    capture_sequences=sequences, through_seq=records[-1]["seq"])
        saved = store.records(cid)
        with patch.object(store, "attest_history", side_effect=OSError("synthetic attestation failure")):
            with self.assertRaises(OSError):
                store.attest_history(cid, 1, {})
        self.assertEqual(store.records(cid), saved)
        self.assertFalse(store.snapshot(cid, **TARGET, through_turn=1).complete)

    def test_parser_rejects_opaque_unknown_fields_trailing_or_completed_streams(self):
        raw = raw_prefix(stopped=False)
        bad = [raw + b"data: undecodable", raw + b"\xff\n\n", raw + frame("message_stop"),
               raw + frame("content_block_delta", index=0, delta={"type": "thinking_delta", "thinking": "private"}),
               raw + frame("content_block_delta", index=0, delta={"type": "text_delta", "text": "x", "unknown": True}),
               raw + frame("ping", unknown=True)]
        start = raw_prefix().split(b"event: content_block_start", 1)[0]
        for block in ({"type": "thinking", "thinking": "private", "signature": ""},
                      {"type": "redacted_thinking", "data": "opaque"},
                      {"type": "tool_use", "id": "call", "name": "weather", "input": {}}):
            bad.append(start + frame("content_block_start", index=0, content_block=block))
        for value in bad:
            with self.subTest(prefix=value[-60:]), self.assertRaises(ValueError):
                decode_text_prefix(value, model=MODEL)

    def test_raw_observation_and_generation_are_immutable_and_metadata_is_exact(self):
        records, _, _, partial = self.fixture()
        source = partial["capture"]["source_response"]
        before = history_digest(records)
        decoded = validate_observation(source)
        self.assertEqual(decoded["chunks"], ["c", "1", "\n\n"])
        self.assertEqual(hashlib.sha256(base64.b64decode(source["fragment"]["data"])).hexdigest(),
                         source["fragment"]["sha256"])
        decoded["blocks"][0]["text"] = "mutation"
        self.assertEqual(history_digest(records), before)

    def test_stop_reference_schema_is_mandatory_exact_and_type_preserving(self):
        records, _, _, partial = self.fixture()
        source = partial["capture"]["source_response"]
        original = copy.deepcopy(source)
        self.assertEqual(source["closure"]["stop"], reference(next(r for r in records if r["type"] == "stop")))
        self.assertEqual(validate_observation(source)["public"], [{"type": "assistant", "text": "c1\n\n"}])
        for value in (None, {}, {"seq": True, "digest": "a" * 64}, {"seq": 0, "digest": "a" * 64},
                      {"seq": 1, "digest": "bad"}, {"seq": 1, "digest": "a" * 64, "status": "cancelled"}):
            changed = copy.deepcopy(source)
            changed["closure"]["stop"] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_observation(changed)
        changed = copy.deepcopy(source)
        del changed["closure"]["stop"]
        with self.assertRaises(ValueError):
            validate_observation(changed)
        self.assertEqual(source, original)

    def test_valid_stop_reference_cannot_mend_prior_unsupported_observation(self):
        _, _, _, partial = self.fixture()
        source = partial["capture"]["source_response"]
        for key, value in (("reason", "parser_error"), ("http_status", 429),
                           ("handler_ended", False), ("admission_closed", False)):
            changed = copy.deepcopy(source)
            changed["closure"][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_observation(changed)
        changed = copy.deepcopy(source)
        changed["fragment"]["data"] = base64.b64encode(raw_prefix() + b"unfinished").decode()
        with self.assertRaises(ValueError):
            validate_observation(changed)

    def test_partial_requires_one_actual_prior_stop_with_unchanged_outcome_and_commitment(self):
        for defect in ("missing", "foreign", "digest", "conflict", "late", "before_admission", "outcome", "manifest"):
            records, entries, sequences, partial = self.fixture()
            stop = next(r for r in records if r["type"] == "stop")
            closure = partial["capture"]["source_response"]["closure"]
            if defect == "missing":
                records.remove(stop)
            elif defect == "foreign":
                stop["turn"] = 2
                closure["stop"] = reference(stop)
            elif defect == "digest":
                closure["stop"]["digest"] = "0" * 64
            elif defect == "conflict":
                records.append({**stop, "seq": len(records) + 1, "status": "interrupted"})
            elif defect == "late":
                stop["seq"] = partial["seq"] + 1
                closure["stop"] = reference(stop)
            elif defect == "before_admission":
                stop["seq"] = partial["capture"]["source_response"]["generation"]["admission"]["sequence"]
                closure["stop"] = reference(stop)
            elif defect == "outcome":
                stop["status"] = "interrupted"
                closure["stop"] = reference(stop)
            self.recommit(records, sequences)
            if defect == "manifest":
                evidence = next(r for r in records if r["type"] == "end")["history_evidence"]
                evidence["source_records"] = [ref for ref in evidence["source_records"] if ref["seq"] != stop["seq"]]
            with self.subTest(defect=defect), self.assertRaisesRegex(ValueError, "accepted Stop"):
                self.import_fields(records, entries, sequences)

    def test_saved_selection_alias_does_not_replace_actual_receipt_wire_model(self):
        records, _, _, _ = self.fixture(prior=True, selection="saved-selection-alias")
        before = copy.deepcopy(records)
        receipt, generation = _request_admission_for(records, 1)
        self.assertEqual(records[1]["model"], "saved-selection-alias")
        self.assertEqual(generation["launch"], reference(records[1]))
        self.assertEqual(generation["request"]["model"], MODEL)
        self.assertTrue(_request_admission_accounted(records, 1, receipt, generation))
        self.assertEqual(records, before)

    def test_unchanged_legacy_complete_stop_manifest_remains_complete(self):
        from packages.agent.tests.test_admission_seals import AdmissionSealTests
        records = AdmissionSealTests().records(admitted=True)
        records.insert(-2, {"type": "stop", "turn": 1, "status": "cancelled"})
        for sequence, record in enumerate(records, 1):
            record["seq"] = sequence
        records[-2]["seal"]["through_seq"] = records[-3]["seq"]
        # Generated by the unchanged pre-partial context.history_evidence.
        # Keep these saved bytes independent of the candidate manifest writer.
        records[-1]["history_evidence"] = {
            "version": 1, "source_id": "legacy-complete-stop", "complete": True,
            "public_digest": "a331bf3ce3627ea29cba5f8145ef2c28661c57853a7685f9ec393d6593c15aeb",
            "source_records": [
                {"seq": 1, "digest": "78c8d5b100bd1ca342478db1799b679280b657c6832be4bad17c70e399c6d988"},
                {"seq": 2, "digest": "2a89162e99c985b117bb3c0203b8ce4039667ed7cafa12db03d26abfaa002ef2"},
                {"seq": 4, "digest": "9bf1591888109f1608001a71242f7cf09398111d7323e9404b66ca1275e6f765"},
                {"seq": 5, "digest": "0cfc1058b4536da8ab85ea3cdb9f247ee27423b31dea03443e4e9f26d46467a1"},
                {"seq": 7, "digest": "2d98ad4fcf89306abc1e6921dc8d3794b65d5507e0c617be92b8adce2963771f"},
                {"seq": 8, "digest": "48f6b94276cb78765d056cecf4956dcceefdee59a580f571d75ec4a65f2611f6"}],
            "private_segments": [{"seq": 3,
                "digest": "0db95834ae52c135742db4cadb90d5a6fda7c379e1f53cca8e7a8ecb1b801fb4",
                "provider": "anthropic", "required_runtimes": ["claude-code-local"]}]}
        before = copy.deepcopy(records)
        self.assertIsNotNone(admission_seal_for(records, 1))
        snapshot = build_history_snapshot(records, **TARGET)
        self.assertTrue(snapshot.complete, snapshot.issues)
        self.assertEqual(snapshot.issues, ())
        self.assertEqual(records, before)
        self.assertEqual(history_evidence(records, turn=1, source_id="legacy-complete-stop",
                                          complete=True, segment_sequences=(3,)), records[-1]["history_evidence"])

    def test_receipt_schema_binds_preappend_source_and_preserves_original_values(self):
        records, _, _, _ = self.fixture()
        before = copy.deepcopy(records)
        receipt, generation = _request_admission_for(records, 1)
        self.assertEqual(generation["admission"]["sequence"], receipt["seq"] - 1)
        self.assertEqual(generation["request"]["messages"][1],
                         {"role": "system", "content": "Synthetic UTC update"})
        source = receipt["capture"]["source_response"]
        self.assertEqual(validate_request_admission(source), generation)
        generation["request"]["system"] = "changed copy"
        self.assertEqual(records, before)
        for defect in ("version", "ordinal", "extra", "user", "digest"):
            changed = copy.deepcopy(source)
            if defect == "version":
                changed["version"] = True
            elif defect == "ordinal":
                changed["generation"]["ordinal"] = 2
            elif defect == "extra":
                changed["ack"] = True
            elif defect == "user":
                changed["user"]["seq"] = True
            else:
                changed["generation"]["request_digest"] = "0" * 64
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                validate_request_admission(changed)

    def test_receipt_rejects_foreign_stale_duplicate_or_changed_source(self):
        for defect in ("scope", "user", "model", "prefix", "snapshot", "fence", "duplicate", "manifest"):
            records, _, sequences, _ = self.fixture()
            receipt = records[2]
            generation = receipt["capture"]["source_response"]["generation"]
            if defect == "scope":
                generation["scope"]["conversation_id"] = "foreign"
            elif defect == "user":
                receipt["capture"]["source_response"]["user"] = reference(records[1])
            elif defect == "model":
                generation["request"]["model"] = "different-model"
                generation["request_digest"] = history_digest(generation["request"])
            elif defect == "prefix":
                receipt["capture"]["projected_prefix"]["system"] = "foreign policy"
            elif defect == "snapshot":
                generation["admission"]["snapshot"]["current_exchange"][0]["text"] = "foreign user"
                generation["admission"]["digest"] = history_digest(generation["admission"]["snapshot"])
            elif defect == "fence":
                generation["admission"]["sequence"] -= 1
            elif defect == "duplicate":
                duplicate = copy.deepcopy(receipt)
                duplicate["seq"] = len(records) + 1
                records.append(duplicate)
                sequences = (*sequences, duplicate["seq"])
            else:
                next(r for r in records if r["type"] == "end")["history_evidence"]["private_segments"] = []
            if defect != "manifest":
                self.recommit(records, sequences)
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                _request_admission_for(records, 1)

    def test_receipt_is_source_only_and_unaccounted_request_remains_incomplete(self):
        records, _, _, _ = self.fixture()
        records = records[:3]
        records.append({"seq": 4, "turn": 1, "type": "end", "status": "interrupted"})
        records[-1]["history_evidence"] = history_evidence(
            records, turn=1, source_id="unaccounted", complete=True, segment_sequences=(3,))
        receipt, generation = _request_admission_for(records, 1)
        self.assertFalse(_request_admission_accounted(records, 1, receipt, generation))
        snapshot = build_history_snapshot(records, **TARGET, through_turn=1)
        self.assertFalse(snapshot.complete)
        self.assertIn("segment:3:request_admission_unaccounted", snapshot.issues)
        self.assertEqual(snapshot.private_segments, [])
        self.assertEqual(snapshot.source_private_segments, [receipt])
        self.assertEqual(snapshot.public_history, [
            {"turn": 1, "type": "user", "text": "Synthetic user"},
            {"turn": 1, "type": "turn_end", "status": "interrupted"}])
        self.assertNotIn("reply", records[-1])

    def test_complete_first_response_accounts_for_receipt_only_with_exact_source(self):
        records, _, sequences, _ = self.fixture(prior=True)
        receipt, generation = _request_admission_for(records, 1)
        before = copy.deepcopy(records)
        self.assertTrue(_request_admission_accounted(records, 1, receipt, generation))
        self.assertEqual(records, before)
        for defect in ("id", "body", "model", "response_model", "account", "context", "output", "public"):
            changed = copy.deepcopy(records)
            first = next(r for r in changed if r["type"] == "private_segment" and r["segment"]["complete"])
            if defect == "id":
                first["segment"]["source_id"] = "native-response-" + uuid.UUID(int=3).hex
            elif defect == "body":
                first["capture"]["projected_prefix"]["system"] = "other policy"
            elif defect == "model":
                first["capture"]["model"] = "other-model"
            elif defect == "response_model":
                first["capture"]["source_response"]["model"] = "other-model"
            elif defect == "account":
                first["capture"]["account_binding"] = "native-account-v1:sha256:" + "b" * 64
            elif defect == "context":
                first["capture"]["context_updates"][0]["text"] = "new clock"
            elif defect == "output":
                first["segment"]["response"]["output"] = []
            else:
                first["segment"]["response"]["public"][0]["text"] = "invented"
            self.recommit(changed, sequences)
            with self.subTest(defect=defect):
                self.assertFalse(_request_admission_accounted(changed, 1, receipt, generation))

    def test_candidate_cannot_replace_original_receipt_policy_clock_or_body(self):
        for defect in ("policy", "clock", "body", "receipt"):
            records, entries, sequences, partial = self.fixture()
            source = partial["capture"]["source_response"]
            generation = source["generation"]
            if defect == "policy":
                generation["request"]["system"] = "candidate policy"
            elif defect == "clock":
                generation["request"]["messages"][1]["content"] = "candidate clock"
                generation["context_updates"][0]["text"] = "candidate clock"
                partial["capture"]["context_updates"][0]["text"] = "candidate clock"
            elif defect == "body":
                generation["request"]["max_tokens"] = 1
            else:
                source["request_admission"] = reference(records[1])
            generation["request_digest"] = history_digest(generation["request"])
            partial["capture"]["projected_prefix"] = {
                k: copy.deepcopy(generation["request"][k]) for k in ("system", "tools", "messages")}
            self.recommit(records, sequences)
            with self.subTest(defect=defect), self.assertRaisesRegex(ValueError, "receipt"):
                self.import_fields(records, entries, sequences)


if __name__ == "__main__":
    unittest.main()
