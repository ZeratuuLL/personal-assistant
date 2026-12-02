---
name: hotel-search
description: Browse supported hotels in layers (hotels in an area, chosen hotels' amenities and room types, chosen rooms' rates and fees) and read points balances. Does not book rooms.
---

# Hotels

Every command below is the complete line to run from the repository root. It
starts with `bin/run_cli`; run it as written, with your own values, and never
run the part after `bin/run_cli` by itself. When a JSON document follows a
command, it is that command's input: in a shell, pass it on standard input
with a here-document. `bin/run_cli --list` shows the supported commands and
parameters. [The guide](../../packages/run_cli/README.md#assistant-use)
explains results, long-running jobs and diagnostics.
Read returned results directly; keep private output out of temporary files and
checkouts.

Audience: an agent driving the hotel tools for the user. Use `bin/run_cli npm run hotel -- …`
commands to find hotels for a place and stay, look into the ones the user
cares about and read their room rates. It never books.

Providers: `ihg`, `hilton` and `marriott`.

Scope: one room, 1–3 adults (`--adults` is required), no children. Prices in USD
only (`--currency` other than USD is refused). `--payments`
takes `cash`, `points`, `cash_points` (default `cash,points`; `cash_points` is IHG and
Hilton only and is dropped for Marriott).

## Workflow

Browse the way a person uses the site, one level at a time; each level prints what
that decision needs and nothing is fetched ahead.

1. `search`: which hotels are in the area. Name, location, distance and starting
   price exactly as the results page shows them, plus a coverage line. IHG's cards
   show an address; Hilton's and Marriott's show none (`location not shown`).
2. `open`: the chosen hotels. Address, amenities and policies (parking,
   breakfast, pool, fees as the hotel page states them), a parking and amenities
   summary, and the room-type names. No prices.
3. `rooms`: chosen hotel + room pairs, across hotels and providers. A
   summary line, room features and every rate with label, amount, unit, tax
   wording, cancellation and payment options. Add `verify` to a pair for the
   site's deeper read of chosen rates.
4. `points`: each named account's points balance, read live.

Every command names its providers with `--source S --profile P`, repeated per
provider in order, or several `--source` with one `--profile` for all; up to three
distinct providers. They run in parallel and the output has one
`## Provider (profile P)` section each; a failed provider shows its error in its
section and the others stand. Add `--json` only when a program consumes the output.

## Worked example

Hotel, room and rate names below are illustrative; always copy what the tool prints.

Search all three providers:

```text
bin/run_cli npm run hotel -- search --source ihg --source hilton --source marriott --profile personal \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 --adults 2
```

Each section prints `Query (pass as --query): {...}`. Pass that JSON unchanged to
every later command for this stay; below, `Q` stands for
`'{"destination":"Miami, FL, USA","checkIn":"2026-11-23","checkOut":"2026-11-26","adults":2,"currency":"USD","payments":["cash","points"]}'`.
Report names, distances and starting prices with their wording; pick hotels by the
user's criteria and ask when nothing narrows the list.

Open the shortlist, three providers in one command:

```text
bin/run_cli npm run hotel -- open --source ihg --source hilton --source marriott --profile personal --query Q \
  --hotels '[{"source":"ihg","hotel":"InterContinental Miami"},{"source":"hilton","hotel":"Hilton Miami Downtown"},{"source":"hilton","hotel":"Conrad Miami"},{"source":"marriott","hotel":"JW Marriott Marquis Miami"}]'
```

Rooms for hotel A room X and hotel B room Y:

```text
bin/run_cli npm run hotel -- rooms --source ihg --source hilton --profile personal --query Q \
  --rooms '[{"source":"ihg","hotel":"InterContinental Miami","room":"1 King Classic"},{"source":"hilton","hotel":"Hilton Miami Downtown","room":"1 King Bed"}]'
```

Verify a rate before recommending it: send the pair again with the rate label
exactly as `rooms` printed it. The rates saved by that `rooms` command stand (`Rates
as listed at …`); only the site's deeper read runs, and each `Verify LABEL:` line
gives its evidence (Hilton: payment totals; IHG: the rate's details dialog, for cash
rates; Marriott: Rate Details) or says why there is none:

```text
bin/run_cli npm run hotel -- rooms --source hilton --profile personal --query Q \
  --rooms '[{"source":"hilton","hotel":"Hilton Miami Downtown","room":"1 King Bed","verify":["Flexible Rate"]}]'
```

Points:

```text
bin/run_cli npm run hotel -- points --source ihg --source hilton --source marriott --profile personal
```

Recommend with provider, hotel, address (from `open`), room, rate label, dates,
adults, amount with its unit and label, and what was verified. Compare providers
yourself; the tool never compares across providers.

## Rules

- `--source` and `--profile` are always required. Ask the user for the profile when
  unknown; never infer a default.
- Names are copied exactly as printed: hotels from `search`, rooms from `open` under
  that hotel, rate labels from `rooms` for that pair. Matching ignores only case and
  spacing. Never use numbers, partial names or provider codes. A name printed with a
  qualifier (`Name — …`, `Label [...]`) is selected with it.
- Inputs are lists: `--hotels` and `--rooms` take JSON arrays whose entries each
  name their `source`; every provider in the command needs at least one entry. A
  room always names its hotel.
- One search is one place, one stay and one guest count. A new place, dates or
  guests means a new `search`. Flexible dates
  (`--arrival-from D --arrival-through D --nights N [--weekdays-only]` instead of
  `--check-in/--check-out`, at most 31 arrivals) print one query per arrival date;
  continue with that date's query.
- Optional search filters `--max-distance N --distance-unit mi|km` (together),
  `--name TEXT` and `--brand TEXT` become part of the query.
- Repeating an identical command within 60 minutes is answered from the cache
  (`Saved at …: … no page was loaded.`). That is also how to recover a lost output:
  repeat exactly the same command. Only complete results are saved: from an `open`
  or `rooms` list, only the hotels or pairs that were read completely, saved as a
  request for just those. Repeating the original list then reads it live again; run
  the printed `Retry:` line instead, which names only what was not read. `points` is
  always live.
  `open` and `rooms` need their parent level saved within the last 60 minutes, and
  `verify` needs the pair's `rooms` result; a verify result expires with the rates
  it builds on.
- Use `--refresh` only when the user asks for fresh prices.
- Never run two commands naming the same provider at once; wait for it to return.
  Different providers may run in parallel, preferably in one command.
- Open the shortlisted hotels in one `open` with all of them in `--hotels`,
  not one command per hotel: each command signs in again and adds page loads. It
  takes about 20 seconds per hotel. Keep the running job and follow its status
  until it finishes; cancel that job if the user asks to stop.
- Read the coverage lines. "Not read" (a hotel, a room, or results beyond what was
  read) differs from "no price shown" (the page showed no price); neither means
  unavailable. IHG and Marriott read only the results their pages render first; the
  coverage line says so.
- A hotel or pair printed `not read` did not stop the others. If the user still
  needs it, run the printed `Retry:` command once; it names only what was not read.
- One page may take 20 s by default. An item (a hotel, a pair, a flexible-date stay)
  whose page took longer prints `timed out: a page took over N s`; the other items
  stand, and its `Retry:` line adds a longer `--page-timeout SECONDS` (1-120; at
  120, the maximum, the output says a repeat can only use 120 again). A
  provider that timed out as a whole says the same in its section. Decide whether
  the longer wait is worth it; otherwise keep the default.
- `Next:` lines are example follow-ups filled with the first names; replace the
  lists with the user's choices. Submit printed `Next:`, `Retry:` and `Run:` command
  inputs through `run_cli`, retaining their quoting.

## Prices

- Wording, units and tax text are the site's own. Hilton result cards show no unit;
  IHG's and Marriott's state theirs (for example per night). Never compare a nightly or "from" figure with a stay
  total, and never multiply one into a total.
- Each amount carries one label; state it in the answer:
  - `complete total verified`: taxes and mandatory fees included (Marriott with
    "Show with taxes and fees" on; an IHG details dialog whose parts add up);
  - `stay amount verified; additional fees unverified` (Hilton `verify`);
  - `cash taxes/fees unverified`: points or points-and-cash amounts; never take
    those fees from cash rates or assume zero;
  - `as listed`: the list amount, nothing reconciled.
- Unknown fees are unknown, not zero; a hard cash budget excludes unverified totals.
- Member or promotional rates do not establish eligibility. Cancellation terms are
  as displayed; only explicit non-refundable wording means non-refundable.
- Results are captured quotes, not checkout prices; no booking, payment or account
  change is supported.

## Errors

Errors of `search`, `open`, `rooms` and `points` print in the provider's section;
the utility's `exit_code` is non-zero only when every provider failed.

- `SEARCH_FIRST`, `OPEN_FIRST`, `ROOMS_FIRST`: the parent level is not saved for
  this query (never run, older than 60 minutes, or incomplete). Run the printed
  `Run:` command, then repeat yours with names as it prints them.
- `UNKNOWN_HOTEL`, `UNKNOWN_ROOM`, `UNKNOWN_RATE`: the name is not in the saved
  parent output; copy it from there.
- `NAME_AMBIGUOUS`: the page gives nothing to tell those entries apart (printed
  `cannot be told apart; not selectable`); tell the user and choose another.
- `INVALID_INPUT`, `INVALID_SEARCH`, `INVALID_OCCUPANCY`, `INVALID_PAYMENT`,
  `INVALID_COMPARISON`, `PAYMENT_UNSUPPORTED`, `CURRENCY_UNSUPPORTED`: fix the
  arguments.
- A room printed `no longer listed`, or a verify saying a rate is no longer listed:
  the site changed; use the names it lists now.
- `ACCESS_DENIED` is a real provider refusal. At the first one, send no further
  command naming that provider, including one-by-one retries of the remaining
  hotels or rooms, and tell the user that the provider refused and what was not
  read. Continue only with the other providers.
- `PRICING_UNAVAILABLE` is not proof of no availability. `SITE_CHANGED`,
  `SESSION_UNKNOWN`, `HOTEL_PAGE_TIMEOUT` and `HOTEL_SEARCH_TIMEOUT` mean an
  unexpected or slow page. None justifies a password attempt or mode switch.
- Sign-in and setup codes: see the next two sections.

## Sign-in

Every command signs in by itself; there is no separate sign-in step or check. When
a command reports that the user needs to sign in in the Chrome tab it opened, tell
the user and wait: keep the same job running and follow its status. It continues
once the sign-in is done. Never ask for passwords in chat or pass them as arguments.

- `LOGIN_TIMEOUT`: tell the user human login is still needed and this attempt timed
  out after 10 minutes. Do not call this tool again automatically. Call it again
  only once the user says they are available to sign in. Each provider's window
  starts at its first human-login prompt and is not renewed by polling.
- `LOGIN_UNCONFIRMED`, `VERIFICATION_REQUIRED`, `SIGNED_OUT`, `LOGIN_CANCELLED`:
  that provider's part has no result. Tell the user; repeating the command is their
  choice, never reissue it automatically.
- `CREDENTIAL_REJECTED`, `CREDENTIAL_SETUP_REQUIRED`, `CREDENTIAL_LOCKED`,
  `CREDENTIAL_ACCESS_DENIED`: tell the user the printed step; it is theirs to take.

## Connector setup

All providers use the Hotels extension in the user's everyday Chrome profile;
provider logic runs locally in the CLI. Profiles, connections, sign-in records and
caches are device-local state outside Git; see the
[saved-state contract](../../docs/device-local-state.md#hotel-state-contract).

- `HOTEL_BROWSER_SETUP_REQUIRED`, `HOTEL_BROWSER_UPDATE_REQUIRED` or a missing
  connector: run the installer through `run_cli` only on the user's explicit
  instruction. Use `bin/run_cli npm run hotel-connector -- install` or
  `bin/run_cli npm run hotel-connector -- upgrade` with
  `--root ROOT --profile NAME --build SHA256 --worker WORKER_APP --worker-sha256 WORKER_SHA256`.
  Use the actual signed worker app and the hash of its
  `Contents/Resources/worker/entry.js`. On macOS it opens its reload and installation
  pages in Chrome when possible. Without a terminal, exit 3 means the user must
  complete the printed Chrome step. Wait until the user says it is done, then
  submit the exact printed `Run again:` command through `run_cli`; an upgrade
  continuation omits the already-used backup option. There is one installation
  per device; install a dev version with `upgrade`.
  `restore-backup --from DIR` reinstalls a saved backup; restoring a 1.0
  backup opens its reload page when possible, falls back to asking for a manual
  reload, and checks the connection before reporting success.
  `bin/run_cli npm run hotel -- browser setup --profile NAME` is a read-only diagnostic; that
  one connection serves the Hilton, IHG and Marriott profiles named NAME.
- `HOTEL_BROWSER_CONNECTION_REQUIRED`: open Chrome and enable the extension.
  `HOTEL_EXTENSION_NOT_STARTED`: click Reload on Personal Assistant — Hotels in
  chrome://extensions (no upgrade or re-pair). `HOTEL_BROWSER_ADMISSION_TIMEOUT`:
  let other hotel commands finish, then repeat. `HOTEL_BROWSER_PERMISSION_REQUIRED`:
  allow that site in the extension's site access.
- `CREDENTIAL_WORKER_UPDATE_REQUIRED` or missing shared Keychain support: the user
  runs `npm run setup:credentials`. An older accessor or
  `KEYCHAIN_ACCESSOR_UPDATE_REQUIRED` needs the user's deliberate
  `--upgrade-accessor` installation, which macOS may follow with one Keychain
  request per saved account; see
  [accessor packaging](../../packages/credential-accessor/README.md#packaging-and-installation).

Never switch browser modes after a refusal, launch a managed browser, copy cookies
or profiles, change fingerprints or bypass verification. The tool closes only the
tabs it owns.
