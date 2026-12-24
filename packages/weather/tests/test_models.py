"""Query validation, availability, summaries, section status, alert items and exit codes."""
from datetime import datetime, timedelta, timezone
import unittest

from packages.weather import models
from packages.weather.models import Availability, InvalidInput, parse_query

from helpers import (NOW, closing_instants, query, synthetic_periods, synthetic_rows, synthetic_summary)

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
        bad = [{"latitude": 90.5}, {"longitude": -180.5}, {"timezone": "Mars/Phobos"}, {"timezone": ""},
               {"units": "kelvin"}, {"country": "USA"}, {"country": "1A"}, {"deadline": 0.5},
               {"deadline": 15.5}, {"date": "2026-11-5"},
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


class RowTests(unittest.TestCase):
    T = datetime(2026, 11, 5, 14, tzinfo=UTC)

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


if __name__ == "__main__":
    unittest.main()
