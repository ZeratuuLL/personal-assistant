from datetime import datetime, timezone
import json
import unittest
from itertools import combinations

import httpx

from packages.place_info.models import parse_request
from packages.place_info.service import PlaceBudget, get_place
from packages.route_planning.client import GoogleClient


DETAIL = {"id": "place1", "displayName": {"text": "Cafe"}, "formattedAddress": "1 Main St",
          "googleMapsUri": "https://maps.google.com/?cid=1", "rating": 4.5, "userRatingCount": 12}
SEARCH = {"places": [{"id": "place1", "displayName": {"text": "Cafe"}, "formattedAddress": "1 Main St",
                      "types": ["cafe", "point_of_interest", "establishment"]}]}


class ServiceTests(unittest.TestCase):
    def client(self, handler):
        self.requests = []
        def capture(request):
            self.requests.append(request)
            return handler(request)
        budget = PlaceBudget(clock=lambda: 0, sleep=lambda _: None)
        client = GoogleClient("synthetic-secret", transport=httpx.MockTransport(capture), budget=budget)
        self.addCleanup(client.close)
        return client

    def test_direct_id_skips_search_and_uses_exact_mask(self):
        client = self.client(lambda _: httpx.Response(200, json=DETAIL))
        result = get_place(parse_request(place_id="place1", include=["rating"], json_output=True), client)
        self.assertEqual("ok", result["status"])
        self.assertEqual(1, len(self.requests))
        self.assertIn("/v1/places/place1", str(self.requests[0].url))
        mask = self.requests[0].headers["X-Goog-FieldMask"]
        self.assertIn("rating", mask)
        self.assertNotIn("reviews", mask)

    def test_all_group_combinations_have_exact_allowlisted_masks(self):
        optional = {"hours": {"currentOpeningHours", "regularOpeningHours", "timeZone", "utcOffsetMinutes", "businessStatus"},
                    "rating": {"rating", "userRatingCount"}, "reviews": {"reviews"}, "website": {"websiteUri"}}
        base = {"id", "displayName", "formattedAddress", "googleMapsUri", "attributions"}
        for size in range(1, 5):
            for chosen in combinations(optional, size):
                client = self.client(lambda _: httpx.Response(200, json=DETAIL))
                get_place(parse_request(place_id="place1", include=list(chosen), json_output=True), client)
                actual = set(self.requests[-1].headers["X-Goog-FieldMask"].split(","))
                self.assertEqual(base | set().union(*(optional[group] for group in chosen)), actual)

    def test_query_then_details_and_language(self):
        def handler(request):
            return httpx.Response(200, json=SEARCH if request.method == "POST" else DETAIL)
        client = self.client(handler)
        result = get_place(parse_request(query="Cafe Seattle", include=["rating"], language_code="en-US", json_output=True), client)
        self.assertEqual("ok", result["status"])
        self.assertEqual(2, len(self.requests))
        self.assertEqual("en-US", json.loads(self.requests[0].content)["languageCode"])
        self.assertIn("languageCode=en-US", str(self.requests[1].url))

    def test_ambiguity_never_fetches_details(self):
        ambiguous = {"places": SEARCH["places"] * 2}
        client = self.client(lambda _: httpx.Response(200, json=ambiguous))
        result = get_place(parse_request(query="Cafe", include=["hours"], json_output=True), client)
        self.assertEqual("needs_clarification", result["status"])
        self.assertEqual(1, len(self.requests))
        self.assertEqual(2, len(result["candidates"]))

    def test_zero_and_page_token_require_no_details(self):
        for payload, expected in (({"places": []}, "not_found"), (SEARCH | {"nextPageToken": "more"}, "needs_clarification")):
            client = self.client(lambda _, body=payload: httpx.Response(200, json=body))
            result = get_place(parse_request(query="Cafe", include=["hours"], json_output=True), client)
            self.assertEqual(expected, result["status"])
            self.assertEqual(1, len(self.requests))

    def test_duplicate_provider_keys_are_rejected_for_place_info(self):
        raw = b'{"id":"place1","id":"other"}'
        client = self.client(lambda _: httpx.Response(200, content=raw, headers={"content-type": "application/json"}))
        result = get_place(parse_request(place_id="place1", include=["rating"], json_output=True), client)
        self.assertEqual("provider_invalid_response", result["status"])

    def test_details_404_is_typed_and_not_retried(self):
        client = self.client(lambda _: httpx.Response(404, json={}))
        result = get_place(parse_request(place_id="missing", include=["hours"], json_output=True), client)
        self.assertEqual("not_found", result["status"])
        self.assertEqual({"status": "error", "reason": "not_found"}, result["groups"]["hours"])
        self.assertEqual("not_requested", result["groups"]["rating"]["status"])
        self.assertEqual(1, len(self.requests))

    def test_provider_failure_marks_only_requested_groups_as_error(self):
        client = self.client(lambda _: httpx.Response(429, json={}))
        request = parse_request(place_id="place1", include=["hours", "rating"], json_output=True)
        result = get_place(request, client)
        self.assertEqual("quota_exceeded", result["status"])
        self.assertEqual({"status": "error", "reason": "quota_exceeded"}, result["groups"]["hours"])
        self.assertEqual({"status": "error", "reason": "quota_exceeded"}, result["groups"]["rating"])
        self.assertEqual("not_requested", result["groups"]["reviews"]["status"])
        self.assertEqual("not_requested", result["groups"]["website"]["status"])

    def test_details_400_preserves_known_invalid_key_reason(self):
        payload = {"error": {"details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}]}}
        client = self.client(lambda _: httpx.Response(400, json=payload))
        result = get_place(parse_request(place_id="place1", include=["hours"], json_output=True), client)
        self.assertEqual("invalid_key", result["status"])
        self.assertIn("auth enroll", result["message"])

    def test_reviews_accounting_reports_atmosphere_tier(self):
        review = {"rating": 5, "authorAttribution": {"displayName": "A", "uri": "https://e/a", "photoUri": "https://e/a.jpg"},
                  "googleMapsUri": "https://maps.google.com/r/1"}
        self.requests = []
        def handler(request):
            self.requests.append(request)
            return httpx.Response(200, json={**DETAIL, "reviews": [review]})
        budget = PlaceBudget(details_sku="Place Details Enterprise + Atmosphere", clock=lambda: 0, sleep=lambda _: None)
        client = GoogleClient("synthetic-secret", transport=httpx.MockTransport(handler), budget=budget)
        self.addCleanup(client.close)
        result = get_place(parse_request(place_id="place1", include=["reviews"], json_output=True), client)
        self.assertEqual("Place Details Enterprise + Atmosphere",
                         result["request_accounting"]["by_category"]["place_details"]["expected_sku"])

    def test_search_resolution_survives_details_failure(self):
        def handler(request):
            return httpx.Response(200, json=SEARCH) if request.method == "POST" else httpx.Response(503, json={})
        client = self.client(handler)
        result = get_place(parse_request(query="Cafe Seattle", include=["hours"], json_output=True), client)
        self.assertEqual("provider_error", result["status"])
        self.assertEqual("place1", result["place"]["place_id"])

    def test_reviews_have_display_gate(self):
        review = {"rating": 5, "authorAttribution": {"displayName": "A", "uri": "https://e/a", "photoUri": "https://e/a.jpg"},
                  "googleMapsUri": "https://maps.google.com/r/1"}
        client = self.client(lambda _: httpx.Response(200, json={**DETAIL, "reviews": [review]}))
        result = get_place(parse_request(place_id="place1", include=["reviews"], json_output=True), client)
        self.assertEqual("withheld", result["display_requirements"]["human_review_text"])


if __name__ == "__main__":
    unittest.main()
