---
name: weather
description: Hourly weather for one local day at a chosen place (temperature, conditions, chance and amount of rain or snow, wind, visibility) plus modeled air quality and current official alerts, for any date from 1940 through 15 days ahead. Not for radar, marine or aviation products or climate normals.
---

# Weather

Every command below is the complete line to run from the repository root. It
starts with `bin/run_cli`; run it as written, with your own values, and never
run the part after `bin/run_cli` by itself. When a JSON document follows a
command, it is that command's input: in a shell, pass it on standard input
with a here-document. `bin/run_cli --list` shows the supported commands and
parameters. [The guide](../../packages/run_cli/README.md#assistant-use)
explains results, long-running jobs and diagnostics.
Read returned results directly; keep private output out of temporary files and
checkouts.

`bin/weather` owns the providers, their fallback order, deadlines, time-zone
handling and unit conversion. Submit the two commands below and read the
utility JSON in the result's `output`. Do not call weather APIs yourself,
convert units by hand or work around a provider. The exact document contract and
every provider detail are in the
[component README](../../packages/weather/README.md); this file is the workflow.

```text
bin/run_cli bin/weather search 'Cambridge' --country US
bin/run_cli bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone America/New_York \
  --date tomorrow --units imperial --country US
```

Each utility command returns one JSON document in `output`. Its `exit_code` 2
means invalid input (`message` says what to fix, nothing was requested).
For `get`, exit 1 means the weather section is `unavailable`, but the document is
complete and air quality and alerts may still be usable: always read `output`,
whatever the utility exit code, and never loop on it. One run per place and day;
a user asking for several days means several runs.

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

Within `output`, read `weather.status`, `air_quality.status` and `alerts.status`
independently; the utility document's `status` is only a roll-up (a past day with no air-quality data is
`partial` even when the weather section is complete).

**Weather** (`ok` or `partial`) has two collections. `hourly` holds point rows, one
per instant of the local day (`time` in the place's zone; some zones have rows at
`:30` or `:45`): temperature, conditions, humidity, cloud, snow on the ground,
visibility and wind at that instant. `periods` holds everything that belongs to a
span of time rather than an instant: chance of precipitation, precipitation, rain
and snowfall amounts, wind gust and UV index, each with its `interval` (`start`,
`end`) and `day_scope`. A null field is unavailable, not zero; `field_availability`
names the cause, either as `all_rows` for the whole day or per entry (point fields
by `time`, period fields by `reference_time`). Tell the user what is missing when
the section is `partial`. Facts that change the answer:

- Give amounts and chances per interval, never per instant: "0.09 in between 4 and
  5 PM", not "0.09 in at 5 PM". Take each period's span from its own `interval`
  (when it is null the bounds are unknown, see below), never from a point row; the
  point row whose `time` equals `interval.start` is the state at the start of that
  hour. The closing interval of the day has no point row at its end, so include it
  or the last hour's rain is lost: when the known periods tile a day aligned to
  whole hours it is the `23:00` to `00:00` hour ending at `day.end`; in a half-hour
  or quarter-hour zone it is the boundary straddler described next.
- `day_scope` decides what adds up. Only `within_day` periods are inside the day and
  are what the `sum_of_intervals` totals in `summary` add up (allow for rounding of
  each value). `overlaps_boundary` periods straddle midnight in a half-hour or
  quarter-hour zone: report them as straddling the day boundary, do not add them to
  the day and do not assign them to either day; the total then says
  `covers_full_local_day: false` with its real `start` and `end`, so state that span
  instead of calling it the day's total. `missing_intervals` above 0 means hours
  without a value; say which.
- `provider_unspecified` periods (the fallback provider) have `interval: null`: the
  provider does not say which span each value covers. Say "around HH:MM", do not sum
  them, and do not compare them with the `provider_daily_value` totals, which are the
  provider's own day figures and carry no guarantee of matching the hourly values; a
  gap between the two is not something to explain or attribute.
- `semantics.wind_gust.meaning` and `semantics.uv_index.meaning` say what the gust
  and UV values are. `maximum` and `mean` are the interval's peak gust and mean UV.
  `provider_unspecified` means the provider does not say how the value aggregates
  over the hour: give it as the provider's figure for that period, placed by its
  `interval` or "around HH:MM", and do not call it the peak, the average or an
  instantaneous reading. The value itself is present and usable; only its statistic
  is unstated.
- `precipitation` is a liquid-equivalent total; `snowfall` is new snow depth and is
  never the same thing; `snow_depth` (a point field) is snow on the ground.
- `precipitation_probability` is null for a period that had already ended at
  `retrieved_at` and for every period of a past day. Say the hour has elapsed; never
  report it as 0 %. A period still in progress keeps its chance even when the point
  row at its start is already `past_model_data`.
- `data_kind` says what the numbers are: `forecast`, `past_model_data` (model output
  for an instant or hour that has passed), `reanalysis` (historical model archive) or
  `observation` (station data). A past day is model or reanalysis data unless an
  entry says `observation`; do not call model data "recorded" or "observed".
- `condition.label` is ready-made text; `condition.details` adds light, heavy,
  showers, freezing and similar qualifiers. `category: unknown` with a `label` is a
  real but unclassified report (a sky trend, squalls): use the label. When `label`
  is null, read `field_availability.condition` like any other field's entry: a cause
  marked `all_rows` means no condition for the whole day, and a cause listing that
  row's `time` means none for that hour; in both cases say the condition is
  unavailable (`provider_code` is then null, or a raw value the tool could not read
  or verify). Only when neither applies and `provider_code` is non-null did the
  provider send a code the tool does not classify: the row still counts as complete,
  and the answer says the sky condition is unclassified for that hour. Never derive
  weather from `provider_code`, from `unknown` alone or from the other fields.

**Air quality**: `us_aqi` is a whole number and `category` always matches it (an
index of 51 is `moderate`, never `good`); the summary's maximum follows the same
rule. Both are a modeled estimate from a model grid, not a monitoring station and
not AirNow; say "modeled" and give the category in words
(`unhealthy_for_sensitive_groups` is "unhealthy for sensitive groups"). When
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
- `none_active`: an official no-active-alerts answer for this point right now (only
  possible with `--country` in the official source's area); it is not a statement
  about the requested day.
- `none_reported`: "no alerts reported by `coverage.provider`", with the caveat that
  its coverage of this place is unverified. This is never an all-clear.
- `not_applicable`: past day; alerts were not retrieved.
- `unavailable`: say that alerts could not be retrieved (`reason`); do not say there
  are none.

## Answer

Give the hours the user cares about. For a multi-hour window, include individual
hourly temperatures across it, each with its local time and unit. Give amounts
and chances per interval, totals with the spans they cover, the air-quality
category, and the alert status in the words above. Name the kind of data (forecast,
model data for elapsed hours, reanalysis, observation) and the date and zone it
applies to.

Describe the place the data is for only with that section's `source.spatial`:
its `basis` (`model_grid_cell`, `station` or `requested_point`), coordinates and
elevation, as given. The result states no grid size, resolution or accuracy, so
give none, and do not work one out from the gap between the requested and the
returned coordinates.

Include each used section's `attribution` text; the providers' terms
require it. One run is a sample of what the providers answered at `retrieved_at`,
not a reliability claim. When a section is `unavailable`, report that it could not
be retrieved and why (`reason`) and still give the sections that did come back; do
not rerun the command or change `--deadline` to recover. The tool owns waiting and
fallback; `--deadline` is only for a user who explicitly asks to wait longer for an
answer.
