"""Boundary regressions use only synthetic responses, never provider credentials."""
from datetime import datetime, timedelta, timezone
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import subprocess
import threading
import time
import unittest
from unittest.mock import Mock, patch

import httpx

from packages.route_planning.client import Budget, GoogleClient, MAX_RESPONSE_BYTES, _DeadlineNetworkBackend, _DeadlineTransport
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


class FakeClock:
    def __init__(self):
        self.value = 0
        self.sleeps = []

    def __call__(self):
        return self.value

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.value += seconds


class ClientTests(unittest.TestCase):
    def make_client(self, handler, **limits):
        self.requests = []
        self.clock = FakeClock()
        self.budget = Budget(clock=self.clock, sleep=self.clock.sleep, **limits)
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

    def test_a_single_imprecise_match_says_why_and_offers_no_unusable_choice(self):
        # Observed 2026-12-06 (identifiers redacted): a named market resolved, by text search
        # and by its place ID, to Google's neighborhood entity of the same name; its street
        # address resolved only to a building's center. The candidate offered back could not
        # be used either, so the caller kept resubmitting it.
        area = place(id="ChIJ_area", displayName={"text": "Market"}, formattedAddress="Market, Seattle, WA, USA",
                     types=["neighborhood", "political"])
        client = self.make_client(lambda _: httpx.Response(200, json={"places": [area]}))
        error = self.assert_error("needs_clarification", client.resolve, {"query": "Market, Seattle, WA"})
        self.assertEqual("area", error.details["clarification"])
        self.assertEqual([], error.details["candidates"])
        self.assertIn("Market, Seattle", error.details["matched"])
        self.assertIn("area", error.message)
        client = self.make_client(lambda _: httpx.Response(200, json=geocode(
            placeId="ChIJ_area", granularity="APPROXIMATE", types=["neighborhood", "political"])))
        error = self.assert_error("needs_clarification", client.resolve, {"place_id": "ChIJ_area"})
        self.assertEqual(("area", []), (error.details["clarification"], error.details["candidates"]))
        # The street address itself, observed at its building's centre, is accepted (below).
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [geocode(
            placeId="ChIJ_premise", granularity="GEOMETRIC_CENTER", types=["premise"])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"address": "85 Market St, Seattle, WA"})
        self.assertEqual("approximate_location", error.details["clarification"])

    def test_address_precision_rule(self):
        # Precise: ROOFTOP, RANGE_INTERPOLATED, or a GEOMETRIC_CENTER match typed street_address.
        for granularity, types in (("ROOFTOP", ["street_address"]), ("RANGE_INTERPOLATED", ["street_address"]),
                                   ("GEOMETRIC_CENTER", ["premise", "street_address"]),
                                   ("GEOMETRIC_CENTER", ["street_address"])):
            with self.subTest(granularity=granularity, types=types):
                client = self.make_client(lambda _, g=granularity, t=types: httpx.Response(
                    200, json={"results": [geocode(placeId="ChIJ_address", granularity=g, types=t)]}))
                endpoint = client.resolve({"address": "85 Market St, Seattle, WA"})
                self.assertEqual("ChIJ_address", endpoint["place_id"])
                centre = granularity == "GEOMETRIC_CENTER"
                self.assertEqual("building_centre" if centre else None, endpoint.get("precision"))
                self.assertFalse([key for key in endpoint if key.startswith("_")])
        # Not precise: a premise-only centre, an approximate match, a coarse type.
        for granularity, types, reason in (("GEOMETRIC_CENTER", ["premise"], "approximate_location"),
                                           ("APPROXIMATE", ["street_address"], "approximate_location"),
                                           ("GEOMETRIC_CENTER", ["route"], "area")):
            with self.subTest(granularity=granularity, types=types):
                client = self.make_client(lambda _, g=granularity, t=types: httpx.Response(
                    200, json={"results": [geocode(granularity=g, types=t)]}))
                error = self.assert_error("needs_clarification", client.resolve, {"address": "Market St"})
                self.assertEqual(reason, error.details["clarification"])

    def test_several_matches_keep_their_precise_choices(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [
            geocode(placeId="one"), geocode(placeId="two"), geocode(placeId="area", types=["locality", "political"])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"address": "Main"})
        self.assertNotIn("clarification", error.details)
        self.assertEqual(["one", "two"], [c["place_id"] for c in error.details["candidates"]])

    def test_candidates_follow_the_place_id_rule(self):
        # A premise centre is not precise as an address, but its place ID would be accepted, so it
        # is offered; an approximate match and an area are not.
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [
            geocode(placeId="premise", granularity="GEOMETRIC_CENTER", types=["premise"]),
            geocode(placeId="rough", granularity="APPROXIMATE", types=["street_address"]),
            geocode(placeId="area", granularity="APPROXIMATE", types=["neighborhood", "political"])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"address": "Market"})
        self.assertEqual(["premise"], [c["place_id"] for c in error.details["candidates"]])
        client = self.make_client(lambda _: httpx.Response(200, json=geocode(
            placeId="premise", granularity="GEOMETRIC_CENTER", types=["premise"])))
        self.assertEqual("premise", client.resolve({"place_id": "premise"})["place_id"])
        client = self.make_client(lambda _: httpx.Response(200, json={"results": [
            geocode(placeId="premise", granularity="GEOMETRIC_CENTER", types=["premise"])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"address": "Market"})
        self.assertEqual(["premise"], [c["place_id"] for c in error.details["candidates"]])

    def test_malformed_locations_are_controlled_errors(self):
        for change in ({"location": None}, {"location": {"latitude": "47", "longitude": 20}},
                       {"location": {"latitude": 91, "longitude": 20}}, {"types": "street_address"},
                       {"formattedAddress": 123}, {"placeId": []}, {"placeId": "bad\nid"}, {"granularity": []}):
            client = self.make_client(lambda _, c=change: httpx.Response(200, json={"results": [geocode(**c)]}))
            self.assert_error("provider_invalid_response", client.resolve, {"address": "400 Broad St"})
        for payload in ({"results": None}, {"results": [None]}, {"results": [1]}):
            client = self.make_client(lambda _, p=payload: httpx.Response(200, json=p))
            self.assert_error("provider_invalid_response", client.resolve, {"address": "400 Broad St"})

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

    def test_stale_departure_checked_before_each_attempt(self):
        client = self.make_client(lambda _: httpx.Response(503, json={}))
        with patch("packages.route_planning.client.utc_now", side_effect=[NOW, NOW + timedelta(seconds=2)]):
            self.assert_error("stale_departure", client.compute, ENDPOINT, ENDPOINT, "drive", departure=NOW + timedelta(seconds=1))
        self.assertEqual(1, len(self.requests))
        self.assertEqual(0, self.budget.retries)

    def test_retry_transport_once_and_record_successful_dispatch(self):
        def handler(_):
            if len(self.requests) == 1:
                raise httpx.ConnectError("secret synthetic-unit-test-secret")
            return httpx.Response(200, json={})
        client = self.make_client(handler)
        result = client.compute(ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(2, result["attempts"])
        self.assertEqual(1, self.budget.retries)
        self.assertEqual(2, self.budget.attempts_for("drive"))
        self.assertLessEqual(result["queried_at"], result["completed_at"])

    def test_transport_failure_never_leaks_exception(self):
        def handler(_):
            raise httpx.ReadTimeout("secret synthetic-unit-test-secret")
        client = self.make_client(handler)
        self.assert_error("transport_error", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(2, self.budget.attempts_for("drive"))

    def test_transient_statuses_retry_once(self):
        for status in (408, 429, 500, 503):
            client = self.make_client(lambda _: httpx.Response(status, json={}))
            self.assert_error("quota_exceeded" if status == 429 else "provider_error", client.compute, ENDPOINT, ENDPOINT, "drive")
            self.assertEqual(2, len(self.requests))

    def test_shared_retry_limit(self):
        client = self.make_client(lambda _: httpx.Response(503, json={}))
        for _ in range(2):
            self.assert_error("provider_error", client.compute, ENDPOINT, ENDPOINT, "transit")
        self.assert_error("retry_budget_exceeded", client.compute, ENDPOINT, ENDPOINT, "transit")
        self.assertEqual(5, len(self.requests))
        self.assertEqual(2, self.budget.retries)

    def test_retry_after_long_or_invalid_does_not_retry(self):
        for value in ("3", "NaN", "Infinity", "garbage", "Wed, 01 Jan 2098 00:00:00 GMT"):
            client = self.make_client(lambda _, v=value: httpx.Response(429, json={}, headers={"Retry-After": v}))
            self.assert_error("quota_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
            self.assertEqual(1, len(self.requests))
            self.assertEqual([], self.clock.sleeps)

    def test_short_retry_after_is_bounded(self):
        client = self.make_client(lambda _: httpx.Response(503, json={}, headers={"Retry-After": "2"}))
        self.assert_error("provider_error", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual([2], self.clock.sleeps)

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

    def test_redirect_never_followed(self):
        client = self.make_client(lambda _: httpx.Response(302, headers={"location": "https://other.example/leak"}))
        self.assert_error("provider_error", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(1, len(self.requests))

    def test_response_shape_size_json_and_nonfinite(self):
        for content in (b"[]", b"{broken", b'{"routes": NaN}', b'{"routes":[{"distanceMeters":1e999}]}', b'{"routes": null}', b'{"routes":[1]}',
                        b'{"fallbackInfo":false}', b"[" * 2000):
            client = self.make_client(lambda _, c=content: httpx.Response(200, content=c))
            self.assert_error("provider_invalid_response", client.compute, ENDPOINT, ENDPOINT, "drive")
        client = self.make_client(lambda _: httpx.Response(200, content=b"x" * (MAX_RESPONSE_BYTES + 1)))
        self.assert_error("provider_invalid_response", client.compute, ENDPOINT, ENDPOINT, "drive")

    def test_invalid_compressed_response_is_safe(self):
        def handler(_):
            raise httpx.DecodingError("synthetic-unit-test-secret")
        client = self.make_client(handler)
        self.assert_error("provider_invalid_response", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(1, self.budget.attempts_for("drive"))

    def test_deadline_checked_after_response_and_attempt_counted(self):
        def handler(_):
            self.clock.value = 60
            return httpx.Response(200, json={})
        client = self.make_client(handler)
        self.assert_error("deadline_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(1, self.budget.attempts_for("drive"))

    def test_timeout_uses_remaining_deadline_and_no_sleep_past_deadline(self):
        client = self.make_client(lambda _: httpx.Response(503, json={}, headers={"retry-after": "2"}), deadline_seconds=1)
        self.assert_error("deadline_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertTrue(all(value <= 1 for value in self.requests[0].extensions["timeout"].values()))
        self.assertEqual([], self.clock.sleeps)

    def test_drive_exploration_cap_includes_retry_and_final_can_continue(self):
        client = self.make_client(lambda _: httpx.Response(200, json={}))
        for _ in range(7):
            client.compute(ENDPOINT, ENDPOINT, "drive", attempt_limit=8)
        client._http.close()
        client._http = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(503, json={})))
        self.assert_error("request_budget_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive", attempt_limit=8)
        self.assertEqual(8, self.budget.attempts_for("drive"))
        self.assertEqual(0, self.budget.retries)
        client._http.close()
        client._http = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json={})))
        client.compute(ENDPOINT, ENDPOINT, "drive", attempt_limit=10)
        client.compute(ENDPOINT, ENDPOINT, "drive", attempt_limit=10)
        self.assert_error("request_budget_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(10, self.budget.attempts_for("drive"))

    def test_shared_attempt_limit_and_sku_accounting(self):
        client = self.make_client(lambda _: httpx.Response(200, json={}))
        for _ in range(18):
            client.compute(ENDPOINT, ENDPOINT, "transit")
        self.assert_error("request_budget_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
        summary = self.budget.summary()
        self.assertEqual(18, summary["total_attempts"])
        self.assertEqual("Compute Routes Essentials", summary["by_category"]["transit"]["expected_sku"])
        self.assertEqual("Compute Routes Pro", summary["by_category"]["drive"]["expected_sku"])

    def test_candidate_clarification_keeps_safe_attributions(self):
        client = self.make_client(lambda _: httpx.Response(200, json={"places": [
            place(attributions=[{"displayName": "Venue source", "uri": "https://example.com/credit"}]),
            place(id="second", attributions=[{"displayName": "Other source", "uri": "javascript:bad"}])]}))
        error = self.assert_error("needs_clarification", client.resolve, {"query": "Needle"})
        self.assertEqual([{"displayName": "Venue source", "uri": "https://example.com/credit"}],
                         error.details["candidates"][0]["attributions"])
        self.assertEqual([{"displayName": "Other source"}], error.details["candidates"][1]["attributions"])

    def test_raw_chunk_deadline_before_compression_yields_data(self):
        class Trickle(httpx.SyncByteStream):
            def __iter__(stream):
                for byte in gzip.compress(b"{}"):
                    self.clock.value += 1
                    yield bytes([byte])
        client = self.make_client(lambda _: httpx.Response(200, stream=Trickle(), headers={"content-encoding": "gzip"}), deadline_seconds=3)
        self.assert_error("deadline_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
        self.assertEqual(3, self.clock.value)
        self.assertEqual(1, self.budget.attempts_for("drive"))

    def test_real_local_http_header_and_body_trickles_obey_total_deadline(self):
        # Real sockets + the locked httpcore parser exercise the backend hook.
        # Only loopback is used; no Google endpoint or credential is contacted.
        for stage in ("headers", "body"):
            with self.subTest(stage=stage):
                class SlowHandler(BaseHTTPRequestHandler):
                    def log_message(handler, *_):
                        pass

                    def do_POST(handler):
                        handler.rfile.read(int(handler.headers.get("Content-Length", "0")))
                        header = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n"
                        try:
                            if stage == "headers":
                                for byte in header:
                                    handler.connection.sendall(bytes([byte]))
                                    time.sleep(0.02)
                            else:
                                handler.connection.sendall(header)
                                for _ in range(100):
                                    handler.connection.sendall(b" ")
                                    time.sleep(0.02)
                        except (BrokenPipeError, ConnectionResetError, OSError):
                            pass

                server = ThreadingHTTPServer(("127.0.0.1", 0), SlowHandler)
                serving = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                serving.start()
                try:
                    budget = Budget(deadline_seconds=0.18)
                    with GoogleClient("synthetic-unit-test-secret", budget=budget) as client:
                        start = time.monotonic()
                        with patch("packages.route_planning.client.ROUTES_URL", f"http://127.0.0.1:{server.server_port}/route"):
                            self.assert_error("deadline_exceeded", client.compute, ENDPOINT, ENDPOINT, "drive")
                        elapsed = time.monotonic() - start
                    self.assertLess(elapsed, 0.8, "A slow stream must not keep resetting the total deadline")
                    self.assertEqual(1, budget.attempts_for("drive"))
                finally:
                    server.shutdown()
                    server.server_close()
                    serving.join(timeout=1)

    def test_dns_child_only_receives_fixed_host_and_is_cached(self):
        clock = FakeClock()
        budget = Budget(clock=clock, sleep=clock.sleep)
        backend = _DeadlineNetworkBackend(Mock(), budget)
        process = Mock()
        process.communicate.return_value = (b'["192.0.2.1", "2001:db8::1"]', None)
        process.returncode = 0
        process.poll.return_value = 0
        with patch("packages.route_planning.client.subprocess.Popen", return_value=process) as spawn:
            expected = ["192.0.2.1", "2001:db8::1"]
            self.assertEqual(expected, backend._resolve("routes.googleapis.com", 443, 10))
            self.assertEqual(expected, backend._resolve("routes.googleapis.com", 443, 10))
        spawn.assert_called_once()
        argv = spawn.call_args.args[0]
        self.assertEqual(["routes.googleapis.com", "443"], argv[-2:])
        self.assertEqual(["-I", "-c"], argv[1:3])
        self.assertNotIn("synthetic-unit-test-secret", " ".join(argv))
        self.assertEqual(subprocess.DEVNULL, spawn.call_args.kwargs["stdin"])
        process.stdout.close.assert_called_once()

    def test_dns_unexpected_hostname_rejected_without_subprocess(self):
        backend = _DeadlineNetworkBackend(Mock(), Budget())
        with patch("packages.route_planning.client.subprocess.Popen") as spawn:
            self.assert_error("provider_error", backend._resolve, "private-address.example", 443, 10)
        spawn.assert_not_called()

    def test_dns_timeout_kills_and_reaps_actual_child(self):
        processes = []
        real_popen = subprocess.Popen
        def spawn(*args, **kwargs):
            child = real_popen(*args, **kwargs)
            processes.append(child)
            return child
        backend = _DeadlineNetworkBackend(Mock(), Budget(deadline_seconds=0.15))
        started = time.monotonic()
        with patch("packages.route_planning.client._DNS_PROGRAM", "import time; time.sleep(30)"), \
             patch("packages.route_planning.client.subprocess.Popen", side_effect=spawn):
            self.assert_error("deadline_exceeded", backend._resolve, "routes.googleapis.com", 443, 10)
        self.assertLess(time.monotonic() - started, 0.8)
        self.assertEqual(1, len(processes))
        self.assertIsNotNone(processes[0].poll())
        self.assertLess(processes[0].returncode, 0)
        self.assertTrue(processes[0].stdout.closed)

    def test_dns_timeout_before_operation_deadline_is_retryable(self):
        backend = _DeadlineNetworkBackend(Mock(), Budget())
        process = Mock()
        process.communicate.side_effect = [subprocess.TimeoutExpired("resolver", 0.1), (b"", None)]
        process.poll.return_value = -9
        with patch("packages.route_planning.client.subprocess.Popen", return_value=process):
            with self.assertRaises(httpx.ConnectTimeout):
                backend._resolve("routes.googleapis.com", 443, 0.1)
        process.kill.assert_called_once()
        self.assertEqual(2, process.communicate.call_count)

    def test_dns_bad_output_is_safe_and_never_used_for_tcp(self):
        for raw in (b"not-json", b"[]", b'["synthetic-unit-test-secret"]', b"{}", b"x" * 4097):
            with self.subTest(raw=raw[:20]):
                backend = _DeadlineNetworkBackend(Mock(), Budget())
                process = Mock()
                process.communicate.return_value = (raw, None)
                process.returncode = 0
                process.poll.return_value = 0
                with patch("packages.route_planning.client.subprocess.Popen", return_value=process):
                    with self.assertRaises(httpx.ConnectError) as error:
                        backend._resolve("routes.googleapis.com", 443, 10)
                    self.assertNotIn("synthetic-unit-test-secret", str(error.exception))
                backend.backend.connect_tcp.assert_not_called()

    def test_resolved_ip_keeps_original_tls_hostname_through_httpcore(self):
        class Stream:
            def __init__(stream):
                stream.response = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}"
                stream.tls_hostname = None
            def read(stream, max_bytes, timeout=None):
                data, stream.response = stream.response, b""
                return data
            def write(stream, buffer, timeout=None):
                pass
            def start_tls(stream, ssl_context, server_hostname=None, timeout=None):
                stream.tls_hostname = server_hostname
                return stream
            def get_extra_info(stream, info):
                return None
            def close(stream):
                pass
        wire = Stream()
        socket_backend = Mock()
        socket_backend.connect_tcp.return_value = wire
        budget = Budget()
        transport = _DeadlineTransport(budget)
        transport._pool._network_backend = _DeadlineNetworkBackend(socket_backend, budget)
        with patch.object(transport._pool._network_backend, "_resolve", return_value=["192.0.2.1"]):
            with GoogleClient("synthetic-unit-test-secret", transport=transport, budget=budget) as client:
                client.compute(ENDPOINT, ENDPOINT, "drive")
        self.assertEqual("192.0.2.1", socket_backend.connect_tcp.call_args.kwargs["host"])
        self.assertEqual("routes.googleapis.com", wire.tls_hostname)

    def test_injected_transport_never_starts_dns_child(self):
        client = self.make_client(lambda _: httpx.Response(200, json={}))
        with patch("packages.route_planning.client.subprocess.Popen") as spawn:
            client.compute(ENDPOINT, ENDPOINT, "drive")
        spawn.assert_not_called()

    def test_environment_proxies_disabled(self):
        with patch("packages.route_planning.client.httpx.Client") as constructor:
            GoogleClient("synthetic-unit-test-secret")
        self.assertFalse(constructor.call_args.kwargs["trust_env"])
        self.assertFalse(constructor.call_args.kwargs["follow_redirects"])


if __name__ == "__main__":
    unittest.main()


class DependencyGuardTests(unittest.TestCase):
    def test_unverified_http_versions_fail_before_transport_creation(self):
        from packages.route_planning.client import _DeadlineTransport
        with patch("packages.route_planning.client.version", return_value="future-unverified-version"):
            with self.assertRaises(RouteError) as caught:
                _DeadlineTransport(Budget())
        self.assertEqual(caught.exception.code, "dependency_incompatible")
