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
npm run hotel -- auth login --source ihg --profile NAME
npm run hotel -- auth check --source ihg --profile NAME --headed
```

Tools create the explicitly selected profile if missing. Private state stays in
ignored `.data/hotels/ihg/<profile>/`, shared by harnesses in this checkout.
Login opens a dedicated browser. The user enters credentials and completes
verification there; never request passwords, cookies, or MFA codes. Leave the
window open until the tool verifies sign-in. Manual login has no time limit;
closing the login tab cancels it. After verification it closes its working tab and
its own browser process. Chrome session restoration preserves session cookies;
Playwright's extra startup tab is disabled to prevent tab accumulation. Cleanup
closes only the operation's tab, preserving other saved tabs.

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

Errors include a private diagnostic-log path; inspect only that log, not raw
browser storage, account page dumps, or credentials. A busy profile must wait for
the active operation. Booking, account changes, holds, and payments are outside
this tool's scope.
