"""Synthetic builders, a fake clock, mock HTTP responses and contract checks.

Audience: weather test modules of every node. Everything here is synthetic: no
value is a live capture, and a passing contract check proves only that a body has
the agreed shape, never that a live provider behaves this way.
"""
from datetime import datetime, timedelta, timezone
import gzip
import json
import math

import httpx

from packages.weather import models, timewindow, transport, units
from packages.weather.conditions import CATEGORIES, from_wmo

UTC = timezone.utc
NOW = datetime(2026, 11, 4, 5, 40, 12, tzinfo=UTC)
CAMBRIDGE = {"latitude": 42.3751, "longitude": -71.1056, "timezone": "America/New_York", "country": "US"}


class FakeClock:
    """Injected ``now()`` (aware UTC) and ``monotonic()`` that move only on ``advance``."""

    def __init__(self, now=NOW, monotonic=100.0):
        self._now, self._monotonic = now, monotonic

    def now(self) -> datetime:
        return self._now

    def monotonic(self) -> float:
        return self._monotonic

    def advance(self, seconds: float) -> None:
        self._now += timedelta(seconds=seconds)
        self._monotonic += seconds


def query(*, date="tomorrow", units="metric", now=NOW, **overrides) -> models.Query:
    """A validated query for Cambridge, MA unless overridden."""
    fields = {**CAMBRIDGE, **overrides}
    return models.parse_query(latitude=fields["latitude"], longitude=fields["longitude"],
                              timezone=fields["timezone"], date=date, units=units,
                              country=fields["country"], deadline=fields.get("deadline", 4.0), now=now)


def hourly_instants(window) -> list:
    """Local-time instants of every whole UTC hour T with ``start <= T < end``."""
    first = math.ceil(window.start.timestamp() / 3600) * 3600
    return [window.localize(datetime.fromtimestamp(first + 3600 * i, UTC)) for i in range(window.expected_hours)]


def closing_instants(window) -> list:
    """Instants T with ``start < T <= end``: the ends of the day's accumulation intervals."""
    first = math.floor(window.start.timestamp() / 3600) * 3600 + 3600
    count = math.floor(window.end.timestamp() / 3600) - math.floor(window.start.timestamp() / 3600)
    return [window.localize(datetime.fromtimestamp(first + 3600 * i, UTC)) for i in range(count)]


def synthetic_rows(window, *, retrieved_at=NOW, past_kind="past_model_data", temperature=10.0,
                   precipitation=0.0, snowfall=0.0, probability=20, wmo=2, instants=None,
                   availability=None) -> list:
    """Canonical model rows, one per hourly instant, with ``interval = [T-1h, T]``.

    Elapsed hours get no probability (``not_applicable_past``) and the row kind
    follows ``timewindow.classify_model_row``.
    """
    rows = []
    for instant in (instants if instants is not None else hourly_instants(window)):
        applies = timewindow.probability_applies(instant, retrieved_at)
        if not applies and availability is not None:
            availability.hole("precipitation_probability", "not_applicable_past", instant)
        rows.append(models.weather_row(
            instant, data_kind=timewindow.classify_model_row(instant, retrieved_at, window.relation, past_kind),
            interval=models.interval_block(instant - timedelta(hours=1), instant), condition=from_wmo(wmo),
            temperature=temperature, apparent_temperature=temperature - 2, relative_humidity=61,
            dew_point=temperature - 6, cloud_cover=42, precipitation_probability=probability if applies else None,
            precipitation=precipitation, rain=precipitation, snowfall=snowfall, snow_depth=0.0,
            visibility=24.14, wind_speed=15.1, wind_gust=34.3, wind_direction=218, uv_index=2.1))
    return rows


class SyntheticWeatherProvider:
    """A replacement weather backend implementing the frozen adapter signature.

    ``fetch(client, query) -> ProviderResult``. It never touches the client; it builds a
    canonical body from the query alone, or fails with ``fail_with`` when configured.
    """
    name = "synthetic"
    product = "synthetic-forecast"
    attribution = "Synthetic test weather; not a real provider"

    def __init__(self, *, retrieved_at=NOW, fail_with=None, drop_last_rows=0, **row_overrides):
        self.retrieved_at, self.fail_with, self.drop_last_rows = retrieved_at, fail_with, drop_last_rows
        self.row_overrides = row_overrides
        self.calls = 0

    def fetch(self, client, query: models.Query) -> models.ProviderResult:
        self.calls += 1
        if self.fail_with:
            return models.ProviderResult.failure(self.name, self.fail_with, "configured failure")
        window = query.day
        availability = models.Availability()
        instants = hourly_instants(window)
        if self.drop_last_rows:
            instants = instants[:-self.drop_last_rows]
        rows = synthetic_rows(window, retrieved_at=self.retrieved_at, instants=instants,
                              availability=availability, **self.row_overrides)
        source = models.source_block(self.name, self.product,
                                     data_kind=timewindow.section_data_kind(r["data_kind"] for r in rows),
                                     retrieved_at=self.retrieved_at,
                                     spatial=models.spatial_block("requested_point", query.latitude, query.longitude))
        semantics = models.semantics_block(interval="preceding_hour", probability_threshold=">0.1 mm",
                                           probability_basis="ensemble")
        summary = models.weather_summary(
            rows, precipitation_total=models.accumulation_total(rows, "precipitation", window),
            snowfall_total=models.accumulation_total(rows, "snowfall", window))
        body = models.weather_body(window, source=source, semantics=semantics, hourly=rows,
                                   availability=availability, attribution=self.attribution, summary=summary)
        return models.ProviderResult.success(self.name, body)


# ---------------------------------------------------------------- HTTP fakes

def json_response(payload, status=200, headers=None) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(payload).encode(), headers={
        "content-type": "application/json", **(headers or {})})


def gzip_response(payload, status=200) -> httpx.Response:
    body = gzip.compress(json.dumps(payload).encode())
    return httpx.Response(status, content=body, headers={"content-type": "application/json",
                                                         "content-encoding": "gzip"})


class ChunkStream(httpx.SyncByteStream):
    """A response body delivered in chunks; ``on_chunk`` runs before each chunk (e.g. advance a clock)."""

    def __init__(self, chunks, on_chunk=None):
        self.chunks, self.on_chunk = list(chunks), on_chunk
        self.closed = False

    def __iter__(self):
        for chunk in self.chunks:
            if self.on_chunk:
                self.on_chunk()
            yield chunk

    def close(self):
        self.closed = True


def streamed_response(chunks, status=200, on_chunk=None, headers=None) -> httpx.Response:
    return httpx.Response(status, stream=ChunkStream(chunks, on_chunk),
                          headers={"content-type": "application/json", **(headers or {})})


def mock_client(handler) -> httpx.Client:
    """A per-attempt client whose network is ``handler(request) -> httpx.Response``."""
    return transport.make_client(transport=httpx.MockTransport(handler))


# ---------------------------------------------------------------- contract checks

def _number(value) -> bool:
    return value is None or (not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value))


def contract_problems(result: models.ProviderResult, query: models.Query) -> list:
    """Shape and invariant problems of a usable weather ProviderResult; empty when it conforms."""
    problems = []
    if not result.usable:
        return [f"result not usable: {result.reason}"]
    body = result.body
    expected_keys = tuple(k for k in models.WEATHER_SECTION_KEYS if k != "attempts")
    if tuple(body) != expected_keys:
        problems.append(f"body keys {tuple(body)} != {expected_keys}")
        return problems
    if body["status"] not in ("ok", "partial") or body["reason"] is not None:
        problems.append("usable body must be ok/partial with no reason")
    source = body["source"]
    if tuple(source) != ("provider", "product", "data_kind", "retrieved_at", "issued_at", "issued_at_reason", "spatial"):
        problems.append("source keys")
    if source.get("provider") != result.provider or source.get("data_kind") not in models.DATA_KINDS:
        problems.append("source provider/data_kind")
    retrieved_at = timewindow.instant_from_iso(source.get("retrieved_at"))
    if retrieved_at is None or not source["retrieved_at"].endswith("Z"):
        problems.append("retrieved_at must be UTC ISO with Z")
    if tuple(body["semantics"]) != ("precipitation", "snowfall", "precipitation_probability", "wind_gust"):
        problems.append("semantics keys")
    window = query.day
    previous = None
    kinds = set()
    for row in body["hourly"]:
        if tuple(row) != models.WEATHER_ROW_KEYS:
            problems.append(f"row keys {tuple(row)}")
            break
        time = row["time"]
        if not isinstance(time, datetime) or time.tzinfo is None or not window.contains(time):
            problems.append(f"row time {time!r} outside window")
        if row["time_unix"] != int(time.timestamp()):
            problems.append("time_unix mismatch")
        if previous is not None and timewindow.epoch(time) <= timewindow.epoch(previous):
            problems.append("rows not strictly increasing")
        previous = time
        if row["data_kind"] not in ("forecast", "past_model_data", "reanalysis", "observation"):
            problems.append(f"row data_kind {row['data_kind']}")
        kinds.add(row["data_kind"])
        condition = row["condition"]
        if tuple(condition) != ("category", "details", "label", "scheme", "provider_code", "provider_description") \
                or condition["category"] not in CATEGORIES:
            problems.append("condition shape")
        if row["interval"] is not None and not (
                timewindow.epoch(row["interval"]["start"]) < timewindow.epoch(row["interval"]["end"])):
            problems.append("interval order")
        for field in models.WEATHER_FIELDS:
            if not _number(row[field]):
                problems.append(f"{field} not a finite number or None")
        elapsed = retrieved_at is not None and not timewindow.probability_applies(time, retrieved_at)
        if elapsed and row["precipitation_probability"] is not None:
            problems.append("elapsed hour carries a probability")
        if elapsed and row["data_kind"] == "forecast":
            problems.append("elapsed hour labelled forecast")
    if body["hourly"] and timewindow.section_data_kind(kinds) != source.get("data_kind"):
        problems.append("section data_kind disagrees with rows")
    partial = len(body["hourly"]) < window.expected_hours
    for field, causes in body["field_availability"].items():
        if field not in models.WEATHER_FIELDS:
            problems.append(f"availability field {field}")
        for cause, rows in causes.items():
            if cause not in models.FIELD_CAUSES or not (rows == models.ALL_ROWS or isinstance(rows, list)):
                problems.append(f"availability cause {cause}")
            partial = partial or cause in models.PARTIAL_CAUSES
    if body["status"] != ("partial" if partial else "ok"):
        problems.append("status does not follow rows and field_availability")
    summary = body["summary"]
    if tuple(summary) != ("temperature_min", "temperature_max", "precipitation_probability_max",
                          "precipitation_total", "snowfall_total"):
        problems.append("summary keys")
    for name in ("precipitation_total", "snowfall_total"):
        if tuple(summary[name]) != ("value", "start", "end", "covers_full_local_day", "basis", "missing_intervals"):
            problems.append(f"{name} keys")
    if not isinstance(body["attribution"], str) or not body["attribution"]:
        problems.append("attribution")
    for system in units.UNIT_SYSTEMS:
        try:
            json.dumps(units.render_weather_body(body, system), allow_nan=False)
        except (TypeError, ValueError) as exc:
            problems.append(f"{system} rendering not JSON: {exc}")
    return problems
