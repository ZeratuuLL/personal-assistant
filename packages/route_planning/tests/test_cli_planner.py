from contextlib import redirect_stderr, redirect_stdout
from datetime import timedelta
import io
import json
import tempfile
import unittest
from unittest.mock import patch
import httpx
from packages.route_planning.cli import main
from packages.route_planning.client import GoogleClient
from packages.route_planning.models import RouteError, utc_now, utc_iso

POINTS = ["--origin-coordinates", "47.6205,-122.3493", "--destination-coordinates", "47.4502,-122.3088"]


class CommandTests(unittest.TestCase):
    def invoke(self, args, handler=None, key_error=None, raw=False):
        calls = []
        def handle(request):
            if raw:
                return handler(request)
            calls.append(json.loads(request.content))
            return handler(calls[-1])
        client_factory = lambda *_: GoogleClient("synthetic-key", transport=httpx.MockTransport(handle))
        output = io.StringIO()
        with patch("packages.route_planning.credentials.get_key", side_effect=key_error, return_value="synthetic-key") as key, patch("packages.route_planning.client.GoogleClient", side_effect=client_factory), redirect_stdout(output):
            code = main(args)
        return code, output.getvalue(), calls, key.call_count

    def test_invalid_input_precedes_key_access_and_does_not_echo_arguments(self):
        for args in (["plan", "--json", *POINTS, "--arrive-by", "2026-10-05T09:00Z", "--depart-at", "now"],
                     ["plan", "--json", "--api-key", "synthetic-do-not-print"]):
            code, output, calls, reads = self.invoke(args)
            self.assertEqual(code, 2)
            self.assertEqual(json.loads(output)["status"], "invalid_input")
            self.assertEqual(reads, 0)
            self.assertNotIn("synthetic-do-not-print", output)
            self.assertFalse(calls)

    def test_an_area_endpoint_names_its_kind_on_stderr(self):
        # Observed 2026-12-06, redacted: a named market resolved only to a neighborhood.
        area = {"places": [{"location": {"latitude": 47.609, "longitude": -122.342}, "id": "ChIJ_area",
                            "formattedAddress": "Market, Seattle, WA, USA", "displayName": {"text": "Market"},
                            "types": ["neighborhood", "political"]}]}
        errors = io.StringIO()
        with redirect_stderr(errors):
            code, output, calls, _ = self.invoke(
                ["plan", "--json", "--origin-query", "Market, Seattle, WA", "--destination-coordinates",
                 "47.6687,-122.3502", "--mode", "drive", "--arrive-by", utc_iso(utc_now() + timedelta(days=6)),
                 "--time-zone", "America/Los_Angeles"], handler=lambda _: httpx.Response(200, json=area))
        result = json.loads(output)
        self.assertEqual((2, "needs_clarification", "area", []),
                         (code, result["status"], result["clarification"], result["candidates"]))
        self.assertEqual(1, len(calls))
        self.assertEqual("Error detail: area\n", errors.getvalue())

    def test_missing_setup_returns_actionable_safe_json(self):
        code, output, calls, _ = self.invoke(["plan", "--json", *POINTS], key_error=RouteError("setup_required", "Run bin/route-plan auth enroll."))
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output)["status"], "setup_required")
        self.assertFalse(calls)

    def test_drive_and_transit_normal_interface_keeps_wait_accounting(self):
        depart = (utc_now() + timedelta(days=1)).replace(microsecond=0)
        def handler(body):
            route = {"distanceMeters": 26000, "duration": "1800s", "staticDuration": "1500s"}
            if body["travelMode"] == "TRANSIT":
                route.update(duration="3120s", staticDuration="3120s", legs=[{"steps": [
                    {"travelMode": "WALK", "staticDuration": "300s"},
                    {"travelMode": "TRANSIT", "transitDetails": {"stopDetails": {
                        "departureTime": utc_iso(depart + timedelta(minutes=13)), "arrivalTime": utc_iso(depart + timedelta(minutes=55)),
                        "departureStop": {"name": "Westlake"}, "arrivalStop": {"name": "SeaTac/Airport"}},
                        "transitLine": {"nameShort": "1 Line", "vehicle": {"type": "SUBWAY"}}}},
                    {"travelMode": "WALK", "staticDuration": "300s"}]}])
            return httpx.Response(200, json={"routes": [route]})
        args = ["plan", "--json", *POINTS, "--mode", "drive", "--mode", "transit", "--rail-only", "--depart-at", utc_iso(depart), "--arrival-deadline", utc_iso(depart + timedelta(minutes=75)), "--buffer-minutes", "10"]
        code, output, calls, _ = self.invoke(args, handler)
        data = json.loads(output)
        self.assertEqual(code, 0)
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["modes"][1]["initial_wait_seconds"], 480)
        self.assertEqual(data["request_accounting"]["total_attempts"], 2)
        self.assertEqual(calls[0]["origin"], calls[1]["origin"])
        self.assertEqual(calls[1]["transitPreferences"]["allowedTravelModes"], ["RAIL"])
        self.assertNotIn("routingPreference", calls[1])
        self.assertEqual(calls[0]["departureTime"], utc_iso(depart))
        self.assertEqual(data["modes"][1]["deadline"]["status"], "meets")

    def test_partial_failure_retains_drive_in_text_and_json(self):
        def handler(body):
            if body["travelMode"] == "TRANSIT": return httpx.Response(403, json={"error": {"message": "synthetic-do-not-print"}})
            return httpx.Response(200, json={"routes": [{"distanceMeters": 26000, "duration": "1800s"}]})
        args = ["plan", *POINTS, "--mode", "drive", "--mode", "transit"]
        for flags in ([], ["--json"]):
            code, output, calls, _ = self.invoke([*args, *flags], handler)
            self.assertEqual(code, 0)
            self.assertIn("partial", output)
            self.assertIn("Google Maps", output)
            self.assertNotIn("synthetic-do-not-print", output)
            self.assertEqual(len(calls), 2)
        self.assertEqual(json.loads(output)["modes"][0]["status"], "ok")

    def test_arrive_by_ordinary_request_flow_is_bounded_and_reverified(self):
        cutoff = (utc_now() + timedelta(days=1)).replace(second=0, microsecond=0)
        handler = lambda _: httpx.Response(200, json={"routes": [{"distanceMeters": 26000, "duration": "1800s", "staticDuration": "1500s"}]})
        code, output, calls, _ = self.invoke(["plan", "--json", *POINTS, "--arrive-by", utc_iso(cutoff)], handler)
        data = json.loads(output)
        self.assertEqual(code, 0)
        result = data["modes"][0]
        self.assertEqual(result["status"], "verified_candidate")
        self.assertEqual(calls[-1]["departureTime"], result["departure"])
        self.assertEqual(sum(c["departureTime"] == result["departure"] for c in calls), 2)
        self.assertLessEqual(len(calls), 10)
        self.assertTrue(all("arrivalTime" not in c for c in calls))

    def test_duplicate_json_and_file_flag_mix_fail_before_credentials(self):
        with tempfile.NamedTemporaryFile(mode="w", suffix=".json") as handle:
            handle.write('{"origin":"A","origin":"B","destination":"C"}')
            handle.flush()
            for args in (["plan", "--json", "--request-file", handle.name], ["plan", "--json", "--request-file", handle.name, *POINTS]):
                code, output, _, reads = self.invoke(args)
                self.assertEqual(code, 2)
                self.assertEqual(json.loads(output)["status"], "invalid_input")
                self.assertEqual(reads, 0)

    def test_enrollment_rejects_noninteractive_without_secret_or_key_access(self):
        code, output, _, reads = self.invoke(["auth", "enroll", "--json"])
        self.assertEqual(json.loads(output)["status"], "setup_required")
        self.assertEqual(reads, 0)

    def test_authorize_reports_fixed_result_without_key_or_routine_read(self):
        for error, status, exit_code in ((None, "authorized", 0),
                                         (RouteError("keychain_cancelled", "Keychain authorization was cancelled at the macOS dialog."), "keychain_cancelled", 2),
                                         (RuntimeError("synthetic-key leaked in a native exception"), "internal_error", 2)):
            output = io.StringIO()
            with patch("packages.route_planning.credentials.authorize_existing", side_effect=error) as authorize, \
                 patch("packages.route_planning.credentials.get_key") as get_key, redirect_stdout(output):
                code = main(["auth", "authorize", "--json"])
            result = json.loads(output.getvalue())
            self.assertEqual((exit_code, status, {"schema_version", "status", "message"}), (code, result["status"], set(result)))
            self.assertNotIn("synthetic-key", output.getvalue())
            authorize.assert_called_once_with()
            get_key.assert_not_called()

    def test_malformed_transit_vehicle_preserves_other_mode(self):
        def handler(body):
            route = {"duration": "60s", "distanceMeters": 100}
            if body["travelMode"] == "TRANSIT":
                route["legs"] = [{"steps": [{"travelMode": "TRANSIT", "transitDetails": {"transitLine": {"vehicle": {"type": {}}}}}]}]
            return httpx.Response(200, json={"routes": [route]})
        code, output, _, _ = self.invoke(["plan", "--json", *POINTS, "--mode", "drive", "--mode", "transit", "--rail-only"], handler)
        result = json.loads(output)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["modes"][0]["status"], "ok")
        self.assertEqual(result["modes"][1]["status"], "provider_invalid_response")

    def test_single_degraded_drive_is_partial_with_unknown_deadline(self):
        handler = lambda _: httpx.Response(200, json={"routes": [{"duration": "1800s", "distanceMeters": 26000}], "fallbackInfo": {"routingMode": "FALLBACK_TRAFFIC_UNAWARE"}})
        deadline = utc_iso(utc_now() + timedelta(hours=1))
        code, output, _, _ = self.invoke(["plan", "--json", *POINTS, "--arrival-deadline", deadline], handler)
        result = json.loads(output)
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["modes"][0]["status"], "degraded")
        self.assertEqual(result["modes"][0]["distance_meters"], 26000)
        self.assertEqual(result["modes"][0]["deadline"]["status"], "unknown")

    def test_a_building_centre_endpoint_is_routed_by_place_id_with_a_warning(self):
        # Observed 2026-12-06, redacted: a street address Google matches at its building's centre.
        found = {"location": {"latitude": 47.6088, "longitude": -122.3404}, "placeId": "ChIJ_building",
                 "formattedAddress": "85 Market St", "granularity": "GEOMETRIC_CENTER", "types": ["premise", "street_address"]}
        sent = []
        handle = lambda request: httpx.Response(200, json={"results": [found]}) if request.method == "GET" else (
            sent.append(json.loads(request.content)) or httpx.Response(200, json={"routes": [{"distanceMeters": 6874, "duration": "933s"}]}))
        code, output, _, _ = self.invoke(["plan", "--json", "--origin", "85 Market St", "--destination-coordinates",
                                          "47.6687,-122.3502"], handler=handle, raw=True)
        result = json.loads(output)
        self.assertEqual("building_centre", result["resolved_endpoints"]["origin"]["precision"])
        self.assertIn("The origin address is located at the centre of its building, not at a specific entrance.", result["warnings"])
        self.assertEqual({"placeId": "ChIJ_building"}, sent[0]["origin"])
