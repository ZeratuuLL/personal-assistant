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
window open until the tool verifies sign-in. It then closes its working tab and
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
  --headed --limit 10
```

Use the user's dates. The destination must match an IHG autocomplete suggestion
exactly. An ambiguous destination fails instead of silently choosing a city or
airport. Do not guess a different location to make a query work.

Current scope is initial cash availability for **one room, zero children, and
1–4 adults** (default one adult). The tool verifies both selected dates, the
submitted destination and occupancy, and matching response dates. It joins hotel
metadata and offers by hotel code and stops before room selection or booking.
Points, multi-room bookings, children, room types and cancellation-policy filtering
are not implemented. A package name or hotel summary does not establish specific
room cancellation or breakfast terms.

Use `--name TEXT`, `--brand TEXT` and `--limit N` for local filtering. Unfiltered
normalized results are cached for 15 minutes, isolated by source, profile,
destination, dates and occupancy. `--refresh` forces a live search and does not
fall back to stale data on failure. `--json` returns the full unfiltered result.
Always report capture time and coverage. A cache hit does not check current login.

Amounts are the provider's lowest cash base amount and after-tax amount in the
returned property currency. **Their period is not yet verified**: do not call them
nightly rates, stay totals, or final booking quotes, multiply them by nights, or
compare budgets against them. Numeric price filters are intentionally unavailable.
Returned hotels are the provider's initial result set, not a claim of exhaustive
inventory. Zero local matches does not establish no hotel availability.

## Access and validation limits

Visible-browser login persistence and a live two-adult Seattle cash search have
been verified. Headless access previously received HTTP 403; use explicit
`--headed` for the working browser mode. Do not silently retry in another mode
following a challenge. `ACCESS_DENIED` does not establish expired credentials;
stop automated retries and explain the access failure. Never alter identity,
network routes, fingerprints, or security controls to bypass a challenge.

Errors include a private diagnostic-log path; inspect only that log, not raw
browser storage, account page dumps, or credentials. A busy profile must wait for
the active operation. Booking, account changes, holds, and payments are outside
this tool's scope.
