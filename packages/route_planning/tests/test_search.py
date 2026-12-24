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
