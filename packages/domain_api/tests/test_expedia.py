"""Expedia as a source of the `flight` and `hotel` tools: typed requests build the harness commands,
every agreed failure kind retains its backend classification and reaches the assistant with a public
code and summary, and the verification-code prompt
is a readiness event on the stream each harness prints it to. Nothing here starts a utility."""
import json
import unittest
from pathlib import Path

from packages.domain_api import definition, errors, results
from packages.domain_api.execute import _Lines
from packages.domain_api.validate import Request, validate

PACKAGE_DIR = Path(__file__).resolve().parents[1]
ACCESS = PACKAGE_DIR.parent / "expedia" / "src" / "access.ts"
FLIGHT = ["npm", "run", "flight", "--"]
HOTEL = ["npm", "run", "hotel", "--"]
# The agreed failure line for each shared Expedia access/provider kind: (flight code, hotel code).
# None: that tool has no such failure. UNEXPECTED_RESPONSE is the catch-all both tools already use.
KINDS = {
    "setup-required": ("KEYCHAIN_SETUP_REQUIRED", "CREDENTIAL_SETUP_REQUIRED"),
    "keychain-locked": ("KEYCHAIN_LOCKED", "CREDENTIAL_LOCKED"),
    "invalid-record": ("ACCOUNT_BINDING_INVALID", "CREDENTIAL_INVALID_PAYLOAD"),
    "busy": ("PROFILE_BUSY", "PROFILE_BUSY"),
    **{kind: ("EXPEDIA_STORE_FAILED", "EXPEDIA_STORE_FAILED")
       for kind in ("lock-lost", "timeout", "conflict", "store-unavailable", "closed")},
    "cancelled": ("LOGIN_CANCELLED", "LOGIN_CANCELLED"),
    "login-timeout": ("LOGIN_TIMEOUT", "LOGIN_TIMEOUT"),
    "verification-failed": ("EXPEDIA_VERIFICATION_FAILED", "EXPEDIA_VERIFICATION_FAILED"),
    "verification-required": ("ACCOUNT_VERIFICATION_REQUIRED", "SIGNED_OUT"),
    "access-expired": ("ACCOUNT_VERIFICATION_REQUIRED", "SIGNED_OUT"),
    "identity-mismatch": ("IDENTITY_MISMATCH", "PROFILE_MISMATCH"),
    "rate-limited": ("EXPEDIA_RATE_LIMITED", "EXPEDIA_RATE_LIMITED"),
    "refused": ("EXPEDIA_ACCESS_REFUSED", "EXPEDIA_ACCESS_REFUSED"),
    "unavailable": ("EXPEDIA_UNAVAILABLE", "EXPEDIA_UNAVAILABLE"),
    "network": ("EXPEDIA_NETWORK_ERROR", "EXPEDIA_NETWORK_ERROR"),
    "invalid-request": ("INVALID_INPUT", "INVALID_SEARCH"),
    "ambiguous-destination": (None, "DESTINATION_AMBIGUOUS"),
    "no-results": ("NO_RESULTS", None),  # a hotel search with no hotels is a result, not a failure
    "unsupported": ("EXPEDIA_UNSUPPORTED", "EXPEDIA_UNSUPPORTED"),
}
# These backend identifiers are intentionally projected at the model boundary.
PUBLIC_CODES = {
    "KEYCHAIN_SETUP_REQUIRED": "credential_setup_required",
    "KEYCHAIN_LOCKED": "credential_locked",
    "CREDENTIAL_INVALID_PAYLOAD": "credential_invalid",
    "EXPEDIA_STORE_FAILED": "expedia_saved_access_failed",
}
PROMPT = ("Enter the Expedia verification code for profile 'home' in the dialog on this Mac. "
          "This request will resume automatically; press Cancel in the dialog to cancel.")
STAY = {"destination": "Seattle, WA, USA", "checkIn": "2027-02-10", "checkOut": "2027-02-12", "adults": 2,
        "currency": "USD", "payments": ["cash"]}


def recognised(tool: definition.Definition, stream: str, text: str) -> list[str]:
    """The readiness messages the executor pushes for ``text`` printed on ``stream``."""
    lines = _Lines([(item["marker"], item["message"]) for item in tool.readiness if stream in item["streams"]])
    return lines.feed((text + "\n").encode("utf-8"))


class ExpediaSource(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.flight = definition.load(PACKAGE_DIR / "definitions" / "flight.json", require_bound=True)
        cls.hotel = definition.load(PACKAGE_DIR / "definitions" / "hotel.json", require_bound=True)

    def words(self, tool, arguments):
        request = validate(tool.tool, arguments, {tool.tool: tool})
        self.assertIsInstance(request, Request, request)
        return list(tool.command(request.operation, request.arguments).words)

    def test_expedia_is_one_more_source_of_the_existing_operations(self):
        self.assertEqual(self.flight.fields["source"]["enum"], ["alaska", "delta", "united", "expedia"])
        self.assertEqual(sorted(self.flight.operations), ["connection_status", "list_profiles", "list_sources", "search"])
        self.assertEqual(sorted(self.hotel.operations), ["details", "hotels", "points", "rates"])
        for field in ("accounts", "hotels", "rooms"):
            self.assertEqual(self.hotel.fields[field]["items"]["properties"]["source"]["enum"],
                             ["ihg", "hilton", "marriott", "expedia"], field)
        self.assertEqual(self.hotel.fields["accounts"]["maxItems"], 3)

    def test_flight_requests_build_the_harness_commands(self):
        one_way = {"operation": "search", "source": "expedia", "profile": "home", "origin": "SEA", "destination": "SFO",
                   "depart": "2027-02-10", "adults": 2, "fresh": True}
        self.assertEqual(self.words(self.flight, one_way), FLIGHT + [
            "search", "--source", "expedia", "--profile", "home", "--origin", "SEA", "--destination", "SFO",
            "--depart", "2027-02-10", "--adults", "2", "--children", "0", "--refresh"])
        round_trip = self.words(self.flight, {**one_way, "return": "2027-02-14", "cabin": "first"})
        self.assertEqual(round_trip[round_trip.index("--return"):][:2], ["--return", "2027-02-14"])
        self.assertEqual(round_trip[round_trip.index("--cabin"):][:2], ["--cabin", "=First"])
        self.assertNotIn("--points", round_trip)
        self.assertEqual(self.words(self.flight, {"operation": "list_profiles", "source": "expedia"}),
                         FLIGHT + ["profiles", "--source", "expedia"])
        # The read-only check; there is still no sign-in, enrolment or contact operation.
        self.assertEqual(self.words(self.flight, {"operation": "connection_status", "source": "expedia", "profile": "home"}),
                         FLIGHT + ["auth", "check", "--source", "expedia", "--profile", "home"])
        for operation in ("enroll", "login", "signup"):
            self.assertEqual(validate("flight", {"operation": operation, "source": "expedia", "profile": "home"},
                                      {"flight": self.flight}), results.unsupported_operation())

    def test_hotel_requests_build_the_harness_commands_alongside_the_chains(self):
        accounts = [{"source": "expedia", "profile": "personal"}, {"source": "ihg", "profile": "personal"}]
        pairs = ["--source", "expedia", "--profile", "personal", "--source", "ihg", "--profile", "personal"]
        self.assertEqual(self.words(self.hotel, {"view": "hotels", "accounts": accounts, "destination": "Seattle, WA, USA",
                                                 "check_in": "2027-02-10", "check_out": "2027-02-12", "adults": 2}),
                         HOTEL + ["search", *pairs, "--destination", "Seattle, WA, USA", "--check-in", "2027-02-10",
                                  "--check-out", "2027-02-12", "--adults", "2", "--json"])
        # Deeper views and points still reach the harness, so it can answer Expedia's part with its own failure
        # while the chain's part continues.
        hotels = [{"source": "expedia", "hotel": "Synthetic Hotel"}, {"source": "ihg", "hotel": "Synthetic Hotel"}]
        opened = self.words(self.hotel, {"view": "details", "accounts": accounts, "query": STAY, "hotels": hotels})
        self.assertEqual(json.loads(opened[opened.index("--hotels") + 1]), hotels)
        rooms = [{**hotel, "room": "1 King Bed"} for hotel in hotels]
        read = self.words(self.hotel, {"view": "rates", "accounts": accounts, "query": STAY, "rooms": rooms})
        self.assertEqual(json.loads(read[read.index("--rooms") + 1]), rooms)
        self.assertEqual(self.words(self.hotel, {"view": "points", "accounts": accounts}), HOTEL + ["points", *pairs, "--json"])
        # One account per source and three at most, Expedia included.
        chains = [{"source": source, "profile": "personal"} for source in ("ihg", "hilton", "marriott")]
        for invalid in (chains + accounts[:1], accounts + [{"source": "expedia", "profile": "work"}]):
            self.assertEqual(validate("hotel", {"view": "points", "accounts": invalid}, {"hotel": self.hotel}),
                             results.invalid_parameter("accounts"))

    def test_every_agreed_failure_kind_has_a_classified_line(self):
        operator = "Synthetic Keychain diagnostic on macOS at /Users/synthetic/private-trace"
        for kind, codes in KINDS.items():
            for tool, code in zip((self.flight, self.hotel), codes):
                if code is None:
                    continue
                with self.subTest(tool=tool.tool, kind=kind, backend=code):
                    self.assertFalse(errors.is_catch_all(code, tool))
                    # Detection and operator evidence keep the backend identifier;
                    # a public alias must not replace the harness matching key.
                    raw = {"code": code, "message": operator}
                    self.assertEqual(errors.detect_code(tool, raw, ""), code)
                    self.assertEqual(errors.detect_code(tool, "", f"{operator}\nError code: {code}\n"), code)
                    expected = {"status": "error", "error": PUBLIC_CODES.get(code, code),
                                "message": tool.errors[code]}
                    public = errors.error_summary(code, tool)
                    self.assertEqual(public, expected)
                    self.assertTrue(public["message"].strip())
                    self.assertNotEqual(public["message"], errors.UNKNOWN_MESSAGE)
                    for private in ("keychain", "macos", "chrome", "browser", "extension", "device", "/users/"):
                        self.assertNotIn(private, json.dumps(public).lower())
                    self.assertEqual(raw, {"code": code, "message": operator})
                    if tool is self.hotel:
                        failure = {**raw, "step": "private-recovery-step"}
                        output = {"sections": [{"source": "expedia", "failure": failure, "parts": []}]}
                        self.assertEqual(errors.detect_code(tool, output, ""), code)
                        self.assertEqual(errors.reported_codes(tool, output), [code])
                        curated = errors.curated_failures(output, tool)
                        self.assertEqual(curated["sections"][0]["failure"],
                                         {"code": expected["error"], "message": expected["message"]})
                        self.assertEqual(output["sections"][0]["failure"],
                                         {"code": code, "message": operator, "step": "private-recovery-step"})
        # An unexpected response stays each tool's existing unclassified catch-all.
        self.assertTrue(errors.is_catch_all("UNEXPECTED_RESPONSE", self.flight))
        self.assertTrue(errors.is_catch_all("UNEXPECTED_RESPONSE", self.hotel))

    def test_a_flight_failure_keeps_its_code_and_line(self):
        stderr = "Expedia refused the request.\nError code: EXPEDIA_ACCESS_REFUSED\n"
        code = errors.detect_code(self.flight, "", stderr)
        self.assertEqual(errors.error_summary(code, self.flight),
                         {"status": "error", "error": "EXPEDIA_ACCESS_REFUSED",
                          "message": self.flight.errors["EXPEDIA_ACCESS_REFUSED"]})

    def test_an_expedia_hotel_section_fails_on_its_own_and_the_chain_section_stays(self):
        chain = {"source": "ihg", "profile": "personal", "parts": [{"hotels": [{"name": "Synthetic Hotel"}]}]}
        unsupported = {"source": "expedia", "profile": "personal", "parts": [],
                       "failure": {"code": "EXPEDIA_UNSUPPORTED", "message": "utility wording", "step": "capability"}}
        output = {"command": "open", "sections": [chain, unsupported], "retry": [], "next": []}
        curated = errors.curated_failures(output, self.hotel)
        self.assertEqual(curated["sections"][0], chain)
        self.assertEqual(curated["sections"][1]["failure"],
                         {"code": "EXPEDIA_UNSUPPORTED", "message": self.hotel.errors["EXPEDIA_UNSUPPORTED"]})
        # When every section failed, the call's error is the first classified section code.
        limited = {**unsupported, "failure": {"code": "EXPEDIA_RATE_LIMITED", "message": "utility wording"}}
        failed = {"command": "search", "sections": [limited], "retry": [], "next": []}
        self.assertEqual(errors.detect_code(self.hotel, failed, ""), "EXPEDIA_RATE_LIMITED")

    def test_the_verification_code_prompt_is_readiness_on_each_harness_stream(self):
        marker = "Enter the Expedia verification code"
        self.assertIn("`" + marker + " for profile", ACCESS.read_text(encoding="utf-8"))
        for tool, stream, other in ((self.flight, "stdout", "stderr"), (self.hotel, "stderr", "stdout")):
            expected = next(item["message"] for item in tool.readiness if item["marker"] == marker)
            self.assertEqual(recognised(tool, stream, PROMPT), [expected], tool.tool)
            self.assertEqual(recognised(tool, other, PROMPT), [], tool.tool)
        # The flight prompt is printed with the result text and is removed from what the assistant reads.
        self.assertEqual(errors.without_readiness(PROMPT + "\n1. Option", self.flight), "1. Option")


if __name__ == "__main__":
    unittest.main()
