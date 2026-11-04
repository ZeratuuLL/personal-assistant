"""Bounded JSON retrieval from fixed provider hosts, with typed outcomes.

Audience: adapters (callers of ``get_json``) and the coordinator (owner of each
attempt's ``httpx.Client`` via ``make_client``).

One request, no retries, no redirects. The body is read as a bounded stream of
decoded bytes (``MAX_RESPONSE_BYTES``), so decompression and parsing cost are
capped, and the per-attempt budget bounds both the socket timeouts and the time
spent reading a trickling body. Provider failures become ``TransportResult``
outcomes; only a programming error (a host outside the allowlist) raises.
"""
from dataclasses import dataclass
from datetime import datetime
import json
import time
from urllib.parse import urlsplit

import httpx

from .timewindow import utc_now

ALLOWED_HOSTS = frozenset({
    "geocoding-api.open-meteo.com", "api.open-meteo.com", "historical-forecast-api.open-meteo.com",
    "archive-api.open-meteo.com", "air-quality-api.open-meteo.com",
    "api.weather.gov", "weather.visualcrossing.com"})
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
USER_AGENT = "personal-assistant-weather/0.1 (local assistant tool)"
DEFAULT_HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json"}
TRANSPORT_REASONS = ("provider_timeout", "rate_limited", "provider_error", "invalid_payload")


@dataclass(frozen=True)
class TransportResult:
    """Outcome of one bounded GET.

    ``ok`` means a 2xx response whose body parsed as JSON (``body``). Otherwise
    ``reason`` is one of ``TRANSPORT_REASONS``; ``body`` still carries a parsed
    non-2xx payload when one was readable (NWS problem documents), ``status_code``
    is None when no response arrived, and ``detail`` is a short diagnostic that
    never enters the document.
    """
    ok: bool
    reason: str | None
    status_code: int | None
    body: object
    elapsed_ms: int
    retrieved_at: datetime
    detail: str | None = None
    content_type: str | None = None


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


def parse_json(raw: bytes):
    """``(value, None)`` or ``(None, detail)``; depth and encoding errors are payload errors."""
    try:
        return json.loads(raw, parse_constant=_reject_constant), None
    except (ValueError, RecursionError) as exc:
        return None, type(exc).__name__


def get_json(client: httpx.Client, url: str, *, params=None, headers=None, budget_seconds: float,
             clock=time.monotonic, now=utc_now, max_bytes: int = MAX_RESPONSE_BYTES) -> TransportResult:
    """GET ``url`` once within ``budget_seconds`` and return a typed outcome."""
    check_url(url)
    started = clock()
    deadline = started + budget_seconds
    timeout = httpx.Timeout(max(budget_seconds, 0.001))

    def result(ok, reason, status, body, detail=None, content_type=None):
        return TransportResult(ok, reason, status, body, int(round((clock() - started) * 1000)),
                               now(), detail, content_type)

    status = content_type = None
    try:
        with client.stream("GET", url, params=params, headers=headers, timeout=timeout) as response:
            status = response.status_code
            content_type = response.headers.get("content-type")
            declared = response.headers.get("content-length")
            if declared is not None and (not declared.isdigit() or len(declared) > 12 or int(declared) > max_bytes):
                return result(False, "invalid_payload", status, None, "content-length over cap", content_type)
            chunks, size = [], 0
            for chunk in response.iter_bytes():
                size += len(chunk)
                if size > max_bytes:
                    return result(False, "invalid_payload", status, None, "body over cap; aborted", content_type)
                if clock() > deadline:
                    return result(False, "provider_timeout", status, None, "budget exhausted while reading", content_type)
                chunks.append(chunk)
            raw = b"".join(chunks)
    except httpx.TimeoutException as exc:
        return result(False, "provider_timeout", status, None, type(exc).__name__, content_type)
    except httpx.DecodingError as exc:
        return result(False, "invalid_payload", status, None, type(exc).__name__, content_type)
    except httpx.HTTPError as exc:
        return result(False, "provider_error", status, None, type(exc).__name__, content_type)
    body, parse_error = parse_json(raw)
    if status == 429:
        return result(False, "rate_limited", status, body, "HTTP 429", content_type)
    if 200 <= status < 300:
        if parse_error:
            return result(False, "invalid_payload", status, None, parse_error, content_type)
        return result(True, None, status, body, None, content_type)
    return result(False, "provider_error", status, body, f"HTTP {status}", content_type)
