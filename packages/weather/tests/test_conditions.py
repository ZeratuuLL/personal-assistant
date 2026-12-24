"""Condition mapping: every documented code, precedence and null cells."""
import unittest

from packages.weather import conditions
from packages.weather.conditions import visualcrossing_cell, wmo_cell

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
                condition = wmo_cell(code)[0]
                self.assertEqual((category, details, "wmo", str(code), None),
                                 (condition.category, set(condition.details), condition.scheme,
                                  condition.provider_code, condition.provider_description))
                self.assertTrue(condition.label)

    def test_every_visual_crossing_type_id(self):
        self.assertEqual(set(range(1, 44)), set(VC_EXPECTED))
        self.assertEqual(set(VC_EXPECTED), set(conditions.VISUAL_CROSSING))
        for type_id, (category, details) in VC_EXPECTED.items():
            with self.subTest(type_id=type_id):
                condition = visualcrossing_cell(f"type_{type_id}")[0]
                self.assertEqual((category, details, "visualcrossing_type", f"type_{type_id}"),
                                 (condition.category, set(condition.details), condition.scheme, condition.provider_code))
                self.assertTrue(condition.label)


class CombinationTests(unittest.TestCase):
    def test_multi_id_takes_the_highest_category_and_keeps_the_rest_as_details(self):
        storm_hail = visualcrossing_cell("type_37, type_40")[0]
        self.assertEqual(("thunderstorm", ["hail"], "Thunderstorm", "type_37, type_40"),
                         (storm_hail.category, list(storm_hail.details), storm_hail.label, storm_hail.provider_code))
        self.assertEqual("thunderstorm", visualcrossing_cell("type_40, type_37")[0].category)
        self.assertEqual(["hail"], list(visualcrossing_cell("type_40, type_37")[0].details))
        rain_snow = visualcrossing_cell("type_21, type_31")[0]
        self.assertEqual(("snow", ["rain"]), (rain_snow.category, list(rain_snow.details)))
        cloudy_rain = visualcrossing_cell("type_42, type_26")[0]
        self.assertEqual(("rain", ["partly_cloudy", "light"]), (cloudy_rain.category, list(cloudy_rain.details)))
        self.assertEqual("thunderstorm", visualcrossing_cell("type_43, type_8, type_14, type_37")[0].category)
        self.assertEqual(["clear", "fog", "freezing_rain", "light"],
                         list(visualcrossing_cell("type_43, type_8, type_14, type_37")[0].details))
        self.assertEqual(("thunderstorm", ["hail", "heavy"]), (wmo_cell(99)[0].category, list(wmo_cell(99)[0].details)))


class CellTests(unittest.TestCase):
    """Intake validation: the availability cause recorded beside a condition, never an exception for a provider value."""
    def test_wmo_null_is_provider_null_with_the_scheme_claimed_and_no_code(self):
        condition, cause = wmo_cell(None)
        self.assertEqual(("provider_null", {"category": "unknown", "details": [], "label": None, "scheme": "wmo",
                                            "provider_code": None, "provider_description": None}),
                         (cause, condition.as_dict()))

    def test_visual_crossing_null_and_blank_are_provider_null_without_a_code(self):
        for value in (None, ""):
            with self.subTest(value=value):
                condition, cause = visualcrossing_cell(value)
                self.assertEqual(("provider_null", "unknown", None, "visualcrossing_type", None),
                                 (cause, condition.category, condition.label, condition.scheme, condition.provider_code))


if __name__ == "__main__":
    unittest.main()
