# Weather component

Audience: agents following the [weather skill](../../skills/weather/SKILL.md) who
need the exact public contract (sections "Commands" through "Terms and
attribution"), and maintainers of `packages.weather` ("Architecture" onward).

Assistant calls use [`run_cli`](../run_cli/README.md#assistant-use). The command
inputs and JSON contract below describe the underlying utility; its document is
the execution result's `output`, and its exit code is `exit_code`.

`bin/weather` returns one local day of hourly weather, modeled air quality and
current official alerts for a point, in one versioned JSON document whose shape,
vocabularies, units and exit codes do not depend on which backend answered. Weather
comes as two collections: `hourly` point rows for instants inside the day, and
`periods` for the amounts and chances that belong to an interval of time. This file
is the single owner of that contract and of every provider detail; the skill links
here instead of restating it.

## Commands

Underlying utility synopsis (syntax only; assistant invocations use `bin/run_cli`):

```text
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

Abridged real output for Cambridge, MA, tomorrow, imperial (one point row, two
periods and one air-quality row shown; every key is present in every document, and
null means "not available", never zero):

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
              "retrieved_at": "2026-11-04T10:57:16Z", "issued_at": null, "issued_at_reason": "provider_does_not_report",
              "spatial": {"basis": "model_grid_cell", "latitude": 42.372787, "longitude": -71.09674, "elevation_m": 12.0}},
   "semantics": {"period_fields": ["precipitation_probability", "precipitation", "rain", "snowfall", "wind_gust", "uv_index"],
                 "precipitation": {"meaning": "liquid_equivalent_total", "interval": "preceding_hour"},
                 "snowfall": {"meaning": "new_snow_depth", "interval": "preceding_hour"},
                 "precipitation_probability": {"threshold": ">0.1 mm", "interval": "preceding_hour", "basis": "ensemble"},
                 "wind_gust": {"meaning": "maximum", "interval": "preceding_hour"},
                 "uv_index": {"meaning": "mean", "interval": "preceding_hour"}},
   "summary": {"temperature_min": 53.1, "temperature_max": 73.0, "precipitation_probability_max": 13,
               "precipitation_total": {"value": 0.0, "start": "2026-11-05T00:00:00-05:00", "end": "2026-11-06T00:00:00-05:00",
                                       "covers_full_local_day": true, "basis": "sum_of_intervals", "missing_intervals": 0},
               "snowfall_total": {"value": 0.0, "start": "2026-11-05T00:00:00-05:00", "end": "2026-11-06T00:00:00-05:00",
                                  "covers_full_local_day": true, "basis": "sum_of_intervals", "missing_intervals": 0}},
   "hourly": [{"time": "2026-11-05T14:00:00-05:00", "time_unix": 1793905200, "data_kind": "forecast", "provider_kind": null,
               "condition": {"category": "overcast", "details": [], "label": "Overcast", "scheme": "wmo",
                             "provider_code": "3", "provider_description": null},
               "temperature": 72.9, "apparent_temperature": 70.9, "relative_humidity": 65, "dew_point": 60.4, "cloud_cover": 100,
               "snow_depth": 0.0, "visibility": 15.7, "wind_speed": 13.2, "wind_direction": 220}],
   "periods": [{"reference_time": "2026-11-05T15:00:00-05:00", "reference_time_unix": 1793908800,
                "data_kind": "forecast", "provider_kind": null,
                "interval": {"start": "2026-11-05T14:00:00-05:00", "end": "2026-11-05T15:00:00-05:00"}, "day_scope": "within_day",
                "precipitation_probability": 10, "precipitation": 0.0, "rain": 0.0, "snowfall": 0.0, "wind_gust": 21.3, "uv_index": 0.9},
               {"reference_time": "2026-11-06T00:00:00-05:00", "reference_time_unix": 1793941200,
                "data_kind": "forecast", "provider_kind": null,
                "interval": {"start": "2026-11-05T23:00:00-05:00", "end": "2026-11-06T00:00:00-05:00"}, "day_scope": "within_day",
                "precipitation_probability": 12, "precipitation": 0.0, "rain": 0.0, "snowfall": 0.0, "wind_gust": 26.3, "uv_index": 0.0}],
   "field_availability": {},
   "attempts": [{"provider": "open-meteo", "outcome": "selected", "elapsed_ms": 572, "reason": null},
                {"provider": "visual-crossing", "outcome": "not_started", "elapsed_ms": null, "reason": null}],
   "attribution": "Weather data by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0"},
 "air_quality": {
   "status": "ok", "reason": null,
   "source": {"provider": "open-meteo", "product": "air-quality", "data_kind": "modeled", "retrieved_at": "2026-11-04T10:57:16Z",
              "issued_at": null, "issued_at_reason": "provider_does_not_report",
              "spatial": {"basis": "model_grid_cell", "latitude": 42.40001, "longitude": -71.1, "elevation_m": null}},
   "scale": {"id": "us_aqi", "basis": "modeled_concentrations", "not_airnow": true, "can_exceed_500": true,
             "averaging": "pollutant-specific trailing windows"},
   "summary": {"us_aqi_max": 53, "category_at_max": "moderate"},
   "hourly": [{"time": "2026-11-05T14:00:00-05:00", "time_unix": 1793905200, "us_aqi": 48, "category": "good", "pm2_5": 11.7,
               "pm10": 17.5, "ozone": 78.0, "nitrogen_dioxide": 7.2, "sulphur_dioxide": 0.8, "carbon_monoxide": 140.0}],
   "field_availability": {},
   "attempts": [{"provider": "open-meteo", "outcome": "selected", "elapsed_ms": 896, "reason": null}],
   "attribution": "Air quality by Open-Meteo.com (https://open-meteo.com/), CC BY 4.0, using CAMS (Copernicus Atmosphere Monitoring Service) data"},
 "alerts": {
   "status": "none_active", "reason": null, "as_of": "2026-11-04T10:57:16Z",
   "coverage": {"authority": "official", "provider": "nws", "basis": "country_and_point"},
   "source": {"provider": "nws", "product": "alerts-active", "retrieved_at": "2026-11-04T10:57:16Z", "issued_at": "2026-11-04T10:55:27+00:00"},
   "items": [],
   "attempts": [{"provider": "nws", "outcome": "selected", "elapsed_ms": 441, "reason": null},
                {"provider": "visual-crossing", "outcome": "not_started", "elapsed_ms": null, "reason": null}],
   "attribution": "National Weather Service (api.weather.gov); no endorsement implied"}}
```

The full document carried 24 point rows and 24 periods: the last period,
`23:00` to `00:00`, is the final hour of the requested day and is listed even though
no point row falls at its end.

### Statuses and reasons

| Field | Values |
| --- | --- |
| top `status` | `ok`, `partial`, `failed`, `invalid_input` |
| `weather.status`, `air_quality.status` | `ok`, `partial`, `unavailable` |
| `alerts.status` | `active`, `none_active`, `none_reported`, `not_applicable`, `unavailable` |
| `reason` (any section) | `provider_timeout`, `deadline_exceeded`, `rate_limited`, `provider_error`, `invalid_payload`, `unclassifiable_rows`, `no_data_for_date`, `beyond_provider_horizon`, `before_dataset_start`, `out_of_coverage`, `past_date` |
| `attempts[].outcome` | `selected`, `usable_not_selected`, `failed` (only this carries `reason`), `pending_at_deadline`, `not_started` |

- `ok` for weather or air quality: every expected row is present and every field the
  selected product supports for this date is non-null in every row and, for weather,
  in every period; `condition` counts by its code (a mapped or unlisted code is a
  value, a null, unreadable or unverified one is a hole, see
  [Conditions](#conditions)). `partial`: the section is usable, but a row is missing
  or a supported field, `condition` included, has a `provider_horizon`,
  `provider_null`, `unit_mismatch` or `invalid_value` hole. Weather also assesses
  period coverage on its own: with
  documented interval bounds, fewer `within_day` periods than there are whole hours
  fully inside the day makes it `partial`, so a complete point series never hides a
  missing closing period; with undocumented bounds (the fallback), fewer in-day
  periods than `expected_hours` does. Structural absences (`not_in_dataset`,
  `not_applicable_past`), listed `overlaps_boundary` periods, unknown bounds by
  themselves and a fractional-zone `covers_full_local_day: false` never make a
  section partial. `unavailable` keeps every key: `source`, `semantics`/`scale`,
  `summary` and `attribution` are null, `hourly` and `periods` are `[]`,
  `field_availability` is `{}`, `reason` is set.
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
  (a body that cannot be parsed, is malformed, exceeds the 2 MiB cap before or
  after decoding, arrives with an unsupported, stacked, truncated, trailing or
  corrupt content encoding, has more than 96 rows, bad timestamps or a wrong unit
  on the key column, or whose summary has no finite representation in the requested
  units or cannot be serialized as UTF-8 JSON; all found inside the attempt, before
  selection), `unclassifiable_rows` (a fallback row whose kind cannot be
  established), `no_data_for_date` (valid body, no usable value in the day),
  `beyond_provider_horizon` and `before_dataset_start` (date outside the source's
  range; for air quality no request is made and the attempt row still records the
  decision), `out_of_coverage` (the official alert source states the point is
  outside its bounds; only ever reported by that source), `past_date` (alerts for a
  past day).
- `attempts` lists every source in the section's priority chain. `elapsed_ms` runs
  from the attempt's start to its publication (which includes preparing the body in
  the requested units), or to the section's finalization for `pending_at_deadline`,
  and is null for `not_started`. `pending_at_deadline` means the attempt had not
  published when the section finalized: earlier than the global deadline when a
  higher-priority source was selected, or at the cutoff even if its computation had
  finished and only its publication came late. It does not by itself say the
  provider was slow. A source that is not eligible for the requested day is simply
  absent from the chain.

### Weather section

- `source`: `provider`, `product` (the provider endpoint), `data_kind`,
  `retrieved_at` (UTC, `Z`), `issued_at` (null for every current provider, with
  `issued_at_reason: "provider_does_not_report"`), and `spatial` (`basis` is
  `model_grid_cell`, `station` or `requested_point`, with the coordinates and, when
  known, `elevation_m` the provider reported).
- `data_kind` per entry and section: `forecast`, `past_model_data` (short-lead model
  output for an elapsed instant or hour), `reanalysis` (ERA5 archive), `observation`
  (station data from the fallback). A point row is classified by its `time` and a
  period by its interval `end` (its `reference_time` when the bounds are unknown)
  against `retrieved_at`, so an elapsed instant is never labelled `forecast` even
  when midnight passed between the request and the retrieval; a past day keeps the
  product's kind throughout. A point that has elapsed and the period still in
  progress at that instant are classified independently (observed today: the `05:00`
  row `past_model_data`, the `05:00`–`06:00` period `forecast` with its probability
  kept). A section whose entries differ in kind reports `mixed`; `provider_kind`
  keeps the provider's own label (null for Open-Meteo, `obs` or `fcst` for Visual
  Crossing).
- `semantics` names the six `period_fields` and states what each period field
  means and over which interval, as the selected source itself documents it.
  `precipitation` is a liquid-equivalent total (rain plus melted snow); `snowfall` is
  new snow depth, never converted to or from liquid; `rain` is liquid rain only
  (Open-Meteo rain plus showers; null with `not_in_dataset` from the fallback);
  `precipitation_probability` is the chance of measurable precipitation in the
  interval. `wind_gust.meaning` is `maximum` or `provider_unspecified` and
  `uv_index.meaning` is `mean` or `provider_unspecified` (closed vocabularies): a
  source declares a statistic only where its documentation establishes it.
  Open-Meteo documents the preceding hour's gust maximum and UV mean, so it declares
  `maximum` and `mean` with interval `preceding_hour`. Visual Crossing documents its
  hourly `uvindex` as the exposure for that hour with no statistic and its
  `windgust` as an instantaneous value whose hourly aggregation is not established,
  so it declares `provider_unspecified` for both with interval
  `provider_unspecified`. `provider_unspecified` says the aggregation is not
  established, not that the value is never a maximum or a mean: the values are
  reported as given, never averaged, rescaled, withheld or labelled instantaneous,
  and the unknown aggregation is structural uncertainty with no hole and no
  `partial` (a gust the provider omits in calm conditions is an ordinary
  `provider_null`). A replacement backend declares only what its own contract
  supports.
- `hourly` rows are ordered by time, one per provider instant with
  `day.start <= time < day.end`, and carry only point-valued fields: `time` (local ISO
  8601 with offset), `time_unix` (integer UTC epoch seconds, negative before 1970),
  `data_kind`, `provider_kind`, `condition`, then `temperature`,
  `apparent_temperature`, `relative_humidity`, `dew_point`, `cloud_cover`,
  `snow_depth` (snow on the ground at that instant), `visibility`, `wind_speed`,
  `wind_direction`. Rows never carry an interval or a period field.
- `periods` hold the six period fields, ordered by `reference_time`, with the fixed
  keys `reference_time` (the provider's own reporting instant, never a shifted
  label), `reference_time_unix`, `data_kind`, `provider_kind`, `interval`
  (`{start, end}` when the provider documents its bounds, else null), `day_scope`
  (`within_day`: the interval lies inside the day; `overlaps_boundary`: it crosses a
  day boundary; `provider_unspecified`: bounds unknown), then
  `precipitation_probability`, `precipitation`, `rain`, `snowfall`, `wind_gust`,
  `uv_index`. `precipitation_probability` is null with `not_applicable_past` for
  every period that had ended at `retrieved_at` (or, with unknown bounds, whose
  reference instant had passed), for every period of a past day, and for observed
  rows. How periods relate to rows and to the totals is in
  [Time, points and periods](#time-points-and-periods).
- `condition` is an object-valued point field, never null, with the six keys
  `category`, `details`, `label`, `scheme`, `provider_code`, `provider_description`.
  `category` is one of `clear`, `partly_cloudy`, `overcast`, `fog`,
  `haze_smoke_dust`, `drizzle`, `rain`, `freezing_rain`, `rain_snow_mix`, `snow`,
  `hail`, `thunderstorm`, `unknown`; `details` adds secondary facts such as `light`,
  `heavy`, `showers`, `freezing`, `hail`; `label` is this tool's text for the code;
  `scheme` (`wmo`, `visualcrossing_type`, or null when no scheme is verified) and
  `provider_code` are the provider's raw code, and `provider_description` is
  provider text (null for both current providers). How a code is validated, what
  `unknown` means in each case (missing, unreadable, unverified, unlisted or
  intentionally unknown) and how `field_availability` accounts for it are in
  [Conditions](#conditions).
- `summary`: `temperature_min` and `temperature_max` over the rows (null when every
  row is null); `precipitation_probability_max` over the `within_day` periods, or,
  with unknown bounds, over the periods whose `reference_time` falls inside the day
  (null when none has a value); and `precipitation_total` and `snowfall_total` as
  `{value, start, end, covers_full_local_day, basis, missing_intervals}`. With
  `basis: "sum_of_intervals"` the value sums the `within_day` periods that carry a
  value and nothing else: `start`/`end` describe the contributing span,
  `missing_intervals` counts the day's expected within-day periods without a value,
  `covers_full_local_day` is true only when the span is exactly the day, contiguous
  and nothing is missing, and `value` is null, never 0, when no period contributes.
  With `basis: "provider_daily_value"` the value is the provider's own day total:
  `start`/`end` are the day, `missing_intervals` is null, `covers_full_local_day` is
  true whenever the value is present, and no relation to the listed periods is
  claimed or guaranteed.
- `field_availability` maps a field to its holes, keyed by point `time` for point
  fields (`condition` included) and by period `reference_time` for period fields
  (closing and boundary periods included): `{"visibility": {"not_in_dataset":
  "all_rows"}, "precipitation_probability": {"not_applicable_past":
  ["2026-11-04T01:00:00-05:00", "..."]}}`. Causes: `not_in_dataset` (the returned
  dataset has no such column: it is omitted, or present with unit `undefined` and
  every value null; this describes the response, not the provider's capability),
  `not_applicable_past`, `provider_horizon` (nulls after the model's last valid row
  on a future day), `provider_null`, `unit_mismatch` (a column whose unit label is
  not the one the field requires; every cell under it, null or not, is unverified
  and never `provider_null`), `invalid_value` (a provider value that is a bool, a
  string or not a finite number, a value with no finite representation after
  conversion and rounding in the requested units, or a condition code that cannot
  be read, see [Conditions](#conditions)).

### Air-quality section

- `source.data_kind` is always `modeled`; `scale` states that `us_aqi` is computed
  from modeled pollutant concentrations on a model grid, is not AirNow or any
  monitoring-station reading, uses pollutant-specific trailing windows, and may
  exceed 500. Present it as a modeled estimate.
- Rows: `time`, `time_unix`, `us_aqi` (integer), `category`, `pm2_5`, `pm10`,
  `ozone`, `nitrogen_dioxide`, `sulphur_dioxide`, `carbon_monoxide` (µg/m³ in both
  unit systems). `us_aqi` is the provider's value rounded to the nearest whole
  number with halves upward (50.5 is 51), and `category` is derived from that
  presented integer: `good` (0-50), `moderate` (51-100),
  `unhealthy_for_sensitive_groups` (101-150), `unhealthy` (151-200),
  `very_unhealthy` (201-300), `hazardous` (above 300, including above 500, with no
  ceiling); null when `us_aqi` is null. `summary` gives `us_aqi_max` and
  `category_at_max` by the same rule, so an index and its category never disagree.
  This is the tool's presentation rule, not an EPA pollutant-rounding claim.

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

Values are converted once, from canonical metric values, when the attempt prepares
its body for the requested units; summaries are computed from unrounded values
before that step.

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
| us_aqi | index | index | integer, halves upward |

The `units` block repeats the labels in force for the document. Every value is a
finite JSON number or null: a single value that cannot be converted or rounded to a
finite number becomes an `invalid_value` hole (section `partial`), and a summary
value that cannot be rendered makes that attempt `invalid_payload`, so a fallback
can still be selected and no other section is affected.

### Time, points and periods

- The day is `[day.start, day.end)` between two local midnights under IANA rules;
  `relation` is `past`, `today` or `future` relative to local today in that zone, and
  `expected_hours` is the number of whole UTC hours in the day (23, 24 or 25).
- Point rows are exact model instants, never rounded labels: in half-hour and
  quarter-hour zones Open-Meteo rows fall at local `:30` or `:45` (Kolkata
  `00:30+05:30`, Kathmandu `00:45+05:45`). Fallback rows keep the provider's
  epochs, whose alignment in such zones is unverified.
- Open-Meteo periods are exactly `[T - 1 h, T]` for the provider's own endpoint `T`
  (`reference_time`). Every period that overlaps the day is listed, independently of
  which point rows exist: the closing period ending at `day.end` (no row falls at
  its end), a fractional zone's two boundary straddlers, and a dataset-edge period
  whose starting point is absent (1940-01-01 Tokyo lists `08:00`–`09:00` while the
  rows start at `09:00`). Periods wholly outside the day are not listed. Nothing is
  shifted, resampled, prorated or interpolated, and a missing intervening point never
  stretches a neighbouring period.
- Relating the collections: a row describes its instant; a period describes the
  hour before its `reference_time`. The row whose `time` equals a period's
  `interval.start` is the state at the start of that hour, and the row at
  `interval.end` (absent for the closing period) the state at its end. Build an
  hour-by-hour account from `periods`, attach point values by matching `time` to the
  interval bounds, and never read a period's amount as if it belonged to a single
  instant or assign it to a different hour.
- `day_scope` decides what adds up. In integer-offset zones every listed Open-Meteo
  period is `within_day` and the day's totals are the sums of the listed amounts. In
  fractional zones the periods ending at local `:30`/`:45` are `within_day` for the
  whole hours inside the day (23 in a 24-hour Kolkata day) and the two straddlers
  (`23:30` to `00:30` at each end) are `overlaps_boundary`: listed, never summed,
  never assigned to either day. The total's `start`/`end` is then `00:30` to `23:30`,
  `covers_full_local_day` is false and `missing_intervals` is 0; the boundary
  amounts stay visible in `periods`. A fractional-day subset is never described as
  the whole-day total.
- Reconciliation holds for `basis: sum_of_intervals` only: each within-day value and
  the total are rounded independently, so the sum of the listed `within_day` values
  and the total agree within `(n + 1) × ½` of the output unit's last decimal for `n`
  contributing periods (the rendered Cambridge and Kolkata samples agreed exactly).
  A difference larger than that is a defect, not provider behaviour.
- Visual Crossing (fallback) does not document its hourly accumulation interval:
  each in-window hour row yields a point and a period with the same exact instant
  (`reference_time` from the provider's epoch), `interval: null` and `day_scope:
  provider_unspecified`; `semantics` says `provider_unspecified`. Its totals are the
  provider's daily values (`basis: provider_daily_value`), which carry no guarantee
  of equalling the listed hourly amounts; the tool neither sums those periods nor
  infers their bounds, and a gap between the two is not attributed to anyone.
  `precipitation_probability_max` then covers the periods whose reference instant
  lies inside the day, under those unknown-bound semantics.

### Conditions

`condition` is derived once per point from the provider's code column: Open-Meteo's
`weather_code` (`scheme: wmo`, the 29 WMO codes its documentation lists) and Visual
Crossing's `conditions` requested as type IDs (`scheme: visualcrossing_type`, its 43
IDs). A Visual Crossing value may list several IDs: `provider_code` keeps the full
comma-separated string, the category is the highest by precedence thunderstorm >
hail > freezing_rain > rain_snow_mix > snow > rain > drizzle > fog > haze_smoke_dust >
overcast > partly_cloudy > clear > unknown, and every ID's details are merged, so
"Thunderstorm, Hail" and WMO 96/99 both become `thunderstorm` with `hail` in
`details`. Intake validates each cell instead of trusting it, and the result is
accounted like any other point field: a hole is keyed by the point's exact `time`
with the existing causes, holes make the section `partial` through the existing
rule, and a usable primary stays selected (weather exit 0, air quality and alerts
unaffected) even when every condition is missing. Nothing raises for a provider
value. The mapping adds no code-range limit of its own: the only bounds on a code are
the transport's existing body cap and its JSON parser's nesting and integer-digit
limits, none of which is relaxed, so an integer of any size that parser admits is
looked up and kept as its decimal text.

| Input | Result | Hole |
| --- | --- | --- |
| Open-Meteo column present, unit label `wmo code`, finite integral code in the table | mapped: `category`, `details`, `label`, `scheme: wmo`, decimal `provider_code` | none |
| Open-Meteo column omitted, or present with unit `undefined` and every value null | `unknown`, `scheme` null, `provider_code` null in every row | structural `condition: {not_in_dataset: all_rows}`; the day can still be `ok`. This extends the convention established for numeric columns; it describes the returned dataset, not the provider's capability, and neither pattern has been observed live for the condition column |
| Open-Meteo column present under a missing label or any label other than `wmo code` (checked after the structural case and before each cell) | `unknown`, `scheme` null, `label` null, `details` empty, raw value kept as `provider_code` when the cell has one, else null | `unit_mismatch` at every point, null cells included (a null cell here is unverified, not `provider_null`) |
| Open-Meteo null under `wmo code` | `unknown`, `scheme: wmo`, `provider_code` null | `provider_null`, or `provider_horizon` in a future day's tail past the model's last valid row |
| Open-Meteo bool, string, non-integral or non-finite number under `wmo code` | `unknown`, `scheme: wmo`, `provider_code` is the value's text, no derived label | `invalid_value`. Validation is type-aware: integers are taken as the parser admitted them and floats only when finite and integral, so `2.0` is code 2 and `2.5` is invalid |
| Open-Meteo integral code outside the table, however large | `unknown`, `scheme: wmo`, decimal `provider_code`, `label` null | none: an unmapped value is still a value, and an otherwise complete day stays `ok` |
| Visual Crossing `conditions` absent, null or blank | `unknown`, `scheme: visualcrossing_type`, `provider_code` null | `provider_null` |
| Visual Crossing non-string value, or a non-blank string with an empty token or a trimmed token not of the form `type_<digits>` or `<digits>` | `unknown`, the whole raw string kept as `provider_code`, no label borrowed from valid fragments | `invalid_value` |
| Visual Crossing well-formed ID list | listed IDs follow the tables and precedence; unlisted IDs contribute nothing (an all-unlisted list is an unmapped `unknown`); IDs 27, 28 and 29 (sky trends) and 36 (squalls) are intentionally `unknown` with their own `label` and `details`; leading zeros are stripped and the digit count compared with the longest listed ID before any integer conversion, so an arbitrarily long digit string never raises | none |

Reading `category: unknown` therefore needs the hole, not just the code: **missing**
is `provider_code` null with a point hole or structural absence at that `time`;
**invalid or unverified** is an `invalid_value` or `unit_mismatch` hole with the raw
value kept as `provider_code` when one exists; **unmapped** is a non-null
`provider_code`, `label` null and no hole; **intentionally unknown** is a known ID
with its table label and details and no hole. A null `provider_code` always has an
explained absence; the converse does not hold, and `unknown` alone never implies a
hole. Structural `not_in_dataset` is never asserted for Visual Crossing conditions
from absence alone. Observed at the archive edge: 1940-01-01 Asia/Tokyo returned
null codes for its first seven rows, listed as `"condition": {"provider_null":
["1940-01-01T09:00:00+09:00", "..."]}` with each such row's condition `{"category":
"unknown", "details": [], "label": null, "scheme": "wmo", "provider_code": null,
"provider_description": null}` and the later rows mapped (`clear`, code `0`); a
complete forecast day lists no condition hole.

## Sources, coverage and selection

Weather, air quality and alerts are independent sections, each with its own
priority chain. Within a chain, selection is by priority among usable results
published before the cutoff, never by arrival order; a usable but partial primary
beats a complete fallback, and fields are never merged across providers.

### Weather (by requested local date)

| Local date | Primary (`source.provider` / `product` / `data_kind`) | Fallback |
| --- | --- | --- |
| before 1940-01-01 | rejected as invalid input | |
| 1940-01-01 .. 2021-12-31 | Open-Meteo `archive` (ERA5), `reanalysis`; no `visibility`, `uv_index` or probability (`not_in_dataset`, `not_applicable_past`) | Visual Crossing `timeline`, `observation` |
| 2022-01-01 .. today - 91 | Open-Meteo `historical-forecast`, `past_model_data` | Visual Crossing, `observation` |
| today - 90 .. yesterday | Open-Meteo `forecast`, `past_model_data` | Visual Crossing, `observation` |
| today | Open-Meteo `forecast`, `mixed` | Visual Crossing, `observation` and model rows |
| today + 1 .. today + 7 | Open-Meteo `forecast`, `forecast` | Visual Crossing, `forecast` |
| today + 8 .. today + 15 | Open-Meteo `forecast`, `forecast`; no fallback in the chain | none |
| after today + 15 | rejected as invalid input | |

- Open-Meteo is asked in GMT with epoch timestamps over the UTC dates from
  `day.start` to the first whole hour at or after `day.end`, so the closing period
  is always requested. The archive starts at 1940-01-01T00:00 UTC, so the first
  supported local day in a positive-offset zone is truthfully `partial` (Tokyo: 15
  rows from `09:00+09:00`, 16 periods, `missing_intervals` counted). The forecast
  host ends at UTC today + 15, so the last supported day west of UTC may be
  `partial`. Rows the provider does not serve are not invented.
- Visual Crossing is used anonymously, only when Open-Meteo has failed or stalled,
  and only through today + 7: later first-day requests carried a spurious midnight
  precipitation amount in testing. Its rows are usable only when every in-window
  row carries an epoch and an `obs`/`fcst` source; the provider sometimes returns a
  compact shape without them, which is rejected as `unclassifiable_rows` rather than
  guessed. Its `rain` is null (`not_in_dataset`), its probability is null for
  observed rows, its periods have unknown bounds, its totals are provider daily
  values and its `wind_gust` and `uv_index` statistics are `provider_unspecified`
  (see above); its condition IDs are validated per row ([Conditions](#conditions)).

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
`none_reported`; Kolkata with `IN` and Kathmandu with `NP` asked the relay only.

## Deadline and failure behaviour

- `--deadline` (default 4 s, 1 to 15) bounds the whole `get` from the first request
  to the printed document. The three sections start at once, each attempt in its own
  thread with its own HTTP client whose timeouts equal the remaining budget; the
  cutoff is 0.2 s before the deadline, reserved for serialization. A weather
  fallback starts when the primary fails or publishes an ineligible body, or at
  62.5 % of the deadline while the primary is still pending; the primary keeps running
  and still wins if it publishes a usable body before the cutoff. At most one
  Visual Crossing request is in flight per process and at most two per `get`.
- Each attempt prepares its own usable body before publishing it: weather and air
  quality are converted to the requested units once, and every body is checked to
  serialize as finite UTF-8 JSON. A body that cannot be prepared is that attempt's
  `invalid_payload`; assembly only places prepared bodies. Admission is by
  publication time under the coordinator lock: a result published at or after the
  cutoff is discarded and its attempt recorded as `pending_at_deadline`, however
  early its computation finished, so a late primary never displaces a fallback
  published in time.
- No retries, no caches, no redirects. Responses come from fixed hosts only
  (`*.open-meteo.com`, `api.weather.gov`, `weather.visualcrossing.com`) with the
  application identity `personal-assistant-weather/0.1 (local assistant tool)`.
  The request advertises `Accept-Encoding: gzip, deflate`; gzip, deflate and
  identity bodies are decoded by the transport itself in bounded steps, with both
  the encoded and the decoded size capped at 2 MiB and the deadline checked per
  chunk. Any other or stacked encoding, a truncated, trailing or corrupt stream, or
  an over-cap body is `invalid_payload` for that attempt.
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
| `models.py` | vocabularies, `Query`, `ProviderResult`, `Attempt`, point-row, period and section builders, `semantics_block` with its required per-source `gust_meaning`/`uv_meaning` and their closed vocabularies, `day_scope` rules, within-day totals and status, `unavailable_body`, top status and exit code |
| `timewindow.py` | local-day windows, relative dates, epoch and ISO parsing (placeable range 1939-12-31T00:00Z .. 9999-12-31T23:59:59Z), period scope and expected counts, closing endpoint, entry classification, alert validity |
| `units.py` | canonical metric intake (`to_canonical` with `unit_mismatch`/`invalid_value`), finite arithmetic guards, output conversion and rounding, the AQI integer and category rule, body rendering |
| `conditions.py` | the 29 WMO codes and 43 Visual Crossing type IDs, precedence when several combine, and per-cell intake (`wmo_cell`, `visualcrossing_cell`) returning the condition with its availability cause |
| `transport.py` | bounded single GET from the allow-listed hosts with its own bounded decoding and typed outcomes |
| `open_meteo.py` | `search`, `weather` (host routing by date, points and periods by overlap), `air_quality` |
| `nws.py` | `alerts` (point query, out-of-bounds detection, verbatim items) |
| `visual_crossing.py` | fallback `weather` (row classification, unspecified periods, provider daily totals) and relayed `alerts` |
| `report.py` | source chains (`default_sources`, `alert_sources`), the coordinator with publication under the lock, `prepare`, pure `decide`, document assembly |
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
  `provider_kind`. Conversion and rounding happen once, in `units`, inside the
  attempt (`report.prepare`); assembly has no conversion and no catch.
- Points and periods are separate collections. A row never carries a period field
  or an interval (`models.weather_row` rejects them); a period has an interval
  exactly when its bounds are known, and its `day_scope` follows
  `DayWindow.period_scope`. Totals with `sum_of_intervals` sum `within_day` periods
  only; provider daily values keep `provider_daily_value`. Never shift accumulation
  values between entries, prorate totals, fabricate a point for a closing period,
  or infer an interval the provider does not document.
- Arithmetic is checked for finiteness where it happens and no plausibility range is
  imposed: a non-finite cell is an `invalid_value` hole, a non-finite or
  unrenderable aggregate raises `units.NonFiniteAggregate` and costs the attempt.
  `us_aqi` and its category both derive from `units.aqi_integer`.
- Condition intake is settled in the order structural absence, unit label, cell:
  `wmo` is claimed only under the verified `wmo code` label, the condition object is
  never null, every missing, unreadable or unverified cell is a hole at its `time`,
  and an unlisted code is a value. Nothing in `conditions` raises for a provider
  value; the parser's existing numeric and nesting limits are the only bounds on a
  code (`wmo_cell` promises decimal text only for integers that parser admits); no
  digit limit is relaxed and no custom formatter is added. Mapping tables, causes,
  statuses and keys stay as they are.
- Every `semantics_block` call passes `gust_meaning` and `uv_meaning` explicitly
  from `WIND_GUST_MEANINGS` / `UV_INDEX_MEANINGS` (no default): a backend declares
  `maximum` / `mean` only where its documentation establishes that statistic and
  `provider_unspecified` otherwise. Never average, rescale, withhold or relabel the
  values, infer an interval the provider does not document, or turn unknown
  aggregation into a hole.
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
  a cause for everything else. Never infer alert severity, follow links, or fill a
  field from another provider.
- The transport decodes responses itself from the raw stream with a strictly
  positive bounded `max_length` on every decompress call and no unbounded flush;
  test fixtures are genuine streams (`tests/helpers.py`), never pre-read responses.
- Fixtures are synthetic; live captures are never tracked. Live checks stay small
  and serial.

## Verification

```bash
uv run --frozen python -m unittest discover -s packages/weather/tests -v
bin/weather --help
bin/weather search 'Cambridge' --country US
bin/weather get --latitude 42.3751 --longitude -71.1056 --timezone America/New_York --date tomorrow --units imperial --country US
bin/weather get --latitude 22.5726 --longitude 88.3639 --timezone Asia/Kolkata --date tomorrow --country IN
bin/weather get --latitude 35.6762 --longitude 139.6503 --timezone Asia/Tokyo --date 1940-01-01 --country JP
```

The suite runs on protocol fakes and needs no network; the live commands are spot
checks of the real boundary, not acceptance evidence for provider behaviour. The
Cambridge run should list the `23:00`–`00:00` closing period with
`semantics.wind_gust.meaning` `maximum` and `semantics.uv_index.meaning` `mean`; the
Kolkata run should list 23 `within_day` and 2 `overlaps_boundary` periods with
`covers_full_local_day: false`; the Tokyo run should be `partial` with 15 rows from
`09:00+09:00`, 16 periods, and any null codes listed as `condition` holes keyed by
`time` (seven `provider_null` on the observed run).
