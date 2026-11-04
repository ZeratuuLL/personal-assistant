"""Provider-independent weather for one local day: ``weather.v1`` contract primitives.

Module map: ``models`` (vocabularies, Query/DayWindow/ProviderResult/Attempt, section
skeletons), ``timewindow`` (local days, relative dates, row classification), ``units``
(canonical metric intake, output conversion and rounding), ``conditions`` (WMO and
Visual Crossing condition mapping), ``transport`` (bounded fixed-host JSON fetch).
Provider adapters and the coordinator build on these without redefining them.
"""
