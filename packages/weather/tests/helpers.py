"""Synthetic builders, a fixed clock and mock HTTP responses.

Everything here is synthetic; no value is a live capture.
"""
from datetime import datetime, timedelta, timezone
import json
import math

import httpx

from packages.weather import models, timewindow, transport
from packages.weather.conditions import wmo_cell

UTC = timezone.utc
NOW = datetime(2026, 11, 4, 5, 40, 12, tzinfo=UTC)
CAMBRIDGE = {"latitude": 42.3751, "longitude": -71.1056, "timezone": "America/New_York", "country": "US"}


class FakeClock:
    """Injected ``now()`` (aware UTC) and ``monotonic()`` that never move."""

    def __init__(self, now=NOW, monotonic=100.0):
        self._now, self._monotonic = now, monotonic

    def now(self) -> datetime:
        return self._now

    def monotonic(self) -> float:
        return self._monotonic


def query(*, date="tomorrow", units="metric", now=NOW, **overrides) -> models.Query:
    """A validated query for Cambridge, MA unless overridden."""
    fields = {**CAMBRIDGE, **overrides}
    return models.parse_query(latitude=fields["latitude"], longitude=fields["longitude"],
                              timezone=fields["timezone"], date=date, units=units,
                              country=fields["country"], deadline=fields.get("deadline", 4.0), now=now)


def hourly_instants(window) -> list:
    """Local-time instants of every whole UTC hour T with ``start <= T < end``: the day's points."""
    first = math.ceil(window.start.timestamp() / 3600) * 3600
    return [window.localize(datetime.fromtimestamp(first + 3600 * i, UTC)) for i in range(window.expected_hours)]


def closing_instants(window) -> list:
    """Instants T with ``start < T <= end``: the ends of the whole UTC hours that end inside the day."""
    first = math.floor(window.start.timestamp() / 3600) * 3600 + 3600
    count = math.floor(window.end.timestamp() / 3600) - math.floor(window.start.timestamp() / 3600)
    return [window.localize(datetime.fromtimestamp(first + 3600 * i, UTC)) for i in range(count)]


def period_endpoints(window) -> list:
    """Every whole UTC hour T whose period ``[T - 1 h, T]`` overlaps the day, boundary straddlers included.

    Equal to ``closing_instants`` in integer-offset zones; one more in fractional-offset zones.
    """
    first = math.floor(window.start.timestamp() / 3600) * 3600 + 3600
    last = math.ceil(window.end.timestamp() / 3600) * 3600
    return [window.localize(datetime.fromtimestamp(t, UTC)) for t in range(first, last + 1, 3600)]


def synthetic_rows(window, *, retrieved_at=NOW, past_kind="past_model_data", temperature=10.0, wmo=2,
                   instants=None) -> list:
    """Canonical point rows, one per hourly instant; the kind follows ``classify_model_row``."""
    rows = []
    for instant in (instants if instants is not None else hourly_instants(window)):
        rows.append(models.weather_row(
            instant, data_kind=timewindow.classify_model_row(instant, retrieved_at, window.relation, past_kind),
            condition=wmo_cell(wmo)[0], temperature=temperature, apparent_temperature=temperature - 2,
            relative_humidity=61, dew_point=temperature - 6, cloud_cover=42, snow_depth=0.0, visibility=24.14,
            wind_speed=15.1, wind_direction=218))
    return rows


def synthetic_periods(window, *, retrieved_at=NOW, past_kind="past_model_data", precipitation=0.0, snowfall=0.0,
                      probability=20, endpoints=None, availability=None) -> list:
    """Canonical periods ``[T - 1 h, T]`` for every endpoint T whose period overlaps the day.

    A period that has ended at ``retrieved_at`` gets no probability
    (``not_applicable_past`` recorded under its ``reference_time`` when an
    ``availability`` is given); the kind follows its end.
    """
    periods = []
    for end in (endpoints if endpoints is not None else period_endpoints(window)):
        # Subtract in UTC: wall-clock arithmetic in the local zone would skip or repeat a DST hour.
        start = window.localize(end.astimezone(UTC) - timedelta(hours=1))
        scope = window.period_scope(start, end)
        if scope is None:
            continue
        applies = timewindow.probability_applies(end, retrieved_at)
        if not applies and availability is not None:
            availability.hole("precipitation_probability", "not_applicable_past", end)
        periods.append(models.weather_period(
            end, data_kind=timewindow.classify_model_row(end, retrieved_at, window.relation, past_kind),
            day_scope=scope, interval=models.interval_block(start, end),
            precipitation_probability=probability if applies else None, precipitation=precipitation,
            rain=precipitation, snowfall=snowfall, wind_gust=34.3, uv_index=2.1))
    return periods


def synthetic_summary(window, rows, periods) -> dict:
    return models.weather_summary(rows, periods, window=window,
                                  precipitation_total=models.accumulation_total(periods, "precipitation", window),
                                  snowfall_total=models.accumulation_total(periods, "snowfall", window))


class SyntheticWeatherProvider:
    """A replacement weather backend implementing the frozen adapter signature.

    ``fetch(client, query) -> ProviderResult``. It never touches the client; it builds a
    canonical body from the query alone.
    ``temperature``/``wmo`` shape the points and ``precipitation``/``snowfall``/
    ``probability`` the periods. Its periods are preceding-hour fixtures, so it declares the
    gust maximum and UV mean its fixture contract supports; a replacement that
    establishes neither statistic overrides ``gust_meaning``/``uv_meaning`` with
    ``provider_unspecified``.
    """
    name = "synthetic"
    product = "synthetic-forecast"
    attribution = "Synthetic test weather; not a real provider"
    gust_meaning = "maximum"
    uv_meaning = "mean"

    def __init__(self, *, retrieved_at=NOW, **overrides):
        self.retrieved_at = retrieved_at
        self.row_overrides = {k: v for k, v in overrides.items() if k in ("temperature", "wmo")}
        self.period_overrides = {k: v for k, v in overrides.items() if k in ("precipitation", "snowfall", "probability")}
        unknown = set(overrides) - set(self.row_overrides) - set(self.period_overrides)
        if unknown:
            raise ValueError(f"unknown overrides {sorted(unknown)}")

    def fetch(self, client, query: models.Query) -> models.ProviderResult:
        window = query.day
        availability = models.Availability()
        rows = synthetic_rows(window, retrieved_at=self.retrieved_at, **self.row_overrides)
        periods = synthetic_periods(window, retrieved_at=self.retrieved_at, availability=availability,
                                    **self.period_overrides)
        kinds = [r["data_kind"] for r in rows] + [p["data_kind"] for p in periods]
        source = models.source_block(self.name, self.product, data_kind=timewindow.section_data_kind(kinds),
                                     retrieved_at=self.retrieved_at,
                                     spatial=models.spatial_block("requested_point", query.latitude, query.longitude))
        semantics = models.semantics_block(interval="preceding_hour", probability_threshold=">0.1 mm",
                                           probability_basis="ensemble", gust_meaning=self.gust_meaning,
                                           uv_meaning=self.uv_meaning)
        body = models.weather_body(window, source=source, semantics=semantics, hourly=rows, periods=periods,
                                   availability=availability, attribution=self.attribution,
                                   summary=synthetic_summary(window, rows, periods))
        return models.ProviderResult.success(self.name, body)


# ---------------------------------------------------------------- HTTP fakes
#
# Every fake response is a genuine stream: its body reaches the transport only
# through ``iter_raw`` in chunks, exactly as a network response does. An eager
# ``httpx.Response(content=...)`` is pre-read and has no raw stream, so the
# transport refuses it.

class ChunkStream(httpx.SyncByteStream):
    """The transport reads raw streams and refuses pre-read responses."""

    def __init__(self, body: bytes):
        self.body = body

    def __iter__(self):
        yield self.body


def json_response(payload, status=200, headers=None) -> httpx.Response:
    return httpx.Response(status, stream=ChunkStream(json.dumps(payload).encode()),
                          headers={"content-type": "application/json", **(headers or {})})


def mock_client(handler) -> httpx.Client:
    """A per-attempt client whose network is ``handler(request) -> httpx.Response``."""
    return transport.make_client(transport=httpx.MockTransport(handler))
