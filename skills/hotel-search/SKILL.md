---
name: hotel-search
description: Search supported hotel rates and fees, compare requested stays, and connect or recover selected hotel accounts. Check live provider support; does not book rooms.
---

# Hotels

Run `npm run hotel --` from this skill's repository root. Every request needs an
explicit source (`ihg`, `hilton` or `marriott`) and profile alias; ask the
user when either is missing and never infer a personal default. Use the user's
destination and dates. Use the default plain-text output; add `--json` only when
the user asks for structured data or a program consumes it.

The ordinary `search` and `compare` commands own account access. They reuse the
selected account's session, then try saved Keychain credentials when a positive
signed-out proof permits it, then offer an owned human-login tab only for a
demonstrated blocker such as missing, locked or denied credentials. Do not run a
separate authentication check before each search. Anonymous prices never satisfy
an ordinary search: a failed account proof is an error, not a public fallback.

Use one room with 1–3 adults and no children. Other occupancy and Hyatt are not
supported. Request cash and points as needed; run `npm run hotel -- sources`
for provider-specific currency and payment support.

## Searching

```bash
npm run hotel -- search --source ihg --profile NAME \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 \
  --adults 2 --payments cash,points
```

Compare providers by repeating `--source`, with one `--profile` for all sources or
one `--profile` per source in the same order:

```bash
npm run hotel -- compare --source ihg --source hilton --source marriott \
  --profile NAME --destination 'Miami, FL, USA' \
  --check-in 2026-11-23 --check-out 2026-11-26 --adults 2 --payments cash,points
```

`compare` searches distinct providers concurrently and each provider's stays one at a
time; do not start parallel searches or recovery loops yourself.

- Use the full public destination, for example `Miami, FL, USA`. Ambiguous places
  return suggestions; do not guess between them.
- Flexible dates: `--arrival-from 2026-11-23 --arrival-through 2026-11-25 --nights 2`
  replaces exact dates (at most 31 arrival dates). `--weekdays-only` excludes
  Friday and Saturday nights. Report the dates actually attempted and any not run.
- `--payments` takes `cash`, `points` and `cash_points` (default `cash,points`).
- `--cash-min` / `--cash-max` apply to the full stay for the room in `--currency`
  (default USD). `--points-min` / `--points-max` need `--points-program`, for
  example `'IHG One Rewards'`; program points are not money and not interchangeable.
- `--name` and `--brand` filter candidates before pricing. IHG, Hilton and Marriott
  attempt every provider-observed matching hotel within their distance boundary;
  none has a property-count selection limit. `--limit` bounds hotels shown (default 3, maximum 10) and
  default text shows the cheapest rate per payment per hotel. `--all-rates`
  lists every room type and its rates for each shown hotel (every source);
  `--room-limit N` (maximum 10) does the same, capped at the N cheapest room types.
- `--max-distance NUMBER --distance-unit mi|km` sets each provider's
  provider-reported straight-line boundary from the resolved destination. Both
  flags are required together. Each provider defaults to exactly 30 provider miles
  (48.28032 km). IHG and Hilton allow at most 100 mi (160.9344 km); Marriott
  allows at most 50 mi (80.4672 km). In a comparison the boundary applies
  independently to every target.
- IHG, Hilton and Marriott reserve the end of their bounded live operation for the mandatory final
  account proof and owned-tab cleanup. If that reserve is reached, remaining
  distance-selected hotels are reported as unattempted, the closed scan-stop
  reason is `time-budget`, and payment coverage is explicitly partial.
- `--refresh` forces live reads where a cache applies. Exact-date `search` returns
  one provider result; flexible `search` and `compare` return per-provider and
  per-stay outcomes, including partial failures.

## Reading results

- Report what the tool returned, including coverage lines and stated gaps. A
  missing rate, room or payment type means it was not returned or not verified,
  not that it is unavailable.
- Check units on every amount: per room per night, per stay, or "from" figures.
  Multiplying a nightly or one-room figure gives an estimate, not a verified stay
  total. Never compare a nightly-from figure with a stay total.
- Report whether taxes and fees are included as stated. Add a fee only when its
  amount, basis and exclusion from the quoted total are established; never add
  included fees twice. Unknown fees are unknown, not zero.
- A hard cash budget excludes offers whose applicable total is unverified.
- Displayed member or promotional rates do not establish booking eligibility.
- For a `points` offer, a `cash.amount` or `cash.total` is payable in addition to
  the points, not a conversion value. In mixed offers, `points.amount` is the
  points cost; `mixed.pointsPurchased` is not that cost. Never synthesize a
  points-and-cash split or a reward price, and never present confidential cash
  amounts embedded in reward offers as guest prices.
- Cancellation deadlines are as displayed; do not assume a 24- or 48-hour cutoff
  or a time zone that is not stated. Only explicit non-refundable wording
  establishes non-refundable.
- Results are captured quotes, not guaranteed checkout prices. Reference links are not booking
  links. No booking, payment or account change is supported.
- Hotel lists are not exhaustive and price ranking applies only within the priced
  set. IHG discloses when the provider's 120-row catalog response cap is reached;
  that cap is not a tool selection limit. It also states whether the provider
  catalog request used the requested radius or an opaque provider-defined extent;
  the latter is postfiltered by distance but may omit other in-boundary properties.
  Hilton may reuse matching profile-bound quotes for 15 minutes; IHG and
  Marriott read live. Switching Hilton accounts in the same Chrome profile
  during that window can reuse the previous account's quotes; use `--refresh`
  after an account switch when a live account-specific quote is required. Report
  the returned freshness and cache status.

## Providers

**IHG.** Every observed matching property within 30 provider miles is selected;
unknown-distance properties are excluded and
coverage states catalog, matching, within-boundary, unknown-distance, selected,
attempted, priced, no-verified-price, failed and unattempted counts, plus whether
the catalog extent was governed by the requested radius. Results with verified stay totals
rank by the requested cash or points objective, then distance and name; unverified
totals follow verified totals. One room, 1–3 adults, no children, USD.
Payments may be any of `cash`, `points` and `cash_points`. Cash totals include the
provider's returned taxes and mandatory fees. Points and native Points & Cash
splits come from the same offers response and are shown only after reward
arithmetic validates; additional cash fees on reward stays remain unverified.
Points & Cash purchases have their own refund terms. Missing or invalid reward
data is reported as unverified or an error with its reason, never as unavailable.

**Hilton.** Every suitable room type's rates are read and every rate plan is
listed (cash, points; retail, member, special and package rates labelled; rates
not bookable by the user are left out). Only the cheapest refundable cash,
non-refundable cash, points and Points & Money rate per hotel has a verified
total; every other rate is "as listed" (Hilton's room-list amount, per night
before taxes when the verified rate showed that unit; taxes, fees and the
cancellation deadline are not listed). The default output shows the cheapest rate
per payment per hotel; `--all-rates` lists every room type and its rates. A room
type not read within the page's pricing window is reported as not read, never as
unavailable. Read each hotel's "Payments for this hotel" line: a
missing strategy is bounded absence. Refundability of verified rates comes from the provider's final
payment terms. Rate names are as returned; do not infer a standard flexible rate
from a promotional name. Fee completeness may remain unverified. A stay total
appears only when the native response confirms the selected room and stay.
Hilton selects every observed matching property within 30 provider miles, excludes
unknown-distance properties, and discloses its opaque provider-defined extent and
150-row provider catalog cap. Properties left untouched by a time or provider stop
are reported as unattempted coverage. A result omitted only after its native read
because the aggregate result budget was reached remains an attempted failure.
Neither case is hidden behind a property-count limit.

**Marriott.** Marriott follows the provider's native distance order across verified
result pages and selects every observed property inside the requested boundary;
properties without validated distance are excluded and counted. A bounded live
operation can leave selected properties unattempted, which is disclosed. Each
attempted hotel can return named room rates with full-stay
"Total Per Room" amounts and the provider's statement that taxes and fees are
included, with no breakdown. Requested points read the site's points mode and can
return a reward room's "Points / Stay" for the full stay; the output says whether
it is the same room as the cash rates. Additional cash taxes and fees on reward
stays are unverified; never take them from cash rates or assume zero. Other hotels
show public nightly-from cash only. Location matches the rendered destination
text; precise geocoding is unverified. Points & Cash and certificates are not
supported. One room, 1–3 adults, no children, USD.

## Setup and account commands

All providers use the Hotels extension in the user's everyday Chrome profile.
Provider logic runs locally in the CLI; the extension is a pass-through.
Profiles, connections, sign-in attempt records and caches are device-local state
outside Git; passwords stay behind the native macOS Keychain Accessor. A profile
selects saved credentials and a Chrome state, not a provider account: any session
signed in to that Chrome profile is used. See the
[saved-state contract](../../docs/device-local-state.md#hotel-state-contract) for
installation routes and the sign-in attempt record. Never ask for passwords
in chat or pass them as shell arguments.

- `HOTEL_BROWSER_SETUP_REQUIRED`, `HOTEL_BROWSER_UPDATE_REQUIRED` or a missing
  connector: the user deliberately runs
  `npm run hotel-connector -- install|upgrade --root ROOT --profile NAME --build SHA256 --worker <PersonalAssistantWorker.app> --worker-sha256 <sha256 of its Contents/Resources/worker/entry.js>`
  (the signed credential worker). On macOS it opens its reload and installation
  pages in Chrome when possible, and prints or prompts for the manual Chrome step
  when opening fails or the first unpacked load is required. There is one
  installation per device; install a dev version with `upgrade`.
  `restore-backup --from DIR` reinstalls a saved extension backup; restoring a 1.0
  backup opens its reload page when possible, falls back to asking for a manual
  reload, and checks the connection before reporting success. A 0.3 backup only
  prints the Reload instructions.
  `npm run hotel -- browser setup --source hilton --profile NAME` is a read-only
  installation diagnostic that also records the Hilton settings; it installs and
  updates nothing, and tool runs never pair.
- `IHG_ORDINARY_ROUTE_REQUIRED` or `MARRIOTT_PUBLIC_ROUTE_REQUIRED`: select the
  existing installation once with
  `npm run hotel -- browser setup --source SOURCE --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE`.
  This records a route to the Chrome installation, not the Hilton account. It
  neither updates the extension nor checks the provider session.
- `HOTEL_BROWSER_CONNECTION_REQUIRED`: open the selected Chrome profile and enable
  the extension. Use Chrome Extensions Retry only for a load error.
  When nothing connects, the CLI opens the extension's wake page once and retries;
  `HOTEL_EXTENSION_NOT_STARTED` means Chrome still did not start it: click Reload on
  Personal Assistant — Hotels in chrome://extensions (no upgrade or re-pair).
  `HOTEL_BROWSER_ADMISSION_TIMEOUT`: connected but not admitted; let other hotel
  commands finish, then repeat.
  `HOTEL_BROWSER_PERMISSION_REQUIRED` (or a provider-specific permission error):
  allow that site in the extension's site access. Keep Chrome running.
- `CREDENTIAL_WORKER_UPDATE_REQUIRED` or missing shared Keychain support: run
  `npm run setup:credentials`. Routine setup updates the worker and preserves an
  existing native accessor. It does not reload Chrome, sign in or enroll
  new credentials. `KEYCHAIN_ACCESSOR_UPDATE_REQUIRED` requires deliberate native
  upgrade maintenance; see [accessor packaging](../../packages/credential-accessor/README.md#packaging-and-installation).
- `auth status` reports credential enrollment; `auth enroll` changes it only when
  the user asks; `auth migrate` moves legacy records into the shared credential
  service.
- `auth check` verifies that the profile's Chrome session is signed in. There is no
  account registration, confirmation page or credential enrollment.
- Every live hotel call, including search, compare, account checks and cached Hilton
  searches, uses the same order: current saved session, at most one Keychain password
  attempt on fresh positive signed-out evidence, then one bounded owned-tab human
  fallback when needed. Keep the command running during the human wait. Only a fresh
  proof after either recovery layer permits work.
- `auth login --source SOURCE --profile NAME` uses that same policy; it has no extra
  allowance. A later independently requested command starts fresh, but the tool and
  agent never reissue a command or password attempt automatically.
- `LOGIN_UNCONFIRMED` means the saved sign-in did not produce a verified session.
  `VERIFICATION_REQUIRED` means the site asks for verification. Neither means the
  password was wrong.

A login on its own is not a price result.

## Failure handling

- An access, account or setup failure stops later stays for that source and
  profile in the same request. Read the actionable error and complete any setup
  step it names. Repeating the request afterwards is the user's own choice; never
  reissue it automatically to obtain another sign-in attempt.
- `PRICING_UNAVAILABLE` means no verified prices were parsed; it is not proof of
  no availability. `ACCESS_DENIED` is a real provider refusal. `SITE_CHANGED` and
  `SESSION_UNKNOWN` mean an unexpected page or response. None of these justifies
  another login, a password attempt or a mode switch.
- Never repeat a password submission within an invocation. The tool records every
  saved attempt before it is sent; only a later independently requested command may
  start a fresh sequence.
- Do not switch browser modes after a refusal, launch a managed browser, copy
  cookies or browser profiles, change fingerprints or attempt verification
  bypasses.
- The tool closes only the tabs it owns. Preserve unrelated user tabs, login data
  and browser settings.
