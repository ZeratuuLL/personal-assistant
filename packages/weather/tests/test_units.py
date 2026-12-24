"""Canonical units: intake from raw labels, output conversion, rounding and AQI presentation."""
from datetime import timedelta
import json
import unittest

from packages.weather import models, units

from helpers import NOW, query, synthetic_periods, synthetic_rows, synthetic_summary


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


class RenderingTests(unittest.TestCase):
    def test_rounding_happens_once_at_output(self):
        self.assertEqual(0.04, units.render_cell("precipitation", 1.0, "imperial")[0])
        self.assertEqual(1.0, units.render_cell("precipitation", 1.0, "metric")[0])
        self.assertEqual(0.0, units.render_cell("precipitation", 0.0, "imperial")[0])
        self.assertEqual(58.6, units.render_cell("temperature", 14.78, "imperial")[0])
        self.assertEqual(14.8, units.render_cell("temperature", 14.78, "metric")[0])
        self.assertEqual(9.4, units.render_cell("wind_speed", 15.1, "imperial")[0])
        self.assertEqual(15.0, units.render_cell("visibility", 24.14, "imperial")[0])
        self.assertEqual(0.79, units.render_cell("snowfall", 2.0, "imperial")[0])
        self.assertEqual(2.0, units.render_cell("snowfall", 2.0, "metric")[0])
        self.assertEqual(2.1, units.render_cell("uv_index", 2.14, "imperial")[0])
        self.assertEqual(61, units.render_cell("relative_humidity", 61.3, "imperial")[0])
        self.assertIsInstance(units.render_cell("relative_humidity", 61.0, "metric")[0], int)
        self.assertEqual(218, units.render_cell("wind_direction", 218.4, "metric")[0])
        self.assertIsNone(units.render_cell("temperature", None, "imperial")[0])
        self.assertEqual(10.4, units.round_output("pm2_5", 10.44, "metric"))
        self.assertEqual(53, units.round_output("us_aqi", 52.6, "metric"))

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
        self.assertIsNone(units.aqi_category(None))
        self.assertEqual(set(units.AQI_CATEGORIES), {name for _, name in expected})

    def test_index_is_nearest_integer_halves_up_and_category_follows_it(self):
        # (raw, presented integer, category): a presented 50 is never "moderate", a presented 101 never "moderate".
        cases = [(50.1, 50, "good"), (50.4999, 50, "good"), (50.5, 51, "moderate"), (100.1, 100, "moderate"),
                 (100.5, 101, "unhealthy_for_sensitive_groups"), (150.5, 151, "unhealthy"),
                 (200.5, 201, "very_unhealthy"), (300.5, 301, "hazardous"), (500.4, 500, "hazardous"),
                 (500.5, 501, "hazardous"), (52.6, 53, "moderate"), (0.0, 0, "good"), (0.5, 1, "good"),
                 (7, 7, "good"), (523, 523, "hazardous")]
        for raw, integer, category in cases:
            with self.subTest(raw=raw):
                self.assertEqual((integer, category), (units.aqi_integer(raw), units.aqi_category(raw)))
                self.assertEqual(integer, units.round_output("us_aqi", raw, "metric"))
        self.assertEqual(51, units.aqi_integer(50.5))          # not banker's rounding (round(50.5) == 50)
        self.assertEqual(50, round(50.5))


if __name__ == "__main__":
    unittest.main()
