"""Canonical metric values, raw-unit intake, output conversion and rounding.

Audience: weather adapters (intake) and the coordinator (serialization).

Canonical internal units are °C, km/h, mm, cm (snowfall and snow depth) and km.
Adapters convert provider values to canonical units once, through ``to_canonical``,
which also applies the field-level rejection rules: a wrong unit label gives
``unit_mismatch``; a bool, string or non-finite number gives ``invalid_value``.
Conversion to the requested output system and rounding happen once, at
serialization, through ``render_weather_body`` / ``render_air_quality_body``.
Summaries are computed from unrounded canonical values before rendering.

Arithmetic is checked for finiteness where it happens, and large-integer conversion
errors never escape (plan §2.7): ``coerce_number`` rejects an integer too large for a
float, ``to_canonical`` checks the scaled value, ``finite_sum``/``finite_add`` guard
aggregation and ``rain + showers``, and ``render_cell`` checks conversion and
rounding. A non-finite individual value is an ``invalid_value`` hole (the body stays
usable, ``partial``); a non-finite aggregate raises ``NonFiniteAggregate`` so the
attempt fails with ``invalid_payload`` and a fallback remains eligible. No
plausibility range is imposed on accepted values.

``us_aqi`` is presented as an integer rounded to the nearest whole number with
halves upward; a row's ``category`` and the summary derive from that integer, so an
index and its category never disagree. Values above 500 stay ``hazardous``.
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
INVALID_VALUE = "invalid_value"


class NonFiniteAggregate(ValueError):
    """An aggregate (sum, extreme or rendered total) that is not a finite number.

    Raised where the aggregate is computed or rendered; the adapter (canonical
    aggregation) or the coordinator (requested-unit preparation, R3) turns it into
    that attempt's ``invalid_payload``.
    """


def units_block(units: str) -> dict:
    """The document's ``units`` object for a unit system."""
    if units not in UNIT_SYSTEMS:
        raise ValueError(f"unknown unit system {units!r}")
    return dict(IMPERIAL_UNITS if units == "imperial" else CANONICAL_UNITS)


# ---------------------------------------------------------------- finite arithmetic

def is_finite(value) -> bool:
    """True for a finite int or float that is not a bool.

    An integer too large to convert to a float is not finite: it cannot take part in
    float arithmetic, conversion or rounding without raising ``OverflowError``.
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def coerce_number(value):
    """``(number, None)`` for a finite int or float; ``(None, cause)`` otherwise.

    None is a provider null (``provider_null``); bools, strings, containers,
    non-finite numbers and oversized integers are ``invalid_value``.
    """
    if value is None:
        return None, "provider_null"
    if not is_finite(value):
        return None, INVALID_VALUE
    return value, None


def finite_add(left, right):
    """``left + right`` when both are finite and so is the sum; None otherwise."""
    if not (is_finite(left) and is_finite(right)):
        return None
    total = left + right
    return total if is_finite(total) else None


def finite_sum(values):
    """The exact float sum of finite numbers, or None when any term or the sum is not finite."""
    terms = list(values)
    if not all(is_finite(term) for term in terms):
        return None
    try:
        total = math.fsum(terms)
    except (OverflowError, ValueError):
        return None
    return total if math.isfinite(total) else None


def to_canonical(field: str, value, raw_unit):
    """Convert one provider value to canonical units.

    Returns ``(canonical_value, None)`` or ``(None, cause)`` with cause
    ``unit_mismatch`` (unknown raw unit for this field), ``invalid_value`` (including
    a scaled result that is not finite) or ``provider_null``. Fields outside
    ``FIELD_DIMENSION`` must present their fixed label from ``UNCONVERTED_UNITS`` and
    are passed through unchanged.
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
    if factor == 1.0:
        return number, None
    try:
        scaled = number * factor
    except OverflowError:
        return None, INVALID_VALUE
    return (scaled, None) if is_finite(scaled) else (None, INVALID_VALUE)


# ---------------------------------------------------------------- output conversion

def to_imperial(dimension: str, value):
    """The imperial value of a canonical quantity, or None when the result is not finite."""
    if value is None:
        return None
    try:
        if dimension == "temperature":
            result = value * 9 / 5 + 32
        elif dimension in ("wind_speed", "visibility"):
            result = value / KM_PER_MILE
        elif dimension == "precipitation":
            result = value / MM_PER_INCH
        elif dimension in ("snowfall", "snow_depth"):
            result = value / CM_PER_INCH
        else:
            raise ValueError(f"unknown dimension {dimension!r}")
    except OverflowError:
        return None
    return result if is_finite(result) else None


def convert(field: str, value, units: str):
    """Canonical value of ``field`` expressed in ``units`` (unrounded); None when not finite."""
    dimension = FIELD_DIMENSION.get(field)
    if value is None or dimension is None or units == "metric":
        return value
    return to_imperial(dimension, value)


def aqi_integer(value):
    """The presented US AQI: nearest whole number, halves upward; None for a non-number."""
    number, cause = coerce_number(value)
    if cause:
        return None
    return math.floor(number + 0.5)


def round_output(field: str, value, units: str):
    """Round one rendered value: integers for percent/degree/index fields, else fixed decimals.

    None when the value is None or cannot be rounded to a finite number.
    """
    if value is None:
        return None
    try:
        if field == "us_aqi":
            rounded = aqi_integer(value)
        elif field in _INTEGER_FIELDS:
            rounded = int(round(value))
        else:
            key = FIELD_DIMENSION.get(field) or ("pollutant" if field in POLLUTANTS else field)
            decimals = _DECIMALS.get(key, {}).get(units, 1)
            rounded = round(float(value), decimals)
    except (OverflowError, ValueError):
        return None
    return rounded if is_finite(rounded) else None


def render_cell(field: str, value, units: str):
    """``(rendered, None)`` for one canonical value in ``units``; ``(None, "invalid_value")``
    when a present value cannot be converted or rounded to a finite number."""
    if value is None:
        return None, None
    rendered = round_output(field, convert(field, value, units), units)
    if rendered is None:
        return None, INVALID_VALUE
    return rendered, None


def render_value(field: str, value, units: str):
    return render_cell(field, value, units)[0]


def aqi_category(us_aqi) -> str | None:
    """EPA US AQI category of the presented integer; above 500 stays ``hazardous``."""
    index = aqi_integer(us_aqi)
    if index is None:
        return None
    for bound, name in ((50, "good"), (100, "moderate"), (150, "unhealthy_for_sensitive_groups"),
                        (200, "unhealthy"), (300, "very_unhealthy")):
        if index <= bound:
            return name
    return "hazardous"


# ---------------------------------------------------------------- rendering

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


def _render_aggregate(name: str, field: str, value, units: str):
    """A summary value in ``units``; a present value that cannot be rendered fails the body."""
    rendered, cause = render_cell(field, value, units)
    if cause:
        raise NonFiniteAggregate(f"summary {name} cannot be rendered in {units} units")
    return rendered


def _render_total(total, field, units):
    if total is None:
        return None
    rendered = dict(total)
    rendered["value"] = _render_aggregate(f"{field}_total", field, total["value"], units)
    rendered["start"] = _render_time(total["start"])
    rendered["end"] = _render_time(total["end"])
    return rendered


def _render_entry(entry: dict, units: str, time_key: str, holes):
    """A JSON-ready copy of a point row or period; ``holes`` collects ``(field, rendered time)``."""
    rendered = {}
    key_time = _render_time(entry.get(time_key))
    for key, value in entry.items():
        if key == time_key:
            rendered[key] = key_time
        elif key == "interval":
            rendered[key] = _render_interval(value)
        elif key in FIELD_DIMENSION or key in UNCONVERTED_UNITS:
            rendered[key], cause = render_cell(key, value, units)
            if cause and holes is not None:
                holes.append((key, key_time))
        elif key == "condition" and hasattr(value, "as_dict"):
            rendered[key] = value.as_dict()
        else:
            rendered[key] = value
    return rendered


def render_weather_row(row: dict, units: str, holes=None) -> dict:
    """JSON-ready copy of a canonical point row in ``units``.

    A present value that cannot be rendered becomes None and, when ``holes`` is a
    list, ``(field, time)`` is appended to it.
    """
    return _render_entry(row, units, "time", holes)


def render_weather_period(period: dict, units: str, holes=None) -> dict:
    """JSON-ready copy of a canonical period in ``units``; holes are keyed by ``reference_time``."""
    return _render_entry(period, units, "reference_time", holes)


def render_weather_summary(summary, units: str):
    """JSON-ready summary; raises ``NonFiniteAggregate`` when a present aggregate cannot be rendered."""
    if summary is None:
        return None
    rendered = dict(summary)
    for key in ("temperature_min", "temperature_max"):
        rendered[key] = _render_aggregate(key, "temperature", summary.get(key), units)
    rendered["precipitation_probability_max"] = _render_aggregate(
        "precipitation_probability_max", "precipitation_probability", summary.get("precipitation_probability_max"), units)
    rendered["precipitation_total"] = _render_total(summary.get("precipitation_total"), "precipitation", units)
    rendered["snowfall_total"] = _render_total(summary.get("snowfall_total"), "snowfall", units)
    return rendered


def render_weather_body(body: dict, units: str) -> dict:
    """JSON-ready copy of a weather section body: converted, rounded, times as ISO strings.

    A point or period value that cannot be rendered in ``units`` is nulled and recorded
    as an ``invalid_value`` hole under its ``time``/``reference_time``, and the status
    becomes ``partial``; an aggregate that cannot be rendered raises
    ``NonFiniteAggregate`` (the attempt's ``invalid_payload``). The canonical body is
    never modified.
    """
    rendered = dict(body)
    holes = []
    rendered["summary"] = render_weather_summary(body.get("summary"), units)
    rendered["hourly"] = [render_weather_row(row, units, holes) for row in body.get("hourly", [])]
    rendered["periods"] = [render_weather_period(period, units, holes) for period in body.get("periods", [])]
    availability = _render_availability(body.get("field_availability", {}))
    for field, key_time in holes:
        causes = availability.setdefault(field, {})
        if causes.get(INVALID_VALUE) == "all_rows":
            continue
        causes.setdefault(INVALID_VALUE, []).append(key_time)
    rendered["field_availability"] = availability
    if holes and rendered.get("status") == "ok":
        rendered["status"] = "partial"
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
