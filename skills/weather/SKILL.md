---
name: weather
description: Hourly weather for one local day at a chosen place (temperature, conditions, chance and amount of rain or snow, wind, visibility) plus modeled air quality and current official alerts, for any date from 1940 through 15 days ahead. Not for radar, marine or aviation products or climate normals.
---

# Weather

Run `bin/weather` from this repository's root. It owns the providers, their
fallback order, deadlines, time-zone handling and unit conversion: run the two
commands below and read the JSON they print. Do not call weather APIs yourself,
convert units by hand or work around a provider. The exact document contract and
every provider detail are in the
[component README](../../packages/weather/README.md); this file is the workflow.

```bash
bin/weather search 'Cambridge' --country US
bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone America/New_York \
  --date tomorrow --units imperial --country US
```

Each command prints exactly one JSON line. Exit 2 means invalid input (`message`
says what to fix, nothing was requested). For `get`, exit 1 means the weather section
is `unavailable`, but the document is complete and air quality and alerts may still
be usable: always read stdout, whatever the exit code, and never loop on it. One run
per place and day; a user asking for several days means several runs.

## Choose the place

1. If the user gave coordinates, use them. Otherwise run `search` with the place
   name or postal code; add `--country XX` when the country is known.
2. The candidates are never chosen for you. Pick one only when the request
   identifies it (city plus state or country, a postal code, the user's established
   home). When several candidates plausibly match (`Cambridge` returns the English
   city first and Cambridge, Massachusetts later), ask the user which one, naming
   `name`, `admin1` and `country`. Never take the first candidate because it is first.
3. From the chosen candidate pass `latitude`, `longitude`, `timezone` and
   `country_code` (as `--country`) to `get`. Without `--country` the alerts section
   can never report an official all-clear.

## Choose the day and units

- `--date` is resolved in the place's own time zone: `today`, `tomorrow`, or
  `YYYY-MM-DD`. Turn "this Friday" or "the 12th" into a date from local today in that
  zone, not the host's; across the date line, "today" there may differ from here.
- Supported dates run from 1940-01-01 through 15 days after local today; the message
  on exit 2 states the current range.
- Units default to metric. Use `--units imperial` when the user asks for Fahrenheit,
  miles or inches, or when that is their established preference. The document's
  `units` block states the labels in force; quote them in the answer.

## Read the result

Read `weather.status`, `air_quality.status` and `alerts.status` independently; the
top-level `status` is only a roll-up (a past day with no air-quality data is
`partial` even when the weather section is complete).

**Weather** (`ok` or `partial`): `hourly` has one row per hour of the local day
with `time` in the place's zone (some zones have rows at `:30` or `:45`). A null
field is unavailable, not zero; `field_availability` names the cause. Tell the user
what is missing when the section is `partial` (missing hours, or holes such as
`provider_horizon` near the end of the forecast range). Facts that change the
answer:

- `precipitation` is a liquid-equivalent total for the row's interval; `snowfall`
  is new snow depth and is never the same thing; `snow_depth` is snow on the ground.
  Totals in `summary` state the span they cover: when `covers_full_local_day` is
  false, say which span the total covers rather than calling it the day's total.
- `precipitation_probability` is null for hours that have already passed and for
  every hour of a past day. Say the hour has elapsed; never report it as 0 %.
- `data_kind` says what the numbers are: `forecast`, `past_model_data` (model output
  for an hour that has passed), `reanalysis` (historical model archive) or
  `observation` (station data). A past day is model or reanalysis data unless a row
  says `observation`; do not call model data "recorded" or "observed".
- `condition.label` is ready-made text; `condition.details` adds light, heavy,
  showers, freezing and similar qualifiers.

**Air quality**: `us_aqi` and `category` are a modeled estimate from a model grid,
not a monitoring station and not AirNow; say "modeled" and give the category in
words (`unhealthy_for_sensitive_groups` is "unhealthy for sensitive groups"). When
`unavailable`, `before_dataset_start` and `beyond_provider_horizon` mean the date is
outside the modeled range and `no_data_for_date` means the model has nothing for
that day; none of them says anything about the air.

**Alerts** describe messages in effect at `as_of` (now), not alerts for the
requested day: for a past day the status is `not_applicable` and nothing was
retrieved, and for a future day an alert may be active now without covering that
day (`overlaps_requested_day`). Report by status:

- `active`: list each item's `event`, `headline`, `onset`/`ends`, `issuer` and
  `severity` when present, and whether it is in effect now and overlaps the
  requested day. Keep the provider's wording; `link` is for the user to read. When
  `coverage.authority` is `secondary_unverified`, say the alert was relayed by that
  provider and may lack severity or issuer, and do not infer severity from the text;
  a relayed item can even be an all-clear bulletin.
- `none_active`: an official no-active-alerts answer for this point (only possible
  with `--country` in the official source's area).
- `none_reported`: "no alerts reported by `coverage.provider`", with the caveat that
  its coverage of this place is unverified. This is never an all-clear.
- `not_applicable`: past day; alerts were not retrieved.
- `unavailable`: say that alerts could not be retrieved (`reason`); do not say there
  are none.

## Answer

Give the hours the user cares about, in the stated units, with the totals and
their spans, the air-quality category, and the alert status in the words above.
Name the kind of data (forecast, model data for elapsed hours, reanalysis,
observation) and the date and zone it applies to. Include each used section's
`attribution` text; the providers' terms require it. One run is a sample of what
the providers answered at `retrieved_at`, not a reliability claim. When a section
is `unavailable`, report that it could not be retrieved and why (`reason`) and still
give the sections that did come back; do not rerun the command or change
`--deadline` to recover. The tool owns waiting and fallback; `--deadline` is only
for a user who explicitly asks to wait longer for an answer.
