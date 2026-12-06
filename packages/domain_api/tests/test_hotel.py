"""The `hotel` definition: it loads, its views map to approved hotel commands, the requests the
hotel rows need validate, and an invalid stay is rejected before anything is built or started.

Nothing here starts the hotel utility, a browser or a provider request.
"""
import datetime
import re
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate
from packages.run_cli import catalog as run_cli_catalog
from packages.run_cli.classify import Invocation, classify

PACKAGE_DIR = Path(__file__).resolve().parents[1]
REPO = PACKAGE_DIR.parents[1]
HARNESS = REPO / "packages" / "hotel-harness" / "src"

LOGIN_TIMEOUT = ("Human login is still needed. This attempt timed out after 10 minutes. "
                 "Make sure the person is available to sign in before calling this tool again.")
THREE = [{"source": "ihg", "profile": "personal"}, {"source": "hilton", "profile": "personal"},
         {"source": "marriott", "profile": "personal"}]
TODAY = datetime.date(2027, 3, 1)
# The hotel commands each view may map to, by catalog entry.
ENTRIES = {"hotels": ("H-8", "search"), "points": ("H-11", "points")}


def day(offset):
    return (TODAY + datetime.timedelta(days=offset)).isoformat()


def hotels(**changes):
    """A8: the three chains, downtown Miami, two adults, check-in in 15 days and out in 18, fresh."""
    request = {"view": "hotels", "accounts": THREE, "destination": "Downtown Miami, FL, USA",
               "check_in": day(15), "check_out": day(18), "adults": 2, "fresh": True}
    request.update(changes)
    return {key: value for key, value in request.items() if value is not None}


def points(**changes):
    """A10: the three balances."""
    request = {"view": "points", "accounts": THREE}
    request.update(changes)
    return {key: value for key, value in request.items() if value is not None}


class HotelDefinition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.hotel = definition.load(PACKAGE_DIR / "definitions" / "hotel.json")
        cls.definitions = {"hotel": cls.hotel}
        cls.catalog = run_cli_catalog.load()

    def check(self, arguments):
        return validate("hotel", arguments, self.definitions)

    def accepted(self, arguments):
        outcome = self.check(arguments)
        self.assertIsInstance(outcome, Request, outcome)
        return outcome

    def words(self, arguments):
        request = self.accepted(arguments)
        command = self.hotel.command(request.operation, request.arguments)
        self.assertIsNone(command.payload)
        return list(command.words)

    def classified(self, arguments):
        words = self.words(arguments)
        invocation = classify(words, None, self.catalog)
        self.assertIsInstance(invocation, Invocation, (words, invocation))
        return words, invocation

    def assert_invalid(self, arguments, name):
        self.assertEqual(self.check(arguments), results.invalid_parameter(name))

    # -- the common check

    def test_the_file_loads_with_read_views_selected_by_view(self):
        self.assertEqual(self.hotel.tool, "hotel")
        self.assertEqual(self.hotel.selector, "view")
        self.assertEqual(sorted(self.hotel.operations), sorted(ENTRIES))
        self.assertEqual({operation.effect for operation in self.hotel.operations.values()}, {"read"})
        self.assertEqual(check_examples(self.hotel), [])
        self.assertEqual(sorted(definition.load_all()["hotel"].operations), sorted(ENTRIES))

    def test_every_view_builds_a_command_the_existing_classifier_approves(self):
        requests = {"hotels": hotels(), "points": points()}
        for view, (entry, word) in ENTRIES.items():
            with self.subTest(view=view):
                words, invocation = self.classified(requests[view])
                self.assertEqual(words[:5], ["npm", "run", "hotel", "--", word])
                self.assertEqual(invocation.entry_id, entry)
                self.assertEqual(words[-1], "--json")
                self.assertTrue(self.hotel.operations[view].examples)
                for example in self.hotel.operations[view].examples:
                    self.assertEqual(self.classified(example)[1].entry_id, entry)

    def test_every_optional_field_still_builds_an_approved_command(self):
        full = hotels(payments=["cash", "points", "cash_points"], max_distance=2.5, distance_unit="mi", name="Inn",
                      brand="Hampton", page_timeout_seconds=40, weekdays_only=True)
        words, _ = self.classified(full)
        for pair in (["--payments", "cash,points,cash_points"], ["--max-distance", "2.5"], ["--distance-unit", "mi"],
                     ["--name", "Inn"], ["--brand", "Hampton"], ["--page-timeout", "40"]):
            self.assertEqual(words[words.index(pair[0]):words.index(pair[0]) + 2], pair)
        self.assertIn("--weekdays-only", words)
        flexible, _ = self.classified(hotels(check_in=None, check_out=None, arrival_from=day(15), arrival_through=day(17), nights=3))
        self.assertEqual(flexible[flexible.index("--arrival-from"):flexible.index("--arrival-from") + 6],
                         ["--arrival-from", day(15), "--arrival-through", day(17), "--nights", "3"])
        self.assertNotIn("--check-in", flexible)
        self.assertEqual(self.classified(points(page_timeout_seconds=60))[0][-3:], ["--page-timeout", "60", "--json"])

    # -- the rows

    def test_a8_search_names_each_chain_and_fetches_fresh(self):
        words = self.words(hotels())
        self.assertEqual(words, ["npm", "run", "hotel", "--", "search",
                                 "--source", "ihg", "--profile", "personal", "--source", "hilton", "--profile", "personal",
                                 "--source", "marriott", "--profile", "personal",
                                 "--destination", "Downtown Miami, FL, USA", "--check-in", day(15), "--check-out", day(18),
                                 "--adults", "2", "--refresh", "--json"])
        self.assertNotIn("--refresh", self.words(hotels(fresh=None)))
        self.assertEqual(self.accepted(hotels(fresh=None)).arguments["fresh"], False)

    def test_a10_points_takes_only_the_accounts(self):
        self.assertEqual(self.words(points())[4:], ["points", "--source", "ihg", "--profile", "personal", "--source", "hilton",
                                                    "--profile", "personal", "--source", "marriott", "--profile", "personal", "--json"])
        self.assert_invalid(points(fresh=True), "fresh")
        self.assert_invalid(points(destination="Miami"), "destination")

    def test_one_to_three_sources_at_most_one_account_per_chain(self):
        for count in (1, 2, 3):
            self.accepted(points(accounts=THREE[:count]))
            self.accepted(hotels(accounts=THREE[:count]))
        self.assert_invalid(points(accounts=[]), "accounts")
        self.assert_invalid(points(accounts=THREE + [{"source": "ihg", "profile": "work"}]), "accounts")
        self.assert_invalid(points(accounts=[THREE[0], {"source": "ihg", "profile": "work"}]), "accounts")
        self.assert_invalid(hotels(accounts=[THREE[0], {"source": "ihg", "profile": "work"}]), "accounts")
        self.assert_invalid(points(accounts=[{"source": "hyatt", "profile": "personal"}]), "accounts.source")
        self.assert_invalid(points(accounts=[{"source": "ihg", "profile": "Not A Profile"}]), "accounts.profile")
        self.assert_invalid(points(accounts=None), "accounts")

    # -- E1 and the other rejections before any step

    def test_e1_check_out_before_check_in_is_rejected_before_any_step(self):
        outcome = self.check(hotels(check_in=day(15), check_out=day(14)))
        self.assertEqual(outcome, {"status": "rejected", "error": "invalid_parameter", "parameter": "check_out",
                                   "message": "Invalid parameter: check_out."})
        # A rejection is a plain result, not a request: no command is built and nothing is started.
        self.assertNotIsInstance(outcome, Request)
        self.assert_invalid(hotels(check_out=day(15)), "check_out")  # a stay of no nights

    def test_stay_dates_are_exact_or_flexible_and_complete(self):
        self.assert_invalid(hotels(check_out=None), "check_out")
        self.assert_invalid(hotels(check_in=None), "check_in")
        self.assert_invalid(hotels(check_in=None, check_out=None), "check_in")
        self.assert_invalid(hotels(arrival_from=day(15), arrival_through=day(16), nights=2), "arrival_from")
        self.assert_invalid(hotels(check_in=None, check_out=None, arrival_from=day(15), nights=2), "arrival_through")
        self.assert_invalid(hotels(check_in=None, check_out=None, arrival_from=day(15), arrival_through=day(16)), "nights")
        self.assert_invalid(hotels(check_in=None, check_out=None, arrival_from=day(16), arrival_through=day(15), nights=2), "arrival_through")
        self.assert_invalid(hotels(check_in="2027-02-30"), "check_in")
        self.assert_invalid(hotels(check_in="15 days from today"), "check_in")

    def test_other_invalid_requests_are_rejected_by_name(self):
        cases = [
            (hotels(adults=4), "adults"), (hotels(adults="2"), "adults"), (hotels(adults=None), "adults"),
            (hotels(destination=None), "destination"), (hotels(destination=""), "destination"),
            (hotels(payments=["certificate"]), "payments"), (hotels(payments=["cash", "cash"]), "payments"),
            (hotels(max_distance=2), "distance_unit"), (hotels(distance_unit="mi"), "max_distance"),
            (hotels(distance_unit="yd", max_distance=2), "distance_unit"),
            (hotels(page_timeout_seconds=121), "page_timeout_seconds"),
            (hotels(currency="EUR"), "currency"), (hotels(children=1), "children"), (hotels(profile="personal"), "profile"),
        ]
        for arguments, name in cases:
            with self.subTest(name=name):
                self.assert_invalid(arguments, name)

    def test_there_is_no_connection_status_or_setup_operation(self):
        for view in ("status", "connection_status", "auth_status", "search", "open", "rooms", "sources", "profiles", "enroll", None):
            with self.subTest(view=view):
                self.assertEqual(self.check({"view": view, "accounts": THREE}), results.unsupported_operation())
        self.assertEqual(self.check({"operation": "points", "accounts": THREE}), results.unsupported_operation())

    # -- errors and readiness against the utility's own source

    def test_the_error_table_names_exactly_the_utility_codes_with_short_lines(self):
        source = (HARNESS / "errors.ts").read_text(encoding="utf-8")
        codes = re.findall(r"^\s{2}([A-Z][A-Z0-9_]+):\s*'", source, flags=re.MULTILINE)
        self.assertGreater(len(codes), 40)
        self.assertEqual(sorted(self.hotel.errors), sorted(set(codes)))
        self.assertEqual(self.hotel.errors["LOGIN_TIMEOUT"], LOGIN_TIMEOUT)
        self.assertIn(f"LOGIN_TIMEOUT:'{LOGIN_TIMEOUT}'", source)
        for code, line in self.hotel.errors.items():
            with self.subTest(code=code):
                self.assertTrue(0 < len(line) <= 200 and "\n" not in line)
                # The assistant has no command line: no line tells it to run one.
                self.assertIsNone(re.search(r"npm run|bin/|--[a-z]|chrome://|\.app\b|README", line), line)

    def test_the_readiness_marker_is_the_line_the_utility_prints_when_a_person_must_sign_in(self):
        self.assertEqual(len(self.hotel.readiness), 1)
        ready = self.hotel.readiness[0]
        self.assertEqual(ready["streams"], ["stderr"])
        self.assertIn(ready["marker"], (HARNESS / "providers" / "connector-run.ts").read_text(encoding="utf-8"))
        self.assertNotIn("password", ready["message"].lower())


if __name__ == "__main__":
    unittest.main()
