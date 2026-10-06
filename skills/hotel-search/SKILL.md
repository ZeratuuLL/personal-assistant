---
name: hotel-search
description: Search supported hotel rates and fees, compare requested stays, and connect or recover selected hotel accounts. Check live provider support; does not book rooms.
---

# Hotels

Run `npm run hotel --` from this skill's repository root. Every request needs an
explicit source (`ihg`, `hilton`, `marriott` or `hyatt`) and profile alias; ask the
user when either is missing and never infer a personal default. Use the user's
destination and dates. Use the default plain-text output; add `--json` only when
the user asks for structured data or a program consumes it.

The ordinary `search` and `compare` commands own account access. They reuse the
selected account's session, then try saved Keychain credentials when a positive
signed-out proof permits it, then offer an owned human-login tab only for a
demonstrated blocker such as missing, locked or denied credentials. Do not run a
separate authentication check before each search. Anonymous prices never satisfy
an ordinary search: a failed account proof is an error, not a public fallback.

For one room with 1–3 adults, request cash and points as needed. Run
`npm run hotel -- sources` for the capabilities installed in this checkout before
promising broader occupancy, currencies or payment types.

## Searching

```bash
npm run hotel -- search --source ihg --profile NAME \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 \
  --adults 2 --payments cash,points
```

Compare providers by repeating `--source`, with one `--profile` for all sources or
one `--profile` per source in the same order:

```bash
npm run hotel -- compare --source ihg --source hilton --source marriott --source hyatt \
  --profile NAME --destination 'Miami, FL, USA' \
  --check-in 2026-11-23 --check-out 2026-11-26 --adults 2 --payments cash,points
```

- Use the full public destination, for example `Miami, FL, USA`. Ambiguous places
  return suggestions; do not guess between them.
- Flexible dates: `--arrival-from 2026-11-23 --arrival-through 2026-11-25 --nights 2`
  replaces exact dates (at most 31 arrival dates). `--weekdays-only` excludes
  Friday and Saturday nights. Report the dates actually attempted and any not run.
- `--payments` takes `cash`, `points` and `cash_points` (default `cash,points`).
- `--cash-min` / `--cash-max` apply to the full stay for all rooms in `--currency`
  (default USD). `--points-min` / `--points-max` need `--points-program`, for
  example `'IHG One Rewards'`; program points are not money and not interchangeable.
- `--name` and `--brand` filter candidates before pricing. `--scan-limit` bounds
  hotels priced, `--limit` bounds hotels shown (default 3, maximum 10) and
  `--room-limit` bounds room types shown (default 3, maximum 10).
- `--rooms 2 --adults 2` means two adults in each room; `--room-adults 2,1` sets
  unequal rooms and `--child-ages '[[7],[]]'` gives ages per room. Use these only
  where `sources` reports support.
- `--refresh` forces live reads where a cache applies. Exact-date `search` returns
  one provider result; flexible `search` and `compare` return per-provider and
  per-stay outcomes, including partial failures.

## Reading results

- Report what the tool returned, including coverage lines and stated gaps. A
  missing rate, room or payment type means it was not returned or not verified,
  not that it is unavailable.
- Check units on every amount: per room per night, per stay, or "from" figures.
  Multiplying a nightly or one-room figure gives an estimate, not a verified stay
  or multi-room total. Never compare a nightly-from figure with a stay total.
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
  set. Summaries and room quotes are cached for 15 minutes per account, dates,
  occupancy, currency and payment scope; Marriott and Hyatt always read live.

## Providers

**IHG.** One property per search (`--scan-limit 1` for a direct search;
comparisons cap IHG at one and say so), one room, 1–4 adults, no children, USD.
Payments may be any of `cash`, `points` and `cash_points`. Cash totals include the
provider's returned taxes and mandatory fees. Points and native Points & Cash
splits come from the same offers response and are shown only after reward
arithmetic validates; additional cash fees on reward stays remain unverified.
Points & Cash purchases have their own refund terms. Missing or invalid reward
data is reported as unverified or an error with its reason, never as unavailable.

**Hilton.** Each hotel returns at most one refundable cash, one non-refundable cash
and one points quote, plus native Points & Money when returned. For one room the
tool tries up to three suitable room types in provider order; several rooms use
the first suitable type. Read each hotel's "Payments for this hotel" line: a
missing strategy is bounded absence. Refundability comes from the provider's final
payment terms. Rate names are as returned; do not infer a standard flexible rate
from a promotional name. Fee completeness may remain unverified. An all-room total
appears only when the native response confirms every selected room.

**Marriott.** The first verified hotel can return named room rates with full-stay
"Total Per Room" amounts and the provider's statement that taxes and fees are
included, with no breakdown. Requested points read the site's points mode and can
return a reward room's "Points / Stay" for the full stay; the output says whether
it is the same room as the cash rates. Additional cash taxes and fees on reward
stays are unverified; never take them from cash rates or assume zero. Other hotels
show public nightly-from cash only. Location matches the rendered destination
text; precise geocoding is unverified. Points & Cash and certificates are not
supported. One room, 1–3 adults, no children, USD.

**Hyatt.** Ordinary search requires proof of the selected account from Hyatt's
member profile response before and after retrieval. Authenticated Hyatt search has
not yet passed live acceptance. Hyatt is currently delivering empty documents,
including public pages, and searches end with `SESSION_UNKNOWN` at
`account-profile-body-empty`. That is not a signed-out result, a rejected password
or a reason to ask for login: no password is entered without a rendered form.
Report it and repeat the ordinary search later. When the route works, it covers
one room, 1–4 adults, no children, USD, with `cash`, `points` or `cash,points`;
Hyatt list amounts are leading per room-night figures, room summaries can supply
stay amounts, and additional award cash fees remain unknown. Mixed payment and
certificates are unsupported.

## Setup and account commands

All providers use the Hotels extension in the user's everyday Chrome profile.
Account aliases, connections and caches are device-local state outside Git;
passwords stay behind the native macOS Keychain Accessor. Never ask for passwords
in chat or pass them as shell arguments.

- `HOTEL_BROWSER_SETUP_REQUIRED`: run
  `npm run hotel -- browser setup --source hilton --profile NAME`. It returns an
  extension folder; the user enables Developer mode in Chrome Extensions, chooses
  Load unpacked, selects that folder and grants site access.
- `IHG_ORDINARY_ROUTE_REQUIRED`, `MARRIOTT_PUBLIC_ROUTE_REQUIRED` or
  `HYATT_PUBLIC_ROUTE_REQUIRED`: select the existing installation once with
  `npm run hotel -- browser setup --source SOURCE --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE`.
  This reuses the Chrome installation, not the Hilton account.
- `HOTEL_BROWSER_CONNECTION_REQUIRED`: open the selected Chrome profile and enable
  the extension. `HOTEL_BROWSER_UPDATE_REQUIRED`: reload the extension.
  `HOTEL_BROWSER_PERMISSION_REQUIRED` (or a provider-specific permission error):
  allow that site in the extension's site access. Keep Chrome running.
- `CREDENTIAL_WORKER_UPDATE_REQUIRED`, missing accessor or a worker/accessor update
  error: run `npm run setup:credentials`. This is not a request for new credentials.
- `auth status` reports credential enrollment; `auth enroll` changes it only when
  the user asks; `auth migrate` moves legacy records into the shared credential
  service. Hyatt's record needs membership number or username, last name and
  password.
- `auth setup` attaches a first-time account or checks an existing binding, and is
  the account-checking command that may enroll missing credentials; ordinary
  search and check never enroll them. `auth check` verifies a
  bound account. `auth attach` establishes or verifies the account connection.
- Explicit `auth login --source SOURCE --profile NAME` differs by provider:
  IHG and Hilton wait for completion in an owned login tab; keep the command
  running. Hyatt runs its account ladder and offers a human tab only when needed.
  Marriott opens the sign-in page and returns immediately; after signing in,
  run `npm run hotel -- auth attach --source marriott --profile NAME` once.
  Then repeat the original request. Ordinary search owns recovery itself.
- `npm run hotel -- browser open --source hyatt --profile NAME` opens Hyatt's
  traditional sign-in route (membership number or username, last name and
  password) for an explicit human sign-in. Do not substitute the email-first page.
- `HOTEL_SESSION_UNAVAILABLE` means the session could not be reused; it does not
  mean the saved password was rejected.

When search or setup reaches the human fallback, the same command keeps running,
waits for the owned tab to complete, verifies the account and continues once with
the original request. A login on its own is not a price result.

## Failure handling

- An access, account or setup failure stops later stays for that source and
  profile in the same request. Read the actionable error, complete the step it
  names, then repeat the original request once.
- `PRICING_UNAVAILABLE` means no verified prices were parsed; it is not proof of
  no availability. `ACCESS_DENIED` is a real provider refusal. `SITE_CHANGED` and
  `SESSION_UNKNOWN` mean an unexpected page or response. None of these justifies
  another login, a password attempt or a mode switch.
- Never repeat a password submission whose effect is unknown. The tool suppresses
  it until `auth reauthorize`.
- Do not switch browser modes after a refusal, launch a managed browser, copy
  cookies or browser profiles, change fingerprints or attempt verification
  bypasses.
- The tool closes only the tabs it owns. Preserve unrelated user tabs, login data
  and browser settings.

## Current acceptance

IHG and Hilton have passed live saved-credential recovery and authenticated price
retrieval. Marriott has passed a live search in which the saved-credential
submission was acknowledged, the selected account was verified before and after
retrieval and prices were returned; the acknowledgement and post-check do not by
themselves prove direct server-side password acceptance. Hyatt authenticated search is
experimental and outside the accepted IHG, Hilton and Marriott scope (see above).
