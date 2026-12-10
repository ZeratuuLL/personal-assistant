# Ground travel planning

Personal assistants use the registered map task tool; these
commands describe the underlying operator interface. Key enrollment and device
authorization are operator setup steps. Secrets are entered only in the hidden
enrollment prompt.

`bin/route-plan` uses Google APIs to compare driving and transit, estimate arrival
from a departure, or recommend a checked driving departure for an arrival deadline.
It reports actual route distance and approximate straight-line distance separately.
No browser is needed for routing.

## Setup

Follow [initial device setup](setup.md) and run `npm run setup`. On macOS, normal
setup checks an existing Maps key and requests local authorization when needed.
The wrapper uses the Python 3.12 environment and locked dependencies.
`uv sync --frozen` installs only the Python dependencies.

Use a Google Cloud project/key authorized for **Routes API** and **Geocoding API**.
Enable **Places API (New)** only if using named-place `query` inputs. Normal use
requires Google billing configuration. Restrict the key to the required APIs and
appropriate server-side restrictions, and configure quotas in the selected project.
This tool does not create projects, accept terms, enable billing or change quotas.
[Google setup](https://developers.google.com/maps/documentation/routes/usage-and-billing).
A [Maps Demo Key](https://developers.google.com/maps/demo-key) can be useful for
prototyping without billing, but its API/feature limits must be checked separately;
do not assume it supports Places queries or all traffic/transit features.

The same enrolled key is also used by [`bin/place-info`](place-info.md), which
requires Places API (New) and retrieves higher-tier fields only when requested.

Enroll the key locally on macOS:

```bash
bin/route-plan auth enroll
bin/route-plan auth status
```

The first command requires an interactive terminal and a hidden prompt. Never put
the key in chat, source, environment variables, shell arguments, or request files.
It is stored directly in macOS Keychain under service
`personal-assistant.routes.google`, account `default`. Running enrollment again
updates that item without deleting it first.

To authorize an existing key on this Mac, including after replacing Python or
migrating to another device, run:

```bash
npm run setup
```

This checks the existing Maps connection as part of normal installation. If the
key needs authorization, it runs that step, then checks access from a fresh process
with prompts disabled. It does not require the separate `--credentials` setup for
the signed flight/hotel helpers. With dependencies already installed, the same
authorization and verification can be run directly:

```bash
bin/route-plan auth authorize
bin/route-plan auth status
```

Authorization reads only the existing Maps item and allows the normal macOS consent
dialog. Choose **Always Allow** when offered. The key is not printed, replaced or
reenrolled. Device-specific application authorization stays in Keychain; no Python
path or signing fingerprint belongs in the repository. A missing key is reported
as not configured, with guidance to [initial enrollment](setup.md#maps). Declined
consent or a failed check for an existing key leaves setup incomplete.

For an installation that must require Maps, `npm run setup -- --maps` also treats a
missing key as an error. This strict check is optional; ordinary setup already
handles authorization for an existing key.

Normal route/place lookups and `auth status` do not open OS prompts. A locked or
denied Keychain is reported separately from a missing key. Setup authorization and
status confirm only local readability; a route request verifies Google API access.
On other operating systems, credential setup is currently unsupported.

## Ordinary requests

```bash
# Leave now, driving (the defaults).
bin/route-plan plan --origin '400 Broad St, Seattle, WA 98109' --destination '17801 International Blvd, SeaTac, WA 98158'

# Compare a chosen departure. Use a future date appropriate to the actual trip.
bin/route-plan plan --origin-query 'Space Needle, Seattle, WA' --destination-query 'Seattle-Tacoma International Airport, SeaTac, WA' --mode drive --mode transit --depart-at '2026-10-05T08:00:00-07:00' --arrival-deadline '2026-10-05T09:15:00-07:00' --buffer-minutes 10 --time-zone America/Los_Angeles

# Recommend a checked driving departure, targeting arrival 15 minutes early.
bin/route-plan plan --origin '400 Broad St, Seattle, WA 98109' --destination '17801 International Blvd, SeaTac, WA 98158' --arrive-by '2026-10-05T09:00:00-07:00' --buffer-minutes 15 --time-zone America/Los_Angeles
```

Replace dates before running. An offset-free timestamp requires `--time-zone`.
Ambiguous or nonexistent daylight-saving times require an explicit valid offset.
Display defaults to UTC unless a timezone is supplied. Units default to metric;
`--units imperial` changes distances only. Use `--transit-preference rail` to prefer
rail, or `--rail-only` to reject any returned non-rail transit step. Both require
`--mode transit`. Walking to/from a train remains allowed.

Each endpoint independently accepts full address, qualified name (`-query`), Google
place ID (`-place-id`), or coordinates (`-coordinates '47.6205,-122.3493'`). Named
queries use Places; addresses/place IDs use Geocoding v4; coordinates need neither.
The tool returns candidates instead of choosing among multiple/coarse matches.
A precise location or entrance is preferable for airports and large venues.

For address inputs, non-coarse `ROOFTOP` and `RANGE_INTERPOLATED` matches are accepted.
A unique `GEOMETRIC_CENTER` match is also accepted when typed `street_address`; a
premise-only center still requires clarification. Candidates use the place-ID rule,
so an eligible venue or premise center may be offered and accepted by its place ID.
Coarse areas and `APPROXIMATE` geocodes are not offered. Accepted building-center
endpoints carry a precision warning; preserve it because the resolved point does
not identify a specific entrance.

## Structured requests

The operator CLI accepts the following object through `--request-file path.json`,
or `-` for standard input. Do not mix a
structured request with trip flags. `--json` works with either input style.

```text
bin/route-plan plan --request-file - --json
```

```json
{
  "origin": {"address": "400 Broad St, Seattle, WA 98109"},
  "destination": {"lat_lng": {"latitude": 47.4502, "longitude": -122.3088}},
  "modes": ["drive", "transit"],
  "depart_at": "2026-10-05T08:00:00-07:00",
  "arrival_deadline": "2026-10-05T09:15:00-07:00",
  "buffer_minutes": 10,
  "time_zone": "America/Los_Angeles",
  "transit_preference": "rail",
  "rail_only": false,
  "units": "metric"
}
```

Endpoint alternatives are `{ "query": "Space Needle, Seattle, WA" }` and
`{ "place_id": "a known Google place ID" }`. Bare endpoint strings mean addresses.
Replace `depart_at` and `arrival_deadline` with `arrive_by` to seek a departure.
`earliest_departure` is optional for driving arrive-by. Unknown fields, duplicate
JSON fields, inconsistent timing options and invalid coordinates are rejected
before credential access. Secrets are never part of this schema.

Output schema `route-plan.v1` includes a status, normalized request, resolved
endpoints, straight-line distance, per-mode results, source and request accounting.
JSON timestamps are UTC instants; the requested display zone is retained. Successful
modes survive another mode's failure (`partial`). A driving route with reduced
traffic information is also `partial`, including when it is the only requested
mode; its deadline confidence stays unknown. `no_usable_result` means no requested
mode produced a usable or degraded route. Exit code 0 means an ordinary
result or enrollment; 2 means input/setup/error or no usable result. A `partial`
result is not proof that every requested mode worked: inspect each mode's status.
Plain text carries the same main facts; JSON additionally carries every driving
search sample and transit timing details.

## How to interpret the estimates

For driving, traffic-aware duration reflects current conditions and historical
patterns. Distant dates rely increasingly on history. Historical baseline duration
is not guaranteed free-flow time. For “now,” dispatch ETA and an ETA adjusted for
lookup time are shown; when a deadline lies between them, feasibility is uncertain.
Provider traffic fallback produces a degraded route with unknown deadline feasibility.

For driving arrive-by, the tool samples departure times and then verifies the exact
recommended time again. There is no assumption that leaving later always arrives
later. At most 10 driving HTTP attempts are made, including retries. The earliest
search point is at least two minutes ahead, rounded to a minute, so a recommendation
does not expire while being calculated; that effective earliest time is disclosed.
The returned departure is the latest verified among those checked, not a proven
global latest departure. Wide windows receive limited sampling. Failure to find a
candidate does not prove travel is impossible; `search_incomplete` means verification
or execution failed, distinct from no suitable checked time.

Transit uses provider stop timestamps plus walking access/egress to derive journey
start and final arrival. Requested readiness, initial wait, journey duration and
elapsed time from readiness are different fields. Missing or inconsistent timestamps
produce unknown timing. Rail-only checks actual returned vehicles; it does not
establish that no other train itinerary exists. Real-time delay status, seat
availability, parking, airport security and indoor movement are not inferred.

Deadline evaluation subtracts the specified buffer (default zero). A 9:00 deadline
with 15 minutes buffer requires predicted arrival by 8:45, with no late tolerance.
Route selection remains an estimate, and is not a guarantee of arrival.

## Cost, attribution and troubleshooting

Each driving traffic query is expected to use Compute Routes Pro; transit is
expected to use Essentials. Named-place searches use Text Search Pro fields;
Geocoding has separate usage. These are inferred categories, not observed charges.
Counters include failed HTTP attempts and retries, not just billable successes.
The whole operation stops after 60 seconds or 18 HTTP attempts, with at most two
retries overall. Requesting several modes or searching departures uses more than
one API call. Check the current [Google pricing](https://developers.google.com/maps/billing-and-pricing/pricing)
and your project's quota/billing metrics for actual usage.

`setup_required` means local enrollment is missing. For
`keychain_interaction_required` or `keychain_access_denied`, run
`npm run setup` to authorize the existing key and verify prompt-free
access. If that check still reports an authorization error, complete the macOS
consent step. A local access failure does not establish that the Google API key is
invalid.
Provider key/configuration, quota, network and malformed-response errors are
reported separately when evidence permits. No raw error body or secret is printed.
`no_route` is the provider's result for that query; it is not physical impossibility.
`unsupported_time` means a transit time is outside Google's 7-day past / 100-day
future window. `dependency_incompatible` means the HTTP dependencies differ from
the verified lock file; run `uv sync --frozen` before retrying.

Retain the Google Maps and any additional attribution when presenting results.
No route response cache is stored by this utility. Callers must respect Google's
applicable retention/display rules. Review URLs are for human inspection and do
not encode the requested planning date or time.

## Verification

```bash
uv run python -m unittest discover -s packages/route_planning/tests -v
bin/route-plan --help
```

Automated provider fixtures test failure and timing semantics; they are not live
provider acceptance. A fresh agent must use this documented interface with a real
key and a realistic trip before retrieval is declared complete.
