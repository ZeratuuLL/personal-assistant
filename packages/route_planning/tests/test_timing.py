from datetime import timedelta
import copy
import unittest
from packages.route_planning.models import parse_request, parse_time
from packages.route_planning.timing import driving_result, transit_result

START = parse_time("2026-09-14T08:00-07:00")
BASE = {"origin": "A", "destination": "B", "modes": ["transit"], "depart_at": "2026-09-14T08:00-07:00", "arrival_deadline": "2026-09-14T09:15-07:00", "buffer_minutes": 10}


def ride(depart, arrive, vehicle="SUBWAY"):
    return {"travelMode": "TRANSIT", "transitDetails": {"stopDetails": {"departureTime": depart, "arrivalTime": arrive,
            "departureStop": {"name": "Station A"}, "arrivalStop": {"name": "Station B"}},
            "transitLine": {"nameShort": "1 Line", "vehicle": {"type": vehicle}}}}


def fixture():
    return {"data": {"routes": [{"distanceMeters": 25000, "duration": "3120s", "staticDuration": "3120s", "legs": [{"steps": [
        {"travelMode": "WALK", "staticDuration": "300s"},
        ride("2026-09-14T08:13-07:00", "2026-09-14T08:55-07:00"),
        {"travelMode": "WALK", "staticDuration": "300s"}]}]}]}, "queried_at": START - timedelta(days=1), "completed_at": START - timedelta(days=1) + timedelta(seconds=1), "attempts": 1}


class TimingTests(unittest.TestCase):
    def test_transit_readiness_wait_and_walk_are_distinct(self):
        result = transit_result(fixture(), parse_request(BASE, START - timedelta(days=1)))
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["departure"], START + timedelta(minutes=8))
        self.assertEqual(result["arrival"], START + timedelta(hours=1))
        self.assertEqual(result["initial_wait_seconds"], 480)
        self.assertEqual(result["duration_seconds"], 3120)
        self.assertEqual(result["elapsed_from_readiness_seconds"], 3600)
        self.assertEqual(result["walking_seconds"], 600)
        self.assertEqual(result["deadline"]["slack_seconds"], 300)

    def test_missing_walking_or_anchor_is_unknown(self):
        for field in ("walk", "anchor", "legs", "mode"):
            response = fixture()
            steps = response["data"]["routes"][0]["legs"][0]["steps"]
            if field == "walk": del steps[0]["staticDuration"]
            if field == "anchor": del steps[1]["transitDetails"]["stopDetails"]["arrivalTime"]
            if field == "legs": response["data"]["routes"][0]["legs"] = []
            if field == "mode": del steps[0]["travelMode"]
            result = transit_result(response, parse_request(BASE, START - timedelta(days=1)))
            self.assertEqual(result["status"], "timing_unknown")
            self.assertEqual(result["deadline"]["status"], "unknown")
            self.assertNotIn("arrival", result)

    def test_train_constraint_checks_every_vehicle_and_alternative(self):
        response = fixture()
        route = response["data"]["routes"][0]
        other = copy.deepcopy(route)
        route["legs"][0]["steps"][1]["transitDetails"]["transitLine"]["vehicle"]["type"] = "BUS"
        request = parse_request({**BASE, "rail_only": True}, START - timedelta(days=1))
        self.assertEqual(transit_result(response, request)["status"], "no_matching_itinerary")
        response["data"]["routes"].append(other)
        result = transit_result(response, request)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["usable_itineraries"], 1)

    def test_impossible_transfer_and_start_before_readiness(self):
        response = fixture()
        steps = response["data"]["routes"][0]["legs"][0]["steps"]
        steps.insert(2, {"travelMode": "WALK", "staticDuration": "600s"})
        steps.insert(3, ride("2026-09-14T08:59-07:00", "2026-09-14T09:10-07:00"))
        self.assertEqual(transit_result(response, parse_request(BASE, START - timedelta(days=1)))["status"], "timing_unknown")
        request = parse_request({**BASE, "depart_at": "2026-09-14T08:09-07:00"}, START - timedelta(days=1))
        self.assertEqual(transit_result(fixture(), request)["status"], "timing_unknown")

    def test_transit_arrive_by_buffer_exact_and_expired(self):
        request = parse_request({"origin": "A", "destination": "B", "modes": ["transit"], "arrive_by": "2026-09-14T09:00-07:00", "buffer_minutes": 1}, START - timedelta(days=1))
        self.assertEqual(transit_result(fixture(), request)["status"], "no_suitable_departure")
        response = fixture();response["completed_at"] = START + timedelta(minutes=9)
        self.assertEqual(transit_result(response, request)["status"], "no_suitable_departure")

    def test_now_drive_latency_straddle_and_fallback(self):
        request = parse_request({"origin": "A", "destination": "B", "arrival_deadline": "2026-09-14T08:30:05-07:00"}, START)
        response = {"data": {"routes": [{"duration": "1800s", "distanceMeters": 20000, "staticDuration": "1200s"}]}, "queried_at": START, "completed_at": START + timedelta(seconds=10)}
        result = driving_result(response, None, request)
        self.assertEqual(result["arrival"], START + timedelta(minutes=30))
        self.assertEqual(result["deadline"]["status"], "uncertain_due_to_query_latency")
        response["data"]["fallbackInfo"] = {"routingMode": "FALLBACK_TRAFFIC_UNAWARE"}
        result = driving_result(response, None, request)
        self.assertEqual(result["status"], "degraded")
        self.assertEqual(result["deadline"]["status"], "unknown")

    def test_empty_fallback_metadata_does_not_certify_traffic(self):
        request = parse_request({"origin": "A", "destination": "B"}, START)
        response = {"data": {"routes": [{"duration": "1s", "distanceMeters": 10}], "fallbackInfo": {}}, "queried_at": START, "completed_at": START}
        self.assertFalse(driving_result(response, None, request)["traffic_reliable"])

    def test_malformed_vehicle_names_remain_a_controlled_route_error(self):
        request = parse_request({**BASE, "rail_only": True}, START - timedelta(days=1))
        for field in ("vehicle", "line", "stop"):
            response = fixture()
            details = response["data"]["routes"][0]["legs"][0]["steps"][1]["transitDetails"]
            if field == "vehicle": details["transitLine"]["vehicle"]["type"] = {}
            if field == "line": details["transitLine"]["nameShort"] = {"unexpected": "object"}
            if field == "stop": details["stopDetails"]["departureStop"]["name"] = ["unexpected"]
            result = transit_result(response, request)
            self.assertEqual(result["status"], "provider_invalid_response")
            self.assertEqual(result["deadline"]["status"], "unknown")

    def test_transit_midnight_preserves_elapsed_and_initial_wait(self):
        response = fixture()
        route = response["data"]["routes"][0]
        route["duration"] = route["staticDuration"] = "6720s"
        stop = route["legs"][0]["steps"][1]["transitDetails"]["stopDetails"]
        stop["departureTime"] = "2026-09-14T23:13-07:00"
        stop["arrivalTime"] = "2026-09-15T00:55-07:00"
        request = parse_request({**BASE, "depart_at": "2026-09-14T23:00-07:00", "arrival_deadline": "2026-09-15T01:15-07:00"}, START)
        result = transit_result(response, request)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["arrival"], parse_time("2026-09-15T01:00-07:00"))
        self.assertEqual(result["elapsed_from_readiness_seconds"], 7200)
        self.assertEqual(result["initial_wait_seconds"], 480)
