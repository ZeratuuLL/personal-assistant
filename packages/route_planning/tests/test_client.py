"""Endpoint resolution, route request building and error mapping over synthetic Google replies."""
from datetime import datetime, timezone
import json
import unittest

import httpx

from packages.route_planning.client import Budget, GoogleClient
from packages.route_planning.models import RouteError

NOW = datetime(2030, 1, 1, tzinfo=timezone.utc)
ENDPOINT = {"label": "Given point", "latitude": 47.123456789, "longitude": -122.123456789,
            "place_id": None, "attributions": []}


def geocode(**changes):
    return {"location": {"latitude": 47.61, "longitude": -122.33}, "placeId": "ChIJ_test",
            "formattedAddress": "400 Broad St, Seattle, WA", "granularity": "ROOFTOP",
            "types": ["street_address"], **changes}


def place(**changes):
    return {"location": {"latitude": 47.62, "longitude": -122.35}, "id": "ChIJ_needle",
            "formattedAddress": "400 Broad St, Seattle, WA", "displayName": {"text": "Space Needle"},
            "types": ["tourist_attraction", "point_of_interest", "establishment"], **changes}


class ClientTests(unittest.TestCase):
    def make_client(self, handler):
        self.requests = []
        self.budget = Budget()
        def capture(request):
            self.requests.append(request)
            return handler(request)
        client = GoogleClient("synthetic-unit-test-secret", transport=httpx.MockTransport(capture), budget=self.budget)
        self.addCleanup(client.close)
        return client

    def assert_error(self, code, function, *args, **kwargs):
        with self.assertRaises(RouteError) as raised:
            function(*args, **kwargs)
        self.assertEqual(code, raised.exception.code)
        self.assertNotIn("synthetic-unit-test-secret", str(raised.exception))
        return raised.exception

    def test_coordinates_need_no_request_and_preserve_precision(self):
        client = self.make_client(lambda _: self.fail("Unexpected HTTP request"))
        result = client.resolve({"lat_lng": {k: ENDPOINT[k] for k in ("latitude", "longitude")}})
        self.assertEqual(result["latitude"], ENDPOINT["latitude"])
        self.assertEqual(result["longitude"], ENDPOINT["longitude"])
        self.assertEqual(0, self.budget.summary()["total_attempts"])

    def test_address_v4_path_header_and_result_mask(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [geocode()]}))
        self.assertEqual("ChIJ_test", client.resolve({"address": "7/1 Main St #2 +"})["place_id"])
        request = self.requests[0]
        self.assertEqual("GET", request.method)
        self.assertEqual(b"/v4/geocode/address/7%2F1%20Main%20St%20%232%20%2B", request.url.raw_path)
        self.assertEqual("geocode.googleapis.com", request.url.host)
        self.assertEqual(b"", request.url.query)
        self.assertEqual("synthetic-unit-test-secret", request.headers["X-Goog-Api-Key"])
        mask = request.headers["X-Goog-FieldMask"]
        self.assertIn("results.location", mask)
        self.assertNotIn("partialMatch", mask)
        self.assertNotIn("*", mask)

    def test_place_id_is_singleton_v4_mask(self):
        client = self.make_client(lambda _: httpx.Response(200, json=geocode()))
        client.resolve({"place_id": "ChIJ_test"})
        self.assertTrue(str(self.requests[0].url).endswith("/v4/geocode/places/ChIJ_test"))
        self.assertIn("location", self.requests[0].headers["X-Goog-FieldMask"])
        self.assertNotIn("results.", self.requests[0].headers["X-Goog-FieldMask"])

    def test_query_sends_three_result_limit_and_retains_safe_attributions(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"places": [place(attributions=[
            {"displayName": "Source\nName", "uri": "https://example.com/credits", "other": "not retained"},
            {"displayName": "Named source", "uri": "javascript:alert(1)"}])]}))
        result = client.resolve({"query": "Space Needle Seattle"})
        self.assertEqual({"textQuery": "Space Needle Seattle", "pageSize": 3}, json.loads(self.requests[0].content))
        self.assertEqual("places.googleapis.com", self.requests[0].url.host)
        self.assertEqual([{"displayName": "Source Name", "uri": "https://example.com/credits"},
                          {"displayName": "Named source"}], result["attributions"])
        self.assertIn("Space Needle", result["label"])

    def test_ambiguity_never_fuzzy_chooses(self):
        for payload in ({"results": [geocode(), geocode(placeId="other")]},
                        {"results": []}):
            client = self.make_client(lambda _, p=payload: httpx.Response(200, json=p))
            error = self.assert_error("needs_clarification", client.resolve, {"address": "Main street"})
            self.assertLessEqual(len(error.details["candidates"]), 3)
        client = self.make_client(lambda _: httpx.Response(200, json={"places": [place()], "nextPageToken": "more"}))
        self.assert_error("needs_clarification", client.resolve, {"query": "Needle"})

    def test_candidate_labels_capped_at_three(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [geocode(placeId=str(i)) for i in range(4)]}))
        error = self.assert_error("needs_clarification", client.resolve, {"address": "Main"})
        self.assertEqual(3, len(error.details["candidates"]))

    def test_coarse_place_requires_clarification(self):
        for types in (["locality", "political"], ["route"], ["country", "political"], ["administrative_area_level_1", "political"]):
            client = self.make_client(lambda _, t=types: httpx.Response(200, json={"places": [place(types=t)]}))
            self.assert_error("needs_clarification", client.resolve, {"query": "Seattle"})

    def test_geocode_precision(self):
        for granularity in ("ROOFTOP", "RANGE_INTERPOLATED"):
            client = self.make_client(lambda _, g=granularity: httpx.Response(200, json={"results": [geocode(granularity=g)]}))
            client.resolve({"address": "400 Broad St Seattle"})
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [geocode(granularity="APPROXIMATE")]}))
        self.assert_error("needs_clarification", client.resolve, {"address": "Broad St Seattle"})
        client = self.make_client(lambda _: httpx.Response(200, json=geocode(granularity="GEOMETRIC_CENTER", types=["point_of_interest", "establishment"])))
        client.resolve({"place_id": "ChIJ_needle"})
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [geocode(granularity="GEOMETRIC_CENTER", types=["premise"])]}))
        self.assert_error("needs_clarification", client.resolve, {"address": "400 Broad St Seattle"})

    def test_address_precision_rule(self):
        # Observed 2026-12-06 (redacted): a street address matched at its building's centre is
        # precise; a premise-only centre, an approximate match and an area are not.
        for granularity, types in (("ROOFTOP", ["street_address"]), ("GEOMETRIC_CENTER", ["premise", "street_address"])):
            client = self.make_client(lambda _, g=granularity, t=types: httpx.Response(
                200, json={"results": [geocode(placeId="ChIJ_address", granularity=g, types=t)]}))
            endpoint = client.resolve({"address": "85 Market St, Seattle, WA"})
            self.assertEqual(("ChIJ_address", granularity == "GEOMETRIC_CENTER"),
                             (endpoint["place_id"], endpoint.get("precision") == "building_centre"))
        for granularity, types, reason in (("GEOMETRIC_CENTER", ["premise"], "approximate_location"),
                                           ("APPROXIMATE", ["street_address"], "approximate_location"),
                                           ("GEOMETRIC_CENTER", ["route"], "area")):
            client = self.make_client(lambda _, g=granularity, t=types: httpx.Response(
                200, json={"results": [geocode(granularity=g, types=t)]}))
            error = self.assert_error("needs_clarification", client.resolve, {"address": "Market St"})
            self.assertEqual(reason, error.details["clarification"])

    def test_an_area_is_never_offered_back_and_candidates_follow_the_place_id_rule(self):
        # Observed 2026-12-06 (redacted): a market's place ID was Google's neighborhood entity, so
        # offering it back made the caller resubmit it in a loop.
        client = self.make_client(lambda _: httpx.Response(200, json=geocode(
            placeId="ChIJ_area", granularity="APPROXIMATE", types=["neighborhood", "political"])))
        error = self.assert_error("needs_clarification", client.resolve, {"place_id": "ChIJ_area"})
        self.assertEqual(("area", []), (error.details["clarification"], error.details["candidates"]))
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [
            geocode(placeId="premise", granularity="GEOMETRIC_CENTER", types=["premise"]),
            geocode(placeId="rough", granularity="APPROXIMATE", types=["street_address"]),
            geocode(placeId="area", granularity="APPROXIMATE", types=["neighborhood", "political"])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"address": "Market"})
        self.assertEqual(["premise"], [c["place_id"] for c in error.details["candidates"]])

    def test_drive_payload_uses_exact_points_and_now_omission(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"routes": []}))
        client.compute(ENDPOINT, {**ENDPOINT, "place_id": "ChIJ_dest"}, "drive")
        body = json.loads(self.requests[0].content)
        self.assertEqual({"placeId": "ChIJ_dest"}, body["destination"])
        self.assertEqual(ENDPOINT["latitude"], body["origin"]["location"]["latLng"]["latitude"])
        self.assertEqual("TRAFFIC_AWARE_OPTIMAL", body["routingPreference"])
        self.assertNotIn("departureTime", body)
        self.assertNotIn("arrivalTime", body)
        self.assertNotIn("polyline", self.requests[0].headers["X-Goog-FieldMask"])

    def test_transit_native_arrival_and_rail_preference(self):
        client = self.make_client(lambda _: httpx.Response(200, json={}))
        client.compute(ENDPOINT, ENDPOINT, "transit", arrival=NOW, prefer_rail=True)
        body = json.loads(self.requests[0].content)
        self.assertEqual("2030-01-01T00:00:00Z", body["arrivalTime"])
        self.assertEqual(["RAIL"], body["transitPreferences"]["allowedTravelModes"])
        self.assertTrue(body["computeAlternativeRoutes"])
        self.assertNotIn("routingPreference", body)
        self.assertNotIn("departureTime", body)
        mask = self.requests[0].headers["X-Goog-FieldMask"]
        self.assertIn("routes.legs.steps.transitDetails.stopDetails.departureStop.name", mask)
        self.assertNotIn("*", mask)

    def test_known_errors_and_no_raw_provider_message(self):
        for reason, code in (("API_KEY_INVALID", "invalid_key"), ("SERVICE_DISABLED", "api_not_enabled"),
                             ("API_KEY_IP_ADDRESS_BLOCKED", "key_restricted"), ("BILLING_DISABLED", "billing_required"),
                             ("QUOTA_EXCEEDED", "quota_exceeded")):
            data = {"error": {"message": "synthetic-unit-test-secret", "details": [
                {"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": reason}]}}
            client = self.make_client(lambda _, p=data: httpx.Response(429, json=p))
            self.assert_error(code, client.compute, ENDPOINT, ENDPOINT, "drive")
            self.assertEqual(1, len(self.requests))
        client = self.make_client(lambda _: httpx.Response(403, json={"error": {"message": "billing? synthetic-unit-test-secret"}}))
        self.assert_error("access_denied", client.compute, ENDPOINT, ENDPOINT, "drive")

    def test_candidate_clarification_keeps_safe_attributions(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"places": [
            place(attributions=[{"displayName": "Venue source", "uri": "https://example.com/credit"}]),
            place(id="second", attributions=[{"displayName": "Other source", "uri": "javascript:bad"}])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"query": "Needle"})
        self.assertEqual([{"displayName": "Venue source", "uri": "https://example.com/credit"}],
                         error.details["candidates"][0]["attributions"])
        self.assertEqual([{"displayName": "Other source"}], error.details["candidates"][1]["attributions"])


if __name__ == "__main__":
    unittest.main()
