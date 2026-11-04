"""Open-Meteo adapters: place search, one local day of hourly weather, and hourly air quality.

Audience: the coordinator (``report``) and this module's tests.

Every adapter follows the frozen signature ``fetch(client, query) -> ProviderResult``:
``client`` is the per-attempt ``httpx.Client`` the coordinator built with
``transport.make_client(remaining_budget)``, and its timeout is the budget this module
spends on its single request (it is never reset to the full query deadline). Provider
failures become ``ProviderResult.failure``; nothing here raises for them.

Weather routing by requested local date (plan §5.1): dates through 2021-12-31 use the
archive host (ERA5 reanalysis, ``reanalysis``); 2022-01-01 through local today-91 the
historical-forecast host (``past_model_data``); local today-90 onward the forecast host,
which serves the recent past, today and the next 15 days. Every host is asked in GMT
with ``timeformat=unixtime`` so each row instant is the exact model valid time, even in
half-hour and quarter-hour zones. The request spans the UTC dates from ``day.start``
to the first whole-hour endpoint at or after ``day.end`` (the next UTC date when that
endpoint falls on it), so the closing period and a fractional zone's closing straddler
are fetched. The forecast host rejects ``end_date`` after UTC today+15 and the
air-quality host after UTC today+6, so those ends are clamped and a late-horizon day
west of UTC comes back ``partial`` rather than failing.

Points and periods (plan §4.4): every fetched endpoint ``T`` inside the day is a point
row with the instant-valued fields; every fetched ``T`` whose preceding-hour period
``[T - 3600 s, T]`` overlaps the day is a period with the six period-valued fields
(Open-Meteo documents them as preceding-hour probability, sums, maximum and mean),
``day_scope`` ``within_day`` or ``overlaps_boundary``. Periods are selected by overlap
independently of the point filter: the closing period ending at ``day.end``, a
fractional zone's boundary straddlers and a dataset-edge period whose starting point
is absent are all listed; a missing intervening point never stretches a period, and
nothing is resampled, prorated or interpolated.

Per-field availability: a column whose unit label is ``undefined`` and whose values are
all null is not in that dataset (archive visibility, UV index and probability) and is
structural; a column with a known unit but null values is a ``provider_null`` hole,
except on a future day past the last row with a usable key value, where the holes are
``provider_horizon``. Point holes are keyed by ``time`` and period holes by
``reference_time``. ``condition`` is an object-valued point field with the same
accounting (plan §4.5), settled in this order: a dataset without a ``weather_code``
column (omitted, or ``undefined`` and all null) is structural ``not_in_dataset``; a
present column under a missing or non-``wmo code`` label is ``unit_mismatch`` at every
point, null cells included, with the raw value kept and no scheme claimed; under the
verified label a null cell is ``provider_null`` (``provider_horizon`` in the future-day
tail) and a bool, string, non-integral or non-finite cell ``invalid_value``, while an
unlisted integral code is an unmapped ``unknown`` with no hole. The condition object
itself is never null. Chance of precipitation is never reported for a period that has
ended: past days do not request it, and an elapsed period is ``not_applicable_past``.
Arithmetic is contained: a non-finite scaled value or ``rain + showers`` is an
``invalid_value`` hole; a non-finite total fails the attempt with ``invalid_payload``.
Air quality is Open-Meteo's modeled US AQI with pollutant concentrations in µg/m³; no
other index is requested or rescaled.
"""
from dataclasses import dataclass
from datetime import date, timedelta
import time
import unicodedata

import httpx

from . import models
from .conditions import UNKNOWN, raw_text, unknown, wmo_cell
from .timewindow import (EARLIEST_DATE, UTC, classify_model_row, closing_endpoint, epoch, instant_from_epoch,
                         local_today, probability_applies, section_data_kind, utc_iso, utc_now)
from .transport import get_json
from .units import INVALID_VALUE, NonFiniteAggregate, coerce_number, finite_add, to_canonical

PROVIDER = "open-meteo"
GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
HISTORICAL_FORECAST_URL = "https://historical-forecast-api.open-meteo.com/v1/forecast"
ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"

ARCHIVE_LAST_DATE = date(2021, 12, 31)        # plan §5.1 and U11: earlier dates use the archive
HISTORICAL_FORECAST_MIN_AGE_DAYS = 91         # local today-91 and older use the historical-forecast host
FORECAST_FUTURE_DAYS = 15                     # forecast host: end_date <= UTC today+15 (live: 400 beyond)
AIR_QUALITY_FIRST_DATE = date(2013, 1, 1)     # air-quality host: start_date >= 2013-01-01
AIR_QUALITY_FUTURE_DAYS = 6                   # air-quality host: end_date <= UTC today+6 (live: 400 beyond)
SEARCH_COUNT = 10
UNDEFINED_UNIT = "undefined"

WEATHER_ATTRIBUTION = "Weather data by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0"
AIR_QUALITY_ATTRIBUTION = ("Air quality by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0, "
                           "using CAMS (Copernicus Atmosphere Monitoring Service) data")
SEARCH_ATTRIBUTION = ("Location search by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0; "
                      "place data from GeoNames (https://www.geonames.org/)")
# Open-Meteo documents every period field as a preceding-hour statistic: probability of
# more than 0.1 mm from the ensemble, sums, the gust maximum and the UV mean. Both
# statistics are declared here explicitly; the builder has no default for them.
SEMANTICS = {"interval": "preceding_hour", "probability_threshold": ">0.1 mm", "probability_basis": "ensemble",
             "gust_meaning": "maximum", "uv_meaning": "mean"}

# Canonical weather field -> Open-Meteo hourly variable. ``rain`` is the sum of the
# ``rain`` and ``showers`` columns (plan §4.3) and ``condition`` comes from ``weather_code``.
WEATHER_COLUMNS = {
    "temperature": "temperature_2m", "apparent_temperature": "apparent_temperature",
    "relative_humidity": "relative_humidity_2m", "dew_point": "dew_point_2m", "cloud_cover": "cloud_cover",
    "precipitation_probability": "precipitation_probability", "precipitation": "precipitation",
    "snowfall": "snowfall", "snow_depth": "snow_depth", "visibility": "visibility",
    "wind_speed": "wind_speed_10m", "wind_gust": "wind_gusts_10m", "wind_direction": "wind_direction_10m",
    "uv_index": "uv_index"}
RAIN_COLUMN, SHOWERS_COLUMN, CONDITION_COLUMN = "rain", "showers", "weather_code"
CONDITION_UNIT = "wmo code"                   # the only label under which a cell is read as a WMO code
TEMPERATURE_COLUMN, TEMPERATURE_UNIT = "temperature_2m", "°C"
METRIC_PARAMS = {"temperature_unit": "celsius", "wind_speed_unit": "kmh", "precipitation_unit": "mm"}

AIR_QUALITY_COLUMNS = ("us_aqi",) + tuple(models.AIR_QUALITY_FIELDS[1:])
US_AQI_UNIT = "USAQI"
# Open-Meteo labels pollutants with GREEK SMALL LETTER MU; the contract uses MICRO SIGN.
# NFKC folds both to the same string, so the comparison is glyph-insensitive.
POLLUTANT_UNIT = unicodedata.normalize("NFKC", "µg/m³")

SEARCH_CANDIDATE_KEYS = ("id", "name", "admin1", "admin2", "country", "country_code", "latitude",
                         "longitude", "elevation_m", "timezone", "feature_code", "population", "postcodes")


# ---------------------------------------------------------------- shared helpers

def budget_from_client(client, fallback: float) -> float:
    """The per-attempt budget: the smallest timeout the coordinator set on the client."""
    timeout = getattr(client, "timeout", None)
    if not isinstance(timeout, httpx.Timeout):
        return fallback
    values = [v for v in (timeout.connect, timeout.read, timeout.write, timeout.pool) if v is not None]
    return min(values) if values else fallback


def _failure(reason, detail=None) -> models.ProviderResult:
    return models.ProviderResult.failure(PROVIDER, reason, detail)


def _transport_failure(result) -> models.ProviderResult:
    detail = result.detail
    if isinstance(result.body, dict) and isinstance(result.body.get("reason"), str):
        detail = f"{detail}: {result.body['reason'][:200]}"
    return _failure(result.reason, detail)


def _finite(value):
    number, cause = coerce_number(value)
    return number if cause is None else None


def _utc_date(instant) -> date:
    return instant.astimezone(UTC).date()


@dataclass(frozen=True)
class _Hourly:
    """A validated Open-Meteo hourly payload: UTC instants plus the raw columns and unit labels."""
    instants: list
    columns: dict
    units: dict
    latitude: float | None
    longitude: float | None
    elevation: float | None


def _parse_hourly(payload, key_column: str, key_unit: str):
    """``(_Hourly, None)`` or ``(None, detail)`` applying the attempt-level rejections of plan §2.7."""
    if not isinstance(payload, dict):
        return None, "payload is not an object"
    if payload.get("error"):
        reason = payload.get("reason")
        return None, f"provider error flag: {reason[:200] if isinstance(reason, str) else reason!r}"
    hourly, units = payload.get("hourly"), payload.get("hourly_units")
    if not isinstance(hourly, dict) or not isinstance(units, dict):
        return None, "hourly or hourly_units missing"
    times = hourly.get("time")
    if not isinstance(times, list) or not times:
        return None, "hourly.time missing or empty"
    if len(times) > models.MAX_HOURLY_ROWS:
        return None, f"{len(times)} hourly rows exceed {models.MAX_HOURLY_ROWS}"
    instants, previous = [], None
    for stamp in times:
        instant = instant_from_epoch(stamp)
        if instant is None or (previous is not None and epoch(instant) <= previous):
            return None, "hourly.time is not strictly increasing integer unixtime"
        instants.append(instant)
        previous = epoch(instant)
    columns = {}
    for name, values in hourly.items():
        if name == "time":
            continue
        if not isinstance(values, list) or len(values) != len(times):
            return None, f"column {name} does not match hourly.time"
        columns[name] = values
    if key_column not in columns:
        return None, f"column {key_column} missing"
    if units.get(key_column) != key_unit:
        return None, f"column {key_column} unit {units.get(key_column)!r} is not {key_unit!r}"
    return _Hourly(instants, columns, units, _finite(payload.get("latitude")), _finite(payload.get("longitude")),
                   _finite(payload.get("elevation"))), None


def _column_mode(hourly: _Hourly, name: str):
    """``("values", unit)`` for a column to read per row, ``("absent", None)`` when the dataset lacks it."""
    values = hourly.columns.get(name)
    if values is None:
        return "absent", None
    unit = hourly.units.get(name)
    if unit == UNDEFINED_UNIT and all(value is None for value in values):
        return "absent", None
    return "values", unit


def _horizon_start(hourly: _Hourly, key_column: str, future: bool) -> int:
    """Index of the first row beyond the provider's horizon (``len`` when there is none).

    On a future day the rows after the last non-null key value are beyond the model
    run's reach; their nulls are ``provider_horizon`` rather than ``provider_null``.
    """
    if not future:
        return len(hourly.instants)
    values = hourly.columns[key_column]
    last = max((i for i, value in enumerate(values) if value is not None), default=-1)
    return last + 1


# ---------------------------------------------------------------- weather

@dataclass(frozen=True)
class WeatherRoute:
    """Which Open-Meteo host serves a requested day, and the UTC date span to ask for."""
    url: str
    product: str
    past_kind: str
    start_date: date
    end_date: date
    request_probability: bool


def weather_route(query: models.Query) -> WeatherRoute:
    """Route per plan §5.1; the span reaches the first whole-hour endpoint at or after ``day.end``."""
    window = query.day
    today = local_today(query.now, window.tz)
    utc_today = _utc_date(query.now)
    start_date, end_date = _utc_date(window.start), _utc_date(closing_endpoint(window.end))
    request_probability = window.relation != "past"
    if window.local_date <= ARCHIVE_LAST_DATE:
        return WeatherRoute(ARCHIVE_URL, "archive", "reanalysis", max(start_date, EARLIEST_DATE), end_date,
                            request_probability)
    if window.local_date <= today - timedelta(days=HISTORICAL_FORECAST_MIN_AGE_DAYS):
        return WeatherRoute(HISTORICAL_FORECAST_URL, "historical-forecast", "past_model_data", start_date,
                            end_date, request_probability)
    return WeatherRoute(FORECAST_URL, "forecast", "past_model_data", start_date,
                        min(end_date, utc_today + timedelta(days=FORECAST_FUTURE_DAYS)), request_probability)


def weather_params(query: models.Query, route: WeatherRoute) -> dict:
    columns = [column for field, column in WEATHER_COLUMNS.items()
               if route.request_probability or field != "precipitation_probability"]
    columns += [RAIN_COLUMN, SHOWERS_COLUMN, CONDITION_COLUMN]
    return {"latitude": query.latitude, "longitude": query.longitude, "timezone": "GMT",
            "timeformat": "unixtime", "start_date": route.start_date.isoformat(),
            "end_date": route.end_date.isoformat(), "hourly": ",".join(columns), **METRIC_PARAMS}


def _weather_value(hourly: _Hourly, mode, field: str, column: str, index: int):
    """``(canonical value, cause)`` for one cell; ``cause`` is None when the value is present."""
    kind, unit = mode
    if kind == "absent":
        return None, "not_in_dataset"
    return to_canonical(field, hourly.columns[column][index], unit)


def _rain_value(hourly: _Hourly, rain_mode, showers_mode, index: int):
    """``rain`` is liquid rain plus showers; a dataset without a showers column reports rain alone.

    A sum that is not a finite number is an ``invalid_value`` hole, never an exception.
    """
    value, cause = _weather_value(hourly, rain_mode, "rain", RAIN_COLUMN, index)
    if cause or showers_mode[0] == "absent":
        return value, cause
    showers, cause = _weather_value(hourly, showers_mode, "rain", SHOWERS_COLUMN, index)
    if cause:
        return None, cause
    total = finite_add(value, showers)
    return (total, None) if total is not None else (None, INVALID_VALUE)


class _Columns:
    """The column modes of one payload and the structural absences they imply."""

    def __init__(self, hourly: _Hourly, route: WeatherRoute, availability: models.Availability):
        self.modes = {field: _column_mode(hourly, column) for field, column in WEATHER_COLUMNS.items()}
        self.rain_mode, self.showers_mode = _column_mode(hourly, RAIN_COLUMN), _column_mode(hourly, SHOWERS_COLUMN)
        self.condition_mode = _column_mode(hourly, CONDITION_COLUMN)
        self.request_probability = route.request_probability
        if self.condition_mode[0] == "absent":
            availability.structural("condition", "not_in_dataset")
        if not route.request_probability:
            availability.structural("precipitation_probability", "not_applicable_past")
        for field, mode in self.modes.items():
            if mode[0] == "absent" and (field != "precipitation_probability" or route.request_probability):
                availability.structural(field, "not_in_dataset")
        if self.rain_mode[0] == "absent":
            availability.structural("rain", "not_in_dataset")

    def condition(self, hourly: _Hourly, index: int):
        """``(Condition, cause)`` for the row's ``weather_code`` cell (plan §4.5).

        Structural absence is settled first: a dataset without the column gives the bare
        unknown condition and no hole. Then the unit label: WMO is claimed only when the
        label is verified, so under a missing or other label every cell, null or not, is
        ``unit_mismatch`` with the raw value kept and no scheme. Under ``wmo code`` the
        cell itself is validated by ``conditions.wmo_cell``.
        """
        kind, unit = self.condition_mode
        if kind == "absent":
            return UNKNOWN, None
        value = hourly.columns[CONDITION_COLUMN][index]
        if unit != CONDITION_UNIT:
            return unknown(None, raw_text(value)), "unit_mismatch"
        return wmo_cell(value)

    def values(self, hourly: _Hourly, fields, index: int, *, period_end=None, retrieved_at=None):
        """``(values, holes)`` for the named fields at row ``index``.

        ``period_end`` and ``retrieved_at`` apply the elapsed-period rule to the chance
        of precipitation: a period that has ended carries none (``not_applicable_past``).
        """
        values, holes = {}, []
        for field in fields:
            if field == "rain":
                value, cause = _rain_value(hourly, self.rain_mode, self.showers_mode, index)
            elif field == "precipitation_probability":
                if not self.request_probability:
                    values[field] = None
                    continue
                if not probability_applies(period_end, retrieved_at):
                    values[field] = None
                    holes.append((field, "not_applicable_past"))
                    continue
                value, cause = _weather_value(hourly, self.modes[field], field, WEATHER_COLUMNS[field], index)
            else:
                value, cause = _weather_value(hourly, self.modes[field], field, WEATHER_COLUMNS[field], index)
            values[field] = value
            if cause and cause != "not_in_dataset":
                holes.append((field, cause))
        return values, holes


def _weather_rows(query: models.Query, route: WeatherRoute, hourly: _Hourly, retrieved_at):
    """Canonical point rows and periods for the requested day.

    Returns ``(rows, periods, availability)``. A fetched endpoint ``T`` inside the day
    yields a point row; a fetched ``T`` whose period ``[T - 3600 s, T]`` overlaps the
    day yields a period (``within_day`` or ``overlaps_boundary``). Point holes are
    keyed by ``time`` and period holes by ``reference_time``; on a future day, nulls
    at or past the horizon index are ``provider_horizon`` in both collections.
    """
    window = query.day
    availability = models.Availability()
    columns = _Columns(hourly, route, availability)
    horizon = _horizon_start(hourly, TEMPERATURE_COLUMN, window.relation == "future")
    rows, periods = [], []
    for index, instant in enumerate(hourly.instants):
        inside = window.contains(instant)
        start = instant - timedelta(hours=1)
        scope = window.period_scope(start, instant)
        if not inside and scope is None:
            continue
        local = window.localize(instant)
        kind = classify_model_row(instant, retrieved_at, window.relation, route.past_kind)
        holes = []
        if inside:
            condition, cause = columns.condition(hourly, index)
            values, point_holes = columns.values(hourly, models.WEATHER_POINT_FIELDS, index)
            rows.append(models.weather_row(local, data_kind=kind, condition=condition, **values))
            if cause:
                holes.append(("condition", cause))
            holes.extend(point_holes)
        if scope is not None:
            values, period_holes = columns.values(hourly, models.WEATHER_PERIOD_FIELDS, index,
                                                  period_end=instant, retrieved_at=retrieved_at)
            periods.append(models.weather_period(
                local, data_kind=kind, day_scope=scope,
                interval=models.interval_block(window.localize(start), local), **values))
            holes.extend(period_holes)
        for field, cause in holes:
            if cause == "provider_null" and index >= horizon:
                cause = "provider_horizon"
            availability.hole(field, cause, local)
    return rows, periods, availability


def weather(client, query: models.Query, *, clock=time.monotonic, now=utc_now) -> models.ProviderResult:
    """Fetch one local day of hourly weather from the host that serves the requested date."""
    route = weather_route(query)
    if route.start_date > route.end_date:
        return _failure("beyond_provider_horizon", "requested day starts after the provider horizon")
    result = get_json(client, route.url, params=weather_params(query, route),
                      budget_seconds=budget_from_client(client, query.deadline), clock=clock, now=now)
    if not result.ok:
        return _transport_failure(result)
    hourly, problem = _parse_hourly(result.body, TEMPERATURE_COLUMN, TEMPERATURE_UNIT)
    if hourly is None:
        return _failure("invalid_payload", problem)
    window = query.day
    rows, periods, availability = _weather_rows(query, route, hourly, result.retrieved_at)
    if not models.has_usable_rows(rows, "temperature"):
        return _failure("beyond_provider_horizon" if window.relation == "future" else "no_data_for_date",
                        f"{len(rows)} rows in the local day, none with a temperature")
    kinds = [row["data_kind"] for row in rows] + [period["data_kind"] for period in periods]
    source = models.source_block(
        PROVIDER, route.product, data_kind=section_data_kind(kinds), retrieved_at=result.retrieved_at,
        spatial=models.spatial_block("model_grid_cell", hourly.latitude, hourly.longitude, hourly.elevation))
    try:
        summary = models.weather_summary(
            rows, periods, window=window,
            precipitation_total=models.accumulation_total(periods, "precipitation", window),
            snowfall_total=models.accumulation_total(periods, "snowfall", window))
    except NonFiniteAggregate as exc:
        return _failure("invalid_payload", str(exc))
    body = models.weather_body(window, source=source, semantics=models.semantics_block(**SEMANTICS),
                               hourly=rows, periods=periods, availability=availability,
                               attribution=WEATHER_ATTRIBUTION, summary=summary)
    return models.ProviderResult.success(PROVIDER, body)


# ---------------------------------------------------------------- air quality

@dataclass(frozen=True)
class AirQualityRoute:
    """The UTC date span for the air-quality host, or the structural reason not to ask."""
    start_date: date | None
    end_date: date | None
    reason: str | None


def air_quality_route(query: models.Query) -> AirQualityRoute:
    """Plan §5.2: ask only for 2013-01-01 <= D <= local today+6; the span is ``[day.start, day.end)``."""
    window = query.day
    today = local_today(query.now, window.tz)
    if window.local_date < AIR_QUALITY_FIRST_DATE:
        return AirQualityRoute(None, None, "before_dataset_start")
    if window.local_date > today + timedelta(days=AIR_QUALITY_FUTURE_DAYS):
        return AirQualityRoute(None, None, "beyond_provider_horizon")
    start_date = max(_utc_date(window.start), AIR_QUALITY_FIRST_DATE)
    end_date = min(_utc_date(window.end - timedelta(seconds=1)),
                   _utc_date(query.now) + timedelta(days=AIR_QUALITY_FUTURE_DAYS))
    if start_date > end_date:
        return AirQualityRoute(None, None, "beyond_provider_horizon")
    return AirQualityRoute(start_date, end_date, None)


def air_quality_params(query: models.Query, route: AirQualityRoute) -> dict:
    return {"latitude": query.latitude, "longitude": query.longitude, "timezone": "GMT",
            "timeformat": "unixtime", "start_date": route.start_date.isoformat(),
            "end_date": route.end_date.isoformat(), "hourly": ",".join(AIR_QUALITY_COLUMNS)}


def _pollutant_unit_ok(unit) -> bool:
    return isinstance(unit, str) and unicodedata.normalize("NFKC", unit) == POLLUTANT_UNIT


def _air_quality_rows(query: models.Query, hourly: _Hourly):
    window = query.day
    availability = models.Availability()
    modes = {field: _column_mode(hourly, field) for field in AIR_QUALITY_COLUMNS}
    for field, mode in modes.items():
        if mode[0] == "absent":
            availability.structural(field, "not_in_dataset")
    horizon = _horizon_start(hourly, "us_aqi", window.relation == "future")
    rows = []
    for index, instant in enumerate(hourly.instants):
        if not window.contains(instant):
            continue
        values, holes = {}, []
        for field, (kind, unit) in modes.items():
            if kind == "absent":
                values[field] = None
                continue
            if field != "us_aqi" and not _pollutant_unit_ok(unit):
                values[field], cause = None, "unit_mismatch"
            else:
                values[field], cause = coerce_number(hourly.columns[field][index])
            if cause:
                holes.append((field, cause))
        local = window.localize(instant)
        rows.append(models.air_quality_row(local, **values))
        for field, cause in holes:
            if cause == "provider_null" and index >= horizon:
                cause = "provider_horizon"
            availability.hole(field, cause, local)
    return rows, availability


def air_quality(client, query: models.Query, *, clock=time.monotonic, now=utc_now) -> models.ProviderResult:
    """Fetch one local day of modeled US AQI and pollutant concentrations."""
    route = air_quality_route(query)
    if route.reason:
        return _failure(route.reason, "outside the air-quality date range; no request made")
    result = get_json(client, AIR_QUALITY_URL, params=air_quality_params(query, route),
                      budget_seconds=budget_from_client(client, query.deadline), clock=clock, now=now)
    if not result.ok:
        return _transport_failure(result)
    hourly, problem = _parse_hourly(result.body, "us_aqi", US_AQI_UNIT)
    if hourly is None:
        return _failure("invalid_payload", problem)
    window = query.day
    rows, availability = _air_quality_rows(query, hourly)
    if not models.has_usable_rows(rows, "us_aqi"):
        return _failure("beyond_provider_horizon" if window.relation == "future" else "no_data_for_date",
                        f"{len(rows)} rows in the local day, none with us_aqi")
    source = models.source_block(
        PROVIDER, "air-quality", data_kind="modeled", retrieved_at=result.retrieved_at,
        spatial=models.spatial_block("model_grid_cell", hourly.latitude, hourly.longitude))
    body = models.air_quality_body(window, source=source, hourly=rows, availability=availability,
                                   attribution=AIR_QUALITY_ATTRIBUTION, summary=models.air_quality_summary(rows))
    return models.ProviderResult.success(PROVIDER, body)


# ---------------------------------------------------------------- search

def search_params(query: models.SearchQuery) -> dict:
    params = {"name": query.text, "count": SEARCH_COUNT, "language": "en", "format": "json"}
    if query.country:
        params["countryCode"] = query.country
    return params


def _candidate(raw):
    """One ``weather.search.v1`` candidate, or None when the entry cannot seed a ``get`` request."""
    if not isinstance(raw, dict):
        return None
    latitude, longitude = _finite(raw.get("latitude")), _finite(raw.get("longitude"))
    name, tz_name = raw.get("name"), raw.get("timezone")
    if latitude is None or longitude is None or not isinstance(name, str) or not isinstance(tz_name, str):
        return None
    postcodes = raw.get("postcodes")
    text = {key: raw.get(key) if isinstance(raw.get(key), str) else None
            for key in ("admin1", "admin2", "country", "country_code", "feature_code")}
    identifier = raw.get("id")
    population = raw.get("population")
    return {"id": identifier if isinstance(identifier, int) and not isinstance(identifier, bool) else None,
            "name": name, **{k: text[k] for k in ("admin1", "admin2", "country", "country_code")},
            "latitude": latitude, "longitude": longitude, "elevation_m": _finite(raw.get("elevation")),
            "timezone": tz_name, "feature_code": text["feature_code"],
            "population": population if isinstance(population, int) and not isinstance(population, bool) else None,
            "postcodes": [p for p in postcodes if isinstance(p, str)] if isinstance(postcodes, list) else []}


def search(client, query: models.SearchQuery, *, clock=time.monotonic, now=utc_now) -> models.ProviderResult:
    """Place candidates for a name or postal code; never selects one.

    The usable body is the ``weather.search.v1`` document: ``schema_version``,
    ``status`` (``ok`` or ``no_results``), ``query``, ``candidates`` (each with every key
    in ``SEARCH_CANDIDATE_KEYS``), ``retrieved_at`` and ``attribution``.
    """
    result = get_json(client, GEOCODING_URL, params=search_params(query),
                      budget_seconds=budget_from_client(client, models.DEFAULT_DEADLINE), clock=clock, now=now)
    if not result.ok:
        return _transport_failure(result)
    payload = result.body
    if not isinstance(payload, dict) or payload.get("error"):
        return _failure("invalid_payload", "payload is not a result object")
    results = payload.get("results", [])
    if not isinstance(results, list):
        return _failure("invalid_payload", "results is not a list")
    candidates = [_candidate(raw) for raw in results]
    if any(candidate is None for candidate in candidates):
        return _failure("invalid_payload", "a result lacks name, coordinates or timezone")
    body = {"schema_version": models.SEARCH_SCHEMA_VERSION, "status": "ok" if candidates else "no_results",
            "query": {"text": query.text, "country": query.country}, "candidates": candidates,
            "retrieved_at": utc_iso(result.retrieved_at), "attribution": SEARCH_ATTRIBUTION}
    return models.ProviderResult.success(PROVIDER, body)
