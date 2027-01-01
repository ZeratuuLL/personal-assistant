"""The ``weather`` and ``map`` definitions: rows A1 to A4 build their commands, a bad request is
rejected before any step, an area endpoint says why it needs clarification, and a failure's
private trace holds no position."""
import datetime
import json
import unittest

import packages.domain_api.tests  # noqa: F401  gives the traces a test home, also under ``discover -s``
from packages.domain_api import definition, dispatch, errors, results, trace
from packages.domain_api.validate import Request, validate

TOMORROW = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
WEEK_AGO = (datetime.date.today() - datetime.timedelta(days=7)).isoformat()
DEFINITIONS = {name: definition.load(definition.DEFAULT_DIRECTORY / f"{name}.json", require_bound=True)
               for name in ("weather", "map")}


def words(tool, arguments):
    request = validate(tool, arguments, DEFINITIONS)
    assert isinstance(request, Request), request
    return request.definition.command(request.operation, request.arguments).words


class WeatherMapTest(unittest.TestCase):
    def test_rows_build_their_commands(self):
        # A1/A2: search, then a past day in metric; A3: place facts; A4: both modes arriving by a time.
        self.assertEqual(("bin/weather", "search", "Paris", "--country", "FR"),
                         words("weather", {"operation": "search", "query": "Paris", "country": "FR"}))
        self.assertEqual(("bin/weather", "get", "--latitude", "48.85341", "--longitude", "2.3488", "--timezone",
                          "Europe/Paris", "--date", WEEK_AGO, "--units", "metric", "--deadline", "4"),
                         words("weather", {"operation": "day", "latitude": 48.85341, "longitude": 2.3488,
                                           "timezone": "Europe/Paris", "date": WEEK_AGO, "units": "metric"}))
        self.assertEqual(("bin/place-info", "get", "--query", "Space Needle, Seattle, WA",
                          "--include", "hours", "--include", "rating", "--json"),
                         words("map", {"operation": "place", "query": "Space Needle, Seattle, WA",
                                       "include": ["hours", "rating"]}))
        self.assertEqual(("bin/place-info", "nearby", "--search", "coffee", "--json", "--", "-33.8568,151.2153"),
                         words("map", {"operation": "nearby", "near_coordinates": "-33.8568,151.2153", "search": "coffee"}))
        self.assertEqual(("bin/route-plan", "plan", "--origin", "400 Broad St, Seattle, WA",
                          "--destination", "17801 International Blvd, SeaTac, WA", "--mode", "drive", "--mode",
                          "transit", "--arrive-by", f"{TOMORROW}T17:30:00", "--time-zone", "America/Los_Angeles", "--json"),
                         words("map", {"operation": "route", "origin_address": "400 Broad St, Seattle, WA",
                                       "destination_address": "17801 International Blvd, SeaTac, WA",
                                       "modes": ["drive", "transit"], "arrive_by": f"{TOMORROW}T17:30:00",
                                       "time_zone": "America/Los_Angeles"}))

    def test_bad_requests_are_rejected_before_any_step(self):
        self.assertEqual(results.invalid_parameter("date"), validate(
            "weather", {"operation": "day", "latitude": 1, "longitude": 2, "timezone": "UTC", "date": "last week"}, DEFINITIONS))
        self.assertEqual(results.invalid_parameter("origin_query"), validate(
            "map", {"operation": "route", "origin_address": "1 Main St", "origin_query": "Space Needle",
                    "destination_place_id": "ChIJ_x"}, DEFINITIONS))
        self.assertEqual(results.invalid_parameter("rail_only"), validate(
            "map", {"operation": "route", "origin_address": "1 Main St", "destination_place_id": "ChIJ_x",
                    "modes": ["drive"], "rail_only": True}, DEFINITIONS))
        self.assertEqual(results.invalid_parameter("near_coordinates"), validate(
            "map", {"operation": "nearby", "near_coordinates": "Seattle", "search": "coffee"}, DEFINITIONS))

    def test_an_area_endpoint_says_why_and_offers_no_place_id(self):
        # Observed 2026-12-06 (redacted): a named market that Google resolves only to a neighborhood.
        output = {"schema_version": "route-plan.v1", "status": "needs_clarification", "message": "area",
                  "candidates": [], "clarification": "area", "matched": "Market, Seattle, WA, USA"}
        loaded = DEFINITIONS["map"]
        code = errors.detect_code(loaded, output, "Error detail: area\n")
        result = errors.error_summary(code, loaded, partial=errors.partial_of(output, code, loaded),
                                      detail=errors.detect_detail(loaded, code, "Error detail: area\n"))
        self.assertEqual(("needs_clarification", "area", []), (result["error"], result["detail"], result["partial"]["candidates"]))
        self.assertIn("its place identifier will not work either", result["message"])

    def test_maps_backend_failures_project_public_codes_and_recovery_meaning(self):
        loaded = DEFINITIONS["map"]
        cases = {
            "keychain_access_denied": ("credential_access_denied", ("not been authorized", "access setup", "approve")),
            "keychain_interaction_required": ("credential_interaction_required", ("access setup", "approve or unlock")),
            "keychain_cancelled": ("credential_access_cancelled", ("cancelled", "access setup", "when ready")),
            "keychain_conflict": ("credential_update_conflict", ("changed while", "retry credential enrollment")),
            "keychain_invalid_item": ("credential_unreadable", ("unreadable", "enroll it again")),
            "keychain_unavailable": ("credential_access_unavailable", ("unavailable",)),
            "keychain_error": ("credential_access_error", ("could not be read",)),
            "setup_required": ("setup_required", ("not set up", "access setup")),
        }
        operator_message = "macOS Keychain access: run npm run setup in a terminal (see docs/setup.md)."
        for code, (public_code, meaning) in cases.items():
            for schema in ("route-plan.v1", "place-info.v1"):
                with self.subTest(code=code, schema=schema):
                    output = {"schema_version": schema, "status": code, "message": operator_message}
                    result = errors.error_summary(code, loaded, partial=errors.partial_of(output, code, loaded))
                    self.assertEqual(result["error"], public_code)
                    for phrase in meaning:
                        self.assertIn(phrase, result["message"])

    def test_a_failure_trace_keeps_the_code_and_no_position(self):
        link = "https://www.google.com/maps/dir/?api=1&origin=47.6205%2C-122.3493"
        weather = {"operation": "day", "latitude": 47.6205, "longitude": -122.3493, "timezone": "America/Los_Angeles",
                   "date": "today"}
        route = {"operation": "route", "origin_coordinates": "47.6205,-122.3493", "destination_place_id": "ChIJ_x"}
        cases = (
            ("weather", weather, "failed", {"status": "failed", "place": {"latitude": 47.6205, "longitude": -122.3493}}),
            ("map", route, "network_error", {"status": "network_error", "origin": {"label": "47.6205, -122.3493"}, "maps_url": link}),
        )
        for tool, arguments, code, output in cases:
            for printed in (output, json.dumps(output)):
                with self.subTest(tool=tool, printed=type(printed).__name__):
                    request, call_id = validate(tool, arguments, DEFINITIONS), trace.call_id_for()
                    result = dispatch._shape(request, {
                        "status": "completed", "exit_code": 2, "output": printed,
                        "stderr": f"{code}: no answer for 47.6205,-122.3493 {link}\n"}, call_id)
                    if printed is output:  # The part that came back is still returned.
                        self.assertEqual({key: value for key, value in output.items() if key != "status"}, result["partial"])
                    record = trace.lookup(call_id)
                    self.assertIsNotNone(record, "no trace was stored, so nothing was checked")
                    self.assertEqual((code, 2, sorted(request.arguments)),
                                     tuple(record["trace"][key] for key in ("code", "exit_code", "fields")))
                    self.assertEqual(f"exit status 2, code {code}", record["error"]["message"])
                    self.assertNotRegex(json.dumps(record), r"47\.62|122\.34")


if __name__ == "__main__":
    unittest.main()
