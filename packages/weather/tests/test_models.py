"""Query validation, result types, availability, points and periods, summaries, skeletons, replacement."""
from datetime import datetime, timedelta, timezone
import json
import math
import unittest

from packages.weather import models, units
from packages.weather.conditions import from_wmo
from packages.weather.models import Attempt, Availability, InvalidInput, ProviderResult, parse_query

from helpers import (NOW, SYNTHETIC_AIR_QUALITY, SYNTHETIC_ALERTS, SyntheticWeatherProvider, closing_instants,
                     contract_problems, hourly_instants, period_endpoints, provenance, query, run_document,
                     synthetic_periods, synthetic_rows, synthetic_summary)

UTC = timezone.utc


class QueryTests(unittest.TestCase):
    def test_valid_query_resolves_the_local_day_and_normalizes_country(self):
        q = parse_query(latitude=42, longitude=-71.1056, timezone="America/New_York", date="tomorrow",
                        units="imperial", country="us", deadline=3, now=NOW)
        self.assertEqual({"latitude": 42.0, "longitude": -71.1056, "timezone": "America/New_York",
                          "country": "US", "units": "imperial"}, q.request_block())
        self.assertEqual(("2026-11-05", "future", 24, 3.0), (q.day.local_date.isoformat(), q.day.relation,
                                                            q.day.expected_hours, q.deadline))
        self.assertIsNone(parse_query(latitude=0, longitude=0, timezone="UTC", date="today", now=NOW).country)

    def test_invalid_inputs_are_rejected_without_a_window(self):
        base = {"latitude": 42.0, "longitude": -71.0, "timezone": "America/New_York", "date": "today", "now": NOW}
        bad = [{"latitude": 90.5}, {"longitude": -180.5}, {"latitude": math.nan}, {"latitude": True},
               {"latitude": "42"}, {"latitude": 10 ** 400}, {"timezone": "Mars/Phobos"}, {"timezone": ""},
               {"units": "kelvin"}, {"country": "USA"}, {"country": "1A"}, {"country": 7}, {"deadline": 0.5},
               {"deadline": 15.5}, {"deadline": math.nan}, {"deadline": 10 ** 400}, {"date": "2026-11-5"},
               {"date": "1939-12-31"}, {"date": "2026-11-20"}]
        for override in bad:
            with self.subTest(override=override), self.assertRaises(InvalidInput):
                parse_query(**{**base, **override})
        with self.assertRaises(ValueError):
            parse_query(**{**base, "now": datetime(2026, 11, 4)})

    def test_search_text_is_bounded(self):
        self.assertEqual(models.SearchQuery("Cambridge", "US"), models.parse_search(" Cambridge ", "us"))
        for text in ("A", "x" * 201, "bad\nquery", None, 2139):
            with self.subTest(text=text), self.assertRaises(InvalidInput):
                models.parse_search(text)


class ResultTypeTests(unittest.TestCase):
    def test_provider_result_invariants(self):
        ok = ProviderResult.success("open-meteo", {"status": "ok"})
        self.assertEqual((True, None), (ok.usable, ok.reason))
        failed = ProviderResult.failure("nws", "out_of_coverage", "400 out of bounds")
        self.assertEqual((False, "out_of_coverage", None, "400 out of bounds"),
                         (failed.usable, failed.reason, failed.body, failed.detail))
        for args in (("open-meteo", False, "mystery"), ("open-meteo", True, "provider_error", {}),
                     ("open-meteo", True, None, None), ("", False, "provider_error")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                ProviderResult(*args)

    def test_attempts_always_render_the_same_keys(self):
        self.assertEqual({"provider": "open-meteo", "outcome": "selected", "elapsed_ms": 312, "reason": None},
                         Attempt("open-meteo", "selected", 312).as_dict())
        self.assertEqual({"provider": "visual-crossing", "outcome": "not_started", "elapsed_ms": None, "reason": None},
                         Attempt("visual-crossing", "not_started").as_dict())
        self.assertEqual("rate_limited", Attempt("open-meteo", "failed", 40, "rate_limited").reason)
        for args in (("x", "won"), ("x", "failed", 1), ("x", "failed", 1, "mystery"), ("x", "selected", 1, "provider_error")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                Attempt(*args)

    def test_availability_separates_structural_absence_from_holes(self):
        availability = Availability()
        t = datetime(2026, 11, 5, 19, tzinfo=UTC)
        availability.structural("rain", "not_in_dataset")
        availability.hole("precipitation_probability", "not_applicable_past", t)
        self.assertFalse(availability.partial())
        availability.hole("visibility", "provider_horizon", t)
        self.assertTrue(availability.partial())
        availability.hole("rain", "not_in_dataset", t)  # already structural: stays all_rows
        self.assertEqual({"rain": {"not_in_dataset": "all_rows"}, "precipitation_probability": {"not_applicable_past": [t]},
                          "visibility": {"provider_horizon": [t]}}, availability.as_dict())
        with self.assertRaises(ValueError):
            availability.hole("visibility", "missing", t)
        with self.assertRaises(ValueError):
            availability.structural("visibility", "provider_null")


    def test_condition_is_an_object_valued_point_availability_field(self):
        """Plan §4.5: condition holes are keyed by time and move the status like any point field; the object is never null."""
        q = query(date="2026-11-05")
        first = hourly_instants(q.day)[0]
        structural, holed = Availability(), Availability()
        structural.structural("condition", "not_in_dataset")
        holed.hole("condition", "provider_null", first)
        self.assertEqual((False, True), (structural.partial(), holed.partial()))
        rows, periods = synthetic_rows(q.day), synthetic_periods(q.day)
        self.assertEqual(("ok", "partial"), (models.weather_status(q.day, rows, periods, structural),
                                             models.weather_status(q.day, rows, periods, holed)))
        self.assertEqual({"category": "unknown", "details": [], "label": None, "scheme": None, "provider_code": None,
                          "provider_description": None}, models.weather_row(first, data_kind="forecast")["condition"])
        result = SyntheticWeatherProvider().fetch(None, q)
        body = result.body
        body["hourly"][0]["condition"] = from_wmo(None).as_dict()
        body["field_availability"]["condition"] = {"provider_null": [first]}
        body["status"] = "partial"
        self.assertEqual([], contract_problems(result, q))                 # the shared check admits the field by name
        body["field_availability"]["conditions"] = body["field_availability"].pop("condition")
        self.assertTrue(any("availability field conditions" in p for p in contract_problems(result, q)))


class RowTests(unittest.TestCase):
    T = datetime(2026, 11, 5, 14, tzinfo=UTC)

    def test_point_rows_carry_only_point_fields_in_order(self):
        row = models.weather_row(self.T, data_kind="forecast", temperature=14.78)
        self.assertEqual(("time", "time_unix", "data_kind", "provider_kind", "condition", "temperature",
                          "apparent_temperature", "relative_humidity", "dew_point", "cloud_cover", "snow_depth",
                          "visibility", "wind_speed", "wind_direction"), tuple(row))
        self.assertEqual((1793887200, None, 14.78, None, "unknown"),
                         (row["time_unix"], row["provider_kind"], row["temperature"], row["visibility"],
                          row["condition"]["category"]))
        self.assertNotIn("interval", row)
        for fields in ({"humidity": 1}, {"precipitation": 0.0}, {"precipitation_probability": 20}, {"rain": 0.0},
                       {"snowfall": 0.0}, {"wind_gust": 1.0}, {"uv_index": 1.0}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                models.weather_row(self.T, data_kind="forecast", **fields)
        for kind in ("mixed", "modeled", "guess"):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                models.weather_row(self.T, data_kind=kind)

    def test_periods_carry_the_fixed_keys_and_only_period_fields(self):
        interval = models.interval_block(self.T - timedelta(hours=1), self.T)
        period = models.weather_period(self.T, data_kind="forecast", day_scope="within_day", interval=interval,
                                       precipitation=3.0, precipitation_probability=90)
        self.assertEqual(("reference_time", "reference_time_unix", "data_kind", "provider_kind", "interval",
                          "day_scope", "precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust",
                          "uv_index"), tuple(period))
        self.assertEqual((self.T, 1793887200, None, interval, "within_day", 90, 3.0, None, None),
                         (period["reference_time"], period["reference_time_unix"], period["provider_kind"],
                          period["interval"], period["day_scope"], period["precipitation_probability"],
                          period["precipitation"], period["rain"], period["uv_index"]))
        unspecified = models.weather_period(self.T, data_kind="observation", day_scope="provider_unspecified",
                                            provider_kind="obs", precipitation=0.5)
        self.assertEqual((None, "provider_unspecified", "obs", 0.5), (
            unspecified["interval"], unspecified["day_scope"], unspecified["provider_kind"], unspecified["precipitation"]))
        bad = [dict(day_scope="within_day"), dict(day_scope="overlaps_boundary"),
               dict(day_scope="provider_unspecified", interval=interval), dict(day_scope="inside", interval=interval),
               dict(day_scope="within_day", interval=models.interval_block(self.T, self.T)),
               dict(day_scope="within_day", interval=models.interval_block(self.T, self.T - timedelta(hours=1))),
               dict(day_scope="within_day", interval=interval, temperature=1.0),
               dict(day_scope="within_day", interval=interval, visibility=1.0),
               dict(day_scope="within_day", interval=interval, data_kind="mixed")]
        for kwargs in bad:
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                models.weather_period(self.T, **{"data_kind": "forecast", **kwargs})

    def test_air_quality_row_derives_its_category_from_the_presented_integer(self):
        row = models.air_quality_row(self.T, us_aqi=52, pm2_5=10.4)
        self.assertEqual(list(models.AIR_QUALITY_ROW_KEYS), list(row))
        self.assertEqual(("moderate", None), (row["category"], row["pm10"]))
        self.assertIsNone(models.air_quality_row(self.T)["category"])
        self.assertEqual(("good", "moderate", "moderate", "unhealthy_for_sensitive_groups"), tuple(
            models.air_quality_row(self.T, us_aqi=value)["category"] for value in (50.1, 50.5, 100.1, 100.5)))
        with self.assertRaises(ValueError):
            models.air_quality_row(self.T, european_aqi=20)


class SummaryTests(unittest.TestCase):
    def periods(self, q, **overrides):
        return synthetic_periods(q.day, **overrides)

    def test_totals_sum_within_day_periods_only(self):
        q = query(date="2026-11-05")
        periods = self.periods(q, precipitation=0.0)
        self.assertEqual(24, len(periods))
        self.assertTrue(all(p["day_scope"] == "within_day" for p in periods))
        periods[-1]["precipitation"] = 3.0         # [23:00, 24:00]: the last hour of the day
        total = models.accumulation_total(periods, "precipitation", q.day)
        self.assertEqual({"value": 3.0, "start": q.day.start, "end": q.day.end, "covers_full_local_day": True,
                          "basis": "sum_of_intervals", "missing_intervals": 0}, total)
        # A period ending at day.start belongs to the previous day and is never part of the list.
        self.assertEqual([], synthetic_periods(q.day, endpoints=[q.day.start], precipitation=5.0))
        without_closing = models.accumulation_total(periods[:-1], "precipitation", q.day)
        self.assertEqual((0.0, q.day.end - timedelta(hours=1), False, 1),
                         (without_closing["value"], without_closing["end"], without_closing["covers_full_local_day"],
                          without_closing["missing_intervals"]))
        empty = models.accumulation_total([dict(p, precipitation=None) for p in periods], "precipitation", q.day)
        self.assertEqual({"value": None, "start": None, "end": None, "covers_full_local_day": False,
                          "basis": "sum_of_intervals", "missing_intervals": 24}, empty)
        # A gap in the middle keeps the span but the day is not fully covered.
        gapped = models.accumulation_total(periods[:10] + periods[11:], "precipitation", q.day)
        self.assertEqual((q.day.start, q.day.end, False, 1), (gapped["start"], gapped["end"],
                                                               gapped["covers_full_local_day"], gapped["missing_intervals"]))

    def test_totals_on_dst_days_and_fractional_zones(self):
        for day, count in (("2026-03-08", 23), ("2026-11-01", 25)):
            q = query(date=day)
            periods = self.periods(q, precipitation=1.0)
            self.assertEqual((count, count), (len(periods), q.day.expected_periods))
            total = models.accumulation_total(periods, "precipitation", q.day)
            self.assertEqual((float(count), True, 0), (total["value"], total["covers_full_local_day"],
                                                       total["missing_intervals"]), day)
        q = query(date="2026-11-05", timezone="Asia/Kathmandu")
        periods = self.periods(q, precipitation=1.0)
        self.assertEqual((25, 23), (len(periods), q.day.expected_periods))
        self.assertEqual(["overlaps_boundary"] + ["within_day"] * 23 + ["overlaps_boundary"], [p["day_scope"] for p in periods])
        total = models.accumulation_total(periods, "precipitation", q.day)
        # The two straddling hours are listed but never assigned to the day.
        self.assertEqual((23.0, q.day.start + timedelta(minutes=45), q.day.end - timedelta(minutes=15), False, 0),
                         (total["value"], total["start"], total["end"], total["covers_full_local_day"],
                          total["missing_intervals"]))

    def test_non_finite_sum_fails_the_aggregate_rather_than_the_process(self):
        q = query(date="2026-11-05")
        periods = self.periods(q, precipitation=0.0)
        periods[3]["precipitation"] = periods[4]["precipitation"] = 1e308      # each finite, the sum is not
        with self.assertRaises(units.NonFiniteAggregate):
            models.accumulation_total(periods, "precipitation", q.day)
        self.assertTrue(issubclass(units.NonFiniteAggregate, ValueError))
        periods[4]["precipitation"] = 0.0
        self.assertEqual(1e308, models.accumulation_total(periods, "precipitation", q.day)["value"])

    def test_provider_daily_total_extremes_and_probability_scope(self):
        q = query(date="2026-11-05")
        self.assertEqual({"value": 2.5, "start": q.day.start, "end": q.day.end, "covers_full_local_day": True,
                          "basis": "provider_daily_value", "missing_intervals": None},
                         models.provider_daily_total(2.5, q.day))
        self.assertFalse(models.provider_daily_total(None, q.day)["covers_full_local_day"])
        rows = synthetic_rows(q.day, instants=closing_instants(q.day)[:3], temperature=5.0)
        rows[1]["temperature"] = -3.5
        self.assertEqual({"temperature_min": -3.5, "temperature_max": 5.0}, models.temperature_extremes(rows))
        self.assertEqual({"temperature_min": None, "temperature_max": None},
                         models.temperature_extremes([dict(r, temperature=None) for r in rows]))
        kathmandu = query(date="2026-11-05", timezone="Asia/Kathmandu")
        periods = self.periods(kathmandu, probability=10)
        periods[0]["precipitation_probability"] = periods[-1]["precipitation_probability"] = 95   # straddlers
        periods[5]["precipitation_probability"] = 80
        self.assertEqual(80, models.probability_max(periods, kathmandu.day))
        self.assertIsNone(models.probability_max([dict(p, precipitation_probability=None) for p in periods], kathmandu.day))
        unspecified = [models.weather_period(p["reference_time"], data_kind="forecast", day_scope="provider_unspecified",
                                             precipitation_probability=p["precipitation_probability"])
                       for p in periods]
        self.assertEqual(80, models.probability_max(unspecified[1:-1], kathmandu.day))
        self.assertEqual(95, models.probability_max(unspecified, kathmandu.day))   # a reference inside the day counts
        outside = models.weather_period(kathmandu.day.end, data_kind="forecast", day_scope="provider_unspecified",
                                        precipitation_probability=99)
        self.assertEqual(80, models.probability_max(unspecified[1:-1] + [outside], kathmandu.day))
        summary = synthetic_summary(q.day, rows, self.periods(q, probability=20))
        self.assertEqual(("temperature_min", "temperature_max", "precipitation_probability_max", "precipitation_total",
                          "snowfall_total"), tuple(summary))
        self.assertEqual((-3.5, 5.0, 20, "sum_of_intervals"), (summary["temperature_min"], summary["temperature_max"],
                                                                summary["precipitation_probability_max"],
                                                                summary["precipitation_total"]["basis"]))
        self.assertEqual({"us_aqi_max": None, "category_at_max": None}, models.air_quality_summary([]))

    def test_weather_status_assesses_points_and_periods_separately(self):
        q = query(date="2026-11-05")
        rows, periods = synthetic_rows(q.day), self.periods(q)
        clean = Availability()
        clean.structural("rain", "not_in_dataset")
        self.assertEqual("ok", models.weather_status(q.day, rows, periods, clean))
        self.assertEqual("partial", models.weather_status(q.day, rows[:-1], periods, clean))
        # A complete point series never conceals a missing closing period.
        self.assertEqual("partial", models.weather_status(q.day, rows, periods[:-1], clean))
        holed = Availability()
        holed.hole("visibility", "provider_null", rows[0]["time"])
        self.assertEqual("partial", models.weather_status(q.day, rows, periods, holed))
        period_hole = Availability()
        period_hole.hole("precipitation", "provider_horizon", periods[-1]["reference_time"])
        self.assertEqual("partial", models.weather_status(q.day, rows, periods, period_hole))
        elapsed = Availability()
        elapsed.hole("precipitation_probability", "not_applicable_past", periods[0]["reference_time"])
        self.assertEqual("ok", models.weather_status(q.day, rows, periods, elapsed))
        # Fractional zones: boundary periods are listed, the within-day count is the expectation.
        kathmandu = query(date="2026-11-05", timezone="Asia/Kathmandu")
        k_rows, k_periods = synthetic_rows(kathmandu.day), self.periods(kathmandu)
        self.assertEqual("ok", models.weather_status(kathmandu.day, k_rows, k_periods, clean))
        self.assertEqual("partial", models.weather_status(kathmandu.day, k_rows, k_periods[:-2], clean))
        self.assertEqual("ok", models.weather_status(kathmandu.day, k_rows, [p for p in k_periods if p["day_scope"] == "within_day"], clean))
        # Unknown bounds alone never make a section partial; missing reference instants do.
        unspecified = [models.weather_period(r["time"], data_kind=r["data_kind"], day_scope="provider_unspecified")
                       for r in rows]
        self.assertEqual("ok", models.weather_status(q.day, rows, unspecified, clean))
        self.assertEqual("partial", models.weather_status(q.day, rows, unspecified[:-1], clean))
        self.assertEqual("ok", models.section_status(q.day.expected_hours, rows, clean))
        self.assertTrue(models.has_usable_rows(rows, "temperature"))
        self.assertFalse(models.has_usable_rows([dict(r, temperature=None) for r in rows], "temperature"))


class SkeletonTests(unittest.TestCase):
    def test_unavailable_bodies_keep_every_key(self):
        weather = models.unavailable_body("weather", "provider_timeout")
        self.assertEqual(["status", "reason", "source", "semantics", "summary", "hourly", "periods",
                          "field_availability", "attribution"], list(weather))
        self.assertEqual(("unavailable", "provider_timeout", [], [], None, {}), (
            weather["status"], weather["reason"], weather["hourly"], weather["periods"], weather["summary"],
            weather["field_availability"]))
        aq = models.unavailable_body("air_quality", "beyond_provider_horizon")
        self.assertEqual([k for k in models.AIR_QUALITY_SECTION_KEYS if k != "attempts"], list(aq))
        alerts = models.unavailable_body("alerts", "deadline_exceeded", as_of=NOW)
        self.assertEqual([k for k in models.ALERTS_SECTION_KEYS if k != "attempts"], list(alerts))
        self.assertEqual(("2026-11-04T05:40:12Z", {"authority": "none", "provider": None, "basis": None}, []),
                         (alerts["as_of"], alerts["coverage"], alerts["items"]))
        with self.assertRaises(ValueError):
            models.unavailable_body("alerts", "deadline_exceeded")
        with self.assertRaises(ValueError):
            models.unavailable_body("weather", "mystery")

    def test_sections_order_keys_and_insert_attempts(self):
        section = models.section_from_body("weather", models.unavailable_body("weather", "rate_limited"),
                                           [Attempt("open-meteo", "failed", 40, "rate_limited"),
                                            Attempt("visual-crossing", "pending_at_deadline", 3800)])
        self.assertEqual(["status", "reason", "source", "semantics", "summary", "hourly", "periods",
                          "field_availability", "attempts", "attribution"], list(section))
        self.assertEqual(["failed", "pending_at_deadline"], [a["outcome"] for a in section["attempts"]])
        body = models.alerts_body(status="none_active", as_of=NOW,
                                  coverage=models.coverage_block("official", "nws", "country_and_point"),
                                  source=models.alerts_source_block("nws", "alerts-active", retrieved_at=NOW,
                                                                   issued_at=datetime(2026, 11, 4, 5, 32, 11, tzinfo=UTC)),
                                  items=[], attribution="NWS")
        self.assertEqual(list(models.ALERTS_SECTION_KEYS),
                         list(models.section_from_body("alerts", body, [Attempt("nws", "selected", 111)])))
        self.assertEqual("2026-11-04T05:32:11+00:00", body["source"]["issued_at"])
        past = models.alerts_body(status="not_applicable", reason="past_date", as_of=NOW,
                                  coverage=models.coverage_block("none", None, "not_requested"), source=None,
                                  items=[], attribution=None)
        self.assertEqual(("not_applicable", "past_date"), (past["status"], past["reason"]))
        with self.assertRaises(ValueError):
            models.alerts_body(status="unavailable", as_of=NOW, coverage={}, source=None, items=[], attribution=None)
        with self.assertRaises(ValueError):
            models.coverage_block("official", "nws", "guess")

    def test_source_and_semantics_blocks(self):
        spatial = models.spatial_block("model_grid_cell", 42.372787, -71.09674, 12.0)
        source = models.source_block("open-meteo", "forecast", data_kind="forecast", retrieved_at=NOW, spatial=spatial)
        self.assertEqual({"provider": "open-meteo", "product": "forecast", "data_kind": "forecast",
                          "retrieved_at": "2026-11-04T05:40:12Z", "issued_at": None,
                          "issued_at_reason": "provider_does_not_report",
                          "spatial": {"basis": "model_grid_cell", "latitude": 42.372787, "longitude": -71.09674,
                                      "elevation_m": 12.0}}, source)
        issued = models.source_block("x", "y", data_kind="modeled", retrieved_at=NOW, spatial=spatial, issued_at=NOW)
        self.assertEqual(("2026-11-04T05:40:12Z", None), (issued["issued_at"], issued["issued_at_reason"]))
        with self.assertRaises(ValueError):
            models.source_block("x", "y", data_kind="guess", retrieved_at=NOW, spatial=spatial)
        with self.assertRaises(ValueError):
            models.spatial_block("somewhere", 0, 0)
        self.assertEqual({"period_fields": ["precipitation_probability", "precipitation", "rain", "snowfall",
                                            "wind_gust", "uv_index"],
                          "precipitation": {"meaning": "liquid_equivalent_total", "interval": "provider_unspecified"},
                          "snowfall": {"meaning": "new_snow_depth", "interval": "provider_unspecified"},
                          "precipitation_probability": {"threshold": "measurable, unspecified",
                                                        "interval": "provider_unspecified", "basis": "provider_unspecified"},
                          "wind_gust": {"meaning": "provider_unspecified", "interval": "provider_unspecified"},
                          "uv_index": {"meaning": "provider_unspecified", "interval": "provider_unspecified"}},
                         models.semantics_block(interval="provider_unspecified", probability_threshold="measurable, unspecified",
                                                probability_basis="provider_unspecified",
                                                gust_meaning="provider_unspecified", uv_meaning="provider_unspecified"))
        documented = models.semantics_block(interval="preceding_hour", probability_threshold=">0.1 mm",
                                            probability_basis="ensemble", gust_meaning="maximum", uv_meaning="mean")
        self.assertEqual(({"meaning": "maximum", "interval": "preceding_hour"}, {"meaning": "mean", "interval": "preceding_hour"}),
                         (documented["wind_gust"], documented["uv_index"]))

    def test_semantics_builder_requires_explicit_closed_statistics(self):
        # Plan §4.4: both statistics are required, defaulted nowhere, and limited to the closed vocabularies.
        documented = dict(interval="preceding_hour", probability_threshold=">0.1 mm", probability_basis="ensemble")
        self.assertEqual(("maximum", "provider_unspecified"), models.WIND_GUST_MEANINGS)
        self.assertEqual(("mean", "provider_unspecified"), models.UV_INDEX_MEANINGS)
        for given in ({"uv_meaning": "mean"}, {"gust_meaning": "maximum"}, {}):
            with self.subTest(missing=sorted({"gust_meaning", "uv_meaning"} - set(given))):
                with self.assertRaises(TypeError):
                    models.semantics_block(**documented, **given)
        for bad in ({"gust_meaning": "mean", "uv_meaning": "mean"}, {"gust_meaning": "maximum", "uv_meaning": "maximum"},
                    {"gust_meaning": "instantaneous", "uv_meaning": "mean"}, {"gust_meaning": "maximum", "uv_meaning": None},
                    {"gust_meaning": "unspecified", "uv_meaning": "provider_unspecified"}):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    models.semantics_block(**documented, **bad)
        # Each statistic is declared on its own: an established gust maximum beside an unestablished UV statistic.
        mixed = models.semantics_block(**documented, gust_meaning="maximum", uv_meaning="provider_unspecified")
        self.assertEqual(("maximum", "provider_unspecified"), (mixed["wind_gust"]["meaning"], mixed["uv_index"]["meaning"]))
        self.assertEqual(["period_fields", "precipitation", "snowfall", "precipitation_probability", "wind_gust", "uv_index"],
                         list(mixed))

    def test_alert_items_carry_every_key_and_the_validity_flags(self):
        q = query(date="2026-11-05")
        as_of = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)
        sent = datetime(2026, 11, 4, 1, 0, tzinfo=timezone(timedelta(hours=-7)))  # 08:00Z; onset 10:00Z
        item = models.alert_item(as_of=as_of, window=q.day, id="urn:oid:1", event="Flood Warning", headline="h",
                                 description="d", instruction=None, issuer="NWS Phoenix AZ", severity="Moderate",
                                 urgency="Expected", certainty="Likely", message_type="Update", language="en-US",
                                 link="https://api.weather.gov/alerts/1", sent=sent, effective=sent,
                                 onset=sent + timedelta(hours=2), expires=sent + timedelta(days=2), ends=None)
        self.assertEqual(list(models.ALERT_ITEM_KEYS), list(item))
        self.assertEqual(("2026-11-04T01:00:00-07:00", "2026-11-04T03:00:00-07:00", None, True, True, {}),
                         (item["sent"], item["onset"], item["ends"], item["in_effect_now"],
                          item["overlaps_requested_day"], item["unavailable_fields"]))
        vc_missing = {k: "provider_field_absent" for k in ("issuer", "severity", "urgency", "certainty",
                                                            "message_type", "sent", "effective", "expires", "instruction")}
        relayed = models.alert_item(as_of=as_of, window=q.day, unavailable_fields=vc_missing, id="x", event="e",
                                    headline="h", description="d", language="en", link=None, onset=sent, ends=None,
                                    **{k: None for k in ("instruction", "issuer", "severity", "urgency", "certainty",
                                                         "message_type", "sent", "effective", "expires")})
        self.assertEqual((None, None, vc_missing), (relayed["in_effect_now"], relayed["overlaps_requested_day"],
                                                    relayed["unavailable_fields"]))
        contradictory = models.alert_item(as_of=as_of, window=q.day, id="y", event="e", headline=None, description=None,
                                          instruction=None, issuer=None, severity=None, urgency=None, certainty=None,
                                          message_type=None, language=None, link=None, sent=sent, effective=None,
                                          onset=None, expires=sent - timedelta(hours=1), ends=None)
        self.assertEqual({"validity": "contradictory"}, contradictory["unavailable_fields"])
        self.assertIsNone(contradictory["in_effect_now"])
        with self.assertRaises(ValueError):
            models.alert_item(as_of=as_of, window=q.day, id="z", sent=datetime(2026, 11, 4))
        with self.assertRaises(ValueError):
            models.alert_item(as_of=as_of, window=q.day, id="z", in_effect_now=True)

    def test_top_status_and_exit_code(self):
        cases = [(("ok", "ok", None, "none_active"), "ok", 0),
                 (("ok", "unavailable", "beyond_provider_horizon", "none_reported"), "ok", 0),
                 (("ok", "unavailable", "before_dataset_start", "not_applicable"), "ok", 0),
                 (("ok", "unavailable", "no_data_for_date", "active"), "partial", 0),
                 (("ok", "partial", None, "active"), "partial", 0),
                 (("ok", "ok", None, "unavailable"), "partial", 0),
                 (("partial", "ok", None, "none_active"), "partial", 0),
                 (("unavailable", "ok", None, "none_active"), "failed", 1)]
        for args, status, code in cases:
            with self.subTest(args=args):
                self.assertEqual(status, models.top_status(*args))
                self.assertEqual(code, models.exit_code(args[0]))

    def test_document_skeletons(self):
        q = query(units="imperial")
        document = models.document_skeleton(q)
        self.assertEqual(["schema_version", "status", "request", "day", "units", "weather", "air_quality", "alerts"],
                         list(document))
        self.assertEqual(("weather.v1", None, "°F", "2026-11-05"), (document["schema_version"], document["status"],
                                                                     document["units"]["temperature"],
                                                                     document["day"]["local_date"]))
        self.assertEqual({"schema_version": "weather.v1", "status": "invalid_input", "message": "m"},
                         models.invalid_input_document("m"))


class ReplacementProviderTests(unittest.TestCase):
    """A synthetic backend implementing ``fetch(client, query)`` satisfies the contract unchanged."""

    def test_future_day_is_a_complete_forecast(self):
        q = query(date="tomorrow", units="imperial")
        result = SyntheticWeatherProvider().fetch(None, q)
        self.assertEqual([], contract_problems(result, q))
        body = result.body
        self.assertEqual(("ok", "forecast", 24, 24, "synthetic"), (body["status"], body["source"]["data_kind"],
                                                                   len(body["hourly"]), len(body["periods"]),
                                                                   body["source"]["provider"]))
        self.assertTrue(all(period["precipitation_probability"] == 20 for period in body["periods"]))
        self.assertEqual(20, body["summary"]["precipitation_probability_max"])
        self.assertEqual({"within_day"}, {period["day_scope"] for period in body["periods"]})

    def test_today_splits_entries_at_retrieval_and_never_forecasts_the_past(self):
        q = query(date="today", now=NOW)           # NOW is 00:40 local in Cambridge
        result = SyntheticWeatherProvider(retrieved_at=NOW).fetch(None, q)
        self.assertEqual([], contract_problems(result, q))
        body = result.body
        kinds = [row["data_kind"] for row in body["hourly"]]
        self.assertEqual(("past_model_data", "forecast", "mixed", "ok"), (kinds[0], kinds[1],
                                                                          body["source"]["data_kind"], body["status"]))
        # The 00:00 point has elapsed; the period ending at 01:00 is still in progress and keeps its probability.
        self.assertEqual(("forecast", 20), (body["periods"][0]["data_kind"], body["periods"][0]["precipitation_probability"]))
        self.assertEqual({}, body["field_availability"])
        later = SyntheticWeatherProvider(retrieved_at=NOW + timedelta(hours=14)).fetch(None, query(date="today", now=NOW))
        body = later.body
        self.assertEqual([], contract_problems(later, q))
        self.assertEqual(15, [row["data_kind"] for row in body["hourly"]].count("past_model_data"))   # 00:00..14:00
        self.assertEqual(14, [p["data_kind"] for p in body["periods"]].count("past_model_data"))     # ends 01:00..14:00
        self.assertEqual([p["reference_time"] for p in body["periods"][:14]],
                         body["field_availability"]["precipitation_probability"]["not_applicable_past"])
        self.assertEqual(("past_model_data", None), (body["hourly"][14]["data_kind"], body["periods"][13]["precipitation_probability"]))
        self.assertEqual(("forecast", 20), (body["periods"][14]["data_kind"], body["periods"][14]["precipitation_probability"]))

    def test_missing_entries_make_the_body_partial_but_still_conformant(self):
        q = query(date="2026-11-05")
        result = SyntheticWeatherProvider(drop_last_rows=2).fetch(None, q)
        self.assertEqual([], contract_problems(result, q))
        self.assertEqual(("partial", 22, 24), (result.body["status"], len(result.body["hourly"]), len(result.body["periods"])))
        closing = SyntheticWeatherProvider(drop_last_periods=1).fetch(None, q)
        self.assertEqual([], contract_problems(closing, q))
        self.assertEqual(("partial", 24, 23, 1), (closing.body["status"], len(closing.body["hourly"]),
                                                  len(closing.body["periods"]),
                                                  closing.body["summary"]["precipitation_total"]["missing_intervals"]))
        failed = SyntheticWeatherProvider(fail_with="provider_timeout").fetch(None, q)
        self.assertEqual((False, "provider_timeout"), (failed.usable, failed.reason))
        self.assertEqual(["result not usable: provider_timeout"], contract_problems(failed, q))

    def test_schema_is_identical_across_providers_and_unit_systems(self):
        class Replacement(SyntheticWeatherProvider):
            name, product, attribution = "replacement", "other-model", "Replacement attribution"

        q_metric, q_imperial = query(date="2026-11-05"), query(date="2026-11-05", units="imperial")
        sections = {}
        for provider in (SyntheticWeatherProvider(), Replacement()):
            for q in (q_metric, q_imperial):
                body = provider.fetch(None, q).body
                section = models.section_from_body("weather", units.render_weather_body(body, q.units),
                                                   [Attempt(provider.name, "selected", 10)])
                sections[(provider.name, q.units)] = json.loads(json.dumps(section, allow_nan=False))
        shapes = {tuple(sorted(json.dumps(_shape(section)) for _ in [0])) for section in sections.values()}
        self.assertEqual(1, len(shapes), "section shape must not depend on provider or units")
        metric, imperial = sections[("synthetic", "metric")], sections[("synthetic", "imperial")]
        self.assertEqual((10.0, 50.0), (metric["hourly"][0]["temperature"], imperial["hourly"][0]["temperature"]))
        self.assertEqual((34.3, 21.3), (metric["periods"][0]["wind_gust"], imperial["periods"][0]["wind_gust"]))
        original, replacement = sections[("synthetic", "metric")], sections[("replacement", "metric")]
        differences = {path for path in _leaves(original) if _get(original, path) != _get(replacement, path)}
        self.assertEqual({("source", "provider"), ("source", "product"), ("attribution"), ("attempts", 0, "provider")},
                         {d if len(d) > 1 else d[0] for d in differences})

    def test_replacement_declares_its_own_period_statistics(self):
        class Unestablished(SyntheticWeatherProvider):
            name, product = "unestablished", "other-model"
            gust_meaning = uv_meaning = "provider_unspecified"

        class Misdeclared(SyntheticWeatherProvider):
            gust_meaning = "instantaneous"

        q = query(date="2026-11-05")
        declared, unestablished = SyntheticWeatherProvider().fetch(None, q), Unestablished().fetch(None, q)
        self.assertEqual(([], []), (contract_problems(declared, q), contract_problems(unestablished, q)))
        self.assertEqual(({"meaning": "maximum", "interval": "preceding_hour"}, {"meaning": "mean", "interval": "preceding_hour"}),
                         (declared.body["semantics"]["wind_gust"], declared.body["semantics"]["uv_index"]))
        self.assertEqual(({"meaning": "provider_unspecified", "interval": "preceding_hour"},) * 2,
                         (unestablished.body["semantics"]["wind_gust"], unestablished.body["semantics"]["uv_index"]))
        # Unknown aggregation is structural uncertainty: same keys, same values, no hole, no partial.
        self.assertEqual(list(declared.body["semantics"]), list(unestablished.body["semantics"]))
        self.assertEqual(("ok", "ok", {}, {}), (declared.body["status"], unestablished.body["status"],
                                                declared.body["field_availability"], unestablished.body["field_availability"]))
        self.assertEqual([(p["wind_gust"], p["uv_index"]) for p in declared.body["periods"]],
                         [(p["wind_gust"], p["uv_index"]) for p in unestablished.body["periods"]])
        self.assertEqual((34.3, 2.1), (unestablished.body["periods"][0]["wind_gust"], unestablished.body["periods"][0]["uv_index"]))
        with self.assertRaises(ValueError):
            Misdeclared().fetch(None, q)
        outside = {**declared.body, "semantics": {**declared.body["semantics"],
                                                  "uv_index": {"meaning": "instantaneous", "interval": "preceding_hour"}}}
        self.assertEqual(["semantics wind_gust/uv_index meaning outside the closed vocabulary"],
                         contract_problems(ProviderResult.success("synthetic", outside), q))

    def test_contract_check_catches_a_misbehaving_backend(self):
        q = query(date="2026-11-05")
        result = SyntheticWeatherProvider().fetch(None, q)
        result.body["hourly"][0]["data_kind"] = "forecast"
        result.body["hourly"][0]["time"] = result.body["hourly"][0]["time"] - timedelta(days=1)
        del result.body["hourly"][1]["visibility"]
        problems = contract_problems(result, q)
        self.assertTrue(any("outside window" in p for p in problems))
        self.assertTrue(any("row keys" in p for p in problems))
        periods = SyntheticWeatherProvider().fetch(None, q)
        periods.body["periods"][0]["day_scope"] = "overlaps_boundary"
        periods.body["periods"][1]["precipitation_probability"] = math.inf
        periods.body["periods"][2]["interval"] = None
        problems = contract_problems(periods, q)
        self.assertTrue(any("straddle" in p for p in problems))
        self.assertTrue(any("finite" in p for p in problems))
        self.assertTrue(any("interval must be null" in p for p in problems))
        stale = SyntheticWeatherProvider(retrieved_at=NOW + timedelta(days=2)).fetch(None, q)
        stale.body["periods"][5]["precipitation_probability"] = 30
        stale.body["periods"][5]["data_kind"] = "forecast"
        problems = contract_problems(stale, q)
        self.assertTrue(any("ended period carries a probability" in p for p in problems))
        self.assertTrue(any("ended period labelled forecast" in p for p in problems))
        hidden = SyntheticWeatherProvider().fetch(None, q)
        hidden.body["periods"].pop()
        self.assertTrue(any("status does not follow" in p for p in contract_problems(hidden, q)))

    def test_coordinator_harness_sections_carry_coherent_provenance(self):
        """The test harness's default synthetic sections name one provider in the chain and in the body's source."""
        q = query(date="2026-11-05")
        provider = SyntheticWeatherProvider()
        code, document = run_document(q, weather=[(provider.name, provider.fetch)])
        self.assertEqual((0, "ok"), (code, document["status"]))
        for kind, name in (("weather", "synthetic"), ("air_quality", SYNTHETIC_AIR_QUALITY), ("alerts", SYNTHETIC_ALERTS)):
            with self.subTest(section=kind):
                self.assertEqual((name, [name]), provenance(document[kind]))
        self.assertEqual(("ok", "none_reported"), (document["air_quality"]["status"], document["alerts"]["status"]))
        self.assertEqual(SYNTHETIC_ALERTS, document["alerts"]["coverage"]["provider"])

    def test_period_endpoints_cover_the_day_and_its_straddlers(self):
        q = query(date="2026-11-05")
        self.assertEqual([int(t.timestamp()) for t in closing_instants(q.day)],
                         [int(t.timestamp()) for t in period_endpoints(q.day)])
        kolkata = query(date="2026-11-05", timezone="Asia/Kolkata")
        endpoints = period_endpoints(kolkata.day)
        self.assertEqual(25, len(endpoints))
        self.assertEqual(("2026-11-05T00:30:00+05:30", "2026-11-06T00:30:00+05:30"),
                         (endpoints[0].isoformat(), endpoints[-1].isoformat()))


def _shape(value):
    if isinstance(value, dict):
        return {k: _shape(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_shape(value[0])] if value else []
    return type(value).__name__ if value is not None else "null"


def _leaves(value, prefix=()):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from _leaves(v, prefix + (k,))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from _leaves(v, prefix + (i,))
    else:
        yield prefix


def _get(value, path):
    for key in path:
        value = value[key]
    return value


if __name__ == "__main__":
    unittest.main()
