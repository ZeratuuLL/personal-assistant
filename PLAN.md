# Alaska Flight Harness Plan

## Agreed direction (updated September 5, 2026)

Build a TypeScript library and CLI that owns browser automation, parsing, and
concise plain-text output. A small shared skill invokes it. Routine operation
uses headless Chrome without screenshots, image interpretation, coordinate clicks,
or page dumps in agent context. Typed objects remain internal; callers do not
need to parse JSON. Alaska is the initial provider.

Authentication uses **manual sign-in followed by persistent browser sessions**.
This supersedes the earlier plan for Keychain password setup, automated credential
submission, and optional TOTP. The harness does not collect, store, or submit login
credentials. The user completes sign-in and challenges in a dedicated browser.
Chrome's cookies and local storage persist per profile for later headless use.
When the session expires or verification is required, the user repeats manual login.
Chrome retains its native OS storage protection; browser security is not weakened.

## Current implementation

- Strict CLI parsing, route/date/passenger validation, stable error exit codes.
- Explicit profile aliases, creation, listing, deletion with `--confirm`, and locks.
- Separate private directories under ignored `.data/browser-profiles/alaska/`.
- `auth login --profile NAME`: opens visible Chrome, waits for the user's terminal
  confirmation, verifies sign-in, then closes Chrome to save browser state.
- `auth check --profile NAME`: opens the same profile headlessly and checks explicit
  sign-in/sign-out evidence. Generic account links do not establish authentication.
- No credential setup, Keychain secret reads, automated login, or raw page probe
  exposed through the CLI.
- Normalized internal flight types and concise text renderer.
- `search` parses initial flight candidates, applies local filters, and caches
  unfiltered results for one week. Use `--refresh` for a live request.
- Unit tests and an opt-in, intercepted-page Chrome test for persistence, profile
  isolation, and authentication evidence. No test account credentials are used.
- Python helpers run in a repo-local uv environment, using `uv run python`.

## Usage

```bash
npm run flight -- profile add --source alaska --profile personal
npm run flight -- auth login --source alaska --profile personal
npm run flight -- auth check --source alaska --profile personal
npm run flight -- profiles --source alaska
npm run flight -- search --source alaska --profile personal --origin SEA --destination LAX \
  --depart 2026-10-15 --return 2026-10-20 --adults 1 --children 0 --points
```

Login must run in the user's interactive terminal. Keep the browser open after
sign-in and press Enter in the terminal. Completion is verified independently.
Aliases contain 1–32 lowercase letters, digits, underscores, or hyphens. Select
an alias explicitly, even when only one exists; do not infer identity. Deleting a
profile clears only its local session and does not revoke it at Alaska.

## Live exploration findings

The public search form loads in headless Chrome and exposes semantic trip type,
airport, date, passenger, and points controls. Exact airport matching matters:
“Seattle Area” appears above SEA. Date inputs use shadow DOM and can be visually
hidden, so filling a generic visible textbox can accidentally fill the discount
code. Date filling was subsequently verified with the exact date placeholders.

The public login URL presented a CAPTCHA before credential fields. The probe
stopped without solving it. A real successful manual login and subsequent saved
Alaska session reuse remain unverified and require the user's participation.
Authentication currently uses visible Sign out / Log out evidence on Alaska's
own origin, with no simultaneous Sign in control. Unknown page layouts fail
closed and may require selector updates against a manually authenticated session.

## Next steps

1. User completes manual login for a chosen alias; verify headless reuse and update
   signed-in selectors if the actual account menu differs.
2. Finish one-way cash search form interaction and parse live result cards. Use
   semantic DOM or stable browser response data, with no token replay. Avoid making
   undocumented endpoints the sole implementation without reviewing stability.
3. Verify accurate flight numbers, local times, connections, cabins, fare totals,
   currency, availability, and warnings against the displayed results.
4. Add round trips, authenticated points searches, passenger counts, and member fare
   indicators. Do not present separately priced one-ways as a round-trip quote.
5. Add empty results, redirects, challenges, rate limiting, and site-change tests.
6. Add conservative global rate controls and bounded retries for transient
   navigation failures only. Do not retry CAPTCHA or unsupported verification.
7. Validate two independent real profiles and session expiry recovery.

## Boundaries and remaining limitations

- No booking, purchase, hold, cancellation, check-in, or account changes.
- No CAPTCHA/MFA circumvention; the user handles challenges in the visible browser.
- Do not read, log, export, or sync authenticated browser data. No screenshots,
  traces, raw account text, or token-bearing URLs in normal output.
- Per-profile locks reject concurrent use. Crashes may leave stale locks; only
  remove one after confirming the harness and dedicated Chrome are stopped.
- Login confirmation currently waits for the user in a terminal. Interruptions
  should be followed by checking that the dedicated Chrome process has closed.
- Website terms review remains needed before sustained or scheduled operation:
  https://www.alaskaair.com/content/legal/website-terms-of-use
- Do not claim fares until extraction works; availability can change until ticketed.

## Validation

```bash
npm test
npm run check
npm run build
FLIGHT_BROWSER_TEST=1 npm test
```

The opt-in browser test uses intercepted local fixtures and temporary profiles;
it validates persistence mechanics, not real Alaska login acceptance. Live account
acceptance remains a separate manual step. No secrets belong in committed fixtures.

## Source registry and local filtering update

There is no default source. Use `npm run flight -- sources` to list adapters,
then specify `--source alaska` for profile, authentication, and search commands.
Only Alaska is implemented. `--provider` is accepted as an explicit alias.
Source-specific profile directories contain `.harness-profile.json` with the alias,
source binding only. No persistent health flags or check timestamps are used.
Existing directories remain compatible; no browser data is moved.

Initial response parsing, minute-level local filters, and a one-week unfiltered
cache are implemented. `--refresh` bypasses the cache. Cache hits never establish
current authentication. Currency and exhaustive return choices remain unverified.
This supersedes earlier notes saying result extraction is entirely unimplemented.

Failures return a short profile/source message and a private temporary diagnostic
log path. Logs contain stable error codes and operation steps, without raw browser
errors, credentials, tokens, or page content. `auth check` applies only to its live
invocation; profile listings do not claim that a session works.

## Return-choice implementation (September 5, 2026)

Public headless example: SEA–SFO September 6–10. Selecting AS 725/Main opens a
refundable-fare offer; Continue with flights proceeds without the upsell. The
browser then posts to /search/api/flightresults, returning a plain JSON object
with 45 return rows. Ten were nonstop, ranging from 06:00 to 20:53. Each row's
allSegments contains the selected outbound and that row's return. The page says
fares are round-trip per passenger, including taxes and fees. No return was selected
and no cart or booking was created. Raw example responses remained private in /tmp;
only an allowlisted four-row fixture was added to tests.

Implemented explicit --outbound-flight / --outbound-fare selection, semantic UI
selection including Show more results, and browser-owned response capture. No
authentication token replay or direct standalone private-API client was added.
The parser verifies direction, dates, and the fixed outbound in every row. Cache
version 2 separates initial results and different outbound/fare selections.

Live public implementation test retrieved all 45 response rows. Fixture tests
cover an 18:20–18:22 window matching AS 758 at 18:21, mismatched responses, and
cache separation. The saved account requires manual login; authenticated acceptance
is still pending. Currency verification and exhaustive outbound/fare enumeration
remain separate work, and no checkout price guarantee is claimed.
