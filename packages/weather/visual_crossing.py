"""Visual Crossing Timeline adapter: anonymous fallback weather and relayed alerts.

Audience: the coordinator (``report``) and this adapter's tests.

Both entry points follow the frozen adapter signature ``fetch(client, query) ->
ProviderResult`` and never raise for provider behaviour. Requests go to the fixed
no-key timeline host only, in the metric unit group, one local date per request
(range requests carry hours for two days only), with ``lang=id`` so ``conditions``
arrives as type IDs rather than text. The weather and alert requests are separate
so that one section's failure never touches the other.

Weather is a fallback for dates from 1940 through local today+7: later days showed a
midnight precipitation artifact in planning, and the anonymous forecast ends at +7.
Rows are classified strictly from ``datetimeEpoch`` and ``source``: ``obs`` is an
observation, ``fcst`` is model data split at ``retrieved_at`` so an elapsed instant is
never called a forecast, and anything else, including the "compact" response shape
that omits both keys, fails the attempt with ``unclassifiable_rows``. Instants come
from epochs only, so a repeated DST hour keeps two distinct rows. Each in-window hour
row becomes a point (instant-valued fields) and a period (plan §4.4) whose
``reference_time`` is the exact ``datetimeEpoch`` instant, never a parsed display
label. Visual Crossing does not document its hourly accumulation interval, so every
period has ``interval: null`` and ``day_scope: provider_unspecified``, and the
``wind_gust`` and ``uv_index`` statistics are declared ``provider_unspecified`` in
``semantics`` (plan §4.4) while their values are reported as given; the
classification and the elapsed-probability rule use the reference instant. The day's
totals are the provider's own daily values, which keep their stated full-day coverage
without establishing anything about the hourly periods (plan U4, U10, U12). Rainfall
is never inferred from the liquid-equivalent total or the precipitation type. The
``conditions`` value is validated per point (plan §4.5): absent, null or blank is a
``provider_null`` hole, anything but a well-formed list of ``type_<id>`` tokens is
``invalid_value`` with the raw string kept, listed IDs follow the mapping tables and
unlisted IDs are unmapped without a hole; structural absence is never asserted for
conditions from absence alone, and the condition object itself is never null.

Alerts are relayed text with ``secondary_unverified`` coverage: an empty list is
``none_reported``, never an all-clear, items may be non-hazards, no severity or
issuer is inferred, and ``link`` is display data that is never fetched.
"""
from datetime import timedelta
import math

from . import models, transport
from .conditions import visualcrossing_cell
from .models import Availability, ProviderResult
from .timewindow import (classify_model_row, epoch, instant_from_epoch, local_today, probability_applies,
                         section_data_kind, utc_now)
from .units import is_finite, to_canonical

PROVIDER = "visual-crossing"
TIMELINE_URL = "https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline"
WEATHER_PRODUCT = "timeline"
ALERTS_PRODUCT = "timeline-alerts"
MAX_FORECAST_DAYS = 7
DAY_SOURCES = frozenset({"obs", "fcst", "comb"})
HOUR_SOURCES = frozenset({"obs", "fcst"})
# Visual Crossing hour element -> (canonical field, raw unit label under unitGroup=metric).
HOUR_FIELDS = {
    "temp": ("temperature", "°C"), "feelslike": ("apparent_temperature", "°C"),
    "humidity": ("relative_humidity", "%"), "dew": ("dew_point", "°C"),
    "cloudcover": ("cloud_cover", "%"), "precipprob": ("precipitation_probability", "%"),
    "precip": ("precipitation", "mm"), "snow": ("snowfall", "cm"), "snowdepth": ("snow_depth", "cm"),
    "visibility": ("visibility", "km"), "windspeed": ("wind_speed", "km/h"),
    "windgust": ("wind_gust", "km/h"), "winddir": ("wind_direction", "°"), "uvindex": ("uv_index", "")}
# Only the elements the adapter reads; the day object carries the same names for its totals.
WEATHER_ELEMENTS = "datetime,datetimeEpoch,source,conditions," + ",".join(HOUR_FIELDS)
WEATHER_PARAMS = {"unitGroup": "metric", "include": "days,hours", "elements": WEATHER_ELEMENTS,
                  "lang": "id", "contentType": "json"}
ALERTS_PARAMS = {"unitGroup": "metric", "include": "alerts", "elements": "datetime", "contentType": "json"}
WEATHER_ATTRIBUTION = "Weather data by Visual Crossing (https://www.visualcrossing.com/)"
ALERTS_ATTRIBUTION = ("Alerts relayed by Visual Crossing (https://www.visualcrossing.com/); "
                      "not a substitute for official government warnings")
ALERT_TEXT_ELEMENTS = ("id", "event", "headline", "description", "language", "link")
ALERT_TIME_ELEMENTS = (("onset", "onsetEpoch"), ("ends", "endsEpoch"))
ALERT_FIELDS_NOT_PROVIDED = ("instruction", "issuer", "severity", "urgency", "certainty", "message_type",
                             "sent", "effective", "expires")
FIELD_ABSENT = "provider_field_absent"
INVALID_VALUE = "invalid_value"


def semantics() -> dict:
    """Period meanings Visual Crossing leaves unspecified: interval, probability, gust and UV statistics.

    Its hourly ``uvindex`` is documented as the exposure for that hour with no statistic,
    and its ``windgust`` as an instantaneous value whose hourly aggregation is not
    established, so both are ``provider_unspecified``: not a claim that the gust is
    never a maximum, and no reason to average, rescale or withhold the reported values.
    """
    return models.semantics_block(interval="provider_unspecified",
                                  probability_threshold="measurable, unspecified",
                                  probability_basis="provider_unspecified",
                                  gust_meaning="provider_unspecified", uv_meaning="provider_unspecified")


def weather_eligible(query: models.Query) -> bool:
    """True for local dates through today+``MAX_FORECAST_DAYS``; earlier dates are history."""
    today = local_today(query.now, query.day.tz)
    return query.day.local_date <= today + timedelta(days=MAX_FORECAST_DAYS)


def _budget(client, query: models.Query) -> float:
    """The attempt's remaining budget, carried by the coordinator's per-attempt client."""
    read = getattr(getattr(client, "timeout", None), "read", None)
    if isinstance(read, (int, float)) and not isinstance(read, bool) and math.isfinite(read) and read > 0:
        return float(read)
    return query.deadline


def _timeline_url(query: models.Query, local_date) -> str:
    return f"{TIMELINE_URL}/{query.latitude:.4f},{query.longitude:.4f}/{local_date.isoformat()}"


def _finite(value) -> bool:
    return is_finite(value)


# ---------------------------------------------------------------- weather

def weather(client, query: models.Query, *, now=utc_now) -> ProviderResult:
    """Fetch the requested local day; usable only when every in-window row is classified.

    ``now`` supplies ``retrieved_at`` (injectable for tests, as in ``transport``).
    """
    if not weather_eligible(query):
        return ProviderResult.failure(PROVIDER, "beyond_provider_horizon",
                                      f"Visual Crossing weather is used only through local today+{MAX_FORECAST_DAYS}")
    result = transport.get_json(client, _timeline_url(query, query.day.local_date), params=WEATHER_PARAMS,
                                budget_seconds=_budget(client, query), now=now)
    if not result.ok:
        return ProviderResult.failure(PROVIDER, result.reason, result.detail)
    return normalize_weather(result.body, query, result.retrieved_at)


def _select_day(body, query: models.Query):
    """``(day, None)`` for the single day labelled with the requested date, else ``(None, failure)``."""
    if not isinstance(body, dict) or not isinstance(body.get("days"), list):
        return None, ProviderResult.failure(PROVIDER, "invalid_payload", "days is not a list")
    if not all(isinstance(day, dict) for day in body["days"]):
        return None, ProviderResult.failure(PROVIDER, "invalid_payload", "a day is not an object")
    label = query.day.local_date.isoformat()
    matching = [day for day in body["days"] if day.get("datetime") == label]
    if len(matching) > 1:
        return None, ProviderResult.failure(PROVIDER, "invalid_payload", "requested date repeated")
    if not matching:
        return None, ProviderResult.failure(PROVIDER, "no_data_for_date", "no day for the requested date")
    return matching[0], None


def _classified_hours(day, query: models.Query):
    """``(hours, None)`` as ``(instant, source, hour)`` sorted by epoch, else ``(None, failure)``.

    Rows outside the local day are ignored; a row without an epoch cannot be placed
    and makes the attempt unclassifiable, as does any in-window row whose ``source``
    is not ``obs`` or ``fcst``.
    """
    raw = day.get("hours")
    if raw is None:
        raw = []
    if not isinstance(raw, list) or not all(isinstance(hour, dict) for hour in raw):
        return None, ProviderResult.failure(PROVIDER, "invalid_payload", "hours is not a list of objects")
    if len(raw) > models.MAX_HOURLY_ROWS:
        return None, ProviderResult.failure(PROVIDER, "invalid_payload", f"{len(raw)} hourly rows")
    hours = []
    for hour in raw:
        if hour.get("datetimeEpoch") is None:
            return None, ProviderResult.failure(PROVIDER, "unclassifiable_rows", "hour without datetimeEpoch")
        instant = instant_from_epoch(hour["datetimeEpoch"])
        if instant is None:
            return None, ProviderResult.failure(PROVIDER, "invalid_payload", "datetimeEpoch is not an epoch second")
        if not query.day.contains(instant):
            continue
        source = hour.get("source")
        if source not in HOUR_SOURCES:
            return None, ProviderResult.failure(PROVIDER, "unclassifiable_rows", f"hour source {source!r}")
        hours.append((instant, source, hour))
    hours.sort(key=lambda item: epoch(item[0]))
    if any(epoch(a[0]) == epoch(b[0]) for a, b in zip(hours, hours[1:])):
        return None, ProviderResult.failure(PROVIDER, "invalid_payload", "duplicate datetimeEpoch")
    return hours, None


def _entries(instant, source, hour, query: models.Query, retrieved_at, availability: Availability):
    """``(point row, period)`` for one classified hour row; both keyed by the same exact instant."""
    window = query.day
    time = window.localize(instant)
    if source == "obs":
        kind = "observation"
    else:
        kind = classify_model_row(time, retrieved_at, window.relation, "past_model_data")
    point, period = {}, {}
    for element, (field, raw_unit) in HOUR_FIELDS.items():
        target = period if field in models.WEATHER_PERIOD_FIELDS else point
        if field == "precipitation_probability" and (source == "obs" or not probability_applies(time, retrieved_at)):
            target[field] = None
            availability.hole(field, "not_applicable_past", time)
            continue
        value, cause = to_canonical(field, hour.get(element), raw_unit)
        target[field] = value
        if cause:
            availability.hole(field, cause, time)
    condition, cause = visualcrossing_cell(hour.get("conditions"))
    if cause:
        availability.hole("condition", cause, time)
    row = models.weather_row(time, data_kind=kind, provider_kind=source, condition=condition, **point)
    return row, models.weather_period(time, data_kind=kind, day_scope="provider_unspecified", interval=None,
                                      provider_kind=source, **period)


def normalize_weather(body, query: models.Query, retrieved_at) -> ProviderResult:
    """Turn one parsed timeline response into a canonical weather result."""
    day, failure = _select_day(body, query)
    if failure:
        return failure
    if day.get("source") not in DAY_SOURCES:
        return ProviderResult.failure(PROVIDER, "unclassifiable_rows", f"day source {day.get('source')!r}")
    hours, failure = _classified_hours(day, query)
    if failure:
        return failure
    availability = Availability()
    availability.structural("rain", "not_in_dataset")
    rows, periods = [], []
    for instant, source, hour in hours:
        row, period = _entries(instant, source, hour, query, retrieved_at, availability)
        rows.append(row)
        periods.append(period)
    if not models.has_usable_rows(rows, "temperature"):
        return ProviderResult.failure(PROVIDER, "no_data_for_date", "no in-window row with a temperature")
    window = query.day
    latitude, longitude = body.get("latitude"), body.get("longitude")
    if not (_finite(latitude) and _finite(longitude)):
        latitude, longitude = query.latitude, query.longitude
    kinds = [row["data_kind"] for row in rows] + [period["data_kind"] for period in periods]
    source = models.source_block(PROVIDER, WEATHER_PRODUCT, data_kind=section_data_kind(kinds), retrieved_at=retrieved_at,
                                spatial=models.spatial_block("requested_point", latitude, longitude))
    precipitation, _ = to_canonical("precipitation", day.get("precip"), "mm")
    snowfall, _ = to_canonical("snowfall", day.get("snow"), "cm")
    summary = models.weather_summary(rows, periods, window=window,
                                     precipitation_total=models.provider_daily_total(precipitation, window),
                                     snowfall_total=models.provider_daily_total(snowfall, window))
    section = models.weather_body(window, source=source, semantics=semantics(), hourly=rows, periods=periods,
                                  availability=availability, attribution=WEATHER_ATTRIBUTION, summary=summary)
    return ProviderResult.success(PROVIDER, section)


# ---------------------------------------------------------------- alerts

def alerts(client, query: models.Query, *, now=utc_now) -> ProviderResult:
    """Relay the alerts listed for the point at local today; a past day makes no request."""
    if query.day.relation == "past":
        body = models.alerts_body(status="not_applicable", reason="past_date", as_of=query.now,
                                 coverage=models.coverage_block("none", None, "not_requested"), source=None,
                                 items=[], attribution=None)
        return ProviderResult.success(PROVIDER, body)
    today = local_today(query.now, query.day.tz)
    result = transport.get_json(client, _timeline_url(query, today), params=ALERTS_PARAMS,
                                budget_seconds=_budget(client, query), now=now)
    if not result.ok:
        return ProviderResult.failure(PROVIDER, result.reason, result.detail)
    return normalize_alerts(result.body, query, result.retrieved_at)


def _alert_item(raw: dict, query: models.Query, retrieved_at) -> dict:
    missing = {}
    fields = {}
    for key in ALERT_TEXT_ELEMENTS:
        value = raw.get(key)
        if value is None:
            missing[key] = FIELD_ABSENT
        elif not isinstance(value, str) or (key == "link" and not value.startswith(("https://", "http://"))):
            missing[key] = INVALID_VALUE
        else:
            fields[key] = value
    for key, element in ALERT_TIME_ELEMENTS:
        value = raw.get(element)
        if value is None:
            missing[key] = FIELD_ABSENT
            continue
        instant = instant_from_epoch(value)
        if instant is None:
            missing[key] = INVALID_VALUE
        else:
            fields[key] = query.day.localize(instant)
    for key in ALERT_FIELDS_NOT_PROVIDED:
        missing[key] = FIELD_ABSENT
    ordered = {key: missing[key] for key in models.ALERT_ITEM_KEYS if key in missing}
    return models.alert_item(as_of=retrieved_at, window=query.day, unavailable_fields=ordered, **fields)


def normalize_alerts(body, query: models.Query, retrieved_at) -> ProviderResult:
    """Turn one parsed alerts response into ``active`` or ``none_reported``; never ``none_active``."""
    if not isinstance(body, dict):
        return ProviderResult.failure(PROVIDER, "invalid_payload", "response is not an object")
    if "alerts" not in body:
        return ProviderResult.failure(PROVIDER, "invalid_payload", "alerts key absent")
    raw_items = body["alerts"]
    if not isinstance(raw_items, list) or not all(isinstance(item, dict) for item in raw_items):
        return ProviderResult.failure(PROVIDER, "invalid_payload", "alerts is not a list of objects")
    items = [_alert_item(item, query, retrieved_at) for item in raw_items]
    result = models.alerts_body(
        status="active" if items else "none_reported", as_of=retrieved_at,
        coverage=models.coverage_block("secondary_unverified", PROVIDER, "provider_relay"),
        source=models.alerts_source_block(PROVIDER, ALERTS_PRODUCT, retrieved_at=retrieved_at),
        items=items, attribution=ALERTS_ATTRIBUTION)
    return ProviderResult.success(PROVIDER, result)
