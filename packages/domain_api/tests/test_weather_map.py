"""The ``weather`` and ``map`` definitions: rows A1 to A4 build their commands, a bad request is
rejected before any step, and an area endpoint says why it needs clarification."""
import datetime
import json
import unittest

from packages.domain_api import definition, errors, results
from packages.domain_api.validate import Request, check_examples, validate

TOMORROW = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
WEEK_AGO = (datetime.date.today() - datetime.timedelta(days=7)).isoformat()
DEFINITIONS = {name: definition.load(definition.DEFAULT_DIRECTORY / f"{name}.json", require_bound=True)
               for name in ("weather", "map")}


def words(tool, arguments):
    request = validate(tool, arguments, DEFINITIONS)
    assert isinstance(request, Request), request
    return request.definition.command(request.operation, request.arguments).words


class WeatherMapTest(unittest.TestCase):
    def test_examples_and_bounds(self):
        for loaded in DEFINITIONS.values():
            self.assertEqual([], check_examples(loaded))
        self.assertEqual({60, 120}, {op.max_invocation_seconds for d in DEFINITIONS.values() for op in d.operations.values()})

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
                    found = errors.detect_code(loaded, output, "")
                    self.assertEqual(found, code)  # Backend detection retains the operator status.
                    result = errors.error_summary(found, loaded, partial=errors.partial_of(output, found, loaded))
                    self.assertEqual(result["error"], public_code)
                    for phrase in meaning:
                        self.assertIn(phrase, result["message"])
                    public = json.dumps(result).lower()
                    for private in ("keychain", "macos", "device", "terminal", "npm", "docs/", "bin/", "/users/",
                                    "--maps", "auth authorize"):
                        self.assertNotIn(private, public)
                    self.assertEqual(output, {"schema_version": schema, "status": code, "message": operator_message})


if __name__ == "__main__":
    unittest.main()
