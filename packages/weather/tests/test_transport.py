"""Fixed-host bounded transport: outcomes for every failure class, no retries, no redirects.

Every response here is a genuine stream (``helpers.raw_response``); the decoding
tests observe the transport's own ``zlib`` calls so the bound is asserted directly,
not inferred from the returned failure.
"""
import gzip
import json
import os
import tracemalloc
import unittest
from unittest.mock import patch
import zlib

import httpx

from packages.weather import transport
from packages.weather.transport import (ALLOWED_HOSTS, DECODE_STEP, MAX_RESPONSE_BYTES, check_url, content_encoding,
                                        get_json)

from helpers import (CONTENT_ENCODING_LABEL, ENCODINGS, ChunkStream, FakeClock, encode_body, gzip_response,
                     json_response, mock_client, raw_response, split_chunks, streamed_response)

URL = "https://api.open-meteo.com/v1/forecast"
CAP = MAX_RESPONSE_BYTES


class Recorder:
    """A handler wrapper that counts calls and remembers requests."""

    def __init__(self, respond):
        self.respond, self.requests = respond, []

    def __call__(self, request):
        self.requests.append(request)
        return self.respond(request)


class DecompressRecorder:
    """Stands in for ``zlib.decompressobj`` and records every ``decompress(data, max_length)`` call."""

    def __init__(self):
        self.calls = []       # (max_length, output length) per call, in order
        self.wbits = []

    def __call__(self, wbits):
        self.wbits.append(wbits)
        return _RecordedDecompressor(zlib.decompressobj(wbits), self.calls)

    @property
    def max_lengths(self):
        return [max_length for max_length, _ in self.calls]

    @property
    def produced(self):
        return [length for _, length in self.calls]


class _RecordedDecompressor:
    def __init__(self, inner, calls):
        self._inner, self._calls = inner, calls

    def decompress(self, data, max_length=0):
        out = self._inner.decompress(data, max_length)
        self._calls.append((max_length, len(out)))
        return out

    def __getattr__(self, name):
        return getattr(self._inner, name)


def fetch(handler, *, budget=2.0, clock=None, **kwargs):
    clock = clock or FakeClock()
    with mock_client(handler) as client:
        return get_json(client, URL, budget_seconds=budget, clock=clock.monotonic, now=clock.now, **kwargs)


def exact_json(size: int) -> bytes:
    """A valid JSON document of exactly ``size`` bytes (a string of x's)."""
    return b'"' + b"x" * (size - 2) + b'"'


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
        size = len(json.dumps({"hourly": {"time": [1]}}).encode())
        self.assertEqual((None, size, size), (result.content_encoding, result.encoded_bytes, result.decoded_bytes))
        request = handler.requests[0]
        self.assertEqual(("42.4", "temperature_2m"), (request.url.params["latitude"], request.url.params["hourly"]))
        self.assertEqual("application/geo+json", request.headers["accept"])
        self.assertTrue(request.headers["user-agent"].startswith("personal-assistant-weather/"))
        self.assertNotIn("@", request.headers["user-agent"])
        self.assertEqual({"connect": 2.5, "read": 2.5, "write": 2.5, "pool": 2.5}, request.extensions["timeout"])

    def test_request_advertises_exactly_gzip_and_deflate(self):
        handler = Recorder(lambda request: json_response({}))
        fetch(handler)
        self.assertEqual("gzip, deflate", handler.requests[0].headers["accept-encoding"])
        with mock_client(handler) as client:   # per-request headers (NWS) do not disturb the policy
            get_json(client, "https://api.weather.gov/alerts/active", budget_seconds=1.0,
                     headers={"Accept": "application/geo+json", "User-Agent": transport.USER_AGENT})
        self.assertEqual("gzip, deflate", handler.requests[1].headers["accept-encoding"])

    def test_rate_limit_is_typed_and_never_retried(self):
        handler = Recorder(lambda request: raw_response(b"slow down", 429, {"content-type": "text/plain"}))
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
        compressed = fetch(lambda request: json_response(problem, 400, encoding="gzip"))
        self.assertEqual(("provider_error", 400, problem, "gzip"),
                         (compressed.reason, compressed.status_code, compressed.body, compressed.content_encoding))
        text = fetch(Recorder(lambda request: raw_response(b"<html>down</html>", 503, {"content-type": "text/html"})))
        self.assertEqual(("provider_error", 503, None), (text.reason, text.status_code, text.body))
        empty = fetch(lambda r: raw_response(b"", 404))
        self.assertEqual(("provider_error", 404, None), (empty.reason, empty.status_code, empty.body))

    def test_redirects_are_not_followed(self):
        handler = Recorder(lambda request: raw_response(b"", 302, {"location": "https://example.com/"}))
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

    def test_read_errors_mid_stream_are_typed(self):
        class Breaking(ChunkStream):
            def __iter__(self):
                yield b'{"a":'
                raise httpx.ReadError("connection reset")

        result = fetch(lambda request: httpx.Response(200, stream=Breaking([])))
        self.assertEqual(("provider_error", 200, "ReadError"), (result.reason, result.status_code, result.detail))

    def test_pre_read_responses_are_refused_not_silently_accepted(self):
        """An eager ``Response(content=...)`` has no raw stream; the transport never falls back to it."""
        with mock_client(lambda request: httpx.Response(200, content=b"{}")) as client, \
                self.assertRaises(httpx.StreamConsumed):
            get_json(client, URL, budget_seconds=1.0)


class PayloadTests(unittest.TestCase):
    def test_malformed_bodies_are_invalid_payload(self):
        bodies = [b"{not json", b"", b'{"a": NaN}', b'{"a": Infinity}', b"\xff\xfe\x00", b'"just a string" trailing']
        for body in bodies:
            with self.subTest(body=body):
                result = fetch(lambda request, body=body: raw_response(body))
                self.assertEqual((False, "invalid_payload", 200, None), (result.ok, result.reason, result.status_code,
                                                                        result.body))
        self.assertEqual(1e308, fetch(lambda request: raw_response(b'{"a": 1e308}')).body["a"])

    def test_deeply_nested_json_is_rejected_not_crashed(self):
        depth = 200000
        result = fetch(lambda request: raw_response(b"[" * depth + b"]" * depth))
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
        self.assertEqual(3 * 1024 * 1024, result.encoded_bytes)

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


class DecodingTests(unittest.TestCase):
    """Plan §2.5: every negotiated encoding decoded under bounded output, retention and encoded-byte caps."""

    PAYLOAD = {"hourly": {"time": list(range(96)), "temperature_2m": [10.5] * 96}}

    def test_content_encoding_policy(self):
        for header, expected in ((None, "identity"), ("", "identity"), ("identity", "identity"), ("gzip", "gzip"),
                                 (" GZIP ", "gzip"), ("x-gzip", "gzip"), ("deflate", "deflate"), ("Deflate", "deflate")):
            with self.subTest(header=header):
                headers = httpx.Headers({} if header is None else {"content-encoding": header})
                self.assertEqual((expected, None), content_encoding(headers))
        for header in ("br", "zstd", "compress", "gzip, deflate", "deflate, gzip", "gzip, gzip", "identity, gzip",
                       "gzip, identity", "gzip,", ",gzip"):
            with self.subTest(header=header):
                encoding, detail = content_encoding(httpx.Headers({"content-encoding": header}))
                self.assertIsNone(encoding)
                self.assertIn("content-encoding", detail)

    def test_every_negotiated_encoding_is_decoded_from_a_genuine_stream(self):
        body = json.dumps(self.PAYLOAD).encode()
        for encoding in ENCODINGS:
            for chunk_size in (1, 7, 4096):
                consumed = []
                with self.subTest(encoding=encoding, chunk_size=chunk_size):
                    response = raw_response(body, encoding=encoding, chunk_size=chunk_size, on_chunk=lambda: consumed.append(1))
                    result = fetch(lambda request: response)
                    self.assertEqual((True, None, 200, self.PAYLOAD), (result.ok, result.reason, result.status_code,
                                                                       result.body))
                    wire = encode_body(body, encoding)
                    self.assertEqual(len(split_chunks(wire, chunk_size)), len(consumed), "the whole raw stream was read")
                    self.assertEqual((len(wire), len(body)), (result.encoded_bytes, result.decoded_bytes))
                    self.assertEqual(response.headers.get("content-encoding"), result.content_encoding)
        labelled = fetch(lambda request: raw_response(body, encoding="gzip", headers={"content-encoding": "x-gzip"}))
        self.assertEqual((True, "x-gzip"), (labelled.ok, labelled.content_encoding))

    def test_compact_bomb_is_rejected_with_every_decoder_call_bounded(self):
        inflated = 16 * 1024 * 1024
        for encoding in ("gzip", "deflate", "raw-deflate"):
            bomb = encode_body(b"0" * inflated, encoding)
            self.assertLess(len(bomb), 20 * 1024, f"{encoding} bomb is compact")
            recorder = DecompressRecorder()
            with self.subTest(encoding=encoding), patch.object(transport, "_decompressobj", recorder):
                result = fetch(lambda request: raw_response(bomb, headers={
                    "content-encoding": CONTENT_ENCODING_LABEL[encoding]}))
            self.assertEqual(("invalid_payload", "decoded body over cap; aborted"), (result.reason, result.detail))
            self.assertTrue(recorder.calls)
            self.assertTrue(all(0 < m <= DECODE_STEP for m in recorder.max_lengths), "every call strictly positive and bounded")
            self.assertEqual((1, 1), recorder.calls[-1], "the overflow probe asked for one byte and got one")
            retained = sum(recorder.produced[:-1])
            self.assertEqual(CAP, retained, "exactly the cap was retained before the probe")
            self.assertEqual(CAP, result.decoded_bytes)
            self.assertLessEqual(max(recorder.produced), DECODE_STEP)
            self.assertLessEqual(result.encoded_bytes, len(bomb))

    def test_compact_bomb_peak_allocation_stays_near_the_cap(self):
        """Supplement to the direct bound: the process never holds the inflated body."""
        bomb = gzip.compress(b"0" * (16 * 1024 * 1024))
        response = raw_response(bomb, headers={"content-encoding": "gzip"})
        tracemalloc.start()
        try:
            tracemalloc.reset_peak()
            before, _ = tracemalloc.get_traced_memory()
            result = fetch(lambda request: response)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        self.assertEqual("invalid_payload", result.reason)
        # Retained body (≤ cap) + one decode step + the bytearray's growth slack + small objects.
        self.assertLess(peak - before, CAP + CAP // 4 + 4 * DECODE_STEP)

    def test_valid_bodies_at_the_decoded_cap_parse_and_one_byte_beyond_is_rejected(self):
        at_cap, beyond = exact_json(CAP), exact_json(CAP + 1)
        for encoding in ENCODINGS:
            with self.subTest(encoding=encoding, size="cap"):
                result = fetch(lambda request: raw_response(at_cap, encoding=encoding, chunk_size=64 * 1024))
                self.assertEqual((True, CAP), (result.ok, result.decoded_bytes))
                self.assertEqual(CAP - 2, len(result.body))
            with self.subTest(encoding=encoding, size="cap+1"):
                result = fetch(lambda request: raw_response(beyond, encoding=encoding, chunk_size=64 * 1024))
                self.assertEqual((False, "invalid_payload"), (result.ok, result.reason))
                self.assertIn("over cap", result.detail)
                self.assertLessEqual(result.decoded_bytes, CAP)

    def test_gzip_trailer_is_consumed_after_the_cap_is_exactly_filled(self):
        wire = gzip.compress(exact_json(CAP), mtime=0)
        chunks = split_chunks(wire[:-8], 4096) + [bytes([b]) for b in wire[-8:]]   # trailer one byte at a time
        recorder = DecompressRecorder()
        with patch.object(transport, "_decompressobj", recorder):
            result = fetch(lambda request: streamed_response(chunks, headers={"content-encoding": "gzip"}))
        self.assertEqual((True, CAP, len(wire)), (result.ok, result.decoded_bytes, result.encoded_bytes))
        self.assertTrue(all(0 < m <= DECODE_STEP for m in recorder.max_lengths))
        probes = [(m, n) for m, n in recorder.calls if m == 1]
        self.assertTrue(probes, "the trailer bytes were fed through one-byte probes")
        self.assertTrue(all(n == 0 for _, n in probes), "no probe produced a byte")
        self.assertEqual(CAP, sum(recorder.produced))

    def test_exhausted_capacity_still_uses_a_positive_bound(self):
        """With no decoded capacity left only the one-byte probe runs; zero is never passed to zlib."""
        wire = gzip.compress(b'{"a": 1}', mtime=0)
        for cap, expected_limits in ((0, {1}), (5, {5, 1})):
            recorder = DecompressRecorder()
            with self.subTest(cap=cap), patch.object(transport, "_decompressobj", recorder):
                out = bytearray()
                self.assertTrue(transport._inflate(transport._Inflater("gzip"), wire, out, cap))
                self.assertEqual(cap, len(out), "retained exactly the capacity, never the probe byte")
                self.assertEqual(expected_limits, set(recorder.max_lengths))
                self.assertEqual((1, 1), recorder.calls[-1])
        with self.assertRaises(ValueError):
            transport._Inflater("gzip").decompress(b"", 0)

    def test_truncated_trailing_corrupt_unsupported_and_stacked_encodings_are_invalid_payload(self):
        body = json.dumps(self.PAYLOAD).encode()
        wire = gzip.compress(body, mtime=0)
        cases = {
            "truncated": ([wire[:-10]], "gzip"),
            "truncated before the trailer": ([wire[:-8]], "gzip"),
            "trailing bytes in the last chunk": ([wire + b"garbage"], "gzip"),
            "trailing bytes in a later chunk": ([wire, b"\n"], "gzip"),
            "second gzip member": ([wire + wire], "gzip"),
            "corrupt": ([b"\x1f\x8b\x08garbage"], "gzip"),
            "zlib stream labelled gzip": ([zlib.compress(body)], "gzip"),
            "gzip stream labelled deflate": ([wire], "deflate"),
            "corrupt raw deflate": ([b"\xff\xff\xff\xff\xff"], "deflate"),
            "empty gzip body": ([], "gzip"),
        }
        for name, (chunks, label) in cases.items():
            with self.subTest(case=name):
                stream = ChunkStream(chunks)
                result = fetch(lambda request: httpx.Response(200, stream=stream, headers={"content-encoding": label}))
                self.assertEqual((False, "invalid_payload", None), (result.ok, result.reason, result.body))
                self.assertTrue(stream.closed)
        for label in ("br", "zstd", "compress", "gzip, deflate", "deflate, gzip", "identity, gzip"):
            consumed = []
            with self.subTest(label=label):
                result = fetch(lambda request: raw_response(body, headers={"content-encoding": label},
                                                            on_chunk=lambda: consumed.append(1)))
                self.assertEqual((False, "invalid_payload", label), (result.ok, result.reason, result.content_encoding))
                self.assertIn("content-encoding", result.detail)
                self.assertEqual([], consumed, "refused before the body is read")

    def test_raw_deflate_fallback_does_not_depend_on_chunk_boundaries(self):
        body = json.dumps(self.PAYLOAD).encode()
        for chunk_size in (1, 2, 3, 64):
            with self.subTest(chunk_size=chunk_size):
                result = fetch(lambda request: raw_response(body, encoding="raw-deflate", chunk_size=chunk_size))
                self.assertEqual((True, self.PAYLOAD), (result.ok, result.body))
        # The fallback is decided before any output; corruption after output never retries as raw deflate.
        wire = encode_body(b'{"a": "' + b"x" * 100000 + b'"}', "deflate")
        recorder = DecompressRecorder()
        with patch.object(transport, "_decompressobj", recorder):
            result = fetch(lambda request: streamed_response([wire[:48], b"\xff" * 64, wire[48:]],
                                                             headers={"content-encoding": "deflate"}))
        self.assertEqual((False, "invalid_payload"), (result.ok, result.reason))
        self.assertEqual([zlib.MAX_WBITS], recorder.wbits, "zlib-wrapped only; no raw retry after output")
        self.assertGreater(recorder.produced[0], 0, "the first chunk produced output before the corruption")

    def test_encoded_bytes_are_bounded_independently_of_decoded_bytes(self):
        incompressible = os.urandom(CAP - 16)
        wire = gzip.compress(incompressible, mtime=0)
        self.assertGreater(len(wire), CAP, "the wire form exceeds the cap while the decoded form does not")
        consumed = []
        result = fetch(lambda request: raw_response(wire, headers={"content-encoding": "gzip"}, chunk_size=64 * 1024,
                                                    on_chunk=lambda: consumed.append(1)))
        self.assertEqual(("invalid_payload", "body over cap; aborted"), (result.reason, result.detail))
        self.assertEqual(33, len(consumed), "reading stops at the first raw chunk past the cap")
        self.assertLessEqual(result.decoded_bytes, CAP)

    def test_deadline_is_honoured_mid_compressed_stream(self):
        clock = FakeClock()
        consumed = []

        def trickle():
            consumed.append(1)
            clock.advance(0.6)

        wire = gzip.compress(json.dumps(self.PAYLOAD).encode(), mtime=0)
        stream = ChunkStream(split_chunks(wire, len(wire) // 5 + 1), on_chunk=trickle)
        result = fetch(lambda request: httpx.Response(200, stream=stream, headers={"content-encoding": "gzip"}),
                       budget=1.5, clock=clock)
        self.assertEqual(("provider_timeout", "budget exhausted while reading", None),
                         (result.reason, result.detail, result.body))
        self.assertEqual(3, len(consumed))
        self.assertTrue(stream.closed)
        self.assertEqual(1800, result.elapsed_ms)

    def test_shared_fixtures_are_streams(self):
        for response in (json_response({"a": 1}), gzip_response({"a": 1}), raw_response(b"{}"), streamed_response([b"{}"])):
            with self.subTest(response=response.headers.get("content-encoding")):
                self.assertFalse(hasattr(response, "_content"), "fixture must not be pre-read")
                self.assertIsInstance(response.stream, ChunkStream)


class ClientTests(unittest.TestCase):
    def test_make_client_defaults(self):
        with transport.make_client(1.5) as client:
            self.assertFalse(client.follow_redirects)
            self.assertEqual(httpx.Timeout(1.5), client.timeout)
            self.assertEqual(transport.USER_AGENT, client.headers["user-agent"])
            self.assertEqual("gzip, deflate", client.headers["accept-encoding"])
        with transport.make_client() as client:
            self.assertEqual(httpx.Timeout(10.0), client.timeout)


if __name__ == "__main__":
    unittest.main()
