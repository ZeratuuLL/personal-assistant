from datetime import timedelta
import unittest
from packages.route_planning.models import RouteError, parse_request, parse_time
from packages.route_planning.search import arrive_by_drive

NOW = parse_time("2026-09-14T06:00-07:00")
ENDPOINT = {"label": "Point", "latitude": 47.6, "longitude": -122.3, "place_id": None}


class FakeBudget:
    def __init__(self): self.count = 0
    def attempts_for(self, category): return self.count


class Routes:
    def __init__(self, fn):
        self.budget, self.fn, self.calls = FakeBudget(), fn, []
    def compute(self, origin, destination, mode, *, departure=None, attempt_limit=None):
        if self.budget.count >= attempt_limit:
            raise RouteError("request_budget_exceeded", "Budget exhausted.")
        self.budget.count += 1
        self.calls.append(departure)
        value = self.fn(departure, self.calls.count(departure))
        if isinstance(value, Exception): raise value
        routes = [] if value is None else [{"distanceMeters": 30000, "duration": f"{value}s", "staticDuration": "1800s"}]
        return {"data": {"routes": routes}, "queried_at": NOW, "completed_at": NOW + timedelta(seconds=1), "attempts": 1}


def request(**patch):
    return parse_request({"origin": "A", "destination": "B", "arrive_by": "2026-09-14T09:00-07:00", "buffer_minutes": 10, **patch}, NOW)


class SearchTests(unittest.TestCase):
    def run_search(self, client, req=None):
        return arrive_by_drive(client, ENDPOINT, ENDPOINT, req or request(), clock=lambda: NOW)

    def test_exact_candidate_is_requeried_and_buffer_respected(self):
        client = Routes(lambda *_: 1800)
        result = self.run_search(client)
        self.assertEqual(result["status"], "verified_candidate")
        self.assertEqual(result["departure"], parse_time("2026-09-14T08:20-07:00"))
        self.assertEqual(result["arrival"], request().cutoff)
        self.assertEqual(client.calls[-1], result["departure"])
        self.assertGreaterEqual(client.calls.count(result["departure"]), 2)
        self.assertLessEqual(len(client.calls), 10)

    def test_final_change_never_returns_old_feasible_result(self):
        client = Routes(lambda _, visit: 1800 if visit == 1 else 7200)
        result = self.run_search(client)
        self.assertEqual(result["status"], "search_incomplete")
        self.assertNotIn("departure", result)
        self.assertNotIn("arrival", result)

    def test_nonmonotonic_window_found_by_coarse_fallback(self):
        def travel(depart, _):
            # Clipping stalls at the early boundary, but a middle window works.
            if parse_time("2026-09-14T07:00-07:00") < depart < parse_time("2026-09-14T08:00-07:00"):
                return 1800
            return 4 * 3600
        client = Routes(travel)
        result = self.run_search(client)
        self.assertEqual(result["status"], "verified_candidate")
        self.assertLessEqual(result["arrival"], request().cutoff)
        self.assertLessEqual(client.budget.count, 10)
        exploratory = [s["departure"] for s in result["search"]["samples"] if s["stage"] == "exploration"]
        self.assertEqual(len(exploratory), len(set(exploratory)))
        self.assertIn(parse_time("2026-09-14T07:26-07:00"), exploratory)

    def test_empty_coverage_is_not_impossibility_or_network_failure(self):
        result = self.run_search(Routes(lambda *_: None))
        self.assertEqual(result["status"], "no_route_at_checked_times")
        result = self.run_search(Routes(lambda *_: RouteError("network_error", "Network unavailable.")))
        self.assertEqual(result["status"], "search_incomplete")
        result = self.run_search(Routes(lambda *_: 36000))
        self.assertEqual(result["status"], "no_suitable_departure")

    def test_operational_guard_explicit_and_no_calls_when_window_empty(self):
        client = Routes(lambda *_: 10)
        result = self.run_search(client, request(arrive_by="2026-09-14T06:01-07:00", buffer_minutes=0))
        self.assertEqual(result["status"], "no_suitable_departure")
        self.assertEqual(client.budget.count, 0)
        self.assertEqual(result["search"]["effective_earliest_departure"], NOW + timedelta(minutes=2))

    def test_wide_window_can_find_trip_longer_than_a_day(self):
        client = Routes(lambda *_: 30 * 3600)
        result = self.run_search(client, request(arrive_by="2026-09-17T09:00-07:00"))
        self.assertEqual(result["status"], "verified_candidate")
        self.assertLess(result["departure"], request(arrive_by="2026-09-17T09:00-07:00").cutoff - timedelta(days=1))

    def test_retries_cannot_consume_reserved_verification_attempts(self):
        class RetryRoutes(Routes):
            def compute(self, *args, **kwargs):
                # Simulate a transport that uses its permitted retry budget.
                if self.budget.count < 2:
                    self.budget.count += 1
                return super().compute(*args, **kwargs)
        client = RetryRoutes(lambda *_: 1800)
        result = self.run_search(client)
        self.assertEqual(result["status"], "verified_candidate")
        self.assertLessEqual(client.budget.count, 10)
        self.assertEqual(sum(s["attempts"] for s in result["search"]["samples"]), client.budget.count)

    def test_fixed_point_cycle_stops_and_exact_verification_still_required(self):
        client = Routes(lambda t, _: 3600 if t.hour >= 15 else 1800)
        result = self.run_search(client)
        self.assertEqual(result["status"], "verified_candidate")
        explored = [s["departure"] for s in result["search"]["samples"] if s["stage"] == "exploration"]
        self.assertEqual(len(explored), len(set(explored)))
        self.assertEqual(result["search"]["samples"][-1]["stage"], "verification")
        self.assertLessEqual(client.budget.count, 10)
