"""Shared contract types, vocabularies and section skeletons for ``weather.v1``.

Audience: provider adapters (``open_meteo``, ``nws``, ``visual_crossing``), the
coordinator (``report``/``cli``) and their tests.

The agent-facing document never changes when a backend is added, removed or
replaced: adapters return canonical metric ``ProviderResult`` bodies built from the
builders here, and every provider-specific fact stays inside ``source``,
``condition.provider_code``/``provider_description`` or ``provider_kind``.

A weather body keeps two collections (plan §4.4). ``hourly`` holds point instants
inside the day with point-valued fields only; ``periods`` holds the six
period-valued fields with the provider's own ``reference_time``, its ``interval``
when known and a ``day_scope``: ``within_day`` (inside the day), ``overlaps_boundary``
(crosses a day boundary; listed, never summed) or ``provider_unspecified`` (bounds
unknown). Totals with ``basis: sum_of_intervals`` add ``within_day`` periods only,
and point and period coverage are assessed separately for the status.

Adapter signature (frozen): ``fetch(client, query) -> ProviderResult`` where ``client``
is the per-attempt ``httpx.Client`` the coordinator created and ``query`` is a
``Query``. Adapters never raise for provider failures; they return
``ProviderResult(usable=False, reason=...)``.
"""
from dataclasses import dataclass
from datetime import datetime

from .conditions import Condition
from .timewindow import (DayWindow, InvalidInput, alert_validity, check_supported, day_window, epoch,
                         event_span, local_today, local_iso, resolve_date, utc_iso, utc_now, zone)
from .units import NonFiniteAggregate, UNIT_SYSTEMS, aqi_category, finite_sum, is_finite, units_block

SCHEMA_VERSION = "weather.v1"
SEARCH_SCHEMA_VERSION = "weather.search.v1"
DEFAULT_DEADLINE = 4.0
MIN_DEADLINE = 1.0
MAX_DEADLINE = 15.0
MAX_HOURLY_ROWS = 96

SECTIONS = ("weather", "air_quality", "alerts")
WEATHER_STATUSES = ("ok", "partial", "unavailable")
ALERT_STATUSES = ("active", "none_active", "none_reported", "not_applicable", "unavailable")
TOP_STATUSES = ("ok", "partial", "failed", "invalid_input")
REASONS = ("provider_timeout", "deadline_exceeded", "rate_limited", "provider_error",
           "invalid_payload", "unclassifiable_rows", "no_data_for_date", "beyond_provider_horizon",
           "before_dataset_start", "out_of_coverage", "past_date")
STRUCTURAL_AQ_REASONS = ("before_dataset_start", "beyond_provider_horizon")
ATTEMPT_OUTCOMES = ("selected", "usable_not_selected", "failed", "pending_at_deadline", "not_started")
PARTIAL_CAUSES = ("provider_horizon", "provider_null", "unit_mismatch", "invalid_value")
STRUCTURAL_CAUSES = ("not_in_dataset", "not_applicable_past")
FIELD_CAUSES = STRUCTURAL_CAUSES + PARTIAL_CAUSES
ALL_ROWS = "all_rows"
DATA_KINDS = ("forecast", "past_model_data", "reanalysis", "observation", "mixed", "modeled")
ALERT_AUTHORITIES = ("official", "secondary_unverified", "none")
ALERT_BASES = ("country_and_point", "provider_relay", "not_requested")
NWS_AUTHORITY_COUNTRIES = frozenset({"US", "PR", "VI", "GU", "AS", "MP"})
SPATIAL_BASES = ("model_grid_cell", "station", "requested_point")
ISSUED_AT_REASONS = ("provider_does_not_report",)

WEATHER_POINT_FIELDS = ("temperature", "apparent_temperature", "relative_humidity", "dew_point",
                        "cloud_cover", "snow_depth", "visibility", "wind_speed", "wind_direction")
WEATHER_PERIOD_FIELDS = ("precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust",
                         "uv_index")
WEATHER_ROW_KEYS = ("time", "time_unix", "data_kind", "provider_kind", "condition") + WEATHER_POINT_FIELDS
WEATHER_PERIOD_KEYS = ("reference_time", "reference_time_unix", "data_kind", "provider_kind", "interval",
                       "day_scope") + WEATHER_PERIOD_FIELDS
DAY_SCOPES = ("within_day", "overlaps_boundary", "provider_unspecified")
# Closed vocabularies for the source-declared period statistics (plan §4.4): a source
# claims ``maximum``/``mean`` only where its documentation establishes that statistic.
WIND_GUST_MEANINGS = ("maximum", "provider_unspecified")
UV_INDEX_MEANINGS = ("mean", "provider_unspecified")

AIR_QUALITY_FIELDS = ("us_aqi", "pm2_5", "pm10", "ozone", "nitrogen_dioxide", "sulphur_dioxide",
                      "carbon_monoxide")
AIR_QUALITY_ROW_KEYS = ("time", "time_unix", "us_aqi", "category", "pm2_5", "pm10", "ozone",
                        "nitrogen_dioxide", "sulphur_dioxide", "carbon_monoxide")
ALERT_ITEM_KEYS = ("id", "event", "headline", "description", "instruction", "issuer", "severity",
                   "urgency", "certainty", "message_type", "language", "link", "sent", "effective",
                   "onset", "expires", "ends", "in_effect_now", "overlaps_requested_day",
                   "unavailable_fields")
ALERT_TIME_KEYS = ("sent", "effective", "onset", "expires", "ends")
WEATHER_SECTION_KEYS = ("status", "reason", "source", "semantics", "summary", "hourly", "periods",
                        "field_availability", "attempts", "attribution")
AIR_QUALITY_SECTION_KEYS = ("status", "reason", "source", "scale", "summary", "hourly",
                            "field_availability", "attempts", "attribution")
ALERTS_SECTION_KEYS = ("status", "reason", "as_of", "coverage", "source", "items", "attempts",
                       "attribution")
SECTION_KEYS = {"weather": WEATHER_SECTION_KEYS, "air_quality": AIR_QUALITY_SECTION_KEYS,
                "alerts": ALERTS_SECTION_KEYS}
AQ_SCALE_US = {"id": "us_aqi", "basis": "modeled_concentrations", "not_airnow": True,
               "can_exceed_500": True, "averaging": "pollutant-specific trailing windows"}
SUM_OF_INTERVALS = "sum_of_intervals"
PROVIDER_DAILY_VALUE = "provider_daily_value"


# ---------------------------------------------------------------- queries

@dataclass(frozen=True)
class Query:
    """One validated ``get`` request. ``now`` is the UTC instant that fixed local today."""
    latitude: float
    longitude: float
    timezone: str
    day: DayWindow
    units: str
    country: str | None
    deadline: float
    now: datetime

    def request_block(self) -> dict:
        return {"latitude": self.latitude, "longitude": self.longitude, "timezone": self.timezone,
                "country": self.country, "units": self.units}


@dataclass(frozen=True)
class SearchQuery:
    text: str
    country: str | None


def _finite(value) -> bool:
    return is_finite(value)


def parse_country(value) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or len(value) != 2 or not value.isascii() or not value.isalpha():
        raise InvalidInput("Country must be a two-letter ISO 3166-1 code, such as US.")
    return value.upper()


def parse_query(*, latitude, longitude, timezone, date, units="metric", country=None,
                deadline=DEFAULT_DEADLINE, now=None) -> Query:
    """Validate ``get`` inputs and resolve the local day; raises InvalidInput, no network."""
    if not _finite(latitude) or not -90 <= latitude <= 90 or not _finite(longitude) or not -180 <= longitude <= 180:
        raise InvalidInput("Latitude must be -90..90 and longitude -180..180.")
    if units not in UNIT_SYSTEMS:
        raise InvalidInput("Units must be metric or imperial.")
    if not _finite(deadline) or not MIN_DEADLINE <= deadline <= MAX_DEADLINE:
        raise InvalidInput(f"Deadline must be between {MIN_DEADLINE:g} and {MAX_DEADLINE:g} seconds.")
    country = parse_country(country)
    if now is None:
        now = utc_now()
    elif not isinstance(now, datetime) or now.tzinfo is None:
        raise ValueError("now must be an aware datetime")
    tz = zone(timezone)
    today = local_today(now, tz)
    local_date = resolve_date(date, today)
    check_supported(local_date, today)
    window = day_window(local_date, timezone, now=now)
    return Query(float(latitude), float(longitude), timezone, window, units, country, float(deadline), now)


def parse_search(text, country=None) -> SearchQuery:
    if not isinstance(text, str) or any(ord(c) < 32 for c in text) or not 2 <= len(text.strip()) <= 200:
        raise InvalidInput("Use a place name or postal code of 2 to 200 characters.")
    return SearchQuery(text.strip(), parse_country(country))


# ---------------------------------------------------------------- results

@dataclass(frozen=True)
class ProviderResult:
    """What one adapter attempt produced.

    ``usable`` results carry a canonical ``body`` built with the builders below and
    no ``reason``; unusable ones carry a ``reason`` from ``REASONS`` and may keep a
    short diagnostic ``detail`` that is never serialized into the document.
    """
    provider: str
    usable: bool
    reason: str | None = None
    body: dict | None = None
    detail: str | None = None

    def __post_init__(self):
        if not isinstance(self.provider, str) or not self.provider:
            raise ValueError("provider must be a non-empty string")
        if self.usable:
            if self.reason is not None or not isinstance(self.body, dict):
                raise ValueError("a usable result has a body and no reason")
        elif self.reason not in REASONS:
            raise ValueError(f"unknown reason {self.reason!r}")

    @classmethod
    def success(cls, provider, body) -> "ProviderResult":
        return cls(provider, True, None, body)

    @classmethod
    def failure(cls, provider, reason, detail=None) -> "ProviderResult":
        return cls(provider, False, reason, None, detail)


@dataclass(frozen=True)
class Attempt:
    """One row of a section's ``attempts`` list; keys are always the same four."""
    provider: str
    outcome: str
    elapsed_ms: int | None = None
    reason: str | None = None

    def __post_init__(self):
        if self.outcome not in ATTEMPT_OUTCOMES:
            raise ValueError(f"unknown outcome {self.outcome!r}")
        if self.outcome == "failed" and self.reason not in REASONS:
            raise ValueError("a failed attempt names its reason")
        if self.outcome != "failed" and self.reason is not None:
            raise ValueError("only failed attempts carry a reason")

    def as_dict(self) -> dict:
        return {"provider": self.provider, "outcome": self.outcome, "elapsed_ms": self.elapsed_ms,
                "reason": self.reason}


class Availability:
    """Per-field holes: ``{field: {cause: [row times] | "all_rows"}}``.

    Fields are the numeric point and period fields plus the object-valued point field
    ``condition`` (plan §4.5), whose holes are keyed by point ``time`` like any other
    point field's; the row's condition object itself is never null.
    """

    def __init__(self):
        self._fields = {}

    def hole(self, field: str, cause: str, row_time: datetime) -> None:
        if cause not in FIELD_CAUSES:
            raise ValueError(f"unknown cause {cause!r}")
        rows = self._fields.setdefault(field, {}).setdefault(cause, [])
        if rows == ALL_ROWS:
            return
        rows.append(row_time)

    def structural(self, field: str, cause: str) -> None:
        if cause not in STRUCTURAL_CAUSES:
            raise ValueError(f"{cause!r} is not a structural cause")
        self._fields.setdefault(field, {})[cause] = ALL_ROWS

    def causes(self, field: str) -> dict:
        return dict(self._fields.get(field, {}))

    def partial(self) -> bool:
        return any(cause in PARTIAL_CAUSES for causes in self._fields.values() for cause in causes)

    def as_dict(self) -> dict:
        return {field: {cause: (rows if rows == ALL_ROWS else list(rows)) for cause, rows in causes.items()}
                for field, causes in self._fields.items()}


# ---------------------------------------------------------------- rows and blocks

def interval_block(start: datetime, end: datetime) -> dict:
    return {"start": start, "end": end}


def _entry_kind(data_kind: str) -> None:
    if data_kind not in DATA_KINDS or data_kind in ("mixed", "modeled"):
        raise ValueError(f"data_kind {data_kind!r} is not a row kind")


def weather_row(time: datetime, *, data_kind: str, provider_kind=None,
                condition: Condition | None = None, **fields) -> dict:
    """A canonical metric point row with every key present (missing fields are None).

    Rows carry point-valued fields only; period-valued fields belong in
    ``weather_period`` and are rejected here.
    """
    _entry_kind(data_kind)
    unknown = set(fields) - set(WEATHER_POINT_FIELDS)
    if unknown:
        raise ValueError(f"not point fields: {sorted(unknown)}")
    row = {"time": time, "time_unix": int(time.timestamp()), "data_kind": data_kind,
           "provider_kind": provider_kind,
           "condition": (condition or Condition("unknown", (), None, None, None)).as_dict()}
    for field in WEATHER_POINT_FIELDS:
        row[field] = fields.get(field)
    return row


def weather_period(reference_time: datetime, *, data_kind: str, day_scope: str, interval: dict | None = None,
                   provider_kind=None, **fields) -> dict:
    """A canonical metric period with the fixed keys of plan §4.4.

    ``reference_time`` is the provider's own reporting instant, never a shifted label.
    ``interval`` is ``{start, end}`` when the provider documents its bounds (then
    ``day_scope`` is ``within_day`` or ``overlaps_boundary``) and None otherwise
    (``provider_unspecified``). Only period-valued fields are accepted.
    """
    _entry_kind(data_kind)
    if day_scope not in DAY_SCOPES:
        raise ValueError(f"unknown day_scope {day_scope!r}")
    if (interval is None) != (day_scope == "provider_unspecified"):
        raise ValueError("a period has an interval exactly when its bounds are known")
    if interval is not None and not epoch(interval["start"]) < epoch(interval["end"]):
        raise ValueError("a period interval must end after it starts")
    unknown = set(fields) - set(WEATHER_PERIOD_FIELDS)
    if unknown:
        raise ValueError(f"not period fields: {sorted(unknown)}")
    period = {"reference_time": reference_time, "reference_time_unix": int(reference_time.timestamp()),
              "data_kind": data_kind, "provider_kind": provider_kind, "interval": interval, "day_scope": day_scope}
    for field in WEATHER_PERIOD_FIELDS:
        period[field] = fields.get(field)
    return period


def air_quality_row(time: datetime, *, us_aqi=None, **pollutants) -> dict:
    unknown = set(pollutants) - set(AIR_QUALITY_FIELDS[1:])
    if unknown:
        raise ValueError(f"unknown air-quality fields {sorted(unknown)}")
    row = {"time": time, "time_unix": int(time.timestamp()), "us_aqi": us_aqi,
           "category": aqi_category(us_aqi)}
    for field in AIR_QUALITY_FIELDS[1:]:
        row[field] = pollutants.get(field)
    return row


def spatial_block(basis: str, latitude, longitude, elevation_m=None) -> dict:
    if basis not in SPATIAL_BASES:
        raise ValueError(f"unknown spatial basis {basis!r}")
    return {"basis": basis, "latitude": latitude, "longitude": longitude, "elevation_m": elevation_m}


def source_block(provider: str, product: str, *, data_kind: str, retrieved_at: datetime,
                 spatial: dict, issued_at: datetime | None = None,
                 issued_at_reason: str | None = "provider_does_not_report") -> dict:
    """Provenance for a weather or air-quality section."""
    if data_kind not in DATA_KINDS:
        raise ValueError(f"unknown data_kind {data_kind!r}")
    if issued_at is not None:
        issued_at_reason = None
    return {"provider": provider, "product": product, "data_kind": data_kind,
            "retrieved_at": utc_iso(retrieved_at),
            "issued_at": None if issued_at is None else utc_iso(issued_at),
            "issued_at_reason": issued_at_reason, "spatial": spatial}


def alerts_source_block(provider: str, product: str, *, retrieved_at: datetime,
                        issued_at: datetime | None = None) -> dict:
    return {"provider": provider, "product": product, "retrieved_at": utc_iso(retrieved_at),
            "issued_at": None if issued_at is None else local_iso(issued_at)}


def semantics_block(*, interval: str, probability_threshold: str, probability_basis: str,
                    gust_meaning: str, uv_meaning: str) -> dict:
    """One source's period meanings: accumulation interval, probability definition and statistics.

    ``period_fields`` names the fields that live in ``periods`` rather than ``hourly``.
    The amount meanings are fixed by the canonical units; ``gust_meaning`` and
    ``uv_meaning`` are the source's own claims about ``wind_gust`` and ``uv_index``,
    required without a default and limited to ``WIND_GUST_MEANINGS`` /
    ``UV_INDEX_MEANINGS`` (plan §4.4). A source declares ``maximum`` / ``mean`` only
    when its documentation establishes that statistic and ``provider_unspecified``
    otherwise, which says the aggregation is not established, not that the value is
    never a maximum or a mean. Unknown aggregation is structural uncertainty: the
    reported values stay as given, with no hole and no ``partial``.
    """
    if gust_meaning not in WIND_GUST_MEANINGS:
        raise ValueError(f"unknown wind_gust meaning {gust_meaning!r}")
    if uv_meaning not in UV_INDEX_MEANINGS:
        raise ValueError(f"unknown uv_index meaning {uv_meaning!r}")
    return {"period_fields": list(WEATHER_PERIOD_FIELDS),
            "precipitation": {"meaning": "liquid_equivalent_total", "interval": interval},
            "snowfall": {"meaning": "new_snow_depth", "interval": interval},
            "precipitation_probability": {"threshold": probability_threshold, "interval": interval,
                                          "basis": probability_basis},
            "wind_gust": {"meaning": gust_meaning, "interval": interval},
            "uv_index": {"meaning": uv_meaning, "interval": interval}}


def coverage_block(authority: str, provider: str | None, basis: str | None) -> dict:
    if authority not in ALERT_AUTHORITIES or (basis is not None and basis not in ALERT_BASES):
        raise ValueError("unknown alert coverage vocabulary")
    return {"authority": authority, "provider": provider, "basis": basis}


# ---------------------------------------------------------------- summaries and status

def _within_day(periods) -> list:
    return [period for period in periods if period.get("day_scope") == "within_day"]


def _contiguous(intervals) -> bool:
    ordered = sorted(intervals, key=lambda interval: epoch(interval["start"]))
    return all(epoch(earlier["end"]) == epoch(later["start"]) for earlier, later in zip(ordered, ordered[1:]))


def accumulation_total(periods, field: str, window: DayWindow) -> dict:
    """Sum ``field`` over the ``within_day`` periods that carry a value.

    Pass the body's public periods: boundary periods are listed but never summed,
    and nothing is prorated. ``value`` is None (never 0) when no within-day period has
    a value; ``missing_intervals`` counts the day's expected within-day periods
    (``window.expected_periods``) that have none; ``start``/``end`` describe the
    contributing span; ``covers_full_local_day`` needs exact day boundaries,
    contiguity and nothing missing, so it is never true in a fractional-offset zone.
    Raises ``NonFiniteAggregate`` when the sum is not a finite number.
    """
    day_start, day_end = epoch(window.start), epoch(window.end)
    present = [period for period in _within_day(periods) if period.get(field) is not None]
    missing = max(window.expected_periods - len(present), 0)
    if not present:
        return {"value": None, "start": None, "end": None, "covers_full_local_day": False,
                "basis": SUM_OF_INTERVALS, "missing_intervals": missing}
    value = finite_sum(period[field] for period in present)
    if value is None:
        raise NonFiniteAggregate(f"{field} total is not a finite number")
    intervals = [period["interval"] for period in present]
    start = min((interval["start"] for interval in intervals), key=epoch)
    end = max((interval["end"] for interval in intervals), key=epoch)
    covers = epoch(start) == day_start and epoch(end) == day_end and missing == 0 and _contiguous(intervals)
    return {"value": value, "start": start, "end": end, "covers_full_local_day": covers,
            "basis": SUM_OF_INTERVALS, "missing_intervals": missing}


def provider_daily_total(value, window: DayWindow) -> dict:
    """A provider's own daily total, reported for the whole local day without intervals.

    It keeps the provider's stated full-day coverage and establishes nothing about
    the listed periods.
    """
    return {"value": value, "start": window.start, "end": window.end,
            "covers_full_local_day": value is not None, "basis": PROVIDER_DAILY_VALUE,
            "missing_intervals": None}


def temperature_extremes(rows) -> dict:
    temperatures = [row["temperature"] for row in rows if row.get("temperature") is not None]
    return {"temperature_min": min(temperatures) if temperatures else None,
            "temperature_max": max(temperatures) if temperatures else None}


def probability_max(periods, window: DayWindow):
    """Maximum chance of precipitation over the public ``within_day`` periods.

    Periods with unknown bounds count when their ``reference_time`` falls inside the
    day, under the explicit unspecified-interval semantics; boundary periods never
    count. None when no counted period has a probability.
    """
    values = []
    for period in periods:
        value = period.get("precipitation_probability")
        if value is None:
            continue
        scope = period.get("day_scope")
        if scope == "within_day" or (scope == "provider_unspecified" and window.contains(period["reference_time"])):
            values.append(value)
    return max(values) if values else None


def weather_summary(rows, periods, *, window: DayWindow, precipitation_total: dict, snowfall_total: dict) -> dict:
    return {**temperature_extremes(rows), "precipitation_probability_max": probability_max(periods, window),
            "precipitation_total": precipitation_total, "snowfall_total": snowfall_total}


def air_quality_summary(rows) -> dict:
    """Peak index and its category; both follow the presented integer (``units.aqi_integer``)."""
    values = [row["us_aqi"] for row in rows if row.get("us_aqi") is not None]
    peak = max(values) if values else None
    return {"us_aqi_max": peak, "category_at_max": aqi_category(peak)}


def has_usable_rows(rows, field: str) -> bool:
    """Usability: at least one in-window row with a non-null value for the key field."""
    return any(row.get(field) is not None for row in rows)


def section_status(expected_rows: int, rows, availability: Availability) -> str:
    """``ok`` or ``partial`` for a usable point-only section (never ``unavailable``)."""
    return "partial" if len(rows) < expected_rows or availability.partial() else "ok"


def weather_status(window: DayWindow, rows, periods, availability: Availability) -> str:
    """``ok`` or ``partial`` for a usable weather body, assessing points and periods separately.

    Points: fewer rows than ``expected_hours``. Periods with known bounds: fewer
    ``within_day`` periods than ``expected_periods`` (a complete point series never
    conceals a missing closing period). Periods with unknown bounds: fewer provider
    reference instants inside the day than ``expected_hours``; the within-day count
    is not applied, so unknown bounds alone never make a section partial. Any
    partial-cause hole in either collection also makes it ``partial``; structural
    absences and listed boundary periods do not.
    """
    if len(rows) < window.expected_hours or availability.partial():
        return "partial"
    periods = list(periods)
    if any(period.get("day_scope") == "provider_unspecified" for period in periods):
        listed = sum(1 for period in periods if window.contains(period["reference_time"]))
        return "partial" if listed < window.expected_hours else "ok"
    return "partial" if len(_within_day(periods)) < window.expected_periods else "ok"


# ---------------------------------------------------------------- section bodies

def weather_body(window: DayWindow, *, source: dict, semantics: dict, hourly: list, periods: list,
                 availability: Availability, attribution: str, summary: dict) -> dict:
    """A usable weather body; the coordinator adds ``attempts`` to make a section."""
    return {"status": weather_status(window, hourly, periods, availability), "reason": None,
            "source": source, "semantics": semantics, "summary": summary, "hourly": list(hourly),
            "periods": list(periods), "field_availability": availability.as_dict(), "attribution": attribution}


def air_quality_body(window: DayWindow, *, source: dict, hourly: list, availability: Availability,
                     attribution: str, summary: dict, scale: dict = AQ_SCALE_US) -> dict:
    return {"status": section_status(window.expected_hours, hourly, availability), "reason": None,
            "source": source, "scale": dict(scale), "summary": summary, "hourly": list(hourly),
            "field_availability": availability.as_dict(), "attribution": attribution}


def alerts_body(*, status: str, as_of: datetime, coverage: dict, source: dict | None, items: list,
                attribution: str | None, reason: str | None = None) -> dict:
    """An alerts body for any determinate status (``active`` .. ``not_applicable``)."""
    if status not in ALERT_STATUSES or status == "unavailable":
        raise ValueError(f"alerts_body takes a determinate status, not {status!r}")
    if reason is not None and reason not in REASONS:
        raise ValueError(f"unknown reason {reason!r}")
    return {"status": status, "reason": reason, "as_of": utc_iso(as_of), "coverage": coverage,
            "source": source, "items": list(items), "attribution": attribution}


def unavailable_body(kind: str, reason: str, *, as_of: datetime | None = None) -> dict:
    """The ``unavailable`` skeleton for a section: every key present, nothing invented."""
    if reason not in REASONS:
        raise ValueError(f"unknown reason {reason!r}")
    if kind == "weather":
        return {"status": "unavailable", "reason": reason, "source": None, "semantics": None,
                "summary": None, "hourly": [], "periods": [], "field_availability": {}, "attribution": None}
    if kind == "air_quality":
        return {"status": "unavailable", "reason": reason, "source": None, "scale": None,
                "summary": None, "hourly": [], "field_availability": {}, "attribution": None}
    if kind == "alerts":
        if as_of is None:
            raise ValueError("alerts need as_of")
        return {"status": "unavailable", "reason": reason, "as_of": utc_iso(as_of),
                "coverage": coverage_block("none", None, None), "source": None, "items": [],
                "attribution": None}
    raise ValueError(f"unknown section {kind!r}")


def section_from_body(kind: str, body: dict, attempts) -> dict:
    """Order a body's keys as the schema lists them and insert ``attempts``."""
    rows = [attempt.as_dict() if isinstance(attempt, Attempt) else dict(attempt) for attempt in attempts]
    section = {}
    for key in SECTION_KEYS[kind]:
        section[key] = rows if key == "attempts" else body[key]
    return section


def alert_item(*, as_of: datetime, window: DayWindow, unavailable_fields: dict | None = None,
               **fields) -> dict:
    """One alert item with every key, rendered times and the frozen validity flags.

    Time fields are aware datetimes or None. ``unavailable_fields`` names provider
    fields the adapter could not supply (``{"issuer": "provider_field_absent"}``); a
    contradictory span adds ``validity: contradictory``.
    """
    unknown = set(fields) - set(ALERT_ITEM_KEYS)
    if unknown or {"in_effect_now", "overlaps_requested_day", "unavailable_fields"} & set(fields):
        raise ValueError("alert_item takes only provider fields")
    times = {key: fields.get(key) for key in ALERT_TIME_KEYS}
    for key, value in times.items():
        if value is not None and (not isinstance(value, datetime) or value.tzinfo is None):
            raise ValueError(f"{key} must be an aware datetime or None")
    start, end = event_span(onset=times["onset"], effective=times["effective"], sent=times["sent"],
                            ends=times["ends"], expires=times["expires"])
    validity = alert_validity(start, end, as_of=as_of, window=window)
    missing = dict(unavailable_fields or {})
    if validity["contradictory"]:
        missing["validity"] = "contradictory"
    item = {}
    for key in ALERT_ITEM_KEYS:
        if key in ALERT_TIME_KEYS:
            item[key] = None if times[key] is None else local_iso(times[key])
        elif key == "in_effect_now":
            item[key] = validity["in_effect_now"]
        elif key == "overlaps_requested_day":
            item[key] = validity["overlaps_requested_day"]
        elif key == "unavailable_fields":
            item[key] = missing
        else:
            item[key] = fields.get(key)
    return item


# ---------------------------------------------------------------- document

def top_status(weather_status: str, air_quality_status: str, air_quality_reason, alerts_status: str) -> str:
    if weather_status == "unavailable":
        return "failed"
    aq_fine = air_quality_status == "ok" or (
        air_quality_status == "unavailable" and air_quality_reason in STRUCTURAL_AQ_REASONS)
    if weather_status == "ok" and aq_fine and alerts_status != "unavailable":
        return "ok"
    return "partial"


def exit_code(weather_status: str) -> int:
    """0 for a usable weather section, 1 when it is unavailable."""
    return 1 if weather_status == "unavailable" else 0


def document_skeleton(query: Query) -> dict:
    """Top-level keys in schema order; the coordinator fills status and sections."""
    return {"schema_version": SCHEMA_VERSION, "status": None, "request": query.request_block(),
            "day": query.day.as_dict(), "units": units_block(query.units), "weather": None,
            "air_quality": None, "alerts": None}


def invalid_input_document(message: str) -> dict:
    return {"schema_version": SCHEMA_VERSION, "status": "invalid_input", "message": message}
