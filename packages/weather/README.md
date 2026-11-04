# Weather component

Audience: agents following the [weather skill](../../skills/weather/SKILL.md) who
need the exact public contract (sections "Commands" through "Terms and
attribution"), and maintainers of `packages.weather` ("Architecture" onward).

`bin/weather` returns one local day of hourly weather, modeled air quality and
current official alerts for a point, in one versioned JSON document whose shape,
vocabularies, units and exit codes do not depend on which backend answered. This
file is the single owner of that contract and of every provider detail; the skill
links here instead of restating it.

## Commands

```bash
bin/weather search QUERY [--country XX]
bin/weather get --latitude N --longitude N --timezone IANA --date YYYY-MM-DD|today|tomorrow \
    [--units metric|imperial] [--country XX] [--deadline SECONDS]
bin/weather --help
```

The launcher runs `uv run --frozen` from the repository root and needs `uv`; without
it, it prints a one-line message on stderr and exits 2. Every command writes exactly
one JSON line to stdout and nothing to stderr in ordinary operation; `--help` prints
usage and exits 0. There are no API keys, logins, caches or retries.

Input validation happens before any network activity and rejects a request with
`{"schema_version": "weather.v1", "status": "invalid_input", "message": "..."}` and
exit code 2 (both commands use that document):

| Input | Accepted values |
| --- | --- |
| `QUERY` | place name or postal code, 2 to 200 characters |
| `--latitude`, `--longitude` | -90..90, -180..180 |
| `--timezone` | a name the IANA time-zone database knows, such as `America/New_York`; use the chosen search candidate's `timezone` |
| `--date` | `today`, `tomorrow`, or `YYYY-MM-DD`, resolved in `--timezone`; supported from 1940-01-01 through local today + 15 days |
| `--units` | `metric` (default) or `imperial` |
| `--country` | two-letter ISO 3166-1 code; take it from the candidate's `country_code`. Optional, but without it alerts can never report an official all-clear |
| `--deadline` | 1 to 15 seconds, default 4; `get` only |

Exit codes:

| Command | 0 | 1 | 2 |
| --- | --- | --- | --- |
| `get` | weather section `ok` or `partial` | weather section `unavailable`; the document is still complete and air quality and alerts may be usable | invalid input, no request made |
| `search` | `ok` or `no_results` | `unavailable` | invalid input |

Air-quality and alert outcomes never change the exit code: consumers read section
statuses. Read stdout whatever the exit code.

## Search document (`weather.search.v1`)

```json
{"schema_version": "weather.search.v1", "status": "ok",
 "query": {"text": "02139", "country": "US"},
 "candidates": [{"id": 4931972, "name": "Cambridge", "admin1": "Massachusetts", "admin2": "Middlesex",
   "country": "United States", "country_code": "US", "latitude": 42.3751, "longitude": -71.10561,
   "elevation_m": 5.0, "timezone": "America/New_York", "feature_code": "PPL",
   "population": 110402, "postcodes": ["02138", "02139", "02140", "02141", "02142", "02238"]}],
 "retrieved_at": "2026-11-04T08:32:06Z",
 "attribution": "Location search by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0; place data from GeoNames (https://www.geonames.org/)"}
```

- `status` is `ok` (one to ten candidates in provider order, never auto-selected),
  `no_results` (`candidates: []`), or `unavailable`. The unavailable document adds
  `reason` (vocabulary below) and has `candidates: []`, `retrieved_at: null`,
  `attribution: null`; `ok` and `no_results` documents carry no `reason` key.
- Every candidate has all thirteen keys. `id`, `admin1`, `admin2`, `country`,
  `country_code`, `elevation_m`, `feature_code` and `population` may be null;
  `postcodes` is `[]` when none are listed. `feature_code` is a GeoNames code
  (`PPLA2` is a second-level administrative seat, `PPL` a populated place).
- `--country` narrows the search; `02139` with `--country US` returned one candidate,
  while `Cambridge` alone returned ten starting with Cambridge, England.
- Search runs through the same bounded coordinator with a fixed 4 s deadline.

## Weather document (`weather.v1`)

Abridged real output for Cambridge, MA, tomorrow, imperial (one hourly row per
section shown; every key is present in every document, and null means "not
available", never zero):

```json
{"schema_version": "weather.v1", "status": "ok",
 "request": {"latitude": 42.3751, "longitude": -71.1056, "timezone": "America/New_York", "country": "US", "units": "imperial"},
 "day": {"local_date": "2026-11-05", "relation": "future", "start": "2026-11-05T00:00:00-05:00",
         "end": "2026-11-06T00:00:00-05:00", "expected_hours": 24},
 "units": {"temperature": "°F", "wind_speed": "mph", "precipitation": "in", "snowfall": "in", "snow_depth": "in",
           "visibility": "mi", "percent_fields": "%", "wind_direction": "degrees", "pollutants": "µg/m³", "us_aqi": "index"},
 "weather": {
   "status": "ok", "reason": null,
   "source": {"provider": "open-meteo", "product": "forecast", "data_kind": "forecast",
              "retrieved_at": "2026-11-04T08:32:12Z", "issued_at": null, "issued_at_reason": "provider_does_not_report",
              "spatial": {"basis": "model_grid_cell", "latitude": 42.372787, "longitude": -71.09674, "elevation_m": 12.0}},
   "semantics": {"precipitation": {"meaning": "liquid_equivalent_total", "interval": "preceding_hour"},
                 "snowfall": {"meaning": "new_snow_depth", "interval": "preceding_hour"},
                 "precipitation_probability": {"threshold": ">0.1 mm", "interval": "preceding_hour", "basis": "ensemble"},
                 "wind_gust": {"meaning": "maximum", "interval": "preceding_hour"}},
   "summary": {"temperature_min": 53.1, "temperature_max": 73.0, "precipitation_probability_max": 22,
               "precipitation_total": {"value": 0.0, "start": "2026-11-05T00:00:00-05:00", "end": "2026-11-06T00:00:00-05:00",
                                       "covers_full_local_day": true, "basis": "sum_of_intervals", "missing_intervals": 0},
               "snowfall_total": {"value": 0.0, "start": "2026-11-05T00:00:00-05:00", "end": "2026-11-06T00:00:00-05:00",
                                  "covers_full_local_day": true, "basis": "sum_of_intervals", "missing_intervals": 0}},
   "hourly": [{"time": "2026-11-05T14:00:00-05:00", "time_unix": 1793905200, "data_kind": "forecast", "provider_kind": null,
               "interval": {"start": "2026-11-05T13:00:00-05:00", "end": "2026-11-05T14:00:00-05:00"},
               "condition": {"category": "overcast", "details": [], "label": "Overcast", "scheme": "wmo",
                             "provider_code": "3", "provider_description": null},
               "temperature": 72.9, "apparent_temperature": 70.9, "relative_humidity": 65, "dew_point": 60.4, "cloud_cover": 100,
               "precipitation_probability": 22, "precipitation": 0.0, "rain": 0.0, "snowfall": 0.0, "snow_depth": 0.0,
               "visibility": 15.7, "wind_speed": 13.2, "wind_gust": 24.2, "wind_direction": 220, "uv_index": 1.4}],
   "field_availability": {},
   "attempts": [{"provider": "open-meteo", "outcome": "selected", "elapsed_ms": 386, "reason": null},
                {"provider": "visual-crossing", "outcome": "not_started", "elapsed_ms": null, "reason": null}],
   "attribution": "Weather data by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0"},
 "air_quality": {
   "status": "ok", "reason": null,
   "source": {"provider": "open-meteo", "product": "air-quality", "data_kind": "modeled", "retrieved_at": "2026-11-04T08:32:13Z",
              "issued_at": null, "issued_at_reason": "provider_does_not_report",
              "spatial": {"basis": "model_grid_cell", "latitude": 42.40001, "longitude": -71.1, "elevation_m": null}},
   "scale": {"id": "us_aqi", "basis": "modeled_concentrations", "not_airnow": true, "can_exceed_500": true,
             "averaging": "pollutant-specific trailing windows"},
   "summary": {"us_aqi_max": 58, "category_at_max": "moderate"},
   "hourly": [{"time": "2026-11-05T14:00:00-05:00", "time_unix": 1793905200, "us_aqi": 51, "category": "moderate", "pm2_5": 12.1,
               "pm10": 18.4, "ozone": 82.0, "nitrogen_dioxide": 6.5, "sulphur_dioxide": 0.8, "carbon_monoxide": 140.0}],
   "field_availability": {},
   "attempts": [{"provider": "open-meteo", "outcome": "selected", "elapsed_ms": 715, "reason": null}],
   "attribution": "Air quality by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0, using CAMS (Copernicus Atmosphere Monitoring Service) data"},
 "alerts": {
   "status": "none_active", "reason": null, "as_of": "2026-11-04T08:32:12Z",
   "coverage": {"authority": "official", "provider": "nws", "basis": "country_and_point"},
   "source": {"provider": "nws", "product": "alerts-active", "retrieved_at": "2026-11-04T08:32:12Z", "issued_at": "2026-11-04T08:30:00+00:00"},
   "items": [],
   "attempts": [{"provider": "nws", "outcome": "selected", "elapsed_ms": 248, "reason": null},
                {"provider": "visual-crossing", "outcome": "not_started", "elapsed_ms": null, "reason": null}],
   "attribution": "National Weather Service (api.weather.gov); no endorsement implied"}}
```

### Statuses and reasons

| Field | Values |
| --- | --- |
| top `status` | `ok`, `partial`, `failed`, `invalid_input` |
| `weather.status`, `air_quality.status` | `ok`, `partial`, `unavailable` |
| `alerts.status` | `active`, `none_active`, `none_reported`, `not_applicable`, `unavailable` |
| `reason` (any section) | `provider_timeout`, `deadline_exceeded`, `rate_limited`, `provider_error`, `invalid_payload`, `unclassifiable_rows`, `no_data_for_date`, `beyond_provider_horizon`, `before_dataset_start`, `out_of_coverage`, `past_date` |
| `attempts[].outcome` | `selected`, `usable_not_selected`, `failed` (only this carries `reason`), `pending_at_deadline`, `not_started` |

- `ok` for weather or air quality: every expected row is present and every field the
  selected product supports for this date is non-null in every row. `partial`: the
  section is usable, but a row is missing or a supported field has a
  `provider_horizon`, `provider_null`, `unit_mismatch` or `invalid_value` hole.
  Structural absences (`not_in_dataset`, `not_applicable_past`) and a fractional-zone
  `covers_full_local_day: false` do not make a section partial. `unavailable` keeps
  every key: `source`, `semantics`/`scale`, `summary` and `attribution` are null,
  `hourly` is `[]`, `field_availability` is `{}`, `reason` is set.
- Top `status` is `failed` when weather is `unavailable`; `ok` when weather is `ok`,
  air quality is `ok` or unavailable only because the date is outside its range
  (`before_dataset_start`, `beyond_provider_horizon`), and alerts is not
  `unavailable`; otherwise `partial`. A past day with no air-quality data
  (`no_data_for_date`) therefore gives top `partial` with a complete weather
  section; read section statuses, not the top status alone.
- Reasons: `provider_timeout` (the chain's first source was still pending at the
  cutoff), `deadline_exceeded` (only a later-started source was pending),
  `rate_limited` (HTTP 429, not retried), `provider_error` (other HTTP or transport
  failure, an adapter fault, or a chain with no source at all), `invalid_payload`
  (unparseable or malformed body, over the 2 MiB cap, more than 96 rows, bad
  timestamps, wrong unit on the key column), `unclassifiable_rows` (a fallback row
  whose kind cannot be established), `no_data_for_date` (valid body, no usable value
  in the day), `beyond_provider_horizon` and `before_dataset_start` (date outside the
  source's range; for air quality no request is made and the attempt row still
  records the decision), `out_of_coverage` (the official alert source states the
  point is outside its bounds; only ever reported by that source), `past_date`
  (alerts for a past day).
- `attempts` lists every source in the section's priority chain. `elapsed_ms` runs
  from the attempt's start to its publication, or to the section's finalization for
  `pending_at_deadline`, and is null for `not_started`. `pending_at_deadline` means
  the attempt had not published when the section finalized, which can be earlier
  than the global deadline when a higher-priority source was selected; it does not by
  itself say the provider was slow. A source that is not eligible for the requested
  day is simply absent from the chain.

### Weather section

- `source`: `provider`, `product` (the provider endpoint), `data_kind`,
  `retrieved_at` (UTC, `Z`), `issued_at` (null for every current provider, with
  `issued_at_reason: "provider_does_not_report"`), and `spatial` (`basis` is
  `model_grid_cell`, `station` or `requested_point`, with the coordinates and, when
  known, `elevation_m` the provider reported).
- `data_kind` per row and section: `forecast`, `past_model_data` (short-lead model
  output for an elapsed hour), `reanalysis` (ERA5 archive), `observation` (station
  data from the fallback). Today splits at `retrieved_at`: an elapsed hour is never
  labelled `forecast`. A section whose rows differ in kind reports `mixed`;
  `provider_kind` keeps the provider's own label (null for Open-Meteo, `obs` or
  `fcst` for Visual Crossing).
- `semantics` states what the accumulation fields mean and over which interval.
  `precipitation` is a liquid-equivalent total (rain plus melted snow); `snowfall`
  is new snow depth, never converted to or from liquid; `snow_depth` is snow on the
  ground at the row instant; `rain` is liquid rain only (Open-Meteo rain plus
  showers; null with `not_in_dataset` from the fallback). `precipitation_probability`
  is the chance of measurable precipitation in the interval; it is null with
  `not_applicable_past` for every hour that had already elapsed at `retrieved_at`
  and for every row of a past day.
- `hourly` rows are ordered by time and carry every key: `time` (local ISO 8601 with
  offset), `time_unix` (integer UTC epoch seconds, negative before 1970),
  `data_kind`, `provider_kind`, `interval` (`{start, end}` of the accumulation
  interval, or null when the provider does not document one), `condition`, then
  `temperature`, `apparent_temperature`, `relative_humidity`, `dew_point`,
  `cloud_cover`, `precipitation_probability`, `precipitation`, `rain`, `snowfall`,
  `snow_depth`, `visibility`, `wind_speed`, `wind_gust`, `wind_direction`, `uv_index`.
- `condition`: `category` is one of `clear`, `partly_cloudy`, `overcast`, `fog`,
  `haze_smoke_dust`, `drizzle`, `rain`, `freezing_rain`, `rain_snow_mix`, `snow`,
  `hail`, `thunderstorm`, `unknown`; `details` adds secondary facts such as `light`,
  `heavy`, `showers`, `freezing`, `hail`; `label` is this tool's text for the code;
  `scheme` (`wmo` or `visualcrossing_type`) and `provider_code` are the provider's raw
  code, and `provider_description` is provider text (null for both current
  providers). Unlisted codes map to `unknown` with the raw code kept and no label.
- `summary`: `temperature_min`, `temperature_max`, `precipitation_probability_max`
  (null when every row is null), and `precipitation_total` and `snowfall_total` as
  `{value, start, end, covers_full_local_day, basis, missing_intervals}`. With
  `basis: "sum_of_intervals"` the value sums the intervals whose end lies in
  `(day.start, day.end]`, `missing_intervals` counts the day's intervals without a
  value, and `value` is null, never 0, when no interval is present. With
  `basis: "provider_daily_value"` the value is the provider's own day total,
  `missing_intervals` is null and `covers_full_local_day` is true whenever the value
  is present.
- `field_availability` maps a field to its holes: `{"visibility": {"not_in_dataset":
  "all_rows"}, "precipitation_probability": {"not_applicable_past":
  ["2026-11-04T00:00:00+00:00", "..."]}}`. Causes: `not_in_dataset` (the product has
  no such column), `not_applicable_past`, `provider_horizon` (nulls after the model's
  last valid row on a future day), `provider_null`, `unit_mismatch`, `invalid_value`.

### Air-quality section

- `source.data_kind` is always `modeled`; `scale` states that `us_aqi` is computed
  from modeled pollutant concentrations on a model grid, is not AirNow or any
  monitoring-station reading, uses pollutant-specific trailing windows, and may
  exceed 500. Present it as a modeled estimate.
- Rows: `time`, `time_unix`, `us_aqi` (integer), `category`, `pm2_5`, `pm10`,
  `ozone`, `nitrogen_dioxide`, `sulphur_dioxide`, `carbon_monoxide` (µg/m³ in both
  unit systems). `category`: `good` (0-50), `moderate` (51-100),
  `unhealthy_for_sensitive_groups` (101-150), `unhealthy` (151-200),
  `very_unhealthy` (201-300), `hazardous` (above 300, including above 500); null
  when `us_aqi` is null. `summary` gives `us_aqi_max` and `category_at_max`.

### Alerts section

Alerts are the messages active at `as_of` (the run time, UTC) for the point. They
are never a forecast of alerts for the requested day; for a past day they are not
retrieved at all.

| `status` | Meaning | `coverage` |
| --- | --- | --- |
| `active` | one or more items from the selected source | `official`/`nws`/`country_and_point` when `--country` is in the NWS authority set, `official`/`nws`/`null` for an NWS hit without a verified country, `secondary_unverified`/`visual-crossing`/`provider_relay` for relayed items |
| `none_active` | the official source answered for the point and listed nothing, and `--country` is one of US, PR, VI, GU, AS, MP. The only all-clear | `official`/`nws`/`country_and_point` |
| `none_reported` | the selected relay listed nothing; its coverage of the point is unverified, so this is not an all-clear | `secondary_unverified`/`visual-crossing`/`provider_relay` |
| `not_applicable` | past day; no request; `reason: "past_date"` | `none`/`null`/`not_requested` |
| `unavailable` | no usable answer; `reason` set | `none`/`null`/`null` |

- `source` is `{provider, product, retrieved_at, issued_at}` (`issued_at` is the
  official feed's own update time, null for the relay) or null.
- Every item has the same 20 keys: `id`, `event`, `headline`, `description`,
  `instruction`, `issuer`, `severity`, `urgency`, `certainty`, `message_type`,
  `language`, `link`, `sent`, `effective`, `onset`, `expires`, `ends`,
  `in_effect_now`, `overlaps_requested_day`, `unavailable_fields`. Text is the
  provider's verbatim; times are ISO 8601 with offset. `link` is display data and is
  never fetched by the tool. `unavailable_fields` names each null field's cause
  (`provider_field_absent`, `provider_null`, `invalid_value`); relayed items always
  lack `instruction`, `issuer`, `severity`, `urgency`, `certainty`, `message_type`,
  `sent`, `effective` and `expires`.
- `in_effect_now` is whether the event span `[onset ?? effective ?? sent,
  ends ?? expires]` contains `as_of`; `overlaps_requested_day` is whether it
  intersects the requested day. Both are null when a bound is unknown or the span is
  contradictory (then `unavailable_fields.validity` is `contradictory`). No item is
  dropped by these rules, and relayed items may be non-hazard notices (an
  all-clear bulletin is still an item): no severity is inferred from text.

Real item from a point under an active Flood Warning (description and instruction
truncated here only):

```json
{"id": "urn:oid:2.49.0.1.840.0.5d85157e31b2a346278853019f45bc39313ce904.001.1", "event": "Flood Warning",
 "headline": "Flood Warning issued November 4 at 12:03AM MST until November 4 at 5:45AM MST by NWS Tucson AZ",
 "description": "* WHAT...Small stream flooding caused by excessive rainfall ...", "instruction": "Turn around, don't drown ...",
 "issuer": "NWS Tucson AZ", "severity": "Severe", "urgency": "Expected", "certainty": "Likely", "message_type": "Update",
 "language": "en-US", "link": "https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.5d85157e31b2a346278853019f45bc39313ce904.001.1",
 "sent": "2026-11-04T00:03:00-07:00", "effective": "2026-11-04T00:03:00-07:00", "onset": "2026-11-04T00:03:00-07:00",
 "expires": "2026-11-04T05:45:00-07:00", "ends": "2026-11-04T05:45:00-07:00",
 "in_effect_now": true, "overlaps_requested_day": true, "unavailable_fields": {}}
```

### Units and rounding

Values are converted once, at output, from canonical metric values; summaries are
computed before rounding.

| Field group | metric | imperial | Rounding |
| --- | --- | --- | --- |
| temperature, apparent temperature, dew point | °C | °F | 1 decimal |
| wind speed, gust | km/h | mph | 1 decimal |
| precipitation, rain | mm | in | 1 decimal metric, 2 imperial |
| snowfall, snow depth | cm | in | 1 decimal metric, 2 imperial |
| visibility | km | mi | 1 decimal |
| relative humidity, cloud cover, precipitation probability | % | % | integer |
| wind direction | degrees (from) | degrees | integer |
| uv index | index | index | 1 decimal |
| pollutants | µg/m³ | µg/m³ | 1 decimal |
| us_aqi | index | index | integer |

The `units` block repeats the labels in force for the document.

### Time and intervals

- The day is `[day.start, day.end)` between two local midnights under IANA rules;
  `relation` is `past`, `today` or `future` relative to local today in that zone, and
  `expected_hours` is the number of whole UTC hours in the day (23, 24 or 25).
- Row instants are exact model times, never rounded labels: in half-hour and
  quarter-hour zones Open-Meteo rows fall at local `:30` or `:45` (Kolkata
  `00:30+05:30`, Kathmandu `00:45+05:45`). Fallback rows keep the provider's
  epochs, whose alignment in such zones is unverified.
- Open-Meteo rows carry `interval = [time - 1 h, time]`, shown as is: the `00:00`
  row's precipitation belongs to the previous local day, and the day's totals sum
  the intervals ending in `(day.start, day.end]`. In integer-offset zones that is
  exactly the local day and `covers_full_local_day` is true when nothing is missing;
  in fractional zones the covered span is shifted by less than an hour, so
  `covers_full_local_day` is false with `missing_intervals: 0`.
- Visual Crossing does not document its hourly accumulation interval: its rows have
  `interval: null`, `semantics` says `provider_unspecified`, and totals are the
  provider's daily values.

## Sources, coverage and selection

Weather, air quality and alerts are independent sections, each with its own
priority chain. Within a chain, selection is by priority among usable results
published before the cutoff, never by arrival order; a usable but partial primary
beats a complete fallback, and fields are never merged across providers.

### Weather (by requested local date)

| Local date | Primary (`source.provider` / `product` / `data_kind`) | Fallback |
| --- | --- | --- |
| before 1940-01-01 | rejected as invalid input | |
| 1940-01-01 .. 2021-12-31 | Open-Meteo `archive` (ERA5), `reanalysis`; no `visibility`, `uv_index` or probability (`not_in_dataset`) | Visual Crossing `timeline`, `observation` |
| 2022-01-01 .. today - 91 | Open-Meteo `historical-forecast`, `past_model_data` | Visual Crossing, `observation` |
| today - 90 .. yesterday | Open-Meteo `forecast`, `past_model_data` | Visual Crossing, `observation` |
| today | Open-Meteo `forecast`, `mixed` | Visual Crossing, `observation` and model rows |
| today + 1 .. today + 7 | Open-Meteo `forecast`, `forecast` | Visual Crossing, `forecast` |
| today + 8 .. today + 15 | Open-Meteo `forecast`, `forecast`; no fallback in the chain | none |
| after today + 15 | rejected as invalid input | |

- The archive starts at 1940-01-01T00:00 UTC, so the first supported local day in a
  positive-offset zone is truthfully `partial` (Tokyo: 15 rows from `09:00+09:00`).
  The forecast host ends at UTC today + 15, so the last supported day west of UTC
  may be `partial`. Rows the provider does not serve are not invented.
- Visual Crossing is used anonymously, only when Open-Meteo has failed or stalled,
  and only through today + 7: later first-day requests carried a spurious midnight
  precipitation amount in testing. Its rows are usable only when every in-window
  row carries an epoch and an `obs`/`fcst` source; the provider sometimes returns a
  compact shape without them, which is rejected as `unclassifiable_rows` rather than
  guessed. Its `rain` is null (`not_in_dataset`) and its probability is null for
  observed rows.

### Air quality

Open-Meteo `air-quality` only, modeled from CAMS (Copernicus Atmosphere Monitoring
Service) data on an approximately 11 km European and 45 km global grid. A request
is made only for 2013-01-01 through local today + 6; outside that range the section
is `unavailable` with `before_dataset_start` or `beyond_provider_horizon` and no
request. Inside it, a day with no index values is `no_data_for_date` (past or
today) or `beyond_provider_horizon` (future); in testing, days beyond about today +
4 and years before 2022 at the tested points were empty. A null tail on a future
day gives `partial` with `provider_horizon` holes. No other index is requested or
rescaled.

### Alerts

The official source is the National Weather Service point query, authoritative for
`--country` in US, PR, VI, GU, AS, MP. Visual Crossing relays alerts it collects
from official issuers worldwide, with looser area matching and no issuer, severity
or coverage statement.

| `--country` | Chain | Outcomes |
| --- | --- | --- |
| in the authority set | NWS, then Visual Crossing | items: `active`; empty: `none_active`; NWS out of bounds, timeout or error: the relay answers (`active` or `none_reported`) |
| not given | NWS, then Visual Crossing | NWS items: `active`; an empty NWS answer is usable but never selected (`usable_not_selected`), because the country is unverified; the relay then answers |
| outside the set | Visual Crossing only | `active` or `none_reported`; NWS is not asked |

A past day is `not_applicable` before any request. The NWS adapter reports
`out_of_coverage` only for the documented "out of bounds" problem response; any
other failure is a transport reason. The relay's empty list is `none_reported`,
never an all-clear, and a relayed item is kept even when its text is an all-clear
notice. Observed: London without a country gave NWS `out_of_coverage` then relay
`none_reported`; Kathmandu with `NP` asked the relay only.

## Deadline and failure behaviour

- `--deadline` (default 4 s, 1 to 15) bounds the whole `get` from the first request
  to the printed document. The three sections start at once, each attempt in its own
  thread with its own HTTP client whose timeouts equal the remaining budget; the
  cutoff is 0.2 s before the deadline, reserved for serialization. A weather
  fallback starts when the primary fails or publishes an ineligible body, or at
  62.5 % of the deadline while the primary is still pending; the primary keeps running
  and still wins if it publishes a usable body before the cutoff. At most one
  Visual Crossing request is in flight per process and at most two per `get`.
- No retries, no caches, no redirects. Responses are read as a bounded stream (2 MiB
  cap) from fixed hosts only (`*.open-meteo.com`, `api.weather.gov`,
  `weather.visualcrossing.com`) with the application identity
  `personal-assistant-weather/0.1 (local assistant tool)`.
- Claimed: the process exits within the deadline plus a small scheduling margin after
  startup, when stdout is being read, even with a blocked DNS lookup, TLS handshake
  or stalled read (measured in `tests/test_deadline.py`). Not claimed: any provider
  success rate or latency percentile, the first run when `uv` must create the
  environment, or exit time when the stdout pipe is not read. The single-day live
  runs recorded during development took about 1 s wall time; that is an example,
  not a guarantee.
- One section's failure never changes another: with weather `unavailable` the
  document still carries whatever air quality and alerts produced.

## Terms and attribution

Each section carries the `attribution` text that must accompany its data when
shown to a user:

- Open-Meteo (weather, air quality, search): CC BY 4.0, non-commercial use within
  its published limits (fewer than 10,000 requests a day), link next to the data;
  air quality additionally credits CAMS; search additionally credits GeoNames.
- National Weather Service: identifying User-Agent, no endorsement implied, alert
  text presented as sent (the tool never edits it).
- Visual Crossing (anonymous, no key): attribution required, no raw redistribution;
  its alerts are "not a substitute for official government warnings" and the
  attribution says so.

## Architecture

Audience: maintainers. Module map:

| Module | Owns |
| --- | --- |
| `models.py` | vocabularies, `Query`, `ProviderResult`, `Attempt`, row and section builders, `unavailable_body`, top status and exit code |
| `timewindow.py` | local-day windows, relative dates, epoch and ISO parsing (placeable range 1939-12-31T00:00Z .. 9999-12-31T23:59:59Z), row classification, alert validity |
| `units.py` | canonical metric intake (`to_canonical` with `unit_mismatch`/`invalid_value`), output conversion and rounding, AQI categories |
| `conditions.py` | the 29 WMO codes and 43 Visual Crossing type IDs, precedence when several combine |
| `transport.py` | bounded single GET from the allow-listed hosts with typed outcomes |
| `open_meteo.py` | `search`, `weather` (host routing by date), `air_quality` |
| `nws.py` | `alerts` (point query, out-of-bounds detection, verbatim items) |
| `visual_crossing.py` | fallback `weather` (row classification) and relayed `alerts` |
| `report.py` | source chains (`default_sources`, `alert_sources`), the coordinator, pure `decide`, document assembly |
| `cli.py`, `bin/weather` | argument validation, one JSON line, exit codes, `os._exit` after flushing |

Maintenance invariants:

- Adapter signature is frozen: `fetch(client, query) -> ProviderResult`. `client` is
  the per-attempt `httpx.Client` whose timeout is the attempt's budget; adapters
  spend that budget on one request and never reset it to the query deadline.
  Adapters never raise for provider behaviour; they return `failure(reason)` with a
  reason from `models.REASONS` and an optional `detail` that never enters the
  document.
- Provider-shaped data never crosses an adapter. Bodies are built with the
  `models` builders in canonical metric units; every provider-specific fact lives in
  `source`, `condition.scheme`/`provider_code`/`provider_description` or
  `provider_kind`. Conversion and rounding happen once, in `units` at serialization.
- Adding, removing or replacing a backend changes `report.default_sources` and the
  adapter module only. Document keys, statuses, reasons, units and exit codes are
  fixed by `models`; a missing adapter costs one `failed`/`provider_error` attempt,
  an empty chain gives `unavailable`/`provider_error` with `attempts: []`, and the
  agent workflow never changes. Keep `tests/test_report.py`'s replacement-provider
  tests passing.
- Configuration never establishes a geographic fact: `out_of_coverage` and
  `none_active` come only from an official-role adapter's answer plus the query
  country. A usable but ineligible body (`usable_not_selected`) neither creates nor
  overwrites a failure reason.
- Validate only what would otherwise mislead: attempt-level rejection for ragged or
  non-monotonic payloads and a wrong unit on the key column; field-level nulls with
  a cause for everything else. Never shift accumulation values between rows, prorate
  totals, infer alert severity, follow links, or fill a field from another provider.
- Fixtures are synthetic; live captures are never tracked. Live checks stay small
  and serial.

## Verification

```bash
uv run --frozen python -m unittest discover -s packages/weather/tests -v
bin/weather --help
bin/weather search 'Cambridge' --country US
bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone America/New_York --date tomorrow --units imperial --country US
```

The suite runs on protocol fakes and needs no network; the two live commands are
spot checks of the real boundary, not acceptance evidence for provider behaviour.
