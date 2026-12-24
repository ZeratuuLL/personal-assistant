import unittest

import httpx

from packages.place_info.models import parse_request
from packages.place_info.service import PlaceBudget, get_place
from packages.route_planning.client import GoogleClient


SEARCH = {"places": [{"id": "place1", "displayName": {"text": "Cafe"}, "formattedAddress": "1 Main St",
                      "types": ["cafe", "point_of_interest", "establishment"]}]}


class ServiceTests(unittest.TestCase):
    def client(self, handler):
        self.requests = []
        def capture(request):
            self.requests.append(request)
            return handler(request)
        client = GoogleClient("synthetic-secret", transport=httpx.MockTransport(capture), budget=PlaceBudget())
        self.addCleanup(client.close)
        return client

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


if __name__ == "__main__":
    unittest.main()
