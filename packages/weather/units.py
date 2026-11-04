"""Canonical metric values, raw-unit intake, output conversion and rounding.

Audience: weather adapters (intake) and the coordinator (serialization).

Canonical internal units are °C, km/h, mm, cm (snowfall and snow depth) and km.
Adapters convert provider values to canonical units once, through ``to_canonical``,
which also applies the field-level rejection rules: a wrong unit label gives
``unit_mismatch``; a bool, string or non-finite number gives ``invalid_value``.
Conversion to the requested output system and rounding happen once, at
serialization, through ``render_weather_body`` / ``render_air_quality_body``.
Summaries are computed from unrounded canonical values before rendering.
"""
from datetime import datetime
import math

from .timewindow import local_iso

UNIT_SYSTEMS = ("metric", "imperial")
CANONICAL_UNITS = {
    "temperature": "°C", "wind_speed": "km/h", "precipitation": "mm", "snowfall": "cm",
    "snow_depth": "cm", "visibility": "km", "percent_fields": "%", "wind_direction": "degrees",
    "pollutants": "µg/m³", "us_aqi": "index"}
IMPERIAL_UNITS = {
    **CANONICAL_UNITS, "temperature": "°F", "wind_speed": "mph", "precipitation": "in",
    "snowfall": "in", "snow_depth": "in", "visibility": "mi"}
# Convertible weather fields and their dimension. Percentages, degrees, UV and AQ values
# are never converted.
FIELD_DIMENSION = {
    "temperature": "temperature", "apparent_temperature": "temperature", "dew_point": "temperature",
    "wind_speed": "wind_speed", "wind_gust": "wind_speed",
    "precipitation": "precipitation", "rain": "precipitation",
    "snowfall": "snowfall", "snow_depth": "snow_depth", "visibility": "visibility"}
# Raw unit labels accepted per dimension and the factor to canonical. Open-Meteo reports
# snow depth in metres and visibility in metres; Visual Crossing (metric group) reports
# snow in centimetres and visibility in kilometres.
RAW_UNIT_FACTORS = {
    "temperature": {"°C": 1.0},
    "wind_speed": {"km/h": 1.0},
    "precipitation": {"mm": 1.0},
    "snowfall": {"cm": 1.0},
    "snow_depth": {"cm": 1.0, "m": 100.0},
    "visibility": {"km": 1.0, "m": 0.001}}
UNCONVERTED_UNITS = {
    "relative_humidity": "%", "cloud_cover": "%", "precipitation_probability": "%",
    "wind_direction": "°", "uv_index": ""}
KM_PER_MILE = 1.609344
MM_PER_INCH = 25.4
CM_PER_INCH = 2.54
# Output precision: (dimension or field) -> decimals per unit system; None means integer.
_DECIMALS = {
    "temperature": {"metric": 1, "imperial": 1},
    "wind_speed": {"metric": 1, "imperial": 1},
    "precipitation": {"metric": 1, "imperial": 2},
    "snowfall": {"metric": 1, "imperial": 2},
    "snow_depth": {"metric": 1, "imperial": 2},
    "visibility": {"metric": 1, "imperial": 1},
    "uv_index": {"metric": 1, "imperial": 1},
    "pollutant": {"metric": 1, "imperial": 1}}
_INTEGER_FIELDS = frozenset({"relative_humidity", "cloud_cover", "precipitation_probability",
                             "wind_direction", "us_aqi"})
POLLUTANTS = ("pm2_5", "pm10", "ozone", "nitrogen_dioxide", "sulphur_dioxide", "carbon_monoxide")
AQI_CATEGORIES = ("good", "moderate", "unhealthy_for_sensitive_groups", "unhealthy",
                  "very_unhealthy", "hazardous")


def units_block(units: str) -> dict:
    """The document's ``units`` object for a unit system."""
    if units not in UNIT_SYSTEMS:
        raise ValueError(f"unknown unit system {units!r}")
    return dict(IMPERIAL_UNITS if units == "imperial" else CANONICAL_UNITS)


def coerce_number(value):
    """``(number, None)`` for a finite int or float; ``(None, cause)`` otherwise.

    None is a provider null (``provider_null``); bools, strings, containers and
    non-finite numbers are ``invalid_value``.
    """
    if value is None:
        return None, "provider_null"
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None, "invalid_value"
    return value, None


def to_canonical(field: str, value, raw_unit):
    """Convert one provider value to canonical units.

    Returns ``(canonical_value, None)`` or ``(None, cause)`` with cause
    ``unit_mismatch`` (unknown raw unit for this field), ``invalid_value`` or
    ``provider_null``. Fields outside ``FIELD_DIMENSION`` must present their fixed
    label from ``UNCONVERTED_UNITS`` and are passed through unchanged.
    """
    dimension = FIELD_DIMENSION.get(field)
    if dimension is None:
        if field not in UNCONVERTED_UNITS:
            raise ValueError(f"unknown weather field {field!r}")
        if raw_unit != UNCONVERTED_UNITS[field]:
            return None, "unit_mismatch"
        return coerce_number(value)
    factor = RAW_UNIT_FACTORS[dimension].get(raw_unit) if isinstance(raw_unit, str) else None
    if factor is None:
        return None, "unit_mismatch"
    number, cause = coerce_number(value)
    if cause:
        return None, cause
    return number * factor if factor != 1.0 else number, None


def to_imperial(dimension: str, value):
    if value is None:
        return None
    if dimension == "temperature":
        return value * 9 / 5 + 32
    if dimension in ("wind_speed", "visibility"):
        return value / KM_PER_MILE
    if dimension == "precipitation":
        return value / MM_PER_INCH
    if dimension in ("snowfall", "snow_depth"):
        return value / CM_PER_INCH
    raise ValueError(f"unknown dimension {dimension!r}")


def convert(field: str, value, units: str):
    """Canonical value of ``field`` expressed in ``units`` (unrounded)."""
    dimension = FIELD_DIMENSION.get(field)
    if value is None or dimension is None or units == "metric":
        return value
    return to_imperial(dimension, value)


def round_output(field: str, value, units: str):
    """Round one rendered value: integers for percent/degree/index fields, else fixed decimals."""
    if value is None:
        return None
    if field in _INTEGER_FIELDS:
        return int(round(value))
    key = FIELD_DIMENSION.get(field) or ("pollutant" if field in POLLUTANTS else field)
    decimals = _DECIMALS.get(key, {}).get(units, 1)
    return round(float(value), decimals)


def render_value(field: str, value, units: str):
    return round_output(field, convert(field, value, units), units)


def aqi_category(us_aqi) -> str | None:
    """EPA US AQI category for an index value; above 500 stays ``hazardous``."""
    number, cause = coerce_number(us_aqi)
    if cause:
        return None
    for bound, name in ((50, "good"), (100, "moderate"), (150, "unhealthy_for_sensitive_groups"),
                        (200, "unhealthy"), (300, "very_unhealthy")):
        if number <= bound:
            return name
    return "hazardous"


def _render_time(value):
    return local_iso(value) if isinstance(value, datetime) else value


def _render_interval(interval):
    if interval is None:
        return None
    return {"start": _render_time(interval["start"]), "end": _render_time(interval["end"])}


def _render_availability(availability: dict) -> dict:
    rendered = {}
    for field, causes in availability.items():
        rendered[field] = {cause: rows if isinstance(rows, str) else [_render_time(t) for t in rows]
                           for cause, rows in causes.items()}
    return rendered


def _render_total(total, field, units):
    if total is None:
        return None
    rendered = dict(total)
    rendered["value"] = render_value(field, total["value"], units)
    rendered["start"] = _render_time(total["start"])
    rendered["end"] = _render_time(total["end"])
    return rendered


def render_weather_row(row: dict, units: str) -> dict:
    """JSON-ready copy of a canonical weather row in ``units``."""
    rendered = {}
    for key, value in row.items():
        if key == "time":
            rendered[key] = _render_time(value)
        elif key == "interval":
            rendered[key] = _render_interval(value)
        elif key in FIELD_DIMENSION or key in UNCONVERTED_UNITS:
            rendered[key] = render_value(key, value, units)
        elif key == "condition" and hasattr(value, "as_dict"):
            rendered[key] = value.as_dict()
        else:
            rendered[key] = value
    return rendered


def render_weather_summary(summary, units: str):
    if summary is None:
        return None
    rendered = dict(summary)
    for key in ("temperature_min", "temperature_max"):
        rendered[key] = render_value("temperature", summary.get(key), units)
    rendered["precipitation_probability_max"] = round_output(
        "precipitation_probability", summary.get("precipitation_probability_max"), units)
    rendered["precipitation_total"] = _render_total(summary.get("precipitation_total"), "precipitation", units)
    rendered["snowfall_total"] = _render_total(summary.get("snowfall_total"), "snowfall", units)
    return rendered


def render_weather_body(body: dict, units: str) -> dict:
    """JSON-ready copy of a weather section body: converted, rounded, times as ISO strings."""
    rendered = dict(body)
    rendered["summary"] = render_weather_summary(body.get("summary"), units)
    rendered["hourly"] = [render_weather_row(row, units) for row in body.get("hourly", [])]
    rendered["field_availability"] = _render_availability(body.get("field_availability", {}))
    return rendered


def render_air_quality_row(row: dict) -> dict:
    rendered = {}
    for key, value in row.items():
        if key == "time":
            rendered[key] = _render_time(value)
        elif key == "us_aqi" or key in POLLUTANTS:
            rendered[key] = round_output(key, value, "metric")
        else:
            rendered[key] = value
    return rendered


def render_air_quality_body(body: dict) -> dict:
    """JSON-ready copy of an air-quality body; pollutant units never change."""
    rendered = dict(body)
    summary = body.get("summary")
    if summary is not None:
        summary = dict(summary)
        summary["us_aqi_max"] = round_output("us_aqi", summary.get("us_aqi_max"), "metric")
    rendered["summary"] = summary
    rendered["hourly"] = [render_air_quality_row(row) for row in body.get("hourly", [])]
    rendered["field_availability"] = _render_availability(body.get("field_availability", {}))
    return rendered
