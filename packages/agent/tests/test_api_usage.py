"""Retained T-15 values, replacement cache rates, thresholds and unknown costs."""
import copy
import json
import unittest
from dataclasses import replace
from decimal import Decimal

from packages.agent.api.models import MODELS
from packages.agent.api.usage import add, normalize, summarize


def counts(provider, ordinary, read, write, output):
    if provider == "openai":
        return {"input_tokens": ordinary + read + write, "output_tokens": output,
                "input_tokens_details": {"cached_tokens": read, "cache_write_tokens": write,
                                         "cache_write_tokens_details": {"ttl_30m_tokens": write}}}
    return {"input_tokens": ordinary, "output_tokens": output, "cache_read_input_tokens": read,
            "cache_creation_input_tokens": write, "cache_creation": {"ephemeral_5m_input_tokens": write}}


class UsageTests(unittest.TestCase):
    def test_exact_retained_t15_two_requests_then_second_turn(self):
        for model in MODELS:
            provider = model.provider
            model = replace(model, rates={"input": Decimal(3), "read": Decimal(".30"),
                            "write_5m": Decimal("3.75"), "write_30m": Decimal("3.75"), "output": Decimal(15)})
            first = counts(provider, 1200, 0, 1024 if provider == "anthropic" else 0, 80)
            if provider == "openai":
                first["output_tokens_details"] = {"reasoning_tokens": 30}
            turn1 = add(normalize(provider, first, model), normalize(provider, counts(provider, 300, 1024, 0, 150), model))
            turn2 = normalize(provider, counts(provider, 500, 1536, 0, 60), model)
            total = add(turn1, turn2)
            self.assertEqual([turn1[k] for k in ("input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens")],
                             [1500, 1024, 1024 if provider == "anthropic" else 0, 230])
            self.assertEqual(Decimal(turn1["cost_usd"]), Decimal("0.0120972" if provider == "anthropic" else "0.0082572"))
            self.assertEqual(Decimal(turn2["cost_usd"]), Decimal("0.0028608"))
            self.assertEqual(Decimal(total["cost_usd"]), Decimal("0.0149580" if provider == "anthropic" else "0.0111180"))
            self.assertEqual([total[k] for k in ("input_tokens", "cache_read_tokens", "output_tokens")], [2000, 2560, 290])
            self.assertEqual(total["reasoning_tokens"], 30 if provider == "openai" else 0)
            unknown = normalize(provider, counts(provider, 100, 0, 0, 10))
            self.assertIsNone(unknown["cost_usd"])
            self.assertIsNone(add(total, unknown)["cost_usd"])

    def test_openai_mixed_write_ttls_replace_input_and_whole_request_long_context_rates(self):
        model = MODELS[0]
        for total in (272_000, 272_001):
            raw = {"input_tokens": total, "output_tokens": 1000,
                   "input_tokens_details": {"cached_tokens": 4000, "cache_write_tokens": 7000,
                       "cache_write_tokens_details": {"ttl_30m_tokens": 3000, "ttl_12h_tokens": 4000}}}
            result = normalize("openai", raw, model)
            input_price = Decimal(total - 11_000) * 2 + 400 + 7500 + 20_000
            expected = (input_price * (2 if total > 272_000 else 1) +
                        (15_000 if total > 272_000 else 10_000)) / 1_000_000
            self.assertEqual(Decimal(result["cost_usd"]), expected)
            self.assertEqual(result["input_tokens"], total - 11_000)

    def test_anthropic_write_ttls_are_disjoint_and_unknown_ttl_is_not_guessed(self):
        raw = {"input_tokens": 1000, "output_tokens": 10, "cache_read_input_tokens": 4000,
               "cache_creation_input_tokens": 7000,
               "cache_creation": {"ephemeral_5m_input_tokens": 3000, "ephemeral_1h_input_tokens": 4000}}
        result = normalize("anthropic", raw, MODELS[1])
        self.assertEqual(Decimal(result["cost_usd"]), Decimal(".026"))
        raw["cache_creation"] = {"ephemeral_24h_input_tokens": 7000}
        self.assertIsNone(normalize("anthropic", raw, MODELS[1])["cost_usd"])
        del raw["cache_creation"]
        self.assertIsNone(normalize("anthropic", raw, MODELS[1])["cost_usd"])

    def test_missing_rate_and_unknown_write_category_stay_unknown(self):
        raw = counts("openai", 100, 50, 10, 5)
        self.assertIsNone(normalize("openai", raw, replace(MODELS[0], rates={}))["cost_usd"])
        raw["input_tokens_details"]["cache_write_tokens_details"] = {"ttl_future_tokens": 10}
        self.assertIsNone(normalize("openai", raw, MODELS[0])["cost_usd"])

    def test_unpriced_service_speed_geography_and_server_tools_remain_unknown(self):
        for key, value in [("service_tier", "priority"), ("speed", "fast"), ("inference_geo", "us"),
                           ("server_tool_use", {"web_search_requests": 1})]:
            raw = {**counts("anthropic", 100, 0, 0, 10), key: value}
            self.assertIsNone(normalize("anthropic", raw, MODELS[1])["cost_usd"])
        raw = counts("anthropic", 100, 0, 0, 10)
        raw["output_tokens_details"] = {"thinking_tokens": 5}
        self.assertEqual(normalize("anthropic", raw, MODELS[1])["reasoning_tokens"], 5)
        self.assertEqual(normalize("anthropic", raw, MODELS[1])["cost_usd"], "0.0003")

    def test_invalid_counts_cannot_become_positive_costs(self):
        for value in (-1, 1.5, True, "5", None):
            with self.assertRaises(ValueError):
                normalize("openai", {"input_tokens": value, "output_tokens": 10}, MODELS[0])
        with self.assertRaises(ValueError):
            normalize("openai", {"input_tokens": 5, "output_tokens": 1, "input_tokens_details": {"cached_tokens": 6}}, MODELS[0])

    def test_metadata_sources_dates_ids_efforts_and_prices_are_explicit(self):
        self.assertEqual([m.id for m in MODELS], ["gpt-6.2-sol", "claude-sonnet-5-5"])
        for model in MODELS:
            self.assertEqual(model.verified, "2026-12-09")
            self.assertTrue(all(s.startswith("https://") for s in model.sources))
            self.assertNotIn("none", model.efforts)
            self.assertIn(model.default_effort, model.efforts)
            self.assertEqual(model.rates["input"], Decimal(2))
            self.assertEqual(model.rates["output"], Decimal(10))


class SummaryTests(unittest.TestCase):
    def test_last_snapshot_only_exact_t15_after_serialized_restart_without_repricing(self):
        for provider in ("openai", "anthropic"):
            first = {"requests": 2, "complete": True, "input_tokens": 1500, "cache_read_tokens": 1024,
                     "cache_write_tokens": 1024 if provider == "anthropic" else 0,
                     "output_tokens": 230, "reasoning_tokens": 30 if provider == "openai" else 0,
                     "cost_usd": "0.0120972" if provider == "anthropic" else "0.0082572"}
            second = {"requests": 1, "complete": True, "input_tokens": 500, "cache_read_tokens": 1536,
                      "cache_write_tokens": 0, "output_tokens": 60, "reasoning_tokens": 0, "cost_usd": "0.0028608"}
            records = [{"turn": 1, "type": "user", "runtime": provider},
                       {"turn": 1, "type": "usage", "data": {**first, "requests": 1, "cost_usd": "100"}},
                       {"turn": 1, "type": "usage", "data": first},
                       {"turn": 1, "type": "end", "status": "completed"},
                       {"turn": 2, "type": "user"}, {"turn": 2, "type": "usage", "data": second},
                       {"turn": 2, "type": "end", "status": "completed"}]
            before = copy.deepcopy(records)
            result = summarize(json.loads(json.dumps(records)))
            self.assertEqual(result["turns"], {1: first, 2: second})
            self.assertEqual(result["conversation"], {"reported_turns": 2, "unreported_turns": 0, "totals": {
                "requests": 3, "complete": True, "input_tokens": 2000, "cache_read_tokens": 2560,
                "cache_write_tokens": 1024 if provider == "anthropic" else 0, "output_tokens": 290,
                "reasoning_tokens": 30 if provider == "openai" else 0,
                "cost_usd": "0.0149580" if provider == "anthropic" else "0.0111180"}})
            self.assertEqual(records, before)
            result["turns"][1]["input_tokens"] = 999
            self.assertEqual(records, before)

    def test_mixed_outcomes_dismissed_native_and_old_unreported_turns_stay_visible(self):
        records = []
        for number, status in enumerate(("completed", "failed", "cancelled", "interrupted"), 1):
            records.extend([{"turn": number, "type": "user", "dismissed": True},
                            {"turn": number, "type": "usage", "data": {
                                "input_tokens": 10, "output_tokens": 2, "complete": True, "cost_usd": "0.1"}},
                            {"turn": number, "type": "end", "status": status}])
        records.extend([{"turn": 5, "type": "user", "runtime": "codex-local"},
                        {"turn": 6, "type": "user"}, {"turn": 6, "type": "end", "status": "completed"}])
        result = summarize(records)
        self.assertEqual(result["turns"][5], None)
        self.assertEqual(result["turns"][6], None)
        self.assertEqual(result["conversation"], {"reported_turns": 4, "unreported_turns": 2, "totals": {
            "input_tokens": 40, "output_tokens": 8, "complete": False, "cost_usd": None}})

    def test_incomplete_last_snapshot_and_legacy_never_keep_positive_cost(self):
        for marker in ({"complete": False}, {}):
            records = [{"turn": 1, "type": "user"},
                       {"turn": 1, "type": "usage", "data": {"complete": True, "input_tokens": 10, "cost_usd": "0.5"}},
                       {"turn": 1, "type": "usage", "data": {"requests": 2, "input_tokens": 10, "cost_usd": "0.5", **marker}}]
            result = summarize(records)
            self.assertEqual(result["turns"][1], {"requests": 2, "input_tokens": 10, "complete": False, "cost_usd": None})
            self.assertEqual(result["conversation"]["totals"], result["turns"][1])
            self.assertNotIn("output_tokens", result["conversation"]["totals"])

    def test_complete_unpriced_is_distinct_from_missing_or_partial(self):
        records = [{"turn": 1, "type": "usage", "data": {"complete": True, "input_tokens": 100,
                    "output_tokens": 10, "cost_usd": None}}]
        result = summarize(records)
        self.assertTrue(result["conversation"]["totals"]["complete"])
        self.assertIsNone(result["conversation"]["totals"]["cost_usd"])
        records.append({"turn": 2, "type": "usage", "data": {"requests": 1, "complete": False, "cost_usd": None}})
        result = summarize(records)
        self.assertEqual(result["turns"][2], {"requests": 1, "complete": False, "cost_usd": None})
        self.assertFalse(result["conversation"]["totals"]["complete"])
        self.assertEqual(result["conversation"]["totals"]["input_tokens"], 100)

    def test_no_evidence_totals_unavailable_not_zero(self):
        self.assertEqual(summarize([]), {"turns": {}, "conversation": {
            "reported_turns": 0, "unreported_turns": 0, "totals": None}})
        self.assertEqual(summarize([{"turn": 1, "type": "user"}]), {"turns": {1: None}, "conversation": {
            "reported_turns": 0, "unreported_turns": 1, "totals": None}})

    def test_exact_historical_decimal_sum_and_invalid_legacy_numbers(self):
        a, b = "12345678901234567890.12345678901234567890", "0.00000000000000000001"
        records = [{"turn": n, "type": "usage", "data": {"complete": True, "cost_usd": cost}}
                   for n, cost in enumerate((a, b), 1)]
        self.assertEqual(summarize(records)["conversation"]["totals"]["cost_usd"],
                         "12345678901234567890.12345678901234567891")
        for invalid in ("NaN", "Infinity", "-1", "invalid", True):
            records[0]["data"]["cost_usd"] = invalid
            self.assertIsNone(summarize(records)["conversation"]["totals"]["cost_usd"])
        records[0]["data"] = {"complete": True, "input_tokens": -1, "output_tokens": 5, "cost_usd": "1", "private": "hidden"}
        snapshot = summarize(records)["turns"][1]
        self.assertEqual(snapshot, {"output_tokens": 5, "complete": False, "cost_usd": None})


if __name__ == "__main__":
    unittest.main()
