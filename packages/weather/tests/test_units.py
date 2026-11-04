"""Canonical units: intake from raw labels, finite arithmetic, output conversion, rounding and AQI presentation."""
from datetime import timedelta
import json
import math
import unittest

from packages.weather import models, units

from helpers import NOW, query, synthetic_periods, synthetic_rows, synthetic_summary

HUGE_INT = 10 ** 400          # a valid JSON integer that no float can hold
BIG = 1e308                   # finite, but any product, sum or Fahrenheit conversion overflows


def body_for(q, rows, periods, availability=None, status_source=None):
    availability = availability or models.Availability()
    return models.weather_body(q.day, source=status_source or {"provider": "x"}, semantics={}, hourly=rows,
                               periods=periods, availability=availability, attribution="synthetic",
                               summary=synthetic_summary(q.day, rows, periods))


class ConversionTests(unittest.TestCase):
    def test_independently_known_conversions(self):
        cases = [("temperature", 0.0, 32.0), ("temperature", 100.0, 212.0), ("temperature", -40.0, -40.0),
                 ("dew_point", 37.0, 98.6), ("wind_speed", 100.0, 62.1371192), ("wind_gust", 1.609344, 1.0),
                 ("precipitation", 25.4, 1.0), ("rain", 12.7, 0.5), ("snowfall", 2.54, 1.0),
                 ("snow_depth", 25.4, 10.0), ("visibility", 1.609344, 1.0), ("visibility", 10.0, 6.2137119)]
        for field, canonical, imperial in cases:
            with self.subTest(field=field, value=canonical):
                self.assertAlmostEqual(imperial, units.convert(field, canonical, "imperial"), places=6)
                self.assertEqual(canonical, units.convert(field, canonical, "metric"))
        for field in ("relative_humidity", "cloud_cover", "precipitation_probability", "wind_direction", "uv_index"):
            self.assertEqual(61, units.convert(field, 61, "imperial"))
        self.assertIsNone(units.convert("temperature", None, "imperial"))

    def test_raw_unit_intake_distinguishes_metres_from_centimetres_and_kilometres(self):
        self.assertEqual((12.0, None), units.to_canonical("snow_depth", 0.12, "m"))
        self.assertEqual((12, None), units.to_canonical("snow_depth", 12, "cm"))
        self.assertEqual((24.14, None), units.to_canonical("visibility", 24140, "m"))
        self.assertEqual((24.14, None), units.to_canonical("visibility", 24.14, "km"))
        self.assertEqual((0.7, None), units.to_canonical("snowfall", 0.7, "cm"))
        for field, label in (("snowfall", "mm"), ("snowfall", "m"), ("temperature", "°F"), ("precipitation", "inch"),
                             ("visibility", "mi"), ("wind_speed", "mph"), ("wind_speed", "m/s"), ("snow_depth", None),
                             ("relative_humidity", "percent"), ("wind_direction", "degrees"), ("uv_index", "index")):
            with self.subTest(field=field, label=label):
                self.assertEqual((None, "unit_mismatch"), units.to_canonical(field, 1.0, label))
        self.assertEqual((61, None), units.to_canonical("relative_humidity", 61, "%"))
        self.assertEqual((218, None), units.to_canonical("wind_direction", 218, "°"))
        self.assertEqual((2.1, None), units.to_canonical("uv_index", 2.1, ""))
        with self.assertRaises(ValueError):
            units.to_canonical("weather_code", 3, "wmo code")

    def test_invalid_values_are_field_level_causes(self):
        for value in (True, False, "12", [1], {"v": 1}, math.inf, -math.inf, math.nan, HUGE_INT, -HUGE_INT):
            with self.subTest(value=value):
                self.assertEqual((None, "invalid_value"), units.to_canonical("temperature", value, "°C"))
                self.assertEqual((None, "invalid_value"), units.coerce_number(value))
                self.assertFalse(units.is_finite(value))
        self.assertEqual((None, "provider_null"), units.to_canonical("temperature", None, "°C"))
        self.assertEqual((None, "unit_mismatch"), units.to_canonical("temperature", None, "K"))
        self.assertEqual((10 ** 308, None), units.coerce_number(10 ** 308))     # still representable as a float


class FiniteArithmeticTests(unittest.TestCase):
    """Plan §2.7: non-finite results are holes or attempt failures, never exceptions."""

    def test_raw_scaling_is_checked_after_multiplication(self):
        self.assertEqual((None, "invalid_value"), units.to_canonical("snow_depth", BIG, "m"))         # x100 overflows
        self.assertEqual((None, "invalid_value"), units.to_canonical("snow_depth", 10 ** 308, "m"))
        self.assertEqual((BIG * 0.001, None), units.to_canonical("visibility", BIG, "m"))             # /1000 stays finite
        self.assertEqual((BIG, None), units.to_canonical("snow_depth", BIG, "cm"))                   # factor 1: no arithmetic
        self.assertEqual((None, "invalid_value"), units.to_canonical("snow_depth", HUGE_INT, "cm"))

    def test_addition_and_sums_report_overflow_as_absence(self):
        self.assertEqual(0.5, units.finite_add(0.2, 0.3))
        self.assertEqual(3, units.finite_add(1, 2))
        self.assertIsNone(units.finite_add(BIG, BIG))
        self.assertIsNone(units.finite_add(10 ** 308, 10 ** 308))                                    # an oversized int
        self.assertIsNone(units.finite_add(1.0, math.nan))
        self.assertIsNone(units.finite_add(None, 1.0))
        self.assertEqual(math.fsum([0.1, 0.2]), units.finite_sum([0.1, 0.2]))
        self.assertEqual(0.0, units.finite_sum([]))
        self.assertIsNone(units.finite_sum([BIG, BIG]))
        self.assertIsNone(units.finite_sum([10 ** 308, 10 ** 308]))
        self.assertIsNone(units.finite_sum([1.0, math.inf]))
        self.assertIsNone(units.finite_sum([1.0, HUGE_INT]))

    def test_conversion_and_rounding_overflow_is_a_null_cell(self):
        self.assertEqual((None, "invalid_value"), units.render_cell("temperature", BIG, "imperial"))
        self.assertEqual((BIG, None), units.render_cell("temperature", BIG, "metric"))
        self.assertEqual((None, "invalid_value"), units.render_cell("apparent_temperature", 1.7e308, "imperial"))
        self.assertEqual((None, None), units.render_cell("temperature", None, "imperial"))
        self.assertIsNone(units.to_imperial("temperature", BIG))
        self.assertIsNone(units.render_value("temperature", BIG, "imperial"))
        self.assertIsNone(units.round_output("temperature", math.inf, "metric"))
        self.assertIsNone(units.round_output("relative_humidity", math.nan, "metric"))
        self.assertIsNone(units.round_output("us_aqi", HUGE_INT, "metric"))
        self.assertEqual(int(1e308), units.round_output("relative_humidity", 1e308, "metric"))      # an integer, no error
        self.assertEqual(1e308, units.round_output("precipitation", BIG, "metric"))


class RenderingTests(unittest.TestCase):
    def test_rounding_happens_once_at_output(self):
        self.assertEqual(0.04, units.render_value("precipitation", 1.0, "imperial"))
        self.assertEqual(1.0, units.render_value("precipitation", 1.0, "metric"))
        self.assertEqual(0.0, units.render_value("precipitation", 0.0, "imperial"))
        self.assertEqual(58.6, units.render_value("temperature", 14.78, "imperial"))
        self.assertEqual(14.8, units.render_value("temperature", 14.78, "metric"))
        self.assertEqual(9.4, units.render_value("wind_speed", 15.1, "imperial"))
        self.assertEqual(15.0, units.render_value("visibility", 24.14, "imperial"))
        self.assertEqual(0.79, units.render_value("snowfall", 2.0, "imperial"))
        self.assertEqual(2.0, units.render_value("snowfall", 2.0, "metric"))
        self.assertEqual(2.1, units.render_value("uv_index", 2.14, "imperial"))
        self.assertEqual(61, units.render_value("relative_humidity", 61.3, "imperial"))
        self.assertIsInstance(units.render_value("relative_humidity", 61.0, "metric"), int)
        self.assertEqual(218, units.render_value("wind_direction", 218.4, "metric"))
        self.assertIsNone(units.render_value("temperature", None, "imperial"))
        self.assertEqual(10.4, units.round_output("pm2_5", 10.44, "metric"))
        self.assertEqual(53, units.round_output("us_aqi", 52.6, "metric"))

    def test_units_blocks_match_the_contract(self):
        self.assertEqual({"temperature": "°C", "wind_speed": "km/h", "precipitation": "mm", "snowfall": "cm",
                          "snow_depth": "cm", "visibility": "km", "percent_fields": "%", "wind_direction": "degrees",
                          "pollutants": "µg/m³", "us_aqi": "index"}, units.units_block("metric"))
        self.assertEqual({"temperature": "°F", "wind_speed": "mph", "precipitation": "in", "snowfall": "in",
                          "snow_depth": "in", "visibility": "mi", "percent_fields": "%", "wind_direction": "degrees",
                          "pollutants": "µg/m³", "us_aqi": "index"}, units.units_block("imperial"))
        with self.assertRaises(ValueError):
            units.units_block("kelvin")

    def test_render_weather_body_converts_a_copy_and_keeps_canonical_entries(self):
        q = query(date="2026-11-05", now=NOW)
        availability = models.Availability()
        rows = synthetic_rows(q.day, temperature=10.0)
        periods = synthetic_periods(q.day, precipitation=1.0, snowfall=2.0, availability=availability)
        rows[3]["visibility"] = None
        availability.hole("visibility", "provider_null", rows[3]["time"])
        periods[4]["wind_gust"] = None
        availability.hole("wind_gust", "provider_null", periods[4]["reference_time"])
        availability.structural("rain", "not_in_dataset")
        body = body_for(q, rows, periods, availability)
        rendered = units.render_weather_body(body, "imperial")
        self.assertEqual((10.0, 1.0), (rows[0]["temperature"], periods[0]["precipitation"]))     # canonical untouched
        self.assertEqual((50.0, "2026-11-05T00:00:00-05:00"), (rendered["hourly"][0]["temperature"], rendered["hourly"][0]["time"]))
        self.assertEqual(("time", "time_unix", "data_kind", "provider_kind", "condition", "temperature",
                          "apparent_temperature", "relative_humidity", "dew_point", "cloud_cover", "snow_depth",
                          "visibility", "wind_speed", "wind_direction"), tuple(rendered["hourly"][0]))
        period = rendered["periods"][0]
        self.assertEqual(("reference_time", "reference_time_unix", "data_kind", "provider_kind", "interval",
                          "day_scope", "precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust",
                          "uv_index"), tuple(period))
        self.assertEqual(("2026-11-05T01:00:00-05:00", {"start": "2026-11-05T00:00:00-05:00", "end": "2026-11-05T01:00:00-05:00"},
                          "within_day", 0.04, 0.04, 0.79, 21.3, 2.1, 20),
                         (period["reference_time"], period["interval"], period["day_scope"], period["precipitation"],
                          period["rain"], period["snowfall"], period["wind_gust"], period["uv_index"],
                          period["precipitation_probability"]))
        self.assertEqual(["2026-11-05T03:00:00-05:00"], rendered["field_availability"]["visibility"]["provider_null"])
        self.assertEqual(["2026-11-05T05:00:00-05:00"], rendered["field_availability"]["wind_gust"]["provider_null"])
        self.assertEqual("all_rows", rendered["field_availability"]["rain"]["not_in_dataset"])
        self.assertEqual((50.0, 20), (rendered["summary"]["temperature_max"], rendered["summary"]["precipitation_probability_max"]))
        self.assertEqual("2026-11-05T00:00:00-05:00", rendered["summary"]["precipitation_total"]["start"])
        self.assertAlmostEqual(24 / 25.4, rendered["summary"]["precipitation_total"]["value"], places=2)
        metric = units.render_weather_body(body, "metric")
        self.assertEqual((1.0, 24.0, "partial"), (metric["periods"][0]["precipitation"],
                                                  metric["summary"]["precipitation_total"]["value"], metric["status"]))
        self.assertEqual("partial", rendered["status"])
        json.dumps(rendered, allow_nan=False)
        json.dumps(metric, allow_nan=False)
        self.assertIsNone(units.render_weather_period(models.weather_period(
            periods[0]["reference_time"], data_kind="forecast", day_scope="provider_unspecified"), "imperial")["interval"])

    def test_a_cell_that_overflows_in_the_requested_units_is_a_hole_not_a_crash(self):
        q = query(date="2026-11-05", now=NOW)
        rows = synthetic_rows(q.day, temperature=10.0)
        periods = synthetic_periods(q.day, precipitation=1.0)
        rows[2]["apparent_temperature"] = BIG            # finite in °C, infinite in °F; not part of any summary
        periods[5]["wind_gust"] = BIG * 1.0              # km/h -> mph divides, stays finite
        periods[6]["rain"] = BIG                         # mm -> in divides, stays finite
        body = body_for(q, rows, periods)
        self.assertEqual("ok", body["status"])
        rendered = units.render_weather_body(body, "imperial")
        self.assertIsNone(rendered["hourly"][2]["apparent_temperature"])
        self.assertEqual({"apparent_temperature": {"invalid_value": ["2026-11-05T02:00:00-05:00"]}},
                         rendered["field_availability"])
        self.assertEqual("partial", rendered["status"])
        self.assertIsNotNone(rendered["periods"][5]["wind_gust"])
        self.assertIsNotNone(rendered["periods"][6]["rain"])
        json.dumps(rendered, allow_nan=False)
        metric = units.render_weather_body(body, "metric")
        self.assertEqual(("ok", {}, BIG), (metric["status"], metric["field_availability"], metric["hourly"][2]["apparent_temperature"]))
        self.assertEqual(BIG, rows[2]["apparent_temperature"])                      # the canonical body is untouched
        periods[7]["precipitation_probability"] = BIG                                # a percentage is only rounded
        overflowing = body_for(q, rows, periods)
        rendered = units.render_weather_body(overflowing, "imperial")
        self.assertEqual(int(1e308), rendered["periods"][7]["precipitation_probability"])

    def test_an_aggregate_that_overflows_in_the_requested_units_fails_the_body(self):
        q = query(date="2026-11-05", now=NOW)
        rows = synthetic_rows(q.day, temperature=10.0)
        periods = synthetic_periods(q.day, precipitation=1.0)
        rows[2]["temperature"] = BIG                     # temperature_max becomes BIG: finite in °C, not in °F
        body = body_for(q, rows, periods)
        self.assertEqual(BIG, body["summary"]["temperature_max"])
        with self.assertRaises(units.NonFiniteAggregate):
            units.render_weather_body(body, "imperial")
        metric = units.render_weather_body(body, "metric")
        self.assertEqual((BIG, BIG), (metric["summary"]["temperature_max"], metric["hourly"][2]["temperature"]))
        json.dumps(metric, allow_nan=False)
        total = {"value": BIG, "start": None, "end": None, "covers_full_local_day": False,
                 "basis": "sum_of_intervals", "missing_intervals": 0}
        summary = {"temperature_min": 0.0, "temperature_max": 0.0, "precipitation_probability_max": None,
                   "precipitation_total": total, "snowfall_total": None}
        self.assertEqual(BIG, units.render_weather_summary(summary, "metric")["precipitation_total"]["value"])
        self.assertAlmostEqual(BIG / 25.4, units.render_weather_summary(summary, "imperial")["precipitation_total"]["value"],
                               delta=1e300)
        with self.assertRaises(units.NonFiniteAggregate):
            units.render_weather_summary({**summary, "precipitation_total": {**total, "value": math.inf}}, "metric")

    def test_render_air_quality_body_never_rescales(self):
        q = query(date="2026-11-05")
        rows = [models.air_quality_row(t, us_aqi=52.0, pm2_5=10.44, ozone=61.04, carbon_monoxide=188.0)
                for t in (q.day.start, q.day.start + timedelta(hours=1))]
        body = models.air_quality_body(q.day, source={}, hourly=rows, availability=models.Availability(),
                                       attribution="x", summary=models.air_quality_summary(rows))
        rendered = units.render_air_quality_body(body)
        self.assertEqual(("partial", 52, "moderate", 10.4, 61.0, None), (
            rendered["status"], rendered["hourly"][0]["us_aqi"], rendered["hourly"][0]["category"],
            rendered["hourly"][0]["pm2_5"], rendered["hourly"][0]["ozone"], rendered["hourly"][0]["pm10"]))
        self.assertEqual({"us_aqi_max": 52, "category_at_max": "moderate"}, rendered["summary"])
        self.assertEqual("2026-11-05T00:00:00-05:00", rendered["hourly"][0]["time"])
        self.assertEqual(list(models.AIR_QUALITY_ROW_KEYS), list(rendered["hourly"][0]))
        json.dumps(rendered, allow_nan=False)


class AqiPresentationTests(unittest.TestCase):
    def test_epa_breakpoints_and_values_above_500(self):
        expected = [(0, "good"), (50, "good"), (51, "moderate"), (100, "moderate"),
                    (101, "unhealthy_for_sensitive_groups"), (150, "unhealthy_for_sensitive_groups"),
                    (151, "unhealthy"), (200, "unhealthy"), (201, "very_unhealthy"), (300, "very_unhealthy"),
                    (301, "hazardous"), (500, "hazardous"), (650, "hazardous")]
        for value, name in expected:
            self.assertEqual(name, units.aqi_category(value), value)
        for bad in (None, "52", True, math.nan, HUGE_INT):
            self.assertIsNone(units.aqi_category(bad))
            self.assertIsNone(units.aqi_integer(bad))
        self.assertEqual(set(units.AQI_CATEGORIES), {name for _, name in expected})

    def test_index_is_nearest_integer_halves_up_and_category_follows_it(self):
        # (raw, presented integer, category): a presented 50 is never "moderate", a presented 101 never "moderate".
        cases = [(50.1, 50, "good"), (50.4999, 50, "good"), (50.5, 51, "moderate"), (100.1, 100, "moderate"),
                 (100.5, 101, "unhealthy_for_sensitive_groups"), (150.5, 151, "unhealthy"),
                 (200.5, 201, "very_unhealthy"), (300.5, 301, "hazardous"), (500.4, 500, "hazardous"),
                 (500.5, 501, "hazardous"), (52.6, 53, "moderate"), (0.0, 0, "good"), (0.5, 1, "good"),
                 (7, 7, "good"), (523, 523, "hazardous"), (1e6, 1000000, "hazardous")]
        for raw, integer, category in cases:
            with self.subTest(raw=raw):
                self.assertEqual((integer, category), (units.aqi_integer(raw), units.aqi_category(raw)))
                self.assertEqual(integer, units.round_output("us_aqi", raw, "metric"))
        self.assertEqual(51, units.aqi_integer(50.5))          # not banker's rounding (round(50.5) == 50)
        self.assertEqual(50, round(50.5))

    def test_rows_and_summary_agree_through_rendering(self):
        q = query(date="2026-11-05")
        raws = [50.1, 50.5, 100.1, 100.5, 150.5, 300.5, 500.4]
        rows = [models.air_quality_row(q.day.start + timedelta(hours=i), us_aqi=raw, pm2_5=1.0) for i, raw in enumerate(raws)]
        body = models.air_quality_body(q.day, source={}, hourly=rows, availability=models.Availability(),
                                       attribution="x", summary=models.air_quality_summary(rows))
        rendered = units.render_air_quality_body(body)
        presented = [(row["us_aqi"], row["category"]) for row in rendered["hourly"]]
        self.assertEqual([(50, "good"), (51, "moderate"), (100, "moderate"), (101, "unhealthy_for_sensitive_groups"),
                          (151, "unhealthy"), (301, "hazardous"), (500, "hazardous")], presented)
        for index, category in presented:
            self.assertEqual(units.aqi_category(index), category)
        self.assertEqual({"us_aqi_max": 500, "category_at_max": "hazardous"}, rendered["summary"])
        self.assertEqual(500.4, body["summary"]["us_aqi_max"])
        peak = [models.air_quality_row(q.day.start, us_aqi=100.5)]
        self.assertEqual({"us_aqi_max": 101, "category_at_max": "unhealthy_for_sensitive_groups"},
                         units.render_air_quality_body(models.air_quality_body(
                             q.day, source={}, hourly=peak, availability=models.Availability(), attribution="x",
                             summary=models.air_quality_summary(peak)))["summary"])
        json.dumps(rendered, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
