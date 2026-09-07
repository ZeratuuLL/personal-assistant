---
name: flight-search
description: Search supported flight sources with explicit source and profile selection, local filters, and cached plain-text results; configure or check saved browser login sessions. Not for general travel planning or booking.
---

# Flight Search

Run `npm run flight --` from this repository's root. The harness handles browser
navigation, parsing, local filtering, caching, and concise text rendering. Never
inspect authenticated browser storage, credentials, page dumps, or screenshots.
Routine operations are headless and nonvisual.

## Supported sources

- `alaska` — Alaska Airlines. Manual browser login and saved sessions; initial
  flight-result candidates and return choices for an explicitly selected outbound.
  Cash return-choice loading was tested against public searches. Authenticated
  acceptance, points, and other passenger combinations need further live testing.
  Currency is currently unverified in the parsed response.

Delta, United, and Expedia are not implemented. Run `npm run flight -- sources`
for the installed source registry. There is **no default source**. If the user's
request does not identify one, ask; never infer Alaska from the supported list.
Every profile, authentication, and search command requires `--source`. The old
`--provider` spelling is an explicit alias; do not pass both.

## Profiles and session checks

```bash
npm run flight -- profiles --source alaska
npm run flight -- profile add --source alaska --profile lifeng_wei
npm run flight -- auth check --source alaska --profile lifeng_wei
```

Select the profile explicitly; ask if unspecified, even when only one exists.
Aliases are source-specific and contain 1–32 lowercase letters, digits, underscores,
or hyphens. Local listing reports only source/profile bindings. There are no saved login
status flags or check timestamps. Live operations check the session; cached results
do not. `auth check` is a live diagnostic for that invocation only.
An existing profile for one source does not authorize its use with another.
Live search and auth check automatically open the selected persistent profile;
manual login is setup or recovery, not a prerequisite for each search.

Have the user run manual login in their own interactive terminal:

```bash
npm run flight -- auth login --source alaska --profile lifeng_wei
```

They sign in in the dedicated browser, complete verification themselves, keep
it open, and press Enter in the terminal. The harness verifies and saves the
session. Repeat for expired sessions. Never request passwords or MFA codes in chat.

## Search and local filters

```bash
npm run flight -- search --source alaska --profile lifeng_wei \
  --origin SEA --destination SFO --depart 2026-09-06 --return 2026-09-10 \
  --stops '=0' --cabin '>=Main' --outbound-departure 08:39-08:41 --limit 10
```

Use dates requested by the user. Omit `--return` for one way; use `--points` for
points mode. Defaults are one adult and zero children; maximum six passengers.

Use `--help` for all filters. Time windows are minute-inclusive and airport-local,
including overnight windows, independently for departure/arrival on each leg.
`--cabin` uses Saver < Main < First. Unknown products and mixed cabins are excluded
from ordered comparisons, not guessed. Quote operators to avoid shell redirection.
Prices are per person or explicitly labeled group averages; trip scope is shown.
Currency-specific price filters exclude amounts whose currency is unverified.

Unfiltered normalized responses are retained locally for one week, separated by
source, profile, exact route/dates, passengers, and cash/points mode. Local filter,
sort, and limit changes reuse the response. `--refresh` forces a live request;
failed refreshes do not silently return stale data. Report the capture timestamp
and coverage. Initial round-trip candidates are not exhaustive return availability
or confirmed final selected-itinerary quotes. Never infer no airline flights from
zero local matches. Never invent fares or infer authentication from a cache hit.

Profile deletion requires an explicit user request and
`profile delete --source alaska --profile NAME --confirm`. It clears local browser
state, metadata, and cache; it does not revoke the session at Alaska. No booking,
purchase, hold, cancellation, check-in, account changes, or challenge bypasses.

## Failed operations

The CLI returns a short profile/source failure message and an absolute temporary
diagnostic-log path. Read that specific log when troubleshooting: it contains an
error code, safe explanation, and operation steps, not raw browser state.
An `ACCESS_CHALLENGE` means an endpoint returned HTML challenge content instead
of flight data, even if HTTP status was 200 and login was recognized. Stop
live retries and explain that the source access challenge is unresolved; do not assert
credentials expired, recreate the profile, or try to bypass the challenge.
`NON_JSON_RESPONSE` means other unexpected HTML was returned; report that format
failure rather than inferring changed flight data or an expired login.

For authentication failures, use the observed steps, not just the error code:

- `session-authenticated`: saved login was recognized; diagnose any later failure
  at its reported stage instead of asking for another login.
- `session-challenge`: stop automated attempts and ask the user to complete the
  site's verification through manual login.
- `session-signed-out`: the page showed signed-out controls. Recheck the same
  source/profile once before asking for manual login if it remains signed out.
- `http-forbidden`, or older logs with only `AUTH_INTERACTION_REQUIRED`: this
  does not prove login expired or the saved profile was unused. Run one auth check
  with the same source/profile. If it succeeds, resume the task; if it remains
  ambiguous, report access as unresolved rather than asserting login is required.

Do not loop retries, recreate/delete profiles, or bypass challenges. Do not infer
a permanently broken profile from one failure. Logs are private temporary files and may be removed by
the OS. If logging fails, the CLI says so and still preserves the error exit code.

## Retrieve actual return choices

Alaska loads return availability after selecting an outbound flight and fare.
First inspect the initial outbound options, then use the user's chosen outbound:

```bash
npm run flight -- search --source alaska --profile lifeng_wei \
  --origin SEA --destination SFO --depart 2026-09-06 --return 2026-09-10 \
  --outbound-flight AS725 --outbound-fare Main \
  --return-departure 18:20-18:22 --stops '=0' --sort departure --limit 10
```

Both selection flags are required for this mode. Use comma-separated flight
numbers for connections, e.g. `AS123,AS456`. Supported selection fare labels are
Saver, Main, Premium, and First; unavailable selections fail rather than substitute
another fare. The tool handles Saver’s “Continue with Saver” acknowledgement and
Main/Premium’s “Continue with flights” refundable-upsell continuation, preserving
the requested fare. It stops on the return results screen without selecting a
return, adding to cart, or booking.

Return-choice cache entries include the outbound flight and fare. They cannot
reuse initial-response entries or entries for a different outbound/fare. Returned
rows are verified to contain the selected outbound and requested return date.
These are choices for that outbound, not an exhaustive cross-product of all flights.
The original initial-response return pairing remains only a suggestion; use this
mode before interpreting return-time filters as actual return availability.

## Alaska pricing stages and filter scope

The Alaska adapter declares an outbound-then-return search flow. Initial outbound
prices are **starting-from round-trip amounts per person**; their suggested return
pairings are not selected itineraries. After explicit outbound/fare selection,
return results contain itinerary-specific round-trip amounts, still subject to
change before checkout. Other source adapters must declare their own flow and
price semantics; do not assume they follow Alaska's sequence.

Return departure and arrival windows are independent, airport-local, and inclusive
to the minute. Stops, duration, layover bounds, excluded connections, and operating
airline restrictions currently apply to both legs. Fare comparisons concern the
combined itinerary: mixed cabins and unknown tiers are excluded. Price limits
concern the per-person round-trip amount (or labeled group average), not the cost
of the return leg alone. Currency-specific cash filters remain unavailable for
amounts with unverified currency. Departure and duration sorting in return mode
use the return leg; result limits apply after filtering.
