"""The `hotel` definition: the requests the hotel rows need build the utility's commands, and an
invalid stay or a repeated chain is rejected before anything is built. Nothing here starts a utility."""
import json
import unittest
from pathlib import Path

from packages.domain_api import definition, errors, results
from packages.domain_api.validate import Request, validate

PACKAGE_DIR = Path(__file__).resolve().parents[1]
THREE = [{"source": source, "profile": "personal"} for source in ("ihg", "hilton", "marriott")]
ACCOUNTS = [word for account in THREE for word in ("--source", account["source"], "--profile", "personal")]
QUERY = {"destination": "Downtown Miami, FL, USA", "checkIn": "2027-03-16", "checkOut": "2027-03-19", "adults": 2,
         "currency": "USD", "payments": ["cash", "points"]}
HOTELS = [{"source": account["source"], "hotel": "Synthetic Hotel"} for account in THREE]
ROOMS = [{**entry, "room": "1 King Bed"} for entry in HOTELS]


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

    def test_every_view_may_leave_out_the_profile_or_ask_for_a_visitor(self):
        # The utility settles a source without a profile: an empty --profile keeps each source paired
        # with its own profile.
        bare = [{"source": "ihg"}, {"source": "hilton", "profile": "personal"}]
        words = self.words(hotels(accounts=bare))
        self.assertEqual(words[5:13], ["--source", "ihg", "--profile", "", "--source", "hilton", "--profile", "personal"])
        for request in ({"view": "details", "accounts": bare, "query": QUERY, "hotels": HOTELS[:2]},
                        {"view": "rates", "accounts": bare, "query": QUERY, "rooms": ROOMS[:2]}):
            self.assertIsInstance(self.check(request), Request, request["view"])
        self.assertEqual(self.words({"view": "points", "accounts": bare[:1]}),
                         ["npm", "run", "hotel", "--", "points", "--source", "ihg", "--profile", "", "--json"])
        visitor = [{"source": "ihg", "profile": "@visitor"}, {"source": "hilton"}]
        self.assertEqual(self.words(hotels(accounts=visitor))[5:13], ["--source", "ihg", "--profile", "@visitor", "--source", "hilton", "--profile", ""])
        for profile in ("@visitors", "@home", " @visitor"):
            self.assertEqual(self.check(hotels(accounts=[{"source": "ihg", "profile": profile}])), results.invalid_parameter("accounts.profile"), profile)
        self.assertEqual(self.check(hotels(accounts=[{"profile": "personal"}])), results.invalid_parameter("accounts.source"))
        for view in ("hotels", "details", "rates"):
            self.assertIn("`pricing_session`", self.hotel.operations[view].description, view)
            self.assertIn("`pricing_note`", self.hotel.operations[view].description, view)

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

    def test_a_page_that_did_not_render_keeps_its_own_category_and_line(self):
        # Observed 2026-12-18: with the display off, IHG's results stayed skeletons; a longer limit cannot help.
        section = {"source": "ihg", "profile": "personal", "parts": [], "notRun": [],
                   "failure": {"code": "HOTEL_PAGE_NOT_RENDERED", "message": "utility wording", "step": "ihg-layer-results-not-rendered"}}
        output = {"command": "search", "sections": [section], "retry": [], "next": []}
        code = errors.detect_code(self.hotel, output, "")
        self.assertEqual(code, "HOTEL_PAGE_NOT_RENDERED")
        result = errors.error_summary(code, self.hotel, partial=errors.partial_of(output, code, self.hotel))
        self.assertEqual((result["error"], result["message"]), ("HOTEL_PAGE_NOT_RENDERED", self.hotel.errors["HOTEL_PAGE_NOT_RENDERED"]))
        # r30: it names the cause (the tab could not come to the front) and says to retry this source.
        self.assertIn("could not be brought to the front", result["message"])
        self.assertIn("Retry this source shortly", result["message"])
        self.assertNotIn("longer page limit if", result["message"])
        curated = errors.curated_failures(output, self.hotel)["sections"][0]["failure"]
        self.assertEqual((curated["code"], curated["message"]), ("HOTEL_PAGE_NOT_RENDERED", self.hotel.errors["HOTEL_PAGE_NOT_RENDERED"]))

if __name__ == "__main__":
    unittest.main()
