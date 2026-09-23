import unittest

from packages.place_info.models import parse_request
from packages.route_planning.models import RouteError


class ModelTests(unittest.TestCase):
    def error(self, **kwargs):
        with self.assertRaises(RouteError) as raised:
            parse_request(**kwargs)
        self.assertEqual("invalid_input", raised.exception.code)

    def test_exactly_one_location_and_explicit_unique_groups(self):
        self.error(place_id=None, query=None, include=["hours"])
        self.error(place_id="id", query="name", include=["hours"])
        self.error(place_id="id", include=[])
        self.error(place_id="id", include=["rating", "rating"])
        request = parse_request(query=" Space Needle, Seattle ", include=["rating", "hours"], json_output=True)
        self.assertEqual(("hours", "rating"), request.include)
        self.assertEqual("Space Needle, Seattle", request.query)

    def test_reviews_require_json_before_execution(self):
        self.error(place_id="id", include=["reviews"], json_output=False)
        self.assertEqual(("reviews",), parse_request(place_id="id", include=["reviews"], json_output=True).include)

    def test_place_id_and_language_are_bounded(self):
        for value in ("", ".", "..", "places/id", "https://maps.google/id", "two ids", "bad\nid"):
            self.error(place_id=value, include=["hours"], json_output=True)
        self.error(place_id="id", include=["hours"], language_code="bad_tag!", json_output=True)


if __name__ == "__main__":
    unittest.main()
