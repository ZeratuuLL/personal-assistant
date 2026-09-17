---
name: hotel-search
description: Search supported hotel rates and fees, compare requested stays, and connect or recover selected hotel accounts. Check live provider support; does not book rooms.
---

# Hotels

Use `npm run hotel --` from this skill's repository root. Require explicit source
`ihg`, `hilton`, or `marriott` and profile; ask if unspecified. Never infer a personal default. Use the
user's dates and destination. Use the default plain-text response for ordinary questions. Add `--json`
only when the user requests structured data or a program consumes the result. The tool owns source-appropriate checks and bounded recovery; Marriott public cash uses no account or credential recovery.
do not perform a separate authentication check before every search.

```bash
npm run hotel -- search --source ihg --profile NAME \
  --destination 'Miami, FL, United States' \
  --check-in 2026-11-23 --check-out 2026-11-25 \
  --adults 1 --name 'Holiday Inn' --limit 3
```

Run `npm run hotel -- sources` to check the capabilities installed in this checkout.
IHG has live-verified rate retrieval. Hilton has live-verified cash, reward and native
Points & Money prices for a one-room Miami example through the same command;
a two-room cash example also passed, while multiroom reward/mixed acceptance
remains pending. Marriott ordinary public nightly-from cash is implemented, with live requested-price acceptance pending; Hyatt normal routing remains unfinished. See validation status below. Hotel reads use
background Chrome by default on macOS on the managed IHG route. A configured Hilton connection uses already-running ordinary Chrome. Manual login is visible. Do not retry access
denial by switching modes.

## Ordinary Chrome connection (Hilton)

Use the configured hotel connection when present; the normal auth commands route
it automatically. The extension operates in the Chrome profile where the user
installs it. First connection requires confirmation of the masked Hilton account
for the requested profile alias; later checks compare its saved identity.

For `HOTEL_BROWSER_SETUP_REQUIRED`, the agent runs:

```bash
npm run hotel -- browser setup --source hilton --profile NAME
npm run hotel -- browser open --source hilton --profile NAME
```

Setup builds and prepares the extension and returns its exact installation folder.
The user enables Developer mode in Chrome Extensions, chooses Load unpacked, and
selects that folder; grant the requested Hilton site access. This is a one-time
browser installation, separate from password entry. If continuing an explicitly
known previous login candidate, the agent may pass its exact absolute directory to
setup with `--browser-directory`. Do not scan or silently adopt other profiles.

Then run `hotel auth attach --source hilton --profile NAME` and retain the process.
It first tries the current login. If supported session information remains absent,
this explicit connection request offers the owned login page, then asks the user
to confirm the masked account. Completion is detected automatically; no retained
TTY or Enter confirmation is required on this route. `auth check` verifies a bound
account; `auth login` lets the user complete sign-in when necessary. Successful
commands close their owned tabs. Closing a login/confirmation tab cancels.

`HOTEL_SESSION_UNAVAILABLE` means session information could not be reused. Run
`hotel auth login --source hilton --profile NAME` and keep it running for the
reported human step; no Enter confirmation is needed on this route. This does not mean the stored password was rejected. A locked
desktop is not a prerequisite failure for background account checks.

`HOTEL_BROWSER_CONNECTION_REQUIRED` means open the selected Chrome profile and
enable its installed hotel extension. `HOTEL_BROWSER_UPDATE_REQUIRED` means Reload
that extension. `HOTEL_BROWSER_PERMISSION_REQUIRED` means grant the requested site
access. Keep Chrome running. Do not fall back to a managed browser after an access
refusal. A validated missing Hilton session now triggers one saved-Keychain attempt through this same extension, followed by one fresh search. `CREDENTIAL_WORKER_UPDATE_REQUIRED` requires the normal shared worker update before recovery; it does not mean credentials need replacing. Hilton native price
search is implemented, but account verification alone does not establish live
price retrieval.

## Marriott public nightly cash

Use the ordinary search and compare commands. This cash slice supports one room,
one to four adults, no children and USD. Use a full public destination such as
`Miami, FL, USA`; US/USA/United States are equivalent only as the trailing country.
A bare city without an exact match returns actual offered suggestions, requiring an
explicit choice; the tool never picks an arbitrary prefix match.

For `MARRIOTT_PUBLIC_ROUTE_REQUIRED`, explicitly select an already installed
ordinary Chrome transport once:

```bash
npm run hotel -- browser setup --source marriott --profile NAME \
  --transport-source hilton --transport-profile INSTALLED_PROFILE
npm run hotel -- search --source marriott --profile NAME \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 \
  --adults 2 --payments cash,points
```

The route reuses that Chrome installation and saved browser session. It does not
read its Hilton account binding or assert a Marriott identity. No Hilton or Marriott
account attachment, Keychain access or price cache is required. Chrome must be
running with Hotels0.1.42 enabled and Marriott site access allowed. A missing site
permission returns `MARRIOTT_PUBLIC_PERMISSION_REQUIRED`. Initial installation for
a fresh device remains a separate setup generalization; this route selects an
existing installation and does not create a dummy account.

Results verify requested dates and occupancy in both the public URL and rendered
header. They report named per-room/night **from** amounts, never full-stay totals.
Tax/fee inclusion, room type and cancellation remain unknown; account identity and
rate audience are unverified. Default cash plus points returns cash with explicit
points-not-attempted coverage. Points-only and mixed requests are unsupported.
Unknown brands cannot satisfy brand filters, and nightly prices with unknown final
totals cannot pass hard stay budgets. Reference links are not booking links or
reproducible quote guarantees. The bounded scan defaults to forty captured paired
properties; partial rejected cards remain visible in coverage. There is no
foreground fallback or automatic sign-in on a parser/access failure.

The reference contract is
[Marriott ordinary public prices](../../docs/plans/marriott-public-prices.md),
revision3.16-marriott-public-price-r4. Hotels040 failed destination selection;
Hotels041 timed out and returned no prices. Public selection fills the city phrase
and verifies the full offered destination. Hotels042 adds the failed search step
and elapsed time to errors and distinguishes public search timeouts/cancellation
from login failures. It adds no browser action or retry. The fresh042 ordinary run returned `SITE_CHANGED` at `select-execution` and no
prices; live price acceptance remains pending.

## Managed session and Keychain setup

Browser profiles, account bindings, extension state and search caches use
`~/Library/Application Support/Personal Assistant/browser-profiles/SOURCE/PROFILE`
on macOS, shared with flights and independent of checkout or assistant product.
Checkout-local `.data/hotels` is only an explicitly imported legacy source; normal
operations never use it as their active store. Credentials use the existing native
macOS Keychain helper, isolated by source/profile. Neither the assistant nor this
checkout receives passwords. Never request credentials in chat or shell arguments.

Managed IHG and account-bound Hilton search try their verified saved account, then at most one credential
recovery and one resumed search. Cached results require the same account binding;
new live work verifies the actual account again. An implicit remembered account or
a stored cookie is not proof of full sign-in. Keychain enrollment is separate from
proof that a password was accepted by the selected provider.

The agent handles missing dependencies/setup, using the exact actionable error:

- Install locked dependencies with `npm run setup` when needed.
- If shared credential support is missing or too old, run `npm run setup:credentials`.
  This updates the signed worker while preserving the native helper on routine
  updates. Users complete only genuine macOS approval in the native dialog.
- For `PROFILE_MIGRATION_REQUIRED`, import the selected old browser with
  `hotel profile migrate --source SOURCE --profile NAME`. This copies into a missing
  destination browser and preserves the original; it refuses existing targets.
- For account setup, use `hotel auth setup --source SOURCE --profile NAME`. It checks
  enrollment, opens the native enrollment dialog only if missing, and checks or
  recovers the account. Retain the running process while the user completes a dialog.
- `hotel auth status --source SOURCE --profile NAME` checks enrollment only.
  `auth enroll` explicitly adds/updates credentials; do not update existing entries
  without a user request. `auth authorize` requests normal OS access after a native
  helper upgrade; it does not change Keychain permissions itself.
- If actual site verification is required, explain that step and use the final
  visible `hotel auth login --source SOURCE --profile NAME` flow. Start it in a retained interactive terminal (`tty: true` for an exec tool).
  Keep the process handle. After the user says website sign-in is complete, send
  one newline/Enter to that same process; it checks once and saves only verified
  identity after clean closure. It makes no authentication requests while the user
  types. A failed check leaves the page open and needs another explicit user
  completion before another Enter. Closing the tab cancels. Missing/closed stdin
  returns `LOGIN_INPUT_UNAVAILABLE`; reopen with a retained TTY rather than using
  `auth check` as a completion signal. Do not claim a window is open based on an
  old handle. Repeat the ordinary request after successful completion.

A browser lock, missing quiet-session proof, wrong account, network failure or
unknown page is not evidence of an expired credential. Do not retry passwords on
those failures. `CREDENTIAL_REJECTED` requires updating the enrolled credential;
`CREDENTIAL_LOCKED`/`CREDENTIAL_ACCESS_DENIED` require the stated OS action.

Background launch needs an empty saved-window session. For
`BACKGROUND_SETUP_REQUIRED` or `BACKGROUND_SESSION_DIRTY`, close saved tabs only
in the explicitly authorized dedicated profile with:

```bash
npm run hotel -- auth prepare --source SOURCE --profile NAME --clear-saved-tabs
```

This is offline cleanup, preserving login data. Obtain approval for clearing
unknown saved tabs; the established task may already authorize it. Ordinary work
closes only its owned tab/popups. Never clear normal Chrome or another session's
tabs. No hidden-target experiments, fingerprint changes or verification bypasses.

## Results

The request accepts exact check-in/out or an inclusive arrival window plus stay
length. For a comparison, repeat `--source` and provide one explicit profile alias
for all sources, or repeat `--profile` in the same order:

```bash
npm run hotel -- compare --source ihg --source hilton --source marriott \
  --profile NAME --destination 'Miami, FL, United States' \
  --check-in 2026-11-23 --check-out 2026-11-25 \
  --adults 2 --currency USD --payments cash,points --cash-max 600
```

This interface reports partial failures; it does not mean all listed providers
already return rates. IHG currently supports one room, 1–4 adults, no children and
USD, including native Points & Cash splits when returned. Hilton native pricing accepts adult-room tuples and requested currency, and
returns an all-room total only when its native response confirms every selected
room. One-room USD cash, reward and mixed retrieval is live-verified. A fresh two-room
USD cash example matched unequal adult counts; multiroom reward/mixed and other
currencies remain unverified. Children are unsupported. Marriott returns public nightly-from cash for supported one-room USD requests; its requested-price live acceptance is pending, and account identity, audience, totals, points, fees and cancellation remain unverified. Certificates are deferred. Do not multiply a one-room quote.

- `--rooms 2 --adults 2` means **two adults per room**. For unequal rooms use
  `--room-adults 2,1`; `--child-ages '[[7],[]]'` supplies ages per room.
- Flexible dates: `--arrival-from 2026-11-23 --arrival-through 2026-11-25 --nights 2`
  replaces exact dates. At most 31 arrival dates; `--weekdays-only` excludes
  Friday/Saturday nights. Report dates actually attempted and any not-run outcomes.
- `--cash-min` / `--cash-max` apply to the **full stay for all rooms**, in
  `--currency` (default USD). Unverified mandatory fees cannot pass a hard budget.
- `--payments cash,points,cash_points` selects payment products (default cash,points).
  `--points-max` / `--points-min` require `--points-program` such as
  `'IHG One Rewards'`. Program units are not interchangeable money. Mixed products
  need both native components and their refund conditions; never synthesize a split.
  IHG supports `--payments cash_points` alone or alongside cash and points. Each
  native split shows the full-stay points and cash purchase amount. The cash buys
  points and is nonrefundable; eligible reservation cancellation returns points.
  Additional reward-stay cash fees remain unverified, so a hard cash budget cannot
  qualify these offers. Preserve the offered splits; do not rank their cash
  components as though they were cash-only stay prices.
- `--scan-limit` bounds hotel pricing (IHG default 10/max 30; Hilton default 3,
  at most 10 and possibly fewer to fit its reported request budget); `--limit` bounds
  displayed eligible hotels (default 3, maximum 10). Price ranking is only within
  the priced set. `--room-limit` bounds displayed room types (default 3, maximum 10).
- `--name` and `--brand` filter hotel candidates before pricing. Use the actual
  provider-resolved destination; ambiguous locations return suggestions.
- `--refresh` forces live reads; `--json` returns structured outcomes with the same
  display limits, scan/payment coverage and separate partial failures. Exact-date
  `search` returns one hotel result; flexible `search` and `compare` return
  per-provider/per-stay outcomes.

The comparison stops later stays for a source/profile after an access, account or
setup failure. Hilton stops later stays after any failure to avoid repeating a
lengthy failed browser operation. Do not manually repeat those blocked attempts or count them as
no availability. Read the normal actionable error, complete necessary setup, then
repeat the original request. Provider parser gaps remain gaps, not login requests.

Compare the lowest room-only refundable and non-refundable cash offers per room,
plus points-only nights when returned. Paid breakfast and other packages are
excluded. Missing choices mean none returned, not proof they never exist.
Cancellation deadlines use hotel local time and remain subject to returned terms.

IHG cash totals include returned taxes and hotel fees. Other quotes may expose
only a displayed nightly rate or incomplete total: report tax/fee inclusion and
unknown amounts explicitly. Add a mandatory fee only when its amount, basis and
exclusion from the quoted total are established. Never add included fees twice. These are captured quotes, not guaranteed final
checkout totals. Points show total stay and average per night. Never expose
confidential cash amounts embedded in reward offers as guest cash prices.
In normalized offers, a `points` payment may also have a `cash.amount` or
`cash.total`: report it as cash payable **in addition to** the points, not a
conversion value. Provider-confidential amounts are filtered before these offers
are returned. For mixed offers, `points.amount` is the points cost from the
account; `mixed.pointsPurchased` describes points bought with cash and must not
replace that cost. Use the normalized offer amounts when reading structured data.
A zero returned cash component does not prove unknown fees are zero.
Additional reward-night cash fees remain unverified; return property fee rules
and links so the assistant can explain or calculate a labeled estimate. Do not
assume cash-rate fees apply to reward nights or that unverified fees are zero.

Hotel summaries and room quotes cache for 15 minutes per account, dates, occupancy, currency and payment scope.
Initial lists are not exhaustive inventory; zero local matches do not establish
no availability. No booking, payment or account mutation is supported.

## Validation status

Current multi-provider requirements and evidence are in
`docs/plans/hilton-extension-recovery.md` revision3.7-Hilton-extension-recovery-r2,
`docs/plans/hilton-native-prices.md` revision3.6-Hilton-native-prices-r6 (r6.2) and
`docs/plans/multi-hotel-search.md` revision3.4 (account milestone3.4A, search milestone3.4B and native IHG mixed-payment milestone3.4C-IHG-r1, with Hilton account recovery revision3.4D-Hilton-missing-session-r1). IHG details remain in
`docs/plans/ihg-background-search.md` revision5.1. For IHG, shared credential storage, migration, live password recovery, account binding,
and subsequent login reuse are verified. A fresh consumer retrieved live room-only
refundable and nonrefundable cash quotes without human interaction; monitored IHG
browsers had no visible windows, focus changes or new crashes. An earlier
ordinary repeat checked three nearby Miami hotels without returned reward offers.
A September 13 consumer subsequently retrieved numerical reward points for Miami
Airport East. Availability varies by capture; reward-night cash fees remain
unverified.
`pointsChecked=false` with `pointsError` means unverified, not unavailable.
Never present unreturned points offers or unverified fees as zero.

A fresh live consumer retrieved cash, pure points and six native IHG Points & Cash
splits for each of two Miami hotels in one ordinary comparison, without human
help. This verifies that one-room example, not multi-room or other providers. Missing mixed data stays unverified even when
pure-points availability was checked. Invalid mixed data produces explicit error
coverage while independently verified cash and pure-points quotes remain usable.

Hilton: a fresh consumer completed ordinary-Chrome attachment, masked account
confirmation and a separate successful account check. The check returned in about
12 seconds including tool overhead, without a login/confirmation prompt, and
reported owned-tab cleanup. This verifies immediate session reuse; whether the
initial attachment required password entry is not yet established. Ordinary-extension Keychain recovery is implemented with bounded form submission,
account proof and owned-tab cleanup. Its saved-password response was unconfirmed;
human login subsequently verified the selected account. A fresh consumer then
used the ordinary tool to retrieve live USD cash and reward quotes for three
Miami hotels, November23–26, one adult/room. That establishes saved-session reuse
for this example, not automatic password acceptance or long-term renewal.

The r3 correction fixed the native mixed selection and retains earlier verified
quotes when an optional mixed response cannot be verified. A fresh all-payment
consumer retrieved a native Points & Money split for Hampton Miami/Brickell:
5,000 points plus USD826.36 for November23–26, one adult/room. Other splits and
separate cash/points refund rules remain unverified. A partial pricing error is
a pricing gap, not a reason to sign in again. A two-room cash example also passed with exact adult counts2 and1 and a native
combined USD1192.66 total. Multiroom reward/mixed and the final four-provider comparison still need live acceptance. After human login, the r6 live retest reused the verified session and again returned the two-room USD1192.66 cash total. Both points and mixed remained unverified because the returned second-room rate could not be reconciled with the selected award. This is a pricing gap; another login is not required by that result. Do not treat fixtures as live success. A weekday arrival-window example verified date filtering and honest exclusion of prices with unknown fees, while a positive hard-budget example remains unverified. No mode switch or repeated
unconfirmed credential attempt is justified by a pricing error. The latest fresh
IHG and Hilton ordinary searches failed with CREDENTIAL_ACCESS_DENIED before
returning prices. The user already approved Keychain access; do not repeat
authorization on that evidence. These current failures do not erase the earlier
price captures, but current unattended recovery is unresolved.

Marriott and Hyatt: the user verified manual page access with and without login.
That report does not establish dated search or price acceptance. Marriott039 later acknowledged a native submit; its developer result observation rejected a changing document, while a later same-tab read found named nightly rates for website-default dates. Hotels040 implements the ordinary requested-date public cash slice above, but its fresh ordinary consumer failed destination selection and returned no prices. Hotels041 applied the bounded public autocomplete correction but its ordinary search timed out with no prices. Hotels042 adds truthful public-search errors and finite failure-stage evidence under revision3.16-marriott-public-price-r4; the fresh042 ordinary run returned `SITE_CHANGED` at `select-execution` with no prices. Hyatt ordinary rate retrieval remains unfinished; a fresh042 reader did capture the destination, check-in, checkout and Find Hotels controls from a normally opened page. That is public form evidence, not dated pricing. Diagnostic reads do not establish a booking flow; missing controls alone do not justify another login or password attempt.

For an explicitly requested developer investigation, use the documented
[hotel observation tools](../../scripts/hotel-observation/README.md), including the
Marriott destination command, fixed public native-search investigation and Hyatt entry reader. These report diagnostic
evidence, not hotel prices. Their current contracts are in
[the multi-hotel plan](../../docs/plans/multi-hotel-search.md) and
[Marriott visible choices](../../docs/plans/marriott-visible-choices.md) revision
3.14-marriott-visible-choices-r2 (Hotels0.1.32, operation6). This adds newly
eligible public document choices before declared catalog/form candidates, with
a relation-free pre-fill baseline and deduplication. Empty candidates remain
inconclusive. The native-search investigation follows
[Marriott native search](../../docs/plans/marriott-native-search.md) revision
3.15-marriott-native-search-r9 (independent capability5; shared Hotels0.1.40 settling correction in the public-price spec), using one
exact public option and website defaults. Select-mode waits for that exact option
within its existing catalog deadline; unresolved selection reports a finite
`selectionReason` (`no-option`, `ambiguous`, `option-unusable` or `post-click`).
Post-click failure also returns narrow `selectionEvidence`, with a safe bounded
own-filled field value only for a mismatch; other evidence values are null.
Submit-mode waits within a fixed two-second readiness budget for the accepted
public field and unique public button, without another selection or submit retry.
It separates click acknowledgement
from observed navigation and does not verify requested dates, accounts or prices.
A structural readiness failure now preserves the original failure and one bounded
same-document context capture, including public layout counts without claiming cause.
Optional `--tab-id` uses only the explicitly selected current Marriott homepage
for the same fixed public actions and leaves it open, with `inspection: existing-tab`.
It performs no browser/window/listener mutations or replacement navigation; there
is no active-tab default or automatic foreground fallback. A visible test page
requires the user's go-ahead under their quiet-browser preference.
For Hyatt developer investigation, the entry reader also accepts an explicit
`--tab-id` under [Hyatt existing entry](../../docs/plans/hyatt-existing-entry.md)
revision r1 (Hotels042, discovery12). It reads the selected public document once
and leaves that tab untouched. A supplied ID does not establish visibility or
price availability. Follow the observation documentation; do not substitute this
reader for ordinary search.
Hotels045 provides the [Hyatt native public search investigation](../../docs/plans/hyatt-native-search.md)
revision r3 (independent Hyatt capability2) through the same observation documentation. It requires an explicit
operator-owned tab and destination, then submits the public form once with
`offered-option` or `typed-text` provenance. It reports actual navigation and safe
form evidence using website-default dates; this is not ordinary dated pricing.
There is no automatic foreground fallback or account/credential action.
The fresh044 native test selected Miami and acknowledged submission but timed
out at settling, with no returned contract. A later owner inspection found the
public results path; that does not establish tool acceptance or its timeout cause.
Hotels045 checks the committed result document independently of background tab
loading and reports a finite last settling observation on failure. A fresh045 consumer
passed the native contract example and returned actual date/room/adult parameters
plus matching rendered controls; the owner closed its test tab. This does not
yet prove requested-date prices, currency/unit of map amounts or quiet fresh entry.

The developer-only [Marriott direct-results experiment](../../docs/plans/marriott-direct-results.md)
revision direct-r1 uses the observed public results endpoint with explicit dates
and guests. Follow the observation documentation. It requires independent
rendered destination/date/guest proof before returning nightly amounts; a
destination mismatch may reflect spelling differences and does not establish
wrong geocoding. Ordinary Marriott search continues to use its native entry route
until direct entry is separately accepted and adopted. Its fresh045 direct call
timed out at direct-settle before returning query proof or prices. A timeout does
not justify another login or credential attempt.

Ordinary hotel questions continue
through `npm run hotel --` and its supported-provider responses.

`PRICING_UNAVAILABLE` means the supported parser returned no verified prices, including when all semantic cards are rejected. It is not proof of no hotel availability. Report
that limitation; do not retry authentication or invent rates. `ACCESS_DENIED` is
a real provider access refusal, and `SITE_CHANGED` indicates an unexpected contract.


For an explicitly requested public-code investigation, Hotels0.1.31 supports the
bounded cached Marriott application reader under plan/spec
`docs/plans/marriott-cached-application.md` revision
`3.13-marriott-cached-application-r2`. Follow
`scripts/hotel-observation/README.md` and invoke once:

```bash
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/static-cache.mts \
  --source marriott --profile PROFILE --connection-profile INSTALLED_PROFILE
```

This uses the selected existing Hotels connection and source site permission,
requires the explicit cache capability before opening one owned inactive tab,
and saves private public-code evidence with provenance. Omit `--source` for the
unchanged Hyatt default. No network fallback, login or credential action follows
a missing/refused asset. Code retrieval is a development diagnostic; account,
search-contract and dated-price acceptance remain unverified by this command.
