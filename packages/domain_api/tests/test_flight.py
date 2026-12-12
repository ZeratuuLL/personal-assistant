"""The flight definition: its commands, its rejections, and its agreement with the flight harness."""
import re
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate

PACKAGE_DIR = Path(__file__).resolve().parents[1]
HARNESS = PACKAGE_DIR.parent / "flight-harness" / "src"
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

    def test_every_operation_is_a_bounded_read_with_a_valid_example(self):
        self.assertEqual(self.flight.max_invocation_seconds, 1500)
        self.assertEqual(check_examples(self.flight), [])
        for name, operation in self.flight.operations.items():
            self.assertEqual(operation.effect, "read", name)
            self.assertTrue(operation.examples, name)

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
        self.assertEqual(self.words({"operation": "list_sources"}), launcher + ["sources"])
        self.assertEqual(self.words({"operation": "list_profiles", "source": "delta"}), launcher + ["profiles", "--source", "delta"])
        # The connection status is the read-only check; nothing maps to a sign-in command.
        self.assertEqual(self.words({"operation": "connection_status", "source": "alaska", "profile": "home"}),
                         launcher + ["auth", "check", "--source", "alaska", "--profile", "home"])

    def test_bad_requests_are_rejected_before_any_step(self):
        self.assertTrue(results.is_rejection(self.check({**SEARCH, "return": "2027-03-09"})))
        self.assertTrue(results.is_rejection(self.check({**SEARCH, "outbound_flight": "AS123"})))
        self.assertEqual(self.check({**SEARCH, "profile": "--refresh"})["parameter"], "profile")
        self.assertEqual(self.check({**SEARCH, "command": "auth login"})["parameter"], "command")
        self.assertEqual(self.check({"operation": "login", "source": "alaska", "profile": "home"}), results.unsupported_operation())

    def test_a_profile_alias_may_join_its_segments_with_single_dots(self):
        words = self.words({"operation": "connection_status", "source": "alaska", "profile": "lifeng.wei"})
        self.assertEqual(words[-2:], ["--profile", "lifeng.wei"])
        self.assertIsInstance(self.check({**SEARCH, "profile": "a" * 15 + "." + "b" * 16}), Request)
        # Still at most 32 characters, starting with a letter or digit, and matched to its very end.
        for profile in (".", "..", ".wei", "lifeng.", "lifeng..wei", "lifeng.wei\n", "home\n", "lifeng/wei", "_lifeng.wei",
                        "a" * 16 + "." + "b" * 16):
            self.assertEqual(self.check({**SEARCH, "profile": profile})["parameter"], "profile", repr(profile))

    def test_the_error_table_agrees_with_the_harness(self):
        source = (HARNESS / "errors.ts").read_text(encoding="utf-8")
        block = source[source.index("export const exitCodes = {"):source.index("} as const;")]
        codes = set(re.findall(r"\b([A-Z][A-Z0-9_]+)\s*:\s*\d+", block))
        self.assertLessEqual(set(self.flight.errors), codes - {"UNEXPECTED_RESPONSE"})
        self.assertIn(f'loginTimeoutMessage = "{self.flight.errors["LOGIN_TIMEOUT"]}"', source)
        # A confirmed sign-out keeps its code and adds a detail; the code's own line stays uncertain.
        self.assertIn('signedOutDetail = "SESSION_SIGNED_OUT"', source)
        self.assertEqual(list(self.flight.error_details), ["AUTH_INTERACTION_REQUIRED"])
        self.assertIn("signed out", self.flight.error_details["AUTH_INTERACTION_REQUIRED"]["SESSION_SIGNED_OUT"])
        self.assertNotIn("signed out", self.flight.errors["AUTH_INTERACTION_REQUIRED"])

    def test_the_readiness_marker_is_the_line_the_harness_prints_when_a_person_must_sign_in(self):
        self.assertEqual([(item["marker"], item["streams"]) for item in self.flight.readiness],
                         [("Complete login or verification for profile", ["stdout"]),
                          ("Enter the Expedia verification code", ["stdout"])])  # see test_expedia
        marker = self.flight.readiness[0]["marker"]
        for name in ("cli.ts", "credential-accessor.ts", "providers/routed-session.ts"):
            self.assertIn("console.log(`" + marker, (HARNESS / name).read_text(encoding="utf-8"), name)


if __name__ == "__main__":
    unittest.main()
