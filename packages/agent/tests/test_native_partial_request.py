"""Pure partial-request checks against independently stored complete captures."""
import copy
import json
import unittest
from unittest.mock import patch

from packages.agent.context import NativeHistoryUnavailable, history_digest
from packages.agent.runtimes.base import HistorySnapshot
from packages.agent.runtimes.native_journal import NativeJournal, validate_partial_request
from packages.agent.tests import test_native_journal as fixtures


class PartialRequestTests(unittest.TestCase):
    setUp = fixtures.NativeJournalTests.setUp
    snapshot = fixtures.NativeJournalTests.snapshot
    append_segment = fixtures.NativeJournalTests.append_segment
    native = fixtures.NativeJournalTests.native
    receipt = fixtures.NativeJournalTests.receipt
    assemble = fixtures.NativeJournalTests.assemble
    response = fixtures.NativeJournalTests.response
    complete_first_turn = fixtures.NativeJournalTests.complete_first_turn
    next_turn = fixtures.NativeJournalTests.next_turn

    def fixture(self, *, prior=True, generations=2, load_skill=False):
        if prior:
            self.complete_first_turn()
            self.next_turn()
        journal = NativeJournal(self.services, expected_model="model", turn=self.turn,
                                policy="owned policy", context_update="UTC current")
        body = self.assemble(journal, self.native(journal.user_text))
        for number in range(generations):
            identity = f"current-{number}"
            arguments = {"operation": "search", "query": "Seattle", "country": "US"}
            name = "weather"
            if load_skill and number == 0:
                name, arguments = "expand_skill_details", {"name": "weather"}
            blocks = [{"type": "text", "text": "first paragraph"},
                      {"type": "text", "text": "second paragraph"},
                      copy.deepcopy(fixtures.OPAQUE),
                      {"type": "tool_use", "id": identity, "name": "mcp__pa_native__" + name, "input": arguments}]
            journal.capture(self.response(blocks, "tool_use"))
            self.store.append(self.cid, self.turn, "tool_call", call_id=identity, name=name, arguments=arguments)
            self.store.append(self.cid, self.turn, "tool_result", call_id=identity,
                              result="Synthetic skill details" if load_skill and number == 0 else
                                     {"value": number + 1, "literal": "/Users/example/inert"},
                              outcome="completed" if number == 0 else "uncertain")
            body = self.assemble(journal, self.native(journal.user_text))
        snapshot = self.snapshot(provider=fixtures.PROVIDER, wire_format=fixtures.WIRE_FORMAT)
        values = {"model": "model", "account_binding": fixtures.BINDING,
                  "projected_prefix": {k: copy.deepcopy(body[k]) for k in ("system", "tools", "messages")},
                  "context_updates": copy.deepcopy(journal.updates), "context_bindings": copy.deepcopy(journal.bindings)}
        return snapshot, values

    def check(self, snapshot, values):
        before = copy.deepcopy(self.store.records(self.cid))
        original = copy.deepcopy(values)
        with patch("packages.domain_api.invoke.Registry.begin", side_effect=AssertionError("no execution")):
            result = validate_partial_request(snapshot, **values)
        self.assertIsNone(result)
        self.assertEqual(values, original)
        self.assertEqual(self.store.records(self.cid), before)

    def test_full_prior_and_current_captures_actual_results_and_opaque_pass(self):
        snapshot, values = self.fixture()
        self.check(snapshot, values)
        messages = values["projected_prefix"]["messages"]
        outputs = [m["content"] for m in messages if m["role"] == "assistant" and isinstance(m["content"], list)]
        self.assertEqual(sum(fixtures.OPAQUE in output for output in outputs), 3)
        results = [b for m in messages if isinstance(m["content"], list)
                   for b in m["content"] if b.get("type") == "tool_result"]
        self.assertEqual([r["tool_use_id"] for r in results], ["host-1", "current-0", "current-1"])
        self.assertIn('"outcome":"uncertain"', results[-1]["content"])

    def test_current_only_multiple_generations_pass(self):
        self.check(*self.fixture(prior=False))

    def test_visibility_uses_each_captured_prefix_and_actual_loader_result(self):
        snapshot, values = self.fixture(prior=False, load_skill=True)
        self.check(snapshot, values)
        captures = snapshot.source_private_segments
        self.assertEqual([d["name"] for d in captures[0]["capture"]["projected_prefix"]["tools"]],
                         ["expand_skill_details"])
        self.assertIn("weather", [d["name"] for d in values["projected_prefix"]["tools"]])
        changed = copy.deepcopy(values)
        changed["projected_prefix"]["tools"] = captures[0]["capture"]["projected_prefix"]["tools"]
        with self.assertRaises(NativeHistoryUnavailable):
            validate_partial_request(snapshot, **changed)

    def test_coherent_candidate_digests_cannot_authorize_omitted_source(self):
        snapshot, values = self.fixture()
        for defect in ("both", "opaque", "result"):
            with self.subTest(defect=defect):
                changed = copy.deepcopy(values)
                messages = changed["projected_prefix"]["messages"]
                if defect == "both":
                    changed["projected_prefix"]["messages"] = messages[:2]
                    changed["context_updates"] = changed["context_updates"][:1]
                    changed["context_bindings"] = changed["context_bindings"][:1]
                else:
                    kind = "thinking" if defect == "opaque" else "tool_result"
                    for message in messages:
                        if isinstance(message["content"], list):
                            message["content"] = [b for b in message["content"] if b.get("type") != kind]
                # A producer can recompute every candidate digest. None is an
                # independent expectation of the admitted request contents.
                descriptor = {"request": changed["projected_prefix"],
                              "request_digest": history_digest(changed["projected_prefix"]),
                              "prior_captures": snapshot.source_records}
                self.assertEqual(descriptor["request_digest"], history_digest(descriptor["request"]))
                with self.assertRaises(NativeHistoryUnavailable):
                    validate_partial_request(snapshot, **changed)

    def test_model_account_tools_clock_order_and_native_names_are_exact(self):
        snapshot, values = self.fixture()
        for defect in ("model", "account", "unknown_account", "schema", "clock", "binding", "order", "name", "separator"):
            with self.subTest(defect=defect):
                changed = copy.deepcopy(values)
                messages = changed["projected_prefix"]["messages"]
                if defect == "model":
                    changed["model"] = "other-model"
                elif defect in ("account", "unknown_account"):
                    changed["account_binding"] = None if defect == "unknown_account" else "native-account-v1:sha256:" + "b" * 64
                elif defect == "schema":
                    changed["projected_prefix"]["tools"][0]["strict"] = 0
                elif defect == "clock":
                    changed["context_updates"][-1]["text"] = "changed clock"
                elif defect == "binding":
                    changed["context_bindings"][-1]["turn"] = True
                elif defect == "order":
                    messages[-1], messages[-2] = messages[-2], messages[-1]
                else:
                    output = messages[-2]["content"]
                    if defect == "name":
                        output[-1]["name"] = "weather"
                    else:
                        output[0]["text"] += "\n\n"
                with self.assertRaises(NativeHistoryUnavailable):
                    validate_partial_request(snapshot, **changed)

    def test_typed_result_mutation_inside_rehashed_capture_is_rejected(self):
        snapshot, values = self.fixture(prior=False)
        document = json.loads(snapshot.payload)
        record = document["source_private_segments"][-1]
        result = record["capture"]["projected_prefix"]["messages"][-1]["content"][0]
        result["is_error"] = 0  # Python equality considers this equal to False.
        next(ref for ref in document["source_records"] if ref["seq"] == record["seq"])["digest"] = history_digest(record)
        changed = HistorySnapshot(snapshot.sequence, history_digest(document), True, (), json.dumps(document).encode())
        with self.assertRaises(NativeHistoryUnavailable):
            validate_partial_request(changed, **values)

    def test_missing_actual_outcome_refuses_without_synthetic_fallback(self):
        snapshot, values = self.fixture(prior=False, generations=1)
        document = json.loads(snapshot.payload)
        document["current_exchange"] = document["current_exchange"][:-1]
        changed = HistorySnapshot(snapshot.sequence, history_digest(document), True, (), json.dumps(document).encode())
        with self.assertRaises(NativeHistoryUnavailable):
            validate_partial_request(changed, **values)

    def test_uncaptured_current_call_cannot_be_added_as_plain_public_history(self):
        snapshot, values = self.fixture(prior=False, generations=1)
        document = json.loads(snapshot.payload)
        extra = copy.deepcopy(document["current_exchange"][-2:])
        for entry in extra:
            entry["call_id"] = "uncaptured"
        document["current_exchange"].extend(extra)
        changed = HistorySnapshot(snapshot.sequence, history_digest(document), True, (), json.dumps(document).encode())
        with self.assertRaises(NativeHistoryUnavailable):
            validate_partial_request(changed, **values)

    def test_first_generation_without_independent_bootstrap_refuses(self):
        snapshot, values = self.fixture(prior=False, generations=0)
        with self.assertRaises(NativeHistoryUnavailable):
            validate_partial_request(snapshot, **values)


if __name__ == "__main__":
    unittest.main()
