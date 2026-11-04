"""Fixed-host bounded transport: outcomes for every failure class, no retries, no redirects."""
import gzip
import json
import unittest

import httpx

from packages.weather import transport
from packages.weather.transport import ALLOWED_HOSTS, MAX_RESPONSE_BYTES, check_url, get_json

from helpers import ChunkStream, FakeClock, gzip_response, json_response, mock_client, streamed_response

URL = "https://api.open-meteo.com/v1/forecast"


class Recorder:
    """A handler wrapper that counts calls and remembers requests."""

    def __init__(self, respond):
        self.respond, self.requests = respond, []

    def __call__(self, request):
        self.requests.append(request)
        return self.respond(request)


def fetch(handler, *, budget=2.0, clock=None, **kwargs):
    clock = clock or FakeClock()
    with mock_client(handler) as client:
        return get_json(client, URL, budget_seconds=budget, clock=clock.monotonic, now=clock.now, **kwargs)


class AllowlistTests(unittest.TestCase):
    def test_only_https_on_fixed_hosts(self):
        for host in ALLOWED_HOSTS:
            check_url(f"https://{host}/path?x=1")
        for url in ("http://api.open-meteo.com/v1/forecast", "https://example.com/", "https://api.open-meteo.com:8443/",
                    "https://user@api.open-meteo.com/", "https://api.open-meteo.com.example.com/",
                    "https://open-meteo.com/", "api.open-meteo.com/v1", ""):
            with self.subTest(url=url), self.assertRaises(ValueError):
                check_url(url)
        self.assertEqual(7, len(ALLOWED_HOSTS))

    def test_disallowed_url_makes_no_request(self):
        handler = Recorder(lambda request: json_response({}))
        with mock_client(handler) as client, self.assertRaises(ValueError):
            get_json(client, "https://example.com/weather", budget_seconds=1.0)
        self.assertEqual([], handler.requests)


class OutcomeTests(unittest.TestCase):
    def test_success_parses_json_and_reports_timing(self):
        clock = FakeClock()

        def respond(request):
            clock.advance(0.312)
            return json_response({"hourly": {"time": [1]}})

        handler = Recorder(respond)
        with mock_client(handler) as client:
            result = get_json(client, URL, params={"latitude": 42.4, "hourly": "temperature_2m"},
                              headers={"Accept": "application/geo+json"}, budget_seconds=2.5,
                              clock=clock.monotonic, now=clock.now)
        self.assertEqual((True, None, 200, {"hourly": {"time": [1]}}, 312), (
            result.ok, result.reason, result.status_code, result.body, result.elapsed_ms))
        self.assertEqual(clock.now(), result.retrieved_at)
        request = handler.requests[0]
        self.assertEqual(("42.4", "temperature_2m"), (request.url.params["latitude"], request.url.params["hourly"]))
        self.assertEqual("application/geo+json", request.headers["accept"])
        self.assertTrue(request.headers["user-agent"].startswith("personal-assistant-weather/"))
        self.assertNotIn("@", request.headers["user-agent"])
        self.assertEqual({"connect": 2.5, "read": 2.5, "write": 2.5, "pool": 2.5}, request.extensions["timeout"])

    def test_rate_limit_is_typed_and_never_retried(self):
        handler = Recorder(lambda request: httpx.Response(429, text="slow down"))
        result = fetch(handler)
        self.assertEqual((False, "rate_limited", 429, None), (result.ok, result.reason, result.status_code, result.body))
        self.assertEqual(1, len(handler.requests))

    def test_error_statuses_keep_a_readable_body_for_the_adapter(self):
        problem = {"type": "https://api.weather.gov/problems/InvalidParameter", "detail": "Parameter is out of bounds"}
        handler = Recorder(lambda request: json_response(problem, 400, {"content-type": "application/problem+json"}))
        result = fetch(handler)
        self.assertEqual(("provider_error", 400, problem, "application/problem+json"),
                         (result.reason, result.status_code, result.body, result.content_type))
        self.assertEqual(1, len(handler.requests))
        text = fetch(Recorder(lambda request: httpx.Response(503, text="<html>down</html>")))
        self.assertEqual(("provider_error", 503, None), (text.reason, text.status_code, text.body))
        self.assertEqual(("provider_error", 404), (fetch(lambda r: httpx.Response(404)).reason,
                                                   fetch(lambda r: httpx.Response(404)).status_code))

    def test_redirects_are_not_followed(self):
        handler = Recorder(lambda request: httpx.Response(302, headers={"location": "https://example.com/"}))
        result = fetch(handler)
        self.assertEqual(("provider_error", 302, 1), (result.reason, result.status_code, len(handler.requests)))

    def test_network_exceptions_are_typed(self):
        cases = [(httpx.ReadTimeout, "provider_timeout"), (httpx.ConnectTimeout, "provider_timeout"),
                 (httpx.PoolTimeout, "provider_timeout"), (httpx.ConnectError, "provider_error"),
                 (httpx.RemoteProtocolError, "provider_error"), (httpx.ReadError, "provider_error")]
        for exception, reason in cases:
            def respond(request, exception=exception):
                raise exception("synthetic", request=request)
            handler = Recorder(respond)
            with self.subTest(exception=exception.__name__):
                result = fetch(handler)
                self.assertEqual((False, reason, None, exception.__name__),
                                 (result.ok, result.reason, result.status_code, result.detail))
                self.assertEqual(1, len(handler.requests))


class PayloadTests(unittest.TestCase):
    def test_malformed_bodies_are_invalid_payload(self):
        bodies = [b"{not json", b"", b'{"a": NaN}', b'{"a": Infinity}', b"\xff\xfe\x00", b'"just a string" trailing']
        for body in bodies:
            with self.subTest(body=body):
                result = fetch(lambda request, body=body: httpx.Response(200, content=body))
                self.assertEqual((False, "invalid_payload", 200, None), (result.ok, result.reason, result.status_code,
                                                                        result.body))
        self.assertEqual(1e308, fetch(lambda request: httpx.Response(200, content=b'{"a": 1e308}')).body["a"])

    def test_deeply_nested_json_is_rejected_not_crashed(self):
        depth = 200000
        result = fetch(lambda request: httpx.Response(200, content=b"[" * depth + b"]" * depth))
        self.assertEqual(("invalid_payload", "RecursionError"), (result.reason, result.detail))

    def test_declared_oversized_body_is_refused_before_reading(self):
        stream = ChunkStream([b"x" * 1024])
        handler = Recorder(lambda request: httpx.Response(200, stream=stream, headers={
            "content-length": str(MAX_RESPONSE_BYTES + 1)}))
        result = fetch(handler)
        self.assertEqual(("invalid_payload", "content-length over cap"), (result.reason, result.detail))
        self.assertEqual(1, len(handler.requests))
        result = fetch(lambda request: httpx.Response(200, stream=ChunkStream([b"{}"]), headers={
            "content-length": "99999999999999"}))
        self.assertEqual("invalid_payload", result.reason)

    def test_oversized_body_is_aborted_mid_stream(self):
        consumed = []
        chunk = b"x" * (1024 * 1024)
        stream = ChunkStream([chunk] * 6, on_chunk=lambda: consumed.append(1))
        result = fetch(lambda request: httpx.Response(200, stream=stream))
        self.assertEqual(("invalid_payload", "body over cap; aborted"), (result.reason, result.detail))
        self.assertEqual(3, len(consumed), "reading stops at the first chunk past the cap")
        self.assertTrue(stream.closed)

    def test_compressed_body_is_decoded_and_capped_after_decoding(self):
        payload = {"hourly": {"temperature_2m": [10.0] * 48}}
        result = fetch(lambda request: gzip_response(payload))
        self.assertEqual((True, payload), (result.ok, result.body))
        bomb = gzip.compress(b"0" * (MAX_RESPONSE_BYTES + 4096))
        self.assertLess(len(bomb), 16 * 1024)
        result = fetch(lambda request: httpx.Response(200, content=bomb, headers={"content-encoding": "gzip"}))
        self.assertEqual("invalid_payload", result.reason)
        corrupt = fetch(lambda request: httpx.Response(200, content=b"\x1f\x8b\x08garbage", headers={
            "content-encoding": "gzip"}))
        self.assertEqual("invalid_payload", corrupt.reason)

    def test_trickling_body_cannot_outlive_the_budget(self):
        clock = FakeClock()
        consumed = []

        def trickle():
            consumed.append(1)
            clock.advance(0.6)

        stream = ChunkStream([b'{"a":', b" 1", b", ", b'"b": 2', b"}"], on_chunk=trickle)
        result = fetch(lambda request: httpx.Response(200, stream=stream), budget=1.5, clock=clock)
        self.assertEqual(("provider_timeout", "budget exhausted while reading"), (result.reason, result.detail))
        self.assertEqual(3, len(consumed))
        self.assertTrue(stream.closed)
        self.assertEqual(1800, result.elapsed_ms)
        patient = FakeClock()
        stream = ChunkStream([b'{"a":', b" 1}"], on_chunk=lambda: patient.advance(0.1))
        self.assertEqual({"a": 1}, fetch(lambda request: httpx.Response(200, stream=stream), budget=1.5, clock=patient).body)

    def test_streamed_json_is_assembled_from_chunks(self):
        payload = {"hourly": {"time": list(range(96))}}
        chunks = [part.encode() for part in json.dumps(payload)]
        self.assertEqual(payload, fetch(lambda request: streamed_response(chunks)).body)


class ClientTests(unittest.TestCase):
    def test_make_client_defaults(self):
        with transport.make_client(1.5) as client:
            self.assertFalse(client.follow_redirects)
            self.assertEqual(httpx.Timeout(1.5), client.timeout)
            self.assertEqual(transport.USER_AGENT, client.headers["user-agent"])
        with transport.make_client() as client:
            self.assertEqual(httpx.Timeout(10.0), client.timeout)


if __name__ == "__main__":
    unittest.main()
