"""The `hotel` definition: the requests the hotel rows need build the utility's commands, and an
invalid stay or a repeated chain is rejected before anything is built. Nothing here starts a utility."""
import json
import re
import unittest
from pathlib import Path

from packages.domain_api import definition, errors, results
from packages.domain_api.validate import Request, check_examples, validate

PACKAGE_DIR = Path(__file__).resolve().parents[1]
HARNESS = PACKAGE_DIR.parents[1] / "packages" / "hotel-harness" / "src"
THREE = [{"source": source, "profile": "personal"} for source in ("ihg", "hilton", "marriott")]
ACCOUNTS = [word for account in THREE for word in ("--source", account["source"], "--profile", "personal")]
QUERY = {"destination": "Downtown Miami, FL, USA", "checkIn": "2027-03-16", "checkOut": "2027-03-19", "adults": 2,
         "currency": "USD", "payments": ["cash", "points"]}
HOTELS = [{"source": account["source"], "hotel": "Synthetic Hotel"} for account in THREE]
ROOMS = [{**entry, "room": "1 King Bed"} for entry in HOTELS]
# Codes the validator makes unreachable through this tool: one room of 1-3 adults, payments from the
# declared list, and one to three different chains are all checked before the utility starts.
UNREACHABLE = {"INVALID_OCCUPANCY", "INVALID_PAYMENT", "INVALID_COMPARISON"}


def hotels(**changes):
    """A8: the three chains, downtown Miami, two adults, check-in in 15 days and out in 18, fresh."""
    request = {"view": "hotels", "accounts": THREE, "destination": "Downtown Miami, FL, USA",
               "check_in": "2027-03-16", "check_out": "2027-03-19", "adults": 2, "fresh": True, **changes}
    return {key: value for key, value in request.items() if value is not None}


class HotelDefinition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.hotel = definition.load(PACKAGE_DIR / "definitions" / "hotel.json", require_bound=True)

    def check(self, arguments):
        return validate("hotel", arguments, {"hotel": self.hotel})

    def words(self, arguments):
        request = self.check(arguments)
        self.assertIsInstance(request, Request, request)
        return list(self.hotel.command(request.operation, request.arguments).words)

    def test_four_read_views_each_with_a_valid_example_and_no_status_operation(self):
        self.assertEqual(sorted(self.hotel.operations), ["details", "hotels", "points", "rates"])
        self.assertEqual({operation.effect for operation in self.hotel.operations.values()}, {"read"})
        self.assertTrue(all(operation.examples for operation in self.hotel.operations.values()))
        self.assertEqual(check_examples(self.hotel), [])
        self.assertEqual(self.hotel.failure_paths, ("sections.failure.code",))
        for view in ("status", "connection_status", "search", "enroll"):
            self.assertEqual(self.check({"view": view, "accounts": THREE}), results.unsupported_operation())

    def test_the_row_requests_build_the_utility_commands(self):
        self.assertEqual(self.words(hotels()), ["npm", "run", "hotel", "--", "search", *ACCOUNTS,
                                                "--destination", "Downtown Miami, FL, USA", "--check-in", "2027-03-16",
                                                "--check-out", "2027-03-19", "--adults", "2", "--refresh", "--json"])
        opened = self.words({"view": "details", "accounts": THREE, "query": QUERY, "hotels": HOTELS})
        self.assertEqual(opened[:17] + opened[17::2], ["npm", "run", "hotel", "--", "open", *ACCOUNTS, "--query", "--hotels", "--json"])
        self.assertEqual([json.loads(opened[18]), json.loads(opened[20])], [QUERY, HOTELS])
        read = self.words({"view": "rates", "accounts": THREE, "query": QUERY, "rooms": ROOMS})
        self.assertEqual(read[:17] + read[17::2], ["npm", "run", "hotel", "--", "rooms", *ACCOUNTS, "--query", "--rooms", "--json"])
        self.assertEqual([json.loads(read[18]), json.loads(read[20])], [QUERY, ROOMS])
        self.assertEqual(self.words({"view": "points", "accounts": THREE}), ["npm", "run", "hotel", "--", "points", *ACCOUNTS, "--json"])

    def test_an_invalid_stay_or_a_repeated_chain_is_rejected_before_any_step(self):
        # E1: check-out before check-in.
        self.assertEqual(self.check(hotels(check_out="2027-03-15")),
                         {"status": "rejected", "error": "invalid_parameter", "parameter": "check_out", "message": "Invalid parameter: check_out."})
        self.assertEqual(self.check(hotels(check_out=None)), results.invalid_parameter("check_out"))
        self.assertEqual(self.check(hotels(arrival_from="2027-03-16", arrival_through="2027-03-17", nights=2)), results.invalid_parameter("arrival_from"))
        twice = [THREE[0], {"source": "ihg", "profile": "work"}]
        for request in (hotels(accounts=twice), {"view": "points", "accounts": twice},
                        {"view": "details", "accounts": twice, "query": QUERY, "hotels": HOTELS},
                        {"view": "rates", "accounts": twice, "query": QUERY, "rooms": ROOMS}):
            self.assertEqual(self.check(request), results.invalid_parameter("accounts"), request["view"])
        self.assertEqual(self.check({"view": "points", "accounts": THREE + THREE[:1]}), results.invalid_parameter("accounts"))

    def test_a_profile_name_may_join_its_segments_with_single_dots(self):
        def points(profile):
            return {"view": "points", "accounts": [{"source": "ihg", "profile": profile}]}
        self.assertEqual(self.words(points("lifeng.wei")),
                         ["npm", "run", "hotel", "--", "points", "--source", "ihg", "--profile", "lifeng.wei", "--json"])
        self.assertIsInstance(self.check(points("a" * 15 + "." + "b" * 16)), Request)
        # Still at most 32 characters, and matched to its very end.
        for profile in (".", "..", ".wei", "lifeng.", "lifeng..wei", "lifeng.wei\n", "personal\n", "lifeng/wei",
                        "a" * 16 + "." + "b" * 16):
            self.assertEqual(self.check(points(profile)), results.invalid_parameter("accounts.profile"), repr(profile))

    def test_a_timed_out_stay_keeps_its_known_category_and_the_partial_data(self):
        # The observed shape: every chain's only stay timed out, so the utility exits 1 with no part read.
        stay = {"destination": "Downtown Miami, FL, USA", "checkIn": "2027-03-16", "checkOut": "2027-03-19"}
        section = {"source": "ihg", "profile": "personal", "parts": [], "notRun": [], "timedOut": [stay],
                   "failure": {"code": "HOTEL_PAGE_TIMEOUT", "message": "utility wording", "step": "page-search-usable-timeout"}}
        output = {"command": "search", "sections": [section], "retry": ["npm run hotel -- search"], "next": []}
        code = errors.detect_code(self.hotel, output, "")
        self.assertEqual(code, "HOTEL_PAGE_TIMEOUT")
        result = errors.error_summary(code, self.hotel, partial=errors.partial_of(output, code, self.hotel))
        self.assertEqual((result["error"], result["message"]), ("HOTEL_PAGE_TIMEOUT", self.hotel.errors["HOTEL_PAGE_TIMEOUT"]))
        self.assertEqual(result["partial"]["sections"][0]["timedOut"], [stay])
        # Without the section's failure, as before the fix, the same result has no category.
        del section["failure"]
        self.assertIsNone(errors.detect_code(self.hotel, output, ""))

    def test_errors_and_readiness_agree_with_the_utility(self):
        source = (HARNESS / "errors.ts").read_text(encoding="utf-8")
        codes = set(re.findall(r"^\s{2}([A-Z][A-Z0-9_]+):\s*'", source, flags=re.MULTILINE))
        self.assertEqual(set(self.hotel.errors), codes - UNREACHABLE)
        self.assertIn(f"LOGIN_TIMEOUT:'{self.hotel.errors['LOGIN_TIMEOUT']}'", source)
        self.assertIn(self.hotel.readiness[0]["marker"], (HARNESS / "providers" / "connector-run.ts").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
