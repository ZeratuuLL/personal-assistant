"""Bounded JSON retrieval from fixed provider hosts, with typed outcomes.

Audience: adapters (callers of ``get_json``) and the coordinator (owner of each
attempt's ``httpx.Client`` via ``make_client``).

One request, no retries, no redirects. The request advertises exactly
``Accept-Encoding: gzip, deflate`` and the transport decodes the response itself
from ``iter_raw()``: gzip (also labelled ``x-gzip``), deflate (zlib-wrapped, with a
raw-deflate fallback) and identity are accepted; any other or stacked
``content-encoding`` is a payload error. Decoding runs in fixed bounded steps
(``DECODE_STEP``) through ``zlib.decompressobj`` with a strictly positive
``max_length`` on every call, so no single decoder output exceeds the remaining
capacity and the retained decoded body never exceeds ``MAX_RESPONSE_BYTES``; once
that capacity is exhausted only a one-byte overflow probe runs, and a produced byte
rejects the body before retention. Encoded bytes are held to the same cap, and the
deadline is checked per raw chunk, so decompression and parsing cost are capped
and the per-attempt budget bounds the time spent on a trickling body. Provider
failures become ``TransportResult`` outcomes; only a programming error (a host
outside the allowlist, or a pre-read response that has no raw stream) raises.
"""
from dataclasses import dataclass, field
from datetime import datetime
import json
import time
from urllib.parse import urlsplit
import zlib

import httpx

from .timewindow import utc_now

ALLOWED_HOSTS = frozenset({
    "geocoding-api.open-meteo.com", "api.open-meteo.com", "historical-forecast-api.open-meteo.com",
    "archive-api.open-meteo.com", "air-quality-api.open-meteo.com",
    "api.weather.gov", "weather.visualcrossing.com"})
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
DECODE_STEP = 64 * 1024
ACCEPT_ENCODING = "gzip, deflate"
CONTENT_ENCODINGS = ("identity", "gzip", "deflate")
USER_AGENT = "personal-assistant-weather/0.1 (local assistant tool)"
DEFAULT_HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json", "Accept-Encoding": ACCEPT_ENCODING}
TRANSPORT_REASONS = ("provider_timeout", "rate_limited", "provider_error", "invalid_payload")

# Looked up at call time so a test can observe every ``decompress(data, max_length)`` call.
_decompressobj = zlib.decompressobj


@dataclass(frozen=True)
class TransportResult:
    """Outcome of one bounded GET.

    ``ok`` means a 2xx response whose body parsed as JSON (``body``). Otherwise
    ``reason`` is one of ``TRANSPORT_REASONS``; ``body`` still carries a parsed
    non-2xx payload when one was readable (NWS problem documents), ``status_code``
    is None when no response arrived, and ``detail`` is a short diagnostic that
    never enters the document. ``content_encoding`` is the response header as
    received; ``encoded_bytes`` and ``decoded_bytes`` count what was read and
    retained before the outcome was decided.
    """
    ok: bool
    reason: str | None
    status_code: int | None
    body: object
    elapsed_ms: int
    retrieved_at: datetime
    detail: str | None = None
    content_type: str | None = None
    content_encoding: str | None = None
    encoded_bytes: int = 0
    decoded_bytes: int = 0


def check_url(url: str) -> None:
    """Allow only https URLs on the fixed provider hosts, without userinfo or port."""
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.hostname not in ALLOWED_HOSTS or parts.netloc != parts.hostname:
        raise ValueError(f"URL host is not a fixed weather provider host: {url!r}")


def make_client(timeout_seconds: float | None = None, *, transport=None) -> httpx.Client:
    """One client per attempt: no redirects, application identity, optional test transport."""
    timeout = httpx.Timeout(timeout_seconds) if timeout_seconds is not None else httpx.Timeout(10.0)
    return httpx.Client(timeout=timeout, follow_redirects=False, headers=dict(DEFAULT_HEADERS),
                        transport=transport)


def _reject_constant(name):
    raise ValueError(f"non-finite JSON constant {name}")


def parse_json(raw):
    """``(value, None)`` or ``(None, detail)``; depth and encoding errors are payload errors."""
    try:
        return json.loads(raw, parse_constant=_reject_constant), None
    except (ValueError, RecursionError) as exc:
        return None, type(exc).__name__


def content_encoding(headers) -> tuple[str | None, str | None]:
    """``(encoding, None)`` for an accepted ``content-encoding``, else ``(None, detail)``.

    Absent, empty or ``identity`` is identity; ``x-gzip`` is gzip. More than one
    token (a stacked encoding) or any other token is refused before the body is read.
    """
    value = (headers.get("content-encoding") or "").strip()
    tokens = [token.strip().lower() for token in value.split(",")] if value else []
    if len(tokens) > 1:
        return None, f"stacked content-encoding {value!r}"
    token = tokens[0] if tokens else "identity"
    token = "gzip" if token == "x-gzip" else token
    if token not in CONTENT_ENCODINGS:
        return None, f"unsupported content-encoding {value!r}"
    return token, None


class _Inflater:
    """One gzip or deflate stream, inflated in bounded steps.

    ``deflate`` starts zlib-wrapped and switches to a raw deflate stream when zlib
    rejects the input before any output was produced; the bytes seen until then are
    replayed into the raw decoder, so the decision does not depend on chunk sizes.
    """

    def __init__(self, encoding: str):
        self._obj = _decompressobj(16 + zlib.MAX_WBITS if encoding == "gzip" else zlib.MAX_WBITS)
        self._undecided = bytearray() if encoding == "deflate" else None

    def decompress(self, data, max_length: int) -> bytes:
        if max_length <= 0:  # zlib reads zero as unlimited; the bound is the whole point
            raise ValueError("max_length must be strictly positive")
        if self._undecided is not None:
            self._undecided += data
        try:
            out = self._obj.decompress(data, max_length)
        except zlib.error:
            if self._undecided is None:
                raise
            data, self._undecided = bytes(self._undecided), None
            self._obj = _decompressobj(-zlib.MAX_WBITS)
            out = self._obj.decompress(data, max_length)
        if out:
            self._undecided = None
        return out

    @property
    def eof(self) -> bool:
        return self._obj.eof

    @property
    def unconsumed_tail(self) -> bytes:
        return self._obj.unconsumed_tail

    @property
    def unused_data(self) -> bytes:
        return self._obj.unused_data


def _inflate(inflater: _Inflater, data: bytes, out: bytearray, cap: int) -> bool:
    """Append the decoded form of ``data`` to ``out`` in bounded steps; True once the cap is exceeded.

    Each step asks for at most ``DECODE_STEP`` bytes and never more than the
    remaining capacity. With no capacity left only a one-byte probe runs, so a
    trailer (or the end of a pending match) can still be consumed; a byte the probe
    produces is rejected and never retained. A step that returns less than it was
    allowed has drained the input, so the loop waits for the next raw chunk.
    """
    while True:
        remaining = cap - len(out)
        limit = min(DECODE_STEP, remaining) if remaining > 0 else 1
        chunk = inflater.decompress(data, limit)
        if chunk and remaining <= 0:
            return True
        out += chunk
        if inflater.eof or len(chunk) < limit:
            return False
        data = inflater.unconsumed_tail


@dataclass
class _Body:
    data: bytearray = field(default_factory=bytearray)
    encoded: int = 0
    reason: str | None = None
    detail: str | None = None

    def fail(self, reason: str, detail: str) -> "_Body":
        self.reason, self.detail = reason, detail
        return self


def _read_body(response: httpx.Response, encoding: str, max_bytes: int, clock, deadline: float) -> _Body:
    """Read ``response`` raw, decode it as ``encoding`` and hold every byte count to the caps."""
    body = _Body()
    inflater = None if encoding == "identity" else _Inflater(encoding)
    for raw in response.iter_raw():
        body.encoded += len(raw)
        if body.encoded > max_bytes:
            return body.fail("invalid_payload", "body over cap; aborted")
        if clock() > deadline:
            return body.fail("provider_timeout", "budget exhausted while reading")
        if inflater is None:
            body.data += raw
            continue
        if inflater.eof:
            if raw:
                return body.fail("invalid_payload", f"trailing bytes after the {encoding} stream")
            continue
        try:
            overflow = _inflate(inflater, raw, body.data, max_bytes)
        except zlib.error:
            return body.fail("invalid_payload", f"corrupt {encoding} body")
        if overflow:
            return body.fail("invalid_payload", "decoded body over cap; aborted")
        if inflater.eof and inflater.unused_data:
            return body.fail("invalid_payload", f"trailing bytes after the {encoding} stream")
    if inflater is not None and not inflater.eof:
        return body.fail("invalid_payload", f"{encoding} stream ended before its end marker")
    return body


def get_json(client: httpx.Client, url: str, *, params=None, headers=None, budget_seconds: float,
             clock=time.monotonic, now=utc_now, max_bytes: int = MAX_RESPONSE_BYTES) -> TransportResult:
    """GET ``url`` once within ``budget_seconds`` and return a typed outcome."""
    check_url(url)
    started = clock()
    deadline = started + budget_seconds
    timeout = httpx.Timeout(max(budget_seconds, 0.001))
    status = content_type = encoding_header = None
    read = _Body()

    def result(ok, reason, body, detail=None):
        return TransportResult(ok, reason, status, body, int(round((clock() - started) * 1000)), now(), detail,
                               content_type, encoding_header, read.encoded, len(read.data))

    try:
        with client.stream("GET", url, params=params, headers=headers, timeout=timeout) as response:
            status = response.status_code
            content_type = response.headers.get("content-type")
            encoding_header = response.headers.get("content-encoding")
            declared = response.headers.get("content-length")
            if declared is not None and (not declared.isdigit() or len(declared) > 12 or int(declared) > max_bytes):
                return result(False, "invalid_payload", None, "content-length over cap")
            encoding, problem = content_encoding(response.headers)
            if encoding is None:
                return result(False, "invalid_payload", None, problem)
            read = _read_body(response, encoding, max_bytes, clock, deadline)
            if read.reason is not None:
                return result(False, read.reason, None, read.detail)
    except httpx.TimeoutException as exc:
        return result(False, "provider_timeout", None, type(exc).__name__)
    except httpx.HTTPError as exc:
        return result(False, "provider_error", None, type(exc).__name__)
    body, parse_error = parse_json(read.data)
    if status == 429:
        return result(False, "rate_limited", body, "HTTP 429")
    if 200 <= status < 300:
        if parse_error:
            return result(False, "invalid_payload", None, parse_error)
        return result(True, None, body)
    return result(False, "provider_error", body, f"HTTP {status}")
