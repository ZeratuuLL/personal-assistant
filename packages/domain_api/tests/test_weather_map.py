"""The ``weather`` and ``map`` definitions (node 6a): load, map to approved catalog commands,
accept the requests rows A1 to A4 need, and reject invalid requests before any step."""
import datetime
import subprocess
import unittest
from unittest import mock

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate
from packages.run_cli import catalog as run_cli_catalog
from packages.run_cli import classify

DEFINITIONS = definition.DEFAULT_DIRECTORY
TOMORROW = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
WEEK_AGO = (datetime.date.today() - datetime.timedelta(days=7)).isoformat()

# The requests the frozen rows need, as the assistant would send them.
ROWS = {
    "A1 search": ("weather", {"operation": "search", "query": "Cambridge", "country": "US"}, "W-1"),
    "A1 day": ("weather", {"operation": "day", "latitude": 42.3751, "longitude": -71.1056,
                           "timezone": "America/New_York", "date": "tomorrow", "units": "imperial",
                           "country": "US"}, "W-2"),
    "A2 search": ("weather", {"operation": "search", "query": "Paris", "country": "FR"}, "W-1"),
    "A2 day": ("weather", {"operation": "day", "latitude": 48.85341, "longitude": 2.3488,
                           "timezone": "Europe/Paris", "date": WEEK_AGO, "units": "metric",
                           "country": "FR"}, "W-2"),
    "A3 place": ("map", {"operation": "place", "query": "Space Needle, Seattle, WA",
                         "include": ["hours", "rating"]}, "PI-1"),
    "A3 place by id": ("map", {"operation": "place", "place_id": "ChIJ-bfVTh8VkFQRDZLQnmioK9s",
                               "include": ["hours", "rating"]}, "PI-1"),
    "A4 route": ("map", {"operation": "route", "origin_address": "400 Broad St, Seattle, WA",
                         "destination_address": "17801 International Blvd, SeaTac, WA",
                         "modes": ["drive", "transit"], "arrive_by": f"{TOMORROW}T17:30:00",
                         "time_zone": "America/Los_Angeles", "buffer_minutes": 15}, "RP-1"),
}


class WeatherMapCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = {name: definition.load(DEFINITIONS / f"{name}.json") for name in ("weather", "map")}
        cls.catalog = run_cli_catalog.load()

    def check(self, tool, arguments):
        return validate(tool, arguments, self.definitions)

    def classified(self, request: Request):
        command = request.definition.command(request.operation, request.arguments)
        return command, classify.classify(list(command.words), command.payload, self.catalog)


class LoadTest(WeatherMapCase):
    def test_files_load_and_examples_validate(self):
        for name, loaded in self.definitions.items():
            with self.subTest(tool=name):
                self.assertEqual(name, loaded.tool)
                self.assertEqual([], check_examples(loaded))
                self.assertEqual([], [op for op in loaded.operations.values() if op.effect != "read"])

    def test_the_package_loader_finds_both(self):
        loaded = definition.load_all()
        self.assertIn("weather", loaded)
        self.assertIn("map", loaded)

    def test_every_operation_declares_its_call_bound(self):
        # weather: 4 s network deadline plus start-up and executor margin; map: one 60 s
        # HTTP budget plus start-up, key read and executor margin. No human window in either.
        expected = {"weather": {"search": 60, "day": 60}, "map": {"place": 120, "route": 120}}
        for name, bounds in expected.items():
            with self.subTest(tool=name):
                loaded = definition.load(DEFINITIONS / f"{name}.json", require_bound=True)
                self.assertEqual(bounds, {op.name: op.max_invocation_seconds for op in loaded.operations.values()})


class CommandTest(WeatherMapCase):
    def test_every_example_builds_an_approved_command(self):
        expected = {("weather", "search"): "W-1", ("weather", "day"): "W-2",
                    ("map", "place"): "PI-1", ("map", "route"): "RP-1"}
        for name, loaded in self.definitions.items():
            for operation in loaded.operations.values():
                self.assertTrue(operation.examples, f"{name}.{operation.name} has no example")
                for example in operation.examples:
                    with self.subTest(tool=name, example=example):
                        request = self.check(name, example)
                        self.assertIsInstance(request, Request)
                        command, invocation = self.classified(request)
                        self.assertIsInstance(invocation, classify.Invocation, invocation)
                        self.assertEqual(expected[(name, operation.name)], invocation.entry_id)
                        self.assertIsNone(command.payload)

    def test_row_requests_validate_and_build_approved_commands(self):
        for row, (tool, arguments, entry) in ROWS.items():
            with self.subTest(row=row):
                request = self.check(tool, arguments)
                self.assertIsInstance(request, Request, request)
                command, invocation = self.classified(request)
                self.assertIsInstance(invocation, classify.Invocation, invocation)
                self.assertEqual(entry, invocation.entry_id)

    def test_built_words(self):
        _, arguments, _ = ROWS["A2 day"]
        request = self.check("weather", arguments)
        self.assertEqual(("bin/weather", "get", "--latitude", "48.85341", "--longitude", "2.3488",
                          "--timezone", "Europe/Paris", "--date", WEEK_AGO, "--units", "metric",
                          "--country", "FR", "--deadline", "4"), self.classified(request)[0].words)
        _, arguments, _ = ROWS["A3 place"]
        self.assertEqual(("bin/place-info", "get", "--query", "Space Needle, Seattle, WA",
                          "--include", "hours", "--include", "rating", "--json"),
                         self.classified(self.check("map", arguments))[0].words)
        _, arguments, _ = ROWS["A4 route"]
        self.assertEqual(("bin/route-plan", "plan", "--origin", "400 Broad St, Seattle, WA",
                          "--destination", "17801 International Blvd, SeaTac, WA",
                          "--mode", "drive", "--mode", "transit", "--arrive-by", f"{TOMORROW}T17:30:00",
                          "--time-zone", "America/Los_Angeles", "--buffer-minutes", "15", "--json"),
                         self.classified(self.check("map", arguments))[0].words)

    def test_driving_is_the_default_mode(self):
        request = self.check("map", {"operation": "route", "origin_query": "Space Needle, Seattle, WA",
                                     "destination_coordinates": "47.4502,-122.3088"})
        command, invocation = self.classified(request)
        self.assertEqual("RP-1", invocation.entry_id)
        self.assertIn(("--mode", "drive"), list(zip(command.words, command.words[1:])))


class RejectionTest(WeatherMapCase):
    def assert_rejected_before_any_step(self, tool, arguments, parameter):
        with mock.patch.object(subprocess, "Popen", side_effect=AssertionError("a process was started")), \
                mock.patch.object(subprocess, "run", side_effect=AssertionError("a process was started")):
            result = self.check(tool, arguments)
        self.assertTrue(results.is_rejection(result), result)
        self.assertEqual(results.invalid_parameter(parameter), result)

    def test_weather_rejects_a_relative_phrase_as_date(self):
        _, arguments, _ = ROWS["A2 day"]
        self.assert_rejected_before_any_step("weather", {**arguments, "date": "last week"}, "date")

    def test_weather_deadline(self):
        _, arguments, _ = ROWS["A2 day"]
        command, invocation = self.classified(self.check("weather", {**arguments, "deadline": 12.5}))
        self.assertEqual("W-2", invocation.entry_id)
        self.assertEqual(("--deadline", "12.5"), command.words[-2:])
        for value in (0.5, 16):
            self.assert_rejected_before_any_step("weather", {**arguments, "deadline": value}, "deadline")
        self.assert_rejected_before_any_step("weather", {"operation": "search", "query": "Paris", "deadline": 5},
                                             "deadline")

    def test_weather_rejects_other_faults(self):
        self.assert_rejected_before_any_step("weather", {"operation": "search", "query": "--country"}, "query")
        self.assert_rejected_before_any_step("weather", {"operation": "day", "latitude": 91, "longitude": 0,
                                                         "timezone": "UTC", "date": "today"}, "latitude")
        self.assert_rejected_before_any_step("weather", {"operation": "search", "query": "Paris", "units": "metric"},
                                             "units")

    def test_map_rejects_two_origins(self):
        _, arguments, _ = ROWS["A4 route"]
        self.assert_rejected_before_any_step("map", {**arguments, "origin_query": "Space Needle, Seattle, WA"},
                                             "origin_query")

    def test_map_rejects_other_faults(self):
        _, route, _ = ROWS["A4 route"]
        self.assert_rejected_before_any_step("map", {**route, "depart_at": "now"}, "depart_at")
        self.assert_rejected_before_any_step("map", {**route, "modes": ["drive"], "rail_only": True}, "rail_only")
        self.assert_rejected_before_any_step("map", {**route, "buffer_minutes": 2000}, "buffer_minutes")
        self.assert_rejected_before_any_step("map", {**route, "arrive_by": "5:30 pm tomorrow"}, "arrive_by")
        self.assert_rejected_before_any_step("map", {"operation": "place", "query": "Space Needle",
                                                     "place_id": "abc", "include": ["hours"]}, "place_id")
        self.assert_rejected_before_any_step("map", {"operation": "place", "query": "Space Needle"}, "include")

    def test_unknown_operation_is_unsupported(self):
        self.assertEqual(results.unsupported_operation(), self.check("map", {"operation": "enroll"}))
        self.assertEqual(results.unsupported_operation(), self.check("weather", {"operation": "forecast"}))


class RouteClarificationTest(WeatherMapCase):
    """Observed 2026-12-06 (redacted): a named market that Google resolves only to a neighborhood."""

    STDOUT = {"schema_version": "route-plan.v1", "status": "needs_clarification",
              "message": "This place is an area such as a neighborhood or city, not one location; give a street "
                         "address with a building number, a specific venue, or coordinates.",
              "request": {"origin": {"query": "Market, Seattle, WA"}, "destination": {"place_id": "ChIJ_zoo"},
                          "modes": ["drive"], "arrive_by": "2026-12-12T18:30:00Z", "time_zone": "America/Los_Angeles"},
              "source": "Google Maps", "modes": [], "candidates": [], "clarification": "area",
              "matched": "Market — Market, Seattle, WA, USA"}

    def summary(self, stderr):
        from packages.domain_api import errors
        loaded = self.definitions["map"]
        code = errors.detect_code(loaded, self.STDOUT, stderr)
        return errors.error_summary(code, loaded, partial=errors.partial_of(self.STDOUT, code, loaded),
                                    detail=errors.detect_detail(loaded, code, stderr))

    def test_an_area_says_why_and_lists_no_place_id_to_resubmit(self):
        result = self.summary("Error detail: area\n")
        self.assertEqual(("error", "needs_clarification", "area"), (result["status"], result["error"], result["detail"]))
        self.assertIn("not one location, so its place identifier will not work either", result["message"])
        self.assertEqual([], result["partial"]["candidates"])
        self.assertEqual("area", result["partial"]["clarification"])
        self.assertNotIn("message", result["partial"])

    def test_without_a_detail_the_general_line_applies(self):
        result = self.summary("")
        self.assertNotIn("detail", result)
        self.assertIn("choose one of the listed candidates", result["message"])


if __name__ == "__main__":
    unittest.main()
