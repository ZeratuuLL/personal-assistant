"""Visual Crossing adapter: strict row classification, unspecified periods, honest semantics, relayed alerts.

Every payload here is synthetic and shaped like the anonymous timeline response;
nothing is a live capture, and passing proves the adapter's handling of these
shapes, not how the live service behaves.
"""
from datetime import datetime, timedelta, timezone
import json
import unittest

import httpx

from packages.weather import models, transport, units, visual_crossing
from packages.weather.visual_crossing import (ALERTS_PARAMS, MAX_FORECAST_DAYS, PROVIDER, WEATHER_PARAMS, alerts,
                                              normalize_alerts, normalize_weather, weather, weather_eligible)

from helpers import (NOW, SYNTHETIC_AIR_QUALITY, SYNTHETIC_ALERTS, contract_problems, gzip_response, hourly_instants,
                     json_response, mock_client, mocked_fetch, provenance, query, raw_response, run_document)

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


class Recorder:
    def __init__(self, respond):
        self.respond, self.requests = respond, []

    def __call__(self, request):
        self.requests.append(request)
        return self.respond(request)


def run_weather(payload, q, *, budget=2.5, status=200, gzip=False, now=NOW):
    """Run the adapter through a mock network with the shared fixed clock as ``retrieved_at``."""
    respond = (lambda request: gzip_response(payload, status)) if gzip else (lambda request: json_response(payload, status))
    handler = Recorder(respond)
    with transport.make_client(budget, transport=httpx.MockTransport(handler)) as client:
        return weather(client, q, now=lambda: now), handler


def run_alerts(payload, q, *, status=200, now=NOW):
    handler = Recorder(lambda request: json_response(payload, status))
    with transport.make_client(2.5, transport=httpx.MockTransport(handler)) as client:
        return alerts(client, q, now=lambda: now), handler


def tokyo(date=TOKYO_TODAY, **overrides):
    return query(date=date, **{**TOKYO, **overrides})


def by_hour(entries, key) -> dict:
    return {entry[key].hour: entry for entry in entries}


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

    def test_gzip_body_is_decoded(self):
        q = tokyo("2026-11-06")
        result, _ = run_weather(vc_body(q.day, [full_day(q.day)]), q, gzip=True)
        self.assertTrue(result.usable, result.reason)
        self.assertEqual((24, 24), (len(result.body["hourly"]), len(result.body["periods"])))

    def test_coordinates_use_four_decimals(self):
        q = tokyo("2026-11-06", latitude=42.37512345, longitude=-71.10561)
        result, handler = run_weather(vc_body(q.day, [full_day(q.day)]), q)
        self.assertTrue(result.usable, result.reason)
        self.assertTrue(handler.requests[0].url.path.endswith("/42.3751,-71.1056/2026-11-06"))

    def test_transport_failures_are_typed_and_never_retried(self):
        q = tokyo("2026-11-06")
        for status, reason in ((429, "rate_limited"), (503, "provider_error"), (404, "provider_error")):
            with self.subTest(status=status):
                result, handler = run_weather({"error": "x"}, q, status=status)
                self.assertEqual((False, reason, None), (result.usable, result.reason, result.body))
                self.assertEqual(1, len(handler.requests))
        timeouts = Recorder(lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("slow", request=request)))
        with transport.make_client(0.5, transport=httpx.MockTransport(timeouts)) as client:
            result = weather(client, q)
        self.assertEqual((False, "provider_timeout"), (result.usable, result.reason))
        bad = Recorder(lambda request: raw_response(b'{"days": [{"temp": NaN}]}'))
        with transport.make_client(2.5, transport=httpx.MockTransport(bad)) as client:
            result = weather(client, q)
        self.assertEqual((False, "invalid_payload"), (result.usable, result.reason))


class EligibilityTests(unittest.TestCase):
    def test_eligible_through_today_plus_seven_and_history(self):
        self.assertEqual(7, MAX_FORECAST_DAYS)
        today = datetime(2026, 11, 4).date()
        for days, expected in ((-30000, True), (-1, True), (0, True), (7, True), (8, False), (15, False)):
            local_date = today + timedelta(days=days)
            if local_date.year < 1940:
                local_date = datetime(1940, 1, 1).date()
            with self.subTest(days=days):
                self.assertEqual(expected, weather_eligible(tokyo(local_date.isoformat())))

    def test_day_plus_eight_makes_no_request(self):
        q = tokyo("2026-11-12")
        result, handler = run_weather(vc_body(q.day, [full_day(q.day)]), q)
        self.assertEqual((False, "beyond_provider_horizon"), (result.usable, result.reason))
        self.assertEqual([], handler.requests)
        q7 = tokyo("2026-11-11")
        result, handler = run_weather(vc_body(q7.day, [full_day(q7.day)]), q7)
        self.assertTrue(result.usable, result.reason)
        self.assertEqual(1, len(handler.requests))

    def test_local_today_follows_the_query_zone(self):
        # 2026-11-04T05:40Z is still 2026-11-03 in Honolulu, so +7 there is 2026-11-10 and +8 is the 11th.
        honolulu = {"latitude": 21.3, "longitude": -157.86, "timezone": "Pacific/Honolulu", "country": "US"}
        self.assertTrue(weather_eligible(query(date="2026-11-10", **honolulu)))
        self.assertFalse(weather_eligible(query(date="2026-11-11", **honolulu)))


class ClassificationTests(unittest.TestCase):
    def test_today_splits_obs_elapsed_fcst_and_future_fcst_with_provider_kind(self):
        q = tokyo()
        retrieved = NOW  # 14:40:12 JST
        def source_for(instant):
            return "obs" if instant.hour < 13 else "fcst"
        payload = vc_body(q.day, [full_day(q.day, source_by_instant=source_for, day_source="comb")])
        result, _ = run_weather(payload, q)
        self.assertTrue(result.usable, result.reason)
        self.assertEqual([], contract_problems(result, q))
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

    def test_past_day_is_observation_and_future_day_is_forecast(self):
        past = tokyo("2026-11-03")
        payload = vc_body(past.day, [full_day(past.day, source_by_instant=lambda i: "obs", day_source="obs")])
        result, _ = run_weather(payload, past)
        self.assertEqual([], contract_problems(result, past))
        self.assertEqual({"observation"}, {row["data_kind"] for row in result.body["hourly"]})
        self.assertEqual({"observation"}, {p["data_kind"] for p in result.body["periods"]})
        self.assertEqual("observation", result.body["source"]["data_kind"])
        future = tokyo("2026-11-07")
        result, _ = run_weather(vc_body(future.day, [full_day(future.day)]), future)
        self.assertEqual([], contract_problems(result, future))
        self.assertEqual({"forecast"}, {row["data_kind"] for row in result.body["hourly"]})
        self.assertEqual({"forecast"}, {p["data_kind"] for p in result.body["periods"]})
        self.assertEqual("forecast", result.body["source"]["data_kind"])
        # A past-day fcst row is past model data, never a forecast.
        late = tokyo("2026-11-03")
        payload = vc_body(late.day, [full_day(late.day, source_by_instant=lambda i: "fcst" if i.hour >= 22 else "obs",
                                              day_source="obs")])
        result, _ = run_weather(payload, late)
        self.assertEqual([], contract_problems(result, late))
        self.assertEqual({"observation": 22, "past_model_data": 2},
                         {kind: [r["data_kind"] for r in result.body["hourly"]].count(kind) for kind in ("observation", "past_model_data")})
        self.assertEqual("mixed", result.body["source"]["data_kind"])

    def test_midnight_crossing_follows_retrieval_time_for_tomorrow_and_today(self):
        parsed_at = datetime(2026, 11, 4, 14, 59, 59, tzinfo=UTC)         # 23:59:59 JST, Nov 4
        retrieved = datetime(2026, 11, 4, 15, 0, 1, tzinfo=UTC)           # 00:00:01 JST, Nov 5
        tomorrow = tokyo("tomorrow", now=parsed_at)
        self.assertEqual(("2026-11-05", "future"), (tomorrow.day.local_date.isoformat(), tomorrow.day.relation))
        result = normalize_weather(vc_body(tomorrow.day, [full_day(tomorrow.day)]), tomorrow, retrieved)
        self.assertEqual([], contract_problems(result, tomorrow))
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual(("past_model_data", "fcst", "forecast"), (rows[0]["data_kind"], rows[0]["provider_kind"], rows[1]["data_kind"]))
        self.assertEqual(("past_model_data", None, "forecast", 40.0), (
            periods[0]["data_kind"], periods[0]["precipitation_probability"], periods[1]["data_kind"],
            periods[1]["precipitation_probability"]))
        self.assertEqual({"precipitation_probability": {"not_applicable_past": [periods[0]["reference_time"]]},
                          "rain": {"not_in_dataset": "all_rows"}}, result.body["field_availability"])
        self.assertEqual(("mixed", "ok", 40.0), (result.body["source"]["data_kind"], result.body["status"],
                                                 result.body["summary"]["precipitation_probability_max"]))
        today = tokyo("today", now=parsed_at)
        self.assertEqual(("2026-11-04", "today"), (today.day.local_date.isoformat(), today.day.relation))
        result = normalize_weather(vc_body(today.day, [full_day(today.day, day_source="comb")]), today, retrieved)
        self.assertEqual([], contract_problems(result, today))
        self.assertEqual(({"past_model_data"}, {"past_model_data"}, "past_model_data", "ok", None), (
            {row["data_kind"] for row in result.body["hourly"]}, {p["data_kind"] for p in result.body["periods"]},
            result.body["source"]["data_kind"], result.body["status"], result.body["summary"]["precipitation_probability_max"]))
        self.assertEqual(24, len(result.body["field_availability"]["precipitation_probability"]["not_applicable_past"]))

    def test_first_supported_local_day_with_negative_epochs_is_observation(self):
        # Tokyo's 1940-01-01 begins on 1939-12-31 UTC, so every datetimeEpoch is negative; rows are placed, not truncated.
        q = tokyo("1940-01-01")
        self.assertTrue(weather_eligible(q))
        payload = vc_body(q.day, [full_day(q.day, source_by_instant=lambda i: "obs", day_source="obs")])
        result, handler = run_weather(payload, q)
        self.assertTrue(result.usable, result.reason)
        self.assertTrue(handler.requests[0].url.path.endswith("/35.6762,139.6503/1940-01-01"))
        self.assertEqual([], contract_problems(result, q))
        rows = result.body["hourly"]
        self.assertEqual(("ok", 24, 24, "observation"), (result.body["status"], len(rows), len(result.body["periods"]),
                                                         result.body["source"]["data_kind"]))
        self.assertEqual((-946803600, "1940-01-01T00:00:00+09:00", "observation", "obs"), (
            rows[0]["time_unix"], rows[0]["time"].isoformat(), rows[0]["data_kind"], rows[0]["provider_kind"]))
        self.assertTrue(all(row["time_unix"] < 0 and row["data_kind"] == "observation" for row in rows))
        self.assertTrue(all(p["reference_time_unix"] < 0 and p["data_kind"] == "observation" for p in result.body["periods"]))
        self.assertEqual([int(i.timestamp()) for i in hourly_instants(q.day)], [row["time_unix"] for row in rows])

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

    def test_stats_histfcst_unknown_and_missing_sources_are_rejected(self):
        q = tokyo("2026-11-06")
        for day_source in ("stats", "histfcst", "normal", "climatology", None, 7):
            with self.subTest(day_source=day_source):
                day = vc_day(q.day, [], source=day_source)
                if day_source is None:
                    del day["source"]
                result = normalize_weather(vc_body(q.day, [day]), q, NOW)
                self.assertEqual((False, "unclassifiable_rows"), (result.usable, result.reason))
        for hour_source in ("stats", "histfcst", "comb", "", None, 3, "OBS"):
            with self.subTest(hour_source=hour_source):
                full = full_day(q.day)
                full["hours"][7]["source"] = hour_source
                result = normalize_weather(vc_body(q.day, [full]), q, NOW)
                self.assertEqual((False, "unclassifiable_rows"), (result.usable, result.reason))

    def test_out_of_window_rows_are_ignored_even_with_odd_sources(self):
        q = tokyo("2026-11-06")
        full = full_day(q.day)
        stray = vc_hour(q.day.end + timedelta(hours=3), "stats")
        full["hours"].append(stray)
        full["hours"].insert(0, vc_hour(q.day.start - timedelta(hours=1), "fcst"))
        result = normalize_weather(vc_body(q.day, [full]), q, NOW)
        self.assertTrue(result.usable, result.reason)
        self.assertEqual((24, 24), (len(result.body["hourly"]), len(result.body["periods"])))
        self.assertEqual([], contract_problems(result, q))

    def test_payload_structure_faults_are_invalid_payload(self):
        q = tokyo("2026-11-06")
        full = full_day(q.day)
        too_many = full_day(q.day)
        too_many["hours"] = [vc_hour(q.day.start + timedelta(minutes=15 * i)) for i in range(models.MAX_HOURLY_ROWS + 1)]
        bad_epoch = full_day(q.day)
        bad_epoch["hours"][3]["datetimeEpoch"] = "1793718000"
        float_epoch = full_day(q.day)
        float_epoch["hours"][3]["datetimeEpoch"] = 1793718000.0
        bool_epoch = full_day(q.day)
        bool_epoch["hours"][3]["datetimeEpoch"] = True
        duplicate = full_day(q.day)
        duplicate["hours"][4]["datetimeEpoch"] = duplicate["hours"][3]["datetimeEpoch"]
        cases = {
            "not an object": [], "days missing": {"queryCost": 1}, "days not a list": vc_body(q.day, {"x": 1}),
            "day not an object": vc_body(q.day, ["2026-11-06"]), "hours not a list": vc_body(q.day, [vc_day(q.day, {"a": 1})]),
            "hour not an object": vc_body(q.day, [vc_day(q.day, [1, 2])]), "over 96 rows": vc_body(q.day, [too_many]),
            "string epoch": vc_body(q.day, [bad_epoch]), "float epoch": vc_body(q.day, [float_epoch]),
            "bool epoch": vc_body(q.day, [bool_epoch]), "duplicate epoch": vc_body(q.day, [duplicate]),
            "date repeated": vc_body(q.day, [full, full_day(q.day)])}
        for name, payload in cases.items():
            with self.subTest(case=name):
                result = normalize_weather(payload, q, NOW)
                self.assertEqual((False, "invalid_payload"), (result.usable, result.reason))

    def test_no_data_for_date(self):
        q = tokyo("2026-11-06")
        cases = {
            "no days": vc_body(q.day, []),
            "other date only": vc_body(q.day, [full_day(tokyo("2026-11-07").day)]),
            "no hours key": vc_body(q.day, [{"datetime": "2026-11-06", "source": "fcst", "precip": 0.0}]),
            "empty hours": vc_body(q.day, [vc_day(q.day, [])]),
            "all temperatures null": vc_body(q.day, [full_day(q.day, temp=None)]),
            "all temperatures invalid": vc_body(q.day, [full_day(q.day, temp="12.5")])}
        for name, payload in cases.items():
            with self.subTest(case=name):
                result = normalize_weather(payload, q, NOW)
                self.assertEqual((False, "no_data_for_date"), (result.usable, result.reason))


class DstTests(unittest.TestCase):
    def test_repeated_hour_keeps_two_entries_by_epoch(self):
        q = query(date="2026-11-01", now=datetime(2026, 10, 31, 12, tzinfo=UTC))  # Cambridge, 25-hour day
        self.assertEqual(25, q.day.expected_hours)
        day = full_day(q.day)
        labels = [hour["datetime"] for hour in day["hours"]]
        self.assertEqual(2, labels.count("01:00:00"))
        result = normalize_weather(vc_body(q.day, [day]), q, datetime(2026, 10, 31, 12, tzinfo=UTC))
        self.assertTrue(result.usable, result.reason)
        self.assertEqual([], contract_problems(result, q))
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual((25, 25), (len(rows), len(periods)))
        self.assertEqual(25, len({row["time_unix"] for row in rows}))
        self.assertEqual(25, len({p["reference_time_unix"] for p in periods}))
        ones = [row["time"] for row in rows if row["time"].hour == 1]
        self.assertEqual(["-04:00", "-05:00"], [t.strftime("%z")[:3] + ":" + t.strftime("%z")[3:] for t in ones])
        self.assertEqual("ok", result.body["status"])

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
        self.assertEqual([], contract_problems(result, q))
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual((24, 24), (len(rows), len(periods)))
        self.assertEqual(int(q.day.start.timestamp()), rows[0]["time_unix"])
        self.assertEqual("2026-11-06T00:00:00+05:45", units.render_weather_row(rows[0], "metric")["time"])
        self.assertEqual("2026-11-06T00:00:00+05:45", units.render_weather_period(periods[0], "metric")["reference_time"])
        # Unknown bounds: the day's within-day count is not applied, so this body is ok, not partial.
        self.assertEqual(("ok", 24, 23), (result.body["status"], q.day.expected_hours, q.day.expected_periods))


class FieldSemanticsTests(unittest.TestCase):
    def test_metric_values_are_canonical_and_imperial_rendering_converts_once(self):
        q = tokyo("2026-11-06")
        overrides = {"temp": 20.0, "feelslike": 18.5, "dew": 10.0, "humidity": 55.0, "cloudcover": 30.0, "precipprob": 65.0,
                     "precip": 2.54, "snow": 5.08, "snowdepth": 12.7, "visibility": 16.09344, "windspeed": 32.18688,
                     "windgust": 48.28032, "winddir": 270.0, "uvindex": 6.4}
        result, _ = run_weather(vc_body(q.day, [full_day(q.day, **overrides)], ), q)
        self.assertEqual([], contract_problems(result, q))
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

    def test_gust_and_uv_statistics_are_provider_unspecified_and_create_no_hole(self):
        # Visual Crossing establishes no hourly statistic for windgust or uvindex (plan §4.4): both meanings are
        # provider_unspecified, the reported values stay as given in both unit systems, and the uncertainty is
        # structural, so a complete day is ok; an omitted windgust (calm conditions, U13) is still an ordinary hole.
        q = tokyo("2026-11-06")
        unspecified = {"meaning": "provider_unspecified", "interval": "provider_unspecified"}
        result, _ = run_weather(vc_body(q.day, [full_day(q.day)]), q)
        self.assertEqual([], contract_problems(result, q))
        body = result.body
        self.assertEqual((unspecified, unspecified), (body["semantics"]["wind_gust"], body["semantics"]["uv_index"]))
        self.assertEqual(["period_fields", "precipitation", "snowfall", "precipitation_probability", "wind_gust", "uv_index"],
                         list(body["semantics"]))
        self.assertEqual(("ok", {"rain": {"not_in_dataset": "all_rows"}}), (body["status"], body["field_availability"]))
        self.assertEqual([(25.2, 2.0)] * 24, [(p["wind_gust"], p["uv_index"]) for p in body["periods"]])
        imperial = units.render_weather_period(body["periods"][0], "imperial")
        self.assertEqual((15.7, 2.0), (imperial["wind_gust"], imperial["uv_index"]))
        calm = full_day(q.day)
        del calm["hours"][3]["windgust"]
        calm_result, _ = run_weather(vc_body(q.day, [calm]), q)
        self.assertEqual([], contract_problems(calm_result, q))
        calm_periods = by_hour(calm_result.body["periods"], "reference_time")
        self.assertEqual(("partial", {"provider_null": [calm_periods[3]["reference_time"]]}, None, unspecified),
                         (calm_result.body["status"], calm_result.body["field_availability"]["wind_gust"],
                          calm_periods[3]["wind_gust"], calm_result.body["semantics"]["wind_gust"]))
        # The same declaration reaches the emitted document when Visual Crossing is the selected weather source.
        for unit_system in units.UNIT_SYSTEMS:
            with self.subTest(units=unit_system):
                forced = tokyo("2026-11-06", units=unit_system)
                handler = Recorder(lambda request: json_response(vc_body(forced.day, [full_day(forced.day)])))
                code, document = run_document(forced, weather=[("visual-crossing", mocked_fetch(weather, handler))])
                section = document["weather"]
                self.assertEqual((0, "ok", ("visual-crossing", ["visual-crossing"])), (code, section["status"], provenance(section)))
                self.assertEqual((unspecified, unspecified), (section["semantics"]["wind_gust"], section["semantics"]["uv_index"]))
                self.assertEqual((15.7 if unit_system == "imperial" else 25.2, 2.0),
                                 (section["periods"][0]["wind_gust"], section["periods"][0]["uv_index"]))
                self.assertEqual("mph" if unit_system == "imperial" else "km/h", document["units"]["wind_speed"])

    def test_rain_is_never_inferred_and_snowfall_stays_distinct_from_depth(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day, precip=4.0, snow=1.5, snowdepth=30.0, preciptype=["rain"])
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual([], contract_problems(result, q))
        for row, period in zip(result.body["hourly"], result.body["periods"]):
            self.assertIsNone(period["rain"])
            self.assertEqual((4.0, 1.5, 30.0), (period["precipitation"], period["snowfall"], row["snow_depth"]))
        self.assertEqual({"rain": {"not_in_dataset": "all_rows"}}, result.body["field_availability"])
        self.assertEqual("ok", result.body["status"])

    def test_obs_probability_is_not_applicable_even_when_reported(self):
        q = tokyo("2026-11-03")
        day = full_day(q.day, source_by_instant=lambda i: "obs", day_source="obs", precipprob=60.0, precip=0.5)
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual([], contract_problems(result, q))
        self.assertTrue(all(period["precipitation_probability"] is None for period in result.body["periods"]))
        self.assertEqual([p["reference_time"] for p in result.body["periods"]],
                         result.body["field_availability"]["precipitation_probability"]["not_applicable_past"])
        self.assertIsNone(result.body["summary"]["precipitation_probability_max"])
        self.assertEqual("ok", result.body["status"])

    def test_elapsed_fcst_probability_is_not_applicable_and_future_is_kept(self):
        q = tokyo()
        day = full_day(q.day, day_source="comb", precipprob=35.0)
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual([], contract_problems(result, q))
        periods = by_hour(result.body["periods"], "reference_time")
        self.assertEqual(("past_model_data", None), (periods[14]["data_kind"], periods[14]["precipitation_probability"]))
        self.assertEqual(("forecast", 35.0), (periods[15]["data_kind"], periods[15]["precipitation_probability"]))
        self.assertEqual(15, len(result.body["field_availability"]["precipitation_probability"]["not_applicable_past"]))
        self.assertEqual(("ok", 35.0, "mixed"), (result.body["status"], result.body["summary"]["precipitation_probability_max"],
                                                 result.body["source"]["data_kind"]))

    def test_nulls_bools_and_strings_become_holes_and_partial(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day)
        hours = day["hours"]
        hours[2]["windgust"] = None
        del hours[3]["uvindex"]
        hours[4]["visibility"] = True
        hours[5]["dew"] = "7.1"
        hours[6]["temp"] = float("inf")  # cannot cross the JSON transport (a non-finite constant is invalid_payload there)
        hours[7]["snow"] = [1]
        hours[8]["precip"] = 10 ** 400
        result = normalize_weather(vc_body(q.day, [day]), q, NOW)
        self.assertEqual([], contract_problems(result, q))
        rows, periods = result.body["hourly"], result.body["periods"]
        self.assertEqual((None, None, None, None, None, None, None), (periods[2]["wind_gust"], periods[3]["uv_index"],
                                                                      rows[4]["visibility"], rows[5]["dew_point"],
                                                                      rows[6]["temperature"], periods[7]["snowfall"],
                                                                      periods[8]["precipitation"]))
        availability = result.body["field_availability"]
        self.assertEqual({"provider_null": [periods[2]["reference_time"]]}, availability["wind_gust"])
        self.assertEqual({"provider_null": [periods[3]["reference_time"]]}, availability["uv_index"])
        self.assertEqual({"invalid_value": [rows[4]["time"]]}, availability["visibility"])
        self.assertEqual({"invalid_value": [rows[5]["time"]]}, availability["dew_point"])
        self.assertEqual({"invalid_value": [rows[6]["time"]]}, availability["temperature"])
        self.assertEqual({"invalid_value": [periods[7]["reference_time"]]}, availability["snowfall"])
        self.assertEqual({"invalid_value": [periods[8]["reference_time"]]}, availability["precipitation"])
        self.assertEqual("partial", result.body["status"])
        self.assertEqual(12.5, result.body["summary"]["temperature_min"])

    def test_missing_hour_is_partial_with_the_entries_present(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day)
        del day["hours"][10]
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual((23, 23, "partial"), (len(result.body["hourly"]), len(result.body["periods"]), result.body["status"]))
        self.assertEqual([h for h in range(24) if h != 10], [row["time"].hour for row in result.body["hourly"]])
        self.assertEqual([h for h in range(24) if h != 10], [p["reference_time"].hour for p in result.body["periods"]])
        self.assertEqual({"rain": {"not_in_dataset": "all_rows"}}, result.body["field_availability"])   # absent, not holed

    def test_daily_totals_are_provider_values_without_interval_accounting(self):
        q = tokyo("2026-11-06")
        day = full_day(q.day, precip=0.1)
        day["precip"], day["snow"] = 7.3, 2.0          # deliberately unequal to 24 x 0.1: no relation is claimed
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual([], contract_problems(result, q))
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
        self.assertEqual([], contract_problems(result, q))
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

    def test_spatial_reports_provider_coordinates_or_the_request(self):
        q = tokyo("2026-11-06")
        result, _ = run_weather(vc_body(q.day, [full_day(q.day)], latitude=35.68, longitude=139.65), q)
        self.assertEqual({"basis": "requested_point", "latitude": 35.68, "longitude": 139.65, "elevation_m": None},
                         result.body["source"]["spatial"])
        result = normalize_weather(vc_body(q.day, [full_day(q.day)], latitude="35.68", longitude=None), q, NOW)
        self.assertEqual((35.6762, 139.6503), (result.body["source"]["spatial"]["latitude"], result.body["source"]["spatial"]["longitude"]))
        result = normalize_weather(vc_body(q.day, [full_day(q.day)], latitude=10 ** 400, longitude=139.65), q, NOW)
        self.assertEqual(35.6762, result.body["source"]["spatial"]["latitude"])
        self.assertEqual(("visual-crossing", "timeline", None, "provider_does_not_report"),
                         (result.body["source"]["provider"], result.body["source"]["product"], result.body["source"]["issued_at"],
                          result.body["source"]["issued_at_reason"]))
        self.assertEqual(visual_crossing.WEATHER_ATTRIBUTION, result.body["attribution"])


class NormalizedShapeTests(unittest.TestCase):
    def test_body_matches_the_contract_and_renders_like_any_provider(self):
        q = tokyo("2026-11-06", units="imperial")
        result, _ = run_weather(vc_body(q.day, [full_day(q.day)]), q)
        self.assertEqual([], contract_problems(result, q))
        body = result.body
        self.assertEqual(("status", "reason", "source", "semantics", "summary", "hourly", "periods", "field_availability",
                          "attribution"), tuple(body))
        for row in body["hourly"]:
            self.assertEqual(("time", "time_unix", "data_kind", "provider_kind", "condition") + POINT_FIELDS, tuple(row))
        for period in body["periods"]:
            self.assertEqual(("reference_time", "reference_time_unix", "data_kind", "provider_kind", "interval",
                              "day_scope") + PERIOD_FIELDS, tuple(period))
        section = models.section_from_body("weather", units.render_weather_body(body, q.units),
                                           [models.Attempt("open-meteo", "failed", 120, "provider_error"),
                                            models.Attempt(PROVIDER, "selected", 300)])
        self.assertEqual(("status", "reason", "source", "semantics", "summary", "hourly", "periods", "field_availability",
                          "attempts", "attribution"), tuple(section))
        text = json.dumps(section, allow_nan=False)
        self.assertIn('"provider": "visual-crossing"', text)
        self.assertIn('"interval": null', text)
        rendered = json.loads(text)
        self.assertEqual("2026-11-06T00:00:00+09:00", rendered["hourly"][0]["time"])
        self.assertEqual(54.5, rendered["hourly"][0]["temperature"])
        self.assertEqual({"reference_time": "2026-11-06T00:00:00+09:00", "reference_time_unix": int(q.day.start.timestamp()),
                          "data_kind": "forecast", "provider_kind": "fcst", "interval": None, "day_scope": "provider_unspecified",
                          "precipitation_probability": 40, "precipitation": 0.01, "rain": None, "snowfall": 0.0,
                          "wind_gust": 15.7, "uv_index": 2.0}, rendered["periods"][0])
        self.assertEqual("provider_daily_value", rendered["summary"]["precipitation_total"]["basis"])
        self.assertEqual(0.14, rendered["summary"]["precipitation_total"]["value"])
        self.assertEqual({"rain": {"not_in_dataset": "all_rows"}}, rendered["field_availability"])

    def test_weather_ignores_the_alerts_key(self):
        q = tokyo("2026-11-06")
        payload = vc_body(q.day, [full_day(q.day)], alerts=[{"event": "Something"}])
        result, _ = run_weather(payload, q)
        self.assertTrue(result.usable, result.reason)
        self.assertNotIn("alerts", result.body)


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

    def test_absent_alerts_key_and_bad_shapes_are_unavailable(self):
        q = tokyo()
        result, _ = run_alerts(vc_body(q.day, []), q)
        self.assertEqual((False, "invalid_payload"), (result.usable, result.reason))
        for payload in ([], {"alerts": None}, {"alerts": {"event": "x"}}, {"alerts": ["Wind Advisory"]}, {"alerts": [self.alert(), 3]}):
            with self.subTest(payload=payload):
                self.assertEqual("invalid_payload", normalize_alerts(payload, q, NOW).reason)
        for status, reason in ((429, "rate_limited"), (500, "provider_error")):
            result, _ = run_alerts({"alerts": []}, q, status=status)
            self.assertEqual((False, reason), (result.usable, result.reason))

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

    def test_validity_follows_the_frozen_rules_and_drops_nothing(self):
        q = tokyo()
        no_end = self.alert(endsEpoch=None)
        no_end.pop("ends")
        future = self.alert(onsetEpoch=int(datetime(2026, 11, 6, 0, tzinfo=UTC).timestamp()),
                            endsEpoch=int(datetime(2026, 11, 6, 6, tzinfo=UTC).timestamp()))
        backwards = self.alert(onsetEpoch=int(datetime(2026, 11, 4, 12, tzinfo=UTC).timestamp()),
                               endsEpoch=int(datetime(2026, 11, 4, 3, tzinfo=UTC).timestamp()))
        bad_epoch = self.alert(onsetEpoch="2026-11-03T18:00:00", endsEpoch=True)
        result = normalize_alerts({"alerts": [no_end, future, backwards, bad_epoch]}, q, NOW)
        items = result.body["items"]
        self.assertEqual(4, len(items))
        self.assertEqual((None, None, None), (items[0]["ends"], items[0]["in_effect_now"], items[0]["overlaps_requested_day"]))
        self.assertEqual("provider_field_absent", items[0]["unavailable_fields"]["ends"])
        self.assertEqual((False, False), (items[1]["in_effect_now"], items[1]["overlaps_requested_day"]))
        self.assertEqual((None, None, "contradictory"), (items[2]["in_effect_now"], items[2]["overlaps_requested_day"],
                                                         items[2]["unavailable_fields"]["validity"]))
        self.assertEqual((None, None, "invalid_value", "invalid_value"), (items[3]["onset"], items[3]["ends"],
                                                                          items[3]["unavailable_fields"]["onset"],
                                                                          items[3]["unavailable_fields"]["ends"]))

    def test_text_fields_and_links_are_validated_not_parsed(self):
        q = tokyo()
        odd = self.alert(event=7, headline=None, description=["x"], link="javascript:alert(1)", language=3, id=12)
        result = normalize_alerts({"alerts": [odd]}, q, NOW)
        item = result.body["items"][0]
        self.assertEqual((None, None, None, None, None, None), (item["event"], item["headline"], item["description"], item["link"],
                                                                item["language"], item["id"]))
        self.assertEqual({"id": "invalid_value", "event": "invalid_value", "headline": "provider_field_absent",
                          "description": "invalid_value", "language": "invalid_value", "link": "invalid_value"},
                         {k: v for k, v in item["unavailable_fields"].items() if k in ("id", "event", "headline", "description",
                                                                                      "language", "link")})
        self.assertEqual(list(item["unavailable_fields"]),
                         [k for k in models.ALERT_ITEM_KEYS if k in item["unavailable_fields"]])

    def test_past_day_makes_no_request(self):
        q = tokyo("2026-11-01")
        result, handler = run_alerts({"alerts": [self.alert()]}, q)
        self.assertEqual([], handler.requests)
        self.assertTrue(result.usable)
        self.assertEqual(("not_applicable", "past_date", [], {"authority": "none", "provider": None, "basis": "not_requested"}),
                         (result.body["status"], result.body["reason"], result.body["items"], result.body["coverage"]))
        self.assertEqual("2026-11-04T05:40:12Z", result.body["as_of"])

    def test_weather_and_alert_parsing_fail_independently(self):
        q = tokyo()
        payload = vc_body(q.day, [{"datetime": TOKYO_TODAY, "source": "stats"}], alerts=[self.alert()])
        self.assertEqual("unclassifiable_rows", normalize_weather(payload, q, NOW).reason)
        self.assertEqual("active", normalize_alerts(payload, q, NOW).body["status"])
        broken_alerts = vc_body(q.day, [full_day(q.day, day_source="comb")], alerts="none")
        self.assertTrue(normalize_weather(broken_alerts, q, NOW).usable)
        self.assertEqual("invalid_payload", normalize_alerts(broken_alerts, q, NOW).reason)


# ---------------------------------------------------------------- conditions (plan §4.5)

ABSENT = object()
RAIN_PARTLY_CLOUDY = "type_21, type_42"                            # the fixture's default conditions value


def vc_condition(category="unknown", *, provider_code=None, label=None, details=()) -> dict:
    return {"category": category, "details": list(details), "label": label, "scheme": "visualcrossing_type",
            "provider_code": provider_code, "provider_description": None}


class ConditionCompletenessTests(unittest.TestCase):
    """Plan §4.5 through the real adapter and the coordinator; every other field stays complete."""

    def day_with(self, q, conditions_by_hour: dict) -> dict:
        day = full_day(q.day)
        for hour, value in conditions_by_hour.items():
            if value is ABSENT:
                del day["hours"][hour]["conditions"]
            else:
                day["hours"][hour]["conditions"] = value
        return day

    def checked(self, q, day):
        result, _ = run_weather(vc_body(q.day, [day]), q)
        self.assertEqual([], contract_problems(result, q))
        body = result.body
        self.assertEqual((24, 24), (len(body["hourly"]), len(body["periods"])))
        self.assertTrue(all(row[field] is not None for row in body["hourly"] for field in POINT_FIELDS))
        self.assertEqual(12.5, body["summary"]["temperature_min"])
        return body

    def test_absent_null_and_blank_conditions_are_provider_null_holes(self):
        q = tokyo("2026-11-06")
        body = self.checked(q, self.day_with(q, {0: ABSENT, 1: None, 2: "", 3: "   "}))
        rows = body["hourly"]
        self.assertEqual(("partial", {"rain": {"not_in_dataset": "all_rows"},
                                      "condition": {"provider_null": [rows[h]["time"] for h in range(4)]}}),
                         (body["status"], body["field_availability"]))
        self.assertEqual([vc_condition()] * 4, [row["condition"] for row in rows[:4]])
        self.assertEqual(vc_condition("rain", provider_code=RAIN_PARTLY_CLOUDY, label="Rain", details=("partly_cloudy",)),
                         rows[4]["condition"])

    def test_malformed_conditions_are_invalid_value_with_the_whole_raw_string_and_no_borrowed_label(self):
        q = tokyo("2026-11-06")
        raw = (37, "type_21, unexpected prose", "type_21,,type_42", "type_21, ", True, "Rain, Partially cloudy")
        body = self.checked(q, self.day_with(q, dict(enumerate(raw))))
        rows = body["hourly"]
        self.assertEqual(("partial", {"invalid_value": [rows[h]["time"] for h in range(6)]}),
                         (body["status"], body["field_availability"]["condition"]))
        self.assertEqual([vc_condition(provider_code=text) for text in ("37", "type_21, unexpected prose", "type_21,,type_42",
                                                                        "type_21, ", "True", "Rain, Partially cloudy")],
                         [row["condition"] for row in rows[:6]])

    def test_unlisted_ids_are_unmapped_without_a_hole_and_never_raise(self):
        q = tokyo("2026-11-06")
        long_id = "type_" + "7" * 5000
        body = self.checked(q, self.day_with(q, {0: "type_1000", 1: long_id, 2: "type_21,type_1000", 3: "type_043", 4: "1000"}))
        self.assertEqual(("ok", {"rain": {"not_in_dataset": "all_rows"}}), (body["status"], body["field_availability"]))
        self.assertEqual([vc_condition(provider_code="type_1000"), vc_condition(provider_code=long_id),
                          vc_condition("rain", provider_code="type_21,type_1000", label="Rain"),
                          vc_condition("clear", provider_code="type_043", label="Clear"), vc_condition(provider_code="1000")],
                         [row["condition"] for row in body["hourly"][:5]])

    def test_intentionally_unknown_ids_keep_their_labels_and_details_without_a_hole(self):
        q = tokyo("2026-11-06")
        body = self.checked(q, self.day_with(q, {0: "type_27", 1: "type_28", 2: "type_29", 3: "type_36"}))
        self.assertEqual(("ok", {"rain": {"not_in_dataset": "all_rows"}}), (body["status"], body["field_availability"]))
        self.assertEqual([vc_condition(provider_code="type_27", label="Sky coverage decreasing", details=("sky_trend",)),
                          vc_condition(provider_code="type_28", label="Sky coverage increasing", details=("sky_trend",)),
                          vc_condition(provider_code="type_29", label="Sky unchanged", details=("sky_trend",)),
                          vc_condition(provider_code="type_36", label="Squalls", details=("squalls",))],
                         [row["condition"] for row in body["hourly"][:4]])

    def test_condition_alone_moves_the_document_status_with_visual_crossing_selected(self):
        window_query = tokyo("2026-11-06")
        with_holes = self.day_with(window_query, {0: None, 1: "type_21, unexpected prose", 2: "type_1000"})
        cases = (("holes", with_holes, "partial", {"provider_null": ["2026-11-06T00:00:00+09:00"],
                                                    "invalid_value": ["2026-11-06T01:00:00+09:00"]}),
                 ("complete", full_day(window_query.day), "ok", None))
        for unit_system in units.UNIT_SYSTEMS:
            for name, day, status, condition_causes in cases:
                with self.subTest(units=unit_system, case=name):
                    q = tokyo("2026-11-06", units=unit_system)
                    handler = Recorder(lambda request, day=day: json_response(vc_body(q.day, [day])))
                    code, document = run_document(q, weather=[("visual-crossing", mocked_fetch(weather, handler))])
                    section = document["weather"]
                    expected = {"rain": {"not_in_dataset": "all_rows"}}
                    if condition_causes:
                        expected["condition"] = condition_causes
                    self.assertEqual((0, status, status), (code, section["status"], document["status"]))
                    self.assertEqual(expected, section["field_availability"])
                    self.assertEqual([("visual-crossing", "selected", None)],
                                     [(a["provider"], a["outcome"], a["reason"]) for a in section["attempts"]])
                    self.assertEqual(("ok", "none_reported"), (document["air_quality"]["status"], document["alerts"]["status"]))
                    # Each selected attempt names the provider its section's source names: real VC weather, synthetic AQ and alerts.
                    for kind, provider in (("weather", "visual-crossing"), ("air_quality", SYNTHETIC_AIR_QUALITY),
                                           ("alerts", SYNTHETIC_ALERTS)):
                        self.assertEqual((provider, [provider]), provenance(document[kind]), kind)
                    self.assertEqual((24, 54.5 if unit_system == "imperial" else 12.5),
                                     (len(section["hourly"]), section["hourly"][0]["temperature"]))
                    self.assertEqual(("unknown", "type_1000") if condition_causes else ("rain", RAIN_PARTLY_CLOUDY),
                                     (section["hourly"][0]["condition"]["category"], section["hourly"][2]["condition"]["provider_code"]))


if __name__ == "__main__":
    unittest.main()
