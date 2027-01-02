---
name: flight-search
description: Search Alaska, Delta, United and Expedia flights with the saved accounts; read saved connection status. Not for booking or general travel planning.
---

# Flight search

Use the registered `flight` tool with its declared operation schema.
The backend owns provider access, identity checks, credential recovery, parsing,
filters and saved results. Do not access the provider site yourself, inspect
private connection state or call a separate login/setup operation.

Choose `source` explicitly. There is no default source; `list_sources` reports
installed support. Leave `profile` out of a search: it then uses the source's one
saved account, and the result names it. An airline with none saved is searched as
a visitor who is not signed in. With several saved, the search returns
`PROFILE_CHOICE_REQUIRED`: choose from `list_profiles` the one the user or
established context means, else ask. Set `"profile": "@visitor"` only for visitor
prices the user asked for, or after a failed or lost sign-in (one that worked but
could no longer be confirmed) as described below; Expedia
does not take it. `connection_status` needs an alias from `list_profiles`. An alias is source-specific and remains bound to its verified account.
Do not create, migrate, delete or rebind profiles through a task request.

The sources are Alaska, Delta, United and Expedia. Searches remain experimental;
use returned support limits and failures. Delta and United support cash one-way and
round-trip searches for one adult. Alaska supports cash and points; other
passenger combinations and points coverage remain subject to its reported limits.
Alaska's parsed currency is unverified. Expedia supports cash searches with
booking links, not airline points or account balances. Booking is unsupported.

Expedia supports adult cash searches, one way or a complete round trip, with
Main or First cabin requests. Children, points, Saver, `cabin_at_least`,
`cabin_at_most`, operating-airline restrictions and the airlines' chosen-outbound/return-selection
flow are unsupported. Its round-trip options are complete paired offers; keep each offer's segments and
price scope together in the existing itinerary/fare presentation.

Preserve booking links unchanged and treat them as opaque. Do not decode or
interpret their contents to infer fare types or conditions; report those only
when returned explicitly by the tool.

Search dates use `YYYY-MM-DD`; airports use three-letter codes. Cash price
limits are per person; duration and layover filters use minutes. Use the tool's
schema for supported combinations and types.

## Search choices and filters

For ordinary economy on Alaska, Delta and United, including cheap-flight
requests, set `cabin_at_most: "main"`. It returns every fare below Business and
First with exact product names, ordered by each flight's standard fare.
Recommend the fare marked Standard main (Alaska Main, Delta Main Classic,
United Economy Standard). If a flight has none, say so. Never recommend Basic or
Saver by default; recommend it only if the user chooses it. When a cheaper Basic
or Saver fare is shown, give its price and any returned restrictions in one
short line. State seat-selection, change or refund conditions only when the
tool returns them; otherwise say they were not returned. Refundability is not
required. For Expedia, use `cabin: "main"` and report the non-Basic economy
offer; say that Basic fares and exact airline fare brands are not listed, and do
not infer them.

Use the requested route and dates. Omit `return` for one way. An example shape
with near-term dates is:

```json
{"operation":"search","source":"alaska","origin":"SEA","destination":"SFO","depart":"2026-12-20","return":"2026-12-23","cabin_at_most":"main","sort":"price","max_stops":0,"limit":10,"fresh":true}
```

Replace the route and dates with the user's actual inputs. Defaults are one
adult and no children, at most six passengers subject to source support.
For different arrival and return airports, use two independent one-way searches;
do not invent a multi-city operation. Preserve each requested airport and count
nights from the actual destination-local arrival, including overnight flights.

Time windows are minute-inclusive and airport-local, including overnight
windows. Departure and arrival filters are independent for each leg.
`cabin` selects an exact group. `cabin_at_least` selects that group or higher.
`cabin_at_most` selects that group or lower. Set only one. Unknown tiers do not satisfy ordered comparisons. Known Delta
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
For ordinary economy, copy the exact fare marked Standard main into
`outbound_fare` and keep `cabin_at_most: "main"`. If the user chose a different
supported fare, copy that exact fare instead. Show every return product the
airline offers for that selection.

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
Cabin groups are coarse: Economy Basic is Saver; Economy, Economy Plus and
Premium Plus are Main; First is First, First Base included. Native fare names
retain flexibility distinctions. First Base is United's most restrictive First
fare and often the cheapest one: name it whenever you quote its price, say that
it is the restricted fare, and give the First Standard price beside it. Never
recommend it by default; recommend it only if the user chooses it.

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

A Delta or United fare line may say `First: not read` or `First: another fare not read` (or
another cabin; `Other cabin` when the page's name for it is new to this search): that
part of the airline's page could not be read. Whether that
fare is on sale, and its price, are unknown: say so, never that it is sold out or
not offered, and point to that airline's site for it.
Flights listed after "Not confirmed to match" may or may not meet the filters.

## Saved results and concurrency

Requests for different airlines can run at the same time. Each airline serves
one request at a time: a second request for the same airline waits or returns
busy. A busy result starts no new work; retry it after the other request's
final result.
Other domains have their own concurrency limits.

Airline-source normalized captures are retained for one week, partitioned by
source, profile, route/dates, passengers, payment and selected outbound/fare. A full capture can
serve local filters; a capture narrowed during retrieval can serve only
compatible equal or narrower hard filters. Broader requests fetch again when
needed. Price, airline, layover, sort and limit selection remains local to
captured details. A result with a fare that was not read is not saved.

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

A person who must sign in has two minutes once the tab is shown. When a search's
sign-in ends without a sign-in (tab closed, timed out, not accepted), the search
continues as a visitor; that is a result, not an error.
After `LOGIN_TIMEOUT`, report that human login is still needed: the person did
not sign in within the sign-in time (two minutes once the tab was shown). Wait for renewed human availability before another
attempt. Never retry automatically, submit alternate credentials or enroll an
account. Never request passwords or verification codes in chat; verification
and recovery remain backend-owned, including for Expedia.

## Signed-in and visitor prices

A search's text starts with a line `Pricing: <state> <reason> [cause]
[site_shows_signed_in]`. The next line, when there is one, is the pricing note:
pass it on to the user with the options that follow. Signed-in results have a note
only when the airline refused the login saved on this Mac. Give the user that note
and the command it names, for them to run; never run it yourself. The prices are
still valid. Never present prices whose state is not `signed_in` as member prices or
as the person's account prices. Expedia prices are always `not_member_priced`.

After a search fell back to visitor prices (reason `sign_in_failed`, or
`session_lost` when the sign-in worked but could no longer be confirmed), set the
profile to `@visitor` in that source's later steps for the same trip, such as the
return step, so the person is not asked to sign in again. Leaving the profile out
would start another sign-in. Use the saved account again only when the user asks.

Keep one account through a trip's outbound and return steps: repeat `@visitor`,
or the alias you chose, in each one.

## Failures

Return the concise evidenced failure. An access challenge, HTTP 200 HTML,
missing page data or search timeout does not establish expired consent or an
incorrect password. Unknown pages, identity mismatches, credential access failures
and connection failures remain distinct. An authenticated session followed by
a search failure is not a reason to request another login.

A failed search's `partial` may say that the sign-in failed or was lost before it, and name
the command that saves the login again. Pass both on to the user with the error;
never run the command yourself.

Do not investigate private backend state, loop retries, recreate
profiles, bypass challenges or substitute stale results. An evidenced missing
enrollment or setup-required error needs operator setup; preserve other returned
failure meanings. Report the final error without a separate diagnostic operation.

No booking, purchase, hold, cancellation, check-in or account modification is
supported.
