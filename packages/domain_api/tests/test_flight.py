"""The flight definition: it loads, maps to catalog commands and rejects bad requests before any step."""
import re
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate
from packages.run_cli import catalog
from packages.run_cli.classify import Invocation, classify

PACKAGE_DIR = Path(__file__).resolve().parents[1]
HARNESS = PACKAGE_DIR.parent / "flight-harness" / "src"
LAUNCHER = ["npm", "run", "flight", "--"]


def invalid(name):
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name,
            "message": f"Invalid parameter: {name}."}


def search(source="alaska", **changes):
    """The round trip the acceptance rows use: one adult, main cabin."""
    request = {"operation": "search", "source": source, "profile": "home", "origin": "SEA", "destination": "SFO",
               "depart": "2027-03-10", "return": "2027-03-13", "adults": 1, "cabin": "main"}
    request.update(changes)
    return {key: value for key, value in request.items() if value is not None}


class FlightCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.flight = definition.load(PACKAGE_DIR / "definitions" / "flight.json")
        cls.definitions = {"flight": cls.flight}
        cls.catalog = catalog.load()

    def words(self, arguments):
        request = validate("flight", arguments, self.definitions)
        self.assertIsInstance(request, Request, request)
        command = self.flight.command(request.operation, request.arguments)
        self.assertIsNone(command.payload)
        words = list(command.words)
        self.assertEqual(words[:4], LAUNCHER)
        return words

    def command_id(self, arguments):
        invocation = classify(self.words(arguments), None, self.catalog)
        self.assertIsInstance(invocation, Invocation, invocation)
        return invocation.command.id


class DefinitionTest(FlightCase):
    def test_the_file_loads_and_its_examples_validate(self):
        self.assertEqual(self.flight.tool, "flight")
        self.assertEqual(sorted(self.flight.operations), ["connection_status", "list_profiles", "list_sources", "search"])
        self.assertEqual(check_examples(self.flight), [])

    def test_every_operation_declares_its_whole_invocation_bound(self):
        bounded = definition.load(PACKAGE_DIR / "definitions" / "flight.json", require_bound=True)
        self.assertEqual({name: operation.max_invocation_seconds for name, operation in bounded.operations.items()},
                         {"search": 1500, "list_sources": 60, "list_profiles": 60, "connection_status": 300})

    def test_every_operation_is_a_read_and_its_examples_reach_a_catalog_command(self):
        expected = {"search": "F-11", "list_sources": "F-1", "list_profiles": "F-2", "connection_status": "F-9"}
        for name, operation in self.flight.operations.items():
            self.assertEqual(operation.effect, "read", name)
            self.assertTrue(operation.examples, name)
            for example in operation.examples:
                self.assertEqual(self.command_id(example), expected[name], example)

    def test_no_operation_can_start_a_sign_in_or_change_an_account(self):
        for name in self.flight.operations:
            words = self.flight.operations[name].command["args"]
            literal = [word for word in words if isinstance(word, str)]
            self.assertIn(literal, (["search"], ["sources"], ["profiles"], ["auth", "check"]), name)


class RowRequestTest(FlightCase):
    def test_a_fresh_search_for_each_airline(self):
        for source in ("alaska", "delta", "united"):
            words = self.words(search(source, fresh=True))
            self.assertEqual(words[4:], [
                "search", "--source", source, "--profile", "home", "--origin", "SEA", "--destination", "SFO",
                "--depart", "2027-03-10", "--return", "2027-03-13", "--adults", "1", "--children", "0",
                "--cabin", "=Main", "--refresh"])
            self.assertEqual(self.command_id(search(source, fresh=True)), "F-11")

    def test_the_saved_copy_is_the_same_search_without_a_refresh(self):
        fresh, saved = self.words(search("united", fresh=True)), self.words(search("united"))
        self.assertEqual(fresh[:-1], saved)
        self.assertNotIn("--refresh", saved)
        self.assertEqual(self.words(search("united", fresh=False)), saved)
        self.assertEqual(self.command_id(search("united")), "F-11")

    def test_the_saved_time_is_part_of_the_search_output(self):
        render = (HARNESS / "render.ts").read_text(encoding="utf-8")
        self.assertIn("Cached snapshot from ${result.searchedAt}; not refreshed.", render)
        self.assertIn("Fetched live for this request.", render)

    def test_return_choices_for_a_chosen_outbound_flight(self):
        words = self.words(search("delta", outbound_flight="DL3991", outbound_fare="Main Classic", fresh=True))
        self.assertEqual(words[words.index("--outbound-flight"):][:4],
                         ["--outbound-flight", "DL3991", "--outbound-fare", "Main Classic"])
        self.assertEqual(classify(words, None, self.catalog).command.id, "F-11")

    def test_every_search_field_maps_to_an_accepted_option(self):
        request = search("alaska", cabin=None, cabin_at_least="main", children=1, payment="points", max_stops=1,
                         outbound_departure="06:00-12:00", outbound_arrival="08:00-15:00",
                         return_departure="12:00-20:00", return_arrival="14:00-23:00", max_price=400, currency="USD",
                         max_points=30000, max_duration=300, min_layover=45, max_layover=180,
                         exclude_connections=["PDX", "LAX"], operating_airlines=["AS", "QX"],
                         outbound_flight="AS123,AS456", outbound_fare="Main", sort="price", limit=10, fresh=True)
        self.assertEqual(set(request) - {"operation"}, set(self.flight.operations["search"].fields) - {"cabin"})
        words = self.words(request)
        for pair in (["--points"], ["--cabin", ">=Main"], ["--stops", "<=1"], ["--children", "1"],
                     ["--exclude-connections", "PDX,LAX"], ["--airlines", "AS,QX"], ["--limit", "10"]):
            self.assertIn(pair[0], words)
            self.assertEqual(words[words.index(pair[0]):][:len(pair)], pair)
        self.assertEqual(classify(words, None, self.catalog).command.id, "F-11")

    def test_listing_sources_and_profiles(self):
        self.assertEqual(self.words({"operation": "list_sources"})[4:], ["sources"])
        self.assertEqual(self.words({"operation": "list_profiles", "source": "delta"})[4:],
                         ["profiles", "--source", "delta"])

    def test_connection_status_is_the_read_only_check(self):
        request = {"operation": "connection_status", "source": "alaska", "profile": "home"}
        self.assertEqual(self.words(request)[4:], ["auth", "check", "--source", "alaska", "--profile", "home"])
        invocation = classify(self.words(request), None, self.catalog)
        self.assertEqual((invocation.command.id, invocation.command.words), ("F-9", ("auth", "check")))


class RejectionTest(FlightCase):
    def check(self, arguments):
        return validate("flight", arguments, self.definitions)

    def test_a_return_before_the_departure_is_rejected(self):
        self.assertIn(self.check(search(**{"return": "2027-03-09"})), (invalid("return"), invalid("depart")))
        self.assertIsInstance(self.check(search(**{"return": "2027-03-10"})), Request)

    def test_unknown_operations_are_unsupported(self):
        for name in ("login", "auth_login", "setup", "enroll", "book", None):
            request = {"operation": name, "source": "alaska", "profile": "home"}
            self.assertEqual(self.check({k: v for k, v in request.items() if v is not None}),
                             results.unsupported_operation(), name)

    def test_unknown_fields_and_values_are_rejected(self):
        self.assertEqual(self.check(search(command="auth login")), invalid("command"))
        self.assertEqual(self.check(search(refresh=True)), invalid("refresh"))
        self.assertEqual(self.check(search(source="southwest")), invalid("source"))
        self.assertEqual(self.check(search(profile="--refresh")), invalid("profile"))
        self.assertEqual(self.check(search(origin="sea")), invalid("origin"))
        self.assertEqual(self.check(search(depart="03/10/2027")), invalid("depart"))
        self.assertEqual(self.check(search(adults=0)), invalid("adults"))
        self.assertEqual(self.check(search(cabin="business")), invalid("cabin"))
        self.assertEqual(self.check(search(fresh="yes")), invalid("fresh"))
        self.assertEqual(self.check({"operation": "connection_status", "source": "alaska", "profile": "home",
                                     "fresh": True}), invalid("fresh"))

    def test_missing_and_inconsistent_fields_are_rejected(self):
        self.assertEqual(self.check(search(source=None)), invalid("source"))
        self.assertEqual(self.check(search(profile=None)), invalid("profile"))
        self.assertEqual(self.check({"operation": "list_profiles"}), invalid("source"))
        self.assertEqual(self.check({"operation": "connection_status", "source": "delta"}), invalid("profile"))
        self.assertTrue(results.is_rejection(self.check(search(cabin_at_least="main"))))
        self.assertTrue(results.is_rejection(self.check(search(outbound_flight="AS123"))))
        self.assertTrue(results.is_rejection(self.check(search(outbound_flight="AS123", outbound_fare="Main",
                                                               **{"return": None}))))
        self.assertTrue(results.is_rejection(self.check(search(return_departure="08:00-12:00", **{"return": None}))))
        self.assertTrue(results.is_rejection(self.check(search(min_layover=120, max_layover=60))))


class ErrorsAndReadinessTest(FlightCase):
    def test_the_error_table_is_the_harness_codes_without_its_catch_all(self):
        source = (HARNESS / "errors.ts").read_text(encoding="utf-8")
        block = source[source.index("export const exitCodes = {"):source.index("} as const;")]
        codes = set(re.findall(r"\b([A-Z][A-Z0-9_]+)\s*:\s*\d+", block))
        self.assertIn("UNEXPECTED_RESPONSE", codes)
        self.assertEqual(set(self.flight.errors), codes - {"UNEXPECTED_RESPONSE"})

    def test_a_confirmed_sign_out_keeps_the_code_and_adds_a_detail(self):
        from packages.domain_api import errors as summaries
        harness = (HARNESS / "errors.ts").read_text(encoding="utf-8")
        self.assertIn('signedOutDetail = "SESSION_SIGNED_OUT"', harness)
        self.assertNotIn("SESSION_SIGNED_OUT", self.flight.errors)
        generic = self.flight.errors["AUTH_INTERACTION_REQUIRED"]
        signed_out = self.flight.error_details["AUTH_INTERACTION_REQUIRED"]["SESSION_SIGNED_OUT"]
        self.assertEqual(self.flight.error_details, {"AUTH_INTERACTION_REQUIRED": {"SESSION_SIGNED_OUT": signed_out}})
        self.assertIn("not established", generic)
        self.assertNotIn("signed out", generic)
        self.assertRegex(signed_out, "signed out.*needs sign-in.*did not sign in")

        def summary(*lines):
            stderr = "\n".join(["Profile 'home' could not complete auth-check with source 'alaska'. Some reason.",
                                *lines, "Logs saved at x"]) + "\n"
            code = summaries.detect_code(self.flight, "", stderr)
            return summaries.error_summary(code, self.flight, detail=summaries.detect_detail(self.flight, code, stderr))

        self.assertEqual(summary("Error code: AUTH_INTERACTION_REQUIRED", "Error detail: SESSION_SIGNED_OUT"),
                         {"status": "error", "error": "AUTH_INTERACTION_REQUIRED", "detail": "SESSION_SIGNED_OUT",
                          "message": signed_out})
        self.assertEqual(summary("Error code: AUTH_INTERACTION_REQUIRED"),
                         {"status": "error", "error": "AUTH_INTERACTION_REQUIRED", "message": generic})
        # the detail does not attach to any other code
        self.assertEqual(summary("Error code: ACCOUNT_VERIFICATION_REQUIRED", "Error detail: SESSION_SIGNED_OUT"),
                         {"status": "error", "error": "ACCOUNT_VERIFICATION_REQUIRED",
                          "message": self.flight.errors["ACCOUNT_VERIFICATION_REQUIRED"]})

    def test_error_lines_are_short_and_carry_no_path_or_investigation_request(self):
        details = {f"{code}.{name}": line for code, entry in self.flight.error_details.items() for name, line in entry.items()}
        for code, line in {**self.flight.errors, **details}.items():
            self.assertLessEqual(len(line), 200, code)
            self.assertNotRegex(line, r"(?i)\blogs?\b|diagnostic|inspect|trace|/|--|npm|auth (login|check|migrate)", code)

    def test_the_login_timeout_line_is_the_harness_sentence(self):
        source = (HARNESS / "errors.ts").read_text(encoding="utf-8")
        self.assertIn(f'loginTimeoutMessage = "{self.flight.errors["LOGIN_TIMEOUT"]}"', source)

    def test_busy_is_reported_without_waiting(self):
        self.assertIn("Nothing was started", self.flight.errors["PROFILE_BUSY"])
        # The harness turns a busy browser connection into this code instead of queueing.
        session = (HARNESS / "providers" / "extension-session.ts").read_text(encoding="utf-8")
        self.assertIn("error.reason==='busy'?'PROFILE_BUSY'", session)

    def test_the_readiness_marker_is_the_line_the_harness_prints_when_a_person_must_sign_in(self):
        self.assertEqual([(item["marker"], item["streams"]) for item in self.flight.readiness],
                         [("Complete login or verification for profile", ["stdout"])])
        marker = self.flight.readiness[0]["marker"]
        for name in ("cli.ts", "credential-accessor.ts", "providers/routed-session.ts"):
            self.assertIn("console.log(`" + marker, (HARNESS / name).read_text(encoding="utf-8"), name)


if __name__ == "__main__":
    unittest.main()
