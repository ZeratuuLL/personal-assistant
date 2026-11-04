"""Condition mapping: provider codes to one canonical category with provenance.

Audience: weather adapters.

A ``Condition`` separates raw provenance (``scheme``, ``provider_code``,
``provider_description``: exactly what the provider sent) from derived facts
(``category``, ``details``, ``label``: our mapping and our text). The tables cover
the 29 WMO codes Open-Meteo documents and the 43 Visual Crossing condition type
IDs. Anything else maps to ``unknown`` with the raw code retained and no label.

Intake validation (plan §4.5) lives beside the tables: ``wmo_cell`` and
``visualcrossing_cell`` return the condition together with the availability cause
the adapter records for that point (``provider_null`` or ``invalid_value``), or no
cause for a mapped, unmapped or intentionally unknown value. A condition is always a
six-key object, never null. A null ``provider_code`` always has an explained absence
(a point hole or a structural absence); the converse does not hold, and category
``unknown`` alone never implies a hole. Nothing here raises for a provider value.
"""
from dataclasses import dataclass
import math
import re

CATEGORIES = ("clear", "partly_cloudy", "overcast", "fog", "haze_smoke_dust", "drizzle", "rain",
              "freezing_rain", "rain_snow_mix", "snow", "hail", "thunderstorm", "unknown")
# Highest first when several codes combine.
PRECEDENCE = ("thunderstorm", "hail", "freezing_rain", "rain_snow_mix", "snow", "rain", "drizzle",
              "fog", "haze_smoke_dust", "overcast", "partly_cloudy", "clear", "unknown")
SCHEME_WMO = "wmo"
SCHEME_VISUAL_CROSSING = "visualcrossing_type"

# code -> (category, details, label)
WMO = {
    0: ("clear", (), "Clear sky"),
    1: ("partly_cloudy", (), "Mainly clear"),
    2: ("partly_cloudy", (), "Partly cloudy"),
    3: ("overcast", (), "Overcast"),
    45: ("fog", (), "Fog"),
    48: ("fog", ("freezing",), "Depositing rime fog"),
    51: ("drizzle", ("light",), "Light drizzle"),
    53: ("drizzle", (), "Moderate drizzle"),
    55: ("drizzle", ("heavy",), "Dense drizzle"),
    56: ("freezing_rain", ("drizzle",), "Light freezing drizzle"),
    57: ("freezing_rain", ("drizzle", "heavy"), "Dense freezing drizzle"),
    61: ("rain", ("light",), "Slight rain"),
    63: ("rain", (), "Moderate rain"),
    65: ("rain", ("heavy",), "Heavy rain"),
    66: ("freezing_rain", (), "Light freezing rain"),
    67: ("freezing_rain", ("heavy",), "Heavy freezing rain"),
    71: ("snow", ("light",), "Slight snow fall"),
    73: ("snow", (), "Moderate snow fall"),
    75: ("snow", ("heavy",), "Heavy snow fall"),
    77: ("snow", ("grains",), "Snow grains"),
    80: ("rain", ("showers", "light"), "Slight rain showers"),
    81: ("rain", ("showers",), "Moderate rain showers"),
    82: ("rain", ("showers", "heavy"), "Violent rain showers"),
    85: ("snow", ("showers",), "Slight snow showers"),
    86: ("snow", ("showers", "heavy"), "Heavy snow showers"),
    95: ("thunderstorm", (), "Thunderstorm"),
    96: ("thunderstorm", ("hail",), "Thunderstorm with slight hail"),
    97: ("thunderstorm", ("heavy",), "Heavy thunderstorm"),
    99: ("thunderstorm", ("hail", "heavy"), "Thunderstorm with heavy hail"),
}

# Visual Crossing condition type id -> (category, details, label)
VISUAL_CROSSING = {
    1: ("snow", ("blowing",), "Blowing or drifting snow"),
    2: ("drizzle", (), "Drizzle"),
    3: ("drizzle", ("heavy",), "Heavy drizzle"),
    4: ("drizzle", ("light",), "Light drizzle"),
    5: ("drizzle", ("heavy",), "Heavy drizzle or rain"),
    6: ("drizzle", ("light",), "Light drizzle or rain"),
    7: ("haze_smoke_dust", ("dust",), "Dust storm"),
    8: ("fog", (), "Fog"),
    9: ("freezing_rain", (), "Freezing drizzle or freezing rain"),
    10: ("freezing_rain", ("heavy",), "Heavy freezing drizzle or freezing rain"),
    11: ("freezing_rain", ("light",), "Light freezing drizzle or freezing rain"),
    12: ("fog", ("freezing",), "Freezing fog"),
    13: ("freezing_rain", ("heavy",), "Heavy freezing rain"),
    14: ("freezing_rain", ("light",), "Light freezing rain"),
    15: ("thunderstorm", ("funnel_cloud_tornado",), "Funnel cloud or tornado"),
    16: ("hail", ("showers",), "Hail showers"),
    17: ("hail", ("ice",), "Ice"),
    18: ("thunderstorm", ("lightning_only",), "Lightning without thunder"),
    19: ("fog", ("mist",), "Mist"),
    20: ("rain", ("vicinity",), "Precipitation in the vicinity"),
    21: ("rain", (), "Rain"),
    22: ("rain_snow_mix", ("heavy",), "Heavy rain and snow"),
    23: ("rain_snow_mix", ("light",), "Light rain and snow"),
    24: ("rain", ("showers",), "Rain showers"),
    25: ("rain", ("heavy",), "Heavy rain"),
    26: ("rain", ("light",), "Light rain"),
    27: ("unknown", ("sky_trend",), "Sky coverage decreasing"),
    28: ("unknown", ("sky_trend",), "Sky coverage increasing"),
    29: ("unknown", ("sky_trend",), "Sky unchanged"),
    30: ("haze_smoke_dust", (), "Smoke or haze"),
    31: ("snow", (), "Snow"),
    32: ("rain_snow_mix", ("showers",), "Snow and rain showers"),
    33: ("snow", ("showers",), "Snow showers"),
    34: ("snow", ("heavy",), "Heavy snow"),
    35: ("snow", ("light",), "Light snow"),
    36: ("unknown", ("squalls",), "Squalls"),
    37: ("thunderstorm", (), "Thunderstorm"),
    38: ("thunderstorm", ("no_precipitation",), "Thunderstorm without precipitation"),
    39: ("haze_smoke_dust", ("diamond_dust",), "Diamond dust"),
    40: ("hail", (), "Hail"),
    41: ("overcast", (), "Overcast"),
    42: ("partly_cloudy", (), "Partially cloudy"),
    43: ("clear", (), "Clear"),
}
_VC_TOKEN = re.compile(r"(?:type_)?([0-9]+)")
_VC_ID_DIGITS = len(str(max(VISUAL_CROSSING)))   # the longest listed ID; longer digit strings are unlisted
# Availability causes recorded for a condition cell; the vocabulary is owned by ``models.FIELD_CAUSES``.
PROVIDER_NULL, INVALID_VALUE = "provider_null", "invalid_value"


@dataclass(frozen=True)
class Condition:
    category: str
    details: tuple
    label: str | None
    scheme: str | None
    provider_code: str | None
    provider_description: str | None = None

    def as_dict(self) -> dict:
        return {"category": self.category, "details": list(self.details), "label": self.label,
                "scheme": self.scheme, "provider_code": self.provider_code,
                "provider_description": self.provider_description}


UNKNOWN = Condition("unknown", (), None, None, None)


def unknown(scheme, provider_code, provider_description=None) -> Condition:
    return Condition("unknown", (), None, scheme, provider_code, provider_description)


def raw_text(value) -> str | None:
    """A provider value as ``provider_code`` text; None stays None."""
    return None if value is None else str(value)


def _integral(value):
    """``value`` as an int when it is a finite integral number (bools excluded), else None.

    Integers are taken exactly as the JSON parser admitted them, with no float
    conversion, so a code of any length the parser accepts is looked up and kept as
    decimal text. Floats count only when finite and integral.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return None


def wmo_cell(value, provider_description=None):
    """``(Condition, cause)`` for one Open-Meteo ``weather_code`` cell under a verified ``wmo code`` label.

    Null is ``provider_null`` with no code. A bool, string, non-integral or non-finite
    number, or any other value, is ``invalid_value`` with its text kept as
    ``provider_code`` and no derived label. A finite integral code is mapped from the
    table or, when unlisted, kept as an unmapped ``unknown`` with no cause. The scheme
    is ``wmo`` throughout because the caller has verified the label.
    """
    if value is None:
        return unknown(SCHEME_WMO, None, provider_description), PROVIDER_NULL
    code = _integral(value)
    if code is None:
        return unknown(SCHEME_WMO, str(value), provider_description), INVALID_VALUE
    entry = WMO.get(code)
    if entry is None:
        return unknown(SCHEME_WMO, str(code), provider_description), None
    category, details, label = entry
    return Condition(category, details, label, SCHEME_WMO, str(code), provider_description), None


def from_wmo(code, provider_description=None) -> Condition:
    """Map one Open-Meteo WMO ``weather_code``: the condition of ``wmo_cell`` without its cause."""
    return wmo_cell(code, provider_description)[0]


def _combine(entries, scheme, provider_code, provider_description) -> Condition:
    """Highest category by precedence; details merged in order; label of the winning code."""
    if not entries:
        return unknown(scheme, provider_code, provider_description)
    winner = min(entries, key=lambda entry: PRECEDENCE.index(entry[0]))
    details = []
    for category, entry_details, _ in entries:
        # A displaced category stays visible as a secondary fact ("hail" under thunderstorm).
        extra = (category,) if category not in (winner[0], "unknown") else ()
        for detail in extra + tuple(entry_details):
            if detail not in details:
                details.append(detail)
    return Condition(winner[0], tuple(details), winner[2], scheme, provider_code, provider_description)


def _vc_entry(digits: str):
    """The table entry for one ID's digit string, or None when it is unlisted.

    Leading zeros are stripped and the length compared with the longest listed ID
    before any integer conversion, so an arbitrarily long digit string never raises.
    """
    digits = digits.lstrip("0") or "0"
    if len(digits) > _VC_ID_DIGITS:
        return None
    return VISUAL_CROSSING.get(int(digits))


def visualcrossing_cell(value, provider_description=None):
    """``(Condition, cause)`` for one Visual Crossing ``conditions`` value requested with ``lang=id``.

    Null or a blank string is ``provider_null`` with no code. A non-string, or a string
    with an empty token or any trimmed token not of the form ``type_<digits>`` or
    ``<digits>``, is ``invalid_value`` with the whole raw string kept and no label
    borrowed from valid fragments. A well-formed list keeps the full string as
    ``provider_code`` and maps its listed IDs by precedence; unlisted IDs contribute
    nothing and give no cause, so an all-unlisted list is an unmapped ``unknown``.
    """
    if value is None:
        return unknown(SCHEME_VISUAL_CROSSING, None, provider_description), PROVIDER_NULL
    if not isinstance(value, str):
        return unknown(SCHEME_VISUAL_CROSSING, str(value), provider_description), INVALID_VALUE
    if not value.strip():
        return unknown(SCHEME_VISUAL_CROSSING, None, provider_description), PROVIDER_NULL
    entries = []
    for token in value.split(","):
        match = _VC_TOKEN.fullmatch(token.strip())
        if match is None:
            return unknown(SCHEME_VISUAL_CROSSING, value, provider_description), INVALID_VALUE
        entry = _vc_entry(match.group(1))
        if entry is not None:
            entries.append(entry)
    return _combine(entries, SCHEME_VISUAL_CROSSING, value, provider_description), None


def from_visualcrossing(conditions, provider_description=None) -> Condition:
    """Map a Visual Crossing ``conditions`` value: the condition of ``visualcrossing_cell`` without its cause.

    Accepts ``"type_37, type_40"`` or bare ``"37,40"``; the full string is kept as
    ``provider_code``.
    """
    return visualcrossing_cell(conditions, provider_description)[0]
