"""Visual Crossing adapter: strict row classification, unspecified periods, honest semantics, relayed alerts.

Every payload here is synthetic and shaped like the anonymous timeline response;
nothing is a live capture, and passing proves the adapter's handling of these
shapes, not how the live service behaves.
"""
from datetime import datetime, timedelta, timezone
import json
import unittest

import httpx

from packages.weather import models, transport, units
from packages.weather.visual_crossing import (ALERTS_PARAMS, PROVIDER, WEATHER_PARAMS, alerts, normalize_alerts,
                                              normalize_weather, weather)

from helpers import NOW, hourly_instants, json_response, query

UTC = timezone.utc
TOKYO = {"latitude": 35.6762, "longitude": 139.6503, "timezone": "Asia/Tokyo", "country": "JP"}
# Tokyo local today for NOW (2026-11-04T05:40:12Z) is 2026-11-04; retrieved_at splits the day at 14:40 JST.
TOKYO_TODAY = "2026-11-04"
POINT_FIELDS = ("temperature", "apparent_temperature", "relative_humidity", "dew_point", "cloud_cover", "snow_depth",
                "visibility", "wind_speed", "wind_direction")
PERIOD_FIELDS = ("precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index")


def vc_hour(instant: datetime, source="fcst", **overrides) -> dict:
    """One full-shape hour row with every element the adapter reads, in the metric unit group."""
    local = instant.astimezone(instant.tzinfo)
    row = {"datetime": local.strftime("%H:%M:%S"), "datetimeEpoch": int(instant.timestamp()), "temp": 12.5,
           "feelslike": 11.0, "humidity": 70.0, "dew": 7.1, "cloudcover": 55.0, "precip": 0.3, "precipprob": 40.0,
           "snow": 0.0, "snowdepth": 0.0, "visibility": 15.0, "windspeed": 14.4, "windgust": 25.2, "winddir": 210.0,
           "uvindex": 2.0, "conditions": "type_21, type_42", "source": source}
    row.update(overrides)
    return row


def vc_day(window, hours, *, source="fcst", precip=3.6, snow=0.0, label=None) -> dict:
    return {"datetime": label or window.local_date.isoformat(), "datetimeEpoch": int(window.start.timestamp()),
            "precip": precip, "snow": snow, "source": source, "hours": hours}


def vc_body(window, days, *, latitude=35.6762, longitude=139.6503, alerts=None) -> dict:
    body = {"queryCost": 1, "latitude": latitude, "longitude": longitude, "resolvedAddress": f"{latitude},{longitude}",
            "address": f"{latitude},{longitude}", "timezone": window.timezone, "tzoffset": 9.0, "days": days}
    if alerts is not None:
        body["alerts"] = alerts
    return body


def full_day(window, *, source_by_instant=None, day_source="fcst", **overrides) -> dict:
    hours = []
    for instant in hourly_instants(window):
        source = source_by_instant(instant) if source_by_instant else "fcst"
        hours.append(vc_hour(instant, source, **overrides))
    return vc_day(window, hours, source=day_source)


def compact_hour(instant: datetime) -> dict:
    """The observed compact shape: no datetimeEpoch, no source."""
    return {"datetime": instant.strftime("%H:%M:%S"), "temp": 12.5, "feelslike": 11.0, "humidity": 70.0,
            "precip": 0.0, "precipprob": 0.0, "snowdepth": 0.0, "windgust": 20.0, "windspeed": 10.0, "winddir": 100.0,
            "pressure": 1012.0, "visibility": 10.0, "cloudcover": 50.0, "aqius": None, "conditions": "type_42",
            "icon": "partly-cloudy-day"}


def by_hour(entries, key) -> dict:
    return {entry[key].hour: entry for entry in entries}


class Recorder:
    def __init__(self, respond):
        self.respond, self.requests = respond, []

    def __call__(self, request):
        self.requests.append(request)
        return self.respond(request)


def run_weather(payload, q, *, budget=2.5, status=200, now=NOW):
    """Run the adapter through a mock network with the shared fixed clock as ``retrieved_at``."""
    handler = Recorder(lambda request: json_response(payload, status))
    with transport.make_client(budget, transport=httpx.MockTransport(handler)) as client:
        return weather(client, q, now=lambda: now), handler


def run_alerts(payload, q, *, status=200, now=NOW):
    handler = Recorder(lambda request: json_response(payload, status))
    with transport.make_client(2.5, transport=httpx.MockTransport(handler)) as client:
        return alerts(client, q, now=lambda: now), handler


def tokyo(date=TOKYO_TODAY, **overrides):
    return query(date=date, **{**TOKYO, **overrides})


class RequestShapeTests(unittest.TestCase):
    def test_weather_request_is_anonymous_metric_single_date_with_ids_and_gzip(self):
        q = tokyo("2026-11-06")
        payload = vc_body(q.day, [full_day(q.day)])
        result, handler = run_weather(payload, q, budget=1.5)
        self.assertTrue(result.usable, result.reason)
        request = handler.requests[0]
        self.assertEqual("weather.visualcrossing.com", request.url.host)
        self.assertEqual("https", request.url.scheme)
        self.assertEqual("/VisualCrossingWebServices/rest/services/timeline/35.6762,139.6503/2026-11-06", request.url.path)
        params = dict(request.url.params)
        self.assertEqual(WEATHER_PARAMS, params)
        self.assertEqual(("metric", "days,hours", "id", "json"), (params["unitGroup"], params["include"], params["lang"],
                                                               params["contentType"]))
        elements = params["elements"].split(",")
        for needed in ("datetime", "datetimeEpoch", "source", "conditions", "temp", "precip", "precipprob", "snow",
                       "snowdepth", "visibility", "uvindex", "windgust"):
            self.assertIn(needed, elements)
        self.assertNotIn("key", params)
        self.assertNotIn("timezone", params)
        self.assertIn("gzip", request.headers["accept-encoding"])
        self.assertTrue(request.headers["user-agent"].startswith("personal-assistant-weather/"))
        # The attempt budget is the client's remaining budget, not the query deadline.
        self.assertEqual({"connect": 1.5, "read": 1.5, "write": 1.5, "pool": 1.5}, request.extensions["timeout"])
        self.assertEqual(4.0, q.deadline)


class ClassificationTests(unittest.TestCase):
    def test_past_day_is_observation_and_future_day_is_forecast(self):
        past = tokyo("2026-11-03")
        payload = vc_body(past.day, [full_day(past.day, source_by_instant=lambda i: "obs", day_source="obs")])
        result, _ = run_weather(payload, past)
        self.assertEqual({"observation"}, {row["data_kind"] for row in result.body["hourly"]})
        self.assertEqual({"observation"}, {p["data_kind"] for p in result.body["periods"]})
        self.assertEqual("observation", result.body["source"]["data_kind"])
        future = tokyo("2026-11-07")
        result, _ = run_weather(vc_body(future.day, [full_day(future.day)]), future)
        self.assertEqual({"forecast"}, {row["data_kind"] for row in result.body["hourly"]})
        self.assertEqual({"forecast"}, {p["data_kind"] for p in result.body["periods"]})
        self.assertEqual("forecast", result.body["source"]["data_kind"])
        # A past-day fcst row is past model data, never a forecast.
        late = tokyo("2026-11-03")
        payload = vc_body(late.day, [full_day(late.day, source_by_instant=lambda i: "fcst" if i.hour >= 22 else "obs",
                                              day_source="obs")])
        result, _ = run_weather(payload, late)
        self.assertEqual({"observation": 22, "past_model_data": 2},
                         {kind: [r["data_kind"] for r in result.body["hourly"]].count(kind) for kind in ("observation", "past_model_data")})
        self.assertEqual("mixed", result.body["source"]["data_kind"])

    def test_compact_shape_is_unclassifiable_not_guessed(self):
        q = tokyo("2026-11-06")
        hours = [compact_hour(instant) for instant in hourly_instants(q.day)]
        day = {"datetime": "2026-11-06", "precip": 0.0, "hours": hours}
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual((False, "unclassifiable_rows"), (result.usable, result.reason))
        # Compact hours under a classified day label are still unclassifiable.
        result = normalize_weather(vc_body(q.day, [vc_day(q.day, hours)]), q, NOW)
        self.assertEqual((False, "unclassifiable_rows"), (result.usable, result.reason))
        # A single compact row among full rows fails the whole attempt.
        full = full_day(q.day)
        full["hours"][5] = compact_hour(hourly_instants(q.day)[5])
        result = normalize_weather(vc_body(q.day, [full]), q, NOW)
        self.assertEqual((False, "unclassifiable_rows"), (result.usable, result.reason))
        full = full_day(q.day)
        full["hours"][5]["datetimeEpoch"] = None
        self.assertEqual("unclassifiable_rows", normalize_weather(vc_body(q.day, [full]), q, NOW).reason)

    def test_today_splits_obs_elapsed_fcst_and_future_fcst_with_provider_kind(self):
        q = tokyo()
        retrieved = NOW  # 14:40:12 JST
        def source_for(instant):
            return "obs" if instant.hour < 13 else "fcst"
        payload = vc_body(q.day, [full_day(q.day, source_by_instant=source_for, day_source="comb")])
        result, _ = run_weather(payload, q)
        self.assertTrue(result.usable, result.reason)
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual((24, 24), (len(rows), len(periods)))
        kinds = [(row["time"].hour, row["data_kind"], row["provider_kind"]) for row in rows]
        self.assertEqual(("observation", "obs"), kinds[0][1:])
        self.assertEqual(("observation", "obs"), kinds[12][1:])
        self.assertEqual((13, "past_model_data", "fcst"), kinds[13])   # 13:00 JST elapsed at 14:40
        self.assertEqual((14, "past_model_data", "fcst"), kinds[14])   # 14:00 JST elapsed at 14:40
        self.assertEqual((15, "forecast", "fcst"), kinds[15])
        # Periods are classified by their reference instant, the same exact epoch as the point.
        self.assertEqual(kinds, [(p["reference_time"].hour, p["data_kind"], p["provider_kind"]) for p in periods])
        self.assertEqual([row["time_unix"] for row in rows], [p["reference_time_unix"] for p in periods])
        self.assertEqual("mixed", result.body["source"]["data_kind"])
        self.assertEqual("ok", result.body["status"])
        self.assertEqual(retrieved.astimezone(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
                         result.body["source"]["retrieved_at"])


class DstTests(unittest.TestCase):
    def test_skipped_hour_gives_twenty_three_entries(self):
        now = datetime(2026, 3, 7, 12, tzinfo=UTC)
        q = query(date="2026-03-08", now=now)
        self.assertEqual(23, q.day.expected_hours)
        result = normalize_weather(vc_body(q.day, [full_day(q.day)]), q, now)
        self.assertTrue(result.usable, result.reason)
        self.assertEqual((23, 23), (len(result.body["hourly"]), len(result.body["periods"])))
        self.assertEqual("ok", result.body["status"])
        self.assertNotIn(2, [row["time"].hour for row in result.body["hourly"]])

    def test_fractional_offset_entries_keep_exact_instants(self):
        now = datetime(2026, 11, 4, 5, 40, tzinfo=UTC)
        kathmandu = {"latitude": 27.7172, "longitude": 85.324, "timezone": "Asia/Kathmandu", "country": "NP"}
        q = query(date="2026-11-06", now=now, **kathmandu)
        # Visual Crossing labels local :00 hours; the synthetic rows sit at local midnight + N hours.
        hours = [vc_hour(q.day.start + timedelta(hours=i)) for i in range(24)]
        result = normalize_weather(vc_body(q.day, [vc_day(q.day, hours)]), q, now)
        self.assertTrue(result.usable, result.reason)
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual((24, 24), (len(rows), len(periods)))
        self.assertEqual(int(q.day.start.timestamp()), rows[0]["time_unix"])
        self.assertEqual("2026-11-06T00:00:00+05:45", units.render_weather_row(rows[0], "metric")["time"])
        self.assertEqual("2026-11-06T00:00:00+05:45", units.render_weather_period(periods[0], "metric")["reference_time"])
        # Unknown bounds: the day's within-day count is not applied, so this body is ok, not partial.
        self.assertEqual(("ok", 24, 23), (result.body["status"], q.day.expected_hours, q.day.expected_periods))

    def test_repeated_hour_keeps_two_entries_by_epoch(self):
        q = query(date="2026-11-01", now=datetime(2026, 10, 31, 12, tzinfo=UTC))  # Cambridge, 25-hour day
        self.assertEqual(25, q.day.expected_hours)
        day = full_day(q.day)
        labels = [hour["datetime"] for hour in day["hours"]]
        self.assertEqual(2, labels.count("01:00:00"))
        result = normalize_weather(vc_body(q.day, [day]), q, datetime(2026, 10, 31, 12, tzinfo=UTC))
        self.assertTrue(result.usable, result.reason)
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual((25, 25), (len(rows), len(periods)))
        self.assertEqual(25, len({row["time_unix"] for row in rows}))
        self.assertEqual(25, len({p["reference_time_unix"] for p in periods}))
        ones = [row["time"] for row in rows if row["time"].hour == 1]
        self.assertEqual(["-04:00", "-05:00"], [t.strftime("%z")[:3] + ":" + t.strftime("%z")[3:] for t in ones])
        self.assertEqual("ok", result.body["status"])


class FieldSemanticsTests(unittest.TestCase):
    def test_metric_values_are_canonical_and_imperial_rendering_converts_once(self):
        q = tokyo("2026-11-06")
        overrides = {"temp": 20.0, "feelslike": 18.5, "dew": 10.0, "humidity": 55.0, "cloudcover": 30.0, "precipprob": 65.0,
                     "precip": 2.54, "snow": 5.08, "snowdepth": 12.7, "visibility": 16.09344, "windspeed": 32.18688,
                     "windgust": 48.28032, "winddir": 270.0, "uvindex": 6.4}
        result, _ = run_weather(vc_body(q.day, [full_day(q.day, **overrides)], ), q)
        row, period = result.body["hourly"][12], result.body["periods"][12]
        self.assertEqual((20.0, 18.5, 55.0, 10.0, 30.0, 12.7, 16.09344, 32.18688, 270.0), tuple(row[f] for f in POINT_FIELDS))
        self.assertEqual((65.0, 2.54, None, 5.08, 48.28032, 6.4), tuple(period[f] for f in PERIOD_FIELDS))
        self.assertEqual(row["time_unix"], period["reference_time_unix"])
        imperial_row, imperial_period = units.render_weather_row(row, "imperial"), units.render_weather_period(period, "imperial")
        self.assertEqual((68.0, 65.3, 50.0), (imperial_row["temperature"], imperial_row["apparent_temperature"], imperial_row["dew_point"]))
        self.assertEqual((0.1, 2.0, 5.0), (imperial_period["precipitation"], imperial_period["snowfall"], imperial_row["snow_depth"]))
        self.assertEqual((10.0, 20.0, 30.0), (imperial_row["visibility"], imperial_row["wind_speed"], imperial_period["wind_gust"]))
        self.assertEqual((55, 30, 65, 270, 6.4), (imperial_row["relative_humidity"], imperial_row["cloud_cover"],
                                                 imperial_period["precipitation_probability"], imperial_row["wind_direction"],
                                                 imperial_period["uv_index"]))
        self.assertIsNone(imperial_period["rain"])
        self.assertEqual((None, "provider_unspecified", "2026-11-06T12:00:00+09:00"), (
            imperial_period["interval"], imperial_period["day_scope"], imperial_period["reference_time"]))
        metric_row, metric_period = units.render_weather_row(row, "metric"), units.render_weather_period(period, "metric")
        self.assertEqual((20.0, 2.5, 5.1, 12.7, 16.1, 32.2), (metric_row["temperature"], metric_period["precipitation"],
                                                            metric_period["snowfall"], metric_row["snow_depth"],
                                                            metric_row["visibility"], metric_row["wind_speed"]))

    def test_rain_is_never_inferred_and_snowfall_stays_distinct_from_depth(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day, precip=4.0, snow=1.5, snowdepth=30.0, preciptype=["rain"])
        result, _ = run_weather(vc_body(q.day, [day]), q)
        for row, period in zip(result.body["hourly"], result.body["periods"]):
            self.assertIsNone(period["rain"])
            self.assertEqual((4.0, 1.5, 30.0), (period["precipitation"], period["snowfall"], row["snow_depth"]))
        self.assertEqual({"rain": {"not_in_dataset": "all_rows"}}, result.body["field_availability"])
        self.assertEqual("ok", result.body["status"])

    def test_obs_probability_is_not_applicable_even_when_reported(self):
        q = tokyo("2026-11-03")
        day = full_day(q.day, source_by_instant=lambda i: "obs", day_source="obs", precipprob=60.0, precip=0.5)
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertTrue(all(period["precipitation_probability"] is None for period in result.body["periods"]))
        self.assertEqual([p["reference_time"] for p in result.body["periods"]],
                         result.body["field_availability"]["precipitation_probability"]["not_applicable_past"])
        self.assertIsNone(result.body["summary"]["precipitation_probability_max"])
        self.assertEqual("ok", result.body["status"])

    def test_daily_totals_are_provider_values_without_interval_accounting(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day, precip=0.1)
        day["precip"], day["snow"] = 7.3, 2.0          # deliberately unequal to 24 x 0.1: no relation is claimed
        result, _ = run_weather(vc_body(q.day, [day]), q)
        summary = result.body["summary"]
        self.assertEqual({"value": 7.3, "start": q.day.start, "end": q.day.end, "covers_full_local_day": True,
                          "basis": "provider_daily_value", "missing_intervals": None}, summary["precipitation_total"])
        self.assertEqual(2.0, summary["snowfall_total"]["value"])
        self.assertEqual([0.1] * 24, [p["precipitation"] for p in result.body["periods"]])
        self.assertEqual(7.3, units.render_weather_body(result.body, "metric")["summary"]["precipitation_total"]["value"])
        self.assertTrue(all(p["interval"] is None and p["day_scope"] == "provider_unspecified" for p in result.body["periods"]))
        self.assertEqual({"period_fields": ["precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index"],
                          "precipitation": {"meaning": "liquid_equivalent_total", "interval": "provider_unspecified"},
                          "snowfall": {"meaning": "new_snow_depth", "interval": "provider_unspecified"},
                          "precipitation_probability": {"threshold": "measurable, unspecified",
                                                        "interval": "provider_unspecified", "basis": "provider_unspecified"},
                          "wind_gust": {"meaning": "provider_unspecified", "interval": "provider_unspecified"},
                          "uv_index": {"meaning": "provider_unspecified", "interval": "provider_unspecified"}}, result.body["semantics"])
        day["precip"], day["snow"] = None, "2"
        result = normalize_weather(vc_body(q.day, [day]), q, NOW)
        self.assertEqual((None, False, None), (result.body["summary"]["precipitation_total"]["value"],
                                               result.body["summary"]["precipitation_total"]["covers_full_local_day"],
                                               result.body["summary"]["snowfall_total"]["value"]))
        self.assertEqual("ok", result.body["status"])

    def test_conditions_keep_raw_ids_and_map_to_categories(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day)
        hours = day["hours"]
        hours[0]["conditions"] = "type_43"
        hours[1]["conditions"] = "type_37, type_40"
        hours[2]["conditions"] = "type_999"
        hours[3]["conditions"] = None
        del hours[4]["conditions"]
        hours[5]["conditions"] = "Rain, Partially cloudy"
        result, _ = run_weather(vc_body(q.day, [day]), q)
        conditions = [row["condition"] for row in result.body["hourly"]]
        self.assertEqual(("clear", "Clear", "type_43", None), (conditions[0]["category"], conditions[0]["label"],
                                                              conditions[0]["provider_code"], conditions[0]["provider_description"]))
        self.assertEqual(("thunderstorm", ["hail"], "type_37, type_40"), (conditions[1]["category"], conditions[1]["details"],
                                                                         conditions[1]["provider_code"]))
        self.assertEqual(("unknown", None, "type_999"), (conditions[2]["category"], conditions[2]["label"], conditions[2]["provider_code"]))
        self.assertEqual(("unknown", None), (conditions[3]["category"], conditions[3]["provider_code"]))
        self.assertEqual(("unknown", None), (conditions[4]["category"], conditions[4]["provider_code"]))
        self.assertEqual(("unknown", "Rain, Partially cloudy"), (conditions[5]["category"], conditions[5]["provider_code"]))
        self.assertEqual(("rain", ["partly_cloudy"], "visualcrossing_type"), (conditions[6]["category"], conditions[6]["details"],
                                                                             conditions[6]["scheme"]))

    def test_elapsed_fcst_probability_is_not_applicable_and_future_is_kept(self):
        q = tokyo()
        day = full_day(q.day, day_source="comb", precipprob=35.0)
        result, _ = run_weather(vc_body(q.day, [day]), q)
        periods = by_hour(result.body["periods"], "reference_time")
        self.assertEqual(("past_model_data", None), (periods[14]["data_kind"], periods[14]["precipitation_probability"]))
        self.assertEqual(("forecast", 35.0), (periods[15]["data_kind"], periods[15]["precipitation_probability"]))
        self.assertEqual(15, len(result.body["field_availability"]["precipitation_probability"]["not_applicable_past"]))
        self.assertEqual(("ok", 35.0, "mixed"), (result.body["status"], result.body["summary"]["precipitation_probability_max"],
                                                 result.body["source"]["data_kind"]))


class AlertsTests(unittest.TestCase):
    def alert(self, **overrides):
        item = {"event": "Wind Advisory", "headline": "Wind Advisory issued November 3 at 2:59PM AKST",
                "description": "...WIND ADVISORY REMAINS IN EFFECT UNTIL 3 AM AKST WEDNESDAY...",
                "ends": "2026-11-04T03:00:00", "endsEpoch": int(datetime(2026, 11, 4, 12, tzinfo=UTC).timestamp()),
                "onset": "2026-11-03T18:00:00", "onsetEpoch": int(datetime(2026, 11, 4, 3, tzinfo=UTC).timestamp()),
                "id": "urn:oid:2.49.0.1.840.0.synthetic", "language": "en", "link": "https://alerts.weather.gov/synthetic"}
        item.update(overrides)
        return item

    def test_request_targets_local_today_with_alerts_only(self):
        q = tokyo("2026-11-07")
        result, handler = run_alerts(vc_body(q.day, [], alerts=[]), q)
        self.assertTrue(result.usable, result.reason)
        request = handler.requests[0]
        self.assertEqual("/VisualCrossingWebServices/rest/services/timeline/35.6762,139.6503/2026-11-04", request.url.path)
        self.assertEqual(ALERTS_PARAMS, dict(request.url.params))
        self.assertEqual(("alerts", "datetime"), (request.url.params["include"], request.url.params["elements"]))
        self.assertNotIn("key", request.url.params)
        self.assertNotIn("lang", request.url.params)
        self.assertEqual(1, len(handler.requests))
        # Honolulu is still on the 3rd at NOW: the path date follows the query zone.
        honolulu = query(date="2026-11-05", latitude=21.3, longitude=-157.86, timezone="Pacific/Honolulu", country="US")
        _, handler = run_alerts({"alerts": []}, honolulu)
        self.assertTrue(handler.requests[0].url.path.endswith("/2026-11-03"))

    def test_empty_list_is_none_reported_never_none_active(self):
        q = tokyo()
        result, _ = run_alerts(vc_body(q.day, [], alerts=[]), q)
        self.assertTrue(result.usable)
        body = result.body
        self.assertEqual(tuple(k for k in models.ALERTS_SECTION_KEYS if k != "attempts"), tuple(body))
        self.assertEqual(("none_reported", None, []), (body["status"], body["reason"], body["items"]))
        self.assertEqual({"authority": "secondary_unverified", "provider": PROVIDER, "basis": "provider_relay"}, body["coverage"])
        self.assertEqual({"provider": PROVIDER, "product": "timeline-alerts", "retrieved_at": body["as_of"], "issued_at": None},
                         body["source"])
        self.assertTrue(body["as_of"].endswith("Z"))
        self.assertIn("not a substitute for official government warnings", body["attribution"])
        section = models.section_from_body("alerts", body, [models.Attempt(PROVIDER, "selected", 250)])
        json.dumps(section, allow_nan=False)

    def test_items_are_relayed_with_epochs_and_a_precise_null_map(self):
        q = tokyo()
        as_of = NOW  # 05:40:12Z: inside the synthetic span 03:00Z..12:00Z
        result = normalize_alerts({"alerts": [self.alert()]}, q, as_of)
        self.assertTrue(result.usable)
        self.assertEqual("active", result.body["status"])
        item = result.body["items"][0]
        self.assertEqual(models.ALERT_ITEM_KEYS, tuple(item))
        self.assertEqual(("Wind Advisory", "en", "https://alerts.weather.gov/synthetic", "urn:oid:2.49.0.1.840.0.synthetic"),
                         (item["event"], item["language"], item["link"], item["id"]))
        self.assertEqual(("2026-11-04T12:00:00+09:00", "2026-11-04T21:00:00+09:00"), (item["onset"], item["ends"]))
        self.assertEqual((True, True), (item["in_effect_now"], item["overlaps_requested_day"]))
        for field in ("instruction", "issuer", "severity", "urgency", "certainty", "message_type", "sent", "effective", "expires"):
            self.assertIsNone(item[field])
        self.assertEqual({"instruction": "provider_field_absent", "issuer": "provider_field_absent",
                          "severity": "provider_field_absent", "urgency": "provider_field_absent",
                          "certainty": "provider_field_absent", "message_type": "provider_field_absent",
                          "sent": "provider_field_absent", "effective": "provider_field_absent",
                          "expires": "provider_field_absent"}, item["unavailable_fields"])

    def test_non_hazard_items_are_relayed_without_inference(self):
        q = tokyo()
        green = {"event": "Verde - Allerta", "headline": "Nessun Avviso", "description": "Nessun Avviso", "language": "it",
                 "link": "https://example.org/meteoalarm", "onsetEpoch": int(datetime(2026, 11, 4, 0, tzinfo=UTC).timestamp()),
                 "endsEpoch": int(datetime(2026, 11, 5, 0, tzinfo=UTC).timestamp())}
        result = normalize_alerts({"alerts": [green, self.alert()]}, q, NOW)
        self.assertEqual("active", result.body["status"])
        self.assertEqual(2, len(result.body["items"]))
        item = result.body["items"][0]
        self.assertEqual(("Verde - Allerta", "Nessun Avviso", None, None), (item["event"], item["headline"], item["severity"],
                                                                           item["issuer"]))
        self.assertEqual("provider_field_absent", item["unavailable_fields"]["id"])


if __name__ == "__main__":
    unittest.main()
