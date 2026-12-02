---
name: flight-search
description: Search supported flight sources with explicit source and profile selection, local filters, and cached plain-text results; configure or check saved browser login sessions. Not for general travel planning or booking.
---

# Flight Search

Send the command inputs below to
[`run_cli`](../../packages/run_cli/README.md#assistant-use). On Codex or Claude
Code without a native `run_cli` tool, prefix each shown command with `bin/run_cli`
from the repository root. Use `bin/run_cli --describe` for the tool contract and
`bin/run_cli --list` for supported commands and parameters. The guide covers
JSON payloads, jobs, and diagnostics.

The `npm run flight --` command owns browser navigation, parsing, local filtering,
caching, and concise text results. Never
inspect authenticated browser storage, credentials, page dumps, or screenshots.
Operations use semantic controls and plain-text results. Alaska uses headless
Chrome. Delta searches default to Firefox, with automatic Chrome fallback;
United searches use Chrome. Browser routes, account checks, local cache partitions
and recovery are handled inside the same tool. Do not change profile browser
selectors or manually switch browsers to recover a search. Chrome uses inactive
owned tabs, which may appear in the tab strip. A visible
human login is allowed as the final fallback after session reuse and automatic
credential recovery cannot finish. For recognized Delta/United verification, login errors or stalled login forms,
the tool shows its existing page and resumes after the human finishes.
Do not claim that a previously closed challenge tab can be resumed. For Alaska, Delta and United,
`auth setup --source SOURCE --profile NAME` combines secure Keychain enrollment
(only if missing), session reuse, automatic credential recovery and account
verification. Delta/United require the device extension first. The tool opens a
human login or verification page only when the supported automatic path cannot
finish; follow its readiness message. Existing credentials are not enrolled again. An unbound legacy session needs explicit account binding before it can serve
account-specific results. The tool can establish this through credential recovery
or its own freshly opened, completed human-login fallback.

## Supported sources

- `alaska` — Alaska Airlines. Verified saved-session reuse and device Keychain setup;
  search owns automatic session renewal/Keychain recovery after confirmed sign-out
  or a missing/wrong account binding,
  with one recovery attempt and one transient search retry. Real airline password
  acceptance remains pending. Initial
  flight-result candidates and return choices for an explicitly selected outbound.
  Cash return-choice loading was tested against public searches. Live account-bound saved-session search passed without another login prompt.
  Points and other passenger combinations need further live testing.
  Currency is currently unverified in the parsed response.

- `delta` — Delta Air Lines. Cash one-way and round-trip searches for one adult.
  The repaired Firefox path passed 12 fresh uncached one-way, initial and selected-
  return searches without human help or consumer retries, averaging 22.9 seconds.
  Chrome is its automatic fallback. Controlled Firefox outages verified live
  Chrome saved-password recovery without human help and subsequent session reuse.
  Preserve reported errors rather than improvising browser operations.
  Initial round-trip prices are starting-from quotes; choose an outbound flight
  and fare for priced return choices. Multi-account switching remains unverified live.
- `united` — United Airlines. Uses the shared extension with exact account
  verification. A fresh consumer's ordinary live cash round-trip search for one
  adult returned initial outbound options without human help. After the latest
  requested login/verification completed and the account was verified on reopening,
  a fresh consumer fetched matching options with early filters in 31 seconds,
  without another login prompt. A fresh ordinary selected-return request previously
  passed in 120 seconds, including final account verification.
  Live multi-account switching remains unverified; packaged fixtures cover it. SOURCE_CONTRACT_UNOBSERVED needs adapter
  investigation, not another credential enrollment.

The reusable background extension supports Delta public-resource checks. Its live
connection and reuse across separate commands are verified. For extension setup or
connection checks, read [the package instructions](../../packages/browser-extension/README.md)
and run `npm run browser -- check --source delta --profile NAME`. The agent handles
build/setup and tested background code activation; the user completes Chrome
installation on a new device.
No airline tab is needed. If the call is running, keep its job ID and follow its
status until it completes.

For a requested background authorization feasibility test, the package also exposes
`npm run browser -- probe-session --source delta --profile NAME`. Read its package
instructions first: it actively initiates one flow and may create server records.
Avoid repeated probes without a diagnostic need. No credentials/device data are
submitted and any authorization code is discarded. A completed probe does not
verify account identity, login or future search access; follow-up states must not
automatically trigger a manual-login request. A live consumer probe reached Delta
in the background and returned HTTP 200 / IDENTIFIER_REQUIRED; authentication
remains unverified. Do not repeat the probe without a new diagnostic reason.

One extension serves multiple source/profile aliases. Its public resource checks
remain unauthenticated probes. Actual account operations use the ordinary
`flight auth check/login --source SOURCE --profile NAME` commands, with private
Keychain recovery and immutable account bindings inside the tool. Extension and
signed-worker updates must match. Chrome Reload activates changed extension code.
The same device setup updates the managed Firefox copy; its next flight command
restarts Firefox normally to load the update while preserving the session. Run
setup when no flight command is using Firefox. Account acceptance is source-specific
as listed above. A connection error is not sign-out.
The older [United selected-tab connection](references/united-browser.md) remains
an experimental path; do not use it as the reusable background extension.

Delta and United searches are experimental; use the installed source registry
for their current scope. Do not start login to work around SEARCH_NOT_IMPLEMENTED.
Source flows, fare names and price semantics are independent.
Expedia is not implemented. Run `npm run flight -- sources`
for the installed source registry. There is **no default source**. If the user's
request does not identify one, ask; never infer Alaska from the supported list.
Every profile, authentication, and search command requires `--source`. The old
`--provider` spelling is an explicit alias; do not pass both.

Operating-airline restrictions via `--airlines` are currently supported only by
Alaska, within its captured operator coverage. Delta/United have marketing flight
codes and optional operator names, but no verified operating-carrier code; the tool
rejects that filter before cache or browser work. Selecting a source does not
require this flag. Never replace an explicit operating restriction with marketing
codes or silently remove it. If the user requires it, explain the limitation.

## United search inputs and prices

United supports cash one-way and round-trip searches for one adult. Unsupported
passenger combinations and points requests return UNSUPPORTED_SEARCH. It validates every displayed
row summary, then applies hard departure/arrival windows, stops and duration limits
before opening flight details. Cabin comparisons avoid irrelevant fare groups.
With a selected outbound, it retains that flight's requested fare and filters the
return rows. If the selected outbound fails a hard leg limit, it skips loading
returns. Incomplete pages or unsupported fare families return a failure and
diagnostic path instead of partial results. Live outbound and selected-return retrieval are verified. Return-choice retrieval
remains experimental; the latest ordinary request completed in 120 seconds without
human help. A verified session does not establish automatic password acceptance.

For round-trip searches, initial outbound prices are **starting round-trip prices per person in USD**.
One-way exact-product prices are the one-way ticket amount per person in USD; no
outbound selection is needed. The tool opens fare details without selecting a ticket.
For return choices, pass comma-separated outbound flight numbers and one exact
product: Economy Basic, Economy Standard, Economy Flexible, Economy Plus Standard,
Economy Plus Flexible, Premium Plus Standard, Premium Plus Flexible, First Standard,
or First Flexible. Example selection:
`--outbound-flight UA677 --outbound-fare "Economy Standard"`.
The displayed return fare is the full round-trip price, not an amount to add to
outbound pricing. Selecting a return for purchase is outside this tool's scope.

All times are airport-local. Minute-level windows, durations, layovers, prices,
sort and cache apply locally. Cabin comparisons are coarse: Economy Basic maps to
Saver, Economy, Economy Plus and Premium Plus map to Main, and First maps to First; exact
product names retain flexibility differences. Never pass Alaska's Main/Saver fare
names as a United outbound selection. Apply return time windows after selecting
an outbound; initial candidates do not yet contain priced return choices.

## Delta search inputs and prices

Delta supports cash one-way and round-trip searches for one adult. Other passenger
combinations and points requests return UNSUPPORTED_SEARCH before authentication.
Initial search validates every displayed summary, then applies hard departure/arrival
windows, stops and duration limits before fetching details or fare panels. Cabin
comparisons skip irrelevant fare families. This is automatic with the ordinary
filter flags. With a selected outbound, it verifies the unique matching summary,
reads that flight's requested fare family and applies the same early filters to
returns. The requested outbound remains control data even when output cabin filters
differ. A hard outbound-leg failure skips return loading. Captures with filters are
cached only for searches they fully cover; broader requests fetch again when needed.
Price, connection, sorting and limit filters still run after the required capture. Missing rows, active website filters, unknown products or an
unreadable panel return a diagnostic failure; never treat that as no flights.

One-way exact-product fares are USD ticket amounts per person, including taxes and
fees. No outbound selection is needed. For round trips, initial amounts are starting
round-trip USD prices per person. To load returns, select comma-separated outbound flight numbers and an exact
product: Main Basic/Classic/Extra, Comfort Basic/Classic/Extra, First
Basic/Classic/Extra, or Premium Select Classic/Extra. Example: `--outbound-flight DL3991 --outbound-fare "Main Classic"`.
Use the full name, and choose an available product from the actual results.
The tool handles Basic's acknowledgement and returns full trip totals without
selecting a return or booking. Both initial and selected-return retrieval have
passed earlier ordinary live consumer tests with the saved profile. The latest
October request exposed additional fare layouts; their live acceptance is pending.

Delta applies the fare experience to the entire trip. The outbound product is the
selection used to reach returns, not a guarantee of the final trip experience.
A different return experience may change the outbound experience and price.
Preserve this warning when recommending options; confirm the final experience
on Delta before booking. Do not add outbound and return amounts together.

Times are airport-local; precise windows, duration/layover filters and the cache
work as for other sources. Cabin comparisons are coarse: Main Basic maps to Saver;
Main Classic/Extra, Comfort and Premium Select map to Main; First maps to First.
Known mixed outbound offers retain their native product and display each advertised
cabin family. Every advertised tier and the native product tier must satisfy a cabin
comparison: First/Comfort fails `=First` but passes `>=Main`; explicit Main Basic
retains Saver restrictions. Family labels do not prove each segment’s exact fare
experience. Unknown or mixed return-label layouts still fail safely pending validation.
Exact product names retain the experience differences. Return time filters apply
after selecting an outbound.

## Profiles and session checks

An Alaska alias stays bound to its first credential-verified airline account. Use
a different alias for another account. Missing binding directs to `auth setup`;
unrelated manual browser sign-in alone cannot establish credential ownership. A
human login explicitly opened and verified by the tool has its own binding path. Routine search
handles the binding/recovery internally and never asks a runtime subagent to log in.


Profiles preserve service-issued browser sessions; they do not guarantee permanent
login. The recovery order is saved session, login-page renewal, then Keychain
automatic sign-in on confirmed sign-out, then human help for missing enrollment
or provider/OS verification. Delta/United instead verify the extension account,
then use one Keychain attempt for a signed-out, unbound or wrong-account session.
They intentionally sign out a different shared-browser account before selecting
this alias. A Delta check can return SESSION_UNCONFIRMED when its known homepage login dialog is
available. One auth login request handles the saved-credential attempt and fresh
check internally; it does not assert that the earlier session was signed out.
Other unknown account responses remain terminal, not a password retry trigger.
Device setup, Delta automatic recovery and United live bound-account retrieval are verified; other paths need their own acceptance. Never claim password submission from a session-reuse result. Read [Keychain setup and recovery](references/keychain.md)
when setup is needed. Respect the user's choice
of Remember me; its effect on United's session persistence is not yet verified.
Do not change it or claim it fixes persistence without a controlled comparison.

```text
npm run flight -- profiles --source alaska
npm run flight -- profile add --source alaska --profile lifeng_wei
npm run flight -- auth check --source alaska --profile lifeng_wei
```

Select the profile explicitly; ask if unspecified, even when only one exists.
Aliases are source-specific and contain 1–32 lowercase letters, digits, underscores,
or hyphens. Local listing reports only source/profile bindings. Profiles and caches
live outside all checkouts, under ~/Library/Application Support/Personal Assistant/
browser-profiles/SOURCE/PROFILE. The same alias is reused across updated worktrees.
Historical auth outcomes are recorded in .auth-observations.jsonl under that root;
they never replace operation-time checks. Cached searches do not check login.
`auth check` is a live diagnostic for that invocation only.
An existing profile for one source does not authorize its use with another.
Live search automatically uses the selected profile and owns its authentication
recovery. Run the search directly: do not precede it with auth check/login, inspect
pages, or coordinate a retry after login. On positive sign-out, the program tries
renewal and configured Keychain recovery once, then resumes the original search.
It permits one transient network retry across the live search operation. Ordinary
search does not open credential enrollment. Visible human login is permitted only
as the final fallback. Delta/United recognized login failures can continue on the same page; a bound
alias can also use a fresh manual page when Keychain is locked. Cached searches
retain their existing freshness rules and do not establish current authentication.

Use the separate auth commands for explicit setup or requested diagnostics only.
The testing subagent consumes the same one-call search interface; no subagent is
part of the runtime login process. Do not ask the user to run shell commands or
press Enter in a terminal. For a new, explicitly selected source/profile, run profile
add first and continue only after it succeeds. Initial Keychain enrollment is a
separate setup step; an existing profile must be reused.

Run login from the repository through the agent's execution tool. No TTY is required:

```text
npm run flight -- auth login --source alaska --profile lifeng_wei
```

The command checks the saved session and renewal first, then uses Keychain only
after confirmed sign-out, a missing/wrong account binding, or Delta’s recognized
unconfirmed-session login entry. Alaska can open native
enrollment if missing; Delta/United routine login never opens enrollment.
Keep the job ID and printed diagnostic path. Follow the existing job to completion.
A log marked running is its last checkpoint; use job status for current liveness.

Delta/United final human fallback keeps the original request pending. Relay its
actual readiness message and follow that job while the human finishes login or
verification; close the tab to cancel. The tool verifies the
selected profile before resuming, allowing the human to correct a wrong account.
Never request codes in chat, assemble an agent login loop, or start another attempt.

All airline human login and verification steps have a 10-minute window from their
first prompt. `LOGIN_TIMEOUT`: tell the user human login is still needed and this
attempt timed out after 10 minutes. Do not call this tool again automatically.
Call it again only once the user says they are available to sign in.
A locked Keychain or initial recognized verification uses a fresh manual page for
an already-bound alias; a closed challenge cannot be resumed. Missing enrollment,
invalid bindings, permission/connection failures and unknown pages remain actionable
errors. Manual website login saves its browser session, not the typed password.
For an explicitly requested manual login, use
`auth login --source SOURCE --profile NAME --interactive`. Delta/United require an
existing account binding; use secure enrollment/credential login for initial setup.
The human fallback is covered by development fixtures. United’s explicit manual
login completed live and the tool verified the account again after reopening;
this does not prove automatic password acceptance. For Alaska, interactive mode skips Keychain submission,
opens the manual flow, polls for completion and checks the
session again after reopening. Relay its actual readiness message while it is
still running; closing the login tab cancels. No Enter/done protocol is needed.

Use only validated current-run evidence. For extension logins,
recovery-password-form-action means the form was filled and clicked; it does not
prove password transmission or acceptance. Account success additionally requires a
positive account identity and a separate check. Safe diagnostics distinguish page
readiness timeouts, injection failures, permission failures and the last observed
page state. A verification request does not prove an incorrect password. Ordinary search handles
its own resumption; do not build an agent-level login/retry loop. Never request
passwords or MFA codes in chat.

If the user reports a website error, inspect safe diagnostics and stop the flow
when appropriate by cancelling its job; do not send failed/cancel text or
interpret the report as success. The profile is preserved. Diagnostics contain
bounded first-party error categories without URLs, headers, bodies or identifiers.
A network event does not prove invalid credentials or expired authentication.
PAGE_DATA_UNAVAILABLE means the page opened but required data was blocked and its
state remained unknown. Do not enroll again, submit credentials or open a visible
fallback based on this error.
A stable United login-form error logs its stage (identifier or password),
without reading entered values. Manual setup keeps waiting so the user can correct
an error; an automated attempt ends with LOGIN_FLOW_FAILED. Inspect the log before
retrying. Browser crashes and closures do not establish a failed password.

On PROFILE_MIGRATION_REQUIRED, migrate the existing stopped profile rather than
creating a replacement:

```text
npm run flight -- profile migrate --source alaska --profile lifeng_wei \
  --from /absolute/old/checkout/.data/browser-profiles
```

The agent finds the actual legacy path. Migration preserves the original and
refuses live Chrome profiles or an existing destination. Verify auth check before
retiring the original; keep existing backups. Never merge, reset or delete profiles
to resolve an error. Old checkouts need the new code to use the device-local path.

New profile locks are OS-managed and released after process death. Do not delete
.locks files; their existence does not mean busy. PROFILE_BUSY means an active OS
lock or an unresolved legacy marker. Old unversioned markers require identifying
and stopping their old process, not guessing it is dead.

## Trips with different arrival and return airports

Use two independent one-way searches when flying into one city and home from another.
For Seattle → Orlando, then Miami → Seattle, search SEA–MCO and MIA–SEA separately,
omitting `--return` in both calls. Use `--outbound-departure`/`--outbound-arrival`
for each one-way flight; `--return-*` and outbound selection flags require a round trip.
Apply hard nonstop requirements to both calls with `--stops '=0'`.

Combine compatible results across sources as separate tickets. Count nights from
the actual local arrival date at the destination, including overnight flight arrivals.
Report individual fares and the sum only when both currencies are verified and equal;
Alaska's unverified currency must remain explicit. A zero-match result after filtering
is distinct from an unsupported search or failed request. Preserve the requested airports.

## Search and local filters

Default to **Main / standard economy**, including requests for cheap flights.
Unless the user specifies a different fare or cabin preference, pass `--cabin '=Main'`
on every search, including both independent one-way legs. Prefer and quote the
source’s standard product: Alaska **Main**, Delta **Main Classic**, or United
**Economy Standard**; use that exact product when selecting an outbound. Cabin
groups are coarse, so check the native fare name as well. **Exclude Saver and
Basic Economy from searches and recommendations**, including cheap-flight lists.
If Main is unavailable, report it; do not substitute or quote a Saver/basic fare.
Honor other explicit cabin choices while preserving this exclusion.

```text
npm run flight -- search --source alaska --profile lifeng_wei \
  --origin SEA --destination SFO --depart 2026-09-06 --return 2026-09-10 \
  --stops '=0' --cabin '=Main' --outbound-departure 08:39-08:41 --limit 10
```

Use dates requested by the user. Omit `--return` for one way on all three sources; use `--points` for
Alaska points mode (Delta/United currently support cash only). Defaults are one adult and zero children; maximum six passengers.

Use `--help` for all filters. Time windows are minute-inclusive and airport-local,
including overnight windows, independently for departure/arrival on each leg.
`--cabin` uses Saver < Main < First. Unknown tiers are excluded from ordered comparisons. Known Delta mixed offers must
match every advertised tier; other unclassified mixed cabins remain excluded. Quote operators to avoid shell redirection.
Prices are per person or explicitly labeled group averages; trip scope is shown.
Currency-specific price filters exclude amounts whose currency is unverified.

Normalized captures are retained locally for one week, separated by source,
profile, exact route/dates, passengers, cash/points mode and selected outbound/fare.
A full capture can serve any local filters. A United capture narrowed during
retrieval can serve equal or narrower hard filters; a broader or incompatible
request fetches again unless another suitable capture exists. Price, airline,
layover, sort and limit filters remain local to the captured details. Treat words
such as "ideally" as preferences, not hard exclusions. `--refresh` forces a live request;
failed refreshes do not silently return stale data. Report the capture timestamp
and coverage. Initial round-trip candidates are not exhaustive return availability
or confirmed final selected-itinerary quotes. Never infer no airline flights from
zero local matches. Never invent fares or infer authentication from a cache hit.

Profile deletion requires an explicit user request and
`profile delete --source alaska --profile NAME --confirm`. It clears local browser
state, metadata, and cache; it does not revoke the session at Alaska. No booking,
purchase, hold, cancellation, check-in, account changes, or challenge bypasses.

## Failed operations

The CLI returns a short profile/source failure message, a concise reason for
login/setup and common operational failures, and an absolute temporary diagnostic-log
path. Use `run_cli` diagnostic read for that specific path when troubleshooting:
it contains an
error code, safe explanation, and operation steps, not raw browser state.
An `ACCESS_CHALLENGE` means an endpoint returned HTML challenge content instead
of flight data, even if HTTP status was 200 and login was recognized. Stop
live retries and explain that the source access challenge is unresolved; do not assert
credentials expired, recreate the profile, or try to bypass the challenge.
`NON_JSON_RESPONSE` means other unexpected HTML was returned; report that format
failure rather than inferring changed flight data or an expired login.

`SEARCH_TIMEOUT` means the search did not finish within a tool time limit. It
does not establish sign-out and does not trigger another login. Inspect the emitted
diagnostic when developing the tool; return the actionable failure to ordinary
callers. Do not silently substitute stale results.

For authentication failures, use the observed steps, not just the error code:

- `session-authenticated`: saved login was recognized; diagnose any later failure
  at its reported stage instead of asking for another login.
- `session-challenge`: stop automated attempts. This does not authorize a password
  submission. Report verification as unresolved; auth login may stop at its
  preflight too. Never claim a verification window opened unless the running tool
  emitted its readiness message.
- During search, `session-signed-out` is handled internally. `search-auth-recovery`
  starts the automatic path and `search-resumed` records its return to fetching.
  `RECOVERY_FAILED` means resumed search still found sign-out; do not run another
  auth/search loop. Report the unresolved recovery with its diagnostic path.
- `credential-missing` with `KEYCHAIN_SETUP_REQUIRED` means the selected account
  needs initial enrollment; search did not open a dialog. Use the documented native
  setup flow when completing that setup. Other setup failures concern the helper.
- `http-forbidden` or generic `AUTH_INTERACTION_REQUIRED` does not prove login
  expired. Search does not submit credentials based on these ambiguous responses.
  Report the unresolved access failure. Use standalone auth checks only when
  specifically investigating a failure, not as part of ordinary search execution.

Do not loop retries, recreate/delete profiles, or bypass challenges. Do not infer
a permanently broken profile from one failure. Logs are private temporary files and may be removed by
the OS. If logging fails, the CLI says so and still preserves the error exit code.

## Retrieve actual return choices

Alaska loads return availability after selecting an outbound flight and fare.
First inspect the initial outbound options, then use the user's chosen outbound:

```text
npm run flight -- search --source alaska --profile lifeng_wei \
  --origin SEA --destination SFO --depart 2026-09-06 --return 2026-09-10 \
  --outbound-flight AS725 --outbound-fare Main \
  --return-departure 18:20-18:22 --stops '=0' --cabin '=Main' --sort departure --limit 10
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
airline restrictions (Alaska only) currently apply to both legs. Fare comparisons concern the
combined itinerary: unknown tiers are excluded; known Delta mixed offers require every
advertised tier to match. Other unclassified mixed cabins remain excluded. Price limits
concern the per-person round-trip amount (or labeled group average), not the cost
of the return leg alone. Currency-specific cash filters remain unavailable for
amounts with unverified currency. Departure and duration sorting in return mode
use the return leg; result limits apply after filtering.
