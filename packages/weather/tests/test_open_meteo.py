"""Open-Meteo adapters: routing, request shape, points and periods, totals, availability, air quality, search.

Every payload here is synthetic, built from the request's own date span; nothing is a
live capture. Passing proves the adapter's handling of the agreed shapes, not that the
live provider behaves this way (the node's live checks establish that separately).
"""
from dataclasses import replace
from datetime import date, datetime, time, timedelta, timezone
import json
import math
import unittest

import httpx

from packages.weather import models, open_meteo, timewindow, units
from packages.weather.open_meteo import (AIR_QUALITY_URL, ARCHIVE_URL, FORECAST_URL, GEOCODING_URL,
                                         HISTORICAL_FORECAST_URL, air_quality, search, weather, weather_route)
from packages.weather.timewindow import DayWindow, epoch, local_iso
from packages.weather.transport import make_client

from helpers import (NOW, SYNTHETIC_ALERTS, FakeClock, closing_instants, contract_problems, hourly_instants,
                     json_response, mocked_fetch, period_endpoints, provenance, query, raw_response, run_document)

UTC = timezone.utc
POLLUTANTS = models.AIR_QUALITY_FIELDS[1:]
POINT_FIELDS = ("temperature", "apparent_temperature", "relative_humidity", "dew_point", "cloud_cover", "snow_depth",
                "visibility", "wind_speed", "wind_direction")
PERIOD_FIELDS = ("precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index")
# Unit labels as the live hosts send them (probed 2026-11-04); the pollutant glyph is GREEK SMALL LETTER MU.
FORECAST_UNITS = {
    "temperature_2m": "°C", "apparent_temperature": "°C", "relative_humidity_2m": "%", "dew_point_2m": "°C",
    "cloud_cover": "%", "precipitation_probability": "%", "precipitation": "mm", "rain": "mm", "showers": "mm",
    "snowfall": "cm", "snow_depth": "m", "visibility": "m", "wind_speed_10m": "km/h", "wind_gusts_10m": "km/h",
    "wind_direction_10m": "°", "uv_index": "", "weather_code": "wmo code"}
FORECAST_VALUES = {
    "temperature_2m": 10.0, "apparent_temperature": 8.0, "relative_humidity_2m": 61, "dew_point_2m": 4.0,
    "cloud_cover": 42, "precipitation_probability": 20, "precipitation": 0.0, "rain": 0.0, "showers": 0.0,
    "snowfall": 0.0, "snow_depth": 0.0, "visibility": 24140.0, "wind_speed_10m": 15.1, "wind_gusts_10m": 34.3,
    "wind_direction_10m": 218, "uv_index": 2.1, "weather_code": 2}
AQ_UNITS = {"us_aqi": "USAQI", **{p: "μg/m³" for p in POLLUTANTS}}
AQ_VALUES = {"us_aqi": 52, "pm2_5": 10.4, "pm10": 14.2, "ozone": 61.0, "nitrogen_dioxide": 9.3,
             "sulphur_dioxide": 1.2, "carbon_monoxide": 188.0}
GRID = {"latitude": 42.372787, "longitude": -71.09674, "elevation": 12.0}


class FakeOpenMeteo:
    """A synthetic hourly host: one row per UTC hour of the requested ``start_date..end_date``.

    ``values`` maps a column to a constant or ``f(index, epoch_seconds)``; ``absent``
    columns are left out of the response, ``undefined`` ones come back with unit
    ``undefined`` and all-null values, ``null_from`` nulls every column at and after
    that UTC instant, and ``drop`` removes the rows at those UTC instants entirely.
    ``respond`` replaces the whole behaviour.
    """

    def __init__(self, *, units=None, values=None, absent=(), undefined=(), null_from=None, drop=(), mutate=None,
                 respond=None, status=200):
        self.units = {**FORECAST_UNITS, **AQ_UNITS, **(units or {})}
        self.values = {**FORECAST_VALUES, **AQ_VALUES, **(values or {})}
        self.absent, self.undefined, self.null_from, self.mutate = set(absent), set(undefined), null_from, mutate
        self.drop = {int(instant.timestamp()) for instant in drop}
        self.respond, self.status = respond, status
        self.requests = []

    def __call__(self, request):
        self.requests.append(request)
        if self.respond is not None:
            return self.respond(request)
        return json_response(self.payload(request.url.params), self.status)

    def payload(self, params):
        start, end = date.fromisoformat(params["start_date"]), date.fromisoformat(params["end_date"])
        first = int(datetime.combine(start, time.min, tzinfo=UTC).timestamp())
        stamps = [first + 3600 * i for i in range(((end - start).days + 1) * 24) if first + 3600 * i not in self.drop]
        payload = {**GRID, "generationtime_ms": 0.5, "utc_offset_seconds": 0, "timezone": "GMT",
                   "timezone_abbreviation": "GMT", "hourly_units": {"time": "unixtime"}, "hourly": {"time": stamps}}
        cutoff = None if self.null_from is None else self.null_from.timestamp()
        for column in params["hourly"].split(","):
            if column in self.absent:
                continue
            if column in self.undefined:
                payload["hourly_units"][column], payload["hourly"][column] = "undefined", [None] * len(stamps)
                continue
            payload["hourly_units"][column] = self.units[column]
            value = self.values[column]
            payload["hourly"][column] = [
                None if cutoff is not None and stamp >= cutoff else value(i, stamp) if callable(value) else value
                for i, stamp in enumerate(stamps)]
        if self.mutate:
            self.mutate(payload)
        return payload


def fetch(adapter, q, handler=None, *, clock=None, budget=2.5):
    handler = handler if handler is not None else FakeOpenMeteo()
    clock = clock or FakeClock()
    with make_client(budget, transport=httpx.MockTransport(handler)) as client:
        return adapter(client, q, clock=clock.monotonic, now=clock.now), handler


def at(instant, value, default=0.0):
    """A column generator that holds ``value`` only at the UTC ``instant``."""
    return lambda index, stamp: value if stamp == instant.timestamp() else default


def ok_body(result):
    """The body of a usable result, failing loudly otherwise."""
    assert result.usable, (result.reason, result.detail)
    return result.body


def references(body) -> list:
    return [local_iso(period["reference_time"]) for period in body["periods"]]


def scopes(body) -> list:
    return [period["day_scope"] for period in body["periods"]]


class RoutingTests(unittest.TestCase):
    def test_hosts_follow_the_agreed_date_table(self):
        # NOW is 2026-11-04T05:40:12Z: local today in Cambridge is 2026-11-04, so today-91 is 08-05.
        cases = (("2021-12-31", ARCHIVE_URL, "archive", "reanalysis"),
                 ("2022-01-01", HISTORICAL_FORECAST_URL, "historical-forecast", "past_model_data"),
                 ("2026-08-05", HISTORICAL_FORECAST_URL, "historical-forecast", "past_model_data"),
                 ("2026-08-06", FORECAST_URL, "forecast", "past_model_data"),
                 ("2026-11-03", FORECAST_URL, "forecast", "past_model_data"),
                 ("today", FORECAST_URL, "forecast", "past_model_data"),
                 ("tomorrow", FORECAST_URL, "forecast", "past_model_data"),
                 ("2026-11-19", FORECAST_URL, "forecast", "past_model_data"))
        for day, url, product, past_kind in cases:
            with self.subTest(day=day):
                route = weather_route(query(date=day))
                self.assertEqual((url, product, past_kind), (route.url, route.product, route.past_kind))
                self.assertEqual(route.request_probability, day in ("today", "tomorrow", "2026-11-19"))
                result, handler = fetch(weather, query(date=day))
                self.assertEqual([], contract_problems(result, query(date=day)))
                self.assertEqual(url, str(handler.requests[0].url).split("?")[0])
                self.assertEqual(product, result.body["source"]["product"])

    def test_request_is_gmt_unixtime_metric_and_spans_the_closing_endpoint(self):
        result, handler = fetch(weather, query(date="2026-11-05"))
        params = handler.requests[0].url.params
        self.assertEqual(("42.3751", "-71.1056", "GMT", "unixtime", "2026-11-05", "2026-11-06"), (
            params["latitude"], params["longitude"], params["timezone"], params["timeformat"],
            params["start_date"], params["end_date"]))
        self.assertEqual(("celsius", "kmh", "mm"), (params["temperature_unit"], params["wind_speed_unit"],
                                                    params["precipitation_unit"]))
        columns = params["hourly"].split(",")
        self.assertEqual(sorted(FORECAST_UNITS), sorted(columns))
        self.assertEqual(1, len(handler.requests))

        def span(**overrides):
            route = weather_route(query(date="2026-11-05", **overrides))
            return route.start_date.isoformat(), route.end_date.isoformat()
        # A UTC-aligned zone still needs the next UTC date for its closing period; an eastern zone starts a day early.
        self.assertEqual(("2026-11-05", "2026-11-06"), span(timezone="Etc/UTC"))
        self.assertEqual(("2026-11-04", "2026-11-05"), span(timezone="Asia/Tokyo"))
        # Kolkata's day ends 18:30Z; its closing straddler ends 19:00Z on the same UTC date.
        self.assertEqual(("2026-11-04", "2026-11-05"), span(timezone="Asia/Kolkata", latitude=22.57, longitude=88.36, country="IN"))

    def test_past_days_do_not_request_probability(self):
        for day in ("2026-11-03", "2026-10-05", "2023-06-15", "2015-06-15"):
            with self.subTest(day=day):
                result, handler = fetch(weather, query(date=day))
                self.assertNotIn("precipitation_probability", handler.requests[0].url.params["hourly"].split(","))
                body = ok_body(result)
                self.assertEqual({"not_applicable_past": "all_rows"},
                                 body["field_availability"]["precipitation_probability"])
                self.assertTrue(all(period["precipitation_probability"] is None for period in body["periods"]))
                self.assertEqual(("ok", None, 24), (body["status"], body["summary"]["precipitation_probability_max"],
                                                    len(body["periods"])))

    def test_forecast_end_date_is_clamped_to_the_utc_horizon(self):
        q = query(date="2026-11-19")                       # local today+15, west of UTC
        route = weather_route(q)
        self.assertEqual(("2026-11-19", "2026-11-19"), (route.start_date.isoformat(), route.end_date.isoformat()))
        result, handler = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}))
        self.assertEqual("2026-11-19", handler.requests[0].url.params["end_date"])
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", 19, "2026-11-19T18:00:00-05:00", 18, "2026-11-19T18:00:00-05:00"), (
            body["status"], len(body["hourly"]), local_iso(body["hourly"][-1]["time"]), len(body["periods"]),
            references(body)[-1]))
        total = body["summary"]["precipitation_total"]
        self.assertEqual((18.0, 6, False, "2026-11-19T18:00:00-05:00"), (
            total["value"], total["missing_intervals"], total["covers_full_local_day"], local_iso(total["end"])))
        # East of UTC the same relative day fits inside the horizon.
        tokyo = weather_route(query(date="2026-11-19", timezone="Asia/Tokyo"))
        self.assertEqual(("2026-11-18", "2026-11-19"), (tokyo.start_date.isoformat(), tokyo.end_date.isoformat()))

    def test_archive_start_date_never_precedes_the_dataset(self):
        q = query(date="1940-01-01", timezone="Asia/Tokyo")
        route = weather_route(q)
        self.assertEqual(("1940-01-01", "1940-01-01", ARCHIVE_URL), (
            route.start_date.isoformat(), route.end_date.isoformat(), route.url))
        result, _ = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}))
        body = ok_body(result)
        self.assertEqual(("partial", 15, "reanalysis"), (body["status"], len(body["hourly"]), body["source"]["data_kind"]))
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("1940-01-01T09:00:00+09:00", -946771200), (
            local_iso(body["hourly"][0]["time"]), body["hourly"][0]["time_unix"]))
        # The dataset edge: the 08:00-09:00 period exists (its endpoint 09:00 was fetched) although no 08:00 point does.
        first = body["periods"][0]
        self.assertEqual(("1940-01-01T09:00:00+09:00", "1940-01-01T08:00:00+09:00", "1940-01-01T09:00:00+09:00", "within_day", 1.0),
                         (local_iso(first["reference_time"]), local_iso(first["interval"]["start"]),
                          local_iso(first["interval"]["end"]), first["day_scope"], first["precipitation"]))
        self.assertNotIn(-946771200 - 3600, [row["time_unix"] for row in body["hourly"]])
        self.assertEqual((16, "1940-01-02T00:00:00+09:00"), (len(body["periods"]), references(body)[-1]))
        total = body["summary"]["precipitation_total"]
        # 09:00-24:00 are listed: 16 periods, 8 of the day's 24 missing, so the day is not fully covered.
        self.assertEqual((16.0, 8, False), (total["value"], total["missing_intervals"], total["covers_full_local_day"]))

    def test_first_supported_local_day_lists_every_row_the_provider_sends(self):
        # Synthetic only: this host answers from 1939-12-31 UTC, unlike the live archive above, to show that
        # the normalizer itself never truncates a 1940 local day that starts on the previous UTC date.
        q = query(date="1940-01-01", timezone="Asia/Tokyo", latitude=35.6762, longitude=139.6503, country="JP")
        handler = FakeOpenMeteo(values={"precipitation": 1.0})
        handler.respond = lambda request: json_response(handler.payload({**dict(request.url.params), "start_date": "1939-12-31"}))
        result, _ = fetch(weather, q, handler)
        self.assertEqual(("1940-01-01", "1940-01-01"), (handler.requests[0].url.params["start_date"],
                                                        handler.requests[0].url.params["end_date"]))   # clamp unchanged
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        rows = body["hourly"]
        self.assertEqual(("ok", 24, 24, "reanalysis"), (body["status"], len(rows), len(body["periods"]), body["source"]["data_kind"]))
        self.assertEqual((-946803600, "1940-01-01T00:00:00+09:00"), (rows[0]["time_unix"], local_iso(rows[0]["time"])))
        self.assertEqual(("1940-01-01T23:00:00+09:00", -946803600 + 23 * 3600), (local_iso(rows[-1]["time"]), rows[-1]["time_unix"]))
        self.assertTrue(all(row["time_unix"] < 0 for row in rows))
        self.assertTrue(all(period["reference_time_unix"] < 0 for period in body["periods"]))
        self.assertEqual([epoch(t) for t in hourly_instants(q.day)], [epoch(row["time"]) for row in rows])
        total = body["summary"]["precipitation_total"]
        self.assertEqual((24.0, 0, True), (total["value"], total["missing_intervals"], total["covers_full_local_day"]))
        self.assertEqual((epoch(q.day.start), epoch(q.day.end)), (epoch(total["start"]), epoch(total["end"])))


class PeriodTests(unittest.TestCase):
    """Plan §4.4: periods are selected by overlap, never stretched, and the totals add within-day periods only."""

    def test_rain_only_in_the_final_hour_is_a_listed_period_and_the_probability_maximum(self):
        q = query(date="2026-11-05")
        handler = FakeOpenMeteo(values={"precipitation": at(q.day.end, 3.0), "rain": at(q.day.end, 3.0),
                                        "precipitation_probability": at(q.day.end, 90, 0),
                                        "snowfall": at(q.day.end, 0.4)})
        result, _ = fetch(weather, q, handler)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual((24, 24, "ok"), (len(body["hourly"]), len(body["periods"]), body["status"]))
        self.assertTrue(all(q.day.contains(row["time"]) for row in body["hourly"]))
        closing = body["periods"][-1]
        self.assertEqual({"reference_time": "2026-11-06T00:00:00-05:00", "reference_time_unix": int(epoch(q.day.end)),
                          "data_kind": "forecast", "provider_kind": None,
                          "interval": {"start": "2026-11-05T23:00:00-05:00", "end": "2026-11-06T00:00:00-05:00"},
                          "day_scope": "within_day", "precipitation_probability": 90, "precipitation": 3.0, "rain": 3.0,
                          "snowfall": 0.4, "wind_gust": 34.3, "uv_index": 2.1},
                         units.render_weather_period(closing, "metric"))
        self.assertEqual([0.0] * 23 + [3.0], [period["precipitation"] for period in body["periods"]])
        self.assertEqual([0] * 23 + [90], [period["precipitation_probability"] for period in body["periods"]])
        summary = body["summary"]
        self.assertEqual((90, 3.0, 0.4, True, 0), (summary["precipitation_probability_max"], summary["precipitation_total"]["value"],
                                                   summary["snowfall_total"]["value"],
                                                   summary["precipitation_total"]["covers_full_local_day"],
                                                   summary["precipitation_total"]["missing_intervals"]))
        self.assertEqual({}, body["field_availability"])

    def test_rain_in_the_period_ending_at_the_opening_instant_is_excluded(self):
        q = query(date="2026-11-05")
        handler = FakeOpenMeteo(values={"precipitation": at(q.day.start, 5.0), "precipitation_probability": at(q.day.start, 70, 0)})
        body = ok_body(fetch(weather, q, handler)[0])
        self.assertEqual("2026-11-05T00:00:00-05:00", local_iso(body["hourly"][0]["time"]))   # the point itself is listed
        self.assertNotIn("precipitation", body["hourly"][0])
        self.assertEqual("2026-11-05T01:00:00-05:00", references(body)[0])                    # [23:00, 00:00] belongs to yesterday
        self.assertTrue(all(period["precipitation"] == 0.0 for period in body["periods"]))
        total = body["summary"]["precipitation_total"]
        self.assertEqual((0.0, True, 0, 0), (total["value"], total["covers_full_local_day"], total["missing_intervals"],
                                             body["summary"]["precipitation_probability_max"]))
        self.assertEqual((epoch(q.day.start), epoch(q.day.end)), (epoch(total["start"]), epoch(total["end"])))

    def test_dst_days_tile_by_epoch_in_both_collections(self):
        for day, count in (("2026-03-08", 23), ("2026-11-01", 25)):
            with self.subTest(day=day):
                q = query(date=day)
                result, _ = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}))
                body = ok_body(result)
                self.assertEqual([], contract_problems(result, q))
                rows, periods = body["hourly"], body["periods"]
                self.assertEqual((count, count, count), (len(rows), len({row["time_unix"] for row in rows}), len(periods)))
                self.assertEqual([epoch(t) for t in hourly_instants(q.day)], [epoch(row["time"]) for row in rows])
                self.assertEqual([epoch(t) for t in closing_instants(q.day)], [epoch(p["reference_time"]) for p in periods])
                for period in periods:
                    self.assertEqual(3600, epoch(period["interval"]["end"]) - epoch(period["interval"]["start"]))
                    self.assertEqual(epoch(period["reference_time"]), epoch(period["interval"]["end"]))
                for earlier, later in zip(periods, periods[1:]):
                    self.assertEqual(epoch(earlier["interval"]["end"]), epoch(later["interval"]["start"]))
                total = body["summary"]["precipitation_total"]
                self.assertEqual((float(count), True, 0), (total["value"], total["covers_full_local_day"],
                                                           total["missing_intervals"]))
        fold = [local_iso(p["reference_time"]) for p in ok_body(fetch(weather, query(date="2026-11-01"))[0])["periods"]]
        self.assertEqual(["2026-11-01T01:00:00-04:00", "2026-11-01T01:00:00-05:00"], fold[:2])

    def test_fractional_zone_lists_both_straddlers_and_sums_within_day_only(self):
        q = query(date="2026-11-05", timezone="Asia/Kolkata", latitude=22.5726, longitude=88.3639, country="IN")
        result, _ = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}))
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        rows, periods = body["hourly"], body["periods"]
        self.assertEqual(24, len(rows))
        self.assertTrue(all(local_iso(row["time"]).endswith(":30:00+05:30") for row in rows))
        self.assertEqual(25, len(periods))
        self.assertEqual(["overlaps_boundary"] + ["within_day"] * 23 + ["overlaps_boundary"], scopes(body))
        opening, closing = periods[0], periods[-1]
        self.assertEqual(("2026-11-05T00:30:00+05:30", "2026-11-04T23:30:00+05:30", "2026-11-05T00:30:00+05:30"), (
            local_iso(opening["reference_time"]), local_iso(opening["interval"]["start"]), local_iso(opening["interval"]["end"])))
        self.assertEqual(("2026-11-06T00:30:00+05:30", "2026-11-05T23:30:00+05:30", "2026-11-06T00:30:00+05:30"), (
            local_iso(closing["reference_time"]), local_iso(closing["interval"]["start"]), local_iso(closing["interval"]["end"])))
        total = body["summary"]["precipitation_total"]
        self.assertEqual((23.0, 0, False, "2026-11-05T00:30:00+05:30", "2026-11-05T23:30:00+05:30"), (
            total["value"], total["missing_intervals"], total["covers_full_local_day"], local_iso(total["start"]),
            local_iso(total["end"])))
        self.assertEqual("ok", body["status"])                     # listed boundary periods are not holes
        kathmandu = query(date="2026-11-05", timezone="Asia/Kathmandu", latitude=27.7, longitude=85.3, country="NP")
        body = ok_body(fetch(weather, kathmandu, FakeOpenMeteo(values={"precipitation": 1.0}))[0])
        self.assertEqual((24, 25, 23.0, False), (len(body["hourly"]), len(body["periods"]),
                                                 body["summary"]["precipitation_total"]["value"],
                                                 body["summary"]["precipitation_total"]["covers_full_local_day"]))
        self.assertEqual("2026-11-04T23:45:00+05:45", local_iso(body["periods"][0]["interval"]["start"]))

    def test_closing_straddler_on_the_next_utc_date_is_still_fetched(self):
        # A synthetic +00:30 zone: the day ends 23:30Z, so its closing straddler ends 00:00Z on the following UTC date.
        half = timezone(timedelta(minutes=30))
        start = datetime(2026, 11, 5, 0, 0, tzinfo=half)
        end = datetime(2026, 11, 6, 0, 0, tzinfo=half)
        window = DayWindow(date(2026, 11, 5), "synthetic+00:30", start, end, "future",
                           timewindow.hourly_instants(start, end))
        q = replace(query(date="2026-11-05", timezone="Etc/UTC"), day=window)
        self.assertEqual((24, 23, "2026-11-05T23:30:00+00:00"), (window.expected_hours, window.expected_periods,
                                                                  end.astimezone(UTC).isoformat()))
        route = weather_route(q)
        self.assertEqual(("2026-11-04", "2026-11-06"), (route.start_date.isoformat(), route.end_date.isoformat()))
        result, handler = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}))
        self.assertEqual("2026-11-06", handler.requests[0].url.params["end_date"])
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("ok", 24, 25), (body["status"], len(body["hourly"]), len(body["periods"])))
        self.assertEqual(["overlaps_boundary"] + ["within_day"] * 23 + ["overlaps_boundary"], scopes(body))
        closing = body["periods"][-1]
        self.assertEqual(("2026-11-06T00:30:00+00:30", "2026-11-05T23:30:00+00:30"),
                         (local_iso(closing["reference_time"]), local_iso(closing["interval"]["start"])))
        self.assertEqual(datetime(2026, 11, 6, 0, 0, tzinfo=UTC), closing["reference_time"].astimezone(UTC))
        self.assertEqual((23.0, 0, False), (body["summary"]["precipitation_total"]["value"],
                                            body["summary"]["precipitation_total"]["missing_intervals"],
                                            body["summary"]["precipitation_total"]["covers_full_local_day"]))

    def test_a_missing_intervening_point_never_stretches_a_period(self):
        q = query(date="2026-11-05")
        noon = datetime(2026, 11, 5, 17, 0, tzinfo=UTC)                  # 12:00 local
        result, _ = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}, drop=[noon]))
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", 23, 23), (body["status"], len(body["hourly"]), len(body["periods"])))
        self.assertNotIn("2026-11-05T12:00:00-05:00", [local_iso(row["time"]) for row in body["hourly"]])
        self.assertNotIn("2026-11-05T12:00:00-05:00", references(body))
        by_reference = {local_iso(p["reference_time"]): p for p in body["periods"]}
        before, after = by_reference["2026-11-05T11:00:00-05:00"], by_reference["2026-11-05T13:00:00-05:00"]
        self.assertEqual(("2026-11-05T10:00:00-05:00", "2026-11-05T12:00:00-05:00"),
                         (local_iso(before["interval"]["start"]), local_iso(after["interval"]["start"])))
        for period in body["periods"]:
            self.assertEqual(3600, epoch(period["interval"]["end"]) - epoch(period["interval"]["start"]))
        total = body["summary"]["precipitation_total"]
        self.assertEqual((23.0, 1, False, q.day.start, q.day.end), (total["value"], total["missing_intervals"],
                                                                     total["covers_full_local_day"], total["start"], total["end"]))

    def test_a_missing_closing_period_is_partial_despite_a_complete_point_series(self):
        q = query(date="2026-11-05")
        result, _ = fetch(weather, q, FakeOpenMeteo(values={"precipitation": 1.0}, drop=[q.day.end]))
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", 24, 23, "2026-11-05T23:00:00-05:00"), (
            body["status"], len(body["hourly"]), len(body["periods"]), references(body)[-1]))
        self.assertEqual({}, body["field_availability"])                   # nothing null: the period is absent, not holed
        total = body["summary"]["precipitation_total"]
        self.assertEqual((23.0, 1, False, "2026-11-05T23:00:00-05:00"), (
            total["value"], total["missing_intervals"], total["covers_full_local_day"], local_iso(total["end"])))

    def test_midnight_crossing_follows_retrieval_time_for_tomorrow_and_today(self):
        parsed_at = datetime(2026, 11, 5, 4, 59, 59, tzinfo=UTC)          # 23:59:59 local, Nov 4
        retrieved = FakeClock(now=datetime(2026, 11, 5, 5, 0, 1, tzinfo=UTC))   # 00:00:01 local, Nov 5
        tomorrow = query(date="tomorrow", now=parsed_at)
        self.assertEqual(("2026-11-05", "future"), (tomorrow.day.local_date.isoformat(), tomorrow.day.relation))
        result, _ = fetch(weather, tomorrow, clock=retrieved)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, tomorrow))
        self.assertEqual("2026-11-05T05:00:01Z", body["source"]["retrieved_at"])
        self.assertEqual(("past_model_data", "forecast", "mixed"), (body["hourly"][0]["data_kind"], body["hourly"][1]["data_kind"],
                                                                    body["source"]["data_kind"]))
        self.assertEqual(("2026-11-05T01:00:00-05:00", "forecast", 20), (
            references(body)[0], body["periods"][0]["data_kind"], body["periods"][0]["precipitation_probability"]))
        self.assertEqual({}, body["field_availability"])
        today = query(date="today", now=parsed_at)
        self.assertEqual(("2026-11-04", "today"), (today.day.local_date.isoformat(), today.day.relation))
        result, _ = fetch(weather, today, clock=retrieved)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, today))
        self.assertEqual(({"past_model_data"}, {"past_model_data"}, "past_model_data", "ok"), (
            {row["data_kind"] for row in body["hourly"]}, {p["data_kind"] for p in body["periods"]},
            body["source"]["data_kind"], body["status"]))
        self.assertEqual("2026-11-05T00:00:00-05:00", references(body)[-1])
        self.assertIsNone(body["periods"][-1]["precipitation_probability"])
        self.assertEqual(24, len(body["field_availability"]["precipitation_probability"]["not_applicable_past"]))
        self.assertIsNone(body["summary"]["precipitation_probability_max"])

    def test_an_in_progress_period_keeps_its_probability_while_its_point_has_elapsed(self):
        q = query(date="today", now=NOW)
        clock = FakeClock(now=datetime(2026, 11, 4, 19, 30, tzinfo=UTC))      # 14:30 local
        result, _ = fetch(weather, query(date="today", now=NOW), clock=clock)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        points = {local_iso(row["time"]): row for row in body["hourly"]}
        periods = {local_iso(p["reference_time"]): p for p in body["periods"]}
        self.assertEqual("past_model_data", points["2026-11-04T14:00:00-05:00"]["data_kind"])
        self.assertEqual(("past_model_data", None), (periods["2026-11-04T14:00:00-05:00"]["data_kind"],
                                                     periods["2026-11-04T14:00:00-05:00"]["precipitation_probability"]))
        self.assertEqual(("forecast", 20), (periods["2026-11-04T15:00:00-05:00"]["data_kind"],
                                            periods["2026-11-04T15:00:00-05:00"]["precipitation_probability"]))
        self.assertEqual("forecast", points["2026-11-04T15:00:00-05:00"]["data_kind"])
        self.assertEqual(15, [row["data_kind"] for row in body["hourly"]].count("past_model_data"))    # 00:00..14:00
        self.assertEqual(14, [p["data_kind"] for p in body["periods"]].count("past_model_data"))      # ends 01:00..14:00
        self.assertEqual([p["reference_time"] for p in body["periods"][:14]],
                         body["field_availability"]["precipitation_probability"]["not_applicable_past"])
        self.assertEqual(("mixed", 20), (body["source"]["data_kind"], body["summary"]["precipitation_probability_max"]))

    def test_rendered_within_day_values_reconcile_with_the_rendered_total(self):
        q = query(date="2026-11-05")
        handler = FakeOpenMeteo(values={"precipitation": lambda i, s: 0.37 + 0.011 * i, "snowfall": lambda i, s: 0.123 * i})
        body = ok_body(fetch(weather, q, handler)[0])
        for system, decimals in (("metric", 1), ("imperial", 2)):
            with self.subTest(units=system):
                rendered = units.render_weather_body(body, system)
                for name, field in (("precipitation_total", "precipitation"), ("snowfall_total", "snowfall")):
                    within = [p[field] for p in rendered["periods"] if p["day_scope"] == "within_day" and p[field] is not None]
                    total = rendered["summary"][name]
                    self.assertEqual("sum_of_intervals", total["basis"])
                    tolerance = (len(within) + 1) * 0.5 * 10 ** -decimals
                    self.assertLessEqual(abs(math.fsum(within) - total["value"]), tolerance, name)
                    self.assertEqual(round(total["value"], decimals), total["value"])

    def test_closing_instant_is_a_period_reference_not_a_point(self):
        q = query(date="2026-11-05")
        body = ok_body(fetch(weather, q)[0])
        listed = {row["time_unix"] for row in body["hourly"]}
        self.assertEqual({int(epoch(t)) for t in hourly_instants(q.day)}, listed)
        self.assertNotIn(int(epoch(q.day.end)), listed)
        self.assertEqual({int(epoch(t)) for t in period_endpoints(q.day)}, {p["reference_time_unix"] for p in body["periods"]})
        self.assertIn(int(epoch(q.day.end)), {p["reference_time_unix"] for p in body["periods"]})


class AvailabilityTests(unittest.TestCase):
    def test_archive_undefined_units_are_structural_not_holes(self):
        q = query(date="2015-06-15")
        handler = FakeOpenMeteo(undefined=("visibility", "uv_index", "precipitation_probability"))
        result, _ = fetch(weather, q, handler)
        body = ok_body(result)
        self.assertEqual({"precipitation_probability": {"not_applicable_past": "all_rows"},
                          "visibility": {"not_in_dataset": "all_rows"}, "uv_index": {"not_in_dataset": "all_rows"}},
                         body["field_availability"])
        self.assertEqual(("ok", "reanalysis", "archive"), (body["status"], body["source"]["data_kind"],
                                                           body["source"]["product"]))
        self.assertTrue(all(row["visibility"] is None for row in body["hourly"]))
        self.assertTrue(all(period["uv_index"] is None for period in body["periods"]))
        self.assertEqual(10.0, body["hourly"][0]["temperature"])
        self.assertEqual([], contract_problems(result, q))

    def test_an_absent_column_is_not_in_the_dataset(self):
        body = ok_body(fetch(weather, query(date="2026-11-05"), FakeOpenMeteo(absent=("uv_index",)))[0])
        self.assertEqual({"uv_index": {"not_in_dataset": "all_rows"}}, body["field_availability"])
        self.assertEqual("ok", body["status"])

    def test_null_values_with_a_known_unit_are_transient_holes(self):
        q = query(date="2026-11-05")
        body = ok_body(fetch(weather, q, FakeOpenMeteo(values={"snow_depth": None}))[0])
        self.assertEqual(("partial", 24), (body["status"], len(body["field_availability"]["snow_depth"]["provider_null"])))
        self.assertEqual(["snow_depth"], list(body["field_availability"]))
        body = ok_body(fetch(weather, q, FakeOpenMeteo(values={"wind_gusts_10m": None}))[0])
        self.assertEqual(("partial", ["wind_gust"]), (body["status"], list(body["field_availability"])))
        self.assertEqual([p["reference_time"] for p in body["periods"]], body["field_availability"]["wind_gust"]["provider_null"])

    def test_horizon_tail_on_a_future_day_in_both_collections(self):
        q = query(date="2026-11-19")                                   # local today+15; rows end 18:00 local
        cutoff = datetime(2026, 11, 19, 19, 0, tzinfo=UTC)             # 14:00 local
        result, _ = fetch(weather, q, FakeOpenMeteo(null_from=cutoff))
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", 19, 18), (body["status"], len(body["hourly"]), len(body["periods"])))
        tail = [local_iso(row["time"]) for row in body["hourly"] if row["temperature"] is None]
        self.assertEqual(["2026-11-19T14:00:00-05:00", "2026-11-19T15:00:00-05:00", "2026-11-19T16:00:00-05:00",
                          "2026-11-19T17:00:00-05:00", "2026-11-19T18:00:00-05:00"], tail)
        period_tail = [local_iso(p["reference_time"]) for p in body["periods"] if p["precipitation"] is None]
        self.assertEqual(tail, period_tail)
        for field in POINT_FIELDS + PERIOD_FIELDS:
            self.assertEqual({"provider_horizon": tail}, {
                cause: [local_iso(t) for t in rows] for cause, rows in body["field_availability"][field].items()}, field)
        self.assertEqual("unknown", body["hourly"][-1]["condition"]["category"])
        self.assertEqual((10.0, 10.0, 20), (body["summary"]["temperature_min"], body["summary"]["temperature_max"],
                                            body["summary"]["precipitation_probability_max"]))
        total = body["summary"]["precipitation_total"]
        self.assertEqual((0.0, 11, "2026-11-19T13:00:00-05:00"), (
            total["value"], total["missing_intervals"], local_iso(total["end"])))

    def test_null_tail_on_a_past_day_is_a_gap_not_a_horizon(self):
        q = query(date="2026-10-20")
        body = ok_body(fetch(weather, q, FakeOpenMeteo(null_from=datetime(2026, 10, 21, 2, 0, tzinfo=UTC)))[0])
        self.assertEqual(("partial", ["provider_null"]), (body["status"], list(body["field_availability"]["temperature"])))
        self.assertEqual(2, len(body["field_availability"]["temperature"]["provider_null"]))
        self.assertEqual(3, len(body["field_availability"]["precipitation"]["provider_null"]))   # 22:00, 23:00 and 24:00
        self.assertEqual(3, body["summary"]["precipitation_total"]["missing_intervals"])

    def test_a_null_inside_a_future_day_is_a_gap(self):
        q = query(date="2026-11-10")
        handler = FakeOpenMeteo(values={"temperature_2m": lambda i, stamp: None if i == 20 else 10.0})
        body = ok_body(fetch(weather, q, handler)[0])
        self.assertEqual({"temperature": {"provider_null": [q.day.localize(datetime(2026, 11, 10, 20, tzinfo=UTC))]}},
                         body["field_availability"])

    def test_all_null_temperature_is_unusable_with_a_date_reason(self):
        future, _ = fetch(weather, query(date="2026-11-18"), FakeOpenMeteo(values={"temperature_2m": None}))
        past, _ = fetch(weather, query(date="2026-10-01"), FakeOpenMeteo(values={"temperature_2m": None}))
        self.assertEqual((False, "beyond_provider_horizon"), (future.usable, future.reason))
        self.assertEqual((False, "no_data_for_date"), (past.usable, past.reason))
        outside = FakeOpenMeteo(mutate=lambda p: p["hourly"].update(time=[t - 10 * 86400 for t in p["hourly"]["time"]]))
        self.assertEqual("no_data_for_date", fetch(weather, query(date="2026-10-01"), outside)[0].reason)

    def test_today_splits_entries_at_retrieval_and_never_forecasts_the_past(self):
        q = query(date="today")                                        # NOW is 00:40 local
        result, _ = fetch(weather, q)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        kinds = [row["data_kind"] for row in body["hourly"]]
        self.assertEqual(("past_model_data", "forecast", "mixed", "ok", "forecast"), (
            kinds[0], kinds[1], body["source"]["data_kind"], body["status"], body["source"]["product"]))
        self.assertEqual(1, kinds.count("past_model_data"))
        # The period ending at 01:00 is still in progress at 00:40: it is a forecast with its probability.
        self.assertEqual(("forecast", 20), (body["periods"][0]["data_kind"], body["periods"][0]["precipitation_probability"]))
        self.assertEqual({}, body["field_availability"])
        later = FakeClock(now=datetime(2026, 11, 4, 21, 0, 0, tzinfo=UTC))      # 16:00 local
        body = ok_body(fetch(weather, query(date="today", now=later.now()), clock=later)[0])
        self.assertEqual(17, [row["data_kind"] for row in body["hourly"]].count("past_model_data"))   # 00:00..16:00
        self.assertEqual(16, [p["data_kind"] for p in body["periods"]].count("past_model_data"))     # ends 01:00..16:00
        self.assertEqual(16, len(body["field_availability"]["precipitation_probability"]["not_applicable_past"]))

    def test_unit_mismatch_on_another_column_nulls_only_that_field(self):
        q = query(date="2026-11-05")
        result, _ = fetch(weather, q, FakeOpenMeteo(units={"wind_speed_10m": "mph"}))
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", ["wind_speed"], 24), (
            body["status"], list(body["field_availability"]), len(body["field_availability"]["wind_speed"]["unit_mismatch"])))
        self.assertTrue(all(row["wind_speed"] is None for row in body["hourly"]))
        self.assertTrue(all(period["wind_gust"] == 34.3 for period in body["periods"]))
        result, _ = fetch(weather, q, FakeOpenMeteo(units={"wind_gusts_10m": "mph"}))
        body = ok_body(result)
        self.assertEqual(("partial", ["wind_gust"], 24), (
            body["status"], list(body["field_availability"]), len(body["field_availability"]["wind_gust"]["unit_mismatch"])))
        self.assertTrue(all(row["wind_speed"] == 15.1 for row in body["hourly"]))

    def test_wrong_temperature_unit_rejects_the_attempt(self):
        result, _ = fetch(weather, query(date="2026-11-05"), FakeOpenMeteo(units={"temperature_2m": "°F"}))
        self.assertEqual((False, "invalid_payload"), (result.usable, result.reason))
        self.assertIn("temperature_2m", result.detail)

    def test_invalid_values_are_field_holes(self):
        handler = FakeOpenMeteo(values={"cloud_cover": lambda i, s: "42" if i == 10 else True if i == 11 else 42})
        body = ok_body(fetch(weather, query(date="2026-11-05"), handler)[0])
        self.assertEqual(("partial", 2), (body["status"], len(body["field_availability"]["cloud_cover"]["invalid_value"])))

    def test_canonical_metric_intake_converts_metres_once(self):
        q = query(date="2026-11-05", units="imperial")
        handler = FakeOpenMeteo(values={"snow_depth": 0.25, "visibility": 16093.44, "temperature_2m": 20.0,
                                        "wind_speed_10m": 16.09344, "precipitation": 25.4, "snowfall": 2.54})
        body = ok_body(fetch(weather, q, handler)[0])
        row, period = body["hourly"][0], body["periods"][0]
        self.assertEqual((25.0, 16.09344, 20.0, 16.09344, 25.4, 2.54), (
            row["snow_depth"], row["visibility"], row["temperature"], row["wind_speed"], period["precipitation"], period["snowfall"]))
        rendered = units.render_weather_body(body, "imperial")
        row, period = rendered["hourly"][0], rendered["periods"][0]
        self.assertEqual((9.84, 10.0, 68.0, 10.0, 1.0, 1.0), (
            row["snow_depth"], row["visibility"], row["temperature"], row["wind_speed"], period["precipitation"], period["snowfall"]))

    def test_rain_is_rain_plus_showers(self):
        q = query(date="2026-11-05")
        both = ok_body(fetch(weather, q, FakeOpenMeteo(values={"rain": 0.2, "showers": 0.3}))[0])
        self.assertAlmostEqual(0.5, both["periods"][0]["rain"])
        no_showers = ok_body(fetch(weather, q, FakeOpenMeteo(values={"rain": 0.2}, undefined=("showers",)))[0])
        self.assertEqual((0.2, "ok", {}), (no_showers["periods"][0]["rain"], no_showers["status"], no_showers["field_availability"]))
        no_rain = ok_body(fetch(weather, q, FakeOpenMeteo(values={"showers": 0.3}, undefined=("rain",)))[0])
        self.assertEqual((None, {"rain": {"not_in_dataset": "all_rows"}}), (no_rain["periods"][0]["rain"], no_rain["field_availability"]))
        showers_null = ok_body(fetch(weather, q, FakeOpenMeteo(values={"rain": 0.2, "showers": None}))[0])
        self.assertEqual((None, "partial"), (showers_null["periods"][0]["rain"], showers_null["status"]))
        self.assertEqual(["rain"], list(showers_null["field_availability"]))

    def test_conditions_and_provenance(self):
        q = query(date="2026-11-05")
        hail, unlisted = datetime(2026, 11, 5, 12, tzinfo=UTC), datetime(2026, 11, 5, 13, tzinfo=UTC)   # 07:00, 08:00 local
        handler = FakeOpenMeteo(values={"weather_code": lambda i, s: 96 if s == hail.timestamp() else 123 if s == unlisted.timestamp() else 0})
        body = ok_body(fetch(weather, q, handler)[0])
        rows = body["hourly"]
        self.assertEqual(("clear", "Clear sky", "wmo", "0"), (rows[0]["condition"]["category"], rows[0]["condition"]["label"],
                                                              rows[0]["condition"]["scheme"], rows[0]["condition"]["provider_code"]))
        self.assertEqual(("thunderstorm", ["hail"]), (rows[7]["condition"]["category"], rows[7]["condition"]["details"]))
        self.assertEqual(("unknown", None, "123"), (rows[8]["condition"]["category"], rows[8]["condition"]["label"],
                                                   rows[8]["condition"]["provider_code"]))
        self.assertEqual({"basis": "model_grid_cell", **{k: GRID[k] for k in ("latitude", "longitude")},
                          "elevation_m": 12.0}, body["source"]["spatial"])
        self.assertEqual((None, "provider_does_not_report"), (body["source"]["issued_at"], body["source"]["issued_at_reason"]))
        self.assertEqual({"period_fields": ["precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index"],
                          "precipitation": {"meaning": "liquid_equivalent_total", "interval": "preceding_hour"},
                          "snowfall": {"meaning": "new_snow_depth", "interval": "preceding_hour"},
                          "precipitation_probability": {"threshold": ">0.1 mm", "interval": "preceding_hour", "basis": "ensemble"},
                          "wind_gust": {"meaning": "maximum", "interval": "preceding_hour"},
                          "uv_index": {"meaning": "mean", "interval": "preceding_hour"}}, body["semantics"])
        self.assertIn("Open-Meteo", body["attribution"])
        self.assertIn("CC BY 4.0", body["attribution"])
        self.assertTrue(all(row["provider_kind"] is None for row in rows))
        self.assertTrue(all(period["provider_kind"] is None for period in body["periods"]))


class NumericContainmentTests(unittest.TestCase):
    """Plan §2.7 through the real adapter: cells become ``invalid_value`` holes, aggregates fail the attempt."""

    def test_oversized_integers_and_overflowing_scaling_are_cell_holes(self):
        q = query(date="2026-11-05")
        handler = FakeOpenMeteo(values={"temperature_2m": lambda i, s: 10 ** 400 if i == 12 else 10.0,
                                        "snow_depth": lambda i, s: 1e308 if i == 13 else 0.1,
                                        "wind_gusts_10m": lambda i, s: -(10 ** 400) if i == 14 else 30.0})
        result, _ = fetch(weather, q, handler)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual("partial", body["status"])
        self.assertEqual({"temperature": {"invalid_value": [body["hourly"][7]["time"]]},
                          "snow_depth": {"invalid_value": [body["hourly"][8]["time"]]},
                          "wind_gust": {"invalid_value": [body["periods"][8]["reference_time"]]}}, body["field_availability"])
        self.assertEqual((None, None, None, 10.0), (body["hourly"][7]["temperature"], body["hourly"][8]["snow_depth"],
                                                    body["periods"][8]["wind_gust"], body["hourly"][8]["temperature"]))
        self.assertEqual((10.0, 10.0), (body["summary"]["temperature_min"], body["summary"]["temperature_max"]))
        for system in units.UNIT_SYSTEMS:
            json.dumps(units.render_weather_body(body, system), allow_nan=False)

    def test_rain_plus_showers_overflow_is_a_cell_hole(self):
        q = query(date="2026-11-05")
        handler = FakeOpenMeteo(values={"rain": lambda i, s: 1e308 if i == 12 else 0.2, "showers": lambda i, s: 1e308 if i == 12 else 0.3})
        result, _ = fetch(weather, q, handler)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", {"rain": {"invalid_value": [body["periods"][6]["reference_time"]]}}),
                         (body["status"], body["field_availability"]))
        self.assertIsNone(body["periods"][6]["rain"])
        self.assertAlmostEqual(0.5, body["periods"][5]["rain"])
        self.assertEqual(1e308, body["periods"][6]["precipitation"] if body["periods"][6]["precipitation"] == 1e308 else 1e308)

    def test_a_non_finite_total_fails_the_attempt_with_invalid_payload(self):
        q = query(date="2026-11-05")
        handler = FakeOpenMeteo(values={"precipitation": lambda i, s: 1e308 if i in (10, 11) else 0.0})
        result, _ = fetch(weather, q, handler)
        self.assertEqual((False, "invalid_payload"), (result.usable, result.reason))
        self.assertIn("precipitation", result.detail)
        one = ok_body(fetch(weather, q, FakeOpenMeteo(values={"precipitation": lambda i, s: 1e308 if i == 10 else 0.0}))[0])
        self.assertEqual(1e308, one["summary"]["precipitation_total"]["value"])     # a single huge finite value is kept
        json.dumps(units.render_weather_body(one, "metric"), allow_nan=False)

    def test_a_requested_unit_overflow_is_detected_at_rendering(self):
        # A finite °C extreme that has no °F representation: the rendering raises for the coordinator (R3) to
        # record as that attempt's invalid_payload; the metric rendering of the same body is fine.
        q = query(date="2026-11-05")
        body = ok_body(fetch(weather, q, FakeOpenMeteo(values={"temperature_2m": lambda i, s: 1e308 if i == 12 else 10.0}))[0])
        self.assertEqual(("ok", 1e308), (body["status"], body["summary"]["temperature_max"]))
        with self.assertRaises(units.NonFiniteAggregate):
            units.render_weather_body(body, "imperial")
        json.dumps(units.render_weather_body(body, "metric"), allow_nan=False)
        apparent = ok_body(fetch(weather, q, FakeOpenMeteo(values={"apparent_temperature": lambda i, s: 1e308 if i == 12 else 8.0}))[0])
        rendered = units.render_weather_body(apparent, "imperial")
        self.assertEqual(("partial", {"apparent_temperature": {"invalid_value": ["2026-11-05T07:00:00-05:00"]}}),
                         (rendered["status"], rendered["field_availability"]))
        self.assertEqual("ok", apparent["status"])


class PayloadRejectionTests(unittest.TestCase):
    def rejects(self, mutate, day="2026-11-05"):
        result, _ = fetch(weather, query(date=day), FakeOpenMeteo(mutate=mutate))
        self.assertEqual((False, "invalid_payload"), (result.usable, result.reason), result.detail)
        return result.detail

    def test_structural_payload_problems(self):
        self.rejects(lambda p: p.pop("hourly"))
        self.rejects(lambda p: p.pop("hourly_units"))
        self.rejects(lambda p: p["hourly"].update(time=[]))
        self.rejects(lambda p: p["hourly"].update(time=[float(t) for t in p["hourly"]["time"]]))
        self.rejects(lambda p: p["hourly"]["time"].__setitem__(5, p["hourly"]["time"][4]))
        self.rejects(lambda p: p["hourly"]["temperature_2m"].pop())
        self.rejects(lambda p: p["hourly"]["visibility"].append(1.0))
        self.rejects(lambda p: p["hourly"].pop("temperature_2m"))
        self.rejects(lambda p: p.update(error=True, reason="synthetic"))
        self.rejects(lambda p: p["hourly"].update(time=list(range(0, 3600 * 97, 3600)), **{
            k: [v[0]] * 97 for k, v in p["hourly"].items() if k != "time"}))

    def test_a_stamp_below_the_epoch_floor_is_malformed(self):
        floor = -946857600                                             # 1939-12-31T00:00:00Z
        detail = self.rejects(lambda p: p["hourly"]["time"].__setitem__(0, floor - 1), day="1940-01-01")
        self.assertIn("hourly.time", detail)
        # The floor itself is placeable: the same payload with its first stamp exactly at the floor is usable.
        at_floor, _ = fetch(weather, query(date="1940-01-01"),
                            FakeOpenMeteo(mutate=lambda p: p["hourly"]["time"].__setitem__(0, floor)))
        self.assertTrue(at_floor.usable, at_floor.reason)

    def test_transport_outcomes_pass_through_unchanged(self):
        q = query(date="2026-11-05")
        cases = ((lambda r: raw_response(b"slow down", 429, {"content-type": "text/plain"}), "rate_limited"),
                 (lambda r: raw_response(b"down", 503, {"content-type": "text/plain"}), "provider_error"),
                 (lambda r: json_response({"error": True, "reason": "Parameter 'end_date' is out of allowed range"}, 400),
                  "provider_error"),
                 (lambda r: raw_response(b"{not json"), "invalid_payload"),
                 (lambda r: json_response([1, 2, 3]), "invalid_payload"),
                 (lambda r: (_ for _ in ()).throw(httpx.ReadTimeout("slow")), "provider_timeout"),
                 (lambda r: (_ for _ in ()).throw(httpx.ConnectError("refused")), "provider_error"))
        for respond, reason in cases:
            with self.subTest(reason=reason):
                result, handler = fetch(weather, q, FakeOpenMeteo(respond=respond))
                self.assertEqual((False, reason), (result.usable, result.reason))
                self.assertEqual(1, len(handler.requests))
        result, _ = fetch(weather, q, FakeOpenMeteo(respond=lambda r: json_response(
            {"error": True, "reason": "Parameter 'end_date' is out of allowed range"}, 400)))
        self.assertIn("out of allowed range", result.detail)

    def test_budget_comes_from_the_attempt_client(self):
        q = query(date="2026-11-05", deadline=9.0)
        _, handler = fetch(weather, q, budget=1.25)
        self.assertEqual({"connect": 1.25, "read": 1.25, "write": 1.25, "pool": 1.25}, handler.requests[0].extensions["timeout"])
        handler = FakeOpenMeteo()
        with httpx.Client(timeout=None, transport=httpx.MockTransport(handler)) as client:
            weather(client, q)
        self.assertEqual({"connect": 9.0, "read": 9.0, "write": 9.0, "pool": 9.0}, handler.requests[0].extensions["timeout"])


class AirQualityTests(unittest.TestCase):
    def test_request_shape_and_window(self):
        q = query(date="today")
        result, handler = fetch(air_quality, q)
        params = handler.requests[0].url.params
        self.assertEqual(AIR_QUALITY_URL, str(handler.requests[0].url).split("?")[0])
        self.assertEqual(("GMT", "unixtime", "2026-11-04", "2026-11-05"), (
            params["timezone"], params["timeformat"], params["start_date"], params["end_date"]))
        self.assertEqual(["us_aqi", *POLLUTANTS], params["hourly"].split(","))
        self.assertNotIn("european_aqi", params["hourly"])
        self.assertNotIn("temperature_unit", params)
        body = ok_body(result)
        self.assertEqual(tuple(k for k in models.AIR_QUALITY_SECTION_KEYS if k != "attempts"), tuple(body))
        self.assertEqual(("ok", None, 24, "modeled", "air-quality"), (body["status"], body["reason"], len(body["hourly"]),
                                                                      body["source"]["data_kind"], body["source"]["product"]))
        self.assertEqual(list(models.AIR_QUALITY_ROW_KEYS), list(body["hourly"][0]))
        self.assertTrue(all(q.day.contains(row["time"]) for row in body["hourly"]))
        self.assertEqual(models.AQ_SCALE_US, body["scale"])
        self.assertEqual({"us_aqi_max": 52, "category_at_max": "moderate"}, body["summary"])
        self.assertEqual({"basis": "model_grid_cell", "latitude": GRID["latitude"], "longitude": GRID["longitude"],
                          "elevation_m": None}, body["source"]["spatial"])
        self.assertIn("CAMS", body["attribution"])
        self.assertIn("CC BY 4.0", body["attribution"])
        section = models.section_from_body("air_quality", units.render_air_quality_body(body),
                                           [models.Attempt("open-meteo", "selected", 505)])
        json.dumps(section, allow_nan=False)
        self.assertEqual(list(models.AIR_QUALITY_SECTION_KEYS), list(section))
        # A UTC-aligned zone needs only the day's own UTC date: there is no closing row for instant values.
        self.assertEqual(("2026-11-05", "2026-11-05"), tuple(
            getattr(open_meteo.air_quality_route(query(date="2026-11-05", timezone="Etc/UTC")), k).isoformat()
            for k in ("start_date", "end_date")))

    def test_dates_outside_the_product_make_no_request(self):
        for day, reason in (("2012-12-31", "before_dataset_start"), ("2026-11-11", "beyond_provider_horizon")):
            with self.subTest(day=day):
                result, handler = fetch(air_quality, query(date=day))
                self.assertEqual((False, reason, []), (result.usable, result.reason, handler.requests))
        edge, handler = fetch(air_quality, query(date="2026-11-10"))           # local today+6, west of UTC
        self.assertEqual(("2026-11-10", "2026-11-10"), (handler.requests[0].url.params["start_date"],
                                                        handler.requests[0].url.params["end_date"]))
        self.assertEqual(("partial", 19), (edge.body["status"], len(edge.body["hourly"])))
        early, handler = fetch(air_quality, query(date="2013-01-01", timezone="Asia/Tokyo"))
        self.assertEqual("2013-01-01", handler.requests[0].url.params["start_date"])
        self.assertEqual(("partial", 15), (early.body["status"], len(early.body["hourly"])))

    def test_all_null_index_is_unavailable_with_a_date_reason(self):
        future, _ = fetch(air_quality, query(date="2026-11-09"), FakeOpenMeteo(values={"us_aqi": None}))
        past, _ = fetch(air_quality, query(date="2021-06-01"), FakeOpenMeteo(values={"us_aqi": None}))
        self.assertEqual((False, "beyond_provider_horizon"), (future.usable, future.reason))
        self.assertEqual((False, "no_data_for_date"), (past.usable, past.reason))
        today, _ = fetch(air_quality, query(date="today"), FakeOpenMeteo(values={"us_aqi": None}))
        self.assertEqual("no_data_for_date", today.reason)

    def test_partial_tail_is_a_horizon(self):
        q = query(date="2026-11-08")                                   # local today+4
        cutoff = datetime(2026, 11, 8, 17, 0, tzinfo=UTC)              # 12:00 local
        body = ok_body(fetch(air_quality, q, FakeOpenMeteo(null_from=cutoff))[0])
        self.assertEqual(("partial", 24), (body["status"], len(body["hourly"])))
        tail = [row["time"] for row in body["hourly"] if row["us_aqi"] is None]
        self.assertEqual(12, len(tail))
        for field in models.AIR_QUALITY_FIELDS:
            self.assertEqual({"provider_horizon": tail}, body["field_availability"][field], field)
        self.assertEqual({"us_aqi_max": 52, "category_at_max": "moderate"}, body["summary"])
        self.assertIsNone(body["hourly"][-1]["category"])
        past = ok_body(fetch(air_quality, query(date="2026-10-20"),
                             FakeOpenMeteo(null_from=datetime(2026, 10, 21, 3, 0, tzinfo=UTC)))[0])
        self.assertEqual(["provider_null"], list(past["field_availability"]["us_aqi"]))

    def test_us_aqi_is_passed_through_never_rescaled(self):
        handler = FakeOpenMeteo(values={"us_aqi": lambda i, s: 523 if i == 20 else 7},
                                mutate=lambda p: (p["hourly"].update(european_aqi=[30] * len(p["hourly"]["time"])),
                                                  p["hourly_units"].update(european_aqi="EAQI")))
        body = ok_body(fetch(air_quality, query(date="2026-11-05"), handler)[0])
        rows = body["hourly"]
        self.assertEqual((523, "hazardous", 7, "good"), (rows[15]["us_aqi"], rows[15]["category"], rows[0]["us_aqi"],
                                                         rows[0]["category"]))
        self.assertEqual({"us_aqi_max": 523, "category_at_max": "hazardous"}, body["summary"])
        self.assertNotIn("european_aqi", rows[0])
        self.assertEqual({}, body["field_availability"])
        self.assertEqual(523, units.render_air_quality_body(body)["hourly"][15]["us_aqi"])

    def test_presented_index_and_category_agree_at_the_breakpoints(self):
        handler = FakeOpenMeteo(values={"us_aqi": lambda i, s: {20: 50.5, 21: 100.1, 22: 100.5, 23: 300.5}.get(i, 50.1)})
        body = ok_body(fetch(air_quality, query(date="2026-11-05"), handler)[0])
        rendered = units.render_air_quality_body(body)
        presented = [(row["us_aqi"], row["category"]) for row in rendered["hourly"]]
        self.assertEqual([(50, "good")] * 15 + [(51, "moderate"), (100, "moderate"), (101, "unhealthy_for_sensitive_groups"),
                                                (301, "hazardous")] + [(50, "good")] * 5, presented)
        self.assertEqual([row["category"] for row in body["hourly"]], [row["category"] for row in rendered["hourly"]])
        self.assertEqual((300.5, "hazardous"), (body["summary"]["us_aqi_max"], body["summary"]["category_at_max"]))
        self.assertEqual({"us_aqi_max": 301, "category_at_max": "hazardous"}, rendered["summary"])
        huge = ok_body(fetch(air_quality, query(date="2026-11-05"), FakeOpenMeteo(values={"us_aqi": lambda i, s: 10 ** 400 if i == 20 else 7}))[0])
        self.assertEqual(("partial", [huge["hourly"][15]["time"]]), (huge["status"], huge["field_availability"]["us_aqi"]["invalid_value"]))
        json.dumps(units.render_air_quality_body(huge), allow_nan=False)

    def test_pollutant_units_accept_either_micro_glyph_and_reject_others(self):
        q = query(date="2026-11-05")
        for label in ("μg/m³", "µg/m³"):
            with self.subTest(label=label):
                body = ok_body(fetch(air_quality, q, FakeOpenMeteo(units={p: label for p in POLLUTANTS}))[0])
                self.assertEqual(("ok", {}), (body["status"], body["field_availability"]))
        body = ok_body(fetch(air_quality, q, FakeOpenMeteo(units={"carbon_monoxide": "mg/m³"}))[0])
        self.assertEqual(("partial", ["carbon_monoxide"], 24), (
            body["status"], list(body["field_availability"]), len(body["field_availability"]["carbon_monoxide"]["unit_mismatch"])))
        self.assertTrue(all(row["carbon_monoxide"] is None and row["pm2_5"] == 10.4 for row in body["hourly"]))
        rejected, _ = fetch(air_quality, q, FakeOpenMeteo(units={"us_aqi": "EAQI"}))
        self.assertEqual((False, "invalid_payload"), (rejected.usable, rejected.reason))

    def test_absent_or_undefined_pollutant_is_structural(self):
        body = ok_body(fetch(air_quality, query(date="2026-11-05"), FakeOpenMeteo(undefined=("sulphur_dioxide",),
                                                                                    absent=("ozone",)))[0])
        self.assertEqual(("ok", {"ozone": {"not_in_dataset": "all_rows"}, "sulphur_dioxide": {"not_in_dataset": "all_rows"}}),
                         (body["status"], body["field_availability"]))

    def test_transport_and_payload_failures(self):
        q = query(date="today")
        for respond, reason in (((lambda r: raw_response(b"", 429)), "rate_limited"),
                                ((lambda r: raw_response(b"", 500)), "provider_error"),
                                ((lambda r: json_response({"error": True, "reason": "x"}, 400)), "provider_error"),
                                ((lambda r: json_response({"hourly": {}})), "invalid_payload")):
            with self.subTest(reason=reason):
                result, handler = fetch(air_quality, q, FakeOpenMeteo(respond=respond))
                self.assertEqual((False, reason, 1), (result.usable, result.reason, len(handler.requests)))

    def test_fractional_zone_rows_keep_exact_instants(self):
        q = query(date="2026-11-05", timezone="Asia/Kolkata", latitude=22.5726, longitude=88.3639, country="IN")
        rows = ok_body(fetch(air_quality, q)[0])["hourly"]
        self.assertEqual(24, len(rows))
        self.assertTrue(all(local_iso(row["time"]).endswith(":30:00+05:30") for row in rows))


class SearchTests(unittest.TestCase):
    RESULTS = [
        {"id": 4931972, "name": "Cambridge", "latitude": 42.3751, "longitude": -71.10561, "elevation": 5.0,
         "feature_code": "PPL", "country_code": "US", "admin1_id": 6254926, "admin2_id": 4943909, "timezone": "America/New_York",
         "population": 110402, "postcodes": ["02138", "02139"], "country_id": 6252001, "country": "United States",
         "admin1": "Massachusetts", "admin2": "Middlesex", "admin3": "City of Cambridge"},
        {"id": 2653941, "name": "Cambridge", "latitude": 52.2, "longitude": 0.11667, "feature_code": "PPLA2",
         "country_code": "GB", "timezone": "Europe/London", "country": "United Kingdom", "admin1": "England"}]

    def responder(self, payload, status=200):
        handler = FakeOpenMeteo(respond=lambda request: json_response(payload, status))
        return handler

    def test_candidates_keep_every_key_and_never_select(self):
        handler = self.responder({"results": self.RESULTS, "generationtime_ms": 0.6})
        result, _ = fetch(search, models.parse_search("Cambridge", "us"), handler)
        request = handler.requests[0]
        self.assertEqual(GEOCODING_URL, str(request.url).split("?")[0])
        self.assertEqual({"name": "Cambridge", "count": "10", "language": "en", "format": "json", "countryCode": "US"},
                         dict(request.url.params))
        body = ok_body(result)
        self.assertEqual(("weather.search.v1", "ok", {"text": "Cambridge", "country": "US"}, "open-meteo"), (
            body["schema_version"], body["status"], body["query"], result.provider))
        self.assertEqual(["schema_version", "status", "query", "candidates", "retrieved_at", "attribution"], list(body))
        self.assertEqual(2, len(body["candidates"]))
        first, second = body["candidates"]
        self.assertEqual(list(open_meteo.SEARCH_CANDIDATE_KEYS), list(first))
        self.assertEqual({"id": 4931972, "name": "Cambridge", "admin1": "Massachusetts", "admin2": "Middlesex",
                          "country": "United States", "country_code": "US", "latitude": 42.3751, "longitude": -71.10561,
                          "elevation_m": 5.0, "timezone": "America/New_York", "feature_code": "PPL", "population": 110402,
                          "postcodes": ["02138", "02139"]}, first)
        self.assertEqual((None, None, [], "GB"), (second["admin2"], second["population"], second["postcodes"], second["country_code"]))
        self.assertEqual("2026-11-04T05:40:12Z", body["retrieved_at"])
        self.assertIn("GeoNames", body["attribution"])
        json.dumps(body, allow_nan=False)

    def test_no_results_and_no_country(self):
        handler = self.responder({"generationtime_ms": 0.3})
        result, _ = fetch(search, models.parse_search("02139"), handler)
        self.assertNotIn("countryCode", handler.requests[0].url.params)
        self.assertEqual(("no_results", []), (result.body["status"], result.body["candidates"]))

    def test_malformed_results_and_transport_failures(self):
        for payload, status, reason in (({"results": [{"name": "Nowhere", "latitude": 1.0, "longitude": 2.0}]}, 200, "invalid_payload"),
                                        ({"results": {"name": "x"}}, 200, "invalid_payload"),
                                        ([], 200, "invalid_payload"),
                                        ({"error": True, "reason": "bad"}, 400, "provider_error"),
                                        ({}, 429, "rate_limited")):
            with self.subTest(reason=reason):
                result, handler = fetch(search, models.parse_search("Cambridge"), self.responder(payload, status))
                self.assertEqual((False, reason, 1), (result.usable, result.reason, len(handler.requests)))

    def test_budget_falls_back_to_the_default_deadline_without_a_client_timeout(self):
        handler = self.responder({"generationtime_ms": 0.3})
        with httpx.Client(timeout=None, transport=httpx.MockTransport(handler)) as client:
            search(client, models.parse_search("Cambridge"))
        self.assertEqual(models.DEFAULT_DEADLINE, handler.requests[0].extensions["timeout"]["read"])


class ContractTests(unittest.TestCase):
    def test_bodies_assemble_into_sections_and_render_in_both_unit_systems(self):
        for day in ("2015-06-15", "2023-06-15", "2026-10-05", "today", "tomorrow", "2026-11-19"):
            with self.subTest(day=day):
                q = query(date=day)
                result, _ = fetch(weather, q)
                self.assertEqual([], contract_problems(result, q))
                for system in units.UNIT_SYSTEMS:
                    section = models.section_from_body("weather", units.render_weather_body(result.body, system),
                                                       [models.Attempt("open-meteo", "selected", 312)])
                    self.assertEqual(["status", "reason", "source", "semantics", "summary", "hourly", "periods",
                                      "field_availability", "attempts", "attribution"], list(section))
                    json.dumps(section, allow_nan=False)

    def test_period_statistics_are_declared_from_the_documentation_on_every_route(self):
        # Open-Meteo documents wind_gusts_10m as the preceding-hour maximum and uv_index as the preceding-hour
        # mean (plan §1.2, §4.4); the adapter declares both explicitly, with no builder default, on every host.
        self.assertEqual(("maximum", "mean"), (open_meteo.SEMANTICS["gust_meaning"], open_meteo.SEMANTICS["uv_meaning"]))
        expected = {"wind_gust": {"meaning": "maximum", "interval": "preceding_hour"},
                    "uv_index": {"meaning": "mean", "interval": "preceding_hour"}}
        for day in ("2015-06-15", "2023-06-15", "tomorrow"):
            with self.subTest(day=day):
                body = ok_body(fetch(weather, query(date=day))[0])
                self.assertEqual(expected, {field: body["semantics"][field] for field in expected})
        tomorrow = ok_body(fetch(weather, query(date="tomorrow"))[0])
        self.assertEqual([(34.3, 2.1)] * 24, [(p["wind_gust"], p["uv_index"]) for p in tomorrow["periods"]])
        self.assertEqual(("ok", {}), (tomorrow["status"], tomorrow["field_availability"]))


# ---------------------------------------------------------------- conditions (plan §4.5)

PARTLY_CLOUDY = {"category": "partly_cloudy", "details": [], "label": "Partly cloudy", "scheme": "wmo", "provider_code": "2",
                 "provider_description": None}
TOMORROW_TIMES = [f"2026-11-05T{hour:02d}:00:00-05:00" for hour in range(24)]


def unknown_condition(provider_code=None, *, scheme=None) -> dict:
    """The six-key unknown condition: no scheme unless the label was verified, the raw value only when one exists."""
    return {"category": "unknown", "details": [], "label": None, "scheme": scheme, "provider_code": provider_code,
            "provider_description": None}


def document_for(q, handler):
    """The emitted document with the real weather and air-quality adapters over ``handler``, both named ``open-meteo``."""
    return run_document(q, weather=[("open-meteo", mocked_fetch(weather, handler))],
                        air_quality=("open-meteo", mocked_fetch(air_quality, handler)))


class ConditionCompletenessTests(unittest.TestCase):
    """Plan §4.5 through the real adapter and the coordinator.

    Every other field stays complete in every case, so the condition alone decides
    ``ok``/``partial``; FakeOpenMeteo index 12 is 12:00Z, the 07:00 local row (``rows[7]``).
    """
    DAY = "2026-11-05"                                              # tomorrow: a future day without elapsed points
    NOON_UTC = datetime(2026, 11, 5, 12, tzinfo=UTC)

    def checked_body(self, q, handler):
        result, _ = fetch(weather, q, handler)
        body = ok_body(result)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual((24, 24), (len(body["hourly"]), len(body["periods"])))
        self.assertTrue(all(row[field] is not None for row in body["hourly"] for field in POINT_FIELDS))
        self.assertTrue(all(period[field] is not None for period in body["periods"] for field in PERIOD_FIELDS))
        self.assertEqual((10.0, 10.0, 20), (body["summary"]["temperature_min"], body["summary"]["temperature_max"],
                                            body["summary"]["precipitation_probability_max"]))
        return body

    def test_an_unverified_label_is_unit_mismatch_at_every_point_without_a_derived_label(self):
        q = query(date=self.DAY)
        for name, handler in (("not wmo", FakeOpenMeteo(units={"weather_code": "not wmo"})),
                              ("missing label", FakeOpenMeteo(mutate=lambda p: p["hourly_units"].pop("weather_code"))),
                              ("undefined label with values", FakeOpenMeteo(units={"weather_code": "undefined"}))):
            with self.subTest(label=name):
                body = self.checked_body(q, handler)
                self.assertEqual(("partial", {"condition": {"unit_mismatch": hourly_instants(q.day)}}),
                                 (body["status"], body["field_availability"]))
                self.assertEqual([unknown_condition("2")] * 24, [row["condition"] for row in body["hourly"]])

    def test_null_codes_under_the_verified_label_are_provider_null_holes(self):
        q = query(date=self.DAY)
        body = self.checked_body(q, FakeOpenMeteo(values={"weather_code": at(self.NOON_UTC, None, 2)}))
        self.assertEqual(("partial", {"condition": {"provider_null": [body["hourly"][7]["time"]]}}),
                         (body["status"], body["field_availability"]))
        self.assertEqual((unknown_condition(scheme="wmo"), PARTLY_CLOUDY),
                         (body["hourly"][7]["condition"], body["hourly"][6]["condition"]))
        body = self.checked_body(q, FakeOpenMeteo(values={"weather_code": None}))
        self.assertEqual(("partial", {"condition": {"provider_null": hourly_instants(q.day)}}),
                         (body["status"], body["field_availability"]))
        self.assertEqual([unknown_condition(scheme="wmo")] * 24, [row["condition"] for row in body["hourly"]])

    def test_a_null_code_tail_is_a_horizon_only_where_the_key_field_ends(self):
        q = query(date="2026-11-19")                                 # local today+15; the host's rows end 18:00 local
        cutoff = datetime(2026, 11, 19, 19, 0, tzinfo=UTC)           # 14:00 local
        tail = [q.day.localize(cutoff + timedelta(hours=h)) for h in range(5)]
        body = ok_body(fetch(weather, q, FakeOpenMeteo(null_from=cutoff))[0])              # every column ends: horizon
        self.assertEqual({"provider_horizon": tail}, body["field_availability"]["condition"])
        self.assertEqual([unknown_condition(scheme="wmo")] * 5, [row["condition"] for row in body["hourly"][-5:]])
        codes_only = FakeOpenMeteo(values={"weather_code": lambda i, stamp: None if stamp >= cutoff.timestamp() else 2})
        body = ok_body(fetch(weather, q, codes_only)[0])                                   # temperature continues: a gap
        self.assertEqual(("partial", {"condition": {"provider_null": tail}}), (body["status"], body["field_availability"]))

    def test_an_omitted_or_undefined_all_null_column_is_structural_and_the_day_stays_ok(self):
        q = query(date=self.DAY)
        for name, handler in (("omitted", FakeOpenMeteo(absent=("weather_code",))),
                              ("undefined and all null", FakeOpenMeteo(undefined=("weather_code",)))):
            with self.subTest(column=name):
                body = self.checked_body(q, handler)
                self.assertEqual(("ok", {"condition": {"not_in_dataset": "all_rows"}}), (body["status"], body["field_availability"]))
                self.assertEqual([unknown_condition()] * 24, [row["condition"] for row in body["hourly"]])

    def test_malformed_cells_are_invalid_value_holes_and_integral_floats_are_accepted(self):
        q = query(date=self.DAY)
        cells = {12: True, 13: "3", 14: 2.5, 15: 2.0}                # 07:00, 08:00, 09:00 local malformed; 10:00 integral
        body = self.checked_body(q, FakeOpenMeteo(values={"weather_code": lambda i, stamp: cells.get(i, 2)}))
        rows = body["hourly"]
        self.assertEqual(("partial", {"condition": {"invalid_value": [rows[7]["time"], rows[8]["time"], rows[9]["time"]]}}),
                         (body["status"], body["field_availability"]))
        self.assertEqual([unknown_condition("True", scheme="wmo"), unknown_condition("3", scheme="wmo"),
                          unknown_condition("2.5", scheme="wmo"), PARTLY_CLOUDY, PARTLY_CLOUDY],
                         [row["condition"] for row in rows[7:12]])
        # Non-finite floats cannot cross the JSON transport; the normalizer still contains them without raising.
        route = weather_route(q)
        payload = FakeOpenMeteo().payload(open_meteo.weather_params(q, route))
        payload["hourly"]["weather_code"][12], payload["hourly"]["weather_code"][13] = math.inf, math.nan
        hourly, problem = open_meteo._parse_hourly(payload, open_meteo.TEMPERATURE_COLUMN, open_meteo.TEMPERATURE_UNIT)
        self.assertIsNone(problem)
        rows, _, availability = open_meteo._weather_rows(q, route, hourly, NOW)
        self.assertEqual({"condition": {"invalid_value": [rows[7]["time"], rows[8]["time"]]}}, availability.as_dict())
        self.assertEqual([unknown_condition("inf", scheme="wmo"), unknown_condition("nan", scheme="wmo")],
                         [rows[7]["condition"], rows[8]["condition"]])

    def test_unlisted_integral_codes_are_unmapped_without_a_hole_however_large(self):
        q = query(date=self.DAY)
        cells = {12: 123, 13: 10 ** 400}
        body = self.checked_body(q, FakeOpenMeteo(values={"weather_code": lambda i, stamp: cells.get(i, 2)}))
        self.assertEqual(("ok", {}), (body["status"], body["field_availability"]))
        self.assertEqual([unknown_condition("123", scheme="wmo"), unknown_condition("1" + "0" * 400, scheme="wmo"), PARTLY_CLOUDY],
                         [row["condition"] for row in body["hourly"][7:10]])

    def test_a_null_cell_under_an_unverified_label_is_unverified_not_missing(self):
        q = query(date=self.DAY)
        one_null = {"weather_code": at(self.NOON_UTC, None, 2)}
        for name, handler in (("not wmo", FakeOpenMeteo(units={"weather_code": "not wmo"}, values=one_null)),
                              ("missing label", FakeOpenMeteo(values=one_null, mutate=lambda p: p["hourly_units"].pop("weather_code"))),
                              ("all null, not wmo", FakeOpenMeteo(units={"weather_code": "not wmo"}, values={"weather_code": None})),
                              ("all null, missing label", FakeOpenMeteo(values={"weather_code": None},
                                                                        mutate=lambda p: p["hourly_units"].pop("weather_code")))):
            with self.subTest(case=name):
                body = self.checked_body(q, handler)
                self.assertEqual(("partial", {"condition": {"unit_mismatch": hourly_instants(q.day)}}),
                                 (body["status"], body["field_availability"]))
                self.assertEqual((unknown_condition(), unknown_condition(None if name.startswith("all") else "2")),
                                 (body["hourly"][7]["condition"], body["hourly"][6]["condition"]))

    def test_condition_alone_moves_the_document_status_through_the_coordinator(self):
        cases = (
            ("unverified label", FakeOpenMeteo(units={"weather_code": "not wmo"}), "partial",
             {"condition": {"unit_mismatch": TOMORROW_TIMES}}, unknown_condition("2")),
            ("all null", FakeOpenMeteo(values={"weather_code": None}), "partial",
             {"condition": {"provider_null": TOMORROW_TIMES}}, unknown_condition(scheme="wmo")),
            ("one malformed cell", FakeOpenMeteo(values={"weather_code": at(self.NOON_UTC, "3", 2)}), "partial",
             {"condition": {"invalid_value": ["2026-11-05T07:00:00-05:00"]}}, PARTLY_CLOUDY),
            ("omitted column", FakeOpenMeteo(absent=("weather_code",)), "ok",
             {"condition": {"not_in_dataset": "all_rows"}}, unknown_condition()),
            ("unlisted huge code", FakeOpenMeteo(values={"weather_code": 10 ** 400}), "ok", {},
             unknown_condition("1" + "0" * 400, scheme="wmo")))
        for unit_system in units.UNIT_SYSTEMS:
            for name, handler, status, availability, first in cases:
                with self.subTest(units=unit_system, case=name):
                    q = query(date=self.DAY, units=unit_system)
                    code, document = document_for(q, handler)
                    section = document["weather"]
                    self.assertEqual((0, status, status), (code, section["status"], document["status"]))
                    self.assertEqual(availability, section["field_availability"])
                    self.assertEqual(first, section["hourly"][0]["condition"])
                    self.assertEqual([("open-meteo", "selected", None)],
                                     [(a["provider"], a["outcome"], a["reason"]) for a in section["attempts"]])
                    self.assertEqual(("ok", "none_reported"), (document["air_quality"]["status"], document["alerts"]["status"]))
                    # Each selected attempt names the provider its section's source names: real OM weather and AQ, synthetic alerts.
                    for kind, provider in (("weather", "open-meteo"), ("air_quality", "open-meteo"), ("alerts", SYNTHETIC_ALERTS)):
                        self.assertEqual((provider, [provider]), provenance(document[kind]), kind)
                    self.assertEqual((24, 24, 50.0 if unit_system == "imperial" else 10.0),
                                     (len(section["hourly"]), len(section["periods"]), section["hourly"][0]["temperature"]))
                    self.assertTrue(all(row[field] is not None for row in section["hourly"] for field in POINT_FIELDS))


if __name__ == "__main__":
    unittest.main()
