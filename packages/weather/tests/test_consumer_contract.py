"""Consumer contract oracle for ``weather.v1``: the agent-facing document, typed by hand.

Audience: anyone changing a backend, the coordinator or the renderer, and reviewers of
such a change. This module is a *consumer*: it reads the JSON document exactly as
``bin/weather`` emits it and checks it against literal expectations written here from
the agreed contract (plan §3, §4, §5.3, §7.1). Nothing below derives an expectation
from a production constant, builder or shared test helper, and the static test at the
end pins that: the only production names used are the entry points and the canonical
builders that fixture construction needs (a replacement adapter builds its body the
way a real one would).

Three kinds of backend drive the same oracle: the real Open-Meteo, NWS and Visual
Crossing adapters fed provider-shaped synthetic payloads over fake hosts, a separately
implemented replacement backend (``OracleWeatherBackend``), and chains with a backend
removed or failing. Every payload is synthetic; passing proves the contract holds for
these shapes, not that a live provider behaves this way.

The S5 semantic oracle (plan §4.4 period statistics, §4.5 conditions) adds literal cases
for the four condition provenance states and the per-source statistics through the real
adapters and the coordinator, an object-level availability rule for ``condition`` (holes
keyed by point ``time``, inspected separately from the numeric null-equivalence check),
a per-source statistics check, and document-mutation tests that show which of the agreed
mutations the generic rules reject and which only a literal case can pin.
"""
import ast
from datetime import date, datetime, time, timedelta, timezone
import io
import json
import math
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import httpx

from packages.weather import cli, conditions, models, nws, open_meteo, report, transport, visual_crossing

UTC = timezone.utc
REAL_MAKE_CLIENT = transport.make_client   # captured before any test patches the name
NOW = datetime(2026, 11, 4, 5, 40, 12, tzinfo=UTC)          # Cambridge 00:40 EST, Tokyo 14:40 JST
LATER = datetime(2026, 11, 4, 15, 40, 12, tzinfo=UTC)       # Cambridge 10:40 EST, same local day
CAMBRIDGE = (42.3751, -71.1056, "America/New_York", "US")
KOLKATA = (22.5726, 88.3639, "Asia/Kolkata", "IN")
TOKYO = (35.6762, 139.6503, "Asia/Tokyo", "JP")

# ---------------------------------------------------------------- the literal contract
# Plan §4.1 / §4.4 (points and periods), §4.2 (vocabularies), §4.3 (units), §5.3 (alerts).

SCHEMA_VERSION = "weather.v1"
SEARCH_SCHEMA_VERSION = "weather.search.v1"
TOP_KEYS = ("schema_version", "status", "request", "day", "units", "weather", "air_quality", "alerts")
INVALID_INPUT_KEYS = ("schema_version", "status", "message")
REQUEST_KEYS = ("latitude", "longitude", "timezone", "country", "units")
DAY_KEYS = ("local_date", "relation", "start", "end", "expected_hours")
RELATIONS = ("past", "today", "future")
UNIT_SYSTEMS = ("metric", "imperial")
UNITS = {
    "metric": {"temperature": "°C", "wind_speed": "km/h", "precipitation": "mm", "snowfall": "cm",
               "snow_depth": "cm", "visibility": "km", "percent_fields": "%", "wind_direction": "degrees",
               "pollutants": "µg/m³", "us_aqi": "index"},
    "imperial": {"temperature": "°F", "wind_speed": "mph", "precipitation": "in", "snowfall": "in",
                 "snow_depth": "in", "visibility": "mi", "percent_fields": "%", "wind_direction": "degrees",
                 "pollutants": "µg/m³", "us_aqi": "index"}}
# Output precision per field and unit system (plan §4.3 rounding once at serialization).
DECIMALS = {
    "metric": {"precipitation": 1, "rain": 1, "snowfall": 1, "snow_depth": 1, "visibility": 1, "wind_speed": 1,
               "wind_gust": 1, "temperature": 1, "apparent_temperature": 1, "dew_point": 1, "uv_index": 1},
    "imperial": {"precipitation": 2, "rain": 2, "snowfall": 2, "snow_depth": 2, "visibility": 1, "wind_speed": 1,
                 "wind_gust": 1, "temperature": 1, "apparent_temperature": 1, "dew_point": 1, "uv_index": 1}}
TOP_STATUSES = ("ok", "partial", "failed")
SECTION_STATUSES = ("ok", "partial", "unavailable")
ALERT_STATUSES = ("active", "none_active", "none_reported", "not_applicable", "unavailable")
REASONS = ("provider_timeout", "deadline_exceeded", "rate_limited", "provider_error", "invalid_payload",
           "unclassifiable_rows", "no_data_for_date", "beyond_provider_horizon", "before_dataset_start",
           "out_of_coverage", "past_date")
STRUCTURAL_AQ_REASONS = ("before_dataset_start", "beyond_provider_horizon")
OUTCOMES = ("selected", "usable_not_selected", "failed", "pending_at_deadline", "not_started")
ATTEMPT_KEYS = ("provider", "outcome", "elapsed_ms", "reason")
WEATHER_KEYS = ("status", "reason", "source", "semantics", "summary", "hourly", "periods", "field_availability",
                "attempts", "attribution")
AIR_QUALITY_KEYS = ("status", "reason", "source", "scale", "summary", "hourly", "field_availability", "attempts",
                    "attribution")
ALERTS_KEYS = ("status", "reason", "as_of", "coverage", "source", "items", "attempts", "attribution")
SOURCE_KEYS = ("provider", "product", "data_kind", "retrieved_at", "issued_at", "issued_at_reason", "spatial")
SPATIAL_KEYS = ("basis", "latitude", "longitude", "elevation_m")
SPATIAL_BASES = ("model_grid_cell", "station", "requested_point")
ISSUED_AT_REASON = "provider_does_not_report"
ENTRY_DATA_KINDS = ("forecast", "past_model_data", "reanalysis", "observation")
SECTION_DATA_KINDS = ENTRY_DATA_KINDS + ("mixed",)
SEMANTICS_KEYS = ("period_fields", "precipitation", "snowfall", "precipitation_probability", "wind_gust", "uv_index")
SEMANTICS_MEANINGS = {"precipitation": ("liquid_equivalent_total",), "snowfall": ("new_snow_depth",),
                      "wind_gust": ("maximum", "provider_unspecified"), "uv_index": ("mean", "provider_unspecified")}
SUMMARY_KEYS = ("temperature_min", "temperature_max", "precipitation_probability_max", "precipitation_total",
                "snowfall_total")
TOTAL_KEYS = ("value", "start", "end", "covers_full_local_day", "basis", "missing_intervals")
TOTAL_BASES = ("sum_of_intervals", "provider_daily_value")
POINT_FIELDS = ("temperature", "apparent_temperature", "relative_humidity", "dew_point", "cloud_cover",
                "snow_depth", "visibility", "wind_speed", "wind_direction")
PERIOD_FIELDS = ("precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index")
ROW_KEYS = ("time", "time_unix", "data_kind", "provider_kind", "condition") + POINT_FIELDS
PERIOD_KEYS = ("reference_time", "reference_time_unix", "data_kind", "provider_kind", "interval",
               "day_scope") + PERIOD_FIELDS
INTEGER_FIELDS = ("relative_humidity", "cloud_cover", "wind_direction", "precipitation_probability")
DAY_SCOPES = ("within_day", "overlaps_boundary", "provider_unspecified")
CONDITION_KEYS = ("category", "details", "label", "scheme", "provider_code", "provider_description")
CATEGORIES = ("clear", "partly_cloudy", "overcast", "fog", "haze_smoke_dust", "drizzle", "rain", "freezing_rain",
              "rain_snow_mix", "snow", "hail", "thunderstorm", "unknown")
SCHEMES = ("wmo", "visualcrossing_type")
CAUSES = ("not_in_dataset", "not_applicable_past", "provider_horizon", "provider_null", "unit_mismatch",
          "invalid_value")
PARTIAL_CAUSES = ("provider_horizon", "provider_null", "unit_mismatch", "invalid_value")
ALL_ROWS = "all_rows"
AQ_SCALE = {"id": "us_aqi", "basis": "modeled_concentrations", "not_airnow": True, "can_exceed_500": True,
            "averaging": "pollutant-specific trailing windows"}
AQ_SUMMARY_KEYS = ("us_aqi_max", "category_at_max")
AQ_ROW_KEYS = ("time", "time_unix", "us_aqi", "category", "pm2_5", "pm10", "ozone", "nitrogen_dioxide",
               "sulphur_dioxide", "carbon_monoxide")
POLLUTANTS = AQ_ROW_KEYS[4:]
# (category, inclusive upper bound of the presented integer); above 300 stays hazardous, no ceiling.
AQI_BANDS = (("good", 50), ("moderate", 100), ("unhealthy_for_sensitive_groups", 150), ("unhealthy", 200),
             ("very_unhealthy", 300))
COVERAGE_KEYS = ("authority", "provider", "basis")
AUTHORITIES = ("official", "secondary_unverified", "none")
BASES = ("country_and_point", "provider_relay", "not_requested")
ALERT_SOURCE_KEYS = ("provider", "product", "retrieved_at", "issued_at")
ALERT_ITEM_KEYS = ("id", "event", "headline", "description", "instruction", "issuer", "severity", "urgency",
                   "certainty", "message_type", "language", "link", "sent", "effective", "onset", "expires", "ends",
                   "in_effect_now", "overlaps_requested_day", "unavailable_fields")
ALERT_PROVIDER_FIELDS = ALERT_ITEM_KEYS[:17]
ALERT_TIME_KEYS = ("sent", "effective", "onset", "expires", "ends")
UNAVAILABLE_FIELD_CAUSES = ("provider_field_absent", "provider_null", "invalid_value")
RELAY_NULL_FIELDS = ("instruction", "issuer", "severity", "urgency", "certainty", "message_type", "sent",
                     "effective", "expires")
NWS_AUTHORITY_COUNTRIES = ("US", "PR", "VI", "GU", "AS", "MP")
SEARCH_KEYS = ("schema_version", "status", "query", "candidates", "retrieved_at", "attribution")
SEARCH_UNAVAILABLE_KEYS = ("schema_version", "status", "reason", "query", "candidates", "retrieved_at",
                           "attribution")
CANDIDATE_KEYS = ("id", "name", "admin1", "admin2", "country", "country_code", "latitude", "longitude",
                  "elevation_m", "timezone", "feature_code", "population", "postcodes")

# ---------------------------------------------------------------- hand-converted expectations
# One Open-Meteo-shaped payload value per column (provider labels as the live host sends them) and
# the same facts in canonical metric units for the replacement backend. Values are chosen so every
# imperial conversion of plan §4.3 is exact by hand: 10 °C = 50 °F, 0 °C = 32 °F, −40 is itself,
# 16 093.44 m = 16.09344 km = 10 mi, 2.54 cm = 1 in, 25.4 mm = 1 in.
OM_UNITS = {"temperature_2m": "°C", "apparent_temperature": "°C", "relative_humidity_2m": "%", "dew_point_2m": "°C",
            "cloud_cover": "%", "precipitation_probability": "%", "precipitation": "mm", "rain": "mm", "showers": "mm",
            "snowfall": "cm", "snow_depth": "m", "visibility": "m", "wind_speed_10m": "km/h", "wind_gusts_10m": "km/h",
            "wind_direction_10m": "°", "uv_index": "", "weather_code": "wmo code"}
OM_VALUES = {"temperature_2m": 10.0, "apparent_temperature": -40.0, "relative_humidity_2m": 61, "dew_point_2m": 0.0,
             "cloud_cover": 42, "precipitation_probability": 20, "precipitation": 2.54, "rain": 1.27, "showers": 1.27,
             "snowfall": 2.54, "snow_depth": 0.0254, "visibility": 16093.44, "wind_speed_10m": 16.09344,
             "wind_gusts_10m": 32.18688, "wind_direction_10m": 218, "uv_index": 2.1, "weather_code": 2}
OM_GRID = {"latitude": 42.372787, "longitude": -71.09674, "elevation": 12.0}
# Open-Meteo labels pollutants with GREEK SMALL LETTER MU (U+03BC); the document uses MICRO SIGN.
OM_AQ_UNITS = {"us_aqi": "USAQI", **{p: "μg/m³" for p in POLLUTANTS}}
OM_AQ_VALUES = {"us_aqi": 52, "pm2_5": 10.4, "pm10": 14.2, "ozone": 61.0, "nitrogen_dioxide": 9.3,
                "sulphur_dioxide": 1.2, "carbon_monoxide": 188.0}
CANONICAL_POINT = {"temperature": 10.0, "apparent_temperature": -40.0, "relative_humidity": 61, "dew_point": 0.0,
                   "cloud_cover": 42, "snow_depth": 2.54, "visibility": 16.09344, "wind_speed": 16.09344,
                   "wind_direction": 218}
CANONICAL_PERIOD = {"precipitation_probability": 20, "precipitation": 2.54, "rain": 2.54, "snowfall": 2.54,
                    "wind_gust": 32.18688, "uv_index": 2.1}
RENDERED_POINT = {
    "metric": {"temperature": 10.0, "apparent_temperature": -40.0, "relative_humidity": 61, "dew_point": 0.0,
               "cloud_cover": 42, "snow_depth": 2.5, "visibility": 16.1, "wind_speed": 16.1, "wind_direction": 218},
    "imperial": {"temperature": 50.0, "apparent_temperature": -40.0, "relative_humidity": 61, "dew_point": 32.0,
                 "cloud_cover": 42, "snow_depth": 1.0, "visibility": 10.0, "wind_speed": 10.0, "wind_direction": 218}}
RENDERED_PERIOD = {
    "metric": {"precipitation_probability": 20, "precipitation": 2.5, "rain": 2.5, "snowfall": 2.5, "wind_gust": 32.2,
               "uv_index": 2.1},
    "imperial": {"precipitation_probability": 20, "precipitation": 0.1, "rain": 0.1, "snowfall": 1.0, "wind_gust": 20.0,
                 "uv_index": 2.1}}
RENDERED_DAY_TOTAL = {"metric": {"precipitation": 61.0, "snowfall": 61.0},        # 24 × 2.54
                      "imperial": {"precipitation": 2.4, "snowfall": 24.0}}
CONDITION_WMO_2 = {"category": "partly_cloudy", "details": [], "label": "Partly cloudy", "scheme": "wmo",
                   "provider_code": "2", "provider_description": None}
# Plan §4.5, typed by hand: a condition is an object, never null. Inside a hole it carries no derived
# category, label or details; only the missing causes imply a null ``provider_code``, and a null
# ``provider_code`` always has an explained absence (one-directional provenance). ``not_applicable_past``
# is a probability cause and never applies to a condition; the structural absence is the bare unknown.
CONDITION_MISSING_CAUSES = ("provider_null", "provider_horizon")
CONDITION_UNVERIFIED_CAUSES = ("unit_mismatch", "invalid_value")
CONDITION_HOLE_CAUSES = CONDITION_MISSING_CAUSES + CONDITION_UNVERIFIED_CAUSES
BARE_UNKNOWN = {"category": "unknown", "details": [], "label": None, "scheme": None, "provider_code": None,
                "provider_description": None}
# Plan §4.4: the period statistics each real source documents. Open-Meteo documents the preceding-hour
# gust maximum and UV mean; Visual Crossing establishes neither hourly statistic. A source outside this
# table (a replacement) declares its own claim within SEMANTICS_MEANINGS and the document carries it.
SOURCE_STATISTICS = {"open-meteo": {"wind_gust": "maximum", "uv_index": "mean"},
                     "visual-crossing": {"wind_gust": "provider_unspecified", "uv_index": "provider_unspecified"}}
HUGE_CODE = 10 ** 400                     # an integral code the bounded JSON parser admits (401 digits)
LONG_VC_ID = "type_1" + "0" * 4300       # 4301 digits: one more than the interpreter's default str→int limit


# ---------------------------------------------------------------- fake hosts

class ByteStream(httpx.SyncByteStream):
    """A response body delivered through ``iter_raw`` in chunks, as a network response is."""

    def __init__(self, data: bytes, chunk_size: int = 4096):
        self.chunks = [data[i:i + chunk_size] for i in range(0, len(data), chunk_size)]

    def __iter__(self):
        yield from self.chunks

    def close(self):
        pass


def stream_json(payload, status=200, headers=None) -> httpx.Response:
    return httpx.Response(status, stream=ByteStream(json.dumps(payload).encode()),
                          headers={"content-type": "application/json", **(headers or {})})


def failure_response(status: int) -> httpx.Response:
    return stream_json({"error": True, "reason": f"synthetic HTTP {status}"}, status)


class OpenMeteoHost:
    """Synthetic Open-Meteo hourly host shared by the forecast, historical, archive and air-quality URLs.

    One row per UTC hour of the request's own ``start_date..end_date``; ``values`` maps a
    column to a constant or ``f(epoch_seconds)``; ``undefined`` columns come back with the
    unit ``undefined`` and all-null values (archive datasets); ``null_from`` nulls every
    column at and after that epoch; ``drop`` removes whole rows; ``omit`` leaves requested
    columns out of the response entirely; ``unlabelled`` sends a column's values without an
    entry in ``hourly_units``.
    """

    def __init__(self, *, values=None, units=None, undefined=(), null_from=None, drop=(), status=200, omit=(),
                 unlabelled=()):
        self.values = {**OM_VALUES, **OM_AQ_VALUES, **(values or {})}
        self.units = {**OM_UNITS, **OM_AQ_UNITS, **(units or {})}
        self.undefined, self.null_from, self.drop, self.status = set(undefined), null_from, set(drop), status
        self.omit, self.unlabelled = set(omit), set(unlabelled)

    def __call__(self, request):
        if self.status != 200:
            return failure_response(self.status)
        return stream_json(self.payload(request.url.params))

    def payload(self, params) -> dict:
        start, end = date.fromisoformat(params["start_date"]), date.fromisoformat(params["end_date"])
        first = int(datetime.combine(start, time.min, tzinfo=UTC).timestamp())
        stamps = [first + 3600 * i for i in range(((end - start).days + 1) * 24) if first + 3600 * i not in self.drop]
        payload = {**OM_GRID, "generationtime_ms": 0.5, "utc_offset_seconds": 0, "timezone": "GMT",
                   "timezone_abbreviation": "GMT", "hourly_units": {"time": "unixtime"}, "hourly": {"time": stamps}}
        for column in params["hourly"].split(","):
            if column in self.omit:
                continue
            if column in self.undefined:
                payload["hourly_units"][column], payload["hourly"][column] = "undefined", [None] * len(stamps)
                continue
            if column not in self.unlabelled:
                payload["hourly_units"][column] = self.units[column]
            value = self.values[column]
            payload["hourly"][column] = [
                None if self.null_from is not None and stamp >= self.null_from else value(stamp) if callable(value) else value
                for stamp in stamps]
        return payload


class SearchHost:
    def __init__(self, status=200):
        self.status = status

    def __call__(self, request):
        if self.status != 200:
            return failure_response(self.status)
        if request.url.params.get("name") != "Cambridge":
            return stream_json({"generationtime_ms": 0.4})
        return stream_json({"results": [{
            "id": 4931972, "name": "Cambridge", "latitude": 42.3751, "longitude": -71.10561, "elevation": 12.0,
            "feature_code": "PPL", "country_code": "US", "admin1": "Massachusetts", "admin2": "Middlesex County",
            "timezone": "America/New_York", "population": 118403, "postcodes": ["02138", "02139"],
            "country": "United States"}], "generationtime_ms": 0.4})


NWS_PROPERTIES = {
    "id": "urn:oid:oracle.1", "event": "Flood Warning", "headline": "Flood Warning until further notice",
    "description": "Oracle description.", "instruction": "Oracle instruction.", "senderName": "NWS Boston MA",
    "severity": "Moderate", "urgency": "Expected", "certainty": "Likely", "status": "Actual", "messageType": "Update",
    "language": "en-US", "sent": "2026-01-01T00:00:00-05:00", "effective": "2026-01-01T00:00:00-05:00",
    "onset": "2026-01-01T00:30:00-05:00", "expires": "2099-01-01T00:00:00-05:00", "ends": "2099-01-01T00:00:00-05:00"}
NWS_LINK = "https://api.weather.gov/alerts/urn:oid:oracle.1"
NWS_UPDATED = "2026-11-04T05:32:11+00:00"


class NwsHost:
    """``empty``, ``items``, ``out_of_bounds`` (the documented problem body), ``bad_request`` or an HTTP ``error``."""

    def __init__(self, kind="empty"):
        self.kind = kind

    def __call__(self, request):
        if self.kind == "error":
            return failure_response(503)
        if self.kind == "bad_request":
            return stream_json({"title": "Bad Request", "detail": "something else"}, 400)
        if self.kind == "out_of_bounds":
            return stream_json({"correlationId": "oracle", "title": "Invalid Parameter",
                                "type": "https://api.weather.gov/problems/InvalidParameter", "status": 400,
                                "detail": 'Parameter "point" is invalid: Point is out of bounds',
                                "instance": "https://api.weather.gov/requests/oracle"}, 400,
                               {"content-type": "application/problem+json"})
        features = []
        if self.kind == "items":
            features = [{"type": "Feature", "id": NWS_LINK, "geometry": None, "properties": dict(NWS_PROPERTIES)}]
        return stream_json({"type": "FeatureCollection", "updated": NWS_UPDATED, "features": features},
                           headers={"content-type": "application/geo+json"})


VC_ALERT = {"id": "oracle-vc-1", "event": "Allerta Verde", "headline": "Nessun Avviso",
            "description": "Nessun avviso in corso.", "language": "it", "link": "https://example.invalid/alert/1",
            "onsetEpoch": 1793750400, "endsEpoch": 1893456000}  # 2026-11-04T00:00Z .. 2030-01-01T00:00Z


def vc_hour(instant: datetime, local_label: str, source: str, **overrides) -> dict:
    row = {"datetime": local_label, "datetimeEpoch": int(instant.timestamp()), "temp": 12.5, "feelslike": 11.0,
           "humidity": 70.0, "dew": 7.1, "cloudcover": 55.0, "precip": 0.3, "precipprob": 40.0, "snow": 0.0,
           "snowdepth": 0.0, "visibility": 15.0, "windspeed": 14.4, "windgust": 25.2, "winddir": 210.0,
           "uvindex": 2.0, "conditions": "type_43", "source": source}
    row.update(overrides)
    return row


def vc_compact_hour(local_label: str) -> dict:
    """The observed compact shape: no ``datetimeEpoch`` and no ``source``."""
    return {"datetime": local_label, "temp": 12.5, "feelslike": 11.0, "humidity": 70.0, "precip": 0.0,
            "precipprob": 0.0, "snowdepth": 0.0, "windgust": 20.0, "windspeed": 10.0, "winddir": 100.0,
            "visibility": 10.0, "cloudcover": 50.0, "conditions": "type_42"}


def vc_timeline(query, hours, *, day_precip=3.6, day_snow=0.0, day_source="comb") -> dict:
    """A single-day timeline response for the query's local date."""
    return {"queryCost": 1, "latitude": round(query.latitude, 4), "longitude": round(query.longitude, 4),
            "resolvedAddress": f"{query.latitude},{query.longitude}", "address": f"{query.latitude},{query.longitude}",
            "timezone": query.timezone, "days": [{
                "datetime": query.day.local_date.isoformat(), "datetimeEpoch": int(query.day.start.timestamp()),
                "precip": day_precip, "snow": day_snow, "source": day_source, "hours": hours}]}


def day_hour_instants(query) -> list:
    """Every whole UTC hour inside the query's local day, as aware local datetimes."""
    start, end = query.day.start.timestamp(), query.day.end.timestamp()
    first = math.ceil(start / 3600) * 3600
    return [datetime.fromtimestamp(t, UTC).astimezone(query.day.tz) for t in range(first, int(end), 3600)]


def vc_full_day(query, *, source_for=lambda local: "fcst", conditions_for=lambda local: "type_43", **kwargs) -> dict:
    hours = [vc_hour(local, local.strftime("%H:%M:%S"), source_for(local), conditions=conditions_for(local))
             for local in day_hour_instants(query)]
    return vc_timeline(query, hours, **kwargs)


def vc_custom_day(query, *, conditions_at=None, drop_at=None, **hour_values) -> dict:
    """A ``fcst`` day whose hour rows take ``hour_values``; keyed by local hour, ``conditions_at`` sets a
    row's ``conditions`` value (None for a JSON null) and ``drop_at`` names keys removed from that row."""
    hours = []
    for local in day_hour_instants(query):
        row = vc_hour(local, local.strftime("%H:%M:%S"), "fcst", **hour_values)
        if conditions_at and local.hour in conditions_at:
            row["conditions"] = conditions_at[local.hour]
        for key in (drop_at or {}).get(local.hour, ()):
            del row[key]
        hours.append(row)
    return vc_timeline(query, hours)


class VisualCrossingHost:
    """``weather`` answers the timeline request; ``alerts`` is the alerts list, or None for a response without the key."""

    def __init__(self, weather=None, alerts=(), status=200):
        self.weather, self.alerts, self.status = weather, alerts, status

    def __call__(self, request):
        if self.status != 200:
            return failure_response(self.status)
        if request.url.params.get("include") == "alerts":
            body = {"queryCost": 1, "days": [{"datetime": request.url.path.rsplit("/", 1)[-1]}]}
            if self.alerts is not None:
                body["alerts"] = list(self.alerts)
            return stream_json(body)
        if self.weather is None:
            return failure_response(500)
        return stream_json(self.weather(request) if callable(self.weather) else self.weather)


class Network:
    """The fixed provider hosts behind one ``httpx.MockTransport``; every request is logged."""
    WEATHER_HOSTS = ("api.open-meteo.com", "historical-forecast-api.open-meteo.com", "archive-api.open-meteo.com")

    def __init__(self, *, weather=None, air_quality=None, nws=None, vc=None, search=None):
        weather = weather or OpenMeteoHost()
        self.hosts = {host: weather for host in self.WEATHER_HOSTS}
        self.hosts["air-quality-api.open-meteo.com"] = air_quality or OpenMeteoHost()
        self.hosts["api.weather.gov"] = nws or NwsHost("empty")
        self.hosts["weather.visualcrossing.com"] = vc or VisualCrossingHost()
        self.hosts["geocoding-api.open-meteo.com"] = search or SearchHost()
        self.requests = []

    def __call__(self, request):
        self.requests.append(request)
        responder = self.hosts.get(request.url.host)
        return responder(request) if responder else failure_response(500)

    def make_client(self, timeout_seconds=None, **_):
        return REAL_MAKE_CLIENT(timeout_seconds, transport=httpx.MockTransport(self))

    def contacted(self) -> list:
        return sorted({request.url.host for request in self.requests})

    def calls(self, host: str) -> int:
        return sum(1 for request in self.requests if request.url.host == host)


# ---------------------------------------------------------------- running the tool

def _reject_constant(name):
    raise AssertionError(f"non-finite JSON constant {name} in the document")


def emitted(document) -> dict:
    """The document as a consumer receives it: serialized exactly as the CLI writes it, then parsed strictly."""
    return json.loads(json.dumps(document, ensure_ascii=False, allow_nan=False), parse_constant=_reject_constant)


def run_cli(argv, network: Network):
    """``(exit code, document)`` from the real ``cli.main`` with the provider hosts replaced by ``network``."""
    output = io.StringIO()
    with patch.object(transport, "make_client", network.make_client), patch("sys.stdout", output):
        code = cli.main(argv)
    lines = output.getvalue().splitlines()
    assert len(lines) == 1, f"expected exactly one stdout line, got {len(lines)}"
    return code, json.loads(lines[0], parse_constant=_reject_constant)


def run_report(query, sources):
    result = report.run(query, sources=sources)
    return result.exit_code, emitted(result.document)


def fixed_query(date_text, place=CAMBRIDGE, *, units="metric", now=NOW, country="place"):
    latitude, longitude, tz_name, place_country = place
    return models.parse_query(latitude=latitude, longitude=longitude, timezone=tz_name, date=date_text, units=units,
                              country=place_country if country == "place" else country, deadline=4.0, now=now)


def real_source(provider, adapter, network: Network, *, now=NOW, role=None, accepts_now=True) -> report.Source:
    """A chain entry that runs a real adapter over the fake hosts with an injected retrieval time."""
    def fetch(client, query):
        with network.make_client(2.5) as own_client:
            return adapter(own_client, query, now=lambda: now) if accepts_now else adapter(own_client, query)
    return report.Source(provider, fetch, role=role)


def real_chains(network: Network, query, *, now=NOW, fallback=True) -> dict:
    """The production chain layout (plan §5) over the real adapters: a fixture, not an expectation."""
    weather = [real_source("open-meteo", open_meteo.weather, network, now=now)]
    if fallback:
        weather.append(real_source("visual-crossing", visual_crossing.weather, network, now=now))
    alerts = []
    if query.country is None or query.country in NWS_AUTHORITY_COUNTRIES:
        alerts.append(real_source("nws", nws.alerts, network, role="official", accepts_now=False))
    alerts.append(real_source("visual-crossing", visual_crossing.alerts, network, now=now, role="secondary"))
    return {"weather": weather, "air_quality": [real_source("open-meteo", open_meteo.air_quality, network, now=now)],
            "alerts": alerts}


# ---------------------------------------------------------------- replacement backends

class OracleWeatherBackend:
    """A separately implemented weather backend with the frozen signature ``fetch(client, query)``.

    It builds its canonical metric body from ``CANONICAL_POINT``/``CANONICAL_PERIOD`` with
    the public builders, the way any new adapter would, speaking WMO codes. It never touches
    the client. ``fail`` makes it return that failure reason instead.
    """
    provider = "oracle-replacement"
    product = "oracle-forecast"
    attribution = "Oracle replacement weather (synthetic backend, not a real provider)"
    # This fixture's own period statistics (plan §4.4): its periods are preceding-hour constants, so
    # the gust maximum and UV mean both hold. A replacement states its claim; nothing is inherited.
    STATISTICS = {"wind_gust": "maximum", "uv_index": "mean"}

    def __init__(self, *, retrieved_at=NOW, fail=None, wmo=2, statistics=None):
        self.retrieved_at, self.fail, self.wmo = retrieved_at, fail, wmo
        self.statistics = dict(self.STATISTICS if statistics is None else statistics)
        self.calls = 0

    def fetch(self, client, query):
        self.calls += 1
        if self.fail:
            return models.ProviderResult.failure(self.provider, self.fail, "configured failure")
        window = query.day
        start, end = window.start.timestamp(), window.end.timestamp()
        retrieved = self.retrieved_at.timestamp()
        past = window.relation == "past"
        availability = models.Availability()
        if past:
            availability.structural("precipitation_probability", "not_applicable_past")

        def kind(instant_epoch):
            if past:
                return "past_model_data"
            return "past_model_data" if instant_epoch <= retrieved else "forecast"

        rows = []
        for t in range(math.ceil(start / 3600) * 3600, int(end), 3600):
            local = datetime.fromtimestamp(t, UTC).astimezone(window.tz)
            rows.append(models.weather_row(local, data_kind=kind(t), condition=conditions.from_wmo(self.wmo), **CANONICAL_POINT))
        periods = []
        for t in range(math.floor(start / 3600) * 3600 + 3600, math.ceil(end / 3600) * 3600 + 1, 3600):
            period_start, period_end = t - 3600, t
            if period_start >= start and period_end <= end:
                scope = "within_day"
            elif period_end > start and period_start < end:
                scope = "overlaps_boundary"
            else:
                continue
            local = datetime.fromtimestamp(t, UTC).astimezone(window.tz)
            values = dict(CANONICAL_PERIOD)
            if past or t <= retrieved:
                values["precipitation_probability"] = None
                if not past:
                    availability.hole("precipitation_probability", "not_applicable_past", local)
            periods.append(models.weather_period(
                local, data_kind=kind(t), day_scope=scope, provider_kind=None,
                interval=models.interval_block(datetime.fromtimestamp(period_start, UTC).astimezone(window.tz), local),
                **values))
        kinds = {row["data_kind"] for row in rows} | {period["data_kind"] for period in periods}
        source = models.source_block(self.provider, self.product, data_kind=kinds.pop() if len(kinds) == 1 else "mixed",
                                     retrieved_at=self.retrieved_at,
                                     spatial=models.spatial_block("requested_point", query.latitude, query.longitude))
        summary = models.weather_summary(
            rows, periods, window=window,
            precipitation_total=models.accumulation_total(periods, "precipitation", window),
            snowfall_total=models.accumulation_total(periods, "snowfall", window))
        semantics = models.semantics_block(interval="preceding_hour", probability_threshold=">0.1 mm",
                                           probability_basis="ensemble", gust_meaning=self.statistics["wind_gust"],
                                           uv_meaning=self.statistics["uv_index"])
        body = models.weather_body(window, source=source, semantics=semantics, hourly=rows, periods=periods,
                                   availability=availability, attribution=self.attribution, summary=summary)
        return models.ProviderResult.success(self.provider, body)


class OracleAlertsBackend:
    """A replacement alert source with the frozen signature; ``coverage`` is ``(authority, basis)``."""
    provider = "oracle-alerts"

    def __init__(self, status, coverage, *, items=(), retrieved_at=NOW):
        self.status, self.coverage, self.items, self.retrieved_at = status, coverage, list(items), retrieved_at
        self.calls = 0

    def fetch(self, client, query):
        self.calls += 1
        authority, basis = self.coverage
        body = models.alerts_body(
            status=self.status, as_of=self.retrieved_at, coverage=models.coverage_block(authority, self.provider, basis),
            source=models.alerts_source_block(self.provider, "oracle-alerts", retrieved_at=self.retrieved_at),
            items=self.items, attribution="Oracle replacement alerts (synthetic)")
        return models.ProviderResult.success(self.provider, body)


def source_of(backend, role=None) -> report.Source:
    return report.Source(backend.provider, backend.fetch, role=role)


# ---------------------------------------------------------------- the oracle (generic checks)

def is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def is_integer(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def iso_offset(text):
    """An aware datetime from ``YYYY-MM-DDTHH:MM:SS±HH:MM``; None for anything else."""
    if not isinstance(text, str) or len(text) != 25 or text[10] != "T" or text[19] not in "+-":
        return None
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def iso_utc(text):
    """An aware datetime from ``YYYY-MM-DDTHH:MM:SSZ``; None for anything else."""
    if not isinstance(text, str) or len(text) != 20 or not text.endswith("Z"):
        return None
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def aqi_category(index):
    """The category of a presented integer index; above 300 (including above 500) is hazardous."""
    if index is None:
        return None
    for name, upper in AQI_BANDS:
        if index <= upper:
            return name
    return "hazardous"


class Day:
    """The requested day as the document states it, with the hand-derived expected counts."""

    def __init__(self, block: dict):
        self.start, self.end = iso_offset(block["start"]), iso_offset(block["end"])
        self.start_iso, self.end_iso = block["start"], block["end"]
        self.relation = block["relation"]
        self.start_epoch, self.end_epoch = self.start.timestamp(), self.end.timestamp()
        # Whole UTC hours T with start <= T < end are the point instants; whole hours [T-1h, T]
        # with start <= T-1h and T <= end are the within-day periods.
        self.expected_hours = math.ceil(self.end_epoch / 3600) - math.ceil(self.start_epoch / 3600)
        self.expected_periods = math.floor(self.end_epoch / 3600) - math.ceil(self.start_epoch / 3600)

    def contains(self, instant: datetime) -> bool:
        return self.start_epoch <= instant.timestamp() < self.end_epoch


def attempts_problems(attempts, *, usable: bool) -> list:
    problems = []
    if not isinstance(attempts, list):
        return ["attempts is not a list"]
    for attempt in attempts:
        if not isinstance(attempt, dict) or tuple(attempt) != ATTEMPT_KEYS:
            problems.append(f"attempt keys {attempt}")
            continue
        if not isinstance(attempt["provider"], str) or not attempt["provider"]:
            problems.append("attempt provider")
        if attempt["outcome"] not in OUTCOMES:
            problems.append(f"attempt outcome {attempt['outcome']!r}")
        if attempt["outcome"] == "failed":
            if attempt["reason"] not in REASONS:
                problems.append(f"failed attempt reason {attempt['reason']!r}")
        elif attempt["reason"] is not None:
            problems.append("only failed attempts carry a reason")
        if attempt["outcome"] == "not_started":
            if attempt["elapsed_ms"] is not None:
                problems.append("not_started attempt has elapsed_ms")
        elif not is_integer(attempt["elapsed_ms"]) or attempt["elapsed_ms"] < 0:
            problems.append("elapsed_ms is not a non-negative integer")
    selected = [i for i, attempt in enumerate(attempts) if isinstance(attempt, dict) and attempt.get("outcome") == "selected"]
    if usable and len(selected) != 1:
        problems.append("a usable section has exactly one selected attempt")
    if not usable and selected:
        problems.append("an unavailable section has no selected attempt")
    if selected:
        for attempt in attempts[:selected[0]]:
            if attempt["outcome"] not in ("failed", "usable_not_selected"):
                problems.append("a source ahead of the selected one must have failed or been ineligible")
    return problems


def source_problems(source, problems: list, *, section_kinds) -> datetime | None:
    """Check a weather/air-quality ``source`` block; return its ``retrieved_at`` instant."""
    if not isinstance(source, dict) or tuple(source) != SOURCE_KEYS:
        problems.append(f"source keys {source}")
        return None
    if not isinstance(source["provider"], str) or not source["provider"] or not isinstance(source["product"], str):
        problems.append("source provider/product")
    if source["data_kind"] not in section_kinds:
        problems.append(f"source data_kind {source['data_kind']!r}")
    retrieved_at = iso_utc(source["retrieved_at"])
    if retrieved_at is None:
        problems.append("retrieved_at is not UTC ISO with Z")
    if source["issued_at"] is None:
        if source["issued_at_reason"] != ISSUED_AT_REASON:
            problems.append("issued_at null needs issued_at_reason provider_does_not_report")
    elif iso_utc(source["issued_at"]) is None or source["issued_at_reason"] is not None:
        problems.append("issued_at set must be UTC ISO with no reason")
    spatial = source["spatial"]
    if not isinstance(spatial, dict) or tuple(spatial) != SPATIAL_KEYS:
        problems.append("spatial keys")
    else:
        if spatial["basis"] not in SPATIAL_BASES:
            problems.append(f"spatial basis {spatial['basis']!r}")
        if not (is_number(spatial["latitude"]) and is_number(spatial["longitude"])):
            problems.append("spatial coordinates")
        if spatial["elevation_m"] is not None and not is_number(spatial["elevation_m"]):
            problems.append("spatial elevation")
    return retrieved_at


def condition_problems(condition) -> list:
    problems = []
    if not isinstance(condition, dict) or tuple(condition) != CONDITION_KEYS:
        return [f"condition keys {condition}"]
    if condition["category"] not in CATEGORIES:
        problems.append(f"condition category {condition['category']!r}")
    if not isinstance(condition["details"], list) or not all(isinstance(d, str) for d in condition["details"]):
        problems.append("condition details")
    if condition["label"] is None:
        if condition["category"] != "unknown":
            problems.append("a mapped code has a label")
    elif not isinstance(condition["label"], str) or not condition["label"]:
        problems.append("condition label")
    if condition["scheme"] is not None and condition["scheme"] not in SCHEMES:
        problems.append(f"condition scheme {condition['scheme']!r}")
    for key in ("provider_code", "provider_description"):
        if condition[key] is not None and not isinstance(condition[key], str):
            problems.append(f"condition {key}")
    return problems


def _availability_index(availability, fields, problems) -> dict:
    """``{field: {cause: set of keyed times} | ALL_ROWS}`` after checking the block's shape."""
    index = {}
    if not isinstance(availability, dict):
        problems.append("field_availability is not an object")
        return index
    for field, causes in availability.items():
        if field not in fields:
            problems.append(f"field_availability names {field!r}")
            continue
        if not isinstance(causes, dict) or not causes:
            problems.append(f"field_availability[{field}] is not a non-empty object")
            continue
        for cause, keyed in causes.items():
            if cause not in CAUSES:
                problems.append(f"field_availability cause {cause!r}")
            if keyed == ALL_ROWS:
                index[field] = ALL_ROWS
            elif isinstance(keyed, list) and keyed and all(iso_offset(k) is not None for k in keyed):
                if index.get(field) != ALL_ROWS:
                    index.setdefault(field, set()).update(keyed)
            else:
                problems.append(f"field_availability[{field}][{cause}] must be all_rows or a non-empty list of times")
    return index


def _holes_match_nulls(entries, time_key, fields, index, problems, label) -> None:
    """Every null cell is explained by a listed hole and every listed hole is a null cell."""
    times = [entry[time_key] for entry in entries]
    for field in fields:
        keyed = index.get(field)
        if keyed == ALL_ROWS:
            if any(entry[field] is not None for entry in entries):
                problems.append(f"{label} {field} has a value despite an all_rows cause")
            continue
        keyed = keyed or set()
        for missing in keyed - set(times):
            problems.append(f"{label} {field} hole {missing} names no {time_key}")
        for entry in entries:
            if (entry[field] is None) != (entry[time_key] in keyed):
                problems.append(f"{label} {field} at {entry[time_key]}: null and field_availability disagree")


def _condition_provenance(rows, causes, problems) -> None:
    """Plan §4.5 for the object-valued ``condition``: holes are keyed by point ``time`` and describe the
    object's provenance state, inspected here and never by the numeric null check.

    Structural absence: every row carries the bare unknown. Inside a hole: category ``unknown``, no
    label, no details, and no ``provider_code`` under a missing cause. Outside any hole a
    ``provider_code`` is present (unmapped and intentionally unknown values keep theirs); a null one
    has no explained absence.
    """
    causes = {} if causes is None else causes
    if not isinstance(causes, dict):
        return                                            # the availability block check reported the shape
    times = {row["time"] for row in rows}
    if any(keyed == ALL_ROWS for keyed in causes.values()):
        if set(causes) != {"not_in_dataset"}:
            problems.append("structural condition absence must be not_in_dataset alone")
        for row in rows:
            if row["condition"] != BARE_UNKNOWN:
                problems.append(f"condition at {row['time']} is not the bare unknown under a structural absence")
        return
    missing, holes = set(), set()
    for cause, keyed in causes.items():
        if cause not in CONDITION_HOLE_CAUSES:
            problems.append(f"condition cause {cause!r} is not a point hole cause")
        if not isinstance(keyed, list):
            continue
        holes.update(keyed)
        if cause in CONDITION_MISSING_CAUSES:
            missing.update(keyed)
    for stray in sorted(holes - times, key=str):
        problems.append(f"condition hole {stray} names no time")
    for row in rows:
        condition, time = row["condition"], row["time"]
        if not isinstance(condition, dict) or tuple(condition) != CONDITION_KEYS:
            continue                                      # condition_problems reported the shape
        if time in holes:
            if condition["category"] != "unknown" or condition["label"] is not None or condition["details"]:
                problems.append(f"condition at {time} carries a derived category, label or details inside a hole")
            if time in missing and condition["provider_code"] is not None:
                problems.append(f"missing condition at {time} keeps a provider_code")
        elif condition["provider_code"] is None:
            problems.append(f"condition at {time}: null provider_code without an explained absence")


def weather_problems(section, day: Day, unit_system: str) -> list:
    problems = []
    if not isinstance(section, dict) or tuple(section) != WEATHER_KEYS:
        return [f"weather keys {list(section) if isinstance(section, dict) else section}"]
    if section["status"] == "unavailable":
        expected = {"status": "unavailable", "reason": section["reason"], "source": None, "semantics": None,
                    "summary": None, "hourly": [], "periods": [], "field_availability": {},
                    "attempts": section["attempts"], "attribution": None}
        if section["reason"] not in REASONS:
            problems.append(f"unavailable reason {section['reason']!r}")
        if section != expected:
            problems.append("unavailable weather is not the bare skeleton")
        return problems + attempts_problems(section["attempts"], usable=False)
    if section["status"] not in ("ok", "partial") or section["reason"] is not None:
        problems.append("usable weather must be ok/partial with reason null")
    retrieved_at = source_problems(section["source"], problems, section_kinds=SECTION_DATA_KINDS)
    semantics = section["semantics"]
    if not isinstance(semantics, dict) or tuple(semantics) != SEMANTICS_KEYS or semantics["period_fields"] != list(PERIOD_FIELDS):
        problems.append("semantics keys or period_fields")
    else:
        intervals = set()
        for field, meanings in SEMANTICS_MEANINGS.items():
            if tuple(semantics[field]) != ("meaning", "interval") or semantics[field]["meaning"] not in meanings:
                problems.append(f"semantics {field}")
            intervals.add(semantics[field]["interval"])
        provider = section["source"].get("provider") if isinstance(section["source"], dict) else None
        for field, documented in SOURCE_STATISTICS.get(provider, {}).items():
            declared = semantics[field].get("meaning") if isinstance(semantics[field], dict) else None
            if declared != documented:
                problems.append(f"semantics {field} {declared!r}: {provider} documents {documented!r}")
        probability = semantics["precipitation_probability"]
        if tuple(probability) != ("threshold", "interval", "basis") or not all(isinstance(v, str) for v in probability.values()):
            problems.append("semantics precipitation_probability")
        intervals.add(probability["interval"])
        if len(intervals) != 1 or not all(isinstance(i, str) and i for i in intervals):
            problems.append("semantics intervals must be one non-empty label")
    rows, periods = section["hourly"], section["periods"]
    if not isinstance(rows, list) or not isinstance(periods, list):
        return problems + ["hourly/periods are not lists"]
    kinds, previous, malformed = set(), None, False
    for row in rows:
        if not isinstance(row, dict) or tuple(row) != ROW_KEYS:
            problems.append(f"row keys {row}")
            malformed = True
            break
        instant = iso_offset(row["time"])
        if instant is None or not day.contains(instant):
            problems.append(f"row time {row['time']!r} is not an offset ISO instant inside the day")
            continue
        if row["time_unix"] != int(instant.timestamp()):
            problems.append(f"time_unix disagrees with time at {row['time']}")
        if previous is not None and instant.timestamp() <= previous:
            problems.append("rows are not strictly increasing")
        previous = instant.timestamp()
        if row["data_kind"] not in ENTRY_DATA_KINDS:
            problems.append(f"row data_kind {row['data_kind']!r}")
        kinds.add(row["data_kind"])
        if row["provider_kind"] is not None and not isinstance(row["provider_kind"], str):
            problems.append("provider_kind")
        problems += condition_problems(row["condition"])
        for field in POINT_FIELDS:
            value = row[field]
            if value is not None and not (is_integer(value) if field in INTEGER_FIELDS else is_number(value)):
                problems.append(f"{field} at {row['time']} is not a finite number of the right kind")
        if retrieved_at is not None and instant.timestamp() <= retrieved_at.timestamp() and row["data_kind"] == "forecast":
            problems.append(f"elapsed point {row['time']} labelled forecast")
        if day.relation == "past" and row["data_kind"] == "forecast":
            problems.append("past day labelled forecast")
    previous, unspecified = None, False
    for period in periods:
        if not isinstance(period, dict) or tuple(period) != PERIOD_KEYS:
            problems.append(f"period keys {period}")
            malformed = True
            break
        reference = iso_offset(period["reference_time"])
        if reference is None:
            problems.append(f"reference_time {period['reference_time']!r}")
            continue
        if period["reference_time_unix"] != int(reference.timestamp()):
            problems.append(f"reference_time_unix disagrees at {period['reference_time']}")
        if previous is not None and reference.timestamp() <= previous:
            problems.append("periods are not strictly increasing")
        previous = reference.timestamp()
        if period["data_kind"] not in ENTRY_DATA_KINDS:
            problems.append(f"period data_kind {period['data_kind']!r}")
        kinds.add(period["data_kind"])
        scope, interval = period["day_scope"], period["interval"]
        if scope not in DAY_SCOPES:
            problems.append(f"day_scope {scope!r}")
        if (interval is None) != (scope == "provider_unspecified"):
            problems.append("interval is null exactly for provider_unspecified periods")
        if interval is None:
            unspecified = True
            if not day.contains(reference):
                problems.append("provider_unspecified period outside the day")
            elapsed_at = reference.timestamp()
        else:
            if not isinstance(interval, dict) or tuple(interval) != ("start", "end"):
                problems.append("interval keys")
                continue
            start, end = iso_offset(interval["start"]), iso_offset(interval["end"])
            if start is None or end is None or not start.timestamp() < end.timestamp():
                problems.append("interval bounds")
                continue
            inside = day.start_epoch <= start.timestamp() and end.timestamp() <= day.end_epoch
            overlaps = end.timestamp() > day.start_epoch and start.timestamp() < day.end_epoch
            if scope == "within_day" and not inside:
                problems.append(f"within_day period {period['reference_time']} leaves the day")
            if scope == "overlaps_boundary" and (inside or not overlaps):
                problems.append(f"overlaps_boundary period {period['reference_time']} does not straddle a boundary")
            elapsed_at = end.timestamp()
        for field in PERIOD_FIELDS:
            value = period[field]
            if value is not None and not (is_integer(value) if field in INTEGER_FIELDS else is_number(value)):
                problems.append(f"{field} at {period['reference_time']} is not a finite number of the right kind")
        ended = (retrieved_at is not None and elapsed_at <= retrieved_at.timestamp()) or day.relation == "past"
        if ended and period["precipitation_probability"] is not None:
            problems.append(f"ended period {period['reference_time']} carries a probability")
        if ended and period["data_kind"] == "forecast":
            problems.append(f"ended period {period['reference_time']} labelled forecast")
    if malformed:
        return problems                                   # the entry checks below assume the agreed keys
    if not rows:
        problems.append("a usable weather section has at least one point row")
    if section["source"] and (rows or periods):
        expected_kind = kinds.pop() if len(kinds) == 1 else "mixed"
        if section["source"].get("data_kind") != expected_kind:
            problems.append(f"section data_kind {section['source'].get('data_kind')!r} != {expected_kind!r}")
    index = _availability_index(section["field_availability"], POINT_FIELDS + PERIOD_FIELDS + ("condition",), problems)
    _holes_match_nulls(rows, "time", POINT_FIELDS, index, problems, "point")
    _holes_match_nulls(periods, "reference_time", PERIOD_FIELDS, index, problems, "period")
    if isinstance(section["field_availability"], dict):
        _condition_provenance(rows, section["field_availability"].get("condition"), problems)
    partial = len(rows) < day.expected_hours
    for causes in section["field_availability"].values():
        partial = partial or any(cause in PARTIAL_CAUSES for cause in causes)
    if unspecified:
        listed = sum(1 for p in periods if p["interval"] is None and day.contains(iso_offset(p["reference_time"])))
        partial = partial or listed < day.expected_hours
    else:
        partial = partial or sum(1 for p in periods if p["day_scope"] == "within_day") < day.expected_periods
    if section["status"] != ("partial" if partial else "ok"):
        problems.append(f"status {section['status']!r} does not follow rows, periods and holes")
    problems += summary_problems(section["summary"], rows, periods, day, unit_system)
    if not isinstance(section["attribution"], str) or not section["attribution"]:
        problems.append("attribution")
    return problems + attempts_problems(section["attempts"], usable=True)


def summary_problems(summary, rows, periods, day: Day, unit_system: str) -> list:
    problems = []
    if not isinstance(summary, dict) or tuple(summary) != SUMMARY_KEYS:
        return [f"summary keys {summary}"]
    temperatures = [row["temperature"] for row in rows if row["temperature"] is not None]
    expected = (min(temperatures), max(temperatures)) if temperatures else (None, None)
    if (summary["temperature_min"], summary["temperature_max"]) != expected:
        problems.append("temperature_min/max are not the extremes of the rendered rows")
    counted = [p["precipitation_probability"] for p in periods if p["precipitation_probability"] is not None and (
        p["day_scope"] == "within_day" or (p["day_scope"] == "provider_unspecified" and day.contains(iso_offset(p["reference_time"]))))]
    if summary["precipitation_probability_max"] != (max(counted) if counted else None):
        problems.append("precipitation_probability_max is not the maximum over the counted periods")
    for name, field in (("precipitation_total", "precipitation"), ("snowfall_total", "snowfall")):
        total = summary[name]
        if not isinstance(total, dict) or tuple(total) != TOTAL_KEYS:
            problems.append(f"{name} keys")
            continue
        if total["basis"] not in TOTAL_BASES:
            problems.append(f"{name} basis {total['basis']!r}")
            continue
        if total["value"] is not None and not is_number(total["value"]):
            problems.append(f"{name} value")
        if total["basis"] == "provider_daily_value":
            if total["missing_intervals"] is not None or (total["start"], total["end"]) != (day.start_iso, day.end_iso):
                problems.append(f"{name} provider_daily_value spans the whole day with missing_intervals null")
            if total["covers_full_local_day"] != (total["value"] is not None):
                problems.append(f"{name} provider_daily_value coverage follows the value's presence")
            continue
        within = [p for p in periods if p["day_scope"] == "within_day" and p[field] is not None]
        missing = max(day.expected_periods - len(within), 0)
        if total["missing_intervals"] != missing:
            problems.append(f"{name} missing_intervals {total['missing_intervals']} != {missing}")
        if not within:
            if total["value"] is not None or total["start"] is not None or total["end"] is not None or total["covers_full_local_day"]:
                problems.append(f"{name} with no within-day value must be null with no span")
            continue
        if total["value"] is None:
            problems.append(f"{name} value null despite within-day values")
            continue
        tolerance = (len(within) + 1) * 0.5 * 10 ** -DECIMALS[unit_system][field]
        if abs(total["value"] - math.fsum(p[field] for p in within)) > tolerance + 1e-9:
            problems.append(f"{name} {total['value']} is not the within-day sum within {tolerance}")
        starts = [p["interval"]["start"] for p in within]
        ends = [p["interval"]["end"] for p in within]
        if total["start"] != min(starts, key=lambda s: iso_offset(s).timestamp()) or total["end"] != max(ends, key=lambda s: iso_offset(s).timestamp()):
            problems.append(f"{name} span is not the contributing periods' span")
        ordered = sorted(within, key=lambda p: iso_offset(p["interval"]["start"]).timestamp())
        contiguous = all(iso_offset(a["interval"]["end"]).timestamp() == iso_offset(b["interval"]["start"]).timestamp()
                         for a, b in zip(ordered, ordered[1:]))
        covers = total["start"] == day.start_iso and total["end"] == day.end_iso and missing == 0 and contiguous
        if total["covers_full_local_day"] != covers:
            problems.append(f"{name} covers_full_local_day should be {covers}")
    return problems


def air_quality_problems(section, day: Day) -> list:
    problems = []
    if not isinstance(section, dict) or tuple(section) != AIR_QUALITY_KEYS:
        return [f"air_quality keys {section}"]
    if section["status"] == "unavailable":
        expected = {"status": "unavailable", "reason": section["reason"], "source": None, "scale": None, "summary": None,
                    "hourly": [], "field_availability": {}, "attempts": section["attempts"], "attribution": None}
        if section["reason"] not in REASONS:
            problems.append(f"unavailable reason {section['reason']!r}")
        if section != expected:
            problems.append("unavailable air quality is not the bare skeleton")
        return problems + attempts_problems(section["attempts"], usable=False)
    if section["status"] not in ("ok", "partial") or section["reason"] is not None:
        problems.append("usable air quality must be ok/partial with reason null")
    source_problems(section["source"], problems, section_kinds=("modeled",))
    if section["scale"] != AQ_SCALE:
        problems.append("scale is not the literal us_aqi scale statement")
    rows = section["hourly"]
    if not isinstance(rows, list) or not rows:
        return problems + ["hourly must be a non-empty list"]
    previous = None
    for row in rows:
        if not isinstance(row, dict) or tuple(row) != AQ_ROW_KEYS:
            return problems + [f"air-quality row keys {row}"]
        instant = iso_offset(row["time"])
        if instant is None or not day.contains(instant):
            problems.append(f"air-quality row time {row['time']!r}")
            continue
        if row["time_unix"] != int(instant.timestamp()):
            problems.append("air-quality time_unix")
        if previous is not None and instant.timestamp() <= previous:
            problems.append("air-quality rows are not strictly increasing")
        previous = instant.timestamp()
        if row["us_aqi"] is not None and (not is_integer(row["us_aqi"]) or row["us_aqi"] < 0):
            problems.append(f"us_aqi {row['us_aqi']!r} is not a non-negative integer")
        if row["category"] != aqi_category(row["us_aqi"]):
            problems.append(f"category {row['category']!r} disagrees with us_aqi {row['us_aqi']!r}")
        for pollutant in POLLUTANTS:
            if row[pollutant] is not None and not is_number(row[pollutant]):
                problems.append(f"{pollutant} is not a finite number")
    index = _availability_index(section["field_availability"], ("us_aqi",) + POLLUTANTS, problems)
    _holes_match_nulls(rows, "time", ("us_aqi",) + POLLUTANTS, index, problems, "air-quality")
    partial = len(rows) < day.expected_hours or any(
        cause in PARTIAL_CAUSES for causes in section["field_availability"].values() for cause in causes)
    if section["status"] != ("partial" if partial else "ok"):
        problems.append("air-quality status does not follow rows and holes")
    summary = section["summary"]
    values = [row["us_aqi"] for row in rows if row["us_aqi"] is not None]
    if not isinstance(summary, dict) or tuple(summary) != AQ_SUMMARY_KEYS:
        problems.append("air-quality summary keys")
    elif summary["us_aqi_max"] != (max(values) if values else None) or summary["category_at_max"] != aqi_category(summary["us_aqi_max"]):
        problems.append("us_aqi_max/category_at_max disagree with the rows")
    if not isinstance(section["attribution"], str) or not section["attribution"]:
        problems.append("air-quality attribution")
    return problems + attempts_problems(section["attempts"], usable=True)


def alert_item_problems(item, as_of: datetime, day: Day) -> list:
    problems = []
    if not isinstance(item, dict) or tuple(item) != ALERT_ITEM_KEYS:
        return [f"alert item keys {item}"]
    for key in ALERT_PROVIDER_FIELDS:
        value = item[key]
        if key in ALERT_TIME_KEYS:
            if value is not None and iso_offset(value) is None:
                problems.append(f"alert {key} is not an offset ISO instant")
        elif value is not None and not isinstance(value, str):
            problems.append(f"alert {key} is not text")
    for key in ("in_effect_now", "overlaps_requested_day"):
        if item[key] is not None and not isinstance(item[key], bool):
            problems.append(f"alert {key} is not a bool or null")
    missing = item["unavailable_fields"]
    if not isinstance(missing, dict):
        return problems + ["unavailable_fields is not an object"]
    for key, cause in missing.items():
        if key == "validity":
            if cause != "contradictory":
                problems.append("validity may only be contradictory")
        elif key not in ALERT_PROVIDER_FIELDS or cause not in UNAVAILABLE_FIELD_CAUSES:
            problems.append(f"unavailable_fields {key}: {cause}")
    for key in ALERT_PROVIDER_FIELDS:
        if (item[key] is None) != (key in missing):
            problems.append(f"alert {key}: null and unavailable_fields disagree")
    start = item["onset"] if item["onset"] is not None else item["effective"] if item["effective"] is not None else item["sent"]
    end = item["ends"] if item["ends"] is not None else item["expires"]
    flags = (item["in_effect_now"], item["overlaps_requested_day"])
    if start is None or end is None:
        if flags != (None, None) or "validity" in missing:
            problems.append("unknown span bounds give null flags and no validity note")
    else:
        start_epoch, end_epoch = iso_offset(start).timestamp(), iso_offset(end).timestamp()
        if end_epoch < start_epoch:
            if flags != (None, None) or missing.get("validity") != "contradictory":
                problems.append("a contradictory span gives null flags and names validity")
        else:
            now = as_of.timestamp()
            expected = (start_epoch <= now < end_epoch, start_epoch < day.end_epoch and end_epoch > day.start_epoch)
            if flags != expected or "validity" in missing:
                problems.append(f"validity flags {flags} != {expected}")
    return problems


def alerts_problems(section, day: Day, request: dict) -> list:
    problems = []
    if not isinstance(section, dict) or tuple(section) != ALERTS_KEYS:
        return [f"alerts keys {section}"]
    status = section["status"]
    if status not in ALERT_STATUSES:
        return [f"alerts status {status!r}"]
    as_of = iso_utc(section["as_of"])
    if as_of is None:
        problems.append("as_of is not UTC ISO with Z")
    coverage = section["coverage"]
    if not isinstance(coverage, dict) or tuple(coverage) != COVERAGE_KEYS:
        return problems + ["coverage keys"]
    if coverage["authority"] not in AUTHORITIES or (coverage["basis"] is not None and coverage["basis"] not in BASES):
        problems.append(f"coverage vocabulary {coverage}")
    if status == "not_applicable":
        expected = {"status": "not_applicable", "reason": "past_date", "as_of": section["as_of"],
                    "coverage": {"authority": "none", "provider": None, "basis": "not_requested"}, "source": None,
                    "items": [], "attempts": [], "attribution": None}
        if section != expected or day.relation != "past":
            problems.append("not_applicable alerts must be the past-day skeleton")
        return problems
    if status == "unavailable":
        expected = {"status": "unavailable", "reason": section["reason"], "as_of": section["as_of"],
                    "coverage": {"authority": "none", "provider": None, "basis": None}, "source": None, "items": [],
                    "attempts": section["attempts"], "attribution": None}
        if section["reason"] not in REASONS:
            problems.append(f"unavailable alerts reason {section['reason']!r}")
        if section != expected:
            problems.append("unavailable alerts is not the bare skeleton")
        return problems + attempts_problems(section["attempts"], usable=False)
    if section["reason"] is not None:
        problems.append("a determinate alerts status has no reason")
    source = section["source"]
    if not isinstance(source, dict) or tuple(source) != ALERT_SOURCE_KEYS:
        problems.append("alerts source keys")
    else:
        if source["provider"] != coverage["provider"] or not isinstance(source["product"], str):
            problems.append("alerts source provider must be the coverage provider")
        if iso_utc(source["retrieved_at"]) is None:
            problems.append("alerts retrieved_at")
        if source["issued_at"] is not None and iso_offset(source["issued_at"]) is None:
            problems.append("alerts issued_at")
    items = section["items"]
    if not isinstance(items, list):
        return problems + ["items is not a list"]
    if status == "none_active":
        if items or coverage["authority"] != "official" or coverage["basis"] != "country_and_point" \
                or request["country"] not in NWS_AUTHORITY_COUNTRIES:
            problems.append("none_active needs official country_and_point coverage, no items and an authority-set country")
    elif status == "none_reported":
        if items or coverage["authority"] != "secondary_unverified" or coverage["basis"] != "provider_relay":
            problems.append("none_reported needs secondary_unverified provider_relay coverage and no items")
    else:
        if not items:
            problems.append("active needs at least one item")
        if coverage["authority"] == "official":
            if coverage["basis"] not in ("country_and_point", None) or (
                    coverage["basis"] == "country_and_point" and request["country"] not in NWS_AUTHORITY_COUNTRIES):
                problems.append("official active coverage basis")
        elif coverage["authority"] != "secondary_unverified" or coverage["basis"] != "provider_relay":
            problems.append("active coverage must be official or a relay")
    if as_of is not None:
        for item in items:
            problems += alert_item_problems(item, as_of, day)
    if not isinstance(section["attribution"], str) or not section["attribution"]:
        problems.append("alerts attribution")
    return problems + attempts_problems(section["attempts"], usable=True)


def document_problems(document, *, exit_code: int, unit_system: str) -> list:
    """Every shape, vocabulary, nullability and cross-field rule of one ``get`` document."""
    problems = []
    if not isinstance(document, dict) or tuple(document) != TOP_KEYS:
        return [f"top keys {list(document) if isinstance(document, dict) else document}"]
    if document["schema_version"] != SCHEMA_VERSION:
        problems.append("schema_version")
    request = document["request"]
    if not isinstance(request, dict) or tuple(request) != REQUEST_KEYS:
        return problems + ["request keys"]
    if not (is_number(request["latitude"]) and is_number(request["longitude"]) and isinstance(request["timezone"], str)):
        problems.append("request coordinates/timezone")
    if request["country"] is not None and not (isinstance(request["country"], str) and len(request["country"]) == 2):
        problems.append("request country")
    if request["units"] != unit_system or unit_system not in UNIT_SYSTEMS:
        problems.append("request units")
    block = document["day"]
    if not isinstance(block, dict) or tuple(block) != DAY_KEYS or iso_offset(block["start"]) is None or iso_offset(block["end"]) is None:
        return problems + ["day block"]
    day = Day(block)
    if block["relation"] not in RELATIONS:
        problems.append("day relation")
    if block["local_date"] != day.start.date().isoformat() or day.end_epoch <= day.start_epoch:
        problems.append("day bounds")
    if block["expected_hours"] != day.expected_hours:
        problems.append(f"expected_hours {block['expected_hours']} != {day.expected_hours}")
    if document["units"] != UNITS[unit_system]:
        problems.append("units block is not the literal label set")
    problems += weather_problems(document["weather"], day, unit_system)
    problems += air_quality_problems(document["air_quality"], day)
    problems += alerts_problems(document["alerts"], day, request)
    weather_status, aq, alerts = document["weather"]["status"], document["air_quality"], document["alerts"]["status"]
    if weather_status == "unavailable":
        expected_top = "failed"
    elif weather_status == "ok" and (aq["status"] == "ok" or (aq["status"] == "unavailable" and aq["reason"] in STRUCTURAL_AQ_REASONS)) \
            and alerts != "unavailable":
        expected_top = "ok"
    else:
        expected_top = "partial"
    if document["status"] != expected_top:
        problems.append(f"top status {document['status']!r} != {expected_top!r}")
    if exit_code != (1 if weather_status == "unavailable" else 0):
        problems.append(f"exit code {exit_code} does not track the weather section")
    return problems


def outcomes(section) -> list:
    return [(a["provider"], a["outcome"], a["reason"]) for a in section["attempts"]]


def times(entries, key="time") -> list:
    return [entry[key] for entry in entries]


class OracleCase(unittest.TestCase):
    def assertConforms(self, document, code, unit_system="metric"):
        self.assertEqual([], document_problems(document, exit_code=code, unit_system=unit_system))


# ================================================================ tests

class FullCommandTests(OracleCase):
    """The real command line, the real default chains and lazy adapter binding, over fake hosts."""
    ARGS = ["get", "--latitude", "42.3751", "--longitude", "-71.1056", "--timezone", "America/New_York",
            "--date", "tomorrow", "--country", "US", "--deadline", "2"]

    def test_metric_and_imperial_documents_have_the_literal_shape_and_hand_converted_values(self):
        for unit_system in UNIT_SYSTEMS:
            with self.subTest(units=unit_system):
                network = Network()
                code, document = run_cli(self.ARGS + ["--units", unit_system], network)
                self.assertConforms(document, code, unit_system)
                self.assertEqual((0, "ok", "future"), (code, document["status"], document["day"]["relation"]))
                self.assertEqual({"latitude": 42.3751, "longitude": -71.1056, "timezone": "America/New_York",
                                  "country": "US", "units": unit_system}, document["request"])
                self.assertEqual(UNITS[unit_system], document["units"])
                weather = document["weather"]
                self.assertEqual(("ok", None, "open-meteo", "forecast", "forecast"), (
                    weather["status"], weather["reason"], weather["source"]["provider"], weather["source"]["product"],
                    weather["source"]["data_kind"]))
                self.assertEqual({"basis": "model_grid_cell", "latitude": 42.372787, "longitude": -71.09674,
                                  "elevation_m": 12.0}, weather["source"]["spatial"])
                self.assertEqual({"period_fields": list(PERIOD_FIELDS),
                                  "precipitation": {"meaning": "liquid_equivalent_total", "interval": "preceding_hour"},
                                  "snowfall": {"meaning": "new_snow_depth", "interval": "preceding_hour"},
                                  "precipitation_probability": {"threshold": ">0.1 mm", "interval": "preceding_hour",
                                                                "basis": "ensemble"},
                                  "wind_gust": {"meaning": "maximum", "interval": "preceding_hour"},
                                  "uv_index": {"meaning": "mean", "interval": "preceding_hour"}}, weather["semantics"])
                expected_hours = document["day"]["expected_hours"]
                self.assertEqual((expected_hours, expected_hours), (len(weather["hourly"]), len(weather["periods"])))
                for row in weather["hourly"]:
                    self.assertEqual(("forecast", None, CONDITION_WMO_2), (row["data_kind"], row["provider_kind"], row["condition"]))
                    self.assertEqual(RENDERED_POINT[unit_system], {field: row[field] for field in POINT_FIELDS})
                for period in weather["periods"]:
                    self.assertEqual(("forecast", None, "within_day"), (period["data_kind"], period["provider_kind"], period["day_scope"]))
                    self.assertEqual(RENDERED_PERIOD[unit_system], {field: period[field] for field in PERIOD_FIELDS})
                    self.assertEqual(period["reference_time"], period["interval"]["end"])
                    self.assertEqual(3600, iso_offset(period["interval"]["end"]).timestamp() - iso_offset(period["interval"]["start"]).timestamp())
                self.assertEqual(document["day"]["end"], weather["periods"][-1]["reference_time"])  # the closing period
                summary = weather["summary"]
                self.assertEqual((RENDERED_POINT[unit_system]["temperature"], RENDERED_POINT[unit_system]["temperature"], 20),
                                 (summary["temperature_min"], summary["temperature_max"], summary["precipitation_probability_max"]))
                for name, field in (("precipitation_total", "precipitation"), ("snowfall_total", "snowfall")):
                    total = summary[name]
                    self.assertEqual((document["day"]["start"], document["day"]["end"], True, "sum_of_intervals", 0),
                                     (total["start"], total["end"], total["covers_full_local_day"], total["basis"], total["missing_intervals"]))
                    if expected_hours == 24:
                        self.assertEqual(RENDERED_DAY_TOTAL[unit_system][field], total["value"])
                self.assertEqual({}, weather["field_availability"])
                self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)], outcomes(weather))
                self.assertIn("Open-Meteo", weather["attribution"])
                self.assertIn("CC BY 4.0", weather["attribution"])
                aq = document["air_quality"]
                self.assertEqual(("ok", "open-meteo", "air-quality", "modeled", expected_hours, 52, "moderate"), (
                    aq["status"], aq["source"]["provider"], aq["source"]["product"], aq["source"]["data_kind"],
                    len(aq["hourly"]), aq["summary"]["us_aqi_max"], aq["summary"]["category_at_max"]))
                self.assertEqual({"time": aq["hourly"][0]["time"], "time_unix": aq["hourly"][0]["time_unix"], "us_aqi": 52,
                                  "category": "moderate", "pm2_5": 10.4, "pm10": 14.2, "ozone": 61.0, "nitrogen_dioxide": 9.3,
                                  "sulphur_dioxide": 1.2, "carbon_monoxide": 188.0}, aq["hourly"][0])
                self.assertIn("CAMS", aq["attribution"])
                alerts = document["alerts"]
                self.assertEqual(("none_active", None, {"authority": "official", "provider": "nws", "basis": "country_and_point"}, []),
                                 (alerts["status"], alerts["reason"], alerts["coverage"], alerts["items"]))
                self.assertEqual({"provider": "nws", "product": "alerts-active", "retrieved_at": alerts["as_of"],
                                  "issued_at": NWS_UPDATED}, alerts["source"])
                self.assertEqual([("nws", "selected", None), ("visual-crossing", "not_started", None)], outcomes(alerts))
                self.assertIn("National Weather Service", alerts["attribution"])
                self.assertEqual(["air-quality-api.open-meteo.com", "api.open-meteo.com", "api.weather.gov"], network.contacted())

    def test_invalid_input_is_one_document_with_exit_2_and_no_request(self):
        network = Network()
        code, document = run_cli(self.ARGS[:2] + ["91"] + self.ARGS[3:], network)
        self.assertEqual((2, INVALID_INPUT_KEYS, SCHEMA_VERSION, "invalid_input"),
                         (code, tuple(document), document["schema_version"], document["status"]))
        self.assertTrue(isinstance(document["message"], str) and document["message"])
        self.assertEqual([], network.requests)

    def test_search_documents_keep_the_literal_shape_for_results_none_and_failure(self):
        network = Network()
        code, document = run_cli(["search", "Cambridge", "--country", "US"], network)
        self.assertEqual((0, SEARCH_KEYS, SEARCH_SCHEMA_VERSION, "ok", {"text": "Cambridge", "country": "US"}),
                         (code, tuple(document), document["schema_version"], document["status"], document["query"]))
        self.assertIsNotNone(iso_utc(document["retrieved_at"]))
        self.assertEqual([{"id": 4931972, "name": "Cambridge", "admin1": "Massachusetts", "admin2": "Middlesex County",
                           "country": "United States", "country_code": "US", "latitude": 42.3751, "longitude": -71.10561,
                           "elevation_m": 12.0, "timezone": "America/New_York", "feature_code": "PPL", "population": 118403,
                           "postcodes": ["02138", "02139"]}], document["candidates"])
        self.assertTrue(all(tuple(candidate) == CANDIDATE_KEYS for candidate in document["candidates"]))
        self.assertIn("Open-Meteo", document["attribution"])
        code, document = run_cli(["search", "Nowhere"], network)
        self.assertEqual((0, SEARCH_KEYS, "no_results", [], {"text": "Nowhere", "country": None}),
                         (code, tuple(document), document["status"], document["candidates"], document["query"]))
        code, document = run_cli(["search", "Cambridge"], Network(search=SearchHost(status=503)))
        self.assertEqual((1, {"schema_version": SEARCH_SCHEMA_VERSION, "status": "unavailable", "reason": "provider_error",
                              "query": {"text": "Cambridge", "country": None}, "candidates": [], "retrieved_at": None,
                              "attribution": None}), (code, document))
        self.assertEqual(SEARCH_UNAVAILABLE_KEYS, tuple(document))

    def test_removed_fallback_module_is_a_failed_attempt_and_the_shape_is_unchanged(self):
        network = Network(weather=OpenMeteoHost(status=500))
        with patch.dict(sys.modules, {"packages.weather.visual_crossing": None}):
            code, document = run_cli(self.ARGS, network)
        self.assertConforms(document, code)
        weather = document["weather"]
        self.assertEqual((1, "failed", "unavailable", "provider_error"), (code, document["status"], weather["status"], weather["reason"]))
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "failed", "provider_error")], outcomes(weather))
        self.assertEqual({"status": "unavailable", "reason": "provider_error", "source": None, "semantics": None, "summary": None,
                          "hourly": [], "periods": [], "field_availability": {}, "attempts": weather["attempts"],
                          "attribution": None}, weather)
        self.assertEqual(("ok", "none_active"), (document["air_quality"]["status"], document["alerts"]["status"]))
        self.assertEqual(0, network.calls("weather.visualcrossing.com"))

    def test_total_outage_still_yields_the_complete_versioned_document(self):
        network = Network(weather=OpenMeteoHost(status=503), air_quality=OpenMeteoHost(status=503), nws=NwsHost("error"),
                          vc=VisualCrossingHost(status=503))
        code, document = run_cli(self.ARGS, network)
        self.assertConforms(document, code)
        self.assertEqual((1, "failed"), (code, document["status"]))
        self.assertEqual(("unavailable", "provider_error"), (document["weather"]["status"], document["weather"]["reason"]))
        self.assertEqual(("unavailable", "provider_error"), (document["air_quality"]["status"], document["air_quality"]["reason"]))
        self.assertEqual(("unavailable", "provider_error"), (document["alerts"]["status"], document["alerts"]["reason"]))
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "failed", "provider_error")],
                         outcomes(document["weather"]))
        self.assertEqual([("nws", "failed", "provider_error"), ("visual-crossing", "failed", "provider_error")],
                         outcomes(document["alerts"]))
        self.assertEqual(2, network.calls("weather.visualcrossing.com"))  # one weather, one alerts; never more per get


class PointPeriodTests(OracleCase):
    """Generic point/period semantics through the real Open-Meteo adapter with an injected retrieval time."""

    def document(self, query, *, host=None, now=NOW, fallback=True, nws="empty"):
        network = Network(weather=host or OpenMeteoHost(), nws=NwsHost(nws))
        code, document = run_report(query, real_chains(network, query, now=now, fallback=fallback))
        self.assertConforms(document, code, query.units)
        return document, network

    def test_tomorrow_lists_exact_instants_and_the_closing_period(self):
        query = fixed_query("tomorrow")
        end = int(query.day.end.timestamp())
        host = OpenMeteoHost(values={"precipitation": lambda t: 3.0 if t == end else 0.0,
                                     "rain": lambda t: 3.0 if t == end else 0.0, "showers": 0.0,
                                     "precipitation_probability": lambda t: 90 if t == end else 0})
        document, _ = self.document(query, host=host)
        weather = document["weather"]
        self.assertEqual({"local_date": "2026-11-05", "relation": "future", "start": "2026-11-05T00:00:00-05:00",
                          "end": "2026-11-06T00:00:00-05:00", "expected_hours": 24}, document["day"])
        self.assertEqual([f"2026-11-05T{h:02d}:00:00-05:00" for h in range(24)], times(weather["hourly"]))
        self.assertEqual([1793854800 + 3600 * i for i in range(24)], [row["time_unix"] for row in weather["hourly"]])
        self.assertEqual([f"2026-11-05T{h:02d}:00:00-05:00" for h in range(1, 24)] + ["2026-11-06T00:00:00-05:00"],
                         times(weather["periods"], "reference_time"))
        closing = weather["periods"][-1]
        self.assertEqual({"reference_time": "2026-11-06T00:00:00-05:00", "reference_time_unix": 1793941200, "data_kind": "forecast",
                          "provider_kind": None, "interval": {"start": "2026-11-05T23:00:00-05:00", "end": "2026-11-06T00:00:00-05:00"},
                          "day_scope": "within_day", "precipitation_probability": 90, "precipitation": 3.0, "rain": 3.0,
                          "snowfall": 2.5, "wind_gust": 32.2, "uv_index": 2.1}, closing)
        self.assertEqual([0.0] * 23 + [3.0], [p["precipitation"] for p in weather["periods"]])
        summary = weather["summary"]
        self.assertEqual((90, 3.0, "2026-11-05T00:00:00-05:00", "2026-11-06T00:00:00-05:00", True, 0), (
            summary["precipitation_probability_max"], summary["precipitation_total"]["value"], summary["precipitation_total"]["start"],
            summary["precipitation_total"]["end"], summary["precipitation_total"]["covers_full_local_day"],
            summary["precipitation_total"]["missing_intervals"]))
        self.assertEqual(("ok", {}), (weather["status"], weather["field_availability"]))

    def test_fractional_zone_keeps_boundary_periods_visible_but_outside_the_total(self):
        query = fixed_query("2026-11-05", KOLKATA)
        boundary = {int(query.day.start.timestamp()) + 1800, int(query.day.end.timestamp()) + 1800}  # 00:30 and 24:30 local
        host = OpenMeteoHost(values={"precipitation": lambda t: 9.9 if t in boundary else 1.0,
                                     "precipitation_probability": lambda t: 99 if t in boundary else 20})
        document, _ = self.document(query, host=host)
        weather = document["weather"]
        self.assertEqual((24, 25, "ok"), (len(weather["hourly"]), len(weather["periods"]), weather["status"]))
        self.assertTrue(all(row["time"].endswith(":30:00+05:30") for row in weather["hourly"]))
        self.assertEqual(["overlaps_boundary"] + ["within_day"] * 23 + ["overlaps_boundary"],
                         [p["day_scope"] for p in weather["periods"]])
        opening, closing = weather["periods"][0], weather["periods"][-1]
        self.assertEqual(("2026-11-05T00:30:00+05:30", {"start": "2026-11-04T23:30:00+05:30", "end": "2026-11-05T00:30:00+05:30"}, 9.9, 99),
                         (opening["reference_time"], opening["interval"], opening["precipitation"], opening["precipitation_probability"]))
        self.assertEqual(("2026-11-06T00:30:00+05:30", {"start": "2026-11-05T23:30:00+05:30", "end": "2026-11-06T00:30:00+05:30"}, 9.9, 99),
                         (closing["reference_time"], closing["interval"], closing["precipitation"], closing["precipitation_probability"]))
        total = weather["summary"]["precipitation_total"]
        self.assertEqual({"value": 23.0, "start": "2026-11-05T00:30:00+05:30", "end": "2026-11-05T23:30:00+05:30",
                          "covers_full_local_day": False, "basis": "sum_of_intervals", "missing_intervals": 0}, total)
        self.assertEqual(20, weather["summary"]["precipitation_probability_max"])  # boundary 99 % never counts

    def test_dst_fold_and_skip_keep_exact_epochs_in_both_collections(self):
        for day, count, start_epoch in (("2026-11-01", 25, 1793505600), ("2026-03-08", 23, 1772946000)):
            with self.subTest(day=day):
                document, _ = self.document(fixed_query(day), host=OpenMeteoHost(values={"precipitation": 1.0}))
                weather = document["weather"]
                self.assertEqual((count, count, count), (document["day"]["expected_hours"], len(weather["hourly"]), len(weather["periods"])))
                self.assertEqual([start_epoch + 3600 * i for i in range(count)], [row["time_unix"] for row in weather["hourly"]])
                self.assertEqual([start_epoch + 3600 * (i + 1) for i in range(count)],
                                 [p["reference_time_unix"] for p in weather["periods"]])
                self.assertEqual((float(count), True, 0), (weather["summary"]["precipitation_total"]["value"],
                                                           weather["summary"]["precipitation_total"]["covers_full_local_day"],
                                                           weather["summary"]["precipitation_total"]["missing_intervals"]))
        document, _ = self.document(fixed_query("2026-11-01"))
        self.assertEqual(["2026-11-01T00:00:00-04:00", "2026-11-01T01:00:00-04:00", "2026-11-01T01:00:00-05:00", "2026-11-01T02:00:00-05:00"],
                         times(document["weather"]["hourly"])[:4])
        document, _ = self.document(fixed_query("2026-03-08"))
        self.assertEqual(["2026-03-08T00:00:00-05:00", "2026-03-08T01:00:00-05:00", "2026-03-08T03:00:00-04:00"],
                         times(document["weather"]["hourly"])[:3])

    def test_today_splits_kinds_at_retrieval_and_keeps_an_in_progress_period_probability(self):
        query = fixed_query("today", now=LATER)  # 10:40 EST on 2026-11-04
        document, _ = self.document(query, now=LATER)
        weather = document["weather"]
        self.assertEqual(("today", "mixed", "ok"), (document["day"]["relation"], weather["source"]["data_kind"], weather["status"]))
        self.assertEqual(["past_model_data"] * 11 + ["forecast"] * 13, [row["data_kind"] for row in weather["hourly"]])
        self.assertEqual(["past_model_data"] * 10 + ["forecast"] * 14, [p["data_kind"] for p in weather["periods"]])
        self.assertEqual([None] * 10 + [20] * 14, [p["precipitation_probability"] for p in weather["periods"]])
        elapsed = [f"2026-11-04T{h:02d}:00:00-05:00" for h in range(1, 11)]
        self.assertEqual({"precipitation_probability": {"not_applicable_past": elapsed}}, weather["field_availability"])
        # The 10:00 point has elapsed while the period ending 11:00 is still in progress: independent facts.
        self.assertEqual(("2026-11-04T10:00:00-05:00", "past_model_data"), (weather["hourly"][10]["time"], weather["hourly"][10]["data_kind"]))
        self.assertEqual(("2026-11-04T11:00:00-05:00", "forecast", 20), (
            weather["periods"][10]["reference_time"], weather["periods"][10]["data_kind"], weather["periods"][10]["precipitation_probability"]))
        self.assertEqual(20, weather["summary"]["precipitation_probability_max"])

    def test_rendered_within_day_values_reconcile_with_the_total_within_the_agreed_tolerance(self):
        for unit_system, rendered_cell, rendered_total, half_unit in (("metric", 0.1, 3.0, 0.05), ("imperial", 0.0, 0.12, 0.005)):
            with self.subTest(units=unit_system):
                query = fixed_query("tomorrow", units=unit_system)
                document, _ = self.document(query, host=OpenMeteoHost(values={"precipitation": 0.123}))
                periods = document["weather"]["periods"]
                total = document["weather"]["summary"]["precipitation_total"]["value"]
                self.assertEqual([rendered_cell] * 24, [p["precipitation"] for p in periods])
                self.assertEqual(rendered_total, total)
                gap = abs(total - math.fsum(p["precipitation"] for p in periods))
                self.assertGreater(gap, 0.0)                       # the tolerance is doing real work here
                self.assertLessEqual(gap, (24 + 1) * half_unit)

    def test_missing_closing_period_is_partial_despite_a_complete_point_series(self):
        query = fixed_query("tomorrow")
        document, _ = self.document(query, host=OpenMeteoHost(drop=[int(query.day.end.timestamp())]))
        weather = document["weather"]
        self.assertEqual((24, 23, "partial", "2026-11-05T23:00:00-05:00"), (
            len(weather["hourly"]), len(weather["periods"]), weather["status"], weather["periods"][-1]["reference_time"]))
        self.assertEqual({"value": 58.4, "start": "2026-11-05T00:00:00-05:00", "end": "2026-11-05T23:00:00-05:00",
                          "covers_full_local_day": False, "basis": "sum_of_intervals", "missing_intervals": 1},
                         weather["summary"]["precipitation_total"])                # 23 × 2.54 = 58.42
        self.assertEqual({}, weather["field_availability"])

    def test_horizon_tail_holes_are_keyed_by_time_and_reference_time(self):
        query = fixed_query("2026-11-12")                                           # today+8: no fallback in the chain
        document, _ = self.document(query, host=OpenMeteoHost(null_from=1794528000), fallback=False)  # 2026-11-13T00:00Z = 19:00 EST
        weather = document["weather"]
        self.assertEqual(("partial", 24, 24), (weather["status"], len(weather["hourly"]), len(weather["periods"])))
        point_times = [f"2026-11-12T{h:02d}:00:00-05:00" for h in range(19, 24)]
        period_times = point_times + ["2026-11-13T00:00:00-05:00"]
        self.assertEqual({**{field: {"provider_horizon": point_times} for field in POINT_FIELDS},
                          "condition": {"provider_horizon": point_times},
                          **{field: {"provider_horizon": period_times} for field in PERIOD_FIELDS}}, weather["field_availability"])
        self.assertEqual({"category": "unknown", "details": [], "label": None, "scheme": "wmo", "provider_code": None,
                          "provider_description": None}, weather["hourly"][-1]["condition"])
        total = weather["summary"]["precipitation_total"]
        self.assertEqual((6, False, "2026-11-12T18:00:00-05:00"), (total["missing_intervals"], total["covers_full_local_day"], total["end"]))
        self.assertEqual([("open-meteo", "selected", None)], outcomes(weather))

    def test_late_horizon_day_west_of_utc_is_truthfully_partial_without_invented_rows(self):
        query = fixed_query("2026-11-19")                                           # today+15; the host ends at UTC today+15
        document, _ = self.document(query, fallback=False)
        weather = document["weather"]
        self.assertEqual(("partial", 19, 18, "2026-11-19T18:00:00-05:00", 6, {}), (
            weather["status"], len(weather["hourly"]), len(weather["periods"]), weather["hourly"][-1]["time"],
            weather["summary"]["precipitation_total"]["missing_intervals"], weather["field_availability"]))

    def test_past_archive_day_has_structural_absences_and_no_probability_or_alerts(self):
        query = fixed_query("2015-06-15")
        document, network = self.document(query, host=OpenMeteoHost(undefined=("visibility", "uv_index")))
        weather = document["weather"]
        self.assertEqual(("past", "reanalysis", "archive", "ok"), (
            document["day"]["relation"], weather["source"]["data_kind"], weather["source"]["product"], weather["status"]))
        self.assertEqual({"visibility": {"not_in_dataset": ALL_ROWS}, "uv_index": {"not_in_dataset": ALL_ROWS},
                          "precipitation_probability": {"not_applicable_past": ALL_ROWS}}, weather["field_availability"])
        self.assertTrue(all(row["visibility"] is None for row in weather["hourly"]))
        self.assertTrue(all(p["uv_index"] is None and p["precipitation_probability"] is None for p in weather["periods"]))
        self.assertEqual((None, 10.0), (weather["summary"]["precipitation_probability_max"], weather["summary"]["temperature_max"]))
        self.assertEqual(("not_applicable", "past_date", []), (document["alerts"]["status"], document["alerts"]["reason"],
                                                               document["alerts"]["attempts"]))
        self.assertEqual(["air-quality-api.open-meteo.com", "archive-api.open-meteo.com"], network.contacted())
        self.assertEqual(("ok", "ok"), (document["air_quality"]["status"], document["status"]))  # not_applicable alerts never cost the top status

    def test_unit_mismatch_and_invalid_values_null_only_their_own_fields(self):
        query = fixed_query("tomorrow")
        odd = int(query.day.start.timestamp()) + 3 * 3600                          # the 03:00 row
        host = OpenMeteoHost(units={"wind_gusts_10m": "m/s"},
                             values={"cloud_cover": lambda t: "lots" if t == odd else 42})
        document, _ = self.document(query, host=host)
        weather = document["weather"]
        self.assertEqual("partial", weather["status"])
        self.assertEqual({"cloud_cover": {"invalid_value": ["2026-11-05T03:00:00-05:00"]},
                          "wind_gust": {"unit_mismatch": times(weather["periods"], "reference_time")}}, weather["field_availability"])
        self.assertEqual([42, 42, 42, None, 42], [row["cloud_cover"] for row in weather["hourly"][:5]])
        self.assertTrue(all(p["wind_gust"] is None and p["precipitation"] == 2.5 for p in weather["periods"]))
        self.assertEqual(10.0, weather["hourly"][3]["temperature"])
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)], outcomes(weather))

    def test_first_supported_day_in_tokyo_uses_negative_epochs_and_lists_the_edge_period(self):
        query = fixed_query("1940-01-01", TOKYO)
        document, _ = self.document(query)
        weather = document["weather"]
        self.assertEqual({"local_date": "1940-01-01", "relation": "past", "start": "1940-01-01T00:00:00+09:00",
                          "end": "1940-01-02T00:00:00+09:00", "expected_hours": 24}, document["day"])
        self.assertEqual(("partial", 15, "1940-01-01T09:00:00+09:00", -946771200), (
            weather["status"], len(weather["hourly"]), weather["hourly"][0]["time"], weather["hourly"][0]["time_unix"]))
        edge = weather["periods"][0]                                                 # 08:00-09:00 has no 08:00 point
        self.assertEqual(("1940-01-01T09:00:00+09:00", {"start": "1940-01-01T08:00:00+09:00", "end": "1940-01-01T09:00:00+09:00"},
                          "within_day", "reanalysis"), (edge["reference_time"], edge["interval"], edge["day_scope"], edge["data_kind"]))
        self.assertEqual((16, 8, "1940-01-02T00:00:00+09:00"), (len(weather["periods"]), weather["summary"]["precipitation_total"]["missing_intervals"],
                                                                 weather["periods"][-1]["reference_time"]))
        self.assertEqual(("unavailable", "before_dataset_start"), (document["air_quality"]["status"], document["air_quality"]["reason"]))


class FallbackBackendTests(OracleCase):
    """The same oracle over the real Visual Crossing adapter when Open-Meteo has failed."""

    def forced(self, query, vc_host, *, now=NOW, status=500):
        network = Network(weather=OpenMeteoHost(status=status), vc=vc_host)
        code, document = run_report(query, real_chains(network, query, now=now))
        self.assertConforms(document, code, query.units)
        return document, network, code

    def test_forced_fallback_today_keeps_unknown_bounds_and_provider_totals_truthful(self):
        query = fixed_query("today", TOKYO)                                          # 14:40 JST at NOW
        payload = vc_full_day(query, source_for=lambda local: "obs" if local.hour <= 13 else "fcst",
                              conditions_for=lambda local: "type_37, type_40" if local.hour == 15 else "type_43",
                              day_precip=3.6)
        document, _, code = self.forced(query, VisualCrossingHost(weather=payload))
        weather = document["weather"]
        self.assertEqual((0, "ok", "ok", "visual-crossing", "timeline", "mixed"), (
            code, document["status"], weather["status"], weather["source"]["provider"], weather["source"]["product"],
            weather["source"]["data_kind"]))
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "selected", None)], outcomes(weather))
        self.assertEqual({"basis": "requested_point", "latitude": 35.6762, "longitude": 139.6503, "elevation_m": None},
                         weather["source"]["spatial"])
        self.assertEqual(["observation"] * 14 + ["past_model_data"] + ["forecast"] * 9, [row["data_kind"] for row in weather["hourly"]])
        self.assertEqual(["obs"] * 14 + ["fcst"] * 10, [row["provider_kind"] for row in weather["hourly"]])
        self.assertEqual([row["data_kind"] for row in weather["hourly"]], [p["data_kind"] for p in weather["periods"]])
        self.assertTrue(all(p["interval"] is None and p["day_scope"] == "provider_unspecified" for p in weather["periods"]))
        self.assertEqual(times(weather["hourly"]), times(weather["periods"], "reference_time"))
        self.assertEqual([None] * 15 + [40] * 9, [p["precipitation_probability"] for p in weather["periods"]])
        self.assertEqual({"rain": {"not_in_dataset": ALL_ROWS},
                          "precipitation_probability": {"not_applicable_past": [f"2026-11-04T{h:02d}:00:00+09:00" for h in range(15)]}},
                         weather["field_availability"])
        self.assertEqual({"category": "thunderstorm", "details": ["hail"], "label": weather["hourly"][15]["condition"]["label"],
                          "scheme": "visualcrossing_type", "provider_code": "type_37, type_40", "provider_description": None},
                         weather["hourly"][15]["condition"])
        self.assertEqual("clear", weather["hourly"][0]["condition"]["category"])
        summary = weather["summary"]
        self.assertEqual({"value": 3.6, "start": "2026-11-04T00:00:00+09:00", "end": "2026-11-05T00:00:00+09:00",
                          "covers_full_local_day": True, "basis": "provider_daily_value", "missing_intervals": None},
                         summary["precipitation_total"])
        self.assertEqual(7.2, round(math.fsum(p["precipitation"] for p in weather["periods"]), 1))  # deliberately unequal, reported as is
        self.assertEqual(40, summary["precipitation_probability_max"])
        self.assertEqual("provider_unspecified", weather["semantics"]["precipitation"]["interval"])
        self.assertEqual(("none_reported", {"authority": "secondary_unverified", "provider": "visual-crossing", "basis": "provider_relay"}),
                         (document["alerts"]["status"], document["alerts"]["coverage"]))
        self.assertEqual([("visual-crossing", "selected", None)], outcomes(document["alerts"]))

    def test_fallback_keeps_two_rows_for_a_repeated_hour_and_negative_epochs_for_1940(self):
        query = fixed_query("2026-11-01")
        payload = vc_full_day(query, source_for=lambda local: "obs", day_source="obs")
        document, _, _ = self.forced(query, VisualCrossingHost(weather=payload))
        weather = document["weather"]
        self.assertEqual((25, "ok", "observation"), (len(weather["hourly"]), weather["status"], weather["source"]["data_kind"]))
        self.assertEqual(["2026-11-01T01:00:00-04:00", "2026-11-01T01:00:00-05:00"], times(weather["hourly"])[1:3])
        self.assertEqual([1793509200, 1793512800], [row["time_unix"] for row in weather["hourly"][1:3]])
        self.assertEqual([None] * 25, [p["precipitation_probability"] for p in weather["periods"]])  # observed rows: no chance
        query = fixed_query("1940-01-01", TOKYO)
        payload = vc_full_day(query, source_for=lambda local: "obs", day_source="obs")
        document, _, _ = self.forced(query, VisualCrossingHost(weather=payload))
        weather = document["weather"]
        self.assertEqual((24, "ok", -946803600, "1940-01-01T00:00:00+09:00", "observation"), (
            len(weather["hourly"]), weather["status"], weather["hourly"][0]["time_unix"], weather["hourly"][0]["time"],
            weather["hourly"][0]["data_kind"]))

    def test_compact_fallback_rows_are_rejected_not_guessed(self):
        query = fixed_query("tomorrow")
        hours = [vc_compact_hour(local.strftime("%H:%M:%S")) for local in day_hour_instants(query)]
        document, _, code = self.forced(query, VisualCrossingHost(weather=vc_timeline(query, hours)))
        weather = document["weather"]
        self.assertEqual((1, "failed", "unavailable", "unclassifiable_rows"), (code, document["status"], weather["status"], weather["reason"]))
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "failed", "unclassifiable_rows")], outcomes(weather))
        self.assertEqual(("ok", "none_active"), (document["air_quality"]["status"], document["alerts"]["status"]))

    def test_rate_limited_primary_falls_back_and_a_partial_primary_keeps_priority(self):
        query = fixed_query("tomorrow")
        document, network, code = self.forced(query, VisualCrossingHost(weather=vc_full_day(query)), status=429)
        self.assertEqual((0, "ok", [("open-meteo", "failed", "rate_limited"), ("visual-crossing", "selected", None)]),
                         (code, document["weather"]["status"], outcomes(document["weather"])))
        self.assertEqual(1, network.calls("api.open-meteo.com"))                      # never retried
        hole = int(query.day.start.timestamp()) + 5 * 3600
        network = Network(weather=OpenMeteoHost(values={"temperature_2m": lambda t: None if t == hole else 10.0}),
                          vc=VisualCrossingHost(weather=vc_full_day(query)))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        weather = document["weather"]
        self.assertEqual(("partial", {"temperature": {"provider_null": ["2026-11-05T05:00:00-05:00"]}}, None),
                         (weather["status"], weather["field_availability"], weather["hourly"][5]["temperature"]))
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)], outcomes(weather))
        self.assertEqual(0, network.calls("weather.visualcrossing.com"))             # nothing is filled from another provider


class AirQualityTests(OracleCase):
    def test_presented_index_and_category_agree_at_every_breakpoint(self):
        query = fixed_query("tomorrow")
        start = int(query.day.start.timestamp())
        raw = [0, 49.6, 50.4, 50.5, 100.4, 100.5, 150.4, 150.5, 200.4, 200.5, 300.4, 300.5, 500.4, 500.5, 999.6, 1234]
        host = OpenMeteoHost(values={"us_aqi": lambda t: raw[(t - start) // 3600] if (t - start) // 3600 < len(raw) else 52})
        network = Network(air_quality=host)
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        aq = document["air_quality"]
        self.assertEqual([0, 50, 50, 51, 100, 101, 150, 151, 200, 201, 300, 301, 500, 501, 1000, 1234],
                         [row["us_aqi"] for row in aq["hourly"][:16]])
        self.assertEqual(["good", "good", "good", "moderate", "moderate", "unhealthy_for_sensitive_groups",
                          "unhealthy_for_sensitive_groups", "unhealthy", "unhealthy", "very_unhealthy", "very_unhealthy",
                          "hazardous", "hazardous", "hazardous", "hazardous", "hazardous"], [row["category"] for row in aq["hourly"][:16]])
        self.assertEqual({"us_aqi_max": 1234, "category_at_max": "hazardous"}, aq["summary"])
        self.assertEqual(("ok", AQ_SCALE), (aq["status"], aq["scale"]))

    def test_structural_and_data_driven_reasons_and_their_effect_on_the_top_status(self):
        cases = (("2026-11-14", "beyond_provider_horizon", False, "ok"),        # today+10: no request, structurally out of range
                 ("2012-06-15", "before_dataset_start", False, "ok"),
                 ("2015-06-15", "no_data_for_date", True, "partial"),           # requested, all null
                 ("2026-11-07", "beyond_provider_horizon", True, "ok"))         # today+3, all null: horizon, still structural
        for day, reason, requested, top in cases:
            with self.subTest(day=day):
                query = fixed_query(day)
                network = Network(air_quality=OpenMeteoHost(values={"us_aqi": None}), weather=OpenMeteoHost())
                code, document = run_report(query, real_chains(network, query, fallback=False))
                self.assertConforms(document, code)
                aq = document["air_quality"]
                self.assertEqual(("unavailable", reason, [("open-meteo", "failed", reason)], top, 0),
                                 (aq["status"], aq["reason"], outcomes(aq), document["status"], code))
                self.assertEqual(requested, network.calls("air-quality-api.open-meteo.com") == 1)
        query = fixed_query("tomorrow")
        tail = int(query.day.start.timestamp()) + 20 * 3600
        network = Network(air_quality=OpenMeteoHost(null_from=tail))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        aq = document["air_quality"]
        self.assertEqual(("partial", 24, "partial"), (aq["status"], len(aq["hourly"]), document["status"]))
        tail_times = [f"2026-11-05T{h:02d}:00:00-05:00" for h in range(20, 24)]
        self.assertEqual({field: {"provider_horizon": tail_times} for field in ("us_aqi",) + POLLUTANTS}, aq["field_availability"])
        self.assertEqual((None, None), (aq["hourly"][-1]["us_aqi"], aq["hourly"][-1]["category"]))


class AlertsTests(OracleCase):
    """Plan §5.3 and the S1/S3 invariants through the real NWS and Visual Crossing adapters."""

    def run_alerts(self, *, country="US", nws_kind="empty", vc_alerts=(), vc_status=200, chain=None):
        query = fixed_query("tomorrow", country=country)
        network = Network(nws=NwsHost(nws_kind), vc=VisualCrossingHost(weather=vc_full_day(query), alerts=vc_alerts, status=vc_status))
        sources = real_chains(network, query)
        if chain is not None:
            sources["alerts"] = chain(network)
        code, document = run_report(query, sources)
        self.assertConforms(document, code)
        return document["alerts"], network, document

    def test_coverage_and_role_matrix(self):
        official_point = {"authority": "official", "provider": "nws", "basis": "country_and_point"}
        relay = {"authority": "secondary_unverified", "provider": "visual-crossing", "basis": "provider_relay"}
        cases = (
            ("US empty", dict(country="US"), "none_active", official_point,
             [("nws", "selected", None), ("visual-crossing", "not_started", None)], 0),
            ("US items", dict(country="US", nws_kind="items"), "active", official_point,
             [("nws", "selected", None), ("visual-crossing", "not_started", None)], 0),
            ("no country empty", dict(country=None), "none_reported", relay,
             [("nws", "usable_not_selected", None), ("visual-crossing", "selected", None)], 1),
            ("no country items", dict(country=None, nws_kind="items"), "active",
             {"authority": "official", "provider": "nws", "basis": None},
             [("nws", "selected", None), ("visual-crossing", "not_started", None)], 0),
            ("outside the set", dict(country="GB"), "none_reported", relay, [("visual-crossing", "selected", None)], 1),
            ("US out of bounds", dict(country="US", nws_kind="out_of_bounds"), "none_reported", relay,
             [("nws", "failed", "out_of_coverage"), ("visual-crossing", "selected", None)], 1),
            ("US other 400", dict(country="US", nws_kind="bad_request"), "none_reported", relay,
             [("nws", "failed", "provider_error"), ("visual-crossing", "selected", None)], 1),
            ("relay items", dict(country="GB", vc_alerts=[VC_ALERT]), "active", relay, [("visual-crossing", "selected", None)], 1),
        )
        for name, kwargs, status, coverage, attempts, relay_calls in cases:
            with self.subTest(case=name):
                alerts, network, _ = self.run_alerts(**kwargs)
                self.assertEqual((status, None, coverage, attempts), (alerts["status"], alerts["reason"], alerts["coverage"], outcomes(alerts)))
                self.assertEqual(relay_calls, sum(1 for r in network.requests
                                                  if r.url.host == "weather.visualcrossing.com" and r.url.params.get("include") == "alerts"))
                self.assertEqual("GB" != kwargs.get("country"), network.calls("api.weather.gov") == 1)

    def test_official_item_carries_every_field_verbatim(self):
        alerts, _, _ = self.run_alerts(nws_kind="items")
        self.assertEqual([{
            "id": "urn:oid:oracle.1", "event": "Flood Warning", "headline": "Flood Warning until further notice",
            "description": "Oracle description.", "instruction": "Oracle instruction.", "issuer": "NWS Boston MA",
            "severity": "Moderate", "urgency": "Expected", "certainty": "Likely", "message_type": "Update", "language": "en-US",
            "link": NWS_LINK, "sent": "2026-01-01T00:00:00-05:00", "effective": "2026-01-01T00:00:00-05:00",
            "onset": "2026-01-01T00:30:00-05:00", "expires": "2099-01-01T00:00:00-05:00", "ends": "2099-01-01T00:00:00-05:00",
            "in_effect_now": True, "overlaps_requested_day": True, "unavailable_fields": {}}], alerts["items"])
        self.assertEqual({"provider": "nws", "product": "alerts-active", "retrieved_at": alerts["as_of"], "issued_at": NWS_UPDATED},
                         alerts["source"])

    def test_relayed_item_names_every_null_field_and_infers_nothing(self):
        alerts, _, _ = self.run_alerts(country="GB", vc_alerts=[VC_ALERT])
        self.assertEqual([{
            "id": "oracle-vc-1", "event": "Allerta Verde", "headline": "Nessun Avviso", "description": "Nessun avviso in corso.",
            "instruction": None, "issuer": None, "severity": None, "urgency": None, "certainty": None, "message_type": None,
            "language": "it", "link": "https://example.invalid/alert/1", "sent": None, "effective": None,
            "onset": "2026-11-03T19:00:00-05:00", "expires": None, "ends": "2029-12-31T19:00:00-05:00",
            "in_effect_now": True, "overlaps_requested_day": True,
            "unavailable_fields": {field: "provider_field_absent" for field in RELAY_NULL_FIELDS}}], alerts["items"])
        self.assertEqual({"provider": "visual-crossing", "product": "timeline-alerts", "retrieved_at": "2026-11-04T05:40:12Z",
                          "issued_at": None}, alerts["source"])
        self.assertIn("not a substitute for official", alerts["attribution"])
        alerts, _, _ = self.run_alerts(country="GB", vc_alerts=None)                  # key absent: not an all-clear
        self.assertEqual(("unavailable", "invalid_payload", [("visual-crossing", "failed", "invalid_payload")]),
                         (alerts["status"], alerts["reason"], outcomes(alerts)))

    def test_genuine_out_of_coverage_survives_removal_and_nothing_is_fabricated(self):
        official_only = lambda network: [real_source("nws", nws.alerts, network, role="official", accepts_now=False)]
        alerts, _, _ = self.run_alerts(nws_kind="out_of_bounds", chain=official_only)
        self.assertEqual(("unavailable", "out_of_coverage", [("nws", "failed", "out_of_coverage")]),
                         (alerts["status"], alerts["reason"], outcomes(alerts)))
        alerts, _, _ = self.run_alerts(nws_kind="error", vc_status=503)
        self.assertEqual(("unavailable", "provider_error", [("nws", "failed", "provider_error"), ("visual-crossing", "failed", "provider_error")]),
                         (alerts["status"], alerts["reason"], outcomes(alerts)))
        alerts, _, _ = self.run_alerts(country=None, chain=official_only)              # only an ineligible body: no geography invented
        self.assertEqual(("unavailable", "provider_error", [("nws", "usable_not_selected", None)]),
                         (alerts["status"], alerts["reason"], outcomes(alerts)))
        alerts, _, document = self.run_alerts(chain=lambda network: [])
        self.assertEqual(("unavailable", "provider_error", []), (alerts["status"], alerts["reason"], alerts["attempts"]))
        self.assertEqual(("ok", "partial", {"authority": "none", "provider": None, "basis": None}),
                         (document["weather"]["status"], document["status"], alerts["coverage"]))

    def test_role_rules_hold_for_a_replacement_official_source(self):
        replacement = OracleAlertsBackend("none_reported", ("none", None))
        alerts, _, _ = self.run_alerts(country=None, chain=lambda network: [
            source_of(replacement, "official"), real_source("visual-crossing", visual_crossing.alerts, network, role="secondary")])
        self.assertEqual(("none_reported", [("oracle-alerts", "usable_not_selected", None), ("visual-crossing", "selected", None)]),
                         (alerts["status"], outcomes(alerts)))
        secondary = OracleAlertsBackend("none_active", ("secondary_unverified", "provider_relay"))
        alerts, _, _ = self.run_alerts(country=None, chain=lambda network: [
            real_source("nws", nws.alerts, network, role="official", accepts_now=False), source_of(secondary, "secondary")])
        self.assertEqual(("unavailable", "provider_error", [("nws", "usable_not_selected", None), ("oracle-alerts", "usable_not_selected", None)]),
                         (alerts["status"], alerts["reason"], outcomes(alerts)))
        active = OracleAlertsBackend("active", ("official", None), items=[models.alert_item(
            as_of=NOW, window=fixed_query("tomorrow").day, id="oracle-2", event="Wind Advisory", headline="h", description="d",
            instruction="i", issuer="Oracle office", severity="Minor", urgency="Expected", certainty="Likely",
            message_type="Alert", language="en-US", link="https://example.invalid/2", sent=NOW, effective=NOW, onset=NOW,
            expires=NOW + timedelta(hours=48), ends=NOW + timedelta(hours=48))])
        alerts, _, _ = self.run_alerts(country=None, chain=lambda network: [
            source_of(active, "official"), real_source("visual-crossing", visual_crossing.alerts, network, role="secondary")])
        self.assertEqual(("active", {"authority": "official", "provider": "oracle-alerts", "basis": None},
                          [("oracle-alerts", "selected", None), ("visual-crossing", "not_started", None)]),
                         (alerts["status"], alerts["coverage"], outcomes(alerts)))
        # Item times keep the offset the source supplied (here UTC); the span [NOW, NOW+48h] contains as_of = NOW.
        self.assertEqual(("oracle-2", "2026-11-04T05:40:12+00:00", True, True, {}), (
            alerts["items"][0]["id"], alerts["items"][0]["onset"], alerts["items"][0]["in_effect_now"],
            alerts["items"][0]["overlaps_requested_day"], alerts["items"][0]["unavailable_fields"]))


class ReplacementTests(OracleCase):
    """A separately implemented backend yields the same consumer-visible document; only provenance differs."""
    PROVENANCE = ("weather.source", "weather.attribution", "attempts.provider", "attempts.elapsed_ms", "alerts.as_of",
                  "alerts.source.retrieved_at")

    @staticmethod
    def normalized(document) -> dict:
        copy = json.loads(json.dumps(document))
        copy["weather"]["source"] = copy["weather"]["attribution"] = "<provenance>"
        for kind in ("weather", "air_quality", "alerts"):
            for attempt in copy[kind]["attempts"]:
                attempt["provider"], attempt["elapsed_ms"] = "<provenance>", 0
        copy["alerts"]["as_of"] = copy["alerts"]["source"]["retrieved_at"] = "<provenance>"
        return copy

    def test_replacement_backend_matches_the_real_adapter_except_provenance(self):
        for unit_system in UNIT_SYSTEMS:
            with self.subTest(units=unit_system):
                query = fixed_query("tomorrow", units=unit_system)
                network = Network()
                code_om, with_om = run_report(query, {**real_chains(network, query, fallback=False)})
                replacement = OracleWeatherBackend()
                chains = real_chains(Network(), query, fallback=False)
                chains["weather"] = [source_of(replacement)]
                code_new, with_new = run_report(query, chains)
                self.assertConforms(with_om, code_om, unit_system)
                self.assertConforms(with_new, code_new, unit_system)
                self.assertEqual((1, 0, 0), (replacement.calls, code_om, code_new))
                self.assertEqual(self.normalized(with_om), self.normalized(with_new))
                self.assertEqual(("open-meteo", "oracle-replacement"), (with_om["weather"]["source"]["provider"],
                                                                        with_new["weather"]["source"]["provider"]))
                self.assertEqual(([("open-meteo", "selected", None)], [("oracle-replacement", "selected", None)]),
                                 (outcomes(with_om["weather"]), outcomes(with_new["weather"])))
                self.assertEqual(RENDERED_POINT[unit_system], {f: with_new["weather"]["hourly"][0][f] for f in POINT_FIELDS})

    def test_replacement_today_splits_kinds_like_the_real_adapter(self):
        query = fixed_query("today", now=LATER)
        network = Network()
        _, with_om = run_report(query, real_chains(network, query, now=LATER, fallback=False))
        chains = real_chains(network, query, now=LATER, fallback=False)
        chains["weather"] = [source_of(OracleWeatherBackend(retrieved_at=LATER))]
        code, with_new = run_report(query, chains)
        self.assertConforms(with_new, code)
        self.assertEqual(self.normalized(with_om), self.normalized(with_new))
        self.assertEqual("mixed", with_new["weather"]["source"]["data_kind"])

    def test_replacement_through_the_command_line_changes_no_schema_units_or_exit_code(self):
        replacement = OracleWeatherBackend()
        network = Network()

        def chains(query):
            return {"weather": [source_of(replacement)],
                    "air_quality": [report.Source("open-meteo", lambda client, query: open_meteo.air_quality(network.make_client(2.5), query))],
                    "alerts": [report.Source("nws", lambda client, query: nws.alerts(network.make_client(2.5), query), role="official")]}

        for unit_system in UNIT_SYSTEMS:
            with self.subTest(units=unit_system), patch.object(report, "default_sources", chains):
                code, document = run_cli(FullCommandTests.ARGS + ["--units", unit_system], Network())
                self.assertConforms(document, code, unit_system)
                self.assertEqual((0, "ok", UNITS[unit_system], [("oracle-replacement", "selected", None)]),
                                 (code, document["status"], document["units"], outcomes(document["weather"])))
                self.assertEqual(RENDERED_PERIOD[unit_system], {f: document["weather"]["periods"][0][f] for f in PERIOD_FIELDS})
        failing = OracleWeatherBackend(fail="provider_timeout")
        with patch.object(report, "default_sources", lambda query: {**chains(query), "weather": [source_of(failing)]}):
            code, document = run_cli(FullCommandTests.ARGS, Network())
        self.assertConforms(document, code)
        self.assertEqual((1, "failed", "unavailable", "provider_timeout", [("oracle-replacement", "failed", "provider_timeout")]), (
            code, document["status"], document["weather"]["status"], document["weather"]["reason"], outcomes(document["weather"])))


class IndependentSectionTests(OracleCase):
    def test_each_section_fails_on_its_own_and_only_weather_moves_the_exit_code(self):
        query = fixed_query("tomorrow")
        network = Network(air_quality=OpenMeteoHost(status=500))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        self.assertEqual((0, "partial", "ok", "unavailable", "provider_error", "none_active"), (
            code, document["status"], document["weather"]["status"], document["air_quality"]["status"],
            document["air_quality"]["reason"], document["alerts"]["status"]))
        network = Network(nws=NwsHost("error"), vc=VisualCrossingHost(weather=vc_full_day(query), status=503))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        self.assertEqual((0, "partial", "ok", "ok", "unavailable"), (
            code, document["status"], document["weather"]["status"], document["air_quality"]["status"], document["alerts"]["status"]))
        network = Network(weather=OpenMeteoHost(status=500), vc=VisualCrossingHost(weather=None))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        self.assertEqual((1, "failed", "unavailable", "ok", 24, "none_active"), (
            code, document["status"], document["weather"]["status"], document["air_quality"]["status"],
            len(document["air_quality"]["hourly"]), document["alerts"]["status"]))
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "failed", "provider_error")],
                         outcomes(document["weather"]))


class ConditionProvenanceTests(OracleCase):
    """Plan §4.5 through the real adapters and the coordinator (R8 semantic oracle).

    Every other field is complete, air quality comes from the real Open-Meteo adapter, alerts
    from the real NWS adapter, and a healthy Visual Crossing host stands by so that priority is
    observable: a usable primary stays selected whatever its conditions. Expected objects are
    typed from the contract tables, never read back from the result.
    """
    T = staticmethod(lambda hour: f"2026-11-05T{hour:02d}:00:00-05:00")
    TOMORROW = [f"2026-11-05T{hour:02d}:00:00-05:00" for hour in range(24)]
    START = 1793854800                                                   # 2026-11-05T00:00:00-05:00
    VC_MISSING = {**BARE_UNKNOWN, "scheme": "visualcrossing_type"}       # the request fixes the scheme

    def open_meteo(self, host, *, units="metric"):
        query = fixed_query("tomorrow", units=units)
        network = Network(weather=host, vc=VisualCrossingHost(weather=vc_full_day(query)))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code, units)
        return document, network, code

    def visual_crossing(self, build, *, units="metric"):
        query = fixed_query("tomorrow", units=units)
        network = Network(weather=OpenMeteoHost(status=500), vc=VisualCrossingHost(weather=build(query)))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code, units)
        return document, network, code

    def assertSectionsIntact(self, document, code, *, weather_status):
        """Exit 0, the top status following the weather section alone, air quality and alerts untouched."""
        weather = document["weather"]
        self.assertEqual((0, weather_status, weather_status, None, 24, 24), (
            code, document["status"], weather["status"], weather["reason"], len(weather["hourly"]), len(weather["periods"])))
        self.assertTrue(all(row[field] is not None for row in weather["hourly"] for field in POINT_FIELDS))
        self.assertEqual(("ok", 24, 52, "moderate"), (
            document["air_quality"]["status"], len(document["air_quality"]["hourly"]),
            document["air_quality"]["summary"]["us_aqi_max"], document["air_quality"]["summary"]["category_at_max"]))
        self.assertEqual(("none_active", {"authority": "official", "provider": "nws", "basis": "country_and_point"}),
                         (document["alerts"]["status"], document["alerts"]["coverage"]))

    def assertPrimaryKept(self, document, network, code, *, weather_status, units="metric"):
        self.assertSectionsIntact(document, code, weather_status=weather_status)
        weather = document["weather"]
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)], outcomes(weather))
        self.assertEqual(0, network.calls("weather.visualcrossing.com"))
        self.assertEqual(RENDERED_POINT[units], {field: weather["hourly"][0][field] for field in POINT_FIELDS})

    def assertFallbackSelected(self, document, code, *, weather_status, units="metric"):
        self.assertSectionsIntact(document, code, weather_status=weather_status)
        weather = document["weather"]
        self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "selected", None)], outcomes(weather))
        self.assertEqual(("visual-crossing", "timeline", 12.5 if units == "metric" else 54.5),
                         (weather["source"]["provider"], weather["source"]["product"], weather["hourly"][0]["temperature"]))

    @staticmethod
    def conditions(weather) -> list:
        return [row["condition"] for row in weather["hourly"]]

    @staticmethod
    def with_text(condition: dict) -> dict:
        """The object with our label text, which the tables do not fix, reduced to its presence."""
        return {**condition, "label": None if condition["label"] is None else "<text>"}

    # -- Open-Meteo: unverified, missing, structural, invalid, unmapped

    def test_unverified_label_is_unit_mismatch_at_every_point_and_the_primary_keeps_priority(self):
        unverified = {**BARE_UNKNOWN, "provider_code": "2"}      # raw code kept, no scheme claimed, nothing derived
        for name, host in (("near-miss label", OpenMeteoHost(units={"weather_code": "WMO code"})),
                           ("missing label", OpenMeteoHost(unlabelled=("weather_code",)))):
            for units in UNIT_SYSTEMS:
                with self.subTest(case=name, units=units):
                    document, network, code = self.open_meteo(host, units=units)
                    self.assertPrimaryKept(document, network, code, weather_status="partial", units=units)
                    weather = document["weather"]
                    self.assertEqual({"condition": {"unit_mismatch": self.TOMORROW}}, weather["field_availability"])
                    self.assertEqual([unverified] * 24, self.conditions(weather))

    def test_null_codes_are_missing_and_become_horizon_only_in_an_established_tail(self):
        missing = {**BARE_UNKNOWN, "scheme": "wmo"}               # verified label, no value
        at_05, tail = self.START + 5 * 3600, self.START + 20 * 3600
        cases = (("one null", {"weather_code": lambda t: None if t == at_05 else 2}, [self.T(5)]),
                 ("all null", {"weather_code": None}, self.TOMORROW),
                 ("code-only tail", {"weather_code": lambda t: None if t >= tail else 2}, [self.T(h) for h in range(20, 24)]))
        for name, values, missing_times in cases:
            with self.subTest(case=name):
                document, network, code = self.open_meteo(OpenMeteoHost(values=values))
                self.assertPrimaryKept(document, network, code, weather_status="partial")
                weather = document["weather"]
                self.assertEqual({"condition": {"provider_null": missing_times}}, weather["field_availability"])
                self.assertEqual([missing if time in missing_times else CONDITION_WMO_2 for time in self.TOMORROW],
                                 self.conditions(weather))
        # Only a tail where the key field itself ends is the provider's horizon; the condition follows it then.
        document, network, code = self.open_meteo(OpenMeteoHost(null_from=tail))
        weather = document["weather"]
        self.assertEqual((0, "partial", {"provider_horizon": [self.T(h) for h in range(20, 24)]}), (
            code, weather["status"], weather["field_availability"]["condition"]))
        self.assertEqual([CONDITION_WMO_2] * 20 + [missing] * 4, self.conditions(weather))
        self.assertEqual([("open-meteo", "selected", None), ("visual-crossing", "not_started", None)], outcomes(weather))

    def test_a_null_cell_under_a_bad_label_is_unverified_never_missing(self):
        at_05 = self.START + 5 * 3600
        one_null = {"weather_code": lambda t: None if t == at_05 else 2}
        cases = (("near-miss label, one null", OpenMeteoHost(units={"weather_code": "WMO code"}, values=one_null),
                  [BARE_UNKNOWN if time == self.T(5) else {**BARE_UNKNOWN, "provider_code": "2"} for time in self.TOMORROW]),
                 ("missing label, all null", OpenMeteoHost(unlabelled=("weather_code",), values={"weather_code": None}),
                  [BARE_UNKNOWN] * 24))
        for name, host, expected in cases:
            with self.subTest(case=name):
                document, network, code = self.open_meteo(host)
                self.assertPrimaryKept(document, network, code, weather_status="partial")
                weather = document["weather"]
                self.assertEqual({"condition": {"unit_mismatch": self.TOMORROW}}, weather["field_availability"])
                self.assertEqual(expected, self.conditions(weather))

    def test_a_dataset_without_the_column_is_structural_and_the_day_stays_ok(self):
        # The ``undefined`` all-null pattern is settled as structural before its label is read.
        for name, host in (("omitted column", OpenMeteoHost(omit=("weather_code",))),
                           ("undefined label, all null", OpenMeteoHost(undefined=("weather_code",)))):
            for units in UNIT_SYSTEMS:
                with self.subTest(case=name, units=units):
                    document, network, code = self.open_meteo(host, units=units)
                    self.assertPrimaryKept(document, network, code, weather_status="ok", units=units)
                    weather = document["weather"]
                    self.assertEqual({"condition": {"not_in_dataset": ALL_ROWS}}, weather["field_availability"])
                    self.assertEqual([BARE_UNKNOWN] * 24, self.conditions(weather))

    def test_malformed_cells_are_invalid_value_and_integral_floats_are_accepted(self):
        malformed = {self.START + 3 * 3600: True, self.START + 9 * 3600: "3", self.START + 13 * 3600: 2.5,
                     self.START + 17 * 3600: -0.5}
        raw = {self.T(3): "True", self.T(9): "3", self.T(13): "2.5", self.T(17): "-0.5"}
        host = OpenMeteoHost(values={"weather_code": lambda t: malformed.get(t, 2.0)})
        for units in UNIT_SYSTEMS:
            with self.subTest(units=units):
                document, network, code = self.open_meteo(host, units=units)
                self.assertPrimaryKept(document, network, code, weather_status="partial", units=units)
                weather = document["weather"]
                self.assertEqual({"condition": {"invalid_value": list(raw)}}, weather["field_availability"])
                self.assertEqual([{**BARE_UNKNOWN, "scheme": "wmo", "provider_code": raw[time]} if time in raw else CONDITION_WMO_2
                                  for time in self.TOMORROW], self.conditions(weather))     # 2.0 is the code 2

    def test_unlisted_integral_codes_are_unmapped_without_a_hole_or_a_range_limit(self):
        unlisted = {self.START + 2 * 3600: -1, self.START + 8 * 3600: 7, self.START + 14 * 3600: HUGE_CODE,
                    self.START + 20 * 3600: 100}
        raw = {self.T(2): "-1", self.T(8): "7", self.T(14): "1" + "0" * 400, self.T(20): "100"}
        host = OpenMeteoHost(values={"weather_code": lambda t: unlisted.get(t, 2)})
        for units in UNIT_SYSTEMS:
            with self.subTest(units=units):
                document, network, code = self.open_meteo(host, units=units)
                self.assertPrimaryKept(document, network, code, weather_status="ok", units=units)
                weather = document["weather"]
                self.assertEqual({}, weather["field_availability"])
                self.assertEqual([{**BARE_UNKNOWN, "scheme": "wmo", "provider_code": raw[time]} if time in raw else CONDITION_WMO_2
                                  for time in self.TOMORROW], self.conditions(weather))

    # -- Visual Crossing selected as the fallback

    def test_visual_crossing_missing_and_malformed_conditions_are_accounted_at_their_instants(self):
        malformed = {5: 42, 7: "type_26, light rain", 9: "type_26,,type_42", 11: ["type_26"]}
        raw = {self.T(5): "42", self.T(7): "type_26, light rain", self.T(9): "type_26,,type_42", self.T(11): "['type_26']"}
        clear = {"category": "clear", "details": [], "label": "<text>", "scheme": "visualcrossing_type",
                 "provider_code": "type_43", "provider_description": None}
        missing_times = [self.T(1), self.T(2), self.T(3)]
        for units in UNIT_SYSTEMS:
            with self.subTest(units=units):
                document, _, code = self.visual_crossing(
                    lambda q: vc_custom_day(q, conditions_at={1: None, 3: "   ", **malformed}, drop_at={2: ("conditions",)}),
                    units=units)
                self.assertFallbackSelected(document, code, weather_status="partial", units=units)
                weather = document["weather"]
                self.assertEqual({"rain": {"not_in_dataset": ALL_ROWS},
                                  "condition": {"provider_null": missing_times, "invalid_value": list(raw)}},
                                 weather["field_availability"])
                expected = [self.VC_MISSING if time in missing_times else
                            {**self.VC_MISSING, "provider_code": raw[time]} if time in raw else clear for time in self.TOMORROW]
                self.assertEqual(expected, [self.with_text(condition) for condition in self.conditions(weather)])
                self.assertEqual(1, len({condition["label"] for condition in self.conditions(weather) if condition["label"]}))

    def test_visual_crossing_unlisted_and_intentionally_unknown_ids_create_no_hole(self):
        ids = {0: "type_100", 2: LONG_VC_ID, 4: "type_1000, type_26", 6: "type_27", 8: "type_28", 10: "type_29",
               12: "type_36", 14: "type_043", 16: "43", 18: "type_37, type_40", 20: "type_0", 22: "type_44"}

        def vc(category, details=(), label=None, code=None):
            return {"category": category, "details": list(details), "label": label, "scheme": "visualcrossing_type",
                    "provider_code": code, "provider_description": None}
        expected = {
            self.T(0): vc("unknown", code="type_100"), self.T(2): vc("unknown", code=LONG_VC_ID),
            self.T(4): vc("rain", ("light",), "<text>", "type_1000, type_26"),
            self.T(6): vc("unknown", ("sky_trend",), "<text>", "type_27"),
            self.T(8): vc("unknown", ("sky_trend",), "<text>", "type_28"),
            self.T(10): vc("unknown", ("sky_trend",), "<text>", "type_29"),
            self.T(12): vc("unknown", ("squalls",), "<text>", "type_36"),
            self.T(14): vc("clear", label="<text>", code="type_043"), self.T(16): vc("clear", label="<text>", code="43"),
            self.T(18): vc("thunderstorm", ("hail",), "<text>", "type_37, type_40"),
            self.T(20): vc("unknown", code="type_0"), self.T(22): vc("unknown", code="type_44")}
        document, _, code = self.visual_crossing(lambda q: vc_custom_day(q, conditions_at=ids))
        self.assertFallbackSelected(document, code, weather_status="ok")
        weather = document["weather"]
        self.assertEqual({"rain": {"not_in_dataset": ALL_ROWS}}, weather["field_availability"])
        conditions = self.conditions(weather)
        self.assertEqual([expected.get(time, vc("clear", label="<text>", code="type_43")) for time in self.TOMORROW],
                         [self.with_text(condition) for condition in conditions])
        # Each intentionally unknown ID keeps its own text; the trend IDs are three different statements.
        trend_labels = [conditions[hour]["label"] for hour in (6, 8, 10)]
        self.assertEqual(3, len(set(trend_labels)))
        self.assertTrue(all(isinstance(label, str) and label.strip() for label in trend_labels + [conditions[12]["label"]]))


class SourceStatisticsTests(OracleCase):
    """Plan §4.4: ``wind_gust`` and ``uv_index`` meanings are each source's own documented claim (R8)."""
    UNSPECIFIED = {"meaning": "provider_unspecified", "interval": "provider_unspecified"}

    def test_open_meteo_declares_the_documented_statistics_on_every_route(self):
        routes = (("tomorrow", "forecast", ()), ("2026-06-15", "historical-forecast", ()), ("2015-06-15", "archive", ("uv_index",)))
        for date_text, product, undefined in routes:
            with self.subTest(route=product):
                query = fixed_query(date_text)
                network = Network(weather=OpenMeteoHost(undefined=undefined))
                code, document = run_report(query, real_chains(network, query))
                self.assertConforms(document, code)
                weather = document["weather"]
                self.assertEqual((0, "ok", product, [("open-meteo", "selected", None), ("visual-crossing", "not_started", None)]),
                                 (code, weather["status"], weather["source"]["product"], outcomes(weather)))
                self.assertEqual(({"meaning": "maximum", "interval": "preceding_hour"}, {"meaning": "mean", "interval": "preceding_hour"}),
                                 (weather["semantics"]["wind_gust"], weather["semantics"]["uv_index"]))
                self.assertEqual([32.2] * 24, [period["wind_gust"] for period in weather["periods"]])
                # The statistic is a property of the field, the hole a property of this dataset: both stay stated.
                self.assertEqual([None if undefined else 2.1] * 24, [period["uv_index"] for period in weather["periods"]])
                self.assertEqual({"not_in_dataset": ALL_ROWS} if undefined else None, weather["field_availability"].get("uv_index"))

    def test_visual_crossing_fallback_declares_provider_unspecified_and_keeps_values_and_units(self):
        for units, gust, speed_unit in (("metric", 32.2, "km/h"), ("imperial", 20.0, "mph")):   # 32.18688 km/h is 20 mph exactly
            with self.subTest(units=units):
                query = fixed_query("tomorrow", units=units)
                payload = vc_custom_day(query, windgust=32.18688, uvindex=3.0)
                network = Network(weather=OpenMeteoHost(status=500), vc=VisualCrossingHost(weather=payload))
                code, document = run_report(query, real_chains(network, query))
                self.assertConforms(document, code, units)
                weather = document["weather"]
                self.assertEqual((0, "ok", "ok", "visual-crossing", speed_unit), (
                    code, document["status"], weather["status"], weather["source"]["provider"], document["units"]["wind_speed"]))
                self.assertEqual([("open-meteo", "failed", "provider_error"), ("visual-crossing", "selected", None)], outcomes(weather))
                semantics = weather["semantics"]
                self.assertEqual((SEMANTICS_KEYS, list(PERIOD_FIELDS)), (tuple(semantics), semantics["period_fields"]))
                self.assertEqual((self.UNSPECIFIED, self.UNSPECIFIED), (semantics["wind_gust"], semantics["uv_index"]))
                self.assertEqual({"provider_unspecified"}, {semantics[field]["interval"] for field in SEMANTICS_KEYS[1:]})
                self.assertEqual([(gust, 3.0)] * 24, [(period["wind_gust"], period["uv_index"]) for period in weather["periods"]])
                self.assertTrue(all(period["interval"] is None and period["day_scope"] == "provider_unspecified"
                                    for period in weather["periods"]))
                self.assertEqual({"rain": {"not_in_dataset": ALL_ROWS}}, weather["field_availability"])
                # A calm hour without ``windgust`` (U13) is an ordinary hole; the declaration is not withheld or changed.
                calm = vc_custom_day(query, windgust=32.18688, uvindex=3.0, drop_at={4: ("windgust",)})
                network = Network(weather=OpenMeteoHost(status=500), vc=VisualCrossingHost(weather=calm))
                code, document = run_report(query, real_chains(network, query))
                self.assertConforms(document, code, units)
                weather = document["weather"]
                self.assertEqual(("partial", {"rain": {"not_in_dataset": ALL_ROWS},
                                              "wind_gust": {"provider_null": ["2026-11-05T04:00:00-05:00"]}},
                                  None, self.UNSPECIFIED, 3.0), (
                    weather["status"], weather["field_availability"], weather["periods"][4]["wind_gust"],
                    weather["semantics"]["wind_gust"], weather["periods"][4]["uv_index"]))

    def test_replacement_declares_only_its_own_statistics_and_the_document_carries_them(self):
        both_unspecified = {"wind_gust": "provider_unspecified", "uv_index": "provider_unspecified"}
        mixed = {"wind_gust": "maximum", "uv_index": "provider_unspecified"}
        for declared in (OracleWeatherBackend.STATISTICS, both_unspecified, mixed):
            for units in UNIT_SYSTEMS:
                with self.subTest(declared=declared, units=units):
                    query = fixed_query("tomorrow", units=units)
                    chains = real_chains(Network(), query, fallback=False)
                    chains["weather"] = [source_of(OracleWeatherBackend(statistics=declared))]
                    code, document = run_report(query, chains)
                    self.assertConforms(document, code, units)
                    weather = document["weather"]
                    self.assertEqual((0, "ok", "oracle-replacement", {}), (
                        code, weather["status"], weather["source"]["provider"], weather["field_availability"]))
                    self.assertEqual(({"meaning": declared["wind_gust"], "interval": "preceding_hour"},
                                      {"meaning": declared["uv_index"], "interval": "preceding_hour"}),
                                     (weather["semantics"]["wind_gust"], weather["semantics"]["uv_index"]))
                    self.assertEqual([(RENDERED_PERIOD[units]["wind_gust"], 2.1)] * 24,
                                     [(period["wind_gust"], period["uv_index"]) for period in weather["periods"]])
        # The declaration is explicit: the canonical builder a replacement uses has no inherited default and
        # admits only the closed vocabularies, so a backend cannot leave the claim unstated or invent one.
        common = dict(interval="preceding_hour", probability_threshold=">0.1 mm", probability_basis="ensemble")
        with self.assertRaises(TypeError):
            models.semantics_block(**common)
        with self.assertRaises(TypeError):
            models.semantics_block(**common, gust_meaning="maximum")
        for gust, uv in (("instantaneous", "mean"), ("maximum", "maximum"), ("mean", "mean"), ("maximum", None)):
            with self.subTest(gust=gust, uv=uv), self.assertRaises(ValueError):
                models.semantics_block(**common, gust_meaning=gust, uv_meaning=uv)


class DocumentMutationTests(OracleCase):
    """The agreed mutations (plan §8, R8 row) applied to emitted documents: which ones the generic rules
    reject, with the problem they name, and which only a literal case pins."""

    def open_meteo(self, host):
        query = fixed_query("tomorrow")
        code, document = run_report(query, real_chains(Network(weather=host), query))
        self.assertConforms(document, code)
        return document, code

    def visual_crossing(self, build):
        query = fixed_query("tomorrow")
        network = Network(weather=OpenMeteoHost(status=500), vc=VisualCrossingHost(weather=build(query)))
        code, document = run_report(query, real_chains(network, query))
        self.assertConforms(document, code)
        return document, code

    @staticmethod
    def mutated(document, *mutations) -> dict:
        copy = json.loads(json.dumps(document))
        for mutate in mutations:
            mutate(copy)
        return copy

    def assertRejected(self, document, code, mutations, *fragments):
        problems = document_problems(self.mutated(document, *mutations), exit_code=code, unit_system="metric")
        self.assertTrue(problems, "the mutated document was accepted")
        for fragment in fragments:
            self.assertTrue(any(fragment in problem for problem in problems), f"{fragment!r} not named in {problems}")

    @staticmethod
    def claim_ok(document):
        document["weather"]["status"] = document["status"] = "ok"

    @staticmethod
    def claim_partial(document):
        document["weather"]["status"] = document["status"] = "partial"

    @staticmethod
    def delete_condition_causes(document):
        del document["weather"]["field_availability"]["condition"]

    def test_condition_mutations_are_rejected(self):
        unverified, code_u = self.open_meteo(OpenMeteoHost(units={"weather_code": "WMO code"}))
        missing, code_m = self.open_meteo(OpenMeteoHost(values={"weather_code": None}))
        self.assertEqual(("partial", "partial"), (unverified["weather"]["status"], missing["weather"]["status"]))
        # 1. Deleting the condition causes: the status no longer follows the holes, and once the status is
        #    falsified too, the missing objects' null provider_code has no explained absence.
        self.assertRejected(unverified, code_u, [self.delete_condition_causes], "status 'partial' does not follow")
        self.assertRejected(missing, code_m, [self.delete_condition_causes, self.claim_ok],
                            "condition at 2026-11-05T00:00:00-05:00: null provider_code without an explained absence")
        # 2. Falsely marking a condition-only partial section (and document) ok.
        self.assertRejected(unverified, code_u, [self.claim_ok], "status 'ok' does not follow rows, periods and holes")
        self.assertRejected(missing, code_m, [self.claim_ok], "status 'ok' does not follow rows, periods and holes")
        # 3. Restoring a confident label (or only its category) after a unit mismatch.
        def restore_label(document):
            document["weather"]["hourly"][5]["condition"] = dict(CONDITION_WMO_2)
        def restore_category(document):
            document["weather"]["hourly"][5]["condition"]["category"] = "partly_cloudy"
        self.assertRejected(unverified, code_u, [restore_label],
                            "condition at 2026-11-05T05:00:00-05:00 carries a derived category, label or details inside a hole")
        self.assertRejected(unverified, code_u, [restore_category], "carries a derived category, label or details inside a hole")
        # 4. Falsely marking an intentionally unknown mapped ID missing.
        sky, code_s = self.visual_crossing(lambda q: vc_custom_day(q, conditions_at={6: "type_27"}))
        at_06 = "2026-11-05T06:00:00-05:00"
        self.assertEqual(("ok", {"rain": {"not_in_dataset": ALL_ROWS}}, "type_27", ["sky_trend"]), (
            sky["weather"]["status"], sky["weather"]["field_availability"], sky["weather"]["hourly"][6]["condition"]["provider_code"],
            sky["weather"]["hourly"][6]["condition"]["details"]))
        def mark_missing(document):
            document["weather"]["field_availability"]["condition"] = {"provider_null": [at_06]}
        def strip_text(document):
            document["weather"]["hourly"][6]["condition"].update(label=None, details=[])
        def strip_code(document):
            document["weather"]["hourly"][6]["condition"]["provider_code"] = None
        self.assertRejected(sky, code_s, [mark_missing, self.claim_partial],
                            f"condition at {at_06} carries a derived category, label or details inside a hole")
        self.assertRejected(sky, code_s, [mark_missing, self.claim_partial, strip_text],
                            f"missing condition at {at_06} keeps a provider_code")
        # A complete rewrite as a provider null is, to a consumer, a provider null: the generic rules accept it
        # by design (one-directional provenance), and the literal type_27 case above is what pins it.
        rewritten = self.mutated(sky, mark_missing, self.claim_partial, strip_text, strip_code)
        self.assertEqual([], document_problems(rewritten, exit_code=code_s, unit_system="metric"))
        # Vocabulary and keying: a probability cause, a mapped object under a structural absence, a hole
        # naming no point instant.
        def probability_cause(document):
            document["weather"]["field_availability"]["condition"] = {"not_applicable_past": [at_06]}
        self.assertRejected(sky, code_s, [probability_cause], "condition cause 'not_applicable_past' is not a point hole cause")
        structural, code_st = self.open_meteo(OpenMeteoHost(omit=("weather_code",)))
        def mapped_under_structural(document):
            document["weather"]["hourly"][0]["condition"] = dict(CONDITION_WMO_2)
        self.assertRejected(structural, code_st, [mapped_under_structural],
                            "condition at 2026-11-05T00:00:00-05:00 is not the bare unknown under a structural absence")
        def half_hour_hole(document):
            document["weather"]["field_availability"]["condition"] = {"provider_null": ["2026-11-05T06:30:00-05:00"]}
        self.assertRejected(sky, code_s, [half_hour_hole, self.claim_partial], "condition hole 2026-11-05T06:30:00-05:00 names no time")

    def test_statistics_mutations_are_rejected(self):
        om, code_om = self.open_meteo(OpenMeteoHost())
        vc, code_vc = self.visual_crossing(vc_full_day)

        def declare(field, meaning):
            def mutate(document):
                document["weather"]["semantics"][field]["meaning"] = meaning
            return mutate
        # 5. Visual Crossing claiming statistics it does not establish.
        self.assertRejected(vc, code_vc, [declare("wind_gust", "maximum")],
                            "semantics wind_gust 'maximum': visual-crossing documents 'provider_unspecified'")
        self.assertRejected(vc, code_vc, [declare("uv_index", "mean")],
                            "semantics uv_index 'mean': visual-crossing documents 'provider_unspecified'")
        # 6. Open-Meteo disowning the statistics it documents.
        self.assertRejected(om, code_om, [declare("wind_gust", "provider_unspecified")],
                            "semantics wind_gust 'provider_unspecified': open-meteo documents 'maximum'")
        self.assertRejected(om, code_om, [declare("uv_index", "provider_unspecified")],
                            "semantics uv_index 'provider_unspecified': open-meteo documents 'mean'")
        # Outside the closed vocabularies, whatever the source.
        for field, meaning in (("wind_gust", "instantaneous"), ("wind_gust", "mean"), ("uv_index", "maximum"), ("uv_index", None)):
            for document, code in ((om, code_om), (vc, code_vc)):
                with self.subTest(field=field, meaning=meaning, provider=document["weather"]["source"]["provider"]):
                    self.assertRejected(document, code, [declare(field, meaning)], f"semantics {field}")
        # A replacement's declaration is its own: no documented claim exists for it, so swapping it inside the
        # vocabulary is not a consumer-visible contradiction; the replacement test pins what it declared.
        query = fixed_query("tomorrow")
        chains = real_chains(Network(), query, fallback=False)
        chains["weather"] = [source_of(OracleWeatherBackend())]
        code, replacement = run_report(query, chains)
        self.assertConforms(replacement, code)
        swapped = self.mutated(replacement, declare("wind_gust", "provider_unspecified"), declare("uv_index", "provider_unspecified"))
        self.assertEqual([], document_problems(swapped, exit_code=code, unit_system="metric"))


class StaticIndependenceTests(unittest.TestCase):
    """The expectations above are typed by hand: no production constant, builder-derived shape or shared helper is read."""
    FIXTURE_INTERFACES = {
        "cli": {"main"},
        "models": {"parse_query", "ProviderResult", "Availability", "weather_row", "weather_period", "interval_block",
                   "spatial_block", "source_block", "semantics_block", "accumulation_total", "weather_summary",
                   "weather_body", "alerts_body", "coverage_block", "alerts_source_block", "alert_item"},
        "nws": {"alerts"},
        "open_meteo": {"weather", "air_quality"},
        "report": {"run", "Source"},
        "transport": {"make_client"},
        "visual_crossing": {"weather", "alerts"},
        "conditions": {"from_wmo"},
    }

    def test_only_entry_points_and_builders_are_used_and_no_shared_helper_is_imported(self):
        tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
        used = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertNotIn("helpers", alias.name)
                    self.assertFalse(alias.name.startswith("packages.weather"), "bind production modules only through from-imports")
            elif isinstance(node, ast.ImportFrom):
                self.assertNotEqual("helpers", node.module)
                if node.module == "packages.weather":
                    for alias in node.names:
                        self.assertIn(alias.name, self.FIXTURE_INTERFACES, f"unexpected module {alias.name}")
                        self.assertIsNone(alias.asname)
                else:
                    self.assertFalse((node.module or "").startswith("packages.weather."),
                                     "production names are reached only as attributes of the listed modules")
            elif isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id in self.FIXTURE_INTERFACES:
                used.setdefault(node.value.id, set()).add(node.attr)
        modules = {"cli": cli, "conditions": conditions, "models": models, "nws": nws, "open_meteo": open_meteo,
                   "report": report, "transport": transport, "visual_crossing": visual_crossing}
        for module, names in used.items():
            self.assertLessEqual(names, self.FIXTURE_INTERFACES[module], f"{module} uses names outside the fixture allowlist")
            for name in names:
                self.assertFalse(name.isupper(), f"{module}.{name} is a constant")
                self.assertTrue(callable(getattr(modules[module], name)), f"{module}.{name} is not a callable interface")
        self.assertEqual(set(self.FIXTURE_INTERFACES), set(used), "every allowed module is actually used; keep the allowlist minimal")

    def test_literal_vocabularies_are_self_consistent(self):
        self.assertEqual(14, len(ROW_KEYS))
        self.assertEqual(12, len(PERIOD_KEYS))
        self.assertEqual(20, len(ALERT_ITEM_KEYS))
        self.assertEqual(11, len(REASONS))
        self.assertEqual(13, len(CATEGORIES))
        self.assertEqual(set(PARTIAL_CAUSES) | {"not_in_dataset", "not_applicable_past"}, set(CAUSES))
        self.assertEqual(set(UNITS["metric"]), set(UNITS["imperial"]))
        self.assertEqual({"percent_fields", "wind_direction", "pollutants", "us_aqi"},
                         {key for key in UNITS["metric"] if UNITS["metric"][key] == UNITS["imperial"][key]})

    def test_semantic_oracle_literals_are_self_consistent(self):
        self.assertEqual(set(PARTIAL_CAUSES), set(CONDITION_HOLE_CAUSES))
        self.assertEqual(CONDITION_KEYS, tuple(BARE_UNKNOWN))
        self.assertEqual({"open-meteo", "visual-crossing"}, set(SOURCE_STATISTICS))
        for claims in SOURCE_STATISTICS.values():
            self.assertEqual({"wind_gust", "uv_index"}, set(claims))
            for field, meaning in claims.items():
                self.assertIn(meaning, SEMANTICS_MEANINGS[field])
        self.assertEqual((401, 4301), (len(str(HUGE_CODE)), len(LONG_VC_ID) - len("type_")))


if __name__ == "__main__":
    unittest.main()
