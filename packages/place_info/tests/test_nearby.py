"""Nearby search: the request body and the candidates.

``SAMPLE`` is built from Google's published Text Search and Place reference pages (read 2026-12-29);
it is not a captured response.
"""
import unittest

from packages.place_info.cli import parser
from packages.place_info.models import parse_nearby
from packages.place_info.render import render
from packages.place_info.service import nearby_body, nearby_candidates
from packages.route_planning.models import RouteError

LANDMARK = {"latitude": 47.6205, "longitude": -122.3493}


def place(identifier, name, latitude, **changes):
    return {"id": identifier, "displayName": {"text": name, "languageCode": "en"},
            "formattedAddress": f"{name} St, Seattle, WA 98109, USA",
            "types": ["coffee_shop", "cafe", "food", "point_of_interest", "establishment"],
            "location": {"latitude": latitude, "longitude": -122.3493},
            "googleMapsUri": f"https://maps.google.com/?cid={identifier}", **changes}


# One thousandth of a degree of latitude is 111 m.
SAMPLE = {"places": [
    place("far", "Far", 47.6305),
    place("near", "Near", 47.6195, attributions=[{"provider": "Third Party", "providerUri": "https://example.test/"}]),
]}


class NearbyTests(unittest.TestCase):
    def test_request_body_is_one_biased_search(self):
        body = {"textQuery": "coffee", "pageSize": 5,
                "locationBias": {"circle": {"center": LANDMARK, "radius": 2000.0}}}
        self.assertEqual(body, nearby_body(parse_nearby(near="47.6205,-122.3493", search=" coffee ")))
        self.assertEqual(body | {"languageCode": "fr"},
                         nearby_body(parse_nearby(near="47.6205,-122.3493", search="coffee", language_code="fr")))

    def test_candidates_are_nearest_first_without_coordinates(self):
        near, far = nearby_candidates(SAMPLE, LANDMARK)
        self.assertEqual(("near", 111), (near["place_id"], near["straight_line_distance_meters"]))
        self.assertEqual(("far", 1112), (far["place_id"], far["straight_line_distance_meters"]))
        self.assertEqual("https://maps.google.com/?cid=near", near["google_maps_uri"])
        self.assertEqual([{"provider": "Third Party", "uri": "https://example.test/"}], near["attributions"])
        self.assertNotIn("47.6", str([near, far]))

    def test_no_match_is_empty_and_a_place_without_a_position_is_malformed(self):
        self.assertEqual([], nearby_candidates({}, LANDMARK))
        with self.assertRaises(RouteError) as raised:
            nearby_candidates({"places": [place("p", "P", 1, location=None)]}, LANDMARK)
        self.assertEqual("provider_invalid_response", raised.exception.code)

    def test_a_southern_position_is_accepted_and_errors_do_not_repeat_it(self):
        args = parser().parse_args(["nearby", "--search", "coffee", "--json", "--", "-33.8568,151.2153"])
        self.assertEqual({"latitude": -33.8568, "longitude": 151.2153},
                         parse_nearby(near=args.near, search=args.search).center)
        for near in ("97.6205,-122.3493", "47.6205"):
            with self.assertRaises(RouteError) as raised:
                parse_nearby(near=near, search="coffee")
            self.assertEqual("invalid_input", raised.exception.code)
            self.assertNotIn("7.6205", raised.exception.message)

    def test_text_output_shows_distance_and_link(self):
        output = render({"status": "ok", "candidates": nearby_candidates(SAMPLE, LANDMARK), "warnings": ["Straight lines."]})
        self.assertIn("place_id: near\n  111 m in a straight line | Google Maps: https://maps.google.com/?cid=near", output)
        self.assertIn("Straight lines.", output)


if __name__ == "__main__":
    unittest.main()
