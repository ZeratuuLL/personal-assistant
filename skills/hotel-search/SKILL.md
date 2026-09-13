---
name: hotel-search
description: Search IHG hotel availability with explicit source and profile selection, local name/brand filters, and cached results; set up or check saved browser sessions. Does not book rooms.
---

# Hotels

Use `npm run hotel --` from this skill's repository root. IHG (`ihg`) is the first
implemented source. Require an explicit source and profile; ask when unspecified.
Never reuse another identity or infer a personal profile name from these examples.
Install locked dependencies with `npm ci` if needed. The initial browser launcher
requires Google Chrome on macOS.

## Sessions

```bash
npm run hotel -- profiles --source ihg
npm run hotel -- auth check --source ihg --profile NAME
npm run hotel -- auth login --source ihg --profile NAME
```

Reuse the selected saved session first. A live search checks authentication during
the operation; a separate manual auth check is not required before every request.
If IHG requires authentication, try an explicitly configured credential source
through the normal login flow before asking the user to sign in. This version has
no password-provider integration: do not claim it can recover a password from
saved cookies or that a credential fallback exists without configuration. Human
sign-in is the fallback when credentials are unavailable or user verification is
required. Do not ask the user to paste credentials into chat.

Browser locks, cleanup failures, and missing background readiness are operational
errors, not evidence that authentication expired. Diagnose those separately while
preserving saved login data. A stored SSO cookie proves session data exists; the
site must still accept it. A recognized account can still require a password for
full sign-in.

Tools create the explicitly selected profile if missing. Private state stays in
ignored `.data/hotels/ihg/<profile>/`, shared by harnesses in this checkout.
Login opens a dedicated browser. The user enters credentials and completes
verification there; never request passwords, cookies, or MFA codes. Leave the
window open until the tool verifies sign-in. Manual login has no time limit;
closing the login tab cancels it. After verification it closes its working tab and
its own browser process. Chrome session restoration preserves session cookies;
Playwright's extra startup tab is disabled and a lone blank startup tab is reused
for manual login. Cleanup closes the operation's tab and its login popups,
preserving other saved tabs unless clearing them was explicitly requested.

Background setup requires an empty saved window session: Chrome otherwise
restores old windows when the first background page is created. The tool records
that prerequisite only after a connected browser exits cleanly with zero tabs.
This local record checks session-file metadata, not credentials or auth status;
changes made by another browser use invalidate it. `BACKGROUND_SETUP_REQUIRED`
stops before launching a background browser. Normal visible login prepares a
new or already-empty profile. `SAVED_TABS_PRESENT` means sign-in succeeded but old
tabs prevent quiet startup. Ask before clearing them, then run:

```bash
npm run hotel -- auth login --source ihg --profile NAME --clear-saved-tabs
```

This explicit setup action clears saved tabs only in the selected dedicated
profile, preserves browser login data, and opens visible login. Other browser
profiles are untouched. Never clear other sessions' tabs as an automatic retry.

Login checks follow redirects and immediate login popups. Closing the window
before verification gives `BROWSER_CLOSED`, not proof of failed authentication.
`SIGNED_OUT` requires visible signed-out evidence after the observation window.
`SESSION_UNKNOWN` is inconclusive. Saved metadata alone never proves login.

## Search

```bash
npm run hotel -- search --source ihg --profile NAME \
  --destination 'Seattle, Washington, United States' \
  --check-in 2026-10-15 --check-out 2026-10-17 --adults 2 \
  --limit 3 --room-limit 3
```

Use the user's dates. Exact autocomplete destinations or an unambiguous city
shorthand are accepted. Ambiguous cities fail instead of selecting a location.

Search supports **one room, zero children, and 1–4 adults** (default one adult).
It verifies selected dates, destination, occupancy, and response dates, then joins
hotel addresses and offers by hotel code. It opens room availability without
selecting a room or making a reservation.

Results compare the lowest room-only refundable and non-refundable cash rates
for each room type, plus points-only reward nights when returned. Paid breakfast,
meal and other packages are excluded. A missing alternative means no eligible
offer was returned, not proof that the hotel never offers it. Refundability is
subject to the returned cancellation terms; deadlines use hotel local time.

Cash quotes show average nightly cost including hotel fees before taxes and the
provider's full-stay total including taxes and fees. Fee breakdowns are **already
included in that total**: never add them again. JSON includes amounts, inclusion
in the base rate, charge rules, and payment-at-hotel information when supplied.
This is a captured availability quote, not a guaranteed final checkout price.

Reward quotes show points per stay and average per night. Never treat confidential
cash amounts in reward offers as guest cash prices. Additional reward-night cash
charges remain unverified. Return the accompanying property fee descriptions
(amenity/resort fees and related taxes, frequency and calculation rules) and source
link so the agent can investigate or calculate a clearly labeled estimate. Do not
assume cash-rate fees apply to rewards, assume zero fees, or present a definitive
cash-versus-points valuation before resolving those charges.

Use `--name TEXT`, `--brand TEXT`, `--limit N` and `--room-limit N`. Defaults show
three hotels with three room types each; limits accept 1–10. Hotel summaries and
room quotes cache for 15 minutes, isolated by source, profile, destination, dates,
occupancy and hotel. `--refresh` forces live requests without stale fallback.
`--json` returns the full hotel list, with room quotes for the selected hotels.
Always report capture times and coverage. Cached results do not verify login.
The initial hotel list is not exhaustive inventory; zero local matches does not
establish no availability.

## Access and validation limits

Visible-browser login persistence and live Seattle room searches have been
verified. Searches and auth checks run headlessly by default, like Alaska, and
reuse the selected profile without opening a window. Manual login is visible;
`--headed` explicitly opens a browser for troubleshooting. Headless IHG access
previously received HTTP 403, so do not claim headless availability without a
successful live result. Do not silently retry in another mode
following a challenge. `ACCESS_DENIED` does not establish expired credentials;
stop automated retries and explain the access failure. Never alter identity,
network routes, fingerprints, or security controls to bypass a challenge.

An opt-in `--background` mode is under validation. It launches Chrome hidden on
macOS, uses background pages, and reuses the same local profile. A Dock icon and a
localhost debugging port exist while it runs. It needs no extension or
agent-specific setup. Three synthetic restarts verified session-cookie retention,
same-tab navigation, form interaction, owned-tab cleanup and process shutdown
without observed windows or focus changes. **Live acceptance has not passed**:
the saved-profile check showed signed-out controls and Chrome became visible.
An instrumented run localized that visibility to deferred saved-window restoration
before any IHG navigation. The setup prerequisite now blocks that unprepared
profile before a browser starts. A later saved-session retry loaded the existing
SSO cookie in ordinary and background Chrome, with no observed windows, focus
changes, crashes, or leftover processes. IHG showed signed-out controls and its
normal Sign In flow required a password. That verifies browser reuse mechanics,
not authenticated search; real account acceptance remains pending.
Site-created popups can also unhide Chrome and steal focus. Do not use this mode
as a proven quiet-search solution or automatically retry it after a failure.
Manual login remains visible. `--background`, `--headed`, and `--headless` are
mutually exclusive.

The opt-in local regression is
`HOTEL_BACKGROUND_TEST=1 node --import tsx --test packages/hotel-harness/test/background-browser.test.ts`.
It uses a temporary profile and macOS window observation (requires the Swift
compiler for the test helper); ordinary operation does not require Swift.

Errors include a private diagnostic-log path; inspect only that log, not raw
browser storage, account page dumps, or credentials. A busy profile must wait for
the active operation. Booking, account changes, holds, and payments are outside
this tool's scope.
