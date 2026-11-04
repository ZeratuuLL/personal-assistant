"""Canonical units: intake from raw labels, output conversion and rounding."""
from datetime import timedelta
import json
import math
import unittest

from packages.weather import models, units

from helpers import NOW, query, synthetic_rows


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
        for value in (True, False, "12", [1], {"v": 1}, math.inf, -math.inf, math.nan):
            with self.subTest(value=value):
                self.assertEqual((None, "invalid_value"), units.to_canonical("temperature", value, "°C"))
                self.assertEqual((None, "invalid_value"), units.coerce_number(value))
        self.assertEqual((None, "provider_null"), units.to_canonical("temperature", None, "°C"))
        self.assertEqual((None, "unit_mismatch"), units.to_canonical("temperature", None, "K"))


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

    def test_render_weather_body_converts_a_copy_and_keeps_canonical_rows(self):
        q = query(date="2026-11-05", now=NOW)
        availability = models.Availability()
        rows = synthetic_rows(q.day, temperature=10.0, precipitation=1.0, snowfall=2.0, availability=availability)
        rows[3]["visibility"] = None
        availability.hole("visibility", "provider_null", rows[3]["time"])
        availability.structural("rain", "not_in_dataset")
        totals = models.accumulation_total(rows, "precipitation", q.day)
        snow = models.accumulation_total(rows, "snowfall", q.day)
        body = models.weather_body(q.day, source={"provider": "x"}, semantics={}, hourly=rows, availability=availability,
                                   attribution="synthetic", summary=models.weather_summary(
                                       rows, precipitation_total=totals, snowfall_total=snow))
        rendered = units.render_weather_body(body, "imperial")
        self.assertEqual(10.0, rows[0]["temperature"])
        self.assertEqual(50.0, rendered["hourly"][0]["temperature"])
        self.assertEqual(0.04, rendered["hourly"][0]["precipitation"])
        self.assertEqual("2026-11-05T00:00:00-05:00", rendered["hourly"][0]["time"])
        self.assertEqual({"start": "2026-11-04T23:00:00-05:00", "end": "2026-11-05T00:00:00-05:00"},
                         rendered["hourly"][0]["interval"])
        self.assertEqual(["2026-11-05T03:00:00-05:00"], rendered["field_availability"]["visibility"]["provider_null"])
        self.assertEqual("all_rows", rendered["field_availability"]["rain"]["not_in_dataset"])
        self.assertEqual(50.0, rendered["summary"]["temperature_max"])
        self.assertEqual("2026-11-05T00:00:00-05:00", rendered["summary"]["precipitation_total"]["start"])
        self.assertAlmostEqual(23 / 25.4, rendered["summary"]["precipitation_total"]["value"], places=2)
        self.assertEqual(1.0, units.render_weather_body(body, "metric")["hourly"][0]["precipitation"])
        self.assertEqual(rows[0]["interval"]["end"] - rows[0]["interval"]["start"], timedelta(hours=1))
        json.dumps(rendered, allow_nan=False)
        json.dumps(units.render_weather_body(body, "metric"), allow_nan=False)
        self.assertEqual(list(rendered["hourly"][0]), list(models.WEATHER_ROW_KEYS))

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


class AqiCategoryTests(unittest.TestCase):
    def test_epa_breakpoints_and_values_above_500(self):
        expected = [(0, "good"), (50, "good"), (51, "moderate"), (100, "moderate"),
                    (101, "unhealthy_for_sensitive_groups"), (150, "unhealthy_for_sensitive_groups"),
                    (151, "unhealthy"), (200, "unhealthy"), (201, "very_unhealthy"), (300, "very_unhealthy"),
                    (301, "hazardous"), (500, "hazardous"), (650, "hazardous")]
        for value, name in expected:
            self.assertEqual(name, units.aqi_category(value), value)
        for bad in (None, "52", True, math.nan):
            self.assertIsNone(units.aqi_category(bad))
        self.assertEqual(set(units.AQI_CATEGORIES), {name for _, name in expected})


if __name__ == "__main__":
    unittest.main()
