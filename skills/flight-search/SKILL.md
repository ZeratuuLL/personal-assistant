---
name: flight-search
description: Search Alaska, Delta, United and Expedia flights with explicit accounts; read saved connection status. Not for booking or general travel planning.
---

# Flight search

Use the registered `flight` tool with an `operation` and the arguments below.
The backend owns provider access, identity checks, credential recovery, parsing,
filters and saved results. Do not access the provider site yourself, inspect
private connection state or call a separate login/setup operation.

Choose `source` and `profile` explicitly from the user or established context.
There is no default source; `list_sources` reports installed support and
`list_profiles` lists saved aliases for a source. Ask if the intended profile is
unresolved. An alias is source-specific and remains bound to its verified account.
Do not create, migrate, delete or rebind profiles through a task request.

The sources are Alaska, Delta, United and Expedia. Searches remain experimental;
use returned support limits and failures. Delta and United support cash one-way and
round-trip searches for one adult. Alaska supports cash and points; other
passenger combinations and points coverage remain subject to its reported limits.
Alaska's parsed currency is unverified. Expedia supports cash searches with
booking links, not airline points or account balances. Booking is unsupported.

Expedia supports adult cash searches, one way or a complete round trip, with
Main or First cabin requests. Children, points, Saver, `cabin_at_least`,
operating-airline restrictions and the airlines' chosen-outbound/return-selection
flow are unsupported. Its round-trip options are complete paired offers; keep each offer's segments and
price scope together in the existing itinerary/fare presentation.

Preserve booking links unchanged and treat them as opaque. Do not decode or
interpret their contents to infer fare types or conditions; report those only
when returned explicitly by the tool.

## Tool arguments

- `list_sources` takes no other arguments.
- `list_profiles` requires `source`: `alaska`, `delta`, `united` or `expedia`.
- `connection_status` requires `source` and `profile`.
- `search` requires `source`, `profile`, `origin`, `destination` and `depart`.
  Airports are three-letter codes; dates are `YYYY-MM-DD`. Optional `return`
  must be on or after `depart`. Passenger counts `adults` and `children` are
  integers. `payment` is `cash` (default) or `points`.

Search also accepts `cabin` or `cabin_at_least` (`saver`, `main`, `first`),
integer `max_stops`, and airport-local `HH:MM-HH:MM` windows named
`outbound_departure`, `outbound_arrival`, `return_departure`, `return_arrival`.
Return windows require a return date. Numeric filters are integer `max_price`
(cash units per person), `max_points`, `max_duration`, `min_layover` and
`max_layover` (durations in minutes). A price limit can include three-letter
`currency`; `exclude_connections` is a list of airport codes and
`operating_airlines` a list of two-character carrier codes.

For airline sources, to price return choices, supply both `outbound_flight` and
`outbound_fare` with `return`, using exact returned values. `sort` is `price`, `departure` or
`duration`; `limit` is an integer; `fresh` is a boolean, default false.
Use only the fields for the selected operation.

## Search choices and filters

Default to standard economy, including cheap-flight requests: set
`cabin: "main"`. Prefer Alaska Main, Delta Main Classic or United Economy
Standard, using the actual returned product name. Exclude Saver/Basic Economy
from recommendations; if Main is unavailable, say so. Honor other requested
cabins while preserving this exclusion.

Use the requested route and dates. Omit `return` for one way. An example shape
with near-term dates is:

```json
{"operation":"search","source":"alaska","profile":"lifeng.wei","origin":"SEA","destination":"SFO","depart":"2026-12-20","return":"2026-12-23","cabin":"main","max_stops":0,"limit":10,"fresh":true}
```

Replace the profile and dates with the user's actual inputs. Defaults are one
adult and no children, at most six passengers subject to source support.
For different arrival and return airports, use two independent one-way searches;
do not invent a multi-city operation. Preserve each requested airport and count
nights from the actual destination-local arrival, including overnight flights.

Time windows are minute-inclusive and airport-local, including overnight
windows. Departure and arrival filters are independent for each leg.
`cabin` selects an exact group; `cabin_at_least` selects that group or better.
They conflict. Unknown tiers do not satisfy ordered comparisons. Known Delta
mixed offers must satisfy every advertised tier; other unclassified mixed cabins
are excluded.

Use `operating_airlines` only for Alaska's verified operating-carrier coverage.
The other sources do not support that filter. Do not replace
an operating-carrier restriction with marketing flight numbers or silently drop
it. Preferences such as “ideally nonstop” are not hard exclusions unless intended.

Preserve the returned price basis: per person, party total or explicitly labeled
group average, with its trip scope, currency and units. Do not convert missing
prices into zero or infer fee inclusion. Currency-specific limits exclude amounts whose currency is
unverified. Sum separate-ticket fares only when both currencies are verified and
equal. Zero local matches is not proof the airline offers no flights.

## Airline quotes and selected returns

For airline-source round trips, initial outbound amounts are starting-from
round-trip quotes.
They are not confirmed selected-itinerary totals or exhaustive return availability.
To obtain actual return choices, provide both `outbound_flight` and
`outbound_fare`, copied from the selected current result. Connected flight
numbers are comma-separated. Do not invent or substitute a fare.

Returned choices apply to that outbound/fare and requested return date. Return
time filters become actual return availability only after this selection.
Stops, duration, layovers, excluded connections and supported operator filters
apply to both legs. Return-mode departure/duration sorting concerns the return
leg; limits apply after filtering. The backend stops before choosing a return
for purchase.

Alaska's initial suggested pairing is only a suggestion. Selected-return amounts
are itinerary-specific round-trip amounts, subject to change before checkout.
The backend handles fare acknowledgements and upsell continuation while
preserving the selected product. This does not authorize buying or holding it.

United's one-way exact-product fares are ticket amounts per person in USD;
initial round-trip amounts are starting round-trip prices per person.
Selected-return amounts are full round-trip prices, not an addition to the
outbound quote. Use its exact returned products, such as Economy Standard.
Cabin groups are coarse: Basic is Saver; Economy, Economy Plus and Premium Plus
are Main; First is First. Native fare names retain flexibility distinctions.

Delta's one-way exact-product fares are USD per-person ticket amounts including
taxes/fees. Initial round-trip quotes are starting totals; selected-return
quotes are full-trip totals. Main Basic is Saver; Main Classic/Extra, Comfort
and Premium Select are Main; First is First. Mixed offers retain every
advertised cabin family. A First/Comfort offer fails exact First but can satisfy
minimum Main. Family labels do not prove every segment's exact experience.

Delta applies fare experience across the trip. Selecting an outbound product
does not guarantee the final trip experience: a different return experience can
change the outbound experience and total. Preserve that warning and do not add
outbound/return quotes together.

## Saved results and concurrency

Only one flight request can run at a time. Wait for its final result before
starting another. A busy result starts no new work.
Other domains have their own concurrency limits.

Airline-source normalized captures are retained for one week, partitioned by
source, profile, route/dates, passengers, payment and selected outbound/fare. A full capture can
serve local filters; a capture narrowed during retrieval can serve only
compatible equal or narrower hard filters. Broader requests fetch again when
needed. Price, airline, layover, sort and limit selection remains local to
captured details.

`fresh: true` requests live retrieval. Failed fresh retrieval does not silently
return stale data. Report the returned saved/capture time and coverage. A cache
hit does not verify current authentication. Never invent fares or treat a saved
result as a new live check.

Expedia has no local result cache; every search contacts its service. Preserve
any provider-reported cache time or coverage instead of treating a live request
as proof of newly calculated inventory.

## Profiles and session checks

`connection_status` is a read-only live check for the selected source/profile.
It does not start sign-in, read a password or show a login prompt. Preserve its
returned classification; configuration or an unconfirmed session does not prove
working access or confirmed sign-out.

Ordinary searches own account verification and authentication recovery. An
account mismatch is not permission to change the selected account or its binding.
Use only the final task result or terminal error.

After `LOGIN_TIMEOUT`, report that human login is still needed and the attempt
timed out after 10 minutes. Wait for renewed human availability before another
attempt. Never retry automatically, submit alternate credentials or enroll an
account. Never request passwords or verification codes in chat; verification
and recovery remain backend-owned, including for Expedia.

## Failures

Return the concise evidenced failure. An access challenge, HTTP 200 HTML,
missing page data or search timeout does not establish expired consent or an
incorrect password. Unknown pages, identity mismatches, credential access failures
and connection failures remain distinct. An authenticated session followed by
a search failure is not a reason to request another login.

Do not investigate private backend state, loop retries, recreate
profiles, bypass challenges or substitute stale results. An evidenced missing
enrollment or setup-required error needs operator setup; preserve other returned
failure meanings. Report the final error without a separate diagnostic operation.

No booking, purchase, hold, cancellation, check-in or account modification is
supported.
