import unittest

from packages.place_info.details import candidate, detail_fields, identity, parse_groups
from packages.route_planning.models import RouteError


def resource(**changes):
    return {"id": "place1", "displayName": {"text": "Cafe"}, "formattedAddress": "1 Main St",
            "googleMapsUri": "https://maps.google.com/?cid=1",
            "attributions": [{"provider": "Provider", "providerUri": "https://example.com/source"}], **changes}


def review(**changes):
    return {"rating": 5, "text": {"text": "Great\ncoffee", "languageCode": "en"},
            "authorAttribution": {"displayName": "A", "uri": "https://example.com/a",
                                  "photoUri": "https://example.com/a.jpg"},
            "googleMapsUri": "https://maps.google.com/review/1", **changes}


class DetailTests(unittest.TestCase):
    def test_masks_are_allowlisted_and_ordered(self):
        fields = detail_fields(("hours", "reviews"))
        self.assertIn("currentOpeningHours", fields)
        self.assertIn("reviews", fields)
        self.assertNotIn("rating", fields)
        self.assertNotIn("*", fields)

    def test_current_attribution_shape_and_identity_match(self):
        parsed = identity(resource(), "place1")
        self.assertEqual([{"provider": "Provider", "uri": "https://example.com/source"}], parsed["attributions"])
        with self.assertRaises(RouteError):
            identity(resource(id="other"), "place1")

    def test_candidate_precision_is_conservative(self):
        precise = candidate({"id": "p", "displayName": {"text": "Cafe"}, "types": ["cafe", "establishment"]})
        coarse = candidate({"id": "c", "displayName": {"text": "Seattle"}, "types": ["locality", "political"]})
        self.assertTrue(precise["_precise"])
        self.assertFalse(coarse["_precise"])

    def test_missing_is_not_zero_or_closed(self):
        groups, status = parse_groups(resource(), ("hours", "rating"))
        self.assertEqual("ok", status)
        self.assertEqual("unavailable", groups["hours"]["status"])
        self.assertEqual("unavailable", groups["rating"]["status"])

    def test_rating_zero_count_and_false_open_are_preserved(self):
        data = resource(rating=4.2, userRatingCount=0,
                        currentOpeningHours={"openNow": False, "weekdayDescriptions": ["Monday: Closed"]})
        groups, status = parse_groups(data, ("hours", "rating"))
        self.assertEqual("ok", status)
        self.assertFalse(groups["hours"]["data"]["current"]["open_now"])
        self.assertEqual(0, groups["rating"]["data"]["user_rating_count"])

    def test_reviews_preserve_order_limit_and_attribution(self):
        data = resource(reviews=[review(name="places/p/reviews/1"), review(rating=4, googleMapsUri="https://maps.google.com/review/2")])
        groups, status = parse_groups(data, ("reviews",))
        self.assertEqual("ok", status)
        self.assertEqual([5, 4], [r["rating"] for r in groups["reviews"]["data"]["items"]])
        self.assertTrue(groups["reviews"]["data"]["items"][0]["attribution_complete"])
        self.assertFalse(groups["reviews"]["data"]["complete_archive"])
        groups, status = parse_groups(resource(reviews=[review() for _ in range(6)]), ("reviews",))
        self.assertEqual("no_usable_result", status)
        self.assertEqual("error", groups["reviews"]["status"])
        groups, status = parse_groups(resource(reviews=[]), ("reviews",))
        self.assertEqual("ok", status)
        self.assertEqual("no_reviews_returned", groups["reviews"]["reason"])

    def test_bad_review_is_suppressed_but_valid_sibling_survives(self):
        bad = review(authorAttribution={"displayName": "A", "uri": "javascript:x", "photoUri": "https://x/y"})
        groups, status = parse_groups(resource(reviews=[bad, review()]), ("reviews",))
        self.assertEqual("partial", status)
        self.assertEqual(1, groups["reviews"]["data"]["suppressed_count"])

    def test_hours_validate_types_timezone_and_offset(self):
        valid = resource(currentOpeningHours={"openNow": False, "periods": [{"open": {"day": 1, "hour": 9, "minute": 0}}]},
                         timeZone={"id": "America/Los_Angeles", "version": "2026a"}, utcOffsetMinutes=-420, businessStatus="OPERATIONAL")
        groups, status = parse_groups(valid, ("hours",))
        self.assertEqual("ok", status)
        self.assertIs(groups["hours"]["data"]["current"]["open_now"], False)
        for bad in (resource(currentOpeningHours={"openNow": "false"}),
                    resource(timeZone={"id": "Not/A_Zone"}), resource(utcOffsetMinutes=5000)):
            groups, status = parse_groups(bad, ("hours",))
            self.assertEqual("no_usable_result", status)
            self.assertEqual("error", groups["hours"]["status"])

    def test_review_text_strips_bidi_and_invisible_format_but_keeps_joiner(self):
        groups, _ = parse_groups(resource(reviews=[review(text={"text": "a\u202eb\ufeffc\u200dd", "languageCode": "en"})]), ("reviews",))
        value = groups["reviews"]["data"]["items"][0]["text"]["text"]
        self.assertNotIn("\u202e", value)
        self.assertNotIn("\ufeff", value)
        self.assertIn("\u200d", value)

    def test_review_visit_date_accepts_documented_zero_day(self):
        groups, status = parse_groups(resource(reviews=[review(visitDate={"year": 2026, "month": 8, "day": 0})]), ("reviews",))
        self.assertEqual("ok", status)
        self.assertEqual({"year": 2026, "month": 8}, groups["reviews"]["data"]["items"][0]["visit_date"])


if __name__ == "__main__":
    unittest.main()
