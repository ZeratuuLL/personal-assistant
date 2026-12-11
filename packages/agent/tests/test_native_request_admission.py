"""Actual Store ACK/readback for the engine's first request, without execution."""
import copy
import json
import unittest
import uuid
from unittest.mock import patch

from packages.agent import native_partial
from packages.agent.context import NativeHistoryUnavailable, history_digest
from packages.agent.runtimes.base import HistorySnapshot, NativeServices
from packages.agent.runtimes.native_journal import NativeJournal, validate_partial_request
from packages.agent.tests import test_native_journal as fixture


class RequestAdmissionTests(unittest.TestCase):
    setUp = fixture.NativeJournalTests.setUp
    snapshot = fixture.NativeJournalTests.snapshot
    append_segment = fixture.NativeJournalTests.append_segment
    native = fixture.NativeJournalTests.native
    receipt = fixture.NativeJournalTests.receipt
    response = fixture.NativeJournalTests.response

    def start(self):
        self.cid = self.store.create(fixture.RUNTIME, "model", "high")["id"]
        self.scope = {"conversation_id": self.cid, "turn": 1, "launch_id": "synthetic-launch"}
        self.store.append(self.cid, 1, "user", text=self.user_text, next_actor="agent")
        self.store.append(self.cid, 1, "launch", runtime=fixture.RUNTIME, model="model", effort="high",
                          launch_id=self.scope["launch_id"], invocation_scope=self.scope,
                          native_pair={"provider": fixture.PROVIDER, "wire_format": fixture.WIRE_FORMAT})
        self.journal = NativeJournal(self.services, turn=1, expected_model="model",
            policy="original bootstrap", context_update="original clock")
        self.body = self.journal.assemble(self.native(self.user_text), input_receipt=self.receipt(self.journal),
                                          account_binding=fixture.BINDING)
        return self.snapshot(provider=fixture.PROVIDER, wire_format=fixture.WIRE_FORMAT)

    def admit(self, before):
        self.journal.admit_generation(before.digest, self.scope)
        return self.snapshot(provider=fixture.PROVIDER, wire_format=fixture.WIRE_FORMAT)

    def validate(self, snapshot, *, body=None, updates=None, bindings=None):
        body = self.body if body is None else body
        return validate_partial_request(snapshot, model=body["model"], account_binding=fixture.BINDING,
            projected_prefix={k: body[k] for k in ("system", "tools", "messages")},
            context_updates=self.journal.updates if updates is None else updates,
            context_bindings=self.journal.bindings if bindings is None else bindings)

    def replace_append(self, callback):
        self.journal.services = NativeServices(invocation_env=self.services.invocation_env,
            refresh_snapshot=self.services.refresh_snapshot, inspect_snapshot=self.services.inspect_snapshot,
            append_segment=callback, import_public_history=self.services.import_public_history,
            attest_history=self.services.attest_history, finish_capture=self.services.finish_capture)

    def test_receipt_is_the_only_exact_extension_and_first_helper_authority(self):
        before = self.start()
        after = self.admit(before)
        record = after.source_private_segments[-1]
        generation = native_partial.validate_request_admission(record["capture"]["source_response"])
        self.assertEqual(after.sequence, before.sequence+1)
        self.assertEqual(generation["admission"]["snapshot"], json.loads(before.payload))
        self.assertEqual(generation["request"], self.body)
        self.assertEqual(self.journal.generation["admission"]["snapshot"], json.loads(after.payload))
        self.assertFalse(record["segment"]["complete"])
        self.assertEqual(record["segment"]["required_runtimes"], [])
        self.assertEqual(record["segment"]["response"], {"anchor": 1, "public": [], "output": []})
        self.assertEqual(self.journal.sequences, [])
        self.assertEqual(self.journal.request_admission, {"seq": record["seq"], "digest": history_digest(record)})
        saved = copy.deepcopy(self.store.records(self.cid))
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("no effects")):
            self.assertIsNone(self.validate(after))
        self.assertEqual(self.store.records(self.cid), saved)

    def test_candidate_policy_clock_input_and_binding_changes_refuse(self):
        after = self.admit(self.start())
        for defect in ("policy", "clock", "input", "binding"):
            body, updates, bindings = copy.deepcopy(self.body), copy.deepcopy(self.journal.updates), copy.deepcopy(self.journal.bindings)
            if defect == "policy":
                body["system"] = "candidate-only replacement"
            elif defect == "clock":
                updates[0]["text"] = body["messages"][1]["content"] = "candidate-only clock"
            elif defect == "input":
                body["messages"][0]["content"] = "other input"
            else:
                bindings[0]["turn"] = True
            with self.subTest(defect=defect), self.assertRaises(NativeHistoryUnavailable):
                self.validate(after, body=body, updates=updates, bindings=bindings)

    def test_missing_receipt_cannot_be_supplied_as_candidate_authority(self):
        before = self.start()
        with self.assertRaises(NativeHistoryUnavailable):
            self.validate(before)

    def test_receipt_alone_never_counts_as_response_or_completeness(self):
        after = self.admit(self.start())
        self.journal.finish(complete=True)
        self.assertFalse(self.finishes[-1]["complete"])
        self.assertEqual(self.finishes[-1]["segment_sequences"], (after.sequence,))
        with self.assertRaises(NativeHistoryUnavailable):
            self.admit(after)
        self.assertEqual(self.journal.sequences, [])

    def test_rehashed_foreign_or_stale_receipt_cannot_replace_admission_source(self):
        after = self.admit(self.start())
        for defect in ("prior_ref", "launch", "scope", "ordinal"):
            document = json.loads(after.payload)
            record = document["source_private_segments"][-1]
            generation = record["capture"]["source_response"]["generation"]
            if defect == "prior_ref":
                generation["admission"]["snapshot"]["source_records"][0]["digest"] = "0"*64
                generation["admission"]["digest"] = history_digest(generation["admission"]["snapshot"])
            elif defect == "launch":
                generation["launch"]["digest"] = "0"*64
            elif defect == "scope":
                generation["scope"]["turn"] = 2
            else:
                generation["ordinal"] = True
            document["source_records"][-1]["digest"] = history_digest(record)
            changed = HistorySnapshot(after.sequence, history_digest(document), True, (), json.dumps(document).encode())
            with self.subTest(defect=defect), self.assertRaises(NativeHistoryUnavailable):
                self.validate(changed)

    def test_failed_append_and_lost_ack_never_admit_or_retry(self):
        for persisted in (False, True):
            before = self.start()
            def fail(**fields):
                if persisted:
                    self.append_segment(**fields)
                raise OSError("synthetic ACK failure")
            self.replace_append(fail)
            with self.assertRaises(OSError):
                self.admit(before)
            self.assertIsNone(self.journal.admission)
            self.assertEqual(self.journal.admitted_generations, 0)
            count = len(self.store.records(self.cid))
            with self.assertRaises(NativeHistoryUnavailable):
                self.admit(before)
            self.assertEqual(len(self.store.records(self.cid)), count)

    def test_wrong_ack_or_racing_record_refuses_the_durable_extension(self):
        for defect in ("ack", "race"):
            before = self.start()
            def append(**fields):
                seq = self.append_segment(**fields)
                if defect == "race":
                    self.store.append(self.cid, 1, "progress", text="independent concurrent record")
                return seq+1 if defect == "ack" else seq
            self.replace_append(append)
            with self.subTest(defect=defect), self.assertRaises(NativeHistoryUnavailable):
                self.admit(before)
            self.assertIsNone(self.journal.admission)
            self.assertEqual(self.journal.admitted_generations, 0)

    def test_first_complete_response_link_and_later_opaque_result_preservation(self):
        after = self.admit(self.start())
        identity = uuid.UUID(self.journal.generation["id"]).hex
        output = [copy.deepcopy(fixture.OPAQUE), {"type": "tool_use", "id": fixture.CALL["call_id"],
            "name": fixture.CALL["name"], "input": fixture.CALL["arguments"]}]
        self.journal.capture(self.response(output, "tool_use"))
        self.store.append(self.cid, 1, "tool_call", **{k:v for k,v in fixture.CALL.items() if k != "type"})
        self.store.append(self.cid, 1, "tool_result", **{k:v for k,v in fixture.RESULT.items() if k != "type"})
        self.body = self.journal.assemble(self.native(self.user_text), input_receipt=self.receipt(self.journal),
                                         account_binding=fixture.BINDING)
        before_second = self.snapshot(provider=fixture.PROVIDER, wire_format=fixture.WIRE_FORMAT)
        after_second = self.admit(before_second)
        self.assertEqual(before_second.payload, after_second.payload)
        self.assertEqual(self.journal.admitted_generations, 2)
        records = after_second.source_private_segments
        self.assertEqual(len(records), 2)
        self.assertEqual(records[-1]["segment"]["source_id"], "native-response-"+identity)
        self.assertEqual(self.journal.request_admission["seq"], after.sequence)
        self.assertIsNone(self.validate(after_second))
        for kind in ("thinking", "tool_result"):
            changed = copy.deepcopy(self.body)
            for message in changed["messages"]:
                if isinstance(message["content"], list):
                    message["content"] = [block for block in message["content"] if block.get("type") != kind]
            with self.subTest(kind=kind), self.assertRaises(NativeHistoryUnavailable):
                self.validate(after_second, body=changed)


if __name__ == '__main__':
    unittest.main()
