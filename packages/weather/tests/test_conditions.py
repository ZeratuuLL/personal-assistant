"""Condition mapping: every documented code, precedence, unknowns and provenance."""
import unittest

from packages.weather import conditions
from packages.weather.conditions import from_visualcrossing, from_wmo

# Expected mapping written independently of the module tables: code -> (category, details).
WMO_EXPECTED = {
    0: ("clear", set()), 1: ("partly_cloudy", set()), 2: ("partly_cloudy", set()), 3: ("overcast", set()),
    45: ("fog", set()), 48: ("fog", {"freezing"}),
    51: ("drizzle", {"light"}), 53: ("drizzle", set()), 55: ("drizzle", {"heavy"}),
    56: ("freezing_rain", {"drizzle"}), 57: ("freezing_rain", {"drizzle", "heavy"}),
    61: ("rain", {"light"}), 63: ("rain", set()), 65: ("rain", {"heavy"}),
    66: ("freezing_rain", set()), 67: ("freezing_rain", {"heavy"}),
    71: ("snow", {"light"}), 73: ("snow", set()), 75: ("snow", {"heavy"}), 77: ("snow", {"grains"}),
    80: ("rain", {"showers", "light"}), 81: ("rain", {"showers"}), 82: ("rain", {"showers", "heavy"}),
    85: ("snow", {"showers"}), 86: ("snow", {"showers", "heavy"}),
    95: ("thunderstorm", set()), 97: ("thunderstorm", {"heavy"}),
    96: ("thunderstorm", {"hail"}), 99: ("thunderstorm", {"hail", "heavy"})}
VC_EXPECTED = {
    43: ("clear", set()), 42: ("partly_cloudy", set()), 41: ("overcast", set()),
    8: ("fog", set()), 12: ("fog", {"freezing"}), 19: ("fog", {"mist"}),
    7: ("haze_smoke_dust", {"dust"}), 30: ("haze_smoke_dust", set()), 39: ("haze_smoke_dust", {"diamond_dust"}),
    2: ("drizzle", set()), 3: ("drizzle", {"heavy"}), 4: ("drizzle", {"light"}), 5: ("drizzle", {"heavy"}),
    6: ("drizzle", {"light"}),
    20: ("rain", {"vicinity"}), 21: ("rain", set()), 24: ("rain", {"showers"}), 25: ("rain", {"heavy"}),
    26: ("rain", {"light"}),
    9: ("freezing_rain", set()), 10: ("freezing_rain", {"heavy"}), 11: ("freezing_rain", {"light"}),
    13: ("freezing_rain", {"heavy"}), 14: ("freezing_rain", {"light"}),
    22: ("rain_snow_mix", {"heavy"}), 23: ("rain_snow_mix", {"light"}), 32: ("rain_snow_mix", {"showers"}),
    1: ("snow", {"blowing"}), 31: ("snow", set()), 33: ("snow", {"showers"}), 34: ("snow", {"heavy"}),
    35: ("snow", {"light"}),
    16: ("hail", {"showers"}), 17: ("hail", {"ice"}), 40: ("hail", set()),
    37: ("thunderstorm", set()), 38: ("thunderstorm", {"no_precipitation"}),
    15: ("thunderstorm", {"funnel_cloud_tornado"}), 18: ("thunderstorm", {"lightning_only"}),
    27: ("unknown", {"sky_trend"}), 28: ("unknown", {"sky_trend"}), 29: ("unknown", {"sky_trend"}),
    36: ("unknown", {"squalls"})}


class TableTests(unittest.TestCase):
    def test_every_documented_wmo_code(self):
        self.assertEqual(set(WMO_EXPECTED), set(conditions.WMO))
        for code, (category, details) in WMO_EXPECTED.items():
            with self.subTest(code=code):
                condition = from_wmo(code)
                self.assertEqual((category, details, "wmo", str(code), None),
                                 (condition.category, set(condition.details), condition.scheme,
                                  condition.provider_code, condition.provider_description))
                self.assertTrue(condition.label)

    def test_every_visual_crossing_type_id(self):
        self.assertEqual(set(range(1, 44)), set(VC_EXPECTED))
        self.assertEqual(set(VC_EXPECTED), set(conditions.VISUAL_CROSSING))
        for type_id, (category, details) in VC_EXPECTED.items():
            with self.subTest(type_id=type_id):
                condition = from_visualcrossing(f"type_{type_id}")
                self.assertEqual((category, details, "visualcrossing_type", f"type_{type_id}"),
                                 (condition.category, set(condition.details), condition.scheme, condition.provider_code))
                self.assertTrue(condition.label)

    def test_vocabularies_are_closed(self):
        self.assertEqual(set(conditions.CATEGORIES), set(conditions.PRECEDENCE))
        self.assertEqual(len(conditions.CATEGORIES), len(set(conditions.PRECEDENCE)))
        for table in (conditions.WMO, conditions.VISUAL_CROSSING):
            for category, details, label in table.values():
                self.assertIn(category, conditions.CATEGORIES)
                self.assertTrue(all(detail.islower() and " " not in detail for detail in details))


class CombinationTests(unittest.TestCase):
    def test_multi_id_takes_the_highest_category_and_keeps_the_rest_as_details(self):
        storm_hail = from_visualcrossing("type_37, type_40")
        self.assertEqual(("thunderstorm", ["hail"], "Thunderstorm", "type_37, type_40"),
                         (storm_hail.category, list(storm_hail.details), storm_hail.label, storm_hail.provider_code))
        self.assertEqual("thunderstorm", from_visualcrossing("type_40, type_37").category)
        self.assertEqual(["hail"], list(from_visualcrossing("type_40, type_37").details))
        rain_snow = from_visualcrossing("type_21, type_31")
        self.assertEqual(("snow", ["rain"]), (rain_snow.category, list(rain_snow.details)))
        cloudy_rain = from_visualcrossing("type_42, type_26")
        self.assertEqual(("rain", ["partly_cloudy", "light"]), (cloudy_rain.category, list(cloudy_rain.details)))
        self.assertEqual("thunderstorm", from_visualcrossing("type_43, type_8, type_14, type_37").category)
        self.assertEqual(["clear", "fog", "freezing_rain", "light"],
                         list(from_visualcrossing("type_43, type_8, type_14, type_37").details))
        self.assertEqual(("thunderstorm", ["hail", "heavy"]), (from_wmo(99).category, list(from_wmo(99).details)))

    def test_bare_numbers_and_whitespace_are_accepted(self):
        self.assertEqual("thunderstorm", from_visualcrossing("37,40").category)
        self.assertEqual("clear", from_visualcrossing("  type_43 ").category)
        self.assertEqual("  type_43 ", from_visualcrossing("  type_43 ").provider_code)
        self.assertEqual("partly_cloudy", from_wmo(2.0).category)


class UnknownTests(unittest.TestCase):
    def test_unlisted_codes_keep_the_raw_code_and_no_label(self):
        for code, raw in ((42, "42"), (100, "100"), (-1, "-1"), (2.5, "2.5"), (None, None), (True, "True"), ("3", "3")):
            with self.subTest(code=code):
                condition = from_wmo(code)
                self.assertEqual(("unknown", (), None, "wmo", raw),
                                 (condition.category, condition.details, condition.label, condition.scheme,
                                  condition.provider_code))
        for value, raw in (("type_99", "type_99"), ("", ""), ("   ", "   "), (None, None), (37, "37"), ("storm", "storm")):
            with self.subTest(value=value):
                condition = from_visualcrossing(value)
                self.assertEqual(("unknown", (), None, "visualcrossing_type", raw),
                                 (condition.category, condition.details, condition.label, condition.scheme,
                                  condition.provider_code))
        mixed = from_visualcrossing("type_99, type_21")
        self.assertEqual(("rain", "type_99, type_21"), (mixed.category, mixed.provider_code))

    def test_raw_provenance_is_separate_from_derived_fields(self):
        condition = from_wmo(61, provider_description="Slight rain (provider text)")
        self.assertEqual(["category", "details", "label", "scheme", "provider_code", "provider_description"],
                         list(condition.as_dict()))
        self.assertEqual({"category": "rain", "details": ["light"], "label": "Slight rain", "scheme": "wmo",
                          "provider_code": "61", "provider_description": "Slight rain (provider text)"},
                         condition.as_dict())
        self.assertIsNone(from_wmo(61).provider_description)
        self.assertEqual({"category": "unknown", "details": [], "label": None, "scheme": None,
                          "provider_code": None, "provider_description": None}, conditions.UNKNOWN.as_dict())


if __name__ == "__main__":
    unittest.main()
