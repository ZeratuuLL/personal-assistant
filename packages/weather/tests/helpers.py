"""Synthetic builders, a fake clock, mock HTTP responses and contract checks.

Audience: weather test modules of every node. Everything here is synthetic: no
value is a live capture, and a passing contract check proves only that a body has
the agreed shape, never that a live provider behaves this way.

The key tuples in ``contract_problems`` are written out by hand on purpose: they
are the agreed public shape, not an import of the production constants, so a
drift in either direction shows up as a failing check.
"""
from datetime import datetime, timedelta, timezone
import gzip
import json
import math
import zlib

import httpx

from packages.weather import models, report, timewindow, transport, units
from packages.weather.conditions import CATEGORIES, from_wmo

UTC = timezone.utc
NOW = datetime(2026, 11, 4, 5, 40, 12, tzinfo=UTC)
CAMBRIDGE = {"latitude": 42.3751, "longitude": -71.1056, "timezone": "America/New_York", "country": "US"}

# The agreed public shape (plan §4.1, §4.4), typed by hand rather than imported.
SECTION_KEYS = ("status", "reason", "source", "semantics", "summary", "hourly", "periods", "field_availability",
                "attribution")
ROW_KEYS = ("time", "time_unix", "data_kind", "provider_kind", "condition", "temperature", "apparent_temperature",
            "relative_humidity", "dew_point", "cloud_cover", "snow_depth", "visibility", "wind_speed",
            "wind_direction")
PERIOD_KEYS = ("reference_time", "reference_time_unix", "data_kind", "provider_kind", "interval", "day_scope",
               "precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index")
POINT_FIELDS = ROW_KEYS[5:]
PERIOD_FIELDS = PERIOD_KEYS[6:]
SEMANTICS_KEYS = ("period_fields", "precipitation", "snowfall", "precipitation_probability", "wind_gust", "uv_index")
WIND_GUST_MEANINGS = ("maximum", "provider_unspecified")
UV_INDEX_MEANINGS = ("mean", "provider_unspecified")
SUMMARY_KEYS = ("temperature_min", "temperature_max", "precipitation_probability_max", "precipitation_total",
                "snowfall_total")
TOTAL_KEYS = ("value", "start", "end", "covers_full_local_day", "basis", "missing_intervals")
ENTRY_KINDS = ("forecast", "past_model_data", "reanalysis", "observation")
SCOPES = ("within_day", "overlaps_boundary", "provider_unspecified")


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
            condition=from_wmo(wmo), temperature=temperature, apparent_temperature=temperature - 2,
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
    canonical body from the query alone, or fails with ``fail_with`` when configured.
    ``temperature``/``wmo`` shape the points and ``precipitation``/``snowfall``/
    ``probability`` the periods; ``drop_last_rows``/``drop_last_periods`` remove
    trailing entries. Its periods are preceding-hour fixtures, so it declares the
    gust maximum and UV mean its fixture contract supports; a replacement that
    establishes neither statistic overrides ``gust_meaning``/``uv_meaning`` with
    ``provider_unspecified``.
    """
    name = "synthetic"
    product = "synthetic-forecast"
    attribution = "Synthetic test weather; not a real provider"
    gust_meaning = "maximum"
    uv_meaning = "mean"

    def __init__(self, *, retrieved_at=NOW, fail_with=None, drop_last_rows=0, drop_last_periods=0, **overrides):
        self.retrieved_at, self.fail_with = retrieved_at, fail_with
        self.drop_last_rows, self.drop_last_periods = drop_last_rows, drop_last_periods
        self.row_overrides = {k: v for k, v in overrides.items() if k in ("temperature", "wmo")}
        self.period_overrides = {k: v for k, v in overrides.items() if k in ("precipitation", "snowfall", "probability")}
        unknown = set(overrides) - set(self.row_overrides) - set(self.period_overrides)
        if unknown:
            raise ValueError(f"unknown overrides {sorted(unknown)}")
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
        endpoints = period_endpoints(window)
        if self.drop_last_periods:
            endpoints = endpoints[:-self.drop_last_periods]
        rows = synthetic_rows(window, retrieved_at=self.retrieved_at, instants=instants, **self.row_overrides)
        periods = synthetic_periods(window, retrieved_at=self.retrieved_at, endpoints=endpoints,
                                    availability=availability, **self.period_overrides)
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
# transport refuses it; never build one for a transport test.

ENCODINGS = ("identity", "gzip", "deflate", "raw-deflate")
CONTENT_ENCODING_LABEL = {"gzip": "gzip", "deflate": "deflate", "raw-deflate": "deflate"}


def encode_body(body: bytes, encoding) -> bytes:
    """``body`` as the wire would carry it under ``encoding`` (None or ``identity`` is unchanged)."""
    if encoding in (None, "identity"):
        return body
    if encoding == "gzip":
        return gzip.compress(body, mtime=0)
    if encoding == "deflate":
        return zlib.compress(body)
    if encoding == "raw-deflate":
        compressor = zlib.compressobj(wbits=-zlib.MAX_WBITS)
        return compressor.compress(body) + compressor.flush()
    raise ValueError(f"unknown encoding {encoding!r}")


def split_chunks(body: bytes, chunk_size: int) -> list:
    return [body[i:i + chunk_size] for i in range(0, len(body), chunk_size)]


def raw_response(body: bytes, status=200, headers=None, *, encoding=None, chunk_size=4096,
                 on_chunk=None) -> httpx.Response:
    """A streamed response whose wire bytes are ``body`` under ``encoding``, delivered in ``chunk_size`` pieces.

    The ``content-encoding`` header follows ``encoding`` (``raw-deflate`` is labelled
    ``deflate``, as servers do); ``headers`` override anything, including that label.
    """
    base = {"content-type": "application/json"}
    if encoding in CONTENT_ENCODING_LABEL:
        base["content-encoding"] = CONTENT_ENCODING_LABEL[encoding]
    chunks = split_chunks(encode_body(body, encoding), chunk_size)
    return httpx.Response(status, stream=ChunkStream(chunks, on_chunk), headers={**base, **(headers or {})})


def json_response(payload, status=200, headers=None, *, encoding=None, chunk_size=4096) -> httpx.Response:
    return raw_response(json.dumps(payload).encode(), status, headers, encoding=encoding, chunk_size=chunk_size)


def gzip_response(payload, status=200) -> httpx.Response:
    return json_response(payload, status, encoding="gzip")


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


# ---------------------------------------------------------------- coordinator harness
#
# ``run_document`` drives the real coordinator (``report.run``) so that a test can show
# what one adapter's body does to the emitted document: section and top status, exit
# code, attempts. The other sections come from synthetic determinate backends unless a
# real one is passed, so only the section under test can move the statuses. Every
# section is given as ``(provider, fetch)``: the chain's provider name and the name the
# body carries in ``source.provider`` are one value by construction, so a selected
# attempt always names the same provider as its section's source. ``provenance``
# reads both back for an assertion against explicit expected names.

SYNTHETIC_AIR_QUALITY = "synthetic-aq"
SYNTHETIC_ALERTS = "synthetic-alerts"


def mocked_fetch(adapter, handler, *, now=NOW):
    """A chain ``fetch`` that runs a real adapter over ``handler`` with ``now`` as its retrieval clock."""
    def fetch(client, q):
        with mock_client(handler) as own_client:
            return adapter(own_client, q, now=lambda: now)
    return fetch


def synthetic_air_quality(client, q: models.Query) -> models.ProviderResult:
    """A complete modeled air-quality day (``ok``) from the ``SYNTHETIC_AIR_QUALITY`` backend."""
    rows = [models.air_quality_row(instant, us_aqi=52, pm2_5=10.4, pm10=14.2, ozone=61.0, nitrogen_dioxide=9.3,
                                   sulphur_dioxide=1.2, carbon_monoxide=188.0) for instant in hourly_instants(q.day)]
    source = models.source_block(SYNTHETIC_AIR_QUALITY, "synthetic-air-quality", data_kind="modeled", retrieved_at=NOW,
                                 spatial=models.spatial_block("requested_point", q.latitude, q.longitude))
    body = models.air_quality_body(q.day, source=source, hourly=rows, availability=models.Availability(),
                                   attribution="Synthetic air quality; not a real provider",
                                   summary=models.air_quality_summary(rows))
    return models.ProviderResult.success(SYNTHETIC_AIR_QUALITY, body)


def synthetic_alerts(client, q: models.Query) -> models.ProviderResult:
    """A ``none_reported`` body from the secondary-role ``SYNTHETIC_ALERTS`` relay: determinate for any country."""
    body = models.alerts_body(status="none_reported", as_of=NOW,
                              coverage=models.coverage_block("secondary_unverified", SYNTHETIC_ALERTS, "provider_relay"),
                              source=models.alerts_source_block(SYNTHETIC_ALERTS, "synthetic-relay", retrieved_at=NOW),
                              items=[], attribution="Synthetic alert relay; not a real provider")
    return models.ProviderResult.success(SYNTHETIC_ALERTS, body)


SYNTHETIC_AIR_QUALITY_SOURCE = (SYNTHETIC_AIR_QUALITY, synthetic_air_quality)
SYNTHETIC_ALERTS_SOURCE = (SYNTHETIC_ALERTS, synthetic_alerts)


def run_document(q: models.Query, *, weather, air_quality=SYNTHETIC_AIR_QUALITY_SOURCE, alerts=SYNTHETIC_ALERTS_SOURCE):
    """``(exit code, document)`` from the real coordinator, serialized and re-read exactly as the CLI emits it.

    ``weather`` lists ``(provider, fetch)`` pairs in priority order; ``air_quality`` and
    ``alerts`` are one ``(provider, fetch)`` pair each, the alerts source carrying the
    secondary role. Pass the provider name the adapter's body carries in ``source``.
    """
    aq_provider, aq_fetch = air_quality
    alerts_provider, alerts_fetch = alerts
    sources = {"weather": [report.Source(provider, fetch) for provider, fetch in weather],
               "air_quality": [report.Source(aq_provider, aq_fetch)],
               "alerts": [report.Source(alerts_provider, alerts_fetch, role="secondary")]}
    result = report.run(q, sources=sources)
    return result.exit_code, json.loads(json.dumps(result.document, ensure_ascii=False, allow_nan=False))


def provenance(section: dict) -> tuple:
    """``(source.provider, [providers of selected attempts])`` of an emitted section, for comparison with explicit names."""
    source = section["source"]
    return (None if source is None else source["provider"],
            [attempt["provider"] for attempt in section["attempts"] if attempt["outcome"] == "selected"])


# ---------------------------------------------------------------- contract checks

def _number(value) -> bool:
    return value is None or (not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value))


def _aware(value) -> bool:
    return isinstance(value, datetime) and value.tzinfo is not None


def _row_problems(body, window, retrieved_at) -> list:
    problems, previous, kinds = [], None, set()
    for row in body["hourly"]:
        if tuple(row) != ROW_KEYS:
            problems.append(f"row keys {tuple(row)}")
            break
        time = row["time"]
        if not _aware(time) or not window.contains(time):
            problems.append(f"row time {time!r} outside window")
            continue
        if row["time_unix"] != int(time.timestamp()):
            problems.append("time_unix mismatch")
        if previous is not None and timewindow.epoch(time) <= timewindow.epoch(previous):
            problems.append("rows not strictly increasing")
        previous = time
        if row["data_kind"] not in ENTRY_KINDS:
            problems.append(f"row data_kind {row['data_kind']}")
        kinds.add(row["data_kind"])
        condition = row["condition"]
        if tuple(condition) != ("category", "details", "label", "scheme", "provider_code", "provider_description") \
                or condition["category"] not in CATEGORIES:
            problems.append("condition shape")
        for field in POINT_FIELDS:
            if not _number(row[field]):
                problems.append(f"{field} not a finite number or None")
        if retrieved_at is not None and timewindow.epoch(time) <= timewindow.epoch(retrieved_at) \
                and row["data_kind"] == "forecast":
            problems.append("elapsed point labelled forecast")
    return problems, kinds


def _period_problems(body, window, retrieved_at) -> list:
    problems, previous, kinds = [], None, set()
    day_start, day_end = timewindow.epoch(window.start), timewindow.epoch(window.end)
    for period in body["periods"]:
        if tuple(period) != PERIOD_KEYS:
            problems.append(f"period keys {tuple(period)}")
            break
        reference = period["reference_time"]
        if not _aware(reference):
            problems.append("reference_time not an aware datetime")
            continue
        if period["reference_time_unix"] != int(reference.timestamp()):
            problems.append("reference_time_unix mismatch")
        if previous is not None and timewindow.epoch(reference) <= timewindow.epoch(previous):
            problems.append("periods not strictly increasing")
        previous = reference
        if period["data_kind"] not in ENTRY_KINDS:
            problems.append(f"period data_kind {period['data_kind']}")
        kinds.add(period["data_kind"])
        scope, interval = period["day_scope"], period["interval"]
        if scope not in SCOPES:
            problems.append(f"day_scope {scope!r}")
        if (interval is None) != (scope == "provider_unspecified"):
            problems.append("interval must be null exactly for provider_unspecified periods")
        if interval is not None:
            if tuple(interval) != ("start", "end") or not (_aware(interval["start"]) and _aware(interval["end"])):
                problems.append("interval shape")
                continue
            start, end = timewindow.epoch(interval["start"]), timewindow.epoch(interval["end"])
            if not start < end:
                problems.append("interval order")
            inside = day_start <= start and end <= day_end
            overlaps = end > day_start and start < day_end
            if scope == "within_day" and not inside:
                problems.append("within_day period leaves the day")
            if scope == "overlaps_boundary" and (inside or not overlaps):
                problems.append("overlaps_boundary period does not straddle a boundary")
            elapsed_at = interval["end"]
        else:
            if not window.contains(reference):
                problems.append("provider_unspecified period outside the day")
            elapsed_at = reference
        for field in PERIOD_FIELDS:
            if not _number(period[field]):
                problems.append(f"{field} not a finite number or None")
        if retrieved_at is not None and timewindow.epoch(elapsed_at) <= timewindow.epoch(retrieved_at):
            if period["precipitation_probability"] is not None:
                problems.append("ended period carries a probability")
            if period["data_kind"] == "forecast":
                problems.append("ended period labelled forecast")
    return problems, kinds


def expected_status(body, window) -> str:
    """The status the agreed rules give a body: points and periods assessed separately."""
    partial = len(body["hourly"]) < window.expected_hours
    for causes in body["field_availability"].values():
        partial = partial or any(cause in ("provider_horizon", "provider_null", "unit_mismatch", "invalid_value")
                                 for cause in causes)
    periods = body["periods"]
    if any(p["day_scope"] == "provider_unspecified" for p in periods):
        partial = partial or sum(1 for p in periods if window.contains(p["reference_time"])) < window.expected_hours
    else:
        partial = partial or sum(1 for p in periods if p["day_scope"] == "within_day") < window.expected_periods
    return "partial" if partial else "ok"


def contract_problems(result: models.ProviderResult, query: models.Query) -> list:
    """Shape and invariant problems of a usable weather ProviderResult; empty when it conforms."""
    problems = []
    if not result.usable:
        return [f"result not usable: {result.reason}"]
    body = result.body
    if tuple(body) != SECTION_KEYS:
        problems.append(f"body keys {tuple(body)} != {SECTION_KEYS}")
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
    if tuple(body["semantics"]) != SEMANTICS_KEYS or body["semantics"]["period_fields"] != list(PERIOD_FIELDS):
        problems.append("semantics keys")
    elif (body["semantics"]["wind_gust"].get("meaning") not in WIND_GUST_MEANINGS
          or body["semantics"]["uv_index"].get("meaning") not in UV_INDEX_MEANINGS):
        problems.append("semantics wind_gust/uv_index meaning outside the closed vocabulary")
    window = query.day
    row_problems, row_kinds = _row_problems(body, window, retrieved_at)
    period_problems, period_kinds = _period_problems(body, window, retrieved_at)
    problems += row_problems + period_problems
    if (body["hourly"] or body["periods"]) and timewindow.section_data_kind(row_kinds | period_kinds) != source.get("data_kind"):
        problems.append("section data_kind disagrees with rows and periods")
    for field, causes in body["field_availability"].items():
        if field not in POINT_FIELDS + PERIOD_FIELDS + ("condition",):   # condition: object-valued, keyed by time
            problems.append(f"availability field {field}")
        for cause, rows in causes.items():
            if cause not in models.FIELD_CAUSES or not (rows == models.ALL_ROWS or isinstance(rows, list)):
                problems.append(f"availability cause {cause}")
    if body["status"] != expected_status(body, window):
        problems.append("status does not follow rows, periods and field_availability")
    summary = body["summary"]
    if tuple(summary) != SUMMARY_KEYS:
        problems.append("summary keys")
    for name, field in (("precipitation_total", "precipitation"), ("snowfall_total", "snowfall")):
        total = summary[name]
        if tuple(total) != TOTAL_KEYS:
            problems.append(f"{name} keys")
            continue
        if total["basis"] == "sum_of_intervals":
            within = [p[field] for p in body["periods"] if p["day_scope"] == "within_day" and p[field] is not None]
            if (total["value"] is None) != (not within) or (within and total["value"] != math.fsum(within)):
                problems.append(f"{name} is not the sum of its within_day periods")
            if total["missing_intervals"] != max(window.expected_periods - len(within), 0):
                problems.append(f"{name} missing_intervals")
        elif total["basis"] != "provider_daily_value":
            problems.append(f"{name} basis")
    if not isinstance(body["attribution"], str) or not body["attribution"]:
        problems.append("attribution")
    for system in units.UNIT_SYSTEMS:
        try:
            json.dumps(units.render_weather_body(body, system), allow_nan=False)
        except (TypeError, ValueError) as exc:
            problems.append(f"{system} rendering not JSON: {exc}")
    return problems
