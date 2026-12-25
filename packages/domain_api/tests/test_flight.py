"""The flight definition: its commands and its rejections."""
import unittest
from pathlib import Path

from packages.domain_api import definition, dispatch, errors, results
from packages.domain_api.validate import Request, validate

PACKAGE_DIR = Path(__file__).resolve().parents[1]
SEARCH = {"operation": "search", "source": "alaska", "profile": "home", "origin": "SEA", "destination": "SFO",
          "depart": "2027-03-10", "return": "2027-03-13", "cabin": "main"}


class FlightTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.flight = definition.load(PACKAGE_DIR / "definitions" / "flight.json", require_bound=True)

    def check(self, arguments):
        return validate("flight", arguments, {"flight": self.flight})

    def words(self, arguments):
        request = self.check(arguments)
        self.assertIsInstance(request, Request, request)
        command = self.flight.command(request.operation, request.arguments)
        self.assertIsNone(command.payload)
        return list(command.words)

    def test_an_airline_with_no_saved_account_still_searches_as_a_visitor(self):
        def shown(source):
            request = self.check({"operation": "list_profiles", "source": source})
            return dispatch._public_output(request, f"No profiles configured for {source}. Use profile add --source {source} --profile NAME.\n")
        self.assertEqual(shown("delta"), "No saved accounts are configured for delta. Searches show a visitor's prices; "
                         "signed-in prices need the person to set up an account.")
        self.assertIn("one-time email check", shown("expedia"))

    def test_each_operation_builds_its_fixed_command(self):
        launcher = ["npm", "run", "flight", "--"]
        self.assertEqual(self.words({**SEARCH, "fresh": True}), launcher + [
            "search", "--source", "alaska", "--profile", "home", "--origin", "SEA", "--destination", "SFO",
            "--depart", "2027-03-10", "--return", "2027-03-13", "--adults", "1", "--children", "0", "--cabin", "=Main", "--refresh"])
        self.assertNotIn("--refresh", self.words(SEARCH))  # the saved copy is the same search without a refresh
        without_cabin = {key: value for key, value in SEARCH.items() if key != "cabin"}
        filtered = self.words({**without_cabin, "cabin_at_least": "main", "payment": "points", "max_stops": 1,
                               "exclude_connections": ["PDX", "LAX"], "operating_airlines": ["AS", "QX"]})
        for pair in (["--points"], ["--cabin", ">=Main"], ["--stops", "<=1"], ["--exclude-connections", "PDX,LAX"], ["--airlines", "AS,QX"]):
            self.assertEqual(filtered[filtered.index(pair[0]):][:len(pair)], pair)
        at_most = self.words({**without_cabin, "source": "united", "cabin_at_most": "main", "sort": "price"})
        self.assertEqual(at_most[at_most.index("--cabin"):][:2], ["--cabin", "<=Main"])
        self.assertEqual(self.words({"operation": "list_sources"}), launcher + ["sources"])
        self.assertEqual(self.words({"operation": "list_profiles", "source": "delta"}), launcher + ["profiles", "--source", "delta"])
        # The connection status is the read-only check; nothing maps to a sign-in command.
        self.assertEqual(self.words({"operation": "connection_status", "source": "alaska", "profile": "home"}),
                         launcher + ["auth", "check", "--source", "alaska", "--profile", "home"])

    def test_bad_requests_are_rejected_before_any_step(self):
        self.assertTrue(results.is_rejection(self.check({**SEARCH, "return": "2027-03-09"})))
        self.assertTrue(results.is_rejection(self.check({**SEARCH, "outbound_flight": "AS123"})))
        # One cabin field at a time; cabin_at_most offers main only.
        self.assertTrue(results.is_rejection(self.check({**SEARCH, "cabin_at_most": "main"})))
        without_cabin = {key: value for key, value in SEARCH.items() if key != "cabin"}
        self.assertTrue(results.is_rejection(self.check({**without_cabin, "cabin_at_least": "saver", "cabin_at_most": "main"})))
        self.assertEqual(self.check({**without_cabin, "cabin_at_most": "first"})["parameter"], "cabin_at_most")
        self.assertEqual(self.check({**SEARCH, "profile": "--refresh"})["parameter"], "profile")
        self.assertEqual(self.check({**SEARCH, "command": "auth login"})["parameter"], "command")
        self.assertEqual(self.check({"operation": "login", "source": "alaska", "profile": "home"}), results.unsupported_operation())

    def test_a_search_may_leave_out_the_profile_but_the_connection_check_needs_it(self):
        # The utility settles a search without a profile: no --profile is passed.
        bare = {key: value for key, value in SEARCH.items() if key != "profile"}
        self.assertNotIn("--profile", self.words(bare))
        visitor = self.words({**bare, "profile": "@visitor"})
        self.assertEqual(visitor[visitor.index("--profile"):][:2], ["--profile", "@visitor"])
        self.assertEqual(self.check({**bare, "profile": "@home"})["parameter"], "profile")
        self.assertIsInstance(self.check({**bare, "outbound_flight": "AS123", "outbound_fare": "Main"}), Request)
        self.assertEqual(self.check({"operation": "connection_status", "source": "alaska"})["parameter"], "profile")
        description = self.flight.operations["search"].description
        for name in ("`Pricing: <state> <reason> [cause] [site_shows_signed_in]`", "pricing note", "the airline refused the login saved on this Mac"):
            self.assertIn(name, description)

    def test_a_profile_alias_may_join_its_segments_with_single_dots(self):
        words = self.words({"operation": "connection_status", "source": "alaska", "profile": "lifeng.wei"})
        self.assertEqual(words[-2:], ["--profile", "lifeng.wei"])
        self.assertIsInstance(self.check({**SEARCH, "profile": "a" * 15 + "." + "b" * 16}), Request)
        # Still at most 32 characters, starting with a letter or digit, and matched to its very end.
        for profile in (".", "..", ".wei", "lifeng.", "lifeng..wei", "lifeng.wei\n", "home\n", "lifeng/wei", "_lifeng.wei",
                        "a" * 16 + "." + "b" * 16):
            self.assertEqual(self.check({**SEARCH, "profile": profile})["parameter"], "profile", repr(profile))

    def test_a_failed_visitor_search_says_what_failed_and_why_the_sign_in_did(self):
        # The command's own two streams for live c-40327c47 (2026-12-24), which reached the person as unknown_error.
        note = ("Sign-in did not complete because the site did not accept the sign-in, so the search went on as a visitor who is not signed in. "
                "That visitor search did not return results, so no prices are given. The site did not accept the login saved on this Mac, so searches no "
                "longer use it. Check the login by signing in on the site yourself, then save it again by running this in the Personal Assistant folder: "
                "npm run flight -- auth enroll --source delta --profile home")
        stderr = ("Profile 'home' could not complete search with source 'delta'.\nError code: SITE_CHANGED\n"
                  "Error detail: RESULTS_UNREADABLE\nLogs saved at /runs/flight/diagnostic.json\n")
        code = errors.detect_code(self.flight, note, stderr)
        self.assertEqual(errors.error_summary(code, self.flight, partial=errors.partial_of(note, code, self.flight),
                                              detail=errors.detect_detail(self.flight, code, stderr)),
                         {"status": "error", "error": "SITE_CHANGED", "detail": "RESULTS_UNREADABLE", "partial": note,
                          "message": "The airline's flight results could not be read, so no prices are given. No fares were inferred."})

if __name__ == "__main__":
    unittest.main()
