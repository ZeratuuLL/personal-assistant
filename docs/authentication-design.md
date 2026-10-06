# Automatic re-login fallback

## Current acceptance goal — G3 (2026-09-12)

Status: complete for the live acceptance example below, with United human login
help. The user expanded completion to one fresh independent subagent,
given only a realistic travel ask and the documented skill, returning five useful
flight recommendations with at least one from Alaska, Delta and United. Isolated
provider successes, cached examples and browser fixtures do not complete this goal.

Choose reasonable dates, a major US destination (Hawaii included), budget and trip
constraints without more user decisions. Change weeks/destinations to obtain fresh
searches through normal cache behavior; do not use forced refresh or disguise cache
hits as live work. Use profile lifeng_wei. A suitable starting task is a three-night
SEA–LAX cash round trip for one adult in a previously unused November week, with
reasonable daytime/nonstop preferences and a generous per-person budget. The final
subagent must call ordinary tools, preserve each provider's price semantics, and
produce five ranked recommendations with airline coverage. Confirm selected-return
prices when recommending complete round trips; initial starting prices alone are
not complete-trip quotations. Choose another reasonable week/city if necessary.

Keep fixing parsing, tool/skill usability, filtering and transport defects until
this single-consumer task passes. Only verified expired/missing login sessions
requiring human authentication are user-action blockers; do not invent a login
need from retrieval errors. Existing platform controls still govern formal blocked
status. Final report: exact successful request, returned recommendations, timings
and cache provenance, defects fixed, assumptions/decisions and honest limitations.
The original SEA–NYC October request is superseded as the acceptance scenario by
this flexible cross-airline goal; its diagnostic failures remain regression evidence.

### G3 live acceptance — November SEA–LAX (passed 2026-09-12)

A fresh independent subagent read the skill and made ordinary sequential searches
for November 16–19, 2026, one adult, profile lifeng_wei, with afternoon-arrival and
nonstop preferences, standard economy preferred and a soft USD700 budget. It used
normal cache behavior. All four completed search calls explicitly reported live
fetches and exited successfully: Alaska initial 26.59 seconds, selected return
21.00 seconds; Delta initial 66.12 seconds, selected return 38.57 seconds.
Alaska Main selected round trips cost 416.79 with currency explicitly unverified.
Delta Main Classic selected round trips cost USD457. These are full-trip return
quotes, not starting-price pairings. Fare names alone do not establish detailed
baggage, seat-selection, change or cancellation rules.

United's first request timed out after the user missed the verification page.
After the user explicitly requested another ordinary invocation, its human fallback
completed and that same request returned live outbounds in 180.08 seconds, including
human interaction. The subsequent ordinary selected-return request reused the
session and returned live choices in 114.81 seconds. All six successful search
calls exited zero, explicitly reported live fetching, and used no forced refresh.
The same initially fresh consumer produced this five-option list:

| Source / fare | November 16 SEA–LAX | November 19 LAX–SEA | Full trip per person |
| --- | --- | --- | --- |
| Alaska Main | AS1615 11:05–13:47 | AS585 15:03–17:55 | 416.79, currency unverified |
| Alaska Main | AS1615 11:05–13:47 | AS1305 16:35–19:28 | 416.79, currency unverified |
| Delta Main Classic | DL2914 12:31–15:13 | DL2606 14:00–16:51 | USD457 |
| Delta Main Classic | DL2914 12:31–15:13 | DL2640 17:15–20:09 | USD457 |
| United Economy Standard | UA1027 12:20–15:05 | UA5698 16:30–19:37 | USD457 |

All legs are nonstop and times are airport-local. UA5698 is operated by SkyWest dba
United Express. Selected-return captures: Alaska 2026-09-12T05:29:35.692Z, Delta
2026-09-12T05:31:58.016Z, United 2026-09-12T15:15:49.376Z. Alaska/Delta evidence
remains from the earlier part of the same consumer task; it was not re-fetched
while retrying United. No successful call used a cached result.

Completion audit: the consumer read the documented skill, chose ordinary public
commands without auth preflights/manual browsing or implementation workarounds,
searched all three sources on a new week/destination, and returned five distinct
selected-return itineraries with at least one per source. The parent checked the
actual stdout, exit status, arguments, timings, dates and recommendations. All
processes are terminal. This proves G3's example with human login fallback; it does
not prove automatic password acceptance, exhaustive cheapest-flight coverage,
verified Alaska currency, universal route reliability or faster United retrieval.

Earlier fixes cover shared early filtering, observed Delta airport controls and
fare layouts, United fare variants and complete-result expansion with a bounded
confirmation wait. No new behavior was needed during this successful November
consumer test. The separate October JFK currency/pagination failure remains open.
U90 is a documented, undeployed follow-up proposal; it is not claimed as a fix or
as part of this passing build (extension 0.6.70).

## Public execution contract — S2

Status: required behavior with source-specific live acceptance gaps. The public
source/profile flow is implemented; S3-R1b below extends consolidated setup to all
three flight sources. Latest checkpoints distinguish tests, live account evidence
and live retrieval. This September 7 clarification supersedes earlier instructions
that made the calling agent coordinate authentication and fetching.

This contract applies to every source-information operation, not only flight
search. A public login/setup flow must manage credential enrollment and session
establishment together when needed, keeping credentials linked to the selected
source/profile. Website session cookies alone do not establish that credentials
were saved in Keychain. The shared setup command now combines these steps; standalone enrollment and
manual-login commands remain available for explicit setup or diagnosis.

An ordinary request supplies the source, account profile and search criteria to
one public operation. The program owns the complete authentication and fetching
flow. It must not invoke a subagent, ask the caller to inspect a site, or return an
instruction to run a separate login command as routine session recovery.

1. Resolve the explicit source/profile to its locally enrolled account. An extension
   installation is transport configuration, not an account identity. One reusable
   extension package must support account selection without an account-specific build.
2. Acquire the appropriate operation lock and establish the requested account's
   authenticated state. Reuse is optional and permitted only for the verified
   selected account. Otherwise automatically use that account's Keychain credentials
   through the trusted runtime. Account switching takes precedence over retaining
   a login and does not require per-switch human approval in an assistant-owned context.
3. Verify the resulting provider identity internally before fetching account-bound
   information. A different or unverified account cannot satisfy the request. Keep
   enough private flow/session state for login through fetching; retaining it across
   tasks is an optimization, not a prerequisite for choosing a profile.
4. Fetch, parse, filter and render the requested information within the same public
   invocation. Authentication and fetching may be separate internal modules; the
   caller must not orchestrate them. Cached results must retain their source/profile
   provenance and freshness, and must not be substituted for failed forced refreshes.
5. Handle supported renewal, automatic credential recovery and bounded transient
   retries within an explicit provider-specific state machine and operation budget.
   Preserve the original request when recovering. A network failure alone is not
   evidence of sign-out; rejected credentials and verification challenges must not
   trigger repeated password submissions or attempts to bypass verification.
6. Only after applicable automatic paths are exhausted or a terminal condition
   prevents them, return one concise source/profile error and a sanitized temporary
   log path. Identify any necessary human action accurately, such as initial missing
   enrollment or provider verification. Do not automatically open a visible page.
   Unsupported sources/operations fail before attempting authentication.

Profile switching is serialized across all aliases sharing a provider session
context, including login, identity verification and fetching. Do not log out the
user's everyday browser or discard device trust as a side effect of testing. A
private internal session handle separates the authentication module from the
fetching module; no password or token becomes an agent-visible result.

### Hyatt first-use bootstrap

An unbound Hyatt profile follows the same session → Keychain → human ladder. The
native accessor must receive an explicit `bootstrap` recovery mode; a missing or
deleted binding never implicitly authorizes credential access. Under the Hyatt
target lock and selected transport lock, bootstrap requires the route, transport
settings and connection to remain unchanged and the account binding to be absent.
The existing bound mode continues to require the exact saved binding.

The mode is internal; users never supply it. Only the Hyatt connector selects it,
from a positively signed-out preflight whose locked context had no binding, and
passes it as `recoverHotel(..., {hyattAccount:'bootstrap'})` → shared credential
client → native `recover hyatt PROFILE --hyatt-account bootstrap` → worker
arguments. No mode means bound at every layer, and that pair is the only accepted
mode argument; it is rejected for every other source, alongside flight routes,
and for any other operation before credentials are read. Native bootstrap
requires the selected transport to be valid and `lstat` of the binding path to
fail with exactly `ENOENT`; any entry (including a malformed file or dangling
symlink) or any other error refuses. The worker dispatches on the explicit mode
only; bound recovery refuses a missing binding and bootstrap refuses any binding.

Compatibility is a narrow capability, not a protocol change. Accessor protocol 3
and the worker's 3..3 range are unchanged. The native `Info.plist` declares
`PAHyattBootstrapRecoveryVersion` 1, and the worker manifest declares
`hotelHyattRecovery` `ordinary-extension-v3`. Only explicit bootstrap requires
both; the client refuses before spawning with `HYATT_BOOTSTRAP_ACCESSOR_UPDATE_REQUIRED`
or `HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED`, and the native accessor rechecks the
signed worker's sealed manifest before Keychain. Bound recovery accepts worker v2
or v3 with either accessor. Ordinary `npm run setup:credentials` preserves the
installed accessor bytes, so enabling bootstrap needs one deliberate native
upgrade with the existing signing identity:

```
node packages/credential-worker/build.mjs
packages/credential-accessor/scripts/build-install.sh --worker dist/credential-worker \
  --identity "$(node -p "require(process.env.HOME+'/Library/Application Support/Personal Assistant/signing/signing-identity.json').fingerprint")" \
  --install --upgrade-accessor
```

The replaced accessor may require one macOS Keychain reauthorization. Offline
native and TypeScript tests do not establish installed or live acceptance.

The browser leg is a separate, credential-free capability. After the signed-out
attach and before arming suppression, the worker requires the production host's
`prepareHyattBootstrap`/`bootstrapHyatt` methods and a
`hotel-hyatt-bootstrap-version` reply from the Hotels extension. A missing method
or an old extension records `extension-reload-required` and writes no marker. Only
then is the marker armed and the one `hyatt-bootstrap` command sent. Any later
unexpected failure keeps the marker and records one finite
`hyatt-bootstrap-<stage>` event plus `password-effect-unknown`; raw errors are
never recorded. The first live run before this transport existed armed the marker
and then failed on the missing host method before any command was built, so that
marker reflects no dispatch, but it is still cleared only by explicit
`hotel auth reauthorize`.

A non-submitted bootstrap answer records three finite, value-free events:
`hyatt-bootstrap-result-<status>`, `hyatt-bootstrap-phase-<phase>`, and
`hyatt-bootstrap-stage-<stage>`. The stage is limited to a fixed allowlist;
anything else is recorded as `other`. A form phase that ends unrecognized
distinguishes `login-form-unpinned` from `login-form-unrecognized`.

A `submitted` or `session-present` answer records
`hyatt-bootstrap-answer-<status>`. If the independent fresh attach is then not
authenticated, the worker also records `hyatt-bootstrap-fresh-<status>` and, when
present, `hyatt-bootstrap-fresh-stage-<stage>` from a fixed allowlist (else
`other`). The result stays `unknown-page` and the marker is kept. These events
alone never show that a human is required or that a password was rejected.

Account check (`hotel-hyatt-account-version` 6): an account document that is not
recognized as signed in or signed out carries one fixed reason, reported as the
`site-changed` stage: `account-pin-invalid`, `account-traversal-limit`,
`account-controls-missing`, `account-identity-label-ambiguous`,
`account-identity-value-invalid` or `account-identity-read-failed`. Without a
reason the stage stays `account-document-unrecognized`. Unknown or free-text
reasons are refused as `identity-invalid`. Recognition predicates are unchanged,
and no page text, value or digest is recorded.

When neither signed-in nor signed-out controls are visible, the read classifies
the header account-menu button: a visible native `<button>` with exact
aria-label "Your account" and `aria-haspopup` `menu` or `true`. The reasons are
`account-menu-collapsed`, `account-menu-expanded`, `account-menu-ambiguous` and
`account-menu-disabled`, or `account-controls-missing` when no such button exists.
On the first collapsed reading, the check runs a separate opener once in the same
pinned document, between two document pins. The opener re-checks the route,
challenge and denial notices, the signed-in/signed-out controls and the exact
button. It refuses a form-associated submit-capable button (`unsafe-control`) and
never navigates, focuses, types or reads forms. After a click, the ordinary read
loop continues within the same identity window, with no second click; a menu that
stays collapsed ends as `account-menu-open-ineffective`. Opener refusals end as
`account-menu-<result>`, while challenge and access-denied keep their own status.
Proof still requires two equal reads in the same pinned document.

Since v6 the only negative proof is that unique, enabled, visible header menu
button whose own text is the canonical "Sign In or Join" (whitespace-normalized,
case-insensitive, optional "Your account" prefix). A generic Sign In link
elsewhere, such as a footer, is `account-signin-unanchored`; missing, duplicate or
disabled menus never yield signed-out. Canonical wording beside visible Sign Out or
My Account is `account-state-conflict`. The opener uses the same ordering, so
generic links no longer block the one click. Positive identity proof is unchanged.

Account version 7 adds a second negative-only variant, matching the header
observed live by the structure probe. Candidates are visible `a`, `button` or
`role=button` controls with the canonical "Sign In or Join" in aria-label, text,
or both. They must sit under `role=banner` and also under `nav` or
`role=navigation` (across shadow hosts), with no footer/contentinfo or main
ancestry. Legacy menu elements are never counted. Popup and expanded attributes
are not read.
- Signed-out needs a unique, enabled native button: more than one candidate
  (counted before the disabled filter) is `account-banner-signin-ambiguous`, a
  disabled one is `account-banner-signin-disabled`, and an anchor or role-button
  is `account-signin-unanchored`.
- A candidate beside a legacy menu or a signed-in control is
  `account-state-conflict`.
- Unanchored canonical controls elsewhere are ignored, so they never block a
  positive proof or the legacy variant.
- Signed-out still needs two equal reads, and the opener never clicks a
  candidate.
- Bound recovery and bootstrap both call `checkHyatt` before arming, so account
  version 7 gates them without a recovery or bootstrap bump.

For investigation without another password, the developer-only command
`HOTEL_DEV_OBSERVATION=1 hotel dev hyatt-form-probe --source hyatt --profile NAME`
runs a typed `probe-form` operation (bootstrap protocol v3) under the Hyatt
target and transport locks. It reuses the exact credential-free pre-form path.
The page script is one self-contained matcher shared by `shape`, `inspect` and
`fill-submit`, so the probe exercises the same recognition as the fill.

The traditional-login pin still accepts only a tab whose URL is exactly the
canonical traditional-login URL, with a ready document read through the same
fixed checks. When an attempt does not pin, it reports one fixed reason, never a
URL, query value or page text:

| Situation | Reason |
|---|---|
| Tab state | `navigation-pending`, `blank`, `url-missing` |
| Rejected URL, classified locally | `url-invalid`, `origin-mismatch`, `path-mismatch`, `query-mismatch`, `fragment-present`, `route-noncanonical` |
| Document read | `document-loading`, `document-changed`, `document-unavailable`, `script-failed`, `context-changed` |

- **Never pinned:** bootstrap and the credential-free form probe report the last
  reason as `login-pin-<reason>` in the form phase. Without a reason they keep
  `login-form-unpinned`.
- **Pinned but unrecognized:** still `login-form-unrecognized`. A successful pin
  clears any earlier reason.
- **Thrown attempts** (`document-unavailable`, `script-failed`) keep their original
  error and status, and carry the reason in the login-document phase.
- **Bounded timeouts and cancellation** report no reason of their own.
- The worker records these as fixed `hyatt-bootstrap-stage-login-pin-*` events.

Since bootstrap protocol v6, the account inspection used by bootstrap, the form
probe and bound recovery keeps the page's finite reason instead of collapsing it
into `identity-unavailable`:
- a non-recognized document reports its fixed reason stage (e.g.
  `account-signin-unanchored`), or `account-document-unrecognized` when there is
  no reason;
- a ready page without exact identity labels reports `account-labels-missing`.

Several candidates stay `identity-ambiguous`. Signed-out, challenge, denial,
invalid results and the exact single-identity proof are unchanged. The stages are
one shared fixed list, `hyattAccountInspectionStages`, accepted by the probe and
recorded by the worker; anything else is still dropped or recorded as `other`.

With `--target account-structure` (bootstrap protocol v5), the same command, locks
and owned loyalty tab instead pin the account document. They take two finite
structure reads 2 s apart, without the account reader, any account proof, menus,
login navigation or credentials. Only existing canonical sign-in phrases are
matched. Each distinct signature reports:
- tag and visibility
- native `header`, `role=banner`, `nav`/`role=navigation`, `footer`/`role=contentinfo`
  and `main`/`role=main` ancestry, across shadow hosts
- shadow placement
- a locally classified link target (exact canonical traditional-login or account
  path; credentials in the URL or a non-http(s) scheme count as `invalid`)
- the exact "Your account" label, popup/expanded enums and disabled state

The result also reports visible-only counts for sign-in, account-menu and signed-in
controls.

It also carries a readiness timeline: up to six pinned reads of the same document,
about 2 s apart, inside the probe's existing deadline. Each read adds one sample
of finite values only:
- document `readyState`;
- bucketed counts (`none`, `1-9`, `10-99`, `100-999`, `1000+`) of all elements,
  undefined custom elements, custom-element hosts without an open shadow root, and
  iframes. A host without an open root is only counted; that does not show it has
  a closed root;
- body-text presence (`empty`, `short`, `long`; never the text);
- the route class;
- a fixed notice class: `access-denied`, `challenge`, `site-error` or `none`;
- the visible sign-in, account-menu, signed-in and banner sign-in control counts.

`stable` compares only the account-control structure across all reads. `stable` means only that the two reads were structurally equal; it is
never an authentication state. No text, attribute value, ID, URL or account value
is returned.

With `--target account-overview-structure` (bootstrap protocol v9), the same
command, locks, pins, timeline and cleanup run on one owned tab opened directly at
the fixed `https://www.hyatt.com/profile/en-US/account-overview`. There is no URL
input. This is developer evidence only. The production account route, account
proof, recovery and signed-out acceptance are unchanged.

The structure adds an `account-overview` route and link-target class. Each read
also adds one finite `overviews` entry:
- for each exact identity label ("Member ID", "World of Hyatt Number"):
  - the count of visible innermost elements with exactly that text;
  - their tag classes and open-shadow presence;
  - for each pairing (`labelControl`, the account reader's own `label` lookup;
    `dtDd`; `aria-labelledby`; adjacent sibling), the count of visible paired
    elements and whether every paired value matches the reader's identifier
    pattern. The value itself is never returned, stored or digested;
- separate visible counts for an exact "My Account" heading, a "My Account"
  control and a "Sign Out" control.

If the tab commits anywhere other than the exact overview URL, the probe ends with
one fixed `overview-route-*` reason (`login-path`, `path-mismatch`,
`query-mismatch`, `fragment-present`, `origin-mismatch`, `url-invalid`,
`route-noncanonical`). It doesn't inspect that page. A reason is reported only once
the redirect has settled (the same committed URL on two polls), or once the
document has been pinned. A `login-path` reason is never signed-out or login
acceptance.

Bootstrap v10 adds one final `resources` summary to the overview target only. It
is read once, after the timeline, from the same pinned document. The probe makes
no request and reads no body, header, text, ID or attribute other than
`script[src]`. The summary contains:
- **Custom elements:** up to 12 tag names. A name is returned only if it is
  lowercase custom-element grammar of at most 48 characters; others are counted as
  `invalidNames`. Each tag has a count, an undefined count (from `:defined`) and an
  open-root count, all bucketed. Undefined tags are listed first.
- **Scripts**, from `script[src]` and script resource entries, with query and
  fragment stripped:
  - up to 24 same-origin paths, returned only if the directories are letters or a
    version number, the filename is an `.js`/`.mjs` asset name, and the path is at
    most 160 characters;
  - up to 8 cross-origin hostnames;
  - a bucketed count of everything else, as `redacted`.
- **fetch/XHR requests:** up to 24 groups. Each group has the initiator; the scope
  (`same-origin`, `hyatt-subdomain`, `other`); a fixed path class (`account`,
  `profile`, `member`, `session`, `auth`, `other`); the exact integer
  `responseStatus` (0 or 100–599) or `unavailable`; a duration bucket; and a
  bucketed count. Request paths are never returned.
- **Timeline state:** `timeline` is `available`, `empty` or `unavailable`. An
  unavailable or empty timeline is never reported as "no requests".
  `possiblyTruncated` means at least 250 entries were buffered.

The summary is capped at 6 KiB, dropping the lowest-ranked rows and marking them
truncated. The whole overview result is capped at 16 KiB.

**v10 live evidence (credential-free, no password attempt).**
- **Loyalty structure probe:** succeeded.
- **First overview run:** `unknown-page` in phase `initial-account` with no stage,
  meaning an untagged browser error. It did not reproduce.
- **One bounded overview retry:** succeeded fully:
  - `next-route-announcer` was undefined. Next.js never registers it, so that is
    expected and doesn't explain the missing account values;
  - the account components (`be-benefit`, `be-button`, `be-icon`) were defined with
    open roots;
  - same-origin `profile` fetch groups returned 200;
  - most script paths were redacted because the v10 grammar excluded Next.js
    `_next` paths.

A 200 profile response is not identity or signed-in proof. A signed-out request
can also return 200, and the account proof still requires the exact salted
identity digest.

Bootstrap v11 (resources version 2) also returns public Next.js static script
paths:
- **Prefix:** exactly `/_next/static/` or `/profile/_next/static/`.
- **Directories:** at most 6. Each is a plain `[A-Za-z0-9_-]` name, an encoded
  dynamic route segment with matching brackets (`%5Bname%5D`, `%5B...name%5D`,
  `%5B%5B...name%5D%5D`), or a route group `(name)`.
- **File:** one `.js` file, which may start with one such dynamic segment.
- **Rejected:** any other percent encoding, dot segment, query, fragment or base
  path.

Paths are ranked:
1. build/SSG manifests;
2. `pages`/`app` route chunks;
3. `main`/`webpack`/`framework`;
4. the rest.

The path cap is 32, and truncation drops the lowest-ranked paths first. A separate
`nextRedacted` count records `_next` script paths that fail both grammars. These
paths feed a later fixed, cache-only static read of the public app modules. That
read finds which account fields the overview renders, under what label and from
which API, before any account-proof change is agreed.

**Hyatt account proof v8 (account 8, bootstrap 12, recovery 2).** The public
profile bundles show the overview layout calling the read-only endpoint
`GET /profile/api/member/profile`. A response whose `profile` is null makes the
layout navigate to
`/en-US/member/sign-in?returnUrl=<encoded overview URL>`. A present profile feeds
the user context (`memberId = profile.full.accountNumber`). Only a profile with
`full.accountNumber` counts as fully signed in; one with only `userName` is the
site's "Semi" state.

The proof therefore reads that endpoint itself, from the owned tab:
- **Routes.** The owned tab opens the exact overview URL. Only that URL and the
  exact sign-in URL are pinned; any other route keeps the existing `route-changed`
  failure.
- **The read.** One serialized ISOLATED-world reader:
  - first runs the existing challenge and denial notice checks;
  - then makes one GET with `cache:'no-store'`, `credentials:'same-origin'` and
    `redirect:'error'`;
  - reads at most 256 KiB inside one 5 s deadline that also covers streaming,
    parsing and hashing;
  - cancels the stream and aborts on timeout, the size limit or an error, and
    re-checks the pin before and after.
- **Classification:**
  - `profile` must be an own key. `profile:null` is signed-out. An absent key, an
    error envelope or any other shape is `account-profile-shape-invalid`;
  - a valid `full.accountNumber` (the existing identifier pattern) becomes one
    salted digest, `SHA-256(salt+'\0'+value)`, on the overview route only. On the
    sign-in route it is `account-profile-route-conflict`;
  - a missing account number (Semi) is `account-profile-identity-missing`;
  - `extended.loyaltyAccountNumber` and any rendered member-card/header
    `goldpassportId`, if present, must match, otherwise
    `account-profile-identity-conflict`;
  - HTTP errors (including 403), redirects and non-JSON bodies are finite
    `account-profile-*` stages. They are never signed-out or access-denied, so they
    never lead to a password.
- **Signed-out needs two explicit null reads.** The ordinary, attach and manual
  checks need two equal reads of one pinned document. `inspectHyatt` (recovery and
  bootstrap) needs a second null on the same document at least 1 s after the first,
  reporting `account-signed-out-unconfirmed` until then.
- **The sign-in route alone proves nothing.** If the overview layout moves the tab
  to the exact sign-in route after the first pin, the check settles that document
  once and needs its own two reads. Any other route keeps the existing
  `route-changed` failure.
- **Review hardening:**
  - **Response checks:**
    - an `error` or `errors` key is refused before classification, even beside
      `profile`;
    - the media type must be exactly `application/json` (parameters allowed);
    - any value resolved after the deadline is a timeout, checked again before a
      signed-out or ready answer;
    - the reader refuses an `href` other than the exact route it was given.
  - **Props scripts:** every present member-card/header props script (at most 8)
    must carry the same string `goldpassportId`; malformed ones conflict.
  - **No re-settle after ready.** The single overview-to-sign-in re-settle is
    allowed only before any ready identity was read; a ready account leaving the
    overview fails closed.
  - **Inspection pairs and navigation** (`inspectHyatt`):
    - a null pair must be uninterrupted (any early return or exception discards
      the first read);
    - after each read, the tab must still be committed at the same exact URL with
      no pending navigation, and a fresh pin must return the same ready
      document. Otherwise the read is discarded as `document-changing`, without
      navigating;
    - an unrecognized route gets at most one overview navigation per tab and
      phase, recorded before the update. A second one is
      `account-route-unrecognized`;
    - a traditional-login navigation or showing the tab starts a new phase, so
      the post-submission check keeps its one navigation.
- **No menu is opened.** The loyalty `account-structure` developer probe keeps the
  legacy loyalty URL.
- **No raw value leaves the reader.** The body, the raw identifier and URLs are
  never returned.
- **Status codes alone prove nothing.** A 200 profile response is not proof without
  the exact field.

**Hilton SDK-false stabilization (Hilton recovery v15).**
- **Branch reason.** When `getIsLoggedIn()` returns `false` beside visible sign-in
  evidence, `hiltonPage` now names the branch: `sdk-false-password-field` (a
  password field wins) or `sdk-false-signin-control`. A header "Sign In" can
  render before the SDK settles, so this is not yet signed-out.
- **Two further samples.** The shared `tabs.inspect` (check, manual and recovery)
  takes two more samples, 1.5 s and then a further 3 s later. Each checks:
  - the same committed URL with no pending navigation;
  - the same document;
  - `readyState` `complete`;
  - one `hiltonPage` read.
- **Results:**
  - both samples read the same branch: `sdk-false-stable-password-field` or
    `sdk-false-stable-signin-control`;
  - an authenticated sample becomes the result;
  - incomplete documents and changed negative branches have distinct finite stages;
    pending page stages are retained only from the fixed allowlist. Invalid replies
    report `document-discovery`. Nothing carries over into the next inspection.
- **Final check.** The final URL/document check always runs afterwards.
- **Effect on credentials.** No credential path changes: a negative that never
  stabilizes ends as the existing `site-changed` at the initial-window deadline.
- **Recovery initial wait.** Recovery's initial account loop keeps waiting on
  `sdk-false-document-incomplete`, as on its other settling stages, within the
  existing absolute 18 s window. Each new inspection repeats the full
  stabilization, so only a later stable negative reaches the existing single
  recovery path.
  - **Never completes:** the loop ends as `unknown-page`, or as `timeout` if the
    last bounded inspection outlasts the window. Either way the stage is kept and
    no credential was entered.
  - **Reported error:** the harness reports `LOGIN_NOT_READY` only for Hilton,
    only for a worker result of `unknown-page` or `network-error`, and only with
    all three receipt events: `hilton-recovery-initial-account`,
    `hilton-account-sdk-false-document-incomplete` and
    `hilton-recovery-pre-submit-no-effect`. The message is "no saved password was
    entered, repeat the request".
  - **Unchanged:** every other case keeps its existing code, and
    `sdk-false-branch-changed` and `document-discovery` still end the loop.
- **Post-guest read.** The second, post-guest login-state read maps `false` with
  sign-in evidence to the same named branch, so it is stabilized too.
- **Version gate.** Hilton `account` commands (check, manual, attach) now use the
  same `hiltonRecoveryVersion` handshake as Hilton recovery before dispatch:
  - an old or silent extension gets `update-required`, with no command sent;
  - the result is cached per live socket and re-probed after a reconnect;
  - the probe time comes out of the caller's command timeout, with less than 1 s
    left refused as `timeout`;
  - other providers are unaffected.

**Hilton pre-submission marker release.** The worker arms the Hilton suppression
marker before the credential leaves it. Each arming now writes a v2 marker with a
random 128-bit `attemptId`. `suppressHiltonRecovery` returns exactly what it wrote,
and `clearHiltonRecoverySuppression(directory, binding, expected)` deletes the
marker only if every field, including `createdAt` and `attemptId`, matches. Legacy
v1 markers remain readable and keep suppressing; no attempt can release them, and
there is no automatic legacy resolution.

The extension advances its phase only forward and fills the page only after
entering `submission`, so a validated result whose last phase is
`initialization`, `initial-account`, `login-document` or `form` never filled or
submitted. The worker releases this attempt's own marker only when all of these
hold:
- the result is structured and validated;
- the phase is one of those four;
- the status is `unknown-page`, `site-changed`, `access-denied`,
  `budget-insufficient`, `timeout`, `network-error`, `browser-required` or
  `permission-required`. `identity-mismatch` is conservatively excluded;
- no human verification occurred;
- the host closed cleanly;
- nothing was aborted;
- the connection and binding are unchanged.

The original failure result is kept, and only after a successful exact clear does
the receipt get `hilton-recovery-pre-submit-no-effect`; no success event is
emitted. Every other outcome keeps the marker. Success clearing also uses the
exact marker.

**IHG negative stabilization (IHG account v10).**
- **SDK missing.** A missing Gigya `getAccountInfo` is now always `pending`, whatever
  sign-in or sign-out controls are visible. The stage is `ihg-sdk-missing-loading`,
  `ihg-sdk-missing-complete` or `ihg-sdk-accounts-missing`. A check that never sees
  the SDK ends with that stage at the existing initial-window deadline: no login
  click and no password.
- **Conflicting controls.** A visible password field beside a sign-out control is
  `pending`/`ihg-signin-signout-conflict`.
- **Named reasons.** Every signed-out answer names its reason:
  `ihg-password-visible`, `ihg-sdk-unregistered` or `ihg-sdk-unauthorized`.
- **Confirmation.** `inspectIhg` accepts a signed-out answer only if a second read
  of the same pinned document, 1.5 s later, gives the same reason. Otherwise:
  - a pending result, a different reason, or a document or URL change is
    `ihg-signed-out-unconfirmed`;
  - authenticated passes the same post-read continuity pin;
  - access-denied, site-changed and network-error keep their terminal meaning.
- **Unchanged.** The flow's single credential-free restoration, its deadlines, the
  existing suppression markers and every credential path.

**Hyatt profile response-shape reasons (account v9, bootstrap 13, recovery 3).**
The former `profile-not-json` is split into fixed reasons:
- `profile-mime-other` for an explicit non-JSON type (the body is not read);
  `profile-mime-missing` is no longer emitted since v10 (see untyped responses
  below), but stays valid for older receipts;
- `profile-body-missing` and `profile-body-empty`;
- `profile-utf8-invalid` and `profile-json-invalid`;
- for `text/html` or `application/xhtml+xml`, read under the same 256 KiB and
  5 s limits and parsed into detached template contents: `profile-html-denied` or
  `profile-html-challenge` when a fixed `h1`/`h2`/`role=alert` heading matches,
  otherwise `profile-mime-html`.

Detached documents have no layout, so no visibility test is applied. These are
response-heading evidence only: they stay `context-changed`, never authenticated,
signed-out, a challenge, a denial or a human handoff, and no cause is inferred.
No response text leaves the reader.

**Untyped profile responses (Hyatt account v10, bootstrap 14, recovery 4).**
Live checks returned HTTP 200 from the exact endpoint with no Content-Type. The
site's own wrapper parses only `application/json`, so this is not its normal
contract. Such a response is now read under the same 256 KiB and 5 s limits and
put through the same strict UTF-8, JSON, error-envelope, shape, identity, route,
cross-check and digest validation:
- a strictly valid account yields the salted digest;
- `profile:null` is `profile-mime-missing-null`, an unconfirmed negative that is
  never signed-out;
- every other failure keeps its existing specific reason.

An explicit non-JSON type is never accepted: other types are not read, and HTML
gets only the heading classification. A missing header is not authentication
evidence; only the validated account body is.

**Hyatt profile reader world (account v11, bootstrap 15, recovery 5).** The
member-profile reader now runs in the page's MAIN world instead of ISOLATED, so
its one GET goes through the site's ordinary fetch context. This is a change of
request context only, not a proven cause of the untyped responses.
- **Unchanged:** the endpoint, the request options (no new headers), the 256 KiB
  and 5 s limits, every validation and reason, the exact `documentId` target and
  the exact-route binding. No site or security script is touched.
- **Pins stay independent.** Every document pin before and after the read is
  still a separate ISOLATED read of the same exact document. A reader row that
  names the pinned document never replaces the re-pin, so a replacement seen only
  by the re-pin still discards the read.
- **Trust.** Page script can observe or replace the globals the reader uses and
  can see the salt. The salt is a per-binding random value, not a secret, and the
  owned Hyatt document already holds the session, so the proof is no weaker than
  that document. It still needs the exact salted digest.

**Hyatt member-profile request bounds (account v12, recovery 6, bootstrap 19).**
Source review found a request burst: the account check retried every unrecognized
profile read after 250 ms for 20 s, and recovery's initial check (two inspections
per 200 ms poll), recovery's human completion (350 ms) and bootstrap's pre-form
check (200 ms) did the same through `inspectHyatt`. Each read is one GET of the
member-profile endpoint, and 403/429 were folded into a retried `profile-http-4xx`.
The live empty 200s and later 429 may have been aggravated by this; causality is
unproven.
- **One shared classifier** (`hyattAccountReasonRetry`) for every page reason:
  - `stop` (no further GET): `profile-http-4xx`, the new `profile-http-429`,
    `-5xx`, `-other`, `-redirected`, `-too-large`, `-identity-*`,
    `-route-conflict`, `-html-denied`, `-html-challenge`;
  - `once` (response anomaly): `-request-failed`, `-timeout`, `-body-*`,
    `-mime-*`, `-utf8-invalid`, `-json-invalid`, `-shape-invalid`, legacy
    `-not-json`, and a ready read without one identity. One more GET at least
    3 s later in the same pinned document; a second anomaly is a stop;
  - `retry`: no GET was made or the document is still moving (`pin-invalid`,
    `traversal-limit`, legacy DOM reasons); unchanged.
- **Account check.** A stop ends the check after its one GET as `site-changed`
  with its stage; an anomaly waits 3 s. The one re-settle to the exact sign-in
  document starts a fresh budget.
- **`inspectHyatt`** keeps a per-tab budget for the pinned document, checked
  before the reader runs, so every caller is covered. In automatic modes a stop is
  terminal `site-changed`. In human mode it stays `pending` with **no further GET
  for that document**; only a verified new document allows one more read, within
  the existing human deadline. No new retries are added.
- **Unchanged.** Two recognized observations (ready twice, or two explicit nulls
  with their existing spacing) are still required. Nothing here is signed-out, a
  credential failure, a reason for credential fallback, or persisted state; visible
  challenge and denial keep their statuses.
- **Gates.** Account 12 (harness ↔ extension), recovery 6 and bootstrap 19
  (worker ↔ extension) refuse an older extension that could still burst. The
  ordinary credential-worker rebuild picks these up; the accessor is unchanged.
- **Worker marker.** An installed worker built before this change embeds
  bootstrap 18/recovery 5: against the new extension it would fail its own
  version probe and misreport an extension reload. The worker manifest therefore
  adds `hotelHyattExtension`, exactly `hyatt-account-12-recovery-6-bootstrap-19`
  (`hyattWorkerExtensionMarker`, a leaf module over the three versions; a test
  ties the `build.mjs` literal to it). The credential client (bound and bootstrap)
  and the harness require it before spawning the accessor; a missing or stale
  marker is `HYATT_WORKER_UPDATE_REQUIRED` or `HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED`
  (client: `KEYCHAIN_WORKER_UPDATE_REQUIRED`), never an extension reload.
  `hotelHyattRecovery` stays `ordinary-extension-v3`, because the stable
  accessor's `BundleCheck.requireHyattBootstrapSupport` requires exactly that
  value and reads no other key; the accessor's bytes are unchanged.

**Hyatt overview navigation metadata (bootstrap 16, resources version 3).** Live
account v11 still saw the member-profile GET return HTTP 200 with an empty body,
and the developer overview probe's six reads all saw a complete document with 1–9
elements, empty body text and no controls, resources or scripts. Neither fact
proves signed-out state or a provider block. The existing one-time resource
summary of the pinned overview document now also carries `navigation`, read from
the page's own navigation timing entry. It makes no request and reads no URL,
header or body; the pin is checked before and after as before.
- **Match.** Exactly one entry, `entryType` `navigation`, `name` exactly the
  pinned overview URL. Otherwise `state` is `unavailable` (API missing or threw),
  `absent` (no entry) or `mismatch` (anything else), and every field is
  `unavailable`.
- **Fields.** `status`: integer `responseStatus` 100–599, else `unavailable`.
  `type`: `navigate`, `reload`, `back-forward`, `prerender`, `other`.
  `transfer`/`encoded`/`decoded` sizes: `zero`, `1-1023`, `1024-16383`,
  `16384-plus`. `worker`: `workerStart > 0`. `redirects`: `none`, `one`, `many`.
  Non-finite, negative or non-integer values are `unavailable`.
- **Limits of interpretation.** These are clues, never authentication state:
  - a decoded size under 1 KiB means a small delivered representation, not
    necessarily an empty one;
  - 16 KiB or more with a sparse DOM shows the content did not render, but not
    why; it does not specifically prove a hydration failure;
  - `worker: true`, a zero transfer size or other cache-like sizes are clues
    about delivery, not proof of response provenance or interception;
  - the browser reports zero redirects when any cross-origin redirect occurred,
    so `none` is not proof of no redirect;
  - a 4xx/5xx status records the document response only and is not by itself
    signed-out or provider-block proof.

One existing `account-overview-structure` probe is run after tests and install,
with no retry; a failure is reported as returned.

Live result: an exactly matching navigation entry with status 200, `encoded` and
`decoded` `zero`, `transfer` `1-1023`, `navigate`, no worker and no recorded
redirect, beside a stable, complete document of 1–9 elements in all six samples.
The overview document itself was delivered empty, as the profile GET had been.
This is no authentication conclusion.

**Hyatt login-route probe (bootstrap 17, developer only).** The existing
`login-form` target shares bootstrap's pre-form path, which requires a positive
signed-out read first. Live, it stopped at `initial-account` with
`account-profile-body-empty` without navigating, so it cannot show whether the
login route itself is available. `--target login-route` answers only that:

```
HOTEL_DEV_OBSERVATION=1 hotel dev hyatt-form-probe --source hyatt --profile NAME --target login-route
```

- **Path.** Same command, Hyatt target and transport locks, deadline and owned-tab
  cleanup. One owned tab is opened directly at the fixed traditional-login URL;
  there is no URL input. It skips the account read and signed-out preflight in
  this credential-free diagnostic only.
- **Reads.** Pinned, value-free form-shape reads (ISOLATED, the existing shared
  matcher) repeat about every 500 ms until the shape is `ready`, a notice appears,
  or the form budget ends; the last valid shape is kept. Then one existing
  resource summary (including navigation metadata) of that same document is read
  between two pins of it.
- **Never.** No Keychain, accessor, binding, salt, digest or suppression marker;
  no click, focus, fill or submit; no MAIN-world script; no account inspection,
  signed-out, session-present or authenticated classification. Production check,
  attach, recovery, bootstrap and the connect ladder are unchanged.
- **Result.** `{status:'login-route', shape, resources}`, accepted only for this
  target. Failures carry only `login-pin-*`, `login-form-unpinned`,
  `login-form-unrecognized` or `document-changing`; account and overview-route
  stages are refused. A pin reason such as `login-pin-path-mismatch` is a route
  reason only, never session presence.
- **Interpretation.** A ready form proves only that the login route is available.
  It does not prove signed-out state and does not authorize a login. A navigation
  `decoded` of `zero` means the login document was also delivered empty; `1-1023`
  means a small, not necessarily empty, representation.

**Hyatt login-route paired fetch (bootstrap 18, developer only).** Live, the
`login-route` probe saw the fixed sign-in document delivered as HTTP 200 with zero
body bytes, like the account overview and the profile GET. After its shape and
resource reads, the same probe now adds `fetches`: two same-origin GETs of the same
fixed URL from the same pinned ISOLATED document, `credentials:'omit'` first and
then `credentials:'include'`, otherwise identical (`cache:'no-store'`,
`redirect:'manual'`).
- **Bounds.** Each request has a 5 s abort deadline and a streamed read of at most
  64 KiB, then cancellation. The pin is checked before and after; a lost pin or
  invalid summary is `document-changing`. Nothing is retried. The credentialed
  request is `skipped` after an explicit 403, 429, or a denied, challenge or
  rate-limit notice on the first.
- **Values.** Per request only: status (100–599, `opaque-redirect`,
  `network-error`, `timeout`), MIME class (`html`, `json`, `none`, `other`), body
  bucket, `truncated` at the cap, and a fixed heading notice (`none`, `denied`,
  `challenge`, `rate-limited`, `not-html`, `unavailable`) read from detached
  template contents with the account reader's and public-page reader's patterns.
  No body, header value, cookie or URL is returned; no storage or cookie is read
  or cleared. The credentialed request may update cookies the ordinary way.
- **Interpretation.** A difference between the two rows is only an association
  with the credentialed request: navigation and fetch differ beyond cookies, and a
  non-empty body may be a challenge. It never proves cookie corruption and never
  justifies automatic cookie clearing, an alternate browser, or any change to
  account proof or recovery. Both rows empty leaves the empty member response
  unresolved; the next step is the normal known route only. An explicit refusal
  stops further probing. The existing `account-structure` target remains the
  optional public-document control.

**IHG destination route injection (IHG price v15).**
- **Live failure.** A live, authenticated IHG search ended `site-changed` at
  `destination-clarify`. The route helper returns its own finite phases, so that
  result can only come from Chrome rejecting the injection itself.
- **Config reads.** The helper now reads the page configuration (`IHG_Page`, the
  API endpoint and the public key) inside its guarded body, so a throwing getter
  or proxy gives `input-config`.
- **Rejection handling.** The flow treats a rejected injection as follows. A
  `HotelFlowError` (timeout, cancellation, refusal) is not a rejection and keeps its
  meaning; the same is true of the re-pin's own timeout or refusal. After a
  rejection, it waits for a fresh stable pin, then:
  - **same href, different document:** a proven replacement, so the injection is
    retried once. The helper makes only read-only public GETs with credentials
    omitted. A second rejection gives `destination-injection-replaced`;
  - **same document:** `destination-injection-rejected`, with no retry;
  - **a different href:** `destination-injection-moved`, with no retry.

  IHG price v16 sets a phase before the initial injection, re-pin and existing
  retry. Re-pin origin and document refusals have fixed phases. Failures preserve
  their original status and never include exception text.
- **Unchanged.** Deadlines, every terminal timeout, credentials and the account
  proofs. No exception text is recorded.

**IHG catalog destination phases (IHG price v17).** On the results document, the
catalog helper repeats the destination lookup before its GraphQL request. That
lookup reports `catalog-` phases, distinct from the route helper's own:
- `catalog-input-query` (including an invalid wait bound) and
  `catalog-input-document` (the document or href is neither the pinned one nor a
  correlated results URL);
- **configuration readiness (IHG price v18).** Before any request the helper waits
  for the public page configuration: `IHG_Page.Data` brand/language/country/locale,
  the endpoint and the key.
  - **The wait.** It polls every 250 ms, for at most the flow's fixed 10 s
    measured by elapsed time, inside the existing catalog invocation.
  - **Continuity.** Each poll rechecks the same document at a correlated href; a
    move gives `catalog-config-document`.
  - **One snapshot.** Once the configuration is complete and valid, one snapshot
    is used for both requests.
  - **What may wait.** Absent, `undefined`, `null` or blank values. At the bound
    the phase is `catalog-config-timeout-absent` (none of the three globals ever
    present), `-page`, `-endpoint` or `-key`, in that precedence.
    `catalog-config-lexical` replaces it when an absent endpoint or key exists only
    as a script-scope binding; only its `typeof` is read.
  - **What fails at once:**
    - an unsupported endpoint (`catalog-config-invalid-endpoint`);
    - a non-string or short key (`-invalid-key`);
    - a non-string or unsafe page field (`-invalid-page`);
    - an own accessor (`catalog-config-accessor`), which is never invoked;
    - a throwing descriptor or proxy trap (`catalog-config-threw`).

  Every configuration failure is `site-changed` and makes no request. No value or
  key appears in a result. `catalog-input-config` stays valid for older results;
- `catalog-destination-request` (`network-error`) and
  `catalog-destination-response-document`;
- `catalog-destination-response-4xx` (403 `access-denied`, 429 `rate-limited`,
  otherwise `site-changed`), `-5xx` and `-status` (any other non-ok status), and
  `-body`;
- `catalog-destination-shape`: a non-list is `destination-ambiguous`, an unsafe
  label is `site-changed`;
- `catalog-destination-match`: an empty list or no unique match is
  `destination-ambiguous`.

The harness reports `query-unverified` at `catalog-destination-shape` or
`catalog-destination-match` as `DESTINATION_AMBIGUOUS`, as it does for the legacy
`destination-clarify`, which stays valid for older results. Phases from
`destination-proof` onward are unchanged. Apart from the configuration wait there
are no retries, other readiness waits or pin changes.

**IHG Reward Nights and payment-only searches (IHG price v19).** A live
authenticated IHG cash search (Miami, November 23–26) succeeded at v18. The offers
request already asks for `IVANI` with the `alternatePayments` fieldset, and the
actual 2026-09-14 room-page capture showed `rewardNights.pointsOnly` and
`pointsCash` on that endpoint. v19 projects them from the same response; no
request, rate code, header or credential action is added.
- **Payments.** Any non-empty, unique subset of `cash`, `points` and
  `cash_points` is accepted by the protocol, the route, catalog, property and
  offers helpers and the ordinary harness. The request is unchanged. Without cash,
  the page skips the cash loop, returns no cash quotes, and cash coverage is
  `not-requested`.
- **Reward pass.** Only for a reward request, after the unchanged cash loop and in
  its own guard. Offers count when the plan is `isRewardNight` or `rewardNights` is
  present, and must pass the cash path's checks (available, room-only, one
  displayable SR room, exact period, quantity 1, exact adults, no children). It
  projects the room, rate, refund and cancellation fields; pure points; Points &
  Cash (`nonRefundable` and up to 20 options: deposit ID, USD, points, daily points,
  cash, purchased/redeemed points, consent) only when requested; and up to 20
  hotel fee rules. Reward cancellation text is the Points & Cash points-refund
  term, so like consent and `nonRefundable` it allows 8192 characters; longer or
  unsafe terms mark the offer `text` and are never truncated (cash cancellation
  keeps its 4096 limit). The confidential reward `totalRate` is never read. A malformed
  Points & Cash block is marked `invalid` and keeps its pure points. Reward
  problems never call the page's failure path and never change cash.
- **Summary.** A closed `rewardSummary`: status (`not-requested`, `captured`,
  `absent`, `uncorrelated`, `budget`, `error`), buckets for reward plans, offers,
  correlated offers, pure points, Points & Cash and options, ordered reasons
  (`availability`, `package`, `room`, `period`, `occupancy`, `shape`, `text`,
  `limit`) and `mixedDropped`. No provider text.
- **Budget.** The cash part keeps its v18 192 KiB acceptance unchanged. The reward
  part has its own 96 KiB (offers, fees and summary): Points & Cash options are
  dropped first (`mixedDropped`), then every reward offer (`budget`, summary only).
  The total page and `IhgPriceResult` limit, and the host frame limit derived from
  it, is 320 KiB, leaving 32 KiB for the envelope and the summary copy. An
  oversized total drops reward offers, never cash.
- **Fallback.** The flow validates the reward part separately; invalid reward data
  becomes a summary-only `error`, so it cannot make a valid cash result
  `site-changed`. A hotel left without cash is then an unavailable reward request.
- **Status and coverage.** The extension never marks points or Points & Cash
  available. `complete` is a cash-only request with cash; `partial` has cash or
  captured reward data for another requested payment. A hotel needs a cash quote or
  captured reward offers. Requested cash with no cash quote is `unverified`.
- **Unavailable explanation.** On `pricing-unavailable` for a reward request the
  result may carry the summary (`absent`, `uncorrelated`, `budget`, `error`), only
  after the existing final selected-account proof. A failed proof returns the
  account failure without it. The harness step appends `-rewards-<status>`.
- **Harness.** The room-page parser's reward logic is now the shared
  `applyIhgRewardOffer`, used by both paths with unchanged behavior, so points
  become available only after the existing reward and Points & Cash arithmetic.
  Invalid pure points set the hotel's points `error` with the failing step and
  never discard cash; missing reward data stays `unverified` with the summary
  reason. A reward-only search whose reward data all fails is `PRICING_UNAVAILABLE`
  (`ihg-rewards-invalid`). The ordinary path does not use the room cache, and the
  shared parser's behavior is unchanged, so no cache version changes.

**Hilton catalog continuity diagnostics.** A live selected-account search ended
`site-changed` at `hilton-catalog-document-continuity`. That label only meant the
re-pin after a catalog poll returned no document: a pending navigation, a blank
tab, a `loading` document, or a late navigation or route change. It did not
establish a cause. Diagnostics only; no status, retry or request changes:
- **Finite reasons** replace the combined label for new results. The navigation
  cases are `continuity-navigation-pending`, `-blank`, `-late-pending` and
  `-late-route`; the document cases are `-document-loading` and
  `-document-changed`; the rest are `-route-changed` (first tab read) and
  `-injection-rejected` (a non-flow rejection of the catalog or pin injection).
  The last two were previously mislabelled `driver-contract`. `document-continuity`
  stays valid for older results.
- **Progress first.** The failing poll's `fetch-sent`/`response-received` progress,
  checked against the fixed values, is kept before the re-pin.
- **One landing class.** After such a failure, one read-only look (at most 3 s, inside the
  existing deadline) records an optional `catalogLanding`:
  - `same-route-same-document`, `same-route-new-document` or
    `same-route-document-unknown`;
  - `search-other-query`, `hilton-sign-in`, `hilton-other` or `other-origin`;
  - `pending` or `unavailable`.

  It uses only tab reads plus the existing ISOLATED document pin, and keeps no
  URL or text.
- **Compatibility.** The field is absent unless set, valid only beside a
  continuity reason, and older results without it stay valid. The step appends
  `-landing-<class>`. The reason and landing lists are compiled into both the
  extension and the harness, so they must be rebuilt together. An older harness
  would reject a new reason as an invalid response.

**IHG recovery preparation (developer-only, `hotel-ihg-prepare-version` 11).**
`HOTEL_DEV_OBSERVATION=1 hotel dev prepare-recovery --source ihg --profile NAME`
with exactly one of `--inspect` or `--sign-out` prepares a real signed-out state
for a saved-credential recovery test. It never reads Keychain or runs recovery;
the next ordinary search does that.
- **Ownership.** It holds the Hilton transport and IHG target locks, uses only
  the bound account proof, and checks the installation before and after. It opens
  one fresh owned inactive tab at the fixed IHG home. The human-ownership record
  and any session anchor are never read, adopted, refreshed or closed.
- **Verification.** The existing account reader must prove the bound account on
  a settled document, and that document must still be the pinned one immediately
  before the action. Otherwise it settles and verifies again. A different account
  is `identity-mismatch`; an already signed-out session is `signed-out-before`.
  Neither reaches the control.
- **The control.** On that document one ISOLATED-world read classifies the
  site's own sign-out control as `none`, `hidden-only`, `one`, `many` or
  `unsafe`. It considers only `a`, `button`, `[role=button]` and `[role=link]`
  whose present names (aria-label, text, title) are all exactly "Sign out" or
  "Log out". It is `unsafe` for:
  - broader or disagreeing wording, or `aria-labelledby`;
  - a form or a disabled state;
  - an anchor without a credential-free `https://www.ihg.com` URL, whose
    per-anchor or base target is not self, or with `download`;
  - broader wording in a descendant's aria-label or title;
  - exact wording that is not on a control.

  The existing refusal and challenge checks run first. For `hidden-only`,
  `hiddenReason` names why the first hidden match is hidden: `inert`,
  `aria-hidden`, `hidden-attr`, `style` or `no-rects`. An overlay that makes the
  page `inert` or `aria-hidden` is not a closed menu.
- **The menu.** `menu` (`none`, `one`, `many`, `unsafe`) classifies visible
  elements linked to a hidden eligible control. A linked element either has an
  aria-controls region containing it, or is named by the aria-labelledby of its
  `role=menu` ancestor, or is the direct `<summary>` of its closed `<details>`.
  Only a native `<button>` with `aria-expanded="false"` (not disabled, not in or
  bound to a form, not in a link) or such a `<summary>` is safe. Any other linked
  element is `unsafe`. Nothing else is guessed: with no such relationship the
  menu is `none`.
- **Topology (v3, `--inspect` only).** A live inspect returned `hidden-only`,
  menu `none`, `no-rects`, and `hiddenReason` described only the first hidden
  match of any kind. `inspect` now also returns a finite, value-free `topology`:
  - `eligibleHidden` (`none`/`one`/`many`) counts hidden *eligible* controls only
    (unsafe and plain-text matches are excluded); at most two are described, and
    `truncated` marks more than two or a bounded scan (500 related elements);
  - per target: its own hidden reason; the nearest hiding ancestor within six
    levels (`depth` `1`–`6` or `beyond`, `cause` `display-none`/`visibility`/
    `closed-details`/`none-found`, a role class `menu`/`list`/`dialog`/
    `navigation`/`none`/`other`, and whether it is inside a header/banner or a
    nav);
  - visible elements related to that container, counted `none`/`one`/`many` per
    kind: `aria-controls` or `aria-owns` pointing into it, a `role=menu`
    `aria-labelledby`, a closed `<details>` summary, or a sibling
    button/summary/role-button (report only); for exactly one such element its
    kind, `aria-expanded` and `aria-haspopup` class, and whether the existing
    safe-expander rule would accept it.

  The pin is checked before and after. No text, ID, class, HTML, URL, account
  name or raw attribute value is carried. It is evidence only: proximity or a new
  relation kind never authorizes a click, and `--sign-out`'s expand and click
  are unchanged and return no topology.
- **Structure (v4, `--inspect --structure` only).** Live cap 3 found the control
  itself `style`-hidden under a `display:none` header ancestor six levels up, with
  no ARIA, `<details>` or sibling relation. Counts cannot show how the site opens
  that menu, so one optional, bounded read returns the real fixed hooks:
  - `chain`: the first eligible hidden control and its ancestors up to the
    header/banner root (at most 13 nodes);
  - `controls`: up to 40 visible interactive header elements, each with its
    nearest chain ancestor and a label only from a fixed public vocabulary
    (sign in/out, log in/out, account, my account, account menu, menu, main/open/
    close menu, profile, rewards, close), otherwise `text`/`empty`;
  - per node: tag, role, id, up to 12 classes, `data-testid`/`data-qa`, the
    `aria-expanded`/`aria-haspopup`/`aria-hidden` classes, `aria-controls`/
    `aria-owns`/`aria-labelledby` ID references, `hidden`/`inert`, computed
    `display`/`visibility`/`position`/`opacity`/`pointer-events` and sibling
    index. IDs, classes and test IDs pass a token filter (no email, run of four
    or more digits, UUID or hex nonce, or numbered account-like token); dropped
    tokens are only counted;
  - `css`: up to 20 selectors from readable same-origin sheets containing
    `:hover`, `:focus-within`, `:focus` or `:focus-visible` whose selector
    *without* those pseudo-classes matches a chain node, with the visibility-
    related properties they set. `match:'base-only'` records that the pseudo
    state itself was never tested: nothing is hovered, focused or dispatched.
    Cross-origin sheets are counted as unreadable.

  Never collected: other text, `href`, form values, `outerHTML`, storage, cookies
  or account identifiers. Pins are checked before and after; the result is capped
  at 16 KiB with explicit truncation, printed only to the developer CLI and never
  cached. `--structure` takes no selector, URL or script, requires `--inspect`,
  and leaves expand and click unchanged. Its purpose is one grounded choice of a
  native menu activation path, agreed separately before any action change.
- **Header diagnostic without a site session (v5, structure v2).** After account
  v12, a submitted password ended `password-effect-unknown` and the credential-free
  preflight then timed out on `ihg-signin-signout-conflict`: the account reader saw
  both a Sign In and a sign-out. `--inspect --structure` therefore no longer needs a
  proved site session. On one settled pinned document it reads the account once
  (still-loading SDK or document states are read again within the initial budget),
  stops on `identity-mismatch` if an available SDK identity (`authenticated` or
  `ihg-sdk-site-inactive`) is not the bound one, keeps refusals and challenges
  terminal, runs the same zero-click structure read and checks the pin again. The
  `inspected` result then carries the reader's last `stage` (null only when
  `authenticated`); it is evidence, never an account claim. Structure v2 adds
  `exactControls`: up to 8 visible elements anywhere in the document with the
  exact Sign In / sign-out names (and visible leaf sign-out text) — deliberately
  page-wide, the pre-v13 reader rule, even though account v13 counts only hooked
  header anchors — each with the matched rule as `label`, `leaf`,
  `inHeaderRoot`, the nearest `landmark` (`dialog` wins; else `header`, `nav`,
  `main`, `footer`, `aside`, `form` or `none`) and the same sanitized node fields;
  `exactTruncated` marks more matches or byte-budget removal. Plain `--inspect`
  and `--sign-out` still require `authenticated` for the bound account.
- **Why a sign-out is unsafe (v6, structure v3).** Under account v13 `--inspect`
  reported `control:'unsafe'` beside the visible native header sign-out. The scan's
  unchanged `classify` now also names its first failing check, and the structure
  read reports it without any value: `unsafeSources` (`none`/`control`/
  `plain-text`/`both`, from the scan itself), and on each sign-out
  `exactControls` entry (null on Sign In) its `classification` (`eligible`,
  `not-control` for plain text outside a control, `not-matched`, or one of
  `name-broad`, `name-conflict`, `aria-labelledby`, `descendant-broad`,
  `form-associated`, `disabled`, `href-missing`, `href-invalid`, `href-scheme`,
  `href-origin`, `href-userinfo`, `target-other`, `download`), an `hrefKind`
  category for a sign-out anchor (`absent`, `empty`, `hash`,
  `relative-same-origin`, `https-same-origin`, `https-other-origin`, `http`,
  `javascript-noop`, `javascript-other`, `other-scheme`, `invalid`; observation
  only, nothing is evaluated or allowed by it) and `pageVisible` (the scan's own
  stricter visibility). Every inspect, expand and click decision is unchanged;
  any change to which native sign-out may be clicked is agreed separately.
- **Native script-handled sign-out (v7).** The live v6 read showed the visible
  header `a.logIn-link.logOut.login-signout` failing only `href-scheme` with
  `hrefKind:'javascript-noop'`. The one agreed eligibility change: an anchor with
  IHG's `login-signout` hook, inside a `header`/`[role="banner"]` visible to the
  scan, whose href is exactly `javascript:void(0)` or `javascript:;` (whitespace
  and case tolerated; bare `javascript:` or any other expression is not), skips
  the URL checks. Nothing is evaluated by the extension; the one existing native
  click lets the site's own handler sign out. Every name, broad-scope,
  `aria-labelledby`, descendant, form, disabled, per-anchor/base target and
  download check still applies; every other link still needs a credential-free
  `https://www.ihg.com` URL. Account proof, pins, mismatch stops, the single
  click and the confirmed signed-out requirement are unchanged.
- **Unknown identity in the structure diagnostic (v8).** After the v7 click ended
  `sign-out-unconfirmed`/`member-identity-invalid`, the structure read itself
  stopped on that answer, contradicting its contract. Only for `--inspect
  --structure`, exactly `site-changed`/`member-identity-invalid` is now recorded
  as the result's `stage` (no account claim) and the same pinned read continues;
  a different available identity, challenge, refusal, network error and every
  other site-changed stage still stop, and plain `--inspect`/`--sign-out` are
  unchanged. Structure stays v3.
- **Native Sign In wording (v9, structure v4).** The v8 read showed a visible
  header `a.logIn-link.logIn-block.login-signin` whose public label is `text`
  (not an exact Sign In name), so the account reader cannot see it. `signinLabels`
  (at most two, `signinTruncated`) reports, only for visible `a.login-signin`
  inside a visible `header`/`[role="banner"]` (the scan's own visibility), the
  `aria-label`, text and `title` of the anchor as a shape (`absent`, `empty`,
  `whitespace`, `text`, `other`) and, for `text` only, the normalized wording if it
  is at most 80 characters of letters, spaces and `/ & ' ’ - + ® ™` with at least
  one letter; otherwise `other` with no wording. No other node, value, href, SDK or
  account field is read. The grammar limits, but cannot by itself rule out,
  personal words; it is applied only to the site's own Sign In anchor. No decision
  or account reader changes; any reader fix (including an empty `aria-label`
  fallback) is agreed separately from the observed wording.
- **Rendered Sign In class (v10, structure v5).** The live v9 read gave
  `aria-label` "Account Home" and text "Sign in Sign in" plus a member name, so the
  DOM text mixes rendered and hidden parts. Each `signinLabels` entry adds
  `renderClass` from the anchor's whitespace-normalized `innerText` (the rendered
  text is never returned): `empty`, `sign-in` (the existing exact Sign In names),
  `repeated-sign-in` (exactly two "Sign in" runs), `sign-out` (the existing exact
  names) or `other`. Diagnostic only. A later reader fallback, if agreed, must
  still require the rendered exact Sign In together with the SDK's positive
  negative answer and no header sign-out; "Account Home" alone proves nothing.
- **Shapes only (v11, structure v6).** The investigation is complete and the
  live DOM text of the Sign In anchor carried a stale member name, so every raw
  `wording` field is removed: each `signinLabels` field is now only `{shape}`
  (`absent`, `empty`, `whitespace`, `text` for ordinary label wording, `other`)
  beside `renderClass`. Structures v4/v5, or any field still carrying `wording`,
  are refused. Caps, pins, stops and cleanup are unchanged; no account, price,
  activation, worker or accessor change.

**IHG site-session activation (developer-only, `hotel-ihg-activation-version` 3; v2 uses the account v13 header rule, v3 also its v14 rendered fallback).**
`HOTEL_DEV_OBSERVATION=1 hotel dev prepare-recovery --source ihg --profile NAME --sign-in`
(not combinable with `--inspect`, `--sign-out` or `--structure`). Live cap 4 showed
a registered Gigya SDK identity matching the binding while the IHG header still
offered its own Sign In (a hidden mobile sign-out only). SAP documents that an SDK
session can need a user login action before the site's own session fires, so SDK
identity alone does not prove an IHG site session. This separate module
(`ihg-activation-*`; prepare v4 is unchanged) uses the prepare route's gate, both
locks, binding proof and installation recheck, and one fresh owned inactive tab:

1. The existing account reader proves the bound SDK identity on one settled pinned
   document (pending keeps waiting within the initial budget; only a confirmed
   signed-out answer is `not-sdk-authenticated`). The same document's header must
   show Sign In and no sign-out (`sign-out-visible-before`, `sign-in-unavailable`).
2. The existing `ihgAccountPage(href,'login')` injection runs once on that document
   (a pinned refactor of the private `openIhgLogin`; existing callers unchanged).
   `action` is `possible` from just before dispatch; a lost reply or throwing click
   stays `possible`, only a valid reply makes it `none` or `clicked`.
3. Read-only settling (8 s): a challenge is `challenge`; `form-shown` needs a
   visible password on two reads of one document at least 1.5 s apart.
4. Otherwise one navigation to the fresh IHG home and two same-document reads
   1.5 s apart (SDK reads may stay pending up to 10 s each).
   `site-session-confirmed` needs the bound SDK identity, a visible native
   sign-out and no Sign In on both; anything else is `unverified`.

The header reader repeats the account reader's exact Sign In/sign-out, password,
refusal and challenge rules (no new selector) and returns booleans only. Nothing
is clicked again, filled, submitted or signed out; no Keychain, binding, marker or
anchor is touched. The run is bounded to 75 s plus cleanup. `unverified` is
investigation evidence, not a proven human-only blocker. Since account v12 the
reader reports this SDK-only state as `signed-out`/`ihg-sdk-site-inactive` with the
identity kept in the extension; the diagnostic starts from that identity (or an
`authenticated` read, which now already shows a visible sign-out) and its
confirmation uses the same stricter reader.
- **Modes.** `--inspect` never clicks and returns `control`, `menu` and
  `hiddenReason`. `--sign-out` makes three ordered checks on the verified
  document:
  1. One `expand` injection. It never clicks a sign-out control. Only for
     `hidden-only` with menu `one` does it click that expander, once. It then
     reads, without clicking, for up to 2 s until exactly one control is visible.
  2. The same document pin and the bound account, proved again with the existing
     reader. A replaced document, a different account or a signed-out session
     stops here; a new document is never adopted.
  3. One `click` injection, which clicks only `one`, once, and never opens a
     menu.

  If no single control is available the result is `control-unavailable`, or
  `expanded-control-unavailable` after an expansion. `signed-out` needs the
  existing reader's confirmed signed-out read; otherwise it is
  `sign-out-unconfirmed`. Nothing is retried.
- **Action.** `action` covers only the sign-out control, never the expander. It
  is `none`, then `possible` from just before the click injection until a valid
  reply proves `clicked` or no click. Timeouts, cancellation, lost replies and
  cleanup failure keep `possible` or `clicked`. Inspect mode is always `none`. A
  thrown host or harness error carries no result and means unknown. After any
  `--sign-out` outcome other than `signed-out` with `clicked`, run only
  `--inspect` next; never repeat `--sign-out` after `possible` or `clicked`.
- Every result is finite, the owned tab is always closed, and no text, URL or
  identifier is returned.

**Hilton recovery preparation (developer-only, `hotel-hilton-prepare-version` 1).**
`HOTEL_DEV_OBSERVATION=1 hotel dev prepare-recovery --source hilton --profile NAME`
with exactly one of `--inspect` or `--sign-out` prepares a real signed-out Hilton
state for a saved-credential recovery test. It is a separate adapter: the IHG
preparation, the global handshake (protocol 16) and the credential worker are
unchanged. It never reads Keychain or runs recovery; the next ordinary search does.
- **Ownership.** It holds the Hilton profile lock and uses only the bound account
  proof. The extension opens one fresh owned inactive tab at the fixed Hilton
  account home and always closes it; the binding must be unchanged afterwards.
- **Verification.** The existing Hilton account reader must prove the bound
  account between two equal document pins. A different account is
  `identity-mismatch`; an already signed-out session is `signed-out-before`.
- **The control.** One ISOLATED-world read classifies `a`, `button`,
  `[role=button]` and `[role=link]` elements whose present names are all exactly
  "Sign out"/"Log out" as `none`, `hidden-only`, `one`, `many` or `unsafe`
  (conflicting names, aria-labelledby, form or disabled state, an anchor without a
  credential-free `https://www.hilton.com` URL, a non-self target or `download`).
  A menu counts only as a visible button with `aria-expanded="false"` whose single
  `aria-controls` token names the container of the one hidden control; nothing
  else is treated as a menu.
- **Sign-out.** At most one `expand` click on that opener, then the same pin and
  bound account again, then one click on the one visible control. After an
  acknowledged click the logout navigation is observed read-only until the tab is
  idle and stable (never interrupted); only then is the home page opened once, and
  `signed-out` needs the reader's confirmed negative there. A missing or
  unsettled outcome is `control-unavailable`, `expanded-control-unavailable` or
  `sign-out-unconfirmed`. A lost click reply stays `possible`. Nothing is retried;
  after anything but `signed-out` with `clicked`, run only `--inspect` next.
- After a successful saved-credential recovery, ordinary commands print the
  worker's single final category; only `hilton-success-password-accepted` says
  saved credentials were used.

**IHG recovery evidence (IHG account v11, worker `ordinary-extension-v2`).** An
authenticated IHG recovery result requires `passwordSubmission` and `human`.
Marriott results never carry them; Hilton's meaning is below.
- **Submission.** The page dispatches at most once: Gigya `accounts.login` or one
  native submit click. It reports `submitted` only for the site's acknowledgment:
  callback `errorCode` 0, or the click returning. Any other outcome after
  dispatch started is `submission-unknown`; every other page state proves no
  dispatch started. The flow sets `passwordSubmission:'unknown'` after the pin
  check, just before the injection. A valid reply sets `true`, keeps `'unknown'`,
  or resets to `false` (no dispatch). A rejected, missing or wrong-document reply
  stays `'unknown'`.
- **After an unknown dispatch.** Only the existing bounded, read-only response
  observation continues, and only while the run is neither cancelled nor out of
  budget; nothing is filled or clicked again. Expiry, cancellation or no
  observed effect is `password-effect-unknown`, and the guard stays armed.
- **Human.** `human` becomes `completed` when the flow enters human completion.
- **Success category.** After the same-host and independent proofs, both host
  closures, state continuity and the guard clear, the worker emits exactly one
  of:
  - `ihg-success-human-completed` (`human:'completed'`);
  - `ihg-success-password-verified` (`true`): an acknowledged password action
    followed by fresh proofs, not independent proof that it caused the sign-in;
  - `ihg-success-session-reused` (`false`);
  - `ihg-success-unclassified` (`'unknown'`).

  No failure emits one, and receipts without one are unclassified. The receipt
  envelope stays v1.
- **Retained guard.** A run refused by an earlier attempt's guard emits
  `ihg-proof-suppressed-before-dispatch` before `password-effect-unknown`: no new
  attempt was made.
- **Compatibility.** The extension, harness and worker must be rebuilt together.
  The exact account-version probe refuses a mismatched pair before any dispatch,
  and the client and harness accept only worker `ordinary-extension-v2`.

**Hilton recovery evidence (Hilton recovery v17, worker `ordinary-extension-v14`).**
An authenticated Hilton recovery result requires the same two fields, with a
stricter `true`.
- **Submission.** `'unknown'` from the moment the single click injection may
  start; only the page's pre-click `native-invalid` refusal proves no click and
  resets it to `false`. No click at all is `false`. `true` only when the response
  observer's final state is `accepted`: exactly one login POST to
  `/en/auth2/api/guest/login/*/` answered 200 with `status:'CONTINUE'` and a
  member-number shape, still unchanged when the result is returned. A submit event
  (`submit-dispatched`) alone, a lost click reply, an unrecognized or unfinished
  response, or any later conflicting observation stays `'unknown'`. Nothing is
  filled or clicked again.
- **Human.** `human` becomes `completed` when the flow enters human completion.
  The worker requires it to match its own verification callback; a contradiction
  is `failed` and keeps the guard.
- **Success category.** After the in-tab proof, the clean host close, unchanged
  state and the guard clear, the worker emits exactly one of:
  - `hilton-success-human-completed` (`human:'completed'`);
  - `hilton-success-password-accepted` (`true`): the site accepted this login
    request and the fresh account proof matched;
  - `hilton-success-session-reused` (`false`);
  - `hilton-success-unclassified` (`'unknown'`).

  No failure emits one, receipts without one are unclassified, and the receipt
  envelope stays v1. These events are not failure steps.
- **Compatibility.** The extension, harness and worker must be rebuilt together.
  The exact Hilton recovery probe (also used by Hilton account commands) refuses a
  mismatched pair before any dispatch, and the client and harness accept only
  worker `ordinary-extension-v14`. The Keychain accessor is unchanged.

**IHG registration flag.** Only an explicit `isRegistered:false` is
`ihg-sdk-unregistered`. A missing or non-boolean flag is
`site-changed`/`member-identity-invalid`, and an explicit `false` beside a visible
sign-out control, before or after the read, is
`pending`/`ihg-signin-signout-conflict`.

**IHG site session (account v14, price v22).** A registered Gigya identity is an
SDK session, not proof of an IHG site session: live activation showed a valid
bound SDK identity while the site's own header still offered Sign In and the
native Sign In opened a persistent password form. After a registered UID, the
reader compares the site's own header controls before and after the SDK read.
Since v13 those are only the site's native account anchors: a visible `<a>`
inside a visible `header`/`[role="banner"]` carrying IHG's hook (`a.login-signout`
or `a.login-signin`) with the existing exact public name. Live reads observed
`a.logIn-link.logOut.login-signout` "Sign Out" when signed in and
`a.logIn-link.login-signin` (role button, dialog popup) "Sign In" when signed out;
v12's page-wide rule had counted an unrelated class-less Sign In outside the header
as a conflict. Controls elsewhere (body, footer, dialogs), unhooked header links and
leaf text are ignored; the password, refusal and challenge checks stay page-wide.
The native Sign In click uses the same rule, so it can only open the hooked header
anchor (with the existing form, disabled and target guards). Missing or renamed
hooks are `pending`, never a session and never a credential trigger.

v14 adds one rendered fallback, observed live after the controlled sign-out: the
hooked header `a.login-signin` whose `aria-label` is exactly "Account Home" and
whose rendered `innerText` (not its DOM text, which kept a stale duplicate and a
hidden member name) is exactly the Sign In wording. It only corroborates the
SDK's anonymous (403005) answer, before and after the read and with no header
sign-out, giving `signed-out`/`ihg-sdk-unauthorized`; and it is a native entry for
the login operation (strict anchors first). With a registered SDK identity it
never yields `ihg-sdk-site-inactive`: alone it is `ihg-site-session-unverified`,
beside a sign-out a conflict, and any change pending. Authentication still needs
the stable native sign-out and no Sign In of either kind. Any other label,
repeated or extra rendered text, unhooked or non-header anchor is not a negative.

| Before and after the SDK read | Result |
|---|---|
| sign-out visible, no Sign In, no password | `authenticated` |
| Sign In visible, no sign-out | `signed-out`/`ihg-sdk-site-inactive` |
| both visible in either read | `pending`/`ihg-signin-signout-conflict` |
| controls changed, or a password appeared | `pending`/`ihg-controls-changed` |
| neither control visible | `pending`/`ihg-site-session-unverified` |

No header disappearance, hidden control or account-menu guess counts as a
session. `ihg-sdk-site-inactive` keeps the registered identity inside the
extension only; the existing 1.5 s same-document confirmation also requires the
same identity. Check, price, recovery and preflight compute its digest first: a
different account is `identity-mismatch` before any Sign In or credential use.
For the bound account the existing flows do the rest: one native Sign In, then a
persistent password form is `signed-out`, which leads to the one ordinary Keychain
submission. Final authentication anywhere needs the visible native sign-out on
both reads; if a correct password leaves no visible sign-out the outcome stays
pending or `password-effect-unknown` (suppression armed) for native structure
inspection, never success.

Gates: `ihgAccountVersion` 15 (check, recovery, preflight) and `ihgPriceVersion`
24 (v12/v20 introduced the classification, v13/v21 the header-hook scope, v14/v22
the rendered fallback, v15/v24 a stable fallback-only header with a registered SDK
identity as SDK-only signed-out; v23 account-failure stages); developer activation is v3. The
credential worker calls the host's credential-free `prepareIhgAccount`
probe before it arms suppression, so a stale extension is refused with
`extension-reload-required` and no dispatch. The worker manifest gains the
additive `hotelIhgAccount: ihg-account-15`; the client and harness refuse an older
worker with `IHG_WORKER_UPDATE_REQUIRED` before any Keychain read. The signed
Keychain Accessor reads only `hotelHyattRecovery` from that manifest (4 KiB
limit) and parses only worker status lines, so it is unchanged. Extension,
harness and worker are rebuilt and installed together.

**Local identity reading.** The user's request for authenticated selected-account
verification already authorizes the extension to read and digest the account
identifier locally, inside the owned tab. Raw identifiers, credentials and other
secrets must never leave the device or appear in results, logs or diagnostics;
only salted digests and finite evidence do. The exact account field used for proof
is agreed after the static evidence.

Recognition, per field:
- Labels use exact canonical phrases from visible `innerText`, with a
  `textContent` fallback.
- Otherwise a label may match the canonical phrase as a prefix at an explicit
  word boundary.
- Otherwise the input's exact accessible name (`aria-label` or
  `aria-labelledby`) can match.
- Type constraints apply, and all three fields must share one form.
- Distinct controls found by different strategies are a refusal.
- Autocomplete, name, id, placeholder or position are never used to match.

The submit control must be a submit-type `<button>` (the default type counts) or
`<input type=submit>` named "Sign In". From protocol v4, `ready` is structural:
the form is safe to fill, and a disabled submit is reported but allowed,
because the site may enable it only after input.

After the fill, the page waits at most 2 s, checking every 100 ms. Each check
needs no notice, the same three controls, button and form, and the written
values. The single native click happens only once the site itself has enabled
the button. The code never enables the button, sends no extra events, and uses
no other submit path. A submit that never enables returns `submit-unavailable`
(no click, values cleared). Bootstrap records it as `unknown-page`, phase
`submission`, stage `submit-still-disabled`. The suppression marker is
unchanged. The probe returns only finite per-field
strategy evidence, submit evidence, form booleans and the `ready` flag. No fill
or submit is reachable from it, and it reads no Keychain and writes no binding
or marker.

After the single submission the extension observes its owned tab passively,
without navigating or reading page content. A pending, loading or changing
document keeps the tab open, and a committed non-Hyatt origin fails closed. Only
the same committed `https://www.hyatt.com` document seen on two consecutive polls
returns `submitted`. That is lifecycle evidence that closing the tab will not
abort a navigation, not proof that login completed; the worker's separate fresh
attach remains mandatory. No stable departure within the response budget is
`password-effect-unknown`. The worker reserves 20 seconds for that fresh attach
and gives it only the time actually remaining before its fixed deadline; if
overhead consumed the reserve it fails bounded with `hotel-budget-insufficient`.

The bootstrap worker first opens a fresh owned account-check tab with a fresh salt. An
authenticated session establishes the binding without reading or submitting a
credential. Only a positive signed-out result may arm an unbound, transport-scoped
suppression marker and submit the enrolled three-field Hyatt credential once on
the fixed traditional sign-in route. Credential fields never supply account
identity. A second fresh owned account-check tab must independently return the
salted account proof. The worker may publish the first binding only after both
hosts close cleanly and the route, transport settings, connection and absence of a
prior binding are revalidated while both locks remain held.

Unknown password effect retains the unbound suppression marker. That marker also
blocks a later bound recovery on the same transport so a manual sign-in followed
by attachment cannot cause a second password submission. A verified account check
or explicit recovery reauthorization may clear the matching marker. Challenges,
credential rejection, access denial, cleanup failure and continuity changes are
terminal for the automatic attempt; human login remains the last fallback.

### Hilton recovery v12 submit guard

Hilton recovery negotiates `hotel-hilton-recovery-version` 12 with a
credential-free probe before any credential dispatch. The global hello is
unchanged. The worker manifest declares `hotelHiltonRecovery`
`ordinary-extension-v13` (since recovery version 16); older workers or
extensions are refused before credentials move.

**Submit readiness evidence (Hilton recovery v16).**
- **Source of the reason.** The read-only `check` mode of the same
  `hiltonRecoverySubmit` function that performs the click names the first failed
  click precondition, in the click's own order:
  - `route`, `form-count`, `form-target`;
  - `control-count`, `control-form`, `control-disabled`;
  - `button-target`, `own-override`, `prototype`;
  - `empty-value`, `native-invalid`, `handler-pending`, `exception`.

  `submit` mode returns exactly what it returned before. No values, validity
  messages, handler names or attributes are read out.
- **Flow.** Only `handler-pending` keeps polling within the unchanged 2 s budget;
  every other reason stops at once, as before. A row for another document is
  `document-mismatch`, and the budget ending is `deadline`.
- **Result.** A never-ready check still clears the password and returns
  `password-submit-not-ready`. In phase `submission` only, it carries
  `readiness:{first,last,checks}`, where `checks` is `0`, `1`, `2-4`, `5-9` or
  `10+`.
- **Worker and harness.** The worker records `hilton-submit-first-<reason>`,
  `hilton-submit-last-<reason>` and `hilton-submit-checks-<bucket>`, and the
  harness step includes them.
- **Unchanged:** suppression (the field was filled, so the attempt stays
  suppressed), the guard, the click limit and authorization.

Version 13 changes only the Hilton page reader's second login-state read, made
after the SDK's existing guest promise resolves. It now uses the same rule as the
first read:
- a missing method or a non-boolean result is pending;
- `false` is signed out only with visible sign-in evidence (a password input or an
  exact "Sign In" control).

Authentication still requires `true`, the same client, the same guest promise and
a valid member number. The probe version gates credential dispatch on the updated
reader. The worker manifest string is unchanged; a stale worker bundle fails the
probe before anything is armed.
- **Readiness:** after the fill and before the single click, MAIN-world readiness
  polls for up to 2 s. It needs the same exact filled form with the page's React
  `onSubmit` attached. If it never becomes ready, there is no click, the fields
  are cleared, and the status is `password-submit-not-ready` (suppressed).
- **Scoped guard:** the click runs with a window-capture `submit` guard scoped to
  the exact form. It cancels only the browser's native form submission, so page
  handlers still run, and is removed in `finally`. It is not absolute: an earlier
  window-capture listener that stops immediate propagation, or page code calling
  `form.submit()`, bypasses it.
- **Neutral result:** the guard's own cancellation never counts as handled. The
  result is the neutral `submit-dispatched`, plus a value-free count of window
  `error` events during the click.
- **Field lifetime:** only `native-invalid` is decided before the click and clears
  immediately. Every other answer, including `submit-not-reached`, `unknown-page`
  and a rejected or timed-out injection, may follow a click whose handler sent a
  request. These keep the fields through the same bounded response observation,
  then go to the fresh account proof, with no retry and no deadline extension.
  Without a stronger terminal answer or proof, the effect stays unknown. Every
  exit clears or closes the tab.
- **Suppression timing:** the worker arms suppression after the credential-free
  probe and before the credential leaves the worker. The marker is cleared only
  when all four hold: the exact expected proof, a clean host close, an unchanged
  connection and binding, and a successful clear. Only then are success events
  emitted.
- **Time budget:** `automaticTimeoutMs` is computed after the probe. The host
  caches a successful probe on the live socket and drops it on disconnect. A
  re-probe after a reconnect subtracts its elapsed time from the request
  (minimum 1 s) before sending.
- **Evidence priority:** a login request seen by the existing observer outranks a
  handler error. With no request and an error, the status is
  `password-submit-handler-error` (suppressed). Only the existing fresh
  final-account identity proof returns `authenticated`.

### Current gap and acceptance

S2-R1 below connects Alaska search to automatic renewal/Keychain recovery and
resumes the same request after positive sign-out. The separate authentication
commands remain for setup and diagnostics; ordinary search does not require them. The extension implements resource and first-hop
feasibility probes only. It does not yet perform credential login, verify account
identity or fetch flights. Delta and United searches remain unimplemented. No
probe result or separate successful login establishes compliance with this contract.

Acceptance requires a fresh consumer subagent to receive a normal synthetic search
task and use the documented public search operation without separate auth commands,
website exploration or implementation hints. The subagent is an acceptance tester,
never a runtime dependency. Record live evidence for automatic credential login,
identity verification and read-only fetching in one invocation, then account
switching A → B → A without cross-account results. Exercise expiry/recovery and
terminal errors with controlled fixtures; label fixture coverage separately from
live provider acceptance. Do not call the full feature complete until these
boundaries have been observed working.

## Earlier implementation and evidence

Status: K2 implemented; device setup and real worker-update Keychain acceptance
verified September 7. Real airline password recovery and native-upgrade
reauthorization remain pending. K2 below supersedes K1 packaging.
The target sequence is saved session, then Keychain automatic recovery on confirmed
sign-out, then human help only for missing enrollment or unavoidable provider/OS
verification. Do not defer this fallback until weeks of expiry measurement.
Native enrollment and one-attempt recovery are implemented but have not been
accepted against a real provider password form. The existing Alaska profile is
verified to reuse its session after Chrome restarts. Preserve that baseline.

Start with [device-local sessions](device-local-sessions.md). The earlier United
restart failure happened without --restore-last-session, and with Remember me
unchecked. It did not establish that a credential store was necessary. Neither
does it prove that session restoration will eliminate every re-login.

## Background operation requirement

The September 7 user requirement supersedes visible routine recovery: ordinary
operations must remain in the background, without automatic visible fallback.
[Revision K3-F](plans/background-authentication.md) implements headless Alaska/Delta
recovery using the existing launcher after Delta login-page reachability passed.
It supersedes the earlier R2 pause and K1 visible-verification behavior. Initial
Delta password acceptance remains pending; United transport/search are unresolved.
Existing Keychain and saved-session evidence remains valid within its recorded scope.

## Required behavior

Minimize human intervention and unnecessary sign-ins after device setup. Preserve
the browser's session and device trust, renew authorization through supported
mechanisms where available, and then attempt one bounded automatic sign-in if positive signed-out evidence
remains. A generic request failure must never trigger password submission.
Do not assume airlines provide a personal OAuth refresh API.

The Keychain helper addresses confirmed routine sign-out, not HTTP2 errors,
access challenges, changed page controls, or other transport/browser failures.
Do not submit credentials merely because a request failed. A new password login
may itself prompt verification; measure this rather than promising it away.

## Native enrollment and access

Enroll directly through a native secure input window into nonsynchronizing macOS
Keychain entries bound to an explicit source/profile. Never put secrets in chat,
tool output, arguments, environment variables, clipboard steps, repository files,
or diagnostic logs. No agent-facing get-password endpoint.

Install the helper at a stable device-local location with a stable signed identity
and appropriately scoped Keychain access. Rebuilds and identity changes can
require OS approval; this is a maintenance cost to validate, not a solved detail.
No all-applications ACL, arbitrary shell-interpreter access, weakened OS protection,
or mandatory per-request Touch ID prompt. An unlocked user session/keychain is a
prerequisite; OS prompts after security changes cannot be guaranteed away.

The installed helper, not arbitrary checkout scripts, performs secret-bearing
operations. Bind fills to exact approved origins and recognized forms. Never
accept a caller-supplied URL or script to receive a secret. Return short text and
allowlisted diagnostics; disable raw credential-bearing traces.

## Recovery boundaries

Use the same source/profile lock as browser operations. Require positive evidence
of sign-out, attempt one bounded recovery, verify authentication, and resume the
original task. Changed passwords, locked Keychain, unknown pages, network failures,
or account verification produce distinct outcomes without looping password retries.

Do not disable MFA or promise automatic SMS, push approval, biometrics, passkeys,
CAPTCHA, or account recovery based on stored passwords. A source that repeatedly
requires human verification has not met unattended acceptance.

A daemon is not required merely to retain session cookies: Chrome restoration
already does that in fixtures. Introduce a long-lived runtime only if measured
source behavior justifies its extra lifecycle and installation work. An extension
remains optional and cannot make an expired session valid.

Passwords increase the impact of local compromise compared with session tokens.
The user selected Keychain to support automatic recovery. Keep this exposure
limited through explicit source/profile enrollment and origin-bound use, and test
actual recovery rather than claiming a stored password guarantees success.

## Acceptance before adoption

- Enroll via native UI and prove secrets never reach agent-visible channels.
- Repeated operations cause no additional human or Keychain prompts.
- Verify source/profile isolation, concurrency and origin-bound secret use.
- Exercise controlled sign-out and a real provider expiry where possible; prove
  automatic sign-in and resumption, not merely a successful password fill.
- Test process, browser and device restarts separately.
- Exercise changed credentials, locked Keychain, unexpected pages and MFA.
- Preserve all existing browser state during setup and upgrades.

One manual login a month is not an accepted requirement. The target remains
minimum human intervention; the evidence determines whether this fallback helps.

## References

- [Apple Keychain Services](https://developer.apple.com/documentation/security/keychain-services)
- [Apple keychain synchronization attribute](https://developer.apple.com/documentation/security/ksecattrsynchronizable)
- [Apple macOS keychain implementations](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)
- [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

## Implementation revision K1

Codex and the existing Claude collaborator agreed on the direct-Keychain design
before implementation and explicitly realigned on K1 after integration review.
Missing installation remains an actionable setup requirement; review withdrew a
proposal to skip directly to manual airline login because that conflicts with the
user's required recovery order. The user selected this fallback; Chrome Password Manager
is not a substitute. Review resolved the main choices: native helper owns the
secret-bearing worker pipe and profile lock; the operating system verifies sealed
bundle resources; the worker shares the Alaska session inspector; raw stderr is
discarded; a stable local certificate and fixed bundle identifier replace ad-hoc
signing. No system trust-root changes are required by this design. Actual access
across rebuilds still requires an acceptance test. Local session IDs and raw review
outputs are retained in the development session record outside Git.

The implementation is in packages/credential-accessor, packages/credential-worker,
and packages/flight-harness/src/credential-helper.ts. auth login first reuses the
saved session and tries login-page renewal. Only positive signed-out evidence
allows recovery. The installed helper uses a fixed Alaska URL, pinned origins,
recognized main-frame form semantics and one submission per login phase. It exposes
no secret-read command or caller-selected worker/URL.

A verification step during recovery keeps the same browser and profile lock, emits
one constant progress token, and waits for the human to clear it. Unknown layouts
and credential rejection stop without a password retry. Missing enrollment opens
a native secure-input dialog. Source-specific verification, transport errors and
unknown states never imply that credentials have expired.

K1 packaging was rejected by real acceptance below. Its previous expectation that
changed native build B could read without interaction is not a requirement of K2.
The core private-pipe, source, profile and origin restrictions remain in force.

## Evidence that changed K1 packaging

K1's native-rebuild assumption failed on September 7. Signing and strict validation
passed after the user's one-time approval, without trust changes. A changed native
executable was denied access to a disposable item even at the original path;
securityd reported a cdhash partition mismatch. The original build read and cleaned
the item successfully. [Apple's partition implementation](https://github.com/apple-oss-distributions/Security/blob/main/securityd/src/clientid.cpp)
assigns unclassified signed code a partition based on the specific build hash.
The shared designated requirement alone therefore does not provide access across
these native rebuilds. No production airline credential was enrolled.

The accepted K2 correction keeps the credential app unchanged during routine
updates and puts the evolving worker in a separate signed bundle. This avoids
repeated native rebuilds while preserving OS access controls. Native-app changes
remain explicit maintenance with possible OS reauthorization.

## K2 agreed implementation plan

Status: jointly aligned and implemented; replaces K1 packaging and its
native-rebuild acceptance assumption. Codex accepted Claude's five refinements
before implementation. Scope and verification results are recorded below.

Keep PersonalAssistantHelper.app immutable during routine setup. Package the Node
executable, entry.js and dependencies in a separate PersonalAssistantWorker.app
next to it. Each bundle has a fixed, distinct identifier and is signed with the
same device-local certificate. The helper validates both signatures and resources,
compares leaf certificate DER bytes, and requires the worker's main executable to
be its owned, nonsymlinked Node binary. It accepts no caller-selected worker path.
The Node binary is part of the signed worker; its system/Homebrew shared-library
requirements remain prerequisites, not a claim of a standalone macOS distribution.

The signed worker plist declares PAWorkerSources and protocol compatibility. The
native helper validates source syntax/profile binding and requires source membership
before credential access. This removes source-specific native rebuilds. Helper and
worker protocol versions must match supported ranges at installation and runtime.
Unknown, unsigned, differently signed, tampered or incompatible workers fail closed.

Add authorize SOURCE PROFILE for deliberate native upgrades: validate the bundles
and binding, hold the profile lock, allow the OS's normal Keychain authorization
prompt, read only internally, and return a status without values. No automatic
permission broadening, partition changes, trust changes or all-applications ACLs.
Routine recovery continues to disable Keychain interaction and fails distinctly.

Implementation sequence and ownership:
1. Native helper/installer: split bundles, validate signer/resources/protocol/source,
   support authorize, and preserve the installed helper on routine worker updates.
2. Repo setup: install npm/uv dependencies; an explicit credentials setup option
   creates/reuses the signing identity, builds the worker, validates the update path
   using a disposable item, and installs only after acceptance. No airline secrets
   are collected as part of dependency setup.
3. CLI/skill: expose native reauthorization as maintenance; agent starts any needed
   native enrollment separately with explicit source/profile. No user terminal work.
4. Verify focused native/harness tests, then real disposable-item acceptance across
   a worker update while the native app hash stays unchanged. Reject wrong worker
   identifier/signer/resources, ad-hoc native copy and incompatible protocols.
5. Verify first installation and routine repeat setup, installed helper preflight,
   then native credential enrollment and real provider recovery separately.

The installer preserves previous bundles and refuses incompatible updates. It must
not silently rebuild an installed helper. A deliberate native upgrade is explicit
and may require authorize per enrolled source/profile. No real account is signed
out or reset for tests. The existing Alaska session and all migration backups stay
intact. United/Delta search and password-form acceptance are still unfinished.

Local evidence and exact collaborator session details remain outside Git. The
read-only architecture review completed successfully; the earlier provider service
rejection produced no review and is not counted as agreement.

## Verified setup and remaining acceptance

The repository entrypoints are npm run setup (locked npm/uv dependencies) and
npm run setup:credentials (dependencies, local signing identity, worker build,
mandatory real disposable-item acceptance, then signed installation). The agent
runs these commands; any Mac authorization happens only in the native OS dialog.
Setup does not collect airline credentials. Runtime state is outside all checkouts.
Prerequisites: Node 22+, uv, and for credentials, macOS Swift tools and Google Chrome.

Initial and repeat credential setup both completed successfully on September 7.
The real acceptance test passed twice: A reads before and after a worker update
with unchanged native cdhash; unsealed, ad-hoc and wrong-identifier workers fail;
changed native B at the same path is denied; restored creator A reads again.
Cleanup restores the complete original signed A bundle without re-signing it,
deletes only its exact dummy item, and verifies absence. Failed cleanup retains
creator A for recovery. Both runs verified removal; no dummy items remain.

Repeat setup preserved the entire installed native app byte-for-byte. Both
installed signatures passed strict verification, the packaged Node ran, and native
recover preflight validated the installed pair and returned not-enrolled for the
selected Alaska profile before enrollment. Validation
also passed TypeScript check/build, 62 harness tests including browser fixtures,
and 279 native checks. These tests establish the setup/update path, not airline
password-login success or indefinite session lifetime.

Native Alaska enrollment has since completed. A fresh consumer subagent verified
noninteractive credential access, the installed recover operation, and auth check
after reopening, all without another prompt. Actual password submission remains
unproven because the profile was already authenticated and the public recovery
result does not distinguish reuse from password login. Next acceptance requires
a real password recovery when an appropriate signed-out provider flow is available. Preserve the working Alaska
profile; do not reset it to manufacture a test. A prior anonymous Alaska probe
reached provider verification before a password form, so form handling still has
fixture evidence only. The authorize command for deliberate native upgrades is
implemented and unit-tested but live OS reauthorization remains unverified.
United/Delta authentication and search remain unfinished. Extension, WebKit and
raw Chrome alternatives remain frozen while this primary path is validated.

Additional September 7 acceptance: the real-item test also refused an ad-hoc native
copy and an incompatible worker protocol, then restored creator A and verified
dummy-item removal. Claude’s scoped K2 integration review found no correctness
blocker. Its error-mapping finding was fixed: invalid helper/worker installation
now returns KEYCHAIN_SETUP_REQUIRED, while actual vault denial remains distinct.
TypeScript check/build and six affected tests passed after that fix.

## Search recovery integration — S2-R1

Status: jointly aligned and implemented; controlled recovery and live search
acceptance passed. Real-provider password recovery remains unexercised. This closes the
supported-search orchestration defect identified under S2. It does not establish
Delta/United search support, stable provider-account identity verification or
ordinary-Chrome credential delivery.

Relevant code: `packages/flight-harness/src/core.ts`, source adapters, the shared
session/recovery modules, cache, CLI diagnostics and `skills/flight-search/SKILL.md`.

The public search interface remains unchanged. Check search capability before
profile lookup, cache access or browser authentication. Supported cached requests
retain existing source/profile isolation and freshness. A live request first uses
the adapter's normal session check and search. Only a typed positive signed-out
result invokes one automatic login/recovery with interactive mode and automatic
enrollment disabled. After recovery, repeat the original unmodified query. A
second positive sign-out is terminal; the caller must not coordinate another login.

Allow one transient network retry of read-only search across the entire operation,
including before and after recovery. Do not retry the credential-bearing recovery
or infer sign-out from network errors, HTTP 403, unknown pages, challenges or
rate limits. This is a bounded attempt budget using the existing browser/request
and native-helper timeouts, not a new wall-clock deadline implemented by abandoning
running work. Do not add uncancellable timeout races.

Invalidate only the selected profile's cache before recovery. Preserve existing
browser/native locks; the browser operation must release its lock before calling
the helper that acquires it. No operation-spanning lock may be held across the
native helper. This increment does not promise serialized account replacement in
a shared browser context; current Alaska profiles remain separate managed contexts.

Missing enrollment returns KEYCHAIN_SETUP_REQUIRED with a credential-missing
diagnostic step; a second signed-out result returns RECOVERY_FAILED. Ordinary search must not open a native enrollment window or visible
browser. Explicit setup/login commands retain their existing behavior. Record
allowlisted recovery/retry steps in the original search's diagnostic context;
never print credentials, provider account fields, cookies or raw exceptions.

Verification: type check, focused orchestration/cache/CLI tests, existing suite,
a controlled real-browser login-to-fetch fixture, and a fresh consumer's live
Alaska search using the ordinary skill/interface with forced refresh. Unit and
fixture tests must prove no extra login loop, no interactive fallback, correct
original-query resumption and no stale result after a failed refresh. Record live
results separately: a reused session cannot establish real password recovery.
Unsupported Delta/United must fail locally even if an old cache exists.

Alternatives: unconditionally calling login before every search adds browser
launches and login latency to working requests. Asking the agent to call login
leaves the defect in place. Catching every access/network error as sign-out risks
unnecessary credential submissions. The typed positive-sign-out path reuses the
existing automatic login implementation and preserves error distinctions.

Remaining full-S2 work: a secure extension credential path, positive stable account
identity binding and verified profile switching, then account-aware Delta/United
search adapters. No completion claim for those follows from this increment.

Codex and Claude explicitly align on S2-R1. Review confirmed the typed SignedOutError
survives browser cleanup. Codex accepts all review conditions: thread allowEnrollment
through to the helper before any enrollment call, gate unsupported adapters before
profile/cache access, keep locks unnested, preserve a shared one-retry network budget
and one recovery attempt, and report terminal outcomes honestly. Cache invalidation
is included. No account identity or extension-login completion follows from this work.

### S2-R1 verification and latest clarification

The September 7 clarification applies the session/credential/fetch sequence to all
future information tools. Credentials are keyed by source/profile; terminal results
must identify login/setup needs in short plain text without requiring callers to
reverse-engineer diagnostics. User-guided setup must save credentials securely and
verify the resulting session; manual website sign-in alone does not enroll Keychain
credentials. A consolidated setup flow and provider-account identity binding remain
full-S2 work, not hidden assumptions of this narrower search integration.

S2-R1 implementation review by Claude found no blocking introduced defects. Type
checking and 19 focused tests passed. Full suite: 75 passed, 22 optional skips.
A local real-browser fixture passed in 43.423 seconds: one CLI search encountered
sign-out, automatically submitted synthetic credentials through the fixture helper,
reopened the profile and fetched its fare, all headless. This verifies browser/lock/
orchestration handoff, not native Keychain access or real-provider password login.

Fresh public-consumer live acceptance: an Alaska forced-refresh search for SEA–SFO
on September 21 returned three displayed options in 17.52 seconds, exit 0, with no
manual authentication, visible browser or agent-coordinated recovery. Delta returned
SEARCH_NOT_IMPLEMENTED, exit 13, in 1.30 seconds before authentication. The Alaska
run establishes live search success, not password recovery or stable account binding.

Consumer findings prompted two small interface fixes: search subcommand help now
works, and public failures include short login/setup/support reasons as well as the
private log path. One-way results no longer mention return alternatives in their
caveat. Type checking and 22 focused parser/CLI/recovery/diagnostic tests passed
after these edits. A second fresh consumer verified the revised public failure/help
output: Delta returned its unsupported reason directly (exit 13, 1.12 seconds),
and search help succeeded (exit 0, 1.10 seconds). No diagnostic reading or human
login was needed. Normal execution permissions resolved sandbox IPC restrictions. The earlier Claude review covers the recovery
logic before these wording/help changes. No native-helper or extension update was
required, and no saved browser profiles were reset.

Final verification after the public-output/help fixes: 77 tests passed, 22 optional
tests skipped (99 total), type checking and patch whitespace checks passed. The
controlled browser fixture and two fresh-consumer results above retain their exact
scopes; actual provider password recovery and full S2 acceptance remain incomplete.

## Account binding and consolidated setup — S2-R2a

Status: jointly aligned by Codex and Claude before implementation. This is a shared
foundation for the active United, Delta and restructuring goal, with Alaska as its
first live proving ground. It does not complete the broader S2 contract.

### Behavior and evidence

`auth setup --source SOURCE --profile NAME` owns profile creation (with existing
legacy-migration guards), native credential existence/enrollment, background login
and verified session reopening. It distinguishes credentials stored, session reused,
and credentials actually submitted with an account verified. Already enrolled
credentials do not open another enrollment dialog. Unsupported account-bound setup
fails before enrollment. Ordinary search never opens enrollment or visible Chrome.

Alaska's public search layout consumes `data.user.personId`. The fixed same-origin
`/search/__data.json` response is a Svelte reference table: null `user` means signed
out; a valid user with nonempty string personId identifies the account. Anonymous
and authenticated schema observations and two clean browser restarts established
this contract. Identity stays inside the tool; no account identifier enters logs.
HTTP errors, malformed tables, redirects and missing identity fields are distinct
from positive sign-out and must not cause password submissions.

The first binding requires a fresh, empty, assistant-owned browser subdirectory,
actual password submission by the signed worker, authenticated provider evidence,
a valid server identity and clean browser close. A legacy signed-in root session
cannot establish credential ownership. Save `.account-binding.json` atomically in
the source/profile root: version, exact source/profile, random salt, SHA-256 of
salt plus identity, selected `.account-session-UUID` subdir and timestamp. Validate
strict schema, size, owner-only mode, owner, no-follow file reads and an owned,
non-symlink subdir inside the profile before use. Preserve the root browser data.

`withBrowser` resolves the bound subdir for all supported sources under the existing
source/profile flock. Native recovery holds that same lock through worker exit.
Never hold a TS browser/profile lock while invoking the native helper. The native
helper protocol and installed bundle remain unchanged; only the separately signed
worker is updated. Bootstrap binding cannot be written by a merely signed-in
manual flow. A missing binding or known wrong account triggers one typed recovery
attempt; malformed identity, transport errors and challenges remain terminal.

An alias retains its first proven airline identity across password updates. Another
account uses another alias; there is no implicit rebinding. A wrong bound session
causes recovery in a fresh candidate, adopting only after password submission and
an expected-identity match. Recovery of an expired bound session may use its current
context but must verify its expected identity. An in-context wrong-account result
is terminal IDENTITY_MISMATCH; keep the binding intact and refuse further fetching.
No password retry, automatic logout of ordinary Chrome, or cross-account result.

Failed fresh candidates remain private and unselected; no binding is written and
no candidate continuation is claimed. Provider verification returns a terminal,
actionable result. Each later explicit attempt uses a new candidate. UUID candidate
directories can accumulate after failures; this is an accepted disk-use limitation
for this increment, preferable to deleting possibly useful verification state.
No pending marker, TTL, daemon or general garbage collector is introduced.

Cache schema 4 carries account-binding provenance. Missing/different binding is a
miss, including all pre-binding caches. Cache hits are account-bound historical
snapshots; they do not claim a live session/password check. Live fetch verifies the
server identity before flight retrieval, and the binding may not change between
verification and cache write. Credential enrollment clears that profile cache but
does not erase its established identity or claim the new password worked.

### Implementation, tests and limits

Implement shared identity storage/parser first, bound browser/session/recovery and
cache next, then consolidated setup and docs. Relevant code is in flight-harness
profile/browser/cache/core/CLI/source modules and the separately signed credential
worker. Only Alaska has an evidenced server identity contract here; Delta/United
setup/search must retain explicit unsupported boundaries until their extension
credential and information paths are implemented and verified.

Test strict file validation, account A/B isolation, first binding only after actual
password proof, mismatch/unknown/HTTP handling, old-context preservation, candidate
selection across reopen, cache invalidation/provenance and one-shot recovery.
Use `npm run check`, focused tests, the full suite, and opt-in real-browser fixtures.
Update the signed worker through normal repository credential setup, preserving the
native bundle. A fresh consumer must use documented `auth setup` and ordinary
search with the existing enrolled Alaska alias; record actual password proof
separately from session reuse. A/B/A uses controlled accounts in fixtures unless
multiple real accounts are available. Blocked live behavior is not a pass.

Codex and Claude explicitly align on S2-R2a. Critiques resolved: root-session reuse
cannot prove password ownership; fresh bootstrap fixes that. Immutable expected
identity avoids a credential-update rebinding state machine. No pending marker or
TTL is needed because failed contexts are never selected. Known mismatch is typed
and recovery remains bounded; in-context mismatch is terminal. Existing unbound
Alaska fetch now requires this one-time bootstrap, while its legacy browser data
is preserved. Account-binding live acceptance remains pending at implementation start.

### Credential enrollment requested ahead of accessor implementation

The user requested storing Alaska, Delta, United, Marriott, Hilton and IHG sign-ins
now, independently of later website testing, and explicitly deferred a new
credential interface. Use the existing generic native Keychain enrollment dialog.
Its signed worker's source declaration permits these six credential namespaces;
that membership does not claim browser recovery or search capability. The current
recover entry point still accepts only Alaska/Delta. Preserve the native helper.
No new credential CLI, ProfileStore generalization or bulk-setup product is part
of this immediate request. Source/profile metadata uses the existing device-local
layout; hotel browser data in its separate checkout remains untouched.

The existing Keychain service prefix includes `flight` even for hotel entries;
retain it for compatibility rather than change the native helper or copy secrets.
Future accessors must use these same source/profile keys. Enrollment confirmation
proves storage only, not correct passwords or working website login. A normal
worker update must retain the six-source enrollment declaration.

### S2-R2a verification result

Type checking and worker build passed; the full suite passed 83 tests with 23
optional skips. The account-switching browser fixture passed in 31.998 seconds
with synthetic credentials. Early fixture failures were traced to a mocked HTTP
redirect escaping interception; the corrected fixture returns its signed-in page
directly and does not require a live provider. Routine signed worker installation
preserved the native helper byte-for-byte and retained all six enrollment sources.

A fresh consumer used the ordinary documented Alaska auth setup with existing
Keychain credentials. It stopped after approximately five seconds with
VERIFICATION_REQUIRED, before password submission. No manual fallback or flight
search followed. Live password recovery/account binding is therefore not accepted.
The legacy browser data remains intact, but this branch's stricter Alaska account
gate cannot currently serve an unbound profile until bootstrap succeeds. Do not
repeat the same failed bootstrap, ask for credentials again, or claim manual
browser login repairs this missing binding. Continuation through first-bootstrap
provider verification is still unimplemented. Public wording now reports the
verification requirement without promising an unavailable completion flow.

## D2-R1 — Background website login through the shared extension

Status: jointly aligned by Codex and Claude; implementation and synthetic browser
verification in progress, live acceptance incomplete. This is the next
account-access increment toward the full United/Delta information-tool goal. It
uses the D1a device connection; it does not reinstate installation-per-profile.

### Reason and scope

Delta's selected RBA identifier step needs the real website SDK's captchaResponse.
A copied identifier/password request chain omitted it and was rejected. Use the
normal website in an inactive owned Chrome tab so its own scripts perform the
provider flow. This is background operation with no window/focus change, not a
claim that the tab is absent from the tab strip. Both airlines' authenticated
search and verified profile switching remain completion requirements. A probe,
challenge result, fixture or login-only success cannot satisfy the full goal.

Relevant code: browser-extension worker/protocol/host/install, credential-worker
entry/recovery/outcome, flight-harness account-binding/credential-helper/provider
session and public orchestration. Reuse the immutable native Keychain helper and
routine signed-worker updates. All six credentials are already stored; no new
credential interface or routine enrollment belongs here.

### Chosen behavior

1. The extension uses an existing normal Chrome window only. Create an inactive
   about:blank tab, record ownership, then navigate to the fixed provider login
   URL. If no such window exists, report browser-required; never open a window or
   activate a tab. Close only owned tabs on completion, failure or cancellation.
   Request only scripting, alarms and exact Delta/United host permissions. No
   screenshot, debugger, cookies, all-sites or arbitrary-code capability.
2. Package fixed content functions for form inspection, identifier/password
   submission, session inspection, sign-out and account identity. Validate exact
   origin and a unique login form/action/submit control before filling. Use the
   input element's setter and ordinary input/change events. Submit a password at
   most once. Let the real website run its SDK, device checks and normal requests;
   never fabricate signals, omit required verification or alter TLS validation.
3. Detect explicit rejection, provider error, MFA/challenge, unsupported form and
   network failure separately. Routine commands stop with concise source/profile
   diagnostics. Stored credentials are retained. Unknown United form/account
   contracts are a source implementation error, never a false enrollment request.
4. The signed worker owns a private WebSocket listener while using credentials.
   There is no HTTP credential-command endpoint or checkout-owned plaintext relay.
   The native helper supplies source/profile and private credential stdin under
   the existing profile flock. Pin the extension identity/token; validate bounded
   command/result schemas. Credential values never enter arguments, environment,
   files, diagnostics or stdout. The signed worker alone receives any raw account
   identity for hashing; public commands get only verification booleans/results.
5. Reuse requires positive live identity matching the requested alias's binding.
   An unbound alias cannot adopt arbitrary current SSO. If account selection needs
   a fresh login, use the provider's normal Sign out control then the selected
   credentials. This implements the user's requested logout/login switching; it
   is not a logout merely to manufacture a test. Bind only after actual password
   submission and positive authenticated account identity. Later mismatch with an
   existing immutable alias is terminal after its one recovery attempt.
6. Delta's primary identity read is the observed same-origin POST of {} to
   /login/login/getDashBrdData with browser credentials. Require loggedIn===true
   and a bounded, nonempty smNumber string. A 401, false flag, warm-state-only,
   malformed response or HTTP failure cannot establish account identity and is
   never proof of a bad password. Install a fixed main-world response reducer
   before password submission to observe the site's own dashboard response when
   it supplies a bearer header. Match only that exact endpoint; emit only the
   required identity fields, remove the hook after use, and never log raw bodies,
   headers, redirect queries or other requests. Do not assume a late-installed
   hook captured the page's initial dashboard request.
7. United starts with its observed homepage, Sign in control and MPIDEmailField.
   Password submission requires an unambiguous same-origin CIAM login form with
   verified password semantics. Its positive account identity contract is still
   unobserved; report that precise stage until it is identified, never claim
   successful authentication from a greeting or a Sign out button. Contract
   inspection returns only bounded selectors/presence/types, not input values.
8. Distinguish managed-browser and extension bindings in their schema/readers so
   an extension binding cannot select a managed browser directory. Preserve the
   existing Alaska binding regression behavior and private state. Every fetch
   must verify the requested live account; sharing ordinary Chrome's cookie jar
   requires serial account switching rather than assumed per-alias isolation.
9. Public orchestration closes its connection before invoking native recovery;
   the worker closes its listener afterward; the public command reconnects and
   verifies the account before fetching. Internal handoffs must not require agent
   login orchestration. Keep one listener/active operation. A bounded short
   reconnect after a recently active connection may reduce handoff latency; idle
   reconnection retains its alarm. No persistent daemon is added.

### Sequence, acceptance and unresolved evidence

Implement the owned-tab lifecycle and fixed form/identity functions, private worker
transport and binding variants, then the public check/recover/recheck integration.
Build the generic extension and worker together and prepare one coherent device
update before requesting Reload. Subsequent behavior fixes must not be described
as already deployed. Continue to implement both airlines' actual search adapters;
keep unsupported-search preflight until each adapter exists. United's saved,
flight-only SSE example provides parser evidence, not a working auth/search path.

Controlled real-Chrome fixtures must prove owned-tab cleanup, no activation/new
window, one password submission, failure/verification handling, positive identity,
wrong-session replacement, immutable-alias mismatch refusal and A/B/A switching.
Test legacy/managed binding compatibility, host handoff/serialization, secret-free
outputs and fixed-origin requests. Run typecheck/build/relevant suites; require a
fresh subagent to use the public source/profile information tools without private
implementation hints or improvised workarounds.

Live acceptance remains owed: Delta form completion versus provider verification,
cookie-only dashboard authorization versus the site's header-bearing response,
United password/account identity contract, automatic credential login and verified
reopening, then actual Delta and United searches/returns with correct profile,
pricing semantics and concise output. Stop on genuine provider verification; a
stopped attempt is evidence of a blocker, not successful live acceptance. All
existing browser state and credentials remain private and preserved except the
intentional provider account switch needed by a requested operation.

Joint critique resolution: both providers rejected the incomplete SDK-free Delta
chain. Codex proposed the inactive owned-tab path and corrected the observed
optional-header dashboard call and United's false setup-error framing. Claude
aligned on D2-R1 with positive identity, pre-submit capture, shared-cookie
serialization, private signed-worker handoff and transport-specific binding checks.
Neither provider treats an unobserved account schema or login-only slice as full
United/Delta completion. No new human approval is required for the authorized
implementation; actual Chrome installation/permissions and provider verification
are separate observable device steps.

D2-R1 implementation checkpoint: fixed account operations, private signed-worker
WebSocket transport, separate version-2 extension bindings and normal auth
check/recover/recheck are implemented. The native helper is unchanged. Matching
worker/extension files are installed; Chrome Reload and the added United host
permission are pending, so running-version/live acceptance is still owed. Controlled Chrome tests proved synthetic A/B/A switching, session
reuse, one password submission, SDK-driven site requests, rejection/verification
stops, immutable-account mismatch refusal, no active-tab/window changes, owned-tab
cleanup and cancellation/host handoff. Cookie-only 401 with a captured post-password
dashboard response passed; this does not prove a fresh cookie-only account check.

Claude review found a logout-to-home clearance defect. The fix accepts explicit
sign-out or a recognized form, opens the observed Sign in control when needed, and
never treats unavailable identity as proof of sign-out. The expanded real-Chrome
fixture passes with a non-form logout landing page. Claude approved that corrected increment after inspecting the fix and test. Short reconnect after an active command reduced the four-command resource
fixture from about 92 to 4 seconds; this is fixture timing, not live airline timing.

Still owed: fresh-subagent account workflow acceptance; Chrome Reload;
Delta live login and independent account check; United's observed identity schema;
manual provider-verification continuation; both search/return adapters and complete
source/profile acceptance. A before-navigation hook has not been implemented: an
about:blank document is replaced, and registered document-start scripts are not
tab-ID scoped. Do not claim such a hook or new live authentication is proven.

## United initial-response parser — D3-R2

Status: jointly aligned by Codex and Claude before source implementation. This is
an internal building block toward the full S2 goal; United/Delta live account,
search and return-selection acceptance remain required.

The observed input is a finite parsed JSON event array for a one-adult cash round
trip, with meta, farefamilies, flightOption and category progress events. Wire SSE
framing and request construction remain unobserved. Implement only this parser in
`packages/flight-harness/src/providers/united-response.ts`, using shared flight
and fare types. Do not construct a speculative SSE decoder or enable the adapter.

Validate source/query, exact route/dates and two trip-summary legs; require one
successful first-trip meta and both category completion markers. Bound bytes,
events, tree depth, products and segments. Reject errors, malformed/truncated
responses, mismatched routes, impossible dates/offsets and inconsistent elapsed
or connection times. Normalize the first flight plus connections as one itinerary;
flatten nested fare products once from the itinerary's top-level products. Emit
outbound initial-results only, with no invented return flights or completion claim.
Copy only named flight fields; unknown identifiers, session/cart fields and source
objects must never enter normalized output. Tests use an allowlisted flight-only
fixture and synthetic invalid mutations.

Pricing invariant: the saved fields do not establish quote scope or passenger
basis. The one-adult gate is a scope limit, not evidence of price units. Fare
product retains the provider family, tier is absent, priceBasis/priceScope are
unknown, and priceKind and cash are absent. Keep validated `price.amount` and its
explicit currency only in an internal `unresolvedPrices` array indexed to the
normalized option/fare. This chooses Claude's second accepted refinement: unknown
amounts cannot leak into ordinary cash display/filter/sort. Neither amountAllPax,
amountBase nor amountBySlice is interpreted. Non-Fare prices and invalid currency
are rejected. Preserve observed product descriptions/flags without mapping to
Alaska's cabin tiers. Warn that offline parsing does not establish live quotes or
verified pricing units. Caller supplies the capture timestamp; do not label old
data as freshly searched by default.

Both providers resolved D3-R1's unsupported per-person/round-trip inference by
withdrawing it. Codex accepts D3-R2 with separate unresolved amounts; Claude
explicitly aligned with either that separation or a global display/filter guard.
Separation avoids changing established Alaska rendering and filters. No source
transport, credential submission or new setup interface belongs to this increment.

Acceptance: 13 options (8 nonstop, 5 connected), correct overnight timestamps and
317-minute SEA-LAX-SFO example; all nested fare families retained, no Alaska tier,
no comparable/renderable cash, and raw amount372 retained independently of the
217 all-passenger field. Reject truncated/error/oversized/deep/mismatched/invalid
inputs and unsupported passenger/points/return-selection scope. Sentinel unknown
fields do not survive projection. Run focused parser tests, typecheck and existing
regression tests. Keep supportsSearch false until transport, identity and pricing
semantics are observed and the ordinary public tool passes fresh-agent live E2E.

D2 compatibility correction: an authenticated extension with the old hello shape
must return reload-required immediately, before any account command. Verify the
pinned origin and connection token first; an invalid token must not influence the
public outcome. A synthetic old-client test reproduced connection-required instead
of reload-required. Keep exact current-version/schema/capability validation and
refuse all operations from that old client. Native helper remains unchanged.

D3-R2 verification: the historical fixture normalized all13 options, including five
connections, with all seven nested families. Typecheck and regression suite passed
(104 pass,24 optional skips before the additional multi-currency test). Claude
review found no blocking parser issues. Unknown amount fields must stay internal
and be removed or explicitly resolved before any future public/cache integration.
No public search adapter was enabled. The live handshake independently confirmed
that Chrome still needs the previously requested extension Reload.

D2 correction acceptance: reviewed worker installation succeeded and the native
helper hash stayed unchanged. A fresh consumer ran the documented browser check:
old installed extension reported EXTENSION_RELOAD_REQUIRED in about14 seconds,
with no login/search or manual command workaround. This verifies actionable update
handling, not a ready connection. The direct private-account handshake also
returned reload-required without website commands. No live auth acceptance claim.

## D4-R1 — bounded page readiness and honest login diagnostics

Status: jointly aligned by Codex and Claude before implementation, including
per-inspection document pinning, bounded injections, coordinated evidence labels,
credential-free diagnosis and synchronous form actions. This updates D2-R1; native
Keychain helper, credential storage and the strict account mismatch guard stay intact.

Observed live evidence after Chrome activated extension 0.5.0: Delta attempted a
password form action and then returned NETWORK_ERROR; an independent check was
signed-out. United returned NETWORK_ERROR at the session stage without a recorded
password action. Neither verified login. The old runner combines page-load and flow
timeouts with network errors. A separate intercepted Chrome fixture now reproduces
a timeout while the login document is interactive and an image remains unfinished.
This proves a readiness defect, not the cause of either live provider failure.

Scope and implementation:
- `account-tabs.ts` checks granted scripting/fixed source origins without requesting
  permissions. A fixed isolated-world probe runs immediately and accepts only an
  allowed, committed document whose readyState is interactive or complete. Every
  injection has a deadline; timeout/error closes the owned inactive tab and ends the
  operation. No late retry or subsequent credential action is allowed.
- Capture a fresh documentId for each inspect→act sequence. Hook installation and
  fill/click target that inspected document; a legitimate navigation is picked up
  by the next inspection. The in-page form validation and action remain synchronous.
  Existing windows, active tabs and personal tabs are preserved.
- Separate ready-timeout, flow-timeout, injection-failed, permission-required and
  Chrome load error. Results and temporary diagnostic events contain only fixed
  status/stage/last-page-state enums, never DOM text, URLs, field values or IDs.
- Rename extension wire evidence to passwordAttempted and outcome event to
  password-form-action. This means the validated form action returned after one
  click, not network transmission or password acceptance. New bindings still
  require that completed credential action AND subsequent positive server account
  identity, plus sign-out of a preexisting positive session. Reuse creates no new
  binding; SSO alone cannot establish one. Dedicated Alaska evidence is unchanged.
- Add an internal credential-free diagnose action with fixed source/profile, no
  binding or credentials, identity reduction and bounded form inspection. It may
  open the fixed Sign in control once; it never fills a field or submits credentials.
  Return only lastPageState, readyOutcome and failureCause. No general DOM/network
  inspection interface is introduced.
- Require account-diagnostics-v1 in the authenticated capability handshake while
  preserving wire version 3 and resource operations. Extension package 0.6.0 and
  the signed replaceable worker deploy together; the native helper is unchanged.
  Old code fails Reload-required before any account command.

Acceptance: preserve A/B/A synthetic account selection, identity mismatch refusal,
challenge and cancellation cleanup. Prove held-subresource completion, per-document
navigation fencing, bounded injection/abort and permission refusal; reject malformed
or secret-bearing diagnostic payloads. Check that a click-only form never produces
an authenticated claim. Run typecheck, relevant/full tests, packaged browser fixture,
Claude review and a fresh consumer through the documented interface. After activation,
run credential-free United diagnosis first and one Delta attempt with precise logs,
then an independent session check. Fixtures do not count as live provider success.

Deferred: speculative keyboard/blur events, password network-observer contracts,
self-reload commands, United server identity and both live search adapters. No new
browser mechanism or permission is introduced. Any live provider contract remains
unverified until observed. A failed deployment can restore the previous worker and
extension artifacts; enrolled credentials and native helper are preserved.

D4-R1 review: Claude inspected the implementation and agreed spec; no blocking
findings. Typecheck and full suite passed (112 pass, 24 optional skips), and both
packaged Chrome tests passed, including held-resource authentication and A/B/A
selection. These are synthetic results. Cancellation closes the owned tab but
does not cancel an already dispatched executeScript call: safety relies on exact
document targeting, synchronous single actions and refusing subsequent dispatch,
not a claim that injected JavaScript can be remotely aborted. Live acceptance is
still pending activation of 0.6.0.
D4 deployment: reviewed worker and extension files are installed; native helper
hash is unchanged. Fresh consumer completed sequential documented resource checks
for two synthetic aliases without setup/reload; fixture counted four requests,
zero unexpected requests and zero added pages. This is interface regression
acceptance, not account login. The real Chrome handshake still reports Reload
required for 0.6.0, before any diagnostic website command. Live account acceptance
awaits activation; earlier 0.5.0 activation was verified successfully.

## D5-R2 — local extension reload page

Status: Codex and Claude jointly aligned, including the disk-versus-running
manifest check, owned-tab no-op closure and maintenance port ordering. This small
maintenance increment reopens the formerly deferred reload question because the
user is away from the desktop and requests remote activation of the installed fix.

Package a fixed reload.html/reload.js page with no web-accessible entry, new
permission, remote code or credentials. It verifies its own top-level extension
origin, reads only its packaged manifest, and requires the requested target version
to match. Different running/disk versions invoke chrome.runtime.reload once;
already-current closes only its own tab via chrome.tabs.remove. No arbitrary URL,
script, selector or network command is accepted. Native helper and account logic
remain unchanged.

An isolated Chrome test proved a newly added page loads before extension reload,
and reload activates the changed manifest and closes that page. Initial fixtures
failed because Developer Mode was off (unsupportedDeveloperExtension); the same
command-line fixture passed after normal Developer Mode setup in its disposable
profile. This supersedes the incorrect command-line-install explanation. Actual
Chrome permissions/preferences have not been changed. Invalid package/runtime
conditions must fail honestly; not every possible reload failure is ruled out.

Before one authorized live attempt, build/copy the assets, verify the packaged
reload and no-op paths, and have Claude review the actual files. A developer
invocation first owns the existing loopback port (busy refuses), requires the
existing authenticated extension connection and no running credential helper/worker,
then opens one fixed extension page through macOS Launch Services without activating
Chrome. It issues zero website/account commands. Success requires the new exact
account-capability handshake within a bounded deadline. Failure preserves profiles
and ends the attempt; no Chrome restart, permission changes or browser preference
edits. The actual Launch Services step remains a live test, not a fixture claim.
No new public CLI/protocol or daemon is included. The normal browser-check interface
can provide independent consumer acceptance after activation. Future same-version
code edits require a version bump for this version-based maintenance helper.

D5-R2 acceptance: Claude reviewed the final packaged guards and approved the
bounded live invocation. The real installed extension reloaded from 0.5.0 to
0.6.0 through Launch Services; the current account-capability handshake succeeded
with zero website commands. No desktop click, new permission, Chrome restart,
credential enrollment or native-helper/worker replacement was needed. The packaged
Chrome fixture verifies bootstrap from newly added files, invalid-version refusal,
reload and already-current closure, and preservation of existing page objects/URLs.
Device setup tests verify both assets update while connection identity is retained.
Typecheck and 112 tests passed (25 optional skips); the reload browser fixture and
six installation tests passed separately. Chrome omits tab.url without tabs
permission: use the validated own-page location and getCurrent().id, not tab.url.
CSP connect-src includes self for the local manifest read. Broader live login and
search acceptance remains separate.
A fresh subagent's ordinary Delta background check also passed against the real
updated extension: exit 0, document HTTP 200 (329 ms), page data HTTP 200 (102 ms).
Only standard execution escalation for local IPC was needed; no login, desktop
interaction or workaround. This independently verifies normal connection/resource
use after activation, not authenticated account access or flight search.

## D6-R1 — United direct sign-in entry and same-protocol maintenance

Codex and Claude align on using United's official fixed
/en/us/united-mileageplus-signin entry instead of the homepage. A live credential-free
diagnostic found the homepage usable but its form contract unknown. The entry stays
within existing host permissions and CIAM/form guards; version 0.6.1 has no native
or signed-worker changes. Acceptance requires a live credential-free diagnostic
recognizing the identifier before a credential attempt. A URL change alone is not
login or identity acceptance.

For a same-protocol update, an accepted capability hello cannot establish the
running package version. The one-time maintenance invocation must authenticate the
existing connection, own the port, check no helper/worker operation, then open the
version-gated packaged page once after a changed install. Require the old socket's
closure after the open and a new authenticated current-capability socket within
the deadline. This is scratch maintenance observation, no production wire schema
or runtime login mechanism. Report the observed transition and behavior, not a
manifest version readback from the capability handshake. No repeated open, Chrome
restart, permission changes or user-tab changes. Verify changed behavior live.

## D7-R1a — value-free form-contract evidence

Codex and Claude align on extending the existing internal diagnostic with a fixed
five-field form shape: username selector (matched/id-only/absent/multiple), password
selector (matched/type-only/absent/multiple), submit control (ready/disabled/missing/
multiple), required-invalid count (0..8), and provider error (none/required/credential-
rejected/site-error/verification). This reads only existing source-specific form
metadata and reduces any recognized error locally. Never return input values, raw
IDs, labels, text, URLs, cookies, arbitrary selectors or scripts. No fill/submit is
added to diagnosis. No provider selector or submission logic changes in this step.

Capture shape alongside each existing page inspection, in the same pinned-document
injection. Diagnose returns it (null if no form can be inspected). Failed account
operations may attach the last inspected form shape; success never does. A cached
shape can predate a later navigation/transport failure and does not establish the
exact failing instant. Never open another page to reconstruct lost evidence.
Strict validators and the signed worker emit only finite allowlisted shape events.
Diagnostic capability v2 and package 0.6.2 require matched extension/worker updates;
keep the native Keychain helper unchanged and use reviewed remote maintenance.

Acceptance: fixtures for missing autocomplete, unrecognized password attributes,
metadata preserved after identifier advancement, and no sentinel value leakage;
typecheck/full suite, packaged browser test and read-only implementation review.
Then credential-free live Delta/United diagnosis. Any selector repair or new
credential attempt requires actual evidence, not the hypothesis alone. United's
prior normal-tool test reached identifier then unknown/flow-timeout without a
password action; Delta remained on password after its one form-action attempt.
D7 also corrects the public classification of an observed extension flow timeout:
return LOGIN_INCOMPLETE rather than claiming the source could not be reached.
Keep actual network failures distinct and do not introduce a retry. The signed
helper protocol stays unchanged; its existing finite outcome events establish
which failure happened. Regression tests exercise this through the recovery wrapper.

## D8-R1 — United observed password form

Aligned by Codex and Claude after the fresh D7 consumer observed United advance
from the requested identifier to one password input without current-password
autocomplete. Recognize that input only inside the existing CIAM container, keeping
all origin, same-form, unique-input/submit, enabled/editable, target and reset-form
guards. The flow must have submitted this request's identifier before submitting a
United password; an account preselected by the site is not sufficient. No identity
reducer, new storage, permission, worker or protocol is added. Version 0.6.3.

Acceptance: packaged synthetic two-step flow sends one identifier and one password,
propagates provider rejection honestly, and refuses ambiguous/reset/outside-CIAM
forms. Check and tests pass, followed by normal-interface consumer verification.
A password form action is not verified authentication; United identity/search
remain unfinished. Delta's separate live login plus immediate independent check
succeeded once, but a later fresh check returned signed-out. The cause is still
unproven; neither session durability nor a particular SDK cause is established.

## D9-R1 — preserve Delta sessions during inspection

Codex and Claude align on starting Delta account operations at the fixed homepage.
Public website code excludes /skymiles/login from session restoration and runs its
guest-state cleanup there. Visiting login to check a session therefore undermines
reuse. The exact cause of the earlier intermittent live results remains unproven.

Install the existing passive dashboard observer on the normal owned page. Accept
only the dashboard's authenticated identity matched to the profile digest. If an
initial direct read is negative/unavailable, allow up to ten seconds for the page's
own restoration response, then one final direct read. Keep direct probes out of the
passive observation store; a cold negative must not erase a fresh website identity.
There is no token extraction, new identity source, storage, permission or protocol.
A check never navigates to login. Recovery may navigate to the existing fixed login
URL only after reuse fails; existing alias sign-out and one-password limits remain.
Diagnosis also stops on positive identity without visiting login. Version 0.6.4.

Verify with a controlled homepage that restores a session asynchronously and a
login route that clears its saved-session marker. Repeated checks must preserve the
marker and never request login or submit passwords. Recovery without a session must
still reach login and submit once. Retain ordinary alias, mismatch and challenge
fixtures, then run independent normal-tool checks against the installed update.

D9 live acceptance: a fresh consumer's normal check returned
SOURCE_CONTRACT_UNOBSERVED / unknown page in 57.635 seconds after the reviewed
0.6.4 update. No login or second check followed. The repair is fixture-verified;
reliable live reuse remains unfinished.

## Human fallback requirement — implementation pending

The user explicitly permits a visible browser as the final fallback after saved
session and Keychain recovery cannot finish. Preserve the same provider challenge
page, let the user complete verification there, then verify the selected profile
and retain its session. Never ask for OTPs in chat or start another login merely
to recreate a challenge. Routine operation stays in the background. Current
extension cleanup closes this page; that behavior must change. Both first binding
and existing bindings must work, with profile isolation and cancellation covered
by a fresh consumer test. Simply showing a page without completing verification
and binding does not fulfill this requirement. Keep the native helper unchanged.


## D10-R1a — Continue a submitted login through human verification

Status: jointly aligned before implementation; implemented, reviewed and installed. Controlled verification passed; live provider completion remains unverified.

Objective: a recovery that reaches MFA after submitting the selected profile's saved
password keeps the same request and tab alive, shows that page for the human, verifies
the resulting account, saves the session/binding and returns to the caller. Ordinary
checks and successful automatic login remain in the background.

Reuse the existing immutable helper's single verification-ready progress protocol.
The extension sends one exact account-progress envelope (id/source/profile/event),
only for the active recover request after successful owned-tab activation and window
focus. The host validates correlation and uniqueness before suspending its ordinary
request deadline and forwarding progress to the signed worker. The worker writes the
existing constant token; helper and CLI already suspend their startup deadlines.
Keep the same profile lock, listener, tab and original request until final result or
cancellation. No detached browser, new storage permission, nonce store or helper rebuild.

The handoff requires passwordAttempted=true. Pre-password challenges and other terminal
errors retain their current truthful results in this increment. This is an MFA
continuation, not completion of every possible manual-login fallback. No password is
resubmitted after handoff. Human tab close, signal cancellation, disconnect or a
15-minute human completion limit ends the operation and releases owned resources.
While the human page is at another origin or navigating, observe tab metadata only:
no injection there, no credential replay, no tab closure merely for that excursion.
Inspect and read identity again only on a committed trusted source document. Transient
navigation races during human completion may retry read-only observation; ordinary
credential actions retain strict document pinning and their existing failure behavior.

Bound profiles must match their existing private server-identity digest. First binding
uses the server identity from this original password-attempted request, never a
preexisting browser account. As with initial enrollment, the human is responsible for
finishing the intended account: no prior digest exists to compare on first binding.
Positive UI text alone is insufficient. No verification codes or credentials enter logs.

United's public main bundle declares GET /xapi/myunited/User/profile and POST
/xapi/auth/signin with profile.Travelers[0].MileagePlusId in successful account handling.
Use fixed same-origin response observation, bounded JSON and exactly one valid traveler;
ignore unrelated data. Cookie-only profile GET may be attempted without inventing SDK
headers. A 401, challenge, malformed/ambiguous profile or missing response is not positive
identity evidence. No token extraction. Delta's existing identity contract is retained.
These observed public schemas do not prove live authenticated support.

Sequence: protocol/host progress; same-tab human lifecycle; worker/CLI forwarding;
United identity observation; controlled browser and transport tests; independent consumer;
review, worker-only install and extension activation. No live United attempt while the
user is away. General manual errors, provider search extraction and live session reuse
remain open work after this increment.

Acceptance: same packaged tab becomes active and its window focused; exactly one progress
and password action; synthetic human completion resumes with correct private identity;
wrong bound account is rejected; off-origin hops receive no injection and return safely;
close/cancel and completion cap release resources. Progress wrong-scope, duplicate or
check/diagnose envelopes fail validation; old deadlines cannot end a paused operation.
United malformed/multiple-traveler profiles fail closed. A fresh subagent consumes the
synthetic tool interface, rather than assembling the runtime login itself. Run npm run
check, npm test and the affected FLIGHT_BROWSER_TEST=1 browser fixtures. Report fixture
and real-provider evidence separately.

Critique resolution: accepted Claude's post-password-only gate, passive off-origin wait,
finite human completion limit and explicit first-binding limitation. Detached handoffs
were rejected because the native progress channel already preserves the full operation.

D10 verification update: typecheck and full general suite passed (120 pass, 29 optional skips). Packaged browser tests cover same-tab completion, external-origin observation, wrong-account rejection, close cancellation, and an independent session check. A fresh subagent independently passed the updated fixture in 26.40 seconds. Delta restoration and A/B/A regressions passed. The earlier form-shape fixture needed an explicit synthetic 401 response for United’s new fixed profile read; its rerun passed. A visible OTP input retains verification state after an incorrect-code alert, so the human can correct it. Native helper and real accounts are not involved in these tests; installed CLI/Keychain/live-provider completion is not established. General non-MFA manual fallback and flight search remain unfinished.

D10 installation: replacement worker installed and original native helper hash unchanged. Extension 0.6.5 copied to its existing device installation; remote activation observed old socket close and fresh authenticated capability handshake with zero website commands. Final typecheck, 120 general tests, and OTP-correction browser fixture passed. Claude reviewed D10-R1a and the narrow OTP correction with PASS. No real United login was attempted while the user was away.

## D11-R2a — Delta homepage login recovery

Status: jointly aligned before implementation; implemented, reviewed and installed. Controlled acceptance passed; stable live airline reuse remains unverified.

A session check whose identity is unavailable must not be described as signed out.
However, the user's requested workflow permits one saved-credential attempt when a
reusable account session cannot be verified. An observed Delta login entry provides
that narrowly scoped recovery path; arbitrary unknown pages and transport failures
remain terminal. A redundant login may still encounter verification.

The public homepage bundle renders `idp-login button#login-trigger`, labeled Log In,
with an accessible label mentioning a popup. Its handler opens a same-page login
modal. Use that button once during recovery instead of navigating from the homepage
to `/skymiles/login`, which has separate guest-state cleanup. Require an enabled,
visible, unique expected control on the exact Delta homepage, with no supported
login form or signed-in control. Ambiguous, foreign or absent controls are unknown.
This yields a distinct `login-entry` page state, never authentication evidence.
After the bounded identity-restoration window, a check may return `login-required`
for this state, mapped to the recoverable `SESSION_UNCONFIRMED` result. The login
wrapper still owns exactly one credential attempt and an independent final check.
The final check cannot trigger another password attempt.

Install the existing fixed identity observer on each newly observed committed
trusted document before waiting for DOM readiness. Pin the initializer to its
specific document; it carries no credentials. Keep the bounded restoration window
and cold-read rules. This reduces missed early responses but cannot guarantee
capture: Chrome explicitly does not guarantee that `injectImmediately` runs before
page load ([Chrome scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting#type-ScriptInjection)).
No absence of an observed response proves sign-out.

Positive account identity still takes precedence; a mismatch must complete sign-out
before another alias's password is submitted. Only the existing strict login form
can receive a credential; observed server identity and the private expected digest
remain required for success. First binding still requires a password-attempted
request. No token extraction, generic browser command, new permission or native
helper change. Unknown-page, pre-password verification and broader human fallback
remain separate work. United login attempts remain paused while the user is away.

Implementation/acceptance: observer lifecycle, finite state/protocol/error mapping,
one-shot modal action, then controlled packaged browser tests. Cover observer
installation during document loading and once per new document, known-session reuse
without recovery, login-entry to modal to single password to private identity and
independent check, ambiguous/disabled/outside-component controls, unchanged binding
on mismatch and no retry after failed final check. Use a fresh subagent through the
normal utility's controlled integration interface; report mocked native/Keychain
boundaries explicitly. Run typecheck, the general suite and affected browser
fixtures. Install matching worker/extension without rebuilding the native helper.
Live recovery/reuse and flight extraction remain required for the broader goal.

D11-R2a selector evidence: the homepage template explicitly renders a button in
`idp-login`, with id `login-trigger`, role button and data-acdl-name “log in”,
inside `mach-core-login-button-container`. The modal uses
`idp-login-authentication-screen form #login-content-body`, containing
`idp-input#userId input#userId` and `idp-input#password input#password`.
The shared input component preserves the id and defaults autocomplete to off.
Support these exact modal paths as well as existing standalone selectors; both
modal fields must belong to the same guarded form. An additional required visible
field, new-password variant, disabled/readonly field or ambiguous match stops
automatic submission. Such a result does not establish invalid credentials.

Critique resolution: Claude withdrew its claim that early injection guarantees
identity capture, and its initial misreading of the trigger tag/component after
reviewing exact public-template excerpts. Both providers align on D11-R2a's
non-destructive modal recovery and source-derived field selectors.

D11 verification: typecheck passed; general suite 123 passed with 29 optional browser skips. Updated packaged Delta and United-human fixtures passed (2 tests, 50.87 seconds overall). The Delta fixture deliberately loses its first early observer installation, then succeeds through later observation. Unsupported header/form variants also run through the ordinary session utility: exit 41, concise reason plus diagnostic path, and no credential retry. A fresh consumer independently passed in 51.99 seconds. Native Keychain delivery and airline responses are synthetic in these fixtures; they do not prove installed CLI or live provider acceptance.

Review found that the early observer failure initially closed the owned tab. The correction uses a bounded, source/install-only nonclosing dispatch, clears the document pin, and rechecks readiness. Credential actions retain strict failure cleanup. Claude confirmed this correction with PASS; its other D11 checks were accepted. The matching worker and extension 0.6.6 are installed; remote activation observed the old connection close and a fresh authenticated connection, with zero website commands. The native helper hash is unchanged.

D11 live acceptance: the installed public Delta check recognized login-entry and returned SESSION_UNCONFIRMED (exit 44, 31.8 seconds). One normal auth login then used enrolled Keychain credentials, recorded a password-form action and private account verification, and completed an independent session check (exit 0, 117.1 seconds overall). A separate public auth check also succeeded after that process closed. No human step was needed. This establishes actual installed recovery and immediate reuse for this invocation; earlier reuse failures and long-term expiry remain relevant. The recovery latency needs targeted improvement. No United login/code was triggered. Next implementation should advance flight extraction rather than repeat credential enrollment or successful login tests without new evidence.

## D12-R1 — authenticated Delta flight retrieval

Status: Codex and Claude jointly aligned before implementation. Source changes
begin with the fixed search operation and real sample; full CLI/search acceptance
is pending. The objective remains cash outbound and selected-outbound return
choices, correct pricing, account/profile isolation, one-call recovery, local
filters/cache, and independent consumer acceptance for Delta and United.

Reuse the installed extension and its private authenticated host. Add one typed
Delta search request: source/profile, validated route/dates/passenger query and a
nonnull expected account proof. No caller-supplied URL, selector, script, token or
raw page command. Use a single inactive owned tab, source/profile lock and shared
extension serialization; verify the expected account before returning any search
evidence. Native Keychain helper and browser permissions stay unchanged.

The observed public form accepts originCity/destinationCity, tripType,
departureDate/returnDate and paxCount on /flightsearch/book-a-flight. Its visible
route/date/passenger controls must match before clicking #findFilghtsCta once.
Cash mode, exact dates/airports, inclusion of Basic and unrestricted refundable
status are explicit request settings. The website creates its own search state
and navigates to /flightsearch/search-results. Do not write website storage or
construct source session/cart identifiers. The public unauthenticated experiment
reached SFAF001 (DEFAULT_OFFERS_ERROR); its cause is unknown and must not be
attributed to expired login or missing correlation without evidence.

Observe only the exact gqlSearchOffers request/response endpoint already present
in the public application config. Correlate the site's flightRequestCriteria
searchOriginDestination (airportCode, departureLocalTs), customers' passenger
counts/types, pricingCriteria and trip index with the requested search. Ignore
sender, identifiers, headers and other account fields. Project response trips,
flight segments/legs, schedule/duration/carriers, fare brands and amounts, currency
and pagination metadata inside the page before transport. Keep bounded typed
arrays, numbers and strings; no raw JSON/HTML RPC. A second strict validator at
the host rejects malformed projection. Runtime selection identifiers remain
private and are excluded from samples/cache.

The normal search query uses fareInformation.farePrice.totalFarePrice; flexible
search uses a different offerPricing shape. Preserve the distinction. Amounts,
formatted labels and brand codes are evidence, with units/tier ordering unresolved
until actual rendered results prove them. Never equate a formatted response label
with independent evidence of UI price units. No comparable cash value is published
before pricing and query correlation are validated. Unknown response fields are
omitted; absence of expected fields fails explicitly.

The fixed operation is both the first sample collector and later live adapter,
not a generic diagnostic browser. Initially supportsSearch stays false while a
real authenticated sample and rendered pricing text are obtained. Then implement
the strict neutral-model parser, normal CLI result rendering/filter/cache and
source-specific return selection/pagination. Collector-only success cannot
complete this feature or the broader goal.

Integrate source-owned provenance: managed Alaska bindings and extension bindings
are distinct files/schemas. Validate the proper binding and hash its source/profile,
transport/connection and account proof; never adopt one transport as the other.
Share the source-aware recoverability predicate with search orchestration: positive
sign-out/unbound, extension account mismatch, and Delta's recognized unconfirmed
login entry allow one credential recovery. Recovery/final-check failure never
triggers a second password. Provider offers errors, unknown forms, missing capture
and no results are terminal search outcomes, not authentication signals.

Sequence: fixed query/projection/protocol and owned-tab controller; synthetic
browser/transport tests and real capture; strict parser/provenance/recovery
integration; verify initial prices, return selection and pagination; fresh
subagent consumes normal documented search. Test malformed or mismatched route,
date/passenger/cash queries, absent account proof, wrong identity, provider error,
response bounds, cancellation/cleanup and no private fields across the boundary.
Use npm run check/npm test and opt-in isolated Chrome fixtures. Install matching
worker/extension after review without replacing the native helper. Preserve the
prior installed worker until the replacement is verified. Unknown contracts may
require a focused revision; do not guess them or claim fixtures prove live parity.

Critique resolution: Claude's initial unchanged-cache proposal was rejected because
core currently reads managed bindings only. Its proposed auth reuse omitted new
recoverable states; both are addressed above. Its inference about the public
SFAF001 cause and conflation of response labels with rendered UI proof are rejected.
Both providers align on the fixed, authenticated, projected search operation and
the complete CLI/return/pricing acceptance scope. Broader manual fallback remains
an open requirement; United live verification waits for the user's availability.

D12 stage-1 implementation checkpoint: the fixed collector and strict projection
are implemented, with public search still disabled. A first packaged browser test
passed in 45.9 seconds; later account and cash-mode guards are under verification.
Source inspection found D11's declared capabilities were not actually advertised
by protocol.binding(), which used an older literal list. D12 connects that shared
list and tests rejection of the previous handshake. This corrects the earlier
capability-enforcement claim without invalidating D11's actual login/reuse result.

D12 stage-1 validation: final typecheck passed; general tests 125 passed with 30
optional browser skips. Packaged browser regressions passed for flight capture,
Delta session recovery and United human continuation (3 tests, 126.58 seconds).
The fresh consumer initially could not see flight information in aggregate test
output; the documented fixture now prints its actual synthetic request, flight
fields, unverified price basis/scope, and each separately checked refusal. Its
retest passed in 48.82 seconds with no implementation inspection. Airline and
account enrollment are synthetic here; this does not prove live pricing or search.

Claude reviewed the stage-1 collector and confirmed PASS after withdrawing a
misreading of the initializer loop. Search observation is attempted first and an
idempotent late install remains after readiness. A new test verifies all document
initializers run before ready returns. A timing-sensitive legacy test now accepts
its deadline expiring immediately after password action or during identity polling,
while still requiring exactly one submission and no false authentication.

The matching worker and extension 0.6.7 are installed; native helper hash is
unchanged. Activation and real Delta capture are the next checks. Full search,
returns, price units, source-owned cache provenance and recovery wiring are pending.

## D12-R1a — home verification and shared recovery

Status: Codex and Claude aligned on this correction before implementation. The
first installed live collector stopped before searching: booking-page account
contract unobserved, 22.233 seconds, exit 41. A separate homepage check returned
SESSION_UNCONFIRMED with a recognized login entry, exit 44. Neither proves expired
credentials or that visiting the homepage makes a request authenticated. No password
was submitted in those checks.

Use the same inactive owned tab for homepage account verification, fixed search
navigation/capture, then homepage account verification again before releasing the
retained flight projection. Both private-identity checks are mandatory runtime
guards. Search pages need not implement the homepage account contract. Keep
navigation methods fixed to home and validated Delta search; source permissions,
profile/extension serialization, projection bounds and cleanup remain unchanged.
Test identity available only on home, mismatch before and after search, both home
visits and withheld data on any final verification failure.

Implement D12-R1's already-agreed shared recovery rule now: a low-level allowlist
used by both session login and search. Alaska keeps its existing positive sign-out/
unbound handling; Delta adds recognized SESSION_UNCONFIRMED and account mismatch;
United adds account mismatch only. Generic searchWithRecovery returns a typed
payload so the same normal orchestrator can wrap the internal collector and later
normalized search. The raw collector never initiates credentials; one login attempt
and a terminal failed final check prevent double recovery. Sample capture has no
cache; source-owned cache provenance remains pending for public search promotion.
Provider/form/capture errors never imply authentication failure. Test one recovery,
exact query/profile reuse, terminal final-check failure and no repeated password.

Critique resolution: Claude withdrew its unsupported claim that the live failure
proved missing booking-page widgets and its proposed requirement for a manually
successful homepage check before coding. Runtime guards and controlled tests own
that boundary; live acceptance remains separate. A current unconfirmed session may
invoke Keychain once when this corrected search is tested. Human verification is
still a legitimate final fallback, and no United login is authorized while away.

D12-R1a checks: typecheck passed; general suite 126 passed and 30 optional skips.
The corrected packaged browser case passed in 69.23 seconds. It verifies identity
only on the homepage, refuses an account change after capture, and uses the normal
generic recovery orchestrator to resume after one synthetic credential-recovery
callback. The first run exposed incomplete synthetic login-entry markup; its missing
observed aria-label was corrected without weakening the production form guard.
Claude's scoped implementation review returned PASS with no blockers. Native helper
hash remains unchanged after matching worker and extension 0.6.8 installation.
Activation passed with zero website commands; independent consumer passed in
66.98s. The corrected live capture invoked one saved-password form action and
ended LOGIN_INCOMPLETE after 134.67s. Last stage identity/page password, matched
form selectors, ready submit, zero invalid fields and no observed provider error
or verification challenge. No flight sample was captured. Cause remains unknown;
this is a failed live acceptance, not proof of expired or rejected credentials.

## D13-R1a — final human login fallback

Status: Codex and Claude explicitly aligned on D13-R1a before implementation.
Claude confirmed the actual error-code allowlist and accepted passive mismatch
waiting: success still requires the existing proof, with no binding rewrite.
This extends D10's post-password-only handoff in response to the user's clarified
final-fallback requirement and D12a's actual password-page stall. It does not claim
that stall was a verification challenge or that a manual login stores a password.

The same source/profile request owns session reuse, at most one saved-credential
attempt, final human completion, private account verification and resumption. A
recognized verification, credential error or site error during recovery may show
the same live owned page. An automatic deadline may do so only if the last state
is a recognized login entry, identifier/password form or submitted form. Unknown
contracts, transport/injection failures and missing browser permissions remain
terminal; they do not justify another password or an arbitrary visible page.
Before-password handoff needs an existing account proof. D10's established first
binding after a password attempt retains its human responsibility boundary.

After handoff, automation only observes. The existing tab becomes active and its
window focused before one readiness message. Keep its lock, listener and request
for at most 15 minutes. Let the human correct form errors and switch accounts;
never return an account that does not match the bound alias. Observe other origins
only through tab metadata and resume read-only identity checks on a trusted origin.
If a bound account differs, keep waiting for the human to correct it; on expiry
return identity-mismatch rather than release data. Close, signal or disconnect
cancels, releases owned resources and never restarts password submission.

A fixed credential-free manual request takes only source/profile and a non-null
private account proof, returning the public account-check result without identity.
It supports an existing bound profile when Keychain is locked or an initial check
has recognized verification that automation cannot finish. This is a fresh login
page if no recover-owned page exists; it cannot restore an interrupted challenge.
A matching existing session can complete without opening human UI. Missing/unbound
credentials still need the existing secure enrollment/binding setup; no website
password is scraped or copied. Invalid helper/binding/permission/transport, busy,
network and cancellation errors never silently become manual login. An explicit
interactive login uses this bound manual operation. Check and diagnose themselves
remain background-only. No new native helper or browser mechanism is introduced.

Implementation: reuse the owned-tab/poller and verification-ready channel; add
strict manual request/result validation and capability gating; integrate the
session utility and source-specific search recovery; update instructions; test,
review, install worker-only and activate the packaged extension. Live auth waits
until the user is available. Keep Alaska unchanged.

Acceptance: tests cover pre-password verification, stalled post-password handoff,
correctable errors, wrong account corrected to the expected one, refusal on expiry,
close/cancel/external-origin navigation, no repeated credentials, one readiness,
unknown-page refusal, bound-manual strict inputs and value-free outputs, Keychain
locked versus other failures, independent check and original query resumption.
Run npm run check, npm test and affected opt-in Chrome fixtures. A fresh consumer
must use documented interfaces with a synthetic task. Fixtures substitute website
responses and credential delivery and do not prove real airline acceptance.

No new storage, credential scraping, arbitrary-page API, detached login daemon,
booking or source search support is included. Full Delta/United search and live
manual completion remain separate required acceptance work.

### D13-R1b — observe human navigation before the next poll

Codex and Claude aligned before this correction. The required parent and fresh
consumer fixtures failed: after the human finished, a completion page's 600ms SDK
identity request could precede the 1000ms poll's observer installation. Cold reads
returned 401, leaving no positive identity to release the result. Do not slow the
fixture or substitute UI text as proof. D13-R1a is not accepted until this passes.

While an owned tab is in its human phase, subscribe to Chrome tabs.onUpdated and
attempt the existing read-only source observer on its committed trusted document.
Filter the exact owned tab ID; ignore pending/untrusted/redacted URLs. Probe and
pin a local document ID without changing the poller's document state. Recheck
trusted metadata before each bounded source/install dispatch; never pass secrets
or page actions. Coalesce events to one in-flight attempt plus one follow-up.
Failures preserve the human page; the normal poll/private proof remains mandatory.
Remove the listener on every close/cancel/success/timeout. No extra permissions,
page reload, other-tab observation or new browser runtime. This remains best effort:
Chrome injectImmediately does not guarantee document-start capture.

Acceptance keeps the 600ms browser reproduction, adds scoped listener/cleanup tests,
and reruns the independent consumer plus human-verification and Delta regressions.
Source reference: Chrome's tabs.onUpdated and scripting.executeScript documentation.


D13-R1a/R1b verification: general suite passes (131 tests, 31 optional skips);
skill validation passes. Correction from the D14 audit: the saved D13 typecheck
log contained four listener-test typing errors; the earlier PASS claim was wrong.
D14 fixes the captured-listener type narrowing and reruns the actual check. The packaged ordinary-request fixture passed in
85.67s, covering stalled recovery, pre-password verification and locked Keychain,
with one handoff, correct bound account, independent check and original query
resumption. A fresh consumer independently used the documented command and passed
in 86.09s. The existing MFA/binding/cancellation/off-origin browser regression
passed in 25.38s. Delta's routine session fixture passed before the human-only
listener change. All browser results use controlled website/native boundaries;
the returned flight option is synthetic, not live United search.

Claude's final scoped review and controlled acceptance both returned PASS, including
the source-specific recovery allowlist and actual CLI readiness callback. Earlier
timeouts remain recorded as failed attempts. One later pre-handoff ready-timeout
passed on isolated repeat; its cause remains unproven and it can still prevent a
live request from reaching human fallback. Native helper remains unchanged after
worker replacement. Extension 0.6.9 activation passed: the previous connection closed
and a fresh authenticated connection carried the current capabilities, with zero
website commands. This proves package activation, not an installed live airline
request. Live human completion and full Delta/United search remain open; no new airline
login or verification-code request was made for D13.

## D14-R1a — source-owned account cache provenance

Status: Codex and Claude explicitly align before implementation, including the
reviewer's canonical hash, strict error and re-read refinements. This closes the
pending shared-cache requirement for Delta/United; it does not enable their public
searches or replace full flight/return acceptance.

Core currently assumes every source owns a managed-browser `.account-binding.json`.
Extension identities instead live in `.extension-account-binding.json`. As a result,
a valid Delta/United account could not read/write a correctly scoped search cache.
Each SourceAdapter will own cacheProvenance(directory, profile), returning only a
private hash or undefined. Core calls it before a cache read, before and after live
retrieval and at write, retaining the existing no-result/no-write rule for a missing
or changed proof. This metadata check does not start a browser or use credentials.

Alaska retains its current binding validation and hash; existing cache version 4
and entries remain compatible. Extension adapters re-read the validated current
device connection and the source/profile binding on every call. Their canonical
SHA-256 input is JSON.stringify(['pa.extension-cache-provenance.v1', version,
transport, source, profile, extensionId, salt, identityDigest, establishedAt]).
Field order in a binding file cannot affect this hash. A device/extension identity
change invalidates the old binding. Only an absent binding yields undefined;
malformed, wrong-source/profile/extension or unsafe-permission files return the
existing actionable error. Managed-browser files can neither authorize nor
invalidate an extension cache. A genuinely unbound result remains withheld; search
never invents a binding. Unsupported-source preflight still runs before cache and
profile access. No new storage, protocol, permissions or native-helper deployment.

Implementation: add the adapter method; move the managed rule from core into the
Alaska adapter; expose extension provenance with a fixed canonical hash and existing
transport error mapping; replace the core assumption; add controlled CLI coverage.
Use only the existing dependency seam for an isolated device-state root in tests.

Acceptance: normal CLI through createSearchService with controlled provider search,
real isolated schema2 connection and bindings, for Delta and United: first live
result, cache reuse without network/auth, changed binding miss, mid-fetch replacement
withholding, malformed/wrong alias/device refusal, stable hash under key reordering,
and managed-file independence. Preserve Alaska and unsupported-source regressions.
Run focused tests, typecheck and the full standard suite. A fresh subagent must use
the documented synthetic task; provider results are substituted and do not prove
live search or authentication. No migration/rollback is needed: this is a library
change; existing extension cache hashes cannot match the new tagged hash.

United contract research now establishes an anonymous outbound-to-return website
flow and rendered price units for one-adult SEA-SFO November 9–11, 2026. The result
heading states round-trip per-person totals. Outbound UA677 Economy has From prices;
choosing Standard loads return choices, where expanded fare products display totals
without From. Actual observed endpoint paths include FetchSSENestedFlights and
SelectAndFetchSSENestedFlights. Wire framing, all-segment timezone data and complete
fare enumeration remain unverified. DOM extraction is a candidate, not a selected
or implemented transport contract. This research did not use credentials or MFA.

D14 consumer refinement: the controlled task must print distinct synthetic fares
for changed accounts and the actual ordinary refusal text. Invalid binding errors
must direct diagnostic inspection and preserve the existing profile; no automatic
repair or credential re-enrollment is claimed. Diagnostic files are verified before
fixture cleanup and their cleanup is explicitly disclosed.

D14-R1a verification: standard suite 135 pass/31 optional skips; final focused
cache, diagnostics and listener tests 28 pass. Standalone typecheck exited zero.
Claude reviewed the cache implementation and subsequent fixture/type correction
with PASS. The fresh consumer's initial output gap and later vague repair-message
finding were fixed. Final documented task: 4 pass, exit zero, about 1.7 seconds;
distinct account fares and exact refusals visible. This is controlled CLI/core/cache
evidence with substituted provider retrieval, not live authentication or search.
No deployment or native helper changes. Public source support remains disabled.

Additional anonymous United observations: return page reports Displaying 10 of 10.
One SFO-LAX-SEA connection exposes UA2610 13:50–15:25 (95 minutes), 45-minute
connection, then UA2405 16:10–19:09 (179 minutes), matching the 319-minute summary.
For UA2279, expanded return Economy Plus shows Standard 315/Flexible 385; United
First shows Standard 347/Flexible 532, under the same round-trip per-person label.
Locale control explicitly selects United States with a dollar symbol, without an
ISO currency code. No return fare was selected, login triggered or purchase made.

## D15-R1a — United search through the existing extension

Status: Codex and Claude explicitly aligned before implementation. Implement the
ordinary United search command using the observed website DOM, with one adult,
cash, round trip, initial outbound choices and returns after a named outbound fare.
Other criteria fail explicitly. Keep Alaska behavior and Delta's pending status.
No new browser mechanism, password handling, booking, or developer-only search API.

The source operation uses an owned inactive extension tab: verify the requested
account, navigate the validated public search URL, collect the full displayed set,
optionally select the requested outbound product, collect returns, and independently
verify the account again. Existing profile locking, session/Keychain/human recovery,
source-owned cache provenance and concise diagnostics surround this operation.
Collector accepts no credentials and no caller URL/script/selector. A strict typed
request/result travels on the existing authenticated local extension connection.

Collect every displayed option before local filters or display limit. Bound to 50
rows, four segments and seven observed products per row with one global deadline.
Require the exact query, Money mode, US-dollar locale, round-trip/per-person label,
and Displaying N of N with unique rows. Match row identity again before actions;
expand collapsed details/fare panels and wait for the expected native family.
Unknown/failed panels are errors, not unavailable inventory. No partial result/cache.
Visible price-card controls are distinct from hidden mobile duplicates. Read the
source's screen-reader segment fields as well as visible dates and advisories.

Keep source-local timestamps under explicit timeBasis: airport-local. Preserve
provider duration and layover minutes; never derive elapsed duration from offsetless
timestamps. Sort by local civil date/time independent of the host timezone. Dates
must follow the observed day-advisory/query-date contract; ambiguous relationships
fail rather than invent UTC offsets. Existing offset-aware Alaska paths retain their
current arithmetic. Below-group fare amount/label and overnight day semantics are
implementation prerequisites, observed anonymously before enabling the collector.

Generalize outboundFare to a source-validated name. United names: Economy Basic,
Economy Standard, Economy Flexible, Economy Plus Standard, Economy Plus Flexible,
First Standard, First Flexible. Map these to the observed native fare-family IDs.
Alaska retains Saver/Main/Premium/First unchanged. Convenience cabin grouping is
Basic -> Saver, Economy/Plus Standard/Flexible -> Main, First -> First. This is a
coarse tool grouping across cabin and flexibility, not airline product equivalence;
retain precise product names. USD requires explicit US-dollar locale and Money
context. Displayed website prices may be rounded. Outbound From prices are starting
round-trip amounts; expanded return totals are conditional on the selected outbound.

Implementation sequence: source product validation and local-time filters; strict
DOM projection and bounded source flow; existing extension/host integration; public
adapter, instructions and controlled normal-CLI/browser test; independent consumer
acceptance and review; install matching extension/worker, native helper unchanged.
SSE/raw API replacement was rejected for now: actual wire/return/pricing contracts
remain uncaptured, while DOM fields are observed. No airport timezone database is
needed when the provider supplies elapsed durations.

Gate 1: controlled packaged browser/CLI tests and parser checked on fresh anonymous
DOM permit experimental public capability, explicitly surfaced by sources/results
as live authenticated verification pending. Gate 2: a real bound-profile end-to-end
capture is required for completed live acceptance. Do not call the full goal complete
at Gate 1. No live credential/code request while the user is away.

Acceptance: initial -> selected-outbound return -> cache; all displayed options,
correct fare units/products, two-minute and overnight filters, supplied durations
and layovers, coarse cabin grouping, host-timezone independence, forced refresh;
query/header/locale/count/duplicate/panel failure refusal; account mismatch before
and after, one recovery/human continuation through the ordinary tool. Use realistic
lazy DOM fixtures with decoys, typed host validation, general tests/typecheck and a
fresh subagent given only the documented synthetic task. Record actual outcomes;
fixture data never proves live account or airline acceptance.

D15-R1a date refinement (jointly aligned in Claude turn 101): fresh anonymous
SEA-DUB Nov 9–18 DOM showed two successive segments with `+1 day arrival`, the
second departing Nov 10 and arriving Nov 11. Advisory offsets belong to each
segment's departure date. Derive a connection's local departure date from the
previous local arrival plus the displayed connection minutes, then require exact
agreement with its displayed departure clock. Reject clock/DST inconsistencies;
do not infer cross-zone elapsed time. Require segment durations plus layovers to
equal the row duration and final arrival date/clock to equal the summary. Bound
all dates to seven days, including year rollover. Local calendar arithmetic is
not a claim of UTC offsets. No live account or credential request was used.

D15-R1a additional anonymous observation: selecting UA677 Economy Basic reached
10 return rows. Return Economy contains Basic/Standard/Flexible (157/237/307 USD
shown); after a Standard outbound only Standard/Flexible appear. The return URL
normalizes its passenger vector from eight slots to seven, dropping a trailing
zero. Accept those exact observed one-adult vectors on return; other passenger
vectors still fail. Production read-only parser first refused that URL, prompting
this contract correction. No account login or final return purchase was performed.

D15-R1a Gate 1 accepted September 8: typecheck exit zero; standard tests 144 pass,
33 optional skips. Packaged ordinary CLI/browser tests passed after correcting a
validator callback that accidentally consumed an array index as a flag. The fresh
consumer initially could not see cache provenance or the selected outbound time;
visible output was corrected and its two-test retest passed in 72.14 seconds.
It recommended complete synthetic Basic/Standard round trips and explained a
two-minute subset cache hit. Anonymous live DOM verified parser/pricing/date
contracts only. Claude 102–104 scoped reviews passed; 104 accepted experimental
registry promotion and pre-profile scope validation. United is enabled with an
explicit live-authenticated-unverified warning; Delta remains unavailable.
Installed extension/worker 0.6.10 and verified a fresh capability handshake after
old-connection closure, zero website commands. Native helper bundle unchanged.
Gate 2 and the overall objective remain open; no live login while user away.

## D16 investigation — Delta DOM contract (historical research before approval)

Anonymous SEA–SFO November 9–11, one adult, cash, produced 14 outbound options and
19 return options. A first form submission returned SFAF001; a subsequent attempt
with airport suggestions selected succeeded. An independent new deep-link form
then succeeded on its first submit without suggestion selection. No autocomplete
requirement or root cause is established; retain explicit provider failure rather
than adding an unproven browser mechanism. Multiple anonymous research tabs shared
website state: changing the old outbound after another route search returned
SFAF100826 and a form for that newer route. Recheck query correlation before every
action and capture; do not accept cross-tab search-state changes.

Positive completeness comes from Sort & Filter: zero Filters Changed and N Flight
Results, with `.sort-filter__footer-filter-count` and `.results-label` under the
desktop filter panel. Require agreement with all unique displayed result rows.
Header explicitly says round-trip per passenger including taxes and fees; selected
price mode is $USD. Outbound fare-cell containers open selectable experience
panels; the cabin-name links instead open an information dialog. Read native fare
names and IDs, not global column titles (Premium Select can label a column whose
individual itinerary sells First). Main, Comfort and First each expose Basic,
Classic and Extra cards; an explicit First Basic Sold Out card was observed.

For DL3991 November 9 SEA 17:54–SFO 20:17, observed starting amounts were Main
202/282/415, Comfort 292/312/462, First Classic 1266/Extra 1736 USD. These are
historical anonymous observations, not current quotes. Main Basic requires the
Accept Restrictions checkbox before Select. Selecting Main Classic exposes exact
return Main/Comfort/First Classic amounts; selecting Main Basic exposes Basic and
Classic Main returns. Example DL3707 November 11 SFO 17:53–SEA 20:13 showed
282/297/421 after Classic, and 202/282 after Basic. Return cells have no From
label and need no further selection. The outbound experience panel says the
experience applies to the trip; whether a different return experience also changes
the outbound product has not been verified and must not be silently inferred.

Flight Details exposes every segment's flight number, explicit departure month/day,
optional Arrives on month/day, local times, duration and connection minutes.
Overnight SEA–JFK example: DL810 November 9 23:15–November 10 06:27 in DTW,
252 minutes; 33-minute connection; DL5216 November 10 07:00–08:56 in JFK,
116 minutes. Row total 401 minutes and November 10 arrival agree. Year can be
resolved against the query's bounded calendar interval with weekday validation;
no UTC offset or cross-zone elapsed time should be invented.

## D16-R1a — agreed Delta DOM implementation

Codex and Claude aligned (turn 105, September 8) before code. Implement the
existing ordinary Delta search through a fixed `delta-dom-search-*` operation and
`delta-flight-search-v1` capability, with one adult/cash/round-trip scope validation
before profile/cache access. Use the existing inactive owned tab, homepage account
proof before/after, D13 recovery/human continuation and D14 account-bound cache.
The raw GraphQL observer stays dormant; no extra payload capture or price joins.
One form submission; no blind retry on SFAF or other provider failures. Bound the
whole operation to 120 seconds, every phase/panel to a shorter deadline, 50 rows,
four segments and nine known native products. Unknown products fail all capture.

Require the explicit result count, zero active filters and all unique rows before
any local filtering/limit. Row native ID/name is authoritative; global cabin titles
must not relabel a row. Explicit Sold Out yields unavailable with no amount;
missing or unreadable panels are failures. Read all initial Main/Comfort/First
Basic/Classic/Extra panels; select the exact requested outbound once. Basic checks
its acknowledgement once. Return prices are read directly, never selected.
Correlate returns with the previously captured itinerary plus the selected bar's
exact route/date/local clocks/duration/selected product. Do not invent a missing
flight number in the bar.

Outbound fare is a selection input, not a guaranteed final trip experience. Return
products retain their own native names, all offers are shown including a different
experience, and output must explicitly say Delta applies experience to the trip:
a differing return experience may change the outbound experience and price. Do not
claim a Basic outbound remains Basic alongside a Classic return. All amounts are
Delta's round-trip totals per passenger including taxes and fees, initial From vs
exact returns. Confirm final experience on Delta before booking; no booking here.

Share a civil-leg normalization core with provider-specific date adapters. Resolve
Delta's explicit month/day/weekday against the bounded query calendar; absent
arrival advisory means the segment departure date. Cross-check connection-local
arithmetic, supplied elapsed durations, route continuity and final summary. Preserve
United's existing relative-day interpretation and behavior with its regressions.
No inferred UTC offsets or elapsed cross-zone subtraction. Expose local time basis.

Gate 1 requires packaged normal-CLI/lazy-browser tests, actual anonymous DOM parser
checks, fresh documented consumer and code review before experimental promotion.
Gate 2 remains live bound-account acceptance for BOTH Delta and United. An older
Delta identity success does not negate later LOGIN_INCOMPLETE or prove durability.
No live credentials or verification codes while user away. Preserve the existing
native helper unchanged when installing the separately replaceable worker.

D16-R1a Gate 1 accepted September 8: Claude 106 passed the scoped code review and
107 passed registry/documentation promotion. The final typecheck passed. Standard
tests passed 149 with 35 optional skips after replacing the obsolete assertion that
Delta search must remain unavailable. The packaged full-flow test passed (85.72 s),
page guards passed (3.55 s), and the fresh documented consumer passed both tests
(91.512 s). It could recommend complete Basic/Classic synthetic itineraries,
distinguish initial starting prices from selected-return totals, retain the Delta
trip-experience warning and explain an explicit two-minute cache hit. Final
public-registry browser rerun and matching 0.6.11 installation are still pending.

Anonymous production DOM reads verified 14 initial rows, 19 return rows, Main/First
expanded fares (including explicit Sold Out) and both connecting/overnight detail
contracts. Initial fixture failure exposed an inaccurate Sold Out status node; the
fixture and parser now use the observed dedicated status marker. A delayed fare
drawer retaining its previous family is covered before reading replacement data.
No real account, credentials or verification-code submission was used.

V1 coverage boundaries: every row must present the observed number of cabin
columns, and any native product outside the nine known names rejects the complete
capture. Whole-cabin unavailable layouts without the observed identity contract
remain unverified. The 120-second total deadline may refuse a large otherwise
valid result set rather than emit partial flights; fixture timings do not establish
worst-case live performance. Gate 2 (live bound-account recovery, switching and
complete authenticated search) remains open for both sources.

D16 final promoted-path consumer rerun passed 2/2 in 90.576 seconds (September 8),
using public-registry support/preflight with isolated account/browser dependencies.
Extension and separately signed worker 0.6.11 were installed; supported maintenance
activation observed old-connection closure and a fresh authenticated capability
handshake. Zero website commands, native helper bundle unchanged. No live account
acceptance was attempted. Earlier "pending" installation/rerun items above are now
resolved; Gate 2 and the overall goal remain open.

## D17 — authorized live test and scoped parser diagnostics

September 8: the user explicitly requested live tests while away, including the
normal session/Keychain/final-human-fallback path, to establish whether human action
is actually the blocker. This supersedes the earlier while-away test pause. No new
enrollment or credential values are needed. Delta's ordinary forced-refresh request
completed a saved-password form action, verified the account, independently reopened
and verified it, and resumed search without human help. Flight capture then failed
with fare-unrecognized. United reached human fallback; its wait was canceled because
the user is away. The preserved diagnostic does not distinguish the original
verification/error trigger, so do not claim confirmed MFA from that event alone.

Codex and Claude 108 align on a narrow observability change: split Delta's collapsed
fare failure into fixed reasons for price disclaimer, currency selection, row brand,
amount format, drawer card and return cell. The disclaimer and currency halves of
the existing header condition receive separate tags. Preserve all checks and retry
behavior; no page text, identifiers, URLs, or raw values may enter diagnostics.
Every new reason remains terminal UNEXPECTED_RESPONSE with no credential recovery.
Test exact reasons with controlled DOM mutations, check type/protocol validation,
install matching artifacts, then use the normal live request to localize the actual
contract/race. Timing alone cannot identify it. Actual parser changes require the
new evidence, rather than relaxing checks based on an anonymous/authenticated guess.

D17 diagnostic refinement: typecheck passed; six targeted DOM-mutation categories
passed in one browser-guard test (5.28 s); standard suite 149 pass/35 optional skips.
Worker/extension 0.6.12 installed and activated with the native helper unchanged,
old socket closure and fresh handshake, zero website commands during maintenance.
The second real ordinary Delta search reused its verified session (no recovery
events) and failed fare-currency after 45.17 s. That identifies the selected USD
widget guard; it does not establish its actual text, presence or readiness. Keep
the validation strict until a bounded observation distinguishes those causes.
United's canceled human fallback preserved only verification-ready, not a detailed
trigger; its new credential-free diagnostic showed an identifier form. Do not
misreport that as either successful login or confirmed MFA. Full acceptance open.

### D18 — Delta currency contract investigation (in progress)

The saved session passed the account check; currency validation is the current
parser failure. Add fixed currency-shape error tags (presence, visibility, unique
selection and finite text classification) to distinguish it without copying page
text or account data. This changes diagnostics only; USD acceptance, query/account
checks and submission/recovery bounds remain unchanged. Reproduce with the normal
request, then fix the observed contract and verify outbound and return searches.
Focused browser tests must preserve refusals for absent/ambiguous/non-USD currency.

D18 observation: actual live failure is currency-tabs-absent, disproving any
claim that hidden label decoration is established. Extend only the error with a
validated currency-widget projection: at most32 nodes, parent indices, enum tag/role,
selection attributes, input checked/disabled state, display/visibility, finite label
classification and selected-class boolean. No arbitrary text/attributes, caller
selectors or new operation. Persist only this validated projection in private
diagnostics. Currency/account acceptance and retries remain unchanged.

D18 repair: the live currency-widget projection matches Delta's initial skeleton
(label plus hidden modal, no tab component). A public nonvisual search observed the
same label-only state, followed by a selected $USD tab. Treat missing widget/tabs/
selection as pending only during the existing20-second results-readiness window.
Then require the unchanged unique visible $USD selection. Non-USD/duplicates remain
terminal. No repeated search submission, login, or global text-helper change.
Regressions: delay currency controls after headers on both legs; permanent missing
currency must time out without results, cache writes, or credential recovery.

### D19 — Delta airport selection and persistent loading (in progress)

D18 fixes a reproduced timing bug, but live0.6.15 still times out with absent
currency tabs. Do not claim authenticated search is working. Public research found
deep-link airport buttons labelled Origin, Origin / Destination, Destination despite
displaying SEA/SFO. Selecting the exact airport suggestions changed labels to the
resolved code/city and a subsequent search loaded. Require this positive airport
selection before the tool submits. Use the observed fixed picker and unique exact
option title/code; prime its search input once, never submit unresolved or ambiguous
airports. All steps remain inside the existing20-second form deadline and single
search submission. No agent-driven login or visual access.

Add bounded result-row count and document visibility to the existing finite
currency diagnostic to distinguish populated results from a stalled page. These
are diagnostic only. Unknown/duplicate airport choices withhold submission; fixture
and ordinary-consumer tests must cover first opening, exact selection and returns.

D20 investigation: D19 live search verified its saved account and loaded 14 flight rows, but currency tabs remained absent after the bounded wait. Anonymous responsive checks do not explain the visible empty widget. Reuse the existing fixed flight-response observer in the ordinary DOM operation, reporting only a finite same-query currency observation on currency failures. No price acceptance change or additional provider request. This is diagnostic evidence collection before considering a response-backed currency fallback.

D21: D20 live failed before submission, so attach read-only fixed form-condition failure enums to the existing deadline. No acceptance change or automatic retry added. Diagnostic update0.6.18 installed, stable native helper unchanged; live retest and fresh consumer fixture in progress.

D22 response-backed currency fallback: D21 live0.6.18 loaded14 rows and validated a same-query USD flight response while the currency widget remained empty. Use the existing response observer's explicit USD currency only for missing widget/selection states, never contradicting a visible currency choice. Require the exact full set of route/date/clock/duration/stop/flight-number signatures from the response to equal the fully counted DOM rows before returning rows/details/fares. Response must match both dates, passenger count and current trip index. Reset response observation before selecting the outbound so return proof cannot reuse outbound evidence. Unknown/mixed currencies and missing/mismatched proof remain failures; all existing price/return/account checks retained. No new provider request, browser activation or credential operation. Claude114 agreed with this conditional phase/flight-set fallback after positive live evidence.

September8 user clarification: same-request continuation through human login is optional. A tool may return a clear login-required result and open the human flow, then the agent repeats the same ordinary information request after login. Do not build agent-side provider login choreography. Live E2E acceptance is a fresh consumer directly calling the normal tool for an example task; simulated-provider browser suites are regression coverage only. A round trip is not required unless the provider currently only supports that input.

D23: first fresh live normal-tool Delta consumer (JJSaM1) passed currency validation and failed a generic completeness check. Split fixed completeness reasons; permit an opened details modal with fewer than expected segment cards to finish loading inside the existing five-second read window. More-than-expected segments remains terminal, and no result is emitted before exact cardinality and field checks pass. Fixture now opens the details dialog before delayed segment content, matching the asynchronous-page risk; this is not a claim that it is the live root cause until the exact failure is observed.

### A24-R1 — Alaska pre-password verification fallback

Agreed by Codex and Claude after the live unbound-account dead end: retain the
background attempt, then permit one headed relaunch of the same private candidate
only when it returned verification-required before any password submission. The
existing recoverOnPage human-verification wait resumes automatic stored-credential
submission once the challenge clears. Pass the existing native verification-ready
notification only when the human page is ready. No credential re-enrollment, new
browser engine, legacy-session adoption or password retry. Bind only after stored
password submission, positive identity, expected-account match and clean close.
Cancellation/no password/mismatched identity never creates a binding. Post-password
verification is not retried by this repair. Unit/browser regression covers same
candidate, exactly one submission, cancellation and refusal to bind without proof;
live acceptance uses one ordinary Alaska search.

D25 diagnostic: D23 ordinary live Delta request failed with the airport picker still open. Split that deadline into finite label/input/selection-state reasons, without changing form actions or accepting unresolved airports. No page text, account values or additional search submits leave the tool. The next ordinary request will identify the actual stalled state before a repair.

A24-R1 guard refinement: track the password-form action before awaiting the click. An ambiguous click/navigation reply cannot qualify for the pre-password relaunch. Successful binding still needs the later password-submitted event and verified account, so this early marker is only a retry prohibition.

D26: the next direct Delta call passed the form but timed out at an unspecified result wait. Pending page states now retain a fixed wait reason (missing filter, row count, detail dialog/segments, fare panel count/family), returned on the existing deadline. No new retries, page data or acceptance relaxation.

D27: the live ordinary Delta call now identifies a detail-segment count failure. A structural component host can have display:contents while its fields are visible, so segment visibility must be established by unique visible flight-number/sequence fields rather than a host box. All dates, flight numbers, counts and route checks stay mandatory. Regression covers display:contents and truly hidden fields. This is a concrete rendering edge-case repair; it is not yet established as the live cause. Missing/hidden/partial/extra segment hosts now have finite diagnostic reasons.

A28: ordinary Alaska recovery did not forward the helper readiness callback, so a real verification notification could disable deadlines without informing the consumer. Forward explicit caller callbacks and provide a shared default human-readiness message whenever no callback is supplied. Regression invokes ordinary credential recovery without an optional callback and requires one actionable message. No extra credential attempt or enrollment.

### D29-R1 — response-backed segment details (implemented, live acceptance pending)

D27 live acceptance still failed: the opened details dialog contained no known
segment-card hosts. The same flight request already yields a validated USD response
whose complete flight signatures match the counted DOM rows. Reuse that observed
response for segment details while retaining website fare-panel parsing, final
query/account checks, and the existing public tool interface.

The proposed pure converter requires exact query/phase, USD, complete flight-set
equality, real offsetless local timestamps, one leg per segment, matching flight
numbers and route order, positive provider segment durations, nonnegative
same-airport connections, and total elapsed duration equal to the DOM trip total.
Conflicting duplicates, hidden stops, unsupported dates or incomplete rows cannot
produce a partial map. Return the complete map keyed to existing DOM row identities
only if every row validates; otherwise retain the current DOM-details path.
No new network calls, account data, price interpretation or caller options.

Regression acceptance includes nonstop/connection success, wrong query/phase/USD,
missing/extra flights, invalid timestamps/durations/route chains, hidden stops and
conflicting duplicate offers. A packaged fixture must work with the response and
no detail dialog; live acceptance remains a fresh ordinary-tool consumer.
Status: Codex and Claude agreed before implementation; code and regressions are complete, live acceptance is pending.

D29-R1 agreed: Codex and Claude align on the complete-map response conversion
above. Derived segments must also pass validDeltaDomSegment and the existing
normalizeAirportLocalLeg checks. Intermediate times come from the correlated
provider response; only the trip envelope/flight order is cross-checked against
DOM. Operating carrier codes are not converted into invented airline names.
Segment and single-leg durations must be present and equal; five-digit marketing
numbers, multiple legs, conflicting duplicate maps and elapsed-time discrepancies
fall back to the existing DOM path. No source change outside this scope.

### A30-R1 — accept completion of an explicitly requested human login

Status: Codex and Claude agree; implementation and live acceptance pending.
The live Alaska request recognized authentication after the user completed the
opened page, but refused to bind its fresh candidate because no program password
submission occurred. An independent background reopen verified that the exact
candidate retained a positive server identity. This is a completion-handling
failure, not evidence that the user's login failed.

For a newly created source/profile-owned candidate, binding may use either the
existing program-password proof or an explicit human-enrollment proof. The latter
requires the recovery to have actually delivered its human-readiness callback,
a positive server identity, a clean browser close, and any existing account match.
Being headed or silently finding authentication is insufficient. Preserve all
password-attempt/retry guards; distinguish `manual-login-completed` from password
acceptance and session reuse in method evidence and setup results. Never adopt an
arbitrary existing browser session. Cancellation and mismatch never bind.

Browser regressions cover full manual completion without program password, silent
authentication without handoff, existing-account mismatch, cancellation and the
post-password no-relaunch guard. Binding tests reject incomplete human proof;
setup tests require honest method wording. Then a fresh consumer makes one ordinary
search. Fixture success alone does not prove live human completion.

The already completed live candidate may receive a one-time maintenance repair
through the same binding API after checking its recorded helper outcome, unique
creation within that serialized request, exact directory metadata, explicit user
confirmation, fresh server identity and clean close under the profile lock. Retain
that actual evidence locally; never fabricate a password/pending event or add a
production timestamp-selection heuristic. Report the maintenance prerequisite
separately from ordinary search acceptance. Persistent pending-login schema is
outside this bounded repair because same-request completion meets the accepted
workflow; revisit only with demonstrated restart-recovery need.

D31 diagnostic refinement: the D29 live ordinary request automatically recovered
Delta from Keychain, verified the account after reopening, and resumed search. It
still failed at missing DOM detail cards, so the response converter had refused
its alternate details without explaining why. Add fixed reason tags for converter
refusals (response/query/flight-set, timestamps, durations, legs, normalization and
conflicts). If the existing DOM details fallback also fails, return that finite
response-proof cause. Do not log response values, weaken checks, alter deadlines,
or replace usable DOM results with an error. Unit cases exercise missing durations
and prove these diagnostics contain no response values. This is diagnostic-only;
it does not establish a live search fix.

A32 price-order correction: the fresh Alaska consumer returned live flights in
14 seconds using the repaired saved session, but `--sort price` silently fell back
to departure order because every currency was absent. When no currency is requested
and every comparable cash fare in that result group has unverified currency, order
by the displayed per-person numeric amounts and clearly label that provisional
ordering. This does not assert USD or comparable purchasing power. Never mix this
fallback with known currencies; currency-specific maximum-price filtering remains
strict. Tests cover ordering, warning, no mutation, known/unknown mixtures, explicit
currency and price-bound rejection. A fresh ordinary search verifies user output.

### U35-R2 — distinguish unavailable United identity evidence

Status: Codex and Claude explicitly agree before implementation. U33 reached a ready
United document but reported unknown page, no form and contract-unobserved. This
neither establishes signed-out state nor identifies why human completion was missed.
Add a diagnostic-only, non-consuming read of fixed endpoint observations. Separate
passive website responses from the prior cold probe with closed transport states
(unobserved/ok/http-error/network-error/parse-error), reduced identity classifications,
and absent/zero/one/multiple traveler buckets. Do not change identity acceptance or
infer United signed-out from absent/multiple travelers. No identity values, URLs,
account text, DOM or raw bodies may cross the diagnostic boundary.

The owned tab reports allowed/pending/other/unavailable origin metadata. Never inject
outside permitted origins. Readiness/open failures may have null observation data;
no extra tab survives a failure merely to collect diagnostics. Existing diagnosis
may open its fixed login entry once; add no navigation, credential submission, retry
or human-tab scan. The new identity diagnose action itself issues no request, does
not consume authentication evidence, and is never authentication proof. Validate
nested exact-key schemas, require diagnostic capability v3, and leave ordinary
check/recover response schemas unchanged. Regression cases distinguish passive and
cold results, missing/multiple travelers, malformed/failed responses and consumed
identity; reject private extra fields. Then run the fixed live diagnostic once.

### D36-R2 — use the observed single-leg elapsed duration

Status: Codex and Claude agree before implementation. D31 live failed on a missing
segment duration. The website's observed public GraphQL selection requests
flightSegment.flightLeg.duration (dayCnt/hourCnt/minuteCnt) and trip.totalTripTime,
but no segment-level duration. The previous requirement that both levels have a
value was a fixture assumption; this revision supersedes that D29 requirement.

Require exactly one leg with a positive duration and exact segment/leg route and
local timestamp equality. Use that leg's provider elapsed duration for the segment.
If a parent duration is supplied, require it positive and equal; never ignore a
contradiction. Preserve complete query/currency/DOM flight-set checks, strict local
timestamps, connection reconciliation and sum against the displayed trip duration.
Do not subtract airport-local clocks across zones or support multiple legs by
inference. No response schema expansion or schema-discovery diagnostics are needed.
Tests cover absent parent duration, absent/zero leg duration, contradictions,
multiple legs, overnight/connecting routes and existing mismatches. The packaged
response fixture must omit segment duration while retaining leg duration, with no
usable detail dialog in response-usd mode. Then run a fresh consumer's one ordinary
live search without preflight. The earlier raw collector's two form failures remain
failed developer diagnostics and are not consumer acceptance.

### U37-R2 — compare United's known home entry

Status: Codex and Claude explicitly agree. U35's new-tab diagnostic saw a successful
passive response but no expected traveler structure; its observer combines profile
and signin endpoints, so the response category is still unknown. Add only a closed
endpoint category (profile/signin/dashboard/none) to passive/direct diagnostics.
Keep reducer acceptance unchanged. For United's fixed diagnose operation only,
navigate the owned tab to the already observed https://www.united.com/en/us/ before
its existing identity inspection. No arbitrary URL input, credential submission,
new retry, human-tab scan or production check/recover/search routing change.
One live diagnosis compares this home entry to the recorded signin baseline. An
authenticated home response would justify a separately reviewed production routing
fix; it would not establish ownership of an unbound alias. Tests verify endpoint
categories and the diagnostic-only route. No raw URLs, bodies or account data enter
diagnostic output; exact schemas and the capability handshake reject old payloads.

## D38-R2 — variable, complete Delta fare drawers (agreed September 8)

Objective: remove the parser's unsupported exactly-three-fares assumption while
preserving complete flight and price results. Delta's public `idp-drawer-cabins`
template repeats the full `enhancedBrandList` into a role=list; its layout explicitly
supports two or fewer brands. The carousel scrolls the rendered list, without
virtualizing it. Codex and Claude aligned on D38-R2 after verifying that template;
the proposed contiguous wrapper-ID requirement was dropped as unnecessary.

In `delta-dom-search-page.ts`, accept one to three complete cards in the selected
row and cabin family. Product names must be a unique, ordered subsequence of
Basic/Classic/Extra and include the clicked fare cell's product. One visible
`drawer-cabins-list` with role=list must own all cards: each attached direct listitem
has exactly one `idp-drawer-card` with exactly one visible `drawer-card`. Reject or
wait on empty/partial items and visible skeletons. Clipped/offscreen attached cards
remain part of the full list. Do not invent unavailable fares for absent products.
Keep existing query, currency, price scope, row identity, sold-out and button checks.
Recognize an already-open matching family without toggling a one/two-card drawer
closed; while a skeleton is present, wait rather than click again.

No authentication, pricing model, transport, return-selection or cache changes.
Future virtualization is intentionally unsupported until its completeness contract
is understood. Build fixtures from the observed list structure. Verify complete
one/two/three-card drawers, clipped cards, no repeated toggle, missing selected
product, duplicates, foreign/unknown products, partial items and skeletons. Run
`npm run check`, `npm test`, extension/worker builds and the packaged Delta browser
regression. Install only after checks, preserving native helper identity. Finally,
a fresh subagent must run one ordinary live search; fixtures alone are not acceptance.

## U40-R1 — diagnose United's collapsed account menu (agreed September 8)

The managed United inspector expands a greeting menu once before reading Sign out;
the extension has no equivalent. U37's unknown home state and absent passive
profile response do not establish sign-out. Test whether the collapsed menu hides
both DOM evidence and the website's own profile request. Codex and Claude aligned
on this diagnostic-only experiment, including an aria-expanded no-toggle guard,
header/navigation scope, and observer installation before clicking.

For United homepage diagnosis only, after unavailable identity and unknown page
state, try one visible, enabled header/navigation button with an accessible name
beginning Hi, Hello or Welcome. Refuse ambiguous controls or visible account forms;
do not click an expanded menu or one already showing Sign out. Never return the
name. Observe the existing passive identity reducer for at most three seconds,
then report existing page/endpoint buckets and a closed menu-outcome enum. No
password, logout, new endpoint, normal check/recover/search routing or acceptance
predicate changes. A menu's Sign out text alone is not account-identity proof.

Verify scope/form/ambiguity guards, an already-open menu, once-only click and the
observer catching the existing profile response. Standard validation and packaged
extension fixture must pass before one credential-free live diagnostic. Preserve
native helper identity during extension/worker activation. If the hypothesis fails,
record it; do not enable speculative production routing or ask for another login.

## D41-R1 — retain finite Delta failure context (September 8)

D38 passed controlled regression, but two ordinary live requests failed at the
airport picker and then an undifferentiated page error. Preserve the failed
execution stage and known browser failure category as closed diagnostic reason
values. Do not include exception text, URLs, form values, account data or page
content. Keep all existing acceptance and retry predicates unchanged; attach this
context only when returning the final failure. At a pending airport suggestion,
report only which picker is open and whether each requested airport is committed.
These tags are diagnostics, never new readiness or acceptance evidence.

Codex and Claude agreed to this bounded diagnostic correction. Existing protocol
validators must reject arbitrary stage/cause strings. Test the finite result
validation and both airport commit-state classifications, then typecheck/build,
run the standard suite, install the matching worker/extension, and have a fresh
consumer make one ordinary live request. Preserve native helper identity. Live
success of the fare-card correction remains unverified until that request passes.

## U42-R2 — bounded United session-header diagnostic (agreed September 8)

United's public header builder adds X-Authorization-api to the profile request;
the current bare probe omits it. Codex and Claude aligned on a diagnostic-only
feasibility check, preserving all production identity/binding/recovery behavior.
A single United MAIN-world injection observes existing same-origin /api/ or
/xapi/ requests for at most two seconds. It retains only the valid, bounded
X-Authorization-api bearer value in a function-local closure, never in a global,
DOM, storage, return value, log or exception. It does not induce requests to
obtain a header or inspect other request headers/bodies. Fetch/XHR calls pass
through unchanged and all wrappers are restored in finally.

If observed, issue exactly one fixed GET to /xapi/myunited/User/profile with that
header, included cookies and redirect:error. Bound fetch plus response-body read
to 2.5 seconds and 128 KiB. Reduce the canonical profile.Travelers structure to
fixed presence/count/authenticated-shape buckets, then discard the identifier.
Diagnose has no expected account proof: this result cannot establish profile
ownership, adopt a session or authorize a search. Any future production use must
retain the existing expected-account match. No observed header means unavailable.

Return only a nullable sessionRequest containing headerObserved and the existing
endpoint diagnostic fields. Account diagnostic capability advances to v6; reject
unknown/extra fields. Verify fetch/XHR pass-through, same-origin/path/header guards,
no-header timeout, restoration, fixed-request bounds and secret-free results.
Build matching worker/extension, preserve native helper, and make one live
credential-free diagnosis. A failed feasibility check is not a login request.

## D43-R1 — distinguish an unattempted airport choice from reopening (September 8)

D41's live result showed a committed origin, unresolved destination and one exact
SFO suggestion. There is no evidence yet that the choice click was reached.
Before that click, mark both the owned input and owned document for that airport.
The terminal diagnostic reports unpicked, picked, or reopened (document remembers
a pick but the current input does not). The document marker prevents a replacement
picker from erasing evidence of an earlier click. These tool-written markers carry
only the already requested airport code; they never alter actions or acceptance.
Codex and Claude agree that click evidence must precede a deadline/behavior change;
Codex adds the document marker to distinguish the proposed reopening hypothesis.
Verify all three finite outcomes with fixtures and one ordinary live request.

## D44-R1 — complete an airport choice within one bounded injection

Status: jointly aligned by Codex and Claude before implementation (September 8).
The live D43 consumer reached a primed destination picker with one exact option,
but neither click marker was set when the 20-second form budget ended. Reduce
browser round trips by combining input priming, a maximum two-second wait for the
exact option, and its single native click. Keep opening a picker separate, current
route/date/passenger checks, 20-second form budget and 120-second operation limit.
Check already-present options first; observe list/visibility changes only while
waiting. Never click wrong or ambiguous options or repeat a marked click. Resolve
transient ambiguity only if it becomes exactly one option; otherwise return waiting.
Disconnect observers and clear timers on every exit; refuse detached/replaced or
wrong-scope controls. No foreground focus, deadline extension or extra submission.
Verification: delayed-list/ambiguity/cleanup browser fixtures, packaged search
regression, then a fresh consumer making one ordinary live request.

## U44-R1 — retain a failed session diagnostic's finite cause

Status: jointly aligned by Codex and Claude before implementation (September 8).
U42 returned null after a swallowed injection failure; that does not establish
whether any header was observed or request performed. Add sessionRequestFailure:
none, injection-failed, ready-timeout, cancelled, contract-unobserved or other.
Map known error categories only, never raw messages. A non-none failure requires a
null sessionRequest; a returned request requires failure none. Unattempted is
null/none. Bump diagnostic capability to v7; production authentication is unchanged.
Verify strict shape and contradictory-field rejection, and assert the request or
specific failure in packaged fixtures rather than accepting an opaque null.

## U45-R1 — use United's actual response envelope

Status: jointly aligned by Codex and Claude before implementation (September 8).
Public United application source establishes raw JSON data.profile.Travelers:
its Axios wrapper removes the transport response.data, then its account saga reads
body.data.profile.Travelers[0].MileagePlusId. Our reducer omitted the payload's data
field, and synthetic fixtures repeated that mistake. Correct both the account
reducer and finite diagnostics for profile GET and signin POST. Require non-array
objects for data/profile and exactly one non-array traveler with the existing
bounded identifier. Do not accept root.profile or recursively search for identity.
Preserve profile binding, expected-account comparison and Delta's contract. No
new credential reads, routing, header replay in production, or automatic adoption.
Update synthetic response envelopes; test malformed containers, root-only payloads,
zero/multiple travelers and malformed identifiers. Run packaged human-continuation
and search regression, then a fresh consumer's single ordinary live United search.
A successful corrected live identity/search remains required; HTTP 200 alone is
not authentication proof.

## S46-R1 — do not turn optional observation expiry into a browser failure

Status: jointly aligned by Codex and Claude before implementation (September 8).
The initial identity and diagnostic-menu loops could call ready(1) when their
last sleep ended one millisecond before the deadline. Normal fixture injections
measured 1–35 ms; a deterministic regression reproduces that premature failure.
Reserve at least 1000 ms before starting another optional readiness poll. Recompute
remaining time after sleeping; otherwise leave the loop and use the existing final
identity read (or finish menu observation). Keep all overall deadlines, real
readiness errors and account proof checks unchanged. Verify the one-millisecond
boundary, an interior successful observation, and the failing packaged fixtures.
The optional U42 diagnostic can itself hit the six-second injection limit in an
inactive tab. Its attempted fixture must return either a valid request diagnostic
with cause none or null with explicit injection-failed; opaque null/none is not a
pass for that attempted path. This is diagnostic failure coverage, not proof of
header replay. No browser error-page handling changes without separate evidence.

### D48-R1 — report the failing fare-list invariant (aligned, September 8)

The ordinary Delta request now passes airport selection but stops at the combined
fare-panel-count guard. Split that waiting reason into a closed set: skeleton,
list absent/hidden/multiple, item count, card count, item host, item card, or host
containment. Preserve the same acceptance conditions and deadlines. Return no DOM,
identifiers or arbitrary strings. Claude and Codex aligned on this diagnostic-only
revision; its purpose is to identify the violated assumption before changing it.
Verify each branch in the browser fixture, build and activate the package, then
run one fresh consumer task through ordinary live search. That live result remains
the acceptance evidence; the fixture is only a regression check.

### D49-R1 — bounded asynchronous fare loading (aligned, September 8)

D48's live result identifies a visible fare skeleton. The public Delta template
renders that skeleton only while drawerData is absent; it must not be ignored.
Allow read-fares up to 20 seconds, like initial asynchronous results, within the
unchanged 120-second operation cap. Preserve one opening click, complete-list
checks and immediate rejection of malformed fares. Extend only the waiting budget;
do not change which error states may be retried. Claude and Codex align on this
bounded correction; it does not establish the live source will finish in that time.
A terminal skeleton maps to FARE_DATA_UNAVAILABLE (46) with fixed plain-language
cause and an instruction for the assistant to inspect the log. Other unexpected
responses also get a concise fixed explanation. No automatic extra login or retry.
Verify a six-second lazy drawer through the packaged search fixture, permanent
loading termination and message privacy, then a fresh ordinary live consumer.

### U50-R1 — diagnose United's rendered account summary (aligned, September 8)

Public MyUnited code renders AccountSummary only after accountStatus is loaded;
its full MileagePlus number comes from the authenticated accountStatus response.
Replace the unsuccessful United-only homepage/menu/header diagnostic chain with
one owned inactive MyUnited tab and a read-only summary poll capped at 20 seconds
following ordinary route readiness. Open that route directly for diagnosis so its
20-second readiness plus observation fit the existing 60-second host budget.
Match rotating CSS-module prefixes, exactly one visible summary, ACCOUNT heading
and number element. Require exactly one nonempty direct text node, alphanumeric
2–32 characters; refuse masks, duplicates, unrelated routes and visible login,
password or OTP controls. Nested accessibility labels and badges are not identity.
Keep the number inside extension reduction; public output is only signed-in,
recognized form/error, or unknown/contract-unobserved, with observation null.
A Sign out control alone is not sufficient proof. No binding, credentials, menu
clicks, network replay, broad observers or production check/search changes.
Codex and Claude aligned on this replacement and its direct-text/prefix guards.
Bump the diagnostic capability to v8 so old code cannot satisfy the new probe's
handshake. Delta's existing diagnostic is unchanged. Unwired menu/header helpers
remain regression-tested experiments pending cleanup; no runtime calls remain.
Verify strict DOM refusals, bounded loading/cancellation, inactive owned-tab cleanup,
unchanged production entry, and one credential-free live diagnostic. Production
adoption requires separate agreement after actual live evidence.

### D51-R1 — continue observing an unresolved Delta account check

The live diagnostic recorded a successful passive dashboard response after an
unknown account check; a packaged regression with a 12-second website response
reproduces the current early failure. The fixture's delay is synthetic, not a
measurement of the live server. Codex and Claude agree that the unknown-page check
must continue reading the existing passive observer rather than submit credentials
or repeat cold requests. Give only Delta's unknown check a tail within a 20-second
account-check allowance (including its initial identity read), bounded by the
existing operation deadline. Keep the existing initial read and ten-second window;
do not double those or retry network requests. Recognized forms, signed-out replies
and provider errors remain terminal classifications. Positive identity still needs
the selected profile's exact digest; unbound/wrong identities are never adopted.
Delta's diagnostic loop also rechecks the passive observer while state is unknown.
United is unchanged by this fix. Verify the failing late-response fixture passes,
wrong-account and signed-out guards, no additional cold calls, then one fresh live
ordinary consumer; the 20-second allowance is not a promise the provider will load.

### U52-R1 — use the verified United account page in normal operations

U50's credential-free live MyUnited diagnostic returned a valid signed-in summary.
Codex and Claude now align on using that protected route for United check, recovery,
search entry and independent final account verification. Its signed-out form is the
observed CIAM identifier/password flow. Reuse U50's exact private-number guards and
unchanged salted profile matching; never return account identifiers in public data.
Keep website-response observation as a secondary proof when login or human
completion ends on another allowed route. No new direct header replay or requests.
For an unbound/wrong shared session, perform one native Sign out before selecting
the requested credentials. If hidden, open its unique scoped header greeting once,
wait up to three seconds for the unique Sign out control, and click once. Preserve
the existing requirement to see session clearance and a recognized form before
filling the selected identifier/password. Implement that bounded action in the
owned-tab driver wrapper, reusing the existing page actions; this avoids changing
all serialized page actions to async. Menu-open alone is never sign-out evidence.
New aliases still need a password-form attempt and a subsequent positive account
identity. Bound aliases must match before reuse and after reopening. Do not adopt
an arbitrary signed-in session or navigate away from visible credentials or OTP
mid-submission. Unknown completion remains bounded rather than guessed.
Keep Delta behavior unchanged. Update the synthetic United fixtures to the actual
protected-route summary/form contract, including A/B/A switches, hidden sign-out,
wrong accounts before/after search, MFA continuation and ordinary tool use. Verify
check/build, relevant browser fixtures, and a fresh subagent's one live ordinary
search; a successful diagnostic or mock fixture alone is not search acceptance.

### D53-R1 — distinguish the cause of a browser-readiness timeout

D51's next ordinary live Delta search passed account checking and failed at
open-filter readiness after search submission. No filter action ran. Codex and
Claude agree to record a finite sub-cause from metadata the existing ready loop
already reads before considering any deadline change. Preserve every timeout,
retry, tab-ownership rule and acceptance condition. Remember only pending navigation,
document loading, readiness-probe timeout, initializer pending, or unobserved.
Attach that enum to ready-timeout and include it in Delta's existing stage-qualified
failure tag. No URLs, page text, account values or new page observations are added.
Keep unknown/malformed public tags rejected. Test pending-navigation, loading and
stuck-probe cases with owned-tab cleanup; no failed-readiness retry is introduced.
A subsequent live ordinary request is still required to identify the actual cause.

U52 live acceptance (September 8): a fresh consumer made one ordinary forced-refresh
United SEA–SFO November 9–11 request after 17:00. It returned three of four matching
outbound candidates, correct USD per-person starting round-trip prices, exit 0 in
138 seconds, with no human handoff. The normal path verifies the selected account
before and after retrieval. This proves live outbound retrieval; the run did not
expose its authentication method, so it cannot establish password submission.
Live return selection and live multi-account switching remain separate acceptance
items. Remove the stale blanket live-verification-pending output; retain the
experimental label and precise initial/return pricing semantics. Investigate the
delay with bounded safe evidence before changing runtime behavior.

### U54-R1 — attribute United latency without changing search behavior

Status: Codex and Claude aligned on U54-R1 before implementation. The one
ordinary live outbound search succeeded in 138 seconds, but its success did not
retain stage timings. No authentication or performance cause is yet established.
Add optional success-only timing metadata, separate from flight data and caches:
exactly ordered account-before, search-navigation, outbound-capture, optional
return-capture for return phase, account-after. Each is a cumulative monotonic
elapsedMs integer from 0 through 300000; at most five entries, strict fields and
nondecreasing values. Old success fixtures without timings remain valid. The
extension emits these on every new success. Pin united-flight-search-v2 and update
the extension and signed worker together; the native helper stays unchanged.
The harness starts an existing private temporary diagnostic for live United work,
records lock acquisition, connection-start, connected and browser-result events,
and copies only validated timing metadata to it. It does not cache these values.
A single message after 30 seconds says the background search is still running and
requires no action. Clear that timer on every exit; human fallback is outside this
provider call, so its wait never receives that message. Fast and cached results
stay quiet. No navigation, deadlines, retries, credentials or identity rules change.
Verify timing field/order/bounds/privacy validation, diagnostic serialization, the
packaged ordinary initial/return browser fixture, and a fresh live ordinary consumer
for actual stage attribution. Optimize only after that measurement.

U54 precision: return-capture is required iff the result phase is return. The
wire schema permits absent timings for old fixtures; the v2 worker always emits
them and the packaged test requires them. Both providers aligned on these guards.

D53 live consumer (September 8): one ordinary refreshed Delta request passed in
106.83 seconds, no human prompt, four matching outbound candidates and three
price-sorted results. The readiness failure did not recur, so no new cause was
established and no deadline was changed. D49's loading wait and D51's account
observation now have a passing live outbound search together. Return selection
and live account switching remain separate. Correct the obsolete pending notice;
show Delta's whole-trip experience warning for initial candidates as well as
return choices so recommendations preserve that constraint.

U54 verification: typecheck and 21 focused checks passed; standard suite 178 passed,
43 optional browser skips. The packaged ordinary initial/return fixture passed
(two tests, 81.7 seconds), asserting timing metadata presence and unchanged account,
privacy, filtering and tab-ownership guarantees. Claude reviewed the implementation
and found no blocker. Extension/worker 0.6.40 were activated with a fresh verified
connection; the native helper remained unchanged. Live attribution is pending.

U54 live attribution: one ordinary refreshed United initial search passed in
108.98 seconds with one progress message and no human intervention. Browser-side
cumulative timing differences: initial account 5.898s, search navigation 5.987s,
full outbound capture 84.574s, final account 6.842s. Connection took 3.506s; lock
acquisition approximately 80ms. The account-reload hypothesis is not the main
bottleneck; preserve both account checks. The normalized cache contains 13 rows
and 91 fares. The capture stage includes initial row readiness, repeated browser
round trips, full DOM validation and provider rendering; aggregate timing alone
does not distinguish those costs. Live return-choice test is next.

### U55-R1 — avoid unused outbound fares in return-choice searches

Status: Codex and Claude aligned on U55-R1 before implementation.
The live United return-choice request hit the existing 120-second provider limit.
Initial capture takes 85 seconds and expands every outbound fare family, although
return output keeps only the explicitly selected outbound. This discarded data
is unnecessary regardless of the split between rendering, DOM and IPC costs.
For United return-choice mode only, keep the initial full row validation, read
all outbound details to identify exact flight-number sequences and duplicates,
and retain the final full row-equality check. Skip fare expansion for nonmatching
outbounds; fully read the matching outbound's families. Existing exact-one-candidate
and requested-product checks still gate selection. Initial searches and complete
return captures remain unchanged. Return cache entries are already keyed by the
selected outbound and fare; no returned coverage or cache scope is reduced.
Add SEARCH_TIMEOUT (47) for explicit United/Delta search deadline outcomes. Keep
it separate from network errors, parsing failures and sign-out, with no retry or
login trigger. Its message says the search did not finish and points to the log.
Verify initial/return fixtures, clicks restricted to the matching outbound's fare
panels, duplicate selection refusal, current account and complete-row guards,
standard checks, then one fresh ordinary live United return-choice request. Keep
the current deadline and both account checks; do not activate during a live call.

U55 refinement: apply the skip only after fully parsed details, using the identical
canonical flight-number sequence as selection. Zero and duplicate matches remain
failures. Claude accepted this dead-work removal independently of finer latency
attribution; speculative tuning of necessary work still needs measurement.

## D56-R1 / D57-R1: selected Delta outbound and final form submission

Status: Codex and Claude aligned on both revisions before implementation. U55-R1
code review passed. The Delta live return request failed at `form-ready`: the last
airport preparation completed at the form polling boundary, before Find Flights
was clicked. No login failure was observed.

D56 skips fare expansion for nonmatching outbound flight sets in return-choice
mode, after resolving and validating every row's complete segment details. Use the
same canonical flight-number sequence as selection. Read all fare families for
matching rows; keep zero/duplicate selection refusal, all initial-search fares,
all return rows and initial/final row consistency checks. This removes discarded
work, without changing returned coverage, account checks, cache or time limits.

D57 reuses the form loop's final diagnostic. Only `form-ready` permits exactly one
final call to the existing full form validator/submitter, in the current owned
document. `submitted` continues; all other outcomes fail. There is no new readiness
adoption, reset, resubmission, password retry or deadline increase. An exception or
uncertain injection exits immediately. The existing six-second injection limit
and overall search deadline still apply. The final validator checks current
criteria again so a stale diagnostic cannot submit a changed query.

Verification: deterministic polling-boundary coverage with a controllable internal
clock; assert a single first submission, no action for unresolved/wrong forms, and
no replay after a lost injection. Browser fixtures exercise actual field validation
and fare clicks, matching and duplicate flight sets, and full return capture.
Then run type checking and standard tests, activate the built package, and give
fresh subagents ordinary live selected-return tasks, one call per source. Fixtures
are regression evidence only. Remaining uncertainty is live completion within the
existing provider deadline; do not claim success until those calls return results.

## U58-R3: finite United failure context

Status: Codex and Claude explicitly aligned before implementation. Delta's ordinary
selected-return request now passes; United's fresh request failed after 28 seconds
with page-unrecognized. The current failure drops the boundary and underlying
browser error, so this revision adds evidence rather than a speculative repair.

Add optional `execution: {stage, cause}` only to United search-error results.
The stage whitelist covers account-before, search-navigation, account-after,
validate-capture and each existing outbound/return page action's ready/run boundary.
Set markers immediately before those operations. Capture the current stage on
ordinary throws and the overall timeout; the latter's cause is timed-out rather
than the cancellation exception injected by its abort. Known causes are the fixed
search reasons, all nine AccountTabError literals, existing finite readiness-timeout
suffixes, and unexpected-error for other exceptions. Never include raw messages,
URLs, account values, page text or arbitrary properties.

The shared validator accepts legacy failures without context but strictly rejects
malformed context. The harness validates again before adding its finite tag to the
existing private log. This keeps the public reason, error code, retry/login logic,
account checks, navigation, parser, deadlines and success payload unchanged. No
required capability is added; only the package version changes. Delta is untouched.

Verify actual flow with a fake TabsApi: parser refusal, readiness failure, injection
failure, timeout and owned-tab cleanup. Verify strict protocol/privacy rejection
and an existing packaged fixture's phase/action/run failure context. Typecheck,
standard tests and the focused packaged test precede activation, then a fresh
ordinary live United selected-return call supplies the missing failure boundary.
Malformed diagnostics must not weaken the wire contract; preserving only the three
publicly mapped browser causes was rejected because it erased injection failures.
Unknown actual provider behavior remains unresolved until live evidence arrives.

## U59-R1: United result-loading condition

Status: Codex and Claude aligned before implementation. U58's fresh ordinary call
failed during outbound-state-run after its local loading allowance, before selecting
an outbound. Account verification passed; no human action was requested. It remains
unknown which waiting condition persisted, so deadlines and behavior stay unchanged.

Tag the existing result-page waiting branches with one of four fixed optional
pending values: results-loading, results-count-missing, results-count-multiple,
results-rows-incomplete. Only waiting results may carry that field; validate exact
keys and whitelist values, retaining legacy untagged waiting. Other waiting branches
(details, fares and Basic acknowledgement) are unchanged. No counts, text or URLs
are added. The flow tracks the latest tag, clears it on non-waiting results, and
uses it as the finite execution cause on a local read deadline while preserving
the existing public reason. Outer timeout takes precedence and remains timed-out.

Verify the actual serialized parser for each branch, strict protocol rejection and
a fake browser with a controlled local deadline (restore its test clock in finally).
An earlier tolerated parser error followed by waiting retains its prior public
reason. Check/build, standard and packaged United regressions, then activate0.6.43
and make a fresh ordinary live return call. Missing nested counters or virtualized
rows are hypotheses only; no parsing relaxation or timeout increase is authorized
by this diagnostic evidence alone. Delta and Alaska remain unchanged.

## U60-R2: retain United capture cost on failure

Status: Codex and Claude explicitly aligned before implementation. The latest live
return request completed both captures and validation, then hit the 120-second
limit during final account verification. Completed timings were discarded, so
there is not yet evidence for a particular performance change.

Keep the existing complete timings contract for success. On search-error, optionally
retain its completed prefix, validated as an ordered prefix of the outbound or
return sequence (zero through five entries). Add optional cost metadata on success
and search-error: exactly four bounded nonnegative integers, calls, readyMs, runMs,
and pollMs. Count page calls and aggregate actual monotonic elapsed time around
readiness, page execution and explicit capture polling/selection waits, including
an operation that throws. Round only when emitting totals. Calls are capped by
validation at 10000, durations at 300000ms. Account/navigation cost stays visible
in the existing phase marks rather than being mixed into page-call measurements.

Strictly reject malformed optional metadata at the wire boundary and independently
validate before writing private local diagnostics. Never log query/row/cabin keys,
page text, account values or exceptions. Keep these fields out of fares, cache and
user output. Legacy results remain valid; captured timings still require the full
sequence. No parser, deadline, retry, account proof or returned coverage change.
The package version changes; the optional diagnostic addition needs no capability
change. Delta and Alaska are unchanged.

A controlled actual-flow failure during account-after must retain capture marks
and distinguish readiness, execution and polling delays. Protocol tests cover
prefix order, strict keys, bounds and privacy; local log tests cover failure and
success. Run check/build, standard tests and packaged United regression, review
actual changes, then activate and give a fresh consumer one ordinary live return
request. Use its evidence to select a performance fix. The larger per-action
metric matrix was deferred because phase marks plus four aggregates are sufficient
for the first cost attribution. Single-read or navigation-skipping account checks
remain unapproved hypotheses and cannot replace exact final account verification.

## U61-R1: use the readiness allowance after a stalled read-only probe

Status: Codex and Claude explicitly aligned before implementation. The next live
United call failed at return-state-ready with probe-timeout. The fixed read-only
probe's 2.5-second attempt closed its owned tab, prematurely ending the enclosing
20-second readiness allowance. A local reproduction confirmed that premature exit.

Keep the 2.5-second per-probe bound, but disable immediate close only for the fixed
read-only documentReadiness probe. Catch only its ready-timeout, invalidate the
adopted document and pause within the remaining allowance before rechecking tab
metadata, pending navigation, origin and readiness. Expiry of the existing readiness
deadline still closes the tab and reports its last finite cause. Cancellation,
missing tabs, network errors, unknown injection failures, untrusted origins,
initializers and injected actions keep their existing behavior. No action retry,
password replay, overall deadline extension or user-tab change.

A timed-out probe may resolve later, but it cannot assign the document or start
initialization: only the currently awaited successful attempt can do that. The
probe itself is fixed, read-only and idempotent. Short attempts retain metadata
rechecks across return navigation; a single long probe was rejected because it
would wait on the original target without those checks. Outstanding ignored probe
results remain bounded by the readiness allowance.

Regression tests must reproduce a delayed first probe, adoption of a subsequent
current document, inert late resolution, full readiness expiry, cancellation and
an untrusted origin appearing between attempts. Verify the shared Delta account
fixture plus United search fixture, type checks and standard tests; review actual
changes before activation, then run a fresh ordinary live United return task.
Performance optimization of ordinary panel actions is deferred: the observed cost
is mixed across readiness, execution and waits, so this revision only fixes the
proved premature failure. Tests and live acceptance remain distinct.

U61 verification outcome: local reproduction and 37 focused tests pass. Packaged
United search and shared account-switching regressions pass; 196 standard tests
pass with 43 opt-in skips. Claude reviewed the runtime fix with no blockers. The
shared fixture's old credential-rejected expectation was updated to its existing
human-handoff/cancellation contract, with explicit handoff and original-cause
assertions. A fresh live subagent then made one ordinary selected-return call on
0.6.45: exit 0 in 115.966s, no human prompt, UA2279 at 16:17 SFO–SEA 18:33, Economy Basic
$157 USD/person full round trip with UA677 outbound. Both capture and final exact
account verification completed. United return retrieval is now live-verified;
reliability across arbitrary queries and real multi-account switching remain
unproven. No claim of automatic password submission follows from this reuse run.

## U62-R1: combine United panel actions and scoped reads

Status: Codex and Claude explicitly aligned, including the targeted re-read
requirement, before implementation. The user rejects the measured116s request.
The successful baseline spent14.2s connecting and99.3s in browser work:128 page
calls with22.7s readiness,37.3s execution and26.7s explicit polling. Execution
includes browser scheduling/IPC and parsing; its aggregate does not prove all of
that time is DOM parsing. The goal is a material measured reduction for the same
forced-refresh request, preferably under60s, without reducing result coverage.

Add fixed internal capture-details/capture-fares actions. Each call fully validates
and opens the requested panel once, then immediately reads it and observes scoped
row mutations if still loading. The observer is attached before the native click;
it watches that row's subtree and its parent's child list for row removal. Re-reads
reuse only that row reference inside this injection: recheck connection, membership,
query/page context, explicit count, selected row key, cabin/products/dates and panel
content. Other rows' complete summaries are parsed on initial/open and final state
checks, not on each observer read. Existing full-page price/currency/query guards
remain. Never persist a DOM reference across calls or retarget a replaced row.

Use a coalesced microtask read, an immediate read after the click, and the existing
5s panel allowance inside6s injection and120s overall limits. Every success/error,
pagehide or expiry disconnects the observer and clears its timer/listener. A lost
injection or panel timeout is terminal; no panel click is replayed. Existing Basic
acknowledgement and flight selection remain separate and unchanged. Preserve old
fixed actions for guard tests, complete initial/final row equality, exact account
proof before/after search, selection uniqueness and all returned fare families.
The source flow uses one combined call per panel, including the selected outbound
fare reopen. Request shape, cache semantics, public output and credentials stay
unchanged. Package version changes without new permissions/capabilities.

Verify combined/sequential result parity, synchronous/delayed panels, one native
click, no replay on timeout or lost injection, navigation/pagehide and row-removal
safety, invalid query/currency/product/count refusals, observer cleanup, and full
packaged ordinary initial/return behavior including account boundaries. Run focused
and standard tests, build/review, then activate and measure the same ordinary live
request with a fresh subagent. A reduced call count alone is not live latency
acceptance. Connection's30s alarm is a separate cost; no new daemon, wake tab,
permission change, smaller capture, skipped account proof or larger deadline is
included. If latency remains poor, use the resulting evidence for the next change.

Chrome's [timer guidance](https://developer.chrome.com/blog/timer-throttling-in-chrome-88/)
recommends mutation notifications for DOM polling; it does not establish the cause
of this run's wait time. Its [alarm API](https://developer.chrome.com/docs/extensions/reference/api/alarms)
documents the30s minimum and possible delays, consistent with the existing reconnect
code. No timer-throttling workaround or browser flag is introduced.

### U62-R2: enforce the same panel deadline outside the page

Aligned with Claude177 after packaged evidence: the page's5s timer returned an
error at6006ms, racing the unchanged6s injection limit and misclassifying a missing
panel as injection-failed. The normal initial/three-return fixture cases succeeded
on the diagnostic reproduction; an earlier normal injection failure remains
unexplained. This correction does not claim to fix that transient failure.

Race a single panel injection against the same5s allowance in the extension flow,
after readiness, with measurement around the race. Extension-side expiry is terminal
SearchFailure(timed-out), followed by existing owned-tab closure. Clear the worker
timer on all outcomes; retain in-page cleanup and6s shared injection backstop.
No retry, no shared AccountTab/account change, no increased limit. Late settlement
is inert. Promise.race already installs rejection handlers on all inputs; add an
explicit rejection sink for the abandoned execution and test late rejection (the
reviewer's claim that Promise.race itself leaves rejections unhandled is incorrect).
Test never-resolving and near-boundary panel executions, late rejection/no replay,
and packaged missing-panel classification, then repeat live acceptance after gates.

U62-R2 gates:201 standard tests pass47skip on isolated rerun; four serialized panel
cases and two complete packaged tests pass; check/build and Claude176/178 actual
code reviews pass. The earlier normal fixture injection failure did not recur in
the complete run and is not declared fixed. Worker/extension0.6.46 activation
passed with native helper unchanged. Fresh ordinary live test started2026-09-09
02:53:03Z, returned signed-out, attempted credential recovery, and entered human
completion at02:54:36Z. It remains the same pending request. No live latency claim;
recovery/human waiting cannot count as a comparable saved-session timing.

U62 live follow-up: the original request timed out during human completion, with
no search result. User-requested ordinary United interactive login subsequently
completed on2026-09-09T03:12:12Z, including expected-account verification followed
by reopening and a separate successful account check. This establishes that manual
login path, not automatic password acceptance. A new fresh ordinary search is
running to measure session-reuse latency independently of human waiting.

U62 post-login ordinary live result: success129.654s without another human prompt,
UA2279 Economy Basic157USD/person fullroundtrip. Connection27.189s, browser100.128s,
66calls; ready30.225s/run47.656s/poll10.038s. Calls fell versus128 baseline but browser
work did not (prior99.309s). Functional acceptance passes; speed improvement does
not. U63 planning evaluates redundant readiness versus batching; source remains
0.6.46 until an agreed subsequent revision.

## U63-R1 — bounded public flight-response research (agreed, in progress)

Objective: determine whether United's own responses can replace costly panel
capture without changing complete result coverage, price semantics or account
verification. U62 reduced calls but did not improve observed wall time. Its
ready/run/poll buckets include scheduling and parsing; they do not establish a
provider rendering floor. No sub-minute performance claim is made.

Codex and Claude agree to inspect already observed public website assets first:
trace the flight stream decoder, rendered price field and selected-return
coverage. Save bounded public-code evidence in private scratch and the conclusions
here. Source runtime stays unchanged during this stage. Existing internal
united-response.ts consumes parsed event JSON and explicitly leaves pricing
unresolved; it is not a verified live replacement.

If those contracts are sufficiently understood, jointly specify a finite passive
observation inside the existing ordinary owned-tab search. Observe only exact
known flight response paths, bound body/event sizes, project explicit flight
fields, and compare complete rows, segments, families and price candidates with
completed DOM capture. Emit only finite counts, booleans and failure categories;
never export credentials, headers, account/cart identifiers or arbitrary payloads.
Missed/late/incomplete observations are unobserved. Research must not authorize
response-derived public prices or add a request replay, new browser mechanism,
permission, credential submission, daemon or routine foreground wake page.

Acceptance for this stage is concrete public-code evidence or an explicit missing
contract, followed by a separately agreed observation design if justified. Any
runtime change still requires typecheck, regression fixtures, review and a fresh
subagent using one ordinary live tool request. No migration or rollback is needed
for public read-only research. Connection latency is deferred; registering a native
messaging host alone cannot make a CLI wake a sleeping extension worker.

U63-R1 public research outcome: the current public main bundle and its44807 lazy
flight-results bundle expose the stream and display-price contracts. The decoder
reads newline-delimited JSON (SSE data lines or NDJSON); event normalization also
accepts arrays and an items array. Initial and selected-return requests share
flightOption transforms, with return selection waiting for stream EOF. Normal
booking display prices filter product.prices by Fare,Fee,APDDIFF,Tax and sum the
amount fields; currency comes from the first matching entry. Nested products use
the same conversion. Blindly taking the first price entry is therefore incorrect.
The public anonymous page displayed13of13 rows; that is research, not account E2E.
Live event completeness, decimal behavior and price/segment parity are still
unverified. No observer or response-based runtime change was made. A smaller
measured readiness optimization is under joint discussion before further response
work; U63 does not establish a latency floor or a faster alternative.

## U64-R1 — reuse verified United search document readiness (agreed)

Objective: reduce repeated readiness injections measured at30.225s in U62's
129.654s ordinary saved-session request. No performance improvement is claimed
until an identical fresh-consumer request measures it. U63 response research
remains separate and cannot supply public prices yet.

Codex and Claude align on a United-search-only AccountTab.readyForUnitedSearch()
method. Every call reads fresh tab metadata. Reuse readiness only for the same
exact URL and pinned document established by a successful full ready(), with all
initializers completed, no pending navigation and status complete. The URL must
be the allowed United choose-flights route. Missing proof, changed URL, loading,
or pending navigation falls back to existing full ready(). Other sources refuse
this method; human tabs keep full readiness. Clear the retained URL/document on
navigate, close and each full-ready entry. Only united-search-flow parser calls
use it. Account checks, credentials, Delta, timeout budgets and parser guards stay
unchanged. A same-URL replacement still fails the exact document-pinned run;
never replay or silently retarget a failed operation. No new onUpdated listener
is needed: metadata checks plus existing document pinning cover this boundary.
Cached readiness never supplies account proof. URLs remain private and unlogged.

Implementation: retain readiness proof; introduce narrow metadata check; switch
United parser-call preparation; add regressions; build/review; install changed
worker/extension preserving native helper; fresh ordinary live selected-return
acceptance. Unit checks cover unchanged-metadata reuse, changed/pending/loading
fallback, source refusal, cancellation and document replacement/no replay. Full
standard tests and packaged United capture/account-bound cache/return/refusal
regressions must pass. An independent subagent uses one ordinary forced-refresh
request for the same route/dates/outbound/fare/return window; record complete
result, any human action, wall time and existing finite cost counters. No cache,
protocol or profile migration. Rollback restores the prior full-ready call and
removes this method/proof; no persistent state changes. Residual risk is terminal
failure during a same-URL document replacement, already covered by pinning; no
claim of arbitrary-query reliability. Connection latency remains out of scope.

U64-R1 pre-live gates passed: typecheck and both builds;209standard tests with47optional skips; both packaged United browser regressions in106.9s; Claude actual-code review PASS. Installed worker/extension0.6.47, authenticated reconnection verified with zero website commands and native helper unchanged. Fresh ordinary consumer latency acceptance is running; no live improvement claim yet.

U64-R1 live outcome: fresh consumer made one ordinary forced selected-return
request, no preflight or extra login. Exit0 in119.992s; UA2279 SFO16:17 to SEA18:33,
November11, Economy Basic183USD/person for the full roundtrip with UA677 Basic.
The earlier157 fare is a different live capture, not a price-parity oracle.
Connection17.014s; browser101.606s. Cumulative internal timings6221/8576/38885/
94034/101016ms (account-before/navigation/outbound/return/account-after).
66calls; readiness2253ms, run70231ms, polling12966ms. Readiness dropped from30.225s
but browser work stayed about101s versus100s. The9.7s overall difference is explained
by connection variance; no causal speed improvement is established. Functional
acceptance passes, latency remains unresolved. No provider scheduling floor is
proven by these mixed counters. All live processes are terminal; no human action
pending. Broader credential-acceptance and real multi-account gaps remain.

U64 disposition: rollback the readiness-reuse experiment. The mechanical reduction
in probes did not earn an additional readiness path and retained proof state.
Codex accepts Claude's parsimony recommendation; restore exactly the U62-R1/R2
AccountTab and United search flow, remove the experiment-only tests, and bump the
package version to0.6.48 so the installed code can be refreshed deterministically.
This is the rollback already specified above, not new behavior. Two measured
micro-optimizations failed to improve browser wall time; this does not prove every
DOM optimization impossible. Next evidence step is offline reconciliation of the
historical sanitized flight fixture against the public price derivation and fare
coverage, before jointly specifying any live passive comparison. No human step is
pending. Do not claim the current parser produces response-derived prices.

U64 rollback completed: exact AccountTab/search-flow byte comparison to the pre-U64
files passed; check/build and201standard tests47skip passed. Installed0.6.48,
authenticated connection and unchanged native helper verified. No new website
commands during activation. This restores the already-live-verified U62 runtime;
no extra live airline call was needed solely to repeat that unchanged behavior.

U63 offline reconciliation completed: historical initial fixture has13rows, each
with all seven families and only one Fare component per price. Public display
sum reduces to the same first Basic amount137; amountBySlice is69. All-fare initial
coverage is present in that artifact, but it contains neither other cash components
nor selected-return events nor a simultaneous rendered quote. It cannot establish
current scope/units or live parity. A separately agreed finite paired observation
is still needed; this is evidence of what is missing, not a pricing acceptance.

## U65-R2 — passive paired United flight-response observation (agreed)

Objective: establish whether the website's own streamed flight data matches the
complete DOM capture, including cash prices and selected-return coverage. This
is bounded research inside the ordinary source/profile search; DOM results remain
authoritative. No response-derived prices enter public results or cache. U62/U64
failed to improve measured wall time; they establish neither a rendering floor nor
that other DOM improvements are impossible.

Codex and Claude explicitly align on U65-R2. Read-only public-code research found
fetch-based SSE data lines / NDJSON, singleton/array/items event envelopes, and
shared initial/selected-return transforms. Display prices sum Fare, Fee, APDDIFF
and Tax amounts. Nested display lists omit isNestedHidden=true, include a parent
with cabinGroupId, and otherwise use its nested products (or parent if no nested
list). Historical initial fixtures cannot prove current return prices. These
contracts justify a passive comparison, not production response acceptance.

Chosen implementation in browser-extension: install a serialized MAIN fetch
observer alongside airlineIdentity only on United's exact choose-flights page.
Observe existing POSTs only to /api/flight/FetchSSENestedFlights and
/api/flight/SelectAndFetchSSENestedFlights. Require exact response URL, successful
status and SSE/NDJSON Content-Type. Never read request bodies/headers, replay a
request, change its response, or consume/cancel its original body. Return the
original fetch response immediately and asynchronously read a clone. Limit each
endpoint to two observed requests/document, 8MiB,2048event items,50flights,4segments,
64products/flight,8price components/product,product depth8. Bound parsing tree
size/depth before projection. Clone readers expire after120s/document or at the
phase snapshot; unfinished/error/oversize observations are finite unavailable
states. Pagehide/removal cancels clones only. Late installation is unobserved;
return observation is the primary deliverable, without assuming SPA navigation.

Keep responses separate. Immediately project only route/date/trip metadata, two
tripSummary legs, family names, progress state, segment airports/local times/UTC
offsets/durations/flight number/operator, and product family/prices/nesting/hidden
flag/parent-group-presence boolean. Drop account/cart/hash/product identifiers and
all unrelated fields. Reject duplicate/malformed/unknown events and products.
Select exactly one EOF-complete response matching the query and phase; zero is
unobserved/mismatch and multiple ambiguous. Never combine separate responses.

The unchanged DOM capture retains row/details for all rows; selected-return
outbound fare expansion still covers only the requested outbound. Compare all
row/segment coverage and every actually captured fare, with an explicit skipped
fare-row count. Return compares all rows/families/prices. Price candidates use the
known sum and same currency; decimals or unsupported currency are a separate
price mismatch, never silently rounded or allowed to erase structural findings.

Read observation through one narrow AccountTab.readUnitedFlightObservation(phase)
method: fixed imported MAIN function, current United document pinned,1500ms bound,
strict returned document ID, null on failure, no retries/adoption/tab closure.
Late results are ignored. Normal AccountTab.run semantics stay unchanged. The
observer initializer catches internal failures; normal document-readiness errors
retain existing handling. No new permission, browser mechanism, credential action,
daemon, UI or foreground wake page. Remove this research method when superseded.

Only optional responseComparison (max2phases) leaves the extension for diagnostics:
finite state/wire/reason values, counts and metadata/row/segment/family/price
booleans or null. No actual prices, flight/account identifiers, raw body, URL,
headers or arbitrary error text in that diagnostic. Observer/normalizer failures
must not replace successful DOM retrieval. Measurement is additive research, not
a latency acceptance. Reader limits may miss valid data; report this honestly.

Sequence/acceptance: implement observer, private comparison, finite protocol and
diagnostic propagation; validate original-response preservation and projection
with fragmented SSE/NDJSON and all envelopes, complete/malformed/truncated/oversize/
HTTP/duplicate/wrong-query cases, hidden/multi-component fares, and private
sentinels. Validate best-effort pinned read timeout/mismatch/source refusal. Extend
packaged United lazy DOM fixtures with streamed outbound/return comparisons and
explicit partial-outbound fare coverage; no-response still returns normal DOM
results. Run check, both builds, standard tests, opt-in packaged United regression;
Claude actual-code review; install extension/worker preserving the native Keychain
helper; fresh subagent one ordinary forced-refresh selected-return live request.
Record parity or precise missing evidence. Research mismatch is an outcome for
this stage, not production replacement acceptance. No new human step unless the
ordinary tool reaches its existing fallback. Replacement requires a separately
agreed revision based on live evidence. No migration; rollback removes the observer,
comparison, optional diagnostics and narrow read, restoring U62 behavior.

U65-R2 pre-live gates passed: typecheck and both builds,208standard tests with47
optional skips, and both packaged United browser tests in123.8s. Packaged tests
initially caught an object-order comparison across execution worlds; metadata now
compares explicit leg fields, with a reordered-object regression. Connected routes,
layovers, overnight dates and operators are also checked. Claude reviewed the actual
implementation and correction: PASS. Installed worker/extension0.6.49; fresh
connection verified, native Keychain helper unchanged, zero website commands during
activation. Fresh ordinary selected-return consumer test is now pending. Controlled
parity does not establish live schema/coverage or a runtime speedup.

U65-R2 live outcome: fresh ordinary selected-return request completed in117.477s,
exit0, no human action. UA2279 November11 SFO16:17 to SEA18:33, Basic183USD/person
full roundtrip with UA677 Basic. Connection13.093s; browser103.073s; internal
milestones5440/9770/40305/96301/102012ms;67calls ready27283/run47966/poll10869ms.
This is not a speed improvement. Outbound response was missed (zero requests,
13DOMrows,7compared fares,12skipped fare rows). Return observed one SSE response,
correct full-trip metadata, but stopped at event4 with unknown-event before any
flight rows. DOM capture completed10rows/70fares. Live parity is therefore still
unverified. The nonfatal research behavior worked; do not call this a pricing pass.
Public stream enums also name airports/carriers/equipments/cabinCodes/flags/teasers/
specialPricingInfo, absent from the observer allowlist. Which one arrived is not
known from the finite diagnostic. A narrow correction is under joint discussion;
no new runtime edit or extra live request yet. No human step is pending.

## U65-R3 — recognize known auxiliary United stream events (agreed)

Codex and Claude explicitly align on this bounded correction after U65-R2's live
return stream stopped at unknown-event. The site's public stream enum includes
seven omitted auxiliary types: airports,carriers,equipments,cabinCodes,flags,teasers,
specialPricingInfo. Add only these to columns,filters,cartInfo. This is a closed
10-value auxiliary list, not acceptance of every enum/store action or arbitrary
event type. The exact omitted event from U65-R2 remains unknown. Unknown events
still invalidate observation; error still yields provider-error. All U65-R2
projection, completeness, authority, bounds, nonfatal read and verification rules
remain in force. No new browser mechanism, request or credential action.

Record only deduplicated auxiliary type names in projected response and finite
comparison diagnostics (max10, strict closed-list validation at both boundaries).
Do not project their payloads; existing byte/tree/event bounds apply. A synthetic
payload sentinel must never appear in projection or diagnostics. Tests include all
10 auxiliary events before the flight rows, invalid/duplicate/unknown auxiliary
names, and unchanged arbitrary unknown-event refusal. Packaged fixtures emit those
events before paired outbound/return comparison. Run check/build/standard and
packaged United regressions; actual-delta review; install0.6.50 preserving native
helper; fresh ordinary selected-return consumer acceptance. No migration. Rollback
restores U65-R2 observer/diagnostic schema. No performance claim for research.

Ignoring these bodies for comparison does not prove they are unnecessary for a
production replacement. In particular flags and specialPricingInfo may affect
prices or eligibility. Any mismatch is evidence, not permission to invent an
adjustment. A response-based public parser remains a separate design/acceptance.

U65-R3 pre-live gates passed: typecheck/both builds,208standard tests47optional
skips, two packaged United browser tests in111.2s, actual-delta Claude review PASS.
Installed worker/extension0.6.50 with fresh authenticated connection, old connection
closed and native helper unchanged. Activation sent no website commands. Fresh
ordinary live selected-return consumer is pending; no pricing-parity or speed claim.

U65-R3 live outcome: fresh ordinary selected-return consumer passed in126.92s,
exit0, no human action. Same UA677 Basic / UA2279 return,183USD/person fulltrip.
Connection18.031s; browser107.765s; milestones5159/6994/44736/99819/106703ms;
66calls,ready29447/run46579/poll16453ms. Outbound oneSSEresponse8events,return
oneSSEresponse9events; both metadata:true,zero projected rows,fares-invalid.
Outbound aux:columns,specialPricingInfo,airports,equipments,cabinCodes; return also
cartInfo. Existing DOM capture13rows/7fares and10rows/70fares completed. Auxiliary
recognition worked; product/fare schema remains unverified. No speedup or parity.
Public Xr uses optional nestedProducts iteration and cabinGroupId truthiness,
while our research projector currently requires nested arrays and string group IDs.
These are candidate differences, not established live causes. Next correction is
under joint discussion. No live process or human action is pending.

## U65-R4 — identify all fare-shape differences in one observation (agreed)

Codex and Claude explicitly align on R4: retain all current success validation and
DOM authority, adding only bounded schema diagnostics after R3's fares-invalid.
Do not yet normalize optional nestedProducts, numeric cabinGroupId or null hidden
flags: the live causes are not known. The public consumer supports some optional
forms, but changing them now would conceal whether they caused this failure.

For the offending farefamilies or flight-product event, inspect only already
allowlisted fields and collect every detectable shape violation within existing
64product/8depth/8price/64family limits before rejecting/canceling as before.
Schema issues contain a closed field enum with explicit event context and a closed
received-kind enum (undefined,null,array,object,string,number,boolean,other).
Structural limit/duplicate violations also use fixed field tags and kind only.
Never record values, lengths, unknown keys, provider identifiers or payload text.
Do not traverse beyond the existing limits just to diagnose; unvisited data is not
claimed as fully inspected. Per-response and merged diagnostics cap at64unique
pairs; strict closed validation applies at both boundaries. Unknown/malformed
observations stay nonfatal to normal successful DOM search. No extra request,
permission, browser mechanism, credential action, retries or timeout changes.

Acceptance: tests with simultaneous invalid known fields and private sentinels;
family versus product context; duplicate/limit violations; strict protocol rejection
of arbitrary fields/kinds; unchanged valid observations, original-response handling
and packaged search behavior. Run typecheck/builds/standard tests and packaged
United tests sequentially, actual-delta Claude review, worker/extension installation
preserving native helper, then one fresh-subagent ordinary forced-refresh selected
return request. Record exact finite causes, not parity or performance acceptance.
No migration. Rollback removes schema diagnostics and restores R3. Source code
remained unchanged during planning. Subsequent normalizations require evidence and
agreement on the affected behavior before response data can become authoritative.

U65-R4 pre-live gates passed: typecheck/both builds,209standard tests47optional
skips, two packaged United browser tests in106.7s, actual-delta Claude PASS.
Worker/extension0.6.51 installed; fresh authenticated connection, old connection
closed, native Keychain helper unchanged, zero website commands during activation.
A fresh ordinary selected-return consumer request is pending. No human action.

U65-R4 live outcome: fresh ordinary selected-return request passed in100.55s,
exit0, no human action; UA2279 Basic183USD/person fulltrip with UA677Basic.
Connection3.698s; browser95.595s. Milestones4476/8550/37278/89187/95071ms;
67calls,ready26105/run46290/poll8104ms. This diagnostic-only change is not an
established performance improvement. Outbound unobserved. Return metadata:true,
oneSSEresponse9events,0projected rows,fares-invalid. The offending flight's known
fields have three reported differences: cabinGroupId:number, currency:undefined,
nestedProducts:undefined. Later events were not inspected after cancellation.
The public United price helper uses the currency of the first matching cash-price
component, never a default USD; the display price sums Fare/Fee/APDDIFF/Tax.
Public source:44807.f9045cfff6becd99c271.chunk.js module219955 (the earlier local
summary's attribution to main was wrong). Public Xr tests group truthiness and
optionally iterates nestedProducts. A normalization based on these observations
is under joint review; DOM remains authoritative and live parity is unverified.

## U65-R5 — normalize the observed United fare forms (agreed)

Codex and Claude explicitly align on R5 after R4 identified three differences in
the first failing live return flight. Accept cabinGroupId absent/null/string<=80
or a nonnegative safe integer<=10000000, retaining only its truthiness. Accept
absent/null nestedProducts as an empty list, with the same64item/8depth bounds for
arrays. Other kinds remain invalid. Keep hidden-flag handling unchanged.

Project absent/null currency as null and present currency as strict ISO-3. Use the
first filtered Fare/Fee/APDDIFF/Tax component's currency for comparison, matching
the site's public D9 helper. Require that primary currency to be USD; never invent
one. Later absent currencies do not independently invalidate the comparison, but
an explicitly conflicting currency does. Selected amounts still require safe
integers, and decimals/non-USD/missing-primary currency report unsupported-price.
Structural and family comparisons still run when price comparison fails.

Update diagnostic scanner and projection in lockstep and permit nullable currency
at the untrusted-observation validation boundary. Keep all other R4 bounds,
nonfatal handling and DOM authority. No observer-timing change, extra requests,
authentication behavior, production fast path or public result/cache replacement.
R4 examined only the first offending event; this correction cannot promise that
later live rows or prices will match. Record further differences honestly.

Tests cover all three accepted forms together with zero issues and successful
projection; numeric0group; null/missing nested lists; missing currency on an
irrelevant and later cash component; missing first-filtered currency; explicit
mixed/non-USD currency; decimal rejection; invalid group and nested types; existing
privacy and protocol cases. Run typecheck/builds/standard, packaged United tests,
actual-delta Claude review, install0.6.52 preserving native helper, then one fresh
ordinary consumer request. No migration. Rollback restores R4 parser/validator and
tests. This is a research normalization, not production pricing or speed acceptance.

## U65-R5a — compare the displayed operator field (agreed)

R5 passed typecheck/builds,210standard tests47skips,9affected projection tests,
both packaged browser tests(97.9s),and Claude actual-delta review. Before installing,
public-source inspection exposed an independent, provable comparison defect: the
website's FlightDetailCard binds the nonUAOperating label to operatingCarrierShort,
while our response comparison projected operatingCarrierDescription. The existing
DOM parser reads that label. The historical fixture has full United Airlines
descriptions even when no separate operating-airline label is displayed.

Codex and Claude explicitly align on R5a: derive the comparison operator from
operatingCarrierShort. Undefined/null/empty string becomes null; otherwise require
bounded text160. Reject other types. Do not retain or compare the full description.
Keep every other R5 rule and all row/segment/family/price checks. This is a public
field-mapping correction, not an inference about an account or live flight label.

Tests cover absent/null/empty Short with full Description, present Short matched
against the DOM label, a genuine differing Short, and invalid nonstring Short.
The packaged stream fixture now includes full Description but no Short, reproducing
the field distinction. Run check/builds,affected tests,packaged browser regression,
actual-delta review,then install0.6.52 preserving native helper and run one fresh
ordinary consumer. No separate R5-only live run is needed to rediscover this known
comparison defect. No migration; rollback restores only the old field projection.

U65-R5a pre-live gates passed: check/both builds,10affected observer/comparison
tests,and both packaged United browser tests114.5s; Claude actual-delta PASS.
The priorR5 standard run passed210tests47skips. Worker/extension0.6.52 installed
with fresh connection,oldclosed,nativehelperunchanged,zeroactivationwebsitecommands.
A fresh ordinary selected-return consumer request is pending; no live parity or
performance claim yet. No human step is pending.

U65-R5a live outcome: ordinary selected-return consumer exited0 in137.26s, no
human action, sameUA677Basic/UA2279Basic183USDfulltrip. Connection24.332s; browser
111.588s; milestones5929/8112/42786/104674/111170ms;66calls ready27071/run51665/
poll17726ms. BothSSEresponses match metadata and project all13outbound/10return
flightrows with zero schemaIssues, but stop at unknown-event at events28/26.
Current completeness gate leaves row/segment/family/priceflagsnull, so matching
counts alone are not parity. DOM output completed13rows7fares and10rows70fares.
R5 fare and operator corrections passed observed shape parsing; streamcompletion
and price parity remain unverified. PublicTHregistry also includes late/store
names such as maxFlights/showFlights, whose presence onwire is not yet known.
A bounded classification/partial-comparison revision is under jointdiscussion.
No runtime or humanoperation is pending; no commit/push.

## U65-R6 — classify the late event and retain partial comparison (agreed)

Codex and Claude align on R6 after R5a projected13/10rows with no shape errors but
stopped on a late unknown event. Matching counts do not establish complete or
correct normalization. The public TH registry contains25 additional UI/store names;
registry membership does not prove which, if any, arrived on the wire. Claude's
planning response overstated both points; this contract retains those uncertainties.

On unknown-event, record only its classification against those25closedpublicnames,
or outside-registry/invalid-type. Never expose an arbitrary type or payload. Keep
cancel/failure behavior; this does not permit ignoring the event. Validate the
closed field at both projected-response and diagnostic boundaries (max2deduplicated
classifications merged from2responses). Exported and serialized lists must match.

For a unique exact-metadata candidate with at least one projected flight, run the
existing row/segment/family/price comparisons even if stream completion failed.
Keep overall state incomplete unless EOF, both progress categories, farefamilies,
no schemaissues and no unknown classification all pass. A missing row or fare must
still produce false flags; zero projectedrows leaves flagsnull. Partialtrue flags
mean the projectedset matches the DOM snapshot, not a completed stream or accepted
production pricing. No responsevalues enterpublicresults/cache; DOM staysauthoritative.
No reader/retry/auth/navigation/timing/permission changes.

Tests cover each closed classification, unknown/private/nonstring tags without
leakage, full projectedsets with a late event (flags true,stateincomplete), missing
rows (false flags), zero rows (null), strictboundary rejection and genuinecomplete
parity. Packaged Basicreturn fixture adds a late known event to prove ordinaryDOM
success and diagnosticserialization while fullparityiswithheld. Runcheck/builds/
standard,packagedUnitedtests,Claudeactualreview,install0.6.53 preservingnativehelper,
then one freshordinaryconsumer. CapturewrappermustuseNode, not systemPython.
No migration; rollbackrestoresR5a. The result guides replacement design or identifies
why this stream is not a verified substitute; neither outcome alone authorizes a
production fast path. No additional human step unless the normal fallback needs it.

U65-R6 gates passed: check/both builds,212standard tests47optional skips,
both packaged United tests114.2s,actual-delta Claude reviewPASS. Installed0.6.53,
nativehelperunchanged,freshconnection,oldconnectionclosed,zeroactivationwebsite
commands. Onefreshordinaryconsumer is pending. No humanaction or liveparityclaim.

## U66-R1 — recover a remembered United account before password entry (agreed)

The R6 live request stopped before search: United opened a recognized password
form with no identifier field. The existing guard correctly refused to enter the
selected profile's password for an account remembered by the website. It returned
a contract error without attempting the available account-selection recovery.
The previous login and reuse successes remain valid, but do not prove this case.

Codex and Claude explicitly align on U66-R1. The public United main bundle defines
SwitchAccountsButton as button id switch-account-button, text Switch accounts.
The password form's onReset dispatches module556612 export yC; its default payload
is STEP_MP_NUMBER. That renders the existing MPIDEmailField identifier form. This
is public implementation evidence, not a live reset observation. The hidden
remembered username is never read, compared, retained or logged.

On a recognized United password form, before this invocation has submitted the
selected identifier, attempt select-account once. It takes no credential. Require
one visible CIAM container, the recognized same-origin password form, one enabled
visible non-submit button with that exact id/text belonging to that form, and no
error/challenge. After clicking, wait for the existing recognized identifier form
within the unchanged deadline. Only its successful selected-profile identifier
action unlocks the existing one-password path. A no-op never permits password
entry. A missing/ambiguous/disabled switch may return the recognized password
state; only an already-bound alias can then hand the page to the human. A no-op
can reach the existing bounded known-form timeout/handoff. Unknown/changed forms,
transport failures and unbound remembered-account requests remain terminal; no
general contract-error handoff or action retry is introduced. Cancellation stops.

Keep expected-account checks, genuine sign-out for another authenticated account,
secret clearing at handoff, ordinary background behavior, and all U65 research
gates. No new timeout, permission, storage schema, credential enrollment or raw
authentication diagnostic. This restores deterministic recovery; it is not a
United speed claim or proof of live password acceptance.

Verification: state-machine tests for reset then requested identifier/password,
bound-only fallback, no-op, cancellation, wrong final identity and no second click;
real browser regressions for strict control selection and the packaged remembered
other-account to selected-account transition (plus existing A/B/A and human tests).
Check, standard tests and both builds; Claude actual-delta review; install with
unchanged native helper only after all live calls end. Then a fresh subagent makes
one ordinary documented live request. Relay only an actual human-readiness event.
Missing live success remains unverified. Rollback restores the prior refusal; no
migration. README records the brief cause and observed outcome.

R6 live outcome: exit41 in59.218s before search; no stream comparison captured.
The initial session was signed out, then credential recovery stopped at the known
password guard; no password was submitted and no human page was offered.

U66-R1 pre-live verification passed: typecheck, both builds,214standard tests
with49optional browser skips, and four real-browser fixtures in75.5s covering the
strict reset control, remembered-account recovery/reuse, A/B/A switching and
existing human fallback cases. Claude actual-delta review is pending. Installed
runtime remains0.6.53 until review completes; live U66 recovery remains unverified.

U66-R1 final review PASS: the reviewer initially missed the shared finish()
timeout-to-human path, then withdrew that finding after inspecting it and the
passing no-op/bound regression. No source change was needed for that concern.
Installed0.6.54 with native Keychain helper unchanged, old connection closed, fresh
authenticated extension connection, and zero website commands during activation.
One fresh ordinary consumer search is now pending; live recovery not yet claimed.


U66-R1 live outcome (September 9): the ordinary selected-return request emitted
human-login readiness, then exited 43 / LOGIN_INCOMPLETE after 937.972 seconds,
including the 15-minute human window. The last safe state was password, username
absent, submit ready, one required input invalid, no provider error. No completed
human login, search resumption, flight comparison, or flight result was detected.
This establishes the offered fallback, not credential rejection or successful
recovery. No retry was made. Installed runtime remains 0.6.54.

Read-only public-source follow-up identified nested-flight reducer 81759 and its
14 stream dataTypes. Batch items are dispatched only to matching stream handlers;
custom UI actions follow a separate top-level Redux path. This narrows the prior
registry ambiguity but cannot identify the live late event or prove arbitrary
unknown events safe. Claude research review agrees to consume existing live
comparison fields before further parser changes. Another published soft-login
component has a switch control outside its form; whether the live page uses it
is unknown. No runtime changes follow from either observation yet.

## U68-R1a — United combined sign-in and soft-account selection (agreed)

Objective: complete the existing deterministic session/credential/human recovery
flow for both publicly implemented United login layouts. The U66 live timeout
remained on a password page; it does not identify which layout was present.
Public main bundle step map links STEP_COMBINED_SIGN_IN to Ki, STEP_PASSWORD to
Ni, both inside the CIAM inner container. Ki's remembered view hides only its
MPNumber field; its outside-form Switch accounts button reveals that field and
removes the remembered display. Ni's in-form reset reaches MPIDEmailField instead.
These are different transitions; no invented route to the email field is allowed.

Codex and Claude explicitly align on U68-R1a. Add the finite credentials state only
for United's unique editable MPNumber[autocomplete=username] and password in one
valid same-origin form inside the unique CIAM inner container and Password section.
Require the published maxlength 11, required text field, unique usable submit, and
existing challenge/error/new-password guards. Mixed, duplicate, unknown or cross-form
fields are refused. MPNumber alone is never an identifier-step contract. Delta and
the modern MPIDEmailField path retain their behavior.

Retain U66's in-form switch. Also recognize the unique enabled non-submit exact
Switch accounts button without a form owner inside the MPDisplay direct child of
the same Password section as the only visible form. It must remain inside the
unique CIAM component. Click once without credentials or hidden-username reads,
then inspect for either identifier or credentials. No unknown outside-form button,
DOM ambiguity, React-state manipulation, navigation workaround or action retry.

For credentials, one password action revalidates the form and fills both fields
from the selected profile. Password-only United still requires this invocation's
identifier submission. Before any fill, the combined username must be 8 or 11
ASCII alphanumeric characters, matching public validators 884204.gQ and fZ and
maxlength 772778.Y=11. Do not trim, truncate, guess an account number or submit a
password for a non-fitting username. Return credential-field-unusable on refusal;
use the existing secret-clearing human handoff for a bound alias, otherwise return
that precise failure. Propagate it through finite worker evidence to
CREDENTIAL_FIELD_UNUSABLE (exit 48), without changing the immutable native helper
or native result protocol. A stored email is not rejected credentials merely because
this legacy form cannot accept it. Exact protected-account verification is retained.

Implementation: account-page/flow/protocol, known-form identity observers, worker
outcome and harness error mapping, manifest 0.6.55. No storage/profile/permission
migration, new timeout or unrelated search change. This is not a latency fix.

Acceptance: direct combined login; remembered-other to selected account through
outside switch; modern separate steps; correct/incorrect final identity; repeat
reuse; bound-only human fallback; cancellation and lost/ambiguous response without
retry; strict missing/duplicate/reassigned/outside-component controls; hidden
username getter cannot be read; invalid identifiers cause zero fills or submits.
Browser fixtures mirror the published structure and exercise the packaged extension.
Run typecheck, both builds, standard tests and affected real-browser fixtures, then
Claude actual-delta review. Install together with the native helper unchanged.
Finally a fresh subagent makes one ordinary live search; report actual credential
attempt/reuse/human intervention and result separately. Fixtures are not live proof.
No live retry before a changed, verified runtime. Rollback restores 0.6.54 source
and installed worker/extension without touching saved credentials or profiles.

Critical review resolution: the combined switch does not reach the modern email
field. The proposed fallback route was withdrawn; honest field incompatibility
and bound human completion replace it. Live variant identification, actual United
password acceptance and flight-stream parity remain unverified.

U68-R1a pre-live gates pass: check, both builds,218standard tests/51optional
skips; existing human/selection/remembered browser cases and two new combined
cases. The new packaged test initially omitted a human-readiness callback; the
fixture was corrected to distinguish unbound refusal from bound human completion,
with zero additional passwords. Corrected combined suite2/2 passes in11.975s.
Claude complete actual-delta review PASS includes both harness failure mappings.
No native helper change. Installation and fresh ordinary live acceptance follow;
this is not proof of provider password acceptance or a speed improvement.

U68-R1a installed/live outcome (September9): worker/extension0.6.55 activation
verified a fresh authenticated connection and unchanged native helper. The fresh
ordinary consumer emitted human-login readiness, then exited43 after970.799s
including15minutes of human allowance. No completion, search, or stream comparison
was captured. Last safe form state was password/username absent/submit ready/one
required-invalid input/provider error none; no password-form-action event. Do not
claim credential rejection, identify the form variant from this, or call it a pass.
The consumer also flagged misleading 'Automatic login' timeout wording after human
wait; use neutral login wording in the next reviewed correction. No retry.

## U69-R1a — bound remembered-password recovery

Status: Codex and Claude explicitly aligned before implementation; live acceptance pending.

Objective: let a bound United profile recover from the publicly observed CIAM
password-only page without depending on a working Switch accounts callback.
U68's timeout did not identify its live page variant; this change is supported by
public website components, not a claim that they caused that timeout.

Scope: account-page, account-flow, account-tabs and their tests; neutral exit43
wording, extension version0.6.56. No native helper, wire/storage schema, timeout,
search parser or pricing changes. Browser sessions and credentials remain private.

Design:
- Two private isolated-world accountPage operations share one strict remembered
  target recognizer. It requires one known CIAM container and Password section,
  password form and submit control, one MPDisplay/mpNumberWrapper, exactly the
  visible label/value paragraphs, and a full8/11ASCIIalphanumeric value. The
  display is inside the form or its direct sibling in that section. Unknown
  visible fields, duplicates, masked/name/email/hidden targets fail closed.
- Probe receives only the salt. It hashes salt + NUL + visible value with SHA256,
  then rechecks identical connected elements and target before returning a private
  digest. The extension compares it to the profile proof and returns only a finite
  eligibility result to the flow. No target or proof enters public diagnostics.
- A private document-ID permit binds that successful probe to its document.
  Submit rechecks normal readiness/origin/pending navigation and the permit.
  Navigation invalidates permission; no ambiguous injection is retried.
- Guarded submission receives only salt, expected digest and selected password.
  It repeats the same strict recognizer, hash and element/target check before
  filling; repeats the guard after input events before one click. Changed targets
  or forms and hash failures do not submit. A lost reply terminates without replay.
- The flow attempts this once only for United password-only, an existing proof,
  and no identifier submitted during this invocation. It never sets
  identifierSubmitted based on this page. Nonmatches retain existing account
  selection/identifier/combined/human recovery. Matching protected account evidence
  after login remains mandatory; a displayed target is not authentication.

Implementation sequence: page guard and atomic action; private document permit and
flow hooks; fixtures and full checks/builds; Claude actual-change review; package
activation preserving native-helper identity; fresh ordinary consumer acceptance
when the user is available. Do not run another live attempt while the prior human
visibility/completion question remains unanswered.

Verification: typecheck, worker/extension builds, standard tests, and controlled
Chrome fixtures for both display placements; bound success and reuse; wrong final
account; wrong/masked/email/name/duplicate/unbound targets; no hidden field reads;
DOM changes during hashing and filling; document replacement; lost action reply;
modern/combined/A-B-A/human regressions. A fresh subagent's ordinary documented
search must independently test the installed behavior. Fixture success is not live
password acceptance or search success. The current long search time remains open.

Rationale and critique resolution: unconditionally trusting remembered state could
submit a selected profile's password against another account. Full salted proof
matching, exact DOM/document checks and final protected identity verification
preserve profile isolation. Switching first remains the fallback for nonmatches.
The probe does not receive the expected digest or password. Guarded submit needs
both to independently revalidate before mutation. No hidden account state or SDK
mutation is allowed. Hash byte parity with existing proof construction must be
verified; the page is serialized without module closure, so its short digest
implementation is independently tested against the existing binding implementation.

Risks/recovery: provider layout changes fail closed; human verification may still
be necessary. Version rollback is worker/extension only; the native helper is
immutable. Live variant, live automatic recovery, and performance remain unresolved.

U69 implementation checkpoint: candidate0.6.56 builds and typechecks. Standard
tests initially220pass/53skip; five remembered-flow tests pass, including the
actual driver under document replacement, untrusted navigation and lost replies.
Seven of eight affected browser cases passed initially; the strict guard case
exposed innerText whitespace normalization. Reading the visible leaf paragraph's
exact text now rejects that noncanonical value. Both new browser cases passed
on retest (8.874s), including packaged recovery, reuse and wrong-final-account
refusal. Review/activation/live acceptance remain pending at this checkpoint.

U69 final gate update:221standard tests pass,53optional tests skipped; final
Claude review passes including the exact-text correction and actual-driver test.
Worker/extension0.6.56 activated successfully, with the old connection closed and
a fresh authenticated connection verified. Native helper hash is unchanged and
activation sent no website commands. Live recovery/search acceptance still awaits
the user's availability confirmation; no live call is running.

## U70-R1 — build-pinned response comparison prerequisite

Status: Codex and Claude explicitly aligned before implementation. Planning only;
public results and cache remain authoritative from the independently parsed DOM.
This revision does not activate or complete the search speed improvement.

Objective/context: selected-return United searches spend most browser time opening
flight details and fare panels. The existing response observer aborts on a late
unknown stream type, so repeated live requests cannot produce complete comparison
evidence. Public frontend code for the exact build below dispatches known stream
types and ignores unknown types. Adapt the shadow observer to that contract, then
measure full response/DOM parity before proposing production response reuse.

Relevant code: browser-extension/src/united-flight-observer.ts,
united-flight-comparison.ts and united-search-flow.ts, under packages, plus their
observer/comparison/browser tests. Authentication, credentials, native helper,
profile/storage formats, the public search interface and cache policy are unchanged.

Chosen design and scope:
- Enable the candidate only for documents loading both exact United script names
  main.13abc244ae654c5d84e3.js and runtime.a70473fcd79962e34b8d.js from United's
  expected origin. Missing/changed script evidence disables candidate eligibility
  and retains strict unknown-event handling. Inspect ordinary script elements,
  not hidden application or account state; recheck the build before comparison.
- In the pinned build alone, unknown wire types are no-ops. Preserve bounded counts
  and finite classifications from the existing reviewed name registry, including
  outside-registry/invalid-type. Do not keep arbitrary unknown names or payloads.
  Known error events, malformed known payloads and invalid progress still reject.
  Existing byte/event/row/request/time limits and cancellation remain in force.
- A candidate requires EOF, both completed categories, matching route/date/leg
  metadata, one unambiguous response, and complete one-to-one correspondence with
  the fully loaded DOM summaries. No partial result can qualify as complete.
- Extract one pure strict normalizer for candidate details/fares and comparison;
  do not create divergent price implementations. Initial eligibility is one-adult
  cash roundtrip with all rows nonstop. Explicitly inspect raw stopInfos before
  projection: absent, null or empty is acceptable; nonempty or invalid shape is
  ineligible. Retain a finite reason so dropped fields cannot masquerade as proof.
- Known product/cabin groups, positive integer USD cash and the traced ordinary
  Fare/Fee/APDDIFF/Tax components are required. Unsupported miles, credit,
  price-difference, money-and-miles, unknown product/group or other pricing
  features make the candidate ineligible, with finite reasons. Empty prices are
  unavailable, not a zero fare; unavailable products remain ineligible until
  supported. The old allowlisted fixture does not prove raw fields were absent.
- Compare normalized details and fares against independently captured DOM data for
  both outbound and return. Keep bounded eligible/ineligible counts and reasons.
  Public prices, output and cache continue to come entirely from current DOM
  parsing regardless of shadow matches. There is no automatic trust learning,
  persistent parity flag, user-selected experimental flag or additional fetch.

Sequence/verification: persist this spec; adapt observer and pure normalizer;
cover build changes/missing pins, ignored versus known-error events, limits/EOF,
ambiguous/partial/wrong-leg data, unsupported features, sold-out and mixed currency,
then parity and packaged search regressions. Run npm run check, both extension and
credential-worker builds, npm test and affected FLIGHT_BROWSER_TEST=1 fixtures.
Obtain Claude's actual-change review before installation. Preserve native helper
identity. Never update installed runtime while an airline request is pending.
A fresh subagent must use one ordinary documented search once the human is
available. Live full comparison is a prerequisite, not proof of a speed gain.

Later activation is separate: after live parity, jointly agree the bounded reuse
path with existing DOM row keys/checkpoints, native outbound/Basic selection,
per-phase DOM fallback and final account verification. Require a fresh ordinary
consumer result and measured speed improvement before calling that path complete.

Alternatives/critique resolution: leaving the current observer unchanged cannot
collect complete evidence, so Claude withdrew that proposal. Ignoring unknowns
without a build pin would extrapolate beyond the reviewed dispatcher and is
rejected. More DOM readiness tuning previously moved time between phases without
reducing browser time. No wake page, daemon or alternate browser mechanism is
included. Raw missing stopInfos must be checked explicitly, not inferred from an
already allowlisted fixture. Finite classification may identify a known type;
an outside-registry classification cannot identify its original name.

Risks/recovery/unresolved: frontend build changes disable this candidate and leave
DOM retrieval available. Unknown schema/pricing fails closed for the candidate.
The candidate cannot authorize account access or alter public results. Live
complete parity, actual speed gain, automatic recovery and multi-account live
acceptance remain independent unfinished criteria. Rollback is worker/extension
only; no native helper or credential migration is required.

U70 accompanying progress correction: the existing thirty-second CLI timer can
fire before a later human-login fallback. Its text must only say the request is
still running; it must not claim no human action is needed. This is a wording fix,
with no authentication, timeout or recovery behavior change.

U70 fare-coverage clarification: candidate eligibility also requires independent
DOM fares for the requested output scope: every row for initial outbound/return,
or exactly the requested outbound when loading return choices. Zero compared
fares, a missing/ambiguous selected flight, or missing required fare rows cannot
qualify. Partial diagnostic price flags alone never establish this coverage.

U70 implementation checkpoint: source candidate0.6.57 and both packages build;
typecheck and226standard tests pass (53optional tests skipped). Sixteen focused
observer/candidate tests cover pinned completion, unsupported features, projection
privacy and required fare coverage. The isolated packaged-browser run passed both
cases including pinned/unpinned streams and a deliberate response price mismatch
that left public DOM fares unchanged. Claude's full implementation and final-delta
reviews pass. Final worktree packaged-browser rerun and activation pending.

Latest U69 ordinary consumer acceptance ended LOGIN_INCOMPLETE after16m16s,
including the human allowance. It remained at password/username-absent/submit-ready,
with one required field invalid and no provider error. No password action or flight
retrieval was recorded; the evidence does not establish credential rejection or
the live remembered-page variant. No new live request is running. Human completion
and whether the page appeared are unconfirmed; do not reopen blindly.

U70 activation checkpoint: final worktree packaged-browser rerun passed both cases
(136.302s). Worker/extension0.6.57 installed and fresh authenticated connection
verified; old connection closed, native helper unchanged, no website commands.
Response-based public retrieval remains disabled; live full parity is unverified.

## U71-R1a — dormant response capture with page fallback

Status: Codex and Claude explicitly aligned before implementation. Production
policy remains false. U70 live full parity is still missing; this revision prepares
the actual faster capture path but does not authorize its activation or establish
live acceptance. User login completion remains unconfirmed; no live call is active.

Objective/context: replace the expensive per-flight detail and fare-panel loop
when the website's existing response supplies a complete supported result. U70's
normalizer and build-pinned observer supply the foundation. Preserve deterministic
source/profile authentication, final account verification, concise output and all
existing local filtering/cache semantics. No credentials or account data enter
flight observations. No public option, protocol change, environment switch,
alternate installation, new browser mechanism or additional endpoint request.

Relevant code: packages/browser-extension/src/united-flight-observer.ts,
united-flight-comparison.ts, united-flight-candidate.ts, account-tabs.ts and
united-search-flow.ts, plus existing observer/execution/browser fixtures.

Design:
- Extract one shared observation validator, phase selector and completeness
  predicate. Both independent comparison and response capture use the same
  request/response limits, unique matching metadata, EOF, valid schema, both
  completion categories and known/ignored-event rules. Fast capture additionally
  requires the exact reviewed build and every row eligible under U70's strict
  nonstop, supported-product and ordinary USD cash normalization rules.
- Add snapshot as a third action to the existing observer. It returns a copy of
  the bounded projected observation without setting closed flags, cancelling a
  reader or changing the pending response. Keep destructive final read unchanged.
  AccountTab snapshots remain bound to the same document and use its bounded
  execution wrapper. Navigation, rejection or missing observations yield no
  candidate, never permission to adopt another document or another search.
- Fetch normal fully loaded DOM summaries first, retaining all existing route,
  dates, passenger vector, money/locale, round-trip-price banner and count guards.
  Try snapshots for at most one second total (each injection uses the remaining
  budget) within the unchanged120-second search allowance. If no eligible complete
  candidate is available, use the original DOM capture for the whole phase.
- Match each normalized response row one-to-one to DOM summaries. Reconstruct the
  existing eight-element key: origin, destination, departure time, arrival time,
  arrival date, duration, stop count, original DOM flight-aria text. Fields0–6 must
  equal both the normalized response and row fields. The last text must identify
  exactly one flight through the observed Flight Number/aircraft format, matching
  the response flight number. Nonstop-only is essential to this proof. Require
  known fare products to match the displayed cabin groups. Empty/changed key text,
  duplicate rows, count/route/time/flight/cabin mismatch or any unsupported detail
  causes whole-phase DOM fallback. Retain the DOM key for native selection; never
  construct selection tokens from response IDs.
- An eligible phase uses normalized details/fares instead of opening those panels.
  Keep the existing final row checkpoint. For a selected outbound, retain the
  existing native fare panel, Basic acknowledgement and selection exactly once.
  Do not select a return or book anything. Keep final protected account identity
  verification and existing timeout/cancellation behavior before returning data.
- A response-captured phase must omit responseComparison: its details and fares
  are not independently read from the DOM. Never compare response-derived data
  to itself and label it parity. Finalize that phase's observer with the existing
  destructive read. A fallback phase retains genuine independent DOM comparison.
- Add a private false-default policy to extension-side performUnitedSearch. The
  ordinary worker supplies no override and remains on DOM capture. Internal tests
  may invoke the same compiled function with true. No policy crosses the harness
  wire. Activation is a later explicit reviewed code change, after live U70 full
  parity; then require fresh ordinary consumer speed and result acceptance.

Implementation/verification: shared validation/selector; non-destructive snapshot
and document/timeout tests; key/cabin candidate matcher; capture-loop integration;
internal true-policy regression tests and actual-browser fixtures using the same
compiled flow with synthetic pages. Prove eligible output equals independent DOM
capture for initial and selected-return cases while eliminating per-row panels;
prove unknown/unfinished/mismatched data falls back, snapshot does not consume the
fallback stream, native selections are not replayed, no circular parity appears,
and final account mismatch withholds results. Run typecheck, both builds, standard
tests and affected browser fixtures; obtain Claude actual-change review. Packaged
ordinary default-path regression remains mandatory. Fixture/internal-policy success
is not public E2E, live price parity or a demonstrated live speed improvement.

Rationale/critique resolution: retain website query/summary checkpoints and original
DOM fallback instead of trusting an unqualified endpoint. Reuse selectors and
normalization so completeness cannot drift between research and runtime. Claude
identified circular comparison as a material error in the initial sketch; omitting
responseComparison for elided phases resolves it. The internal policy belongs in
the extension capture function, not the harness source adapter, which would need
a wire option. Both providers aligned on this exact revised contract.

Risks/recovery: unseen builds or unsupported fare features preserve slower DOM
capture. Snapshot waiting adds at most one second only when the private policy is
true. Authentication, long initial extension connection, live account switching,
actual password recovery and live performance remain separate open requirements.
Rollback disables the private policy/removes the unused capture path; no native
helper, credential, profile or cache migration is involved.

U71-R1a clarification (Codex and Claude aligned before the guard change): a complete
matching response is insufficient while a sibling observation is unfinished or
failed. The candidate matcher additionally requires every observed response to be
complete. This applies to snapshots and finalization: destructive read changing a
pending sibling to incomplete must not make it acceptable. Otherwise the second
response could still replace fares after unchanged row summaries. Completed
nonmatching siblings keep the existing selection behavior. The shared U70 selector,
shadow comparison, deadline and ordinary false-default path remain unchanged.
Regression coverage pairs an eligible match with null-metadata pending, incomplete
and failed siblings and checks that none can supply a fast result.

U71-R1a source checkpoint: implementation and final clarification passed typecheck,
both builds and230standard tests (54optional browser skips). Three combined Chrome
cases passed: ordinary packaged search, its page guards and the internal true-policy
flow. The internal flow passed again after the final sibling guard. It exercises
same-result initial/return capture, removal of per-row panels, one native outbound
selection, whole/mixed phase fallback and wrong-account withholding. The sibling
regression failed before the guard and passes after it. Claude reviewed the actual
uncommitted U71 delta and final guard with scoped PASS; no remaining code finding.
Installed U70 is unchanged. Live comparison, activation, measured speed and a fresh
ordinary consumer remain outstanding; this checkpoint does not declare them done.

### U72-R1a — early hard filters and safe reuse of narrowed captures

Status: jointly aligned by Codex and Claude before implementation. Objective:
reduce ordinary United DOM search latency by skipping detail/fare panels for
flights that provably cannot meet existing hard filters, while retaining the
user's one-week cache and smart subset reuse. No authentication changes, new CLI
flags, booking, all-pairs round-trip search, browser variants or credential migration.
Delta and Alaska retain full retrieval. U71 response capture remains false-default.

Relevant code: harness `cache.ts`, `core.ts`, `filters.ts`, `types.ts`, source registry
and United adapter/normalizer; extension United protocol/flow and account capability
list. A shared pure capture-scope module owns canonicalization, serialization,
validation, predicates and containment. Input filters retain current comparisons
and inclusive minute windows. The canonical scope contains up to two sorted,
nonoverlapping linear minute intervals per window, nonnegative integer stop range
(null upper bound means unbounded), allowed Saver/Main/First tiers, and a maximum
duration. Full dimensions are omitted. Empty-by-filter constraints remain explicit.
Every consumer uses the same canonical scope and serializer; noncanonical or
unknown fields are invalid. Compare/window semantics and United product-to-tier
mapping are shared with final local filtering/normalization.

Optional scope passes through SourceAdapter.search and its existing recovery
closure. United sends it as captureFilters and requires an exact scope echo in
captured data. Absent scope means full capture; missing/changed echo is an error,
never a broad-cache claim. The existing hello capability changes United search v2
to v3 so an old worker produces reload-required before accepting new requests.
Connection identity/profiles/native helper stay fixed; activate the packaged
extension and replaceable signed worker together after checks and review.

Read/validate all row summaries, query/locale/currency/date/passenger/count guards
before pruning. Apply phase departure/arrival/stops/duration before detail reads.
Open a cabin group if any known product in it matches the allowed tier set; trim
its fares afterward. Unknown data retains existing refusal behavior. Price,
currency, airline, connection, sorting and limit remain post-capture. A preference
such as "ideally" is not a hard tool filter. Final applyFilters remains authoritative
but cannot repair false pruning, so early predicates require equivalence tests.

For explicit outbound selection, retain verified details and at least its exact
requested fare group, regardless of output cabin constraints. If its outbound leg
fails a hard constraint, return an empty return capture with that valid
selectedOutbound; skip native selection and return loading. Otherwise preserve
Basic acknowledgement and one native outbound selection, then prune return rows.
Do not apply return windows to initial outbound-only capture. Both phases permit
options[] only with present nonempty validated scope; return phase still requires
a valid selectedOutbound. Entire original summary lists are checked again, including
excluded rows. Final protected account verification runs before even empty results.
No failed or incomplete capture is cached. Filtered DOM phases omit full-response
comparison; no-filter U70 comparison stays unchanged. U71's internal true path can
match the complete response/summary set then apply the same constraints.

Cache v5 records actual capture scope, source/profile/account provenance and base
query/selected outbound/fare. Full files use the base key; scoped files add a scope
hash and never overwrite full snapshots. Select the freshest qualifying snapshot
within a week: full coverage or a superset of every required dimension. Window
containment includes wraparound/equal-minute cases, stops use integer ranges, tiers
finite sets and duration an upper bound. Narrower/incomparable captures cannot
satisfy broader requests. Postfilters/sort/limit do not constrain recorded scope.
Validate scope, filename and envelope together. Old v4 entries safely miss. Forced
refresh bypasses cache; a failed refresh cannot silently return old results.

Verification: canonical scope/containment tests including all1440minutes and finite
stop/tier/duration boundaries; broad/narrow/incomparable scope caches, fresh/expired,
zero matches, source/profile/selection isolation and failed refresh. Protocol tests
cover malformed/missing echoes and constrained-only empty results. Packaged ordinary
CLI browser tasks compare full capture+local filters with early capture, count fewer
panels, verify selected-outbound failure skips returns, one selection when eligible,
whole-list changes/unknown data/account checks and cache behavior. Run check, both
builds, standard and affected browser tests; Claude reviews actual changes. Fresh
ordinary subagent live retrieval and latency acceptance remain required and distinct
from synthetic regressions. Preserve installed runtime during any live request.

Critique resolution: Claude withdrew an incorrect null-selected concern because
empty return results retain a valid selectedOutbound, and agreed that ignoring
outbound constraints would change existing filtering semantics. Cache deferral was
rejected because it would remove caching from normal windowed searches; narrowed
captures also serve stricter later scopes, not only exact repeats. Existing exact
request validators cannot ignore new fields, so the established capability handshake
handles compatibility instead of assuming a missing echo means full data. Both
providers explicitly align on U72-R1a with these integrity conditions. Risks are false
pruning/false cache hits; tests and strict scope/guard checks address them. Recovery
is disabling early capture and safely missing v5 scoped data; no auth-state rollback.

U72 implementation checkpoint: shared scope/protocol/cache and early pruning are
in source. Typecheck and both builds pass;239standard tests pass (54optional skips),
six focused scope/cache/echo cases pass, and both ordinary packaged browser cases
pass. The private U71 browser regression also passes. A narrow time-and-Saver
fixture retains identical choices with one detail and one fare panel instead of
three details and nine fare panels. Selected-outbound hard rejection skips returns;
whole-list changes and final wrong accounts still withhold output. Initial
constraints are echoed without return windows; auth recovery retains the scope.
Claude actual-code review passed with no required fixes. Extension and replaceable
worker0.6.58 were installed, and the new capability handshake reconnected after
packaged reload. The native Keychain helper stayed unchanged; activation sent no
website commands. No live improvement or fresh-subagent retrieval acceptance is
claimed. Live sign-in completion remains unconfirmed, so no duplicate login was
opened. Main stayed clean; no commit or push was performed.

U72 instruction correction: the flight skill must describe early United hard
filters, preserve preferences as preferences, and state that scoped cache entries
only cover compatible narrower requests. This updates stale full-capture wording
to match U72-R1a without changing tool behavior. Validate skill metadata and inspect
the edited instructions against the implemented scope and existing public flags.

U72 live revalidation: the ordinary auth-check command on installed0.6.58
completed with signed-out/password evidence, without credentials or human fallback.
This confirms the live acceptance prerequisite is still missing; it is not a
retrieval or latency pass. Another human-waiting search is deferred until current
availability is known. The corrected skill passed its metadata validator through uv.

## Shared credential/session setup — S3-R1b

Status: jointly aligned by Codex and Claude before implementation. Extends S2-R2a's
Alaska setup to Delta/United through their implemented account adapters. Does not
claim complete live retrieval or password acceptance.

Objective: one public `auth setup --source SOURCE --profile NAME` ensures stored
credentials and a verified account session for Alaska, Delta or United. Reuse the
existing native Keychain dialog and adapter session → credential recovery → human
fallback flow. No new UI, native helper rebuild, login state machine, hotel
accessor or browser mechanism. Never silently change an alias/account binding.

Design and sequence:
1. Resolve supported source before creating a profile or touching Keychain.
   Create/reuse the source/profile with existing migration/binding protections.
2. Read adapter `cacheProvenance` before enrollment as a local prerequisite check.
   Missing/invalid extension connection or invalid binding throws and stops setup.
   Undefined means unbound and permits first enrollment; missing binding is normal.
3. Check enrollment; run existing native enrollment only if missing. Call adapter
   `login` with interactive:false and allowEnrollment:false. Do not hold an outer
   profile lock: enrollment and login own their locks sequentially.
4. Require valid provider-specific provenance after successful live login. Login's
   independent account check supplies live verification; a binding alone does not.
   Do not compare pre/post hashes: same-account Alaska renewal changes its browser
   directory/timestamp while preserving account identity.
5. Accumulate recovery evidence across callbacks. Human readiness callbacks record
   handoff AND forward a supplied/default actionable instruction. Successful method
   precedence: handoff/manual-login-completed → manual-login; password-submitted →
   password-login; password-form-action → credential-recovery; otherwise reuse.
   Describe manual as verification after browser login/verification, submission as
   observed submission plus independent verification, and credential recovery as
   an attempt plus independent verification. Never infer password acceptance from
   successful login or transmission from a form action. Failure makes no success claim.

Relevant code: flight-harness auth-setup.ts/cli.ts, registry, extension-session.ts,
account/extension binding readers, credential helper. Keep dependency seams internal
and add no credential/path flags. Update CLI help, skill and brief README.

Critiques resolved: the Alaska binding reader cannot validate extension profiles;
use the adapter seam. Missing binding differs from missing connection. Full hash
comparison rejects legitimate renewals. Form actions cannot be labeled reuse or
password acceptance. Intercepting callbacks must not silence human instructions.
Retain existing password-login value and prefer manual reporting after handoff.
Both providers explicitly align on S3-R1b; no unresolved design issue.

Acceptance: all-source/profile routing; unknown source refuses before side effects;
prerequisites before enrollment; undefined initial proof allowed; enroll only missing
credentials; cancellation prevents login; no rebinding; failed login or absent/invalid
final proof refuses; additive method evidence and callback forwarding. Packaged
synthetic browser tests exercise ordinary CLI setup through extension session and
separate account recheck, clearly distinguishing mocked credentials from Keychain.
Fresh subagent ordinary live Delta setup must verify the real enrolled profile;
United live acceptance awaits actual availability. Run npm run check, npm test,
both package builds and affected FLIGHT_BROWSER_TEST=1 browser tests, then Claude
actual-code review. Fixtures do not satisfy live E2E.

This harness-only change needs no native helper/extension update. Rollback changes
orchestration/docs and never deletes credentials/private sessions. Delta fare
loading and United live recovery/latency remain separate open acceptance items.

S3-R1b implementation checkpoint: setup/CLI/help/instructions updated; typecheck,
both builds and 245 standard tests pass (54 optional skips). The packaged ordinary
Delta setup browser test passed, including reuse, recovery and independent account
recheck (73 seconds across its multiple fixture operations). These fixtures use
synthetic credentials, not Keychain. Skill validation passes. Claude actual-code review passed without required fixes.
A fresh consumer ordinary live Delta setup passed on its first call in41.19seconds: credentials already stored, session reused and account verified, no
human step. This setup invocation did not exercise password submission/acceptance.
United live setup remains pending; this does not close broader retrieval, latency
or live multi-account acceptance. No native helper/extension
installation changed. A separate fresh Delta search recovered and reopened a
verified session, then failed fare-panel-skeleton after 202 seconds total; this is
retrieval failure, not evidence that another login is required.

S3-R1b review closure: Claude confirmed the unchanged code, passing checks and
fresh Delta reuse acceptance. The setup implementation and Delta reuse path are
verified. The new extension recovery/form-action reporting is verified only by
unit/browser fixtures; live setup exercised reuse alone. United live setup remains
unverified. No commit, push or native helper update is part of this increment.

## Delta fare-panel diagnosis — D36-R1a

Status: Codex and Claude jointly aligned before implementation. Objective: obtain
the missing evidence for the live fare-panel-skeleton failure without changing
search behavior. Latest ordinary Delta search recovered/verified the account,
resumed search and failed on a visible loader; no results or human step.

Public Delta8.0.31 code places one drawer beside the cells in a row. Opening sets
drawerData:null; completion fills it only for the same selected fare index.
Skeleton outside a fare cell is normal. Hidden visibility is not evidence that
rendering stalled. These corrections supersede the initial hypotheses; cell-scope
filtering or making a tab visible is not an evidence-backed fix.

Scope/design:
- Add a page-local snapshot with counts of visible skeletons/cards/matching-family
  cards, total/visible drawer lists and direct list items. Cap each count at32;
  truncated records any cap. Include visibility and document-ready enums.
  No raw text, selectors, IDs, URLs, credentials, bodies or storage.
- open-fares keeps its exact click logic but returns fareOpen: disposition clicked,
  skipped-loading or skipped-ready plus the snapshot taken BEFORE any click.
  The flow must retain this field instead of discarding it in act().
- A read-fares waiting result for fare-panel-* carries its finite snapshot. Retain
  only the latest snapshot and the matching row/cabin's initial open data.
- On terminal fare-panel-* errors only, return a validated diagnostic containing
  phase, row index0–49/count1–50, cabin enum, initial open data, last snapshot,
  poll attempts0–10000 and elapsed milliseconds0–300000 for that failing fare read.
  Measure time outside the page, including ready/run/waits; never use hidden-page
  timers as a clock. Counts/time are bounded diagnostics, not result completeness.
- Extend strict page/result validators and tmp diagnostic writer; reject private
  extras, malformed bounds and diagnostics attached to unrelated errors/success.
  Public error text, current20second fare deadline,120second browser operation
  allowance, no-repeat clicks, full query/fare/account checks stay unchanged.
- Delta DOM capability is currently delta-flight-search-v2; bump to v3 and retain
  the distinct legacy delta-flight-search-v1 API capability. Require changed
  worker/extension versions together, reject old capability before website work.
  Install/activate only after checks/review; preserve native helper/signature.

Relevant code: browser-extension delta-dom-search-{page,flow,protocol}.ts and
account-protocol.ts; flight-harness source adapter/diagnostics and their tests.
Reuse the existing safe currency-diagnostic pattern. No new authentication,
network observer, direct fare extractor, UI or separate diagnostic command.

Acceptance: normal click then stalled loader stays failure46 with clicked
disposition; pre-existing loader yields skipped-loading and no click; ready
correct-family panel yields skipped-ready. Assert finite snapshots/caps, latest
read scope, unknown/private fields refused, source error log propagation, and old
capability rejection before commands. Preserve packaged ordinary search/account/
query/fare regressions. Run typecheck, both builds, standard suite and affected
FLIGHT_BROWSER_TEST=1 browser regressions; Claude reviews actual diff. Then one
fresh subagent ordinary live search records the real signature. Fixture failures
validate diagnostics, not successful live retrieval.

Limits/next decision: clicked versus suppressed distinguishes whether this tool
initiated the panel. Neither visibility nor counts distinguish pending provider
response from unfinished rendering. If clicked-but-stalled is observed, investigate
that cause next using new evidence; do not call this diagnostic a search fix.
Rollback removes only added metadata/version handshake, never saved user state.
Both providers align D36-R1a, with no unresolved design disagreement; exact source
version correction and failing-read time scope are included above.

D36 verification: typecheck, both builds and247standard tests pass (54browser
cases opt-in). Focused page guards/drawer diagnostic tests pass. The multi-request
ordinary browser fixture passed after increasing only its aggregate allowance
from220to300seconds; individual product deadlines remain20/120seconds. Claude's
actual-code review passed. Version0.6.59 activated with a fresh authenticated
extension connection and unchanged native Keychain helper. One fresh ordinary
Delta request completed live in119.886seconds without human login. It returned an
empty filtered list; the same cached capture without the operating-airline filter
returned two options. The loader failure did not recur: no live failure signature,
no evidence this diagnostic repaired retrieval. Further fare diagnosis waits for
a real recurrence; speed remains unresolved.

## Operating-airline filter capability — F1-R1

Status: Codex and Claude explicitly aligned before implementation. The live D36
consumer exposed a false-empty: --airlines DL excluded every Delta option, while
the same capture without that filter returned two. filters.ts requires an
operatingCarrier code. The shared airport-local normalizer for Delta/United emits
marketingAirline and optional operatingAirline text, never that code. Marketing
and operating carriers are distinct; do not substitute or infer codes from names.

Expected behavior: a nonempty operating-airline filter on Delta or United returns
OPERATING_AIRLINE_FILTER_UNAVAILABLE (unused exit49), with an allowlisted public
explanation that the source cannot verify the restriction. Refuse before profile,
cache, authentication or retrieval, including forced refresh and cached requests.
Do not remove a required constraint. Other filters pass unchanged; Alaska retains
its existing operating-carrier filtering and existing coverage limits.

Implementation: optional SourceAdapter.validateFilters in providers/registry.ts;
core.ts calls it after query validation and before store.require. Share the narrow
refusal between Delta/United. Extend errors.ts, CLI help and flight skill. No
normalizer, browser, credentials, protocol or cache-format change; no new airline
mapping or marketing-carrier flag. README briefly records the discovered failure.

Acceptance: both sources and refresh modes refuse without profile/provenance/
login/search calls; positive stops/windows/cabin checks are not refused. Ordinary
CLI emits the specific concise error and private log path, never a false empty
list. Preserve Alaska filter tests. Run typecheck and standard tests; Claude
reviews actual changes. A fresh subagent uses the documented ordinary tool on the
real recent Delta capture and receives matching options; this tests local filter
usability/cache behavior, not a new live browser or password submission. Also
exercise the ordinary unsupported-filter error without provider work.

Alternatives: silently omitting a restriction or treating marketing as operating
would misrepresent matches. A verified operating-code capture or distinct marketing
filter is future work. Rollback restores previous code only, never browser state;
that would also restore the known false-empty bug. No unresolved design blocker.

F1 verification: typecheck and250standard tests pass (54optional browser skips);
Alaska's positive operating-carrier assertion passes. Claude actual-code review
passed without blocking findings. Ordinary Delta/United unsupported-filter calls
each returned49 with the specific explanation and private log path. A fresh
subagent using the documented ordinary Delta tool returned two real matching
cached options in1.363seconds, exit0, with correct freshness and starting-price
meaning. No browser or credential code changed; D36 browser results remain the
relevant prior coverage. This closes the local filter repair/usability increment,
not live speed, current United login or multi-account verification.


## September 9 acceptance checkpoint — A74

A fresh consumer used the documented skill and one ordinary forced-refresh Alaska
search: SEA–SFO November 9–11, 2026, one adult, nonstop, outbound 17:01–23:59,
price order, limit three. The current tool returned three matching options in
27.83 seconds, exit 0, with no human intervention or preflight authentication.
It preserved the starting-round-trip, unselected-return and unknown-currency
caveats. This is a live regression pass, not proof of credential submission.

A separate current United auth diagnostic again observed the signed-out password
page. It made no credential submission and opened no human flow. The earlier two
ordinary requests timed out waiting for human completion at that stage. The
availability question remains unanswered; further live United early-filter and
password-recovery acceptance is pending. Only one local alias per source is
configured, so a second real account for same-source switching is not available.

Public Alaska results code served on September 9 contains USD formatting and a
currency-converter purchase disclosure. Its active whole-trip disclosure omits
currency, and the exact code used by this authenticated search was not established.
Keep unknown currency rather than infer it from locale, a dollar symbol, public
marketing material or an unrelated UI component. No currency behavior changed.

### Account availability clarification

The user confirmed on September 9 that no second account is available for now.
Live same-source account-switching acceptance is deferred; fixture coverage remains
separate evidence and is not a live pass. Continue the available single-profile
work with lifeng_wei. Revisit live switching when another account becomes available.
This does not resolve the separate United login-completion requirement.

## D37-R1 — shared early filtering for Delta secondary capture

Status: implemented, reviewed and installed; controlled correctness and one fresh
live retrieval passed. Repeated live reliability and a speed improvement remain
unverified after the same-input follow-up failed query validation. Codex and Claude
explicitly aligned before implementation, including C1–C6 below. The user clarified
that every accessor should apply hard requirements as soon as sufficient summary
data exists, before fetching details or fare panels. Before this change Delta
dropped the shared capture scope and opened all panels; a prior fresh capture took
about 120 seconds. United already used shared early predicates. Alaska receives
bulk results without per-row panel opens.

### Behavior and boundaries

Keep source-specific parsing and native selection. Reuse `capture-scope.ts` for
canonical minute windows, stops, duration and cabin tiers, and the existing v5
account-bound cache. No new CLI flag: supplied hard constraints apply early by
default. Missing criteria impose no restrictions. Soft preferences are not hard
filters. Price, currency, operating airline, connections, sort and limit remain
post-capture where summaries do not provide sufficient proof; the existing explicit
refusal for unsupported Delta/United operating-airline restrictions is unchanged.
Never use an unknown field as proof that a flight fails a requirement.

Thread capture scope through registry → `searchDeltaDom` → extension request and
capture → normalizer → cache. Extract `effectiveCaptureScope` shared with United:
validate and clone the scope, removing return windows for initial outbound searches
only. Echo the exact effective scope and reject missing/changed scope before
normalization/cache. Preserve it in `SearchResult`; otherwise narrowed data could
poison the unfiltered cache. Retain v5 superset coverage, separate full/narrow
snapshots, one-week freshness, forced-refresh behavior and account provenance.

After validating the complete Delta summary list, query/count/currency and known
products, apply shared time/stops/duration predicates before secondary detail or
fare reads. Keep the complete original list for final equality checks, including
excluded rows. Preserve final protected-account verification even when every row
is excluded. Parsing failures remain failures; empty options are accepted only
with a present valid nonempty capture scope. Return captures still require a valid
selected outbound. No timeout, parser, response-proof or authentication relaxation.

Centralize Delta product→tier mapping for both capture and normalization. Main
Basic is Saver; Main Classic/Extra and every Comfort product are Main; every First
product is First. An outbound cell opens a family containing Basic/Classic/Extra,
so skip that family only if none of its products can match. In particular BMAIN
must not be skipped for Main-only filters. A return cell represents one exact
product and may be skipped by that product's tier. Filter captured fare products
using the same mapping after each retained family read.

For explicit outbound selection, find exactly one matching complete flight-number
sequence across the whole summary list before pruning. Read only that candidate's
details and exact requested fare family; confirm details flight numbers agree with
the summary before native selection. Keep the requested available fare as control
data regardless of the output cabin filter. If its outbound leg fails a hard
constraint, return scoped-empty with that valid selected outbound and skip native
selection and return loading. Otherwise retain Basic acknowledgement and the single
native selection, then apply early filters to returns. No booking is performed.

### Relevant code and sequence

1. Shared scope helper; Delta product/family helpers and strict scoped protocol.
2. Delta adapter forwarding/echo/normalization; reuse helper in United unchanged.
3. Delta orchestration prunes before secondary reads while retaining all guards.
4. Delta DOM capability advances v3→v4 and extension version to 0.6.60. Legacy
   Delta response-v1 and United-v3 stay unchanged. Existing handshake rejects old
   installations before commands; no silent fallback to incompatible data.
5. Update README principles and the existing flight skill; verify tests and actual
   code review, then activate the matching extension/worker with the unchanged
   native Keychain helper and packaged background reload.
6. Fresh subagent makes an ordinary live forced-refresh Delta search and reports
   flights, elapsed time, human involvement and errors. No manual parser actions
   or authentication preflight by the consumer.

### Acceptance and verification

Run `npm run check`, both browser-extension/credential-worker builds, `npm test`
and affected opt-in browser fixtures. Verify shared scope validation, cloning and
initial return-window stripping; retain United's exact scope behavior. Delta tests
cover protocol/echo and constrained empties, normalization scope preservation,
capability refusal, two-minute and wraparound windows, stop/duration/cabin bounds,
full-plus-local versus early result equivalence, and fewer detail/fare opens.
Verify broad requests cannot reuse only narrow data, narrower requests can reuse
covering data, failed refresh cannot return stale results, scope survives recovery,
selected-outbound hard rejection skips returns, and excluded-row changes, unknown
summaries or wrong accounts still withhold output. Keep existing full-capture
browser regression as a deliberate fallback comparison; use a separate focused
ordinary-tool test with real scope forwarding.

Live acceptance task: Delta/lifeng_wei, one adult, SEA–SFO November 9–11, 2026,
nonstop, outbound strictly after 17:00, up to three cheap options, forced refresh.
Compare elapsed time with the earlier 119.886-second run of the same criteria;
this is a historical comparison, not a controlled guarantee. A cache hit or fixture
is not live retrieval/speed acceptance. Report unresolved login/loading failures
honestly and investigate their emitted diagnostics within the ordinary tool flow.

### Decisions, risks and recovery

Claude's C1–C6 clarify family enumeration, normalized scope preservation, exact echo
and guarded empties, whole-list/account checkpoints, unchanged United semantics
and equivalence coverage. Codex accepts all six on D37-R1. Scope loss and false
pruning are the principal risks; tests cover both. If activation fails, retain the
previous installation; do not change the signed native helper or credentials.
Disabling Delta early scope safely returns to full capture and broad cache data.
No additional browser mechanism or new response-price path is needed. Existing
United login and deferred real multi-account acceptance are separate open items.


### D37-R1 verification checkpoint — September 9, 2026

- Typecheck and both extension/worker builds pass. Standard suite: 254 passed,
  55 optional browser skips; affected browser suite: four passed, zero skipped.
  Focused scope/echo/equivalence cases also passed. Skill validation passed using
  uv with PyYAML; its first attempt lacked that validation dependency.
- The ordinary synthetic two-minute/Saver request matched full capture plus local
  filtering with one detail read and one fare opening versus three and nine.
  Broader/narrower cache coverage, exact scope echo, minute/wraparound boundaries,
  selected Basic control with Main-only return output, scoped-empty final account,
  excluded-row changes, unknown summaries and recovery scope all passed.
- Claude's actual-code review found no blocking issue; Codex reviewed the actual
  changes and accepted that disposition. No product code changed afterward.
  The guarded worker/extension update activated 0.6.60 with a fresh authenticated
  extension connection, zero website commands and an unchanged native helper.
- Fresh consumer: one ordinary Delta/lifeng_wei forced-refresh request, one adult,
  SEA–SFO November 9–11, nonstop, outbound strictly after 17:00. Exit 0 in
  205.857 seconds; two matching initial candidates: DL2635 from USD97 and DL3991
  from USD127 per-person round trip. Capture 2026-09-10T01:31:06.391Z. No human
  intervention, auth preflight or manual browser actions. The safe recovery outcome
  recorded password-form-action, account verification and authentication from
  01:28:52.510Z to 01:29:32.975Z, about 40.5 seconds within that request. It does
  not establish why recovery was needed or the exact remaining phase costs.
- The same consumer then repeated the identical ordinary forced-refresh request
  once. Exit 12 in 68.522 seconds, no options or human intervention. The emitted
  diagnostic records UNEXPECTED_RESPONSE / delta-dom-search-query-mismatch at
  2026-09-10T01:33:45.538Z. No further retry occurred. The page parser has several
  query checks; this diagnostic does not isolate which assertion failed. They were
  not changed by D37, but this alone does not prove the failure is unrelated.
- First fresh retrieval is accepted; stable repeat operation and a live speedup
  are not. The recovery-inclusive sample is not a controlled comparison with the
  historical 119.886-second sample. Keep this failure visible in the current
  handoff; do not relax query/account checks or invent a diagnosis from timing.
  No commit, push, credential changes or main-checkout changes were made.


## U75 — requested United login and fresh early-filter acceptance

September 9, 2026: the user returned to the device and requested needed login
prompts. The agent ran one ordinary auth login for United/lifeng_wei. It detected
a signed-out password page, invoked credential recovery, emitted the actual
verification-ready prompt and then confirmed the account. The tool reopened United
and verified the account again at 2026-09-10T02:10:07.202Z; login exited 0. The safe
trace includes verification-ready and account/session verification but no password
submission/action event, so this does not establish automatic password acceptance.
No new enrollment, profile reset or native helper change was made.

A fresh subagent then read the worktree skill and issued exactly one normal
forced-refresh search: United/lifeng_wei, SEA–SFO November 9–11, one adult,
nonstop, outbound 17:01–23:59, price order, limit three. It finished in 30.889
seconds with exit 0, three matching initial candidates, no human-readiness prompt
and no diagnostic failure. Capture 2026-09-10T02:12:52.130Z. UA1334 from USD137,
UA677 from USD147 and UA5402 from USD279, per-person starting round-trip prices;
return flights were not selected. The consumer used no auth preflight, manual
browser parsing or external retry. Codex inspected actual args, stdout, stderr
and terminal timing evidence. This is live retrieval acceptance, not a fixture.

The existing reviewed early-filter implementation was unchanged. This closes the
current United login blocker and initial live early-filter acceptance gap; the
31-second sample is faster than historical runs but does not isolate causality or
guarantee repeat timing. Long-term persistence, explicit password acceptance,
controlled performance and the user-deferred second-account test remain distinct.
Alaska's last fresh saved-session search and Delta's recent automatic credential
recovery do not currently establish a need for another manual login. Do not ask for
one solely because historical checkpoints were blocked; ordinary requests own
fresh state detection. Delta's latest query-mismatch remains unresolved. No product
code changes or extra regression-suite run were needed for this evidence update.


## U76-R1 — distinguish United result completeness failures (September 11)

Status: diagnostic-only revision; Codex/Claude alignment recorded before edits.
The user's ordinary October SEA–NYC request passed United account verification
but failed at outbound-state-run with incomplete-results. That stage can reject a
partial count, the existing 50-row ceiling, or duplicate summary keys. The old
reason cannot distinguish those cases, and is not evidence of a login failure.
A separate earlier run failed script execution; document churn is not established.

Preserve all query, currency, account, count, row and capture checks, existing
timeouts and retry rules. Split only the existing failure reasons into the finite
categories results-count-partial, results-limit, results-duplicate-rows, and
results-changed (the flow's before/after snapshot mismatch). Retain the existing
incomplete-results value for compatibility. Existing strict result validation and
execution diagnostics carry these tags, with no new payload fields, raw page
values, URLs, account data or exception strings. The user still receives the
ordinary concise failure and diagnostic path; failed requests cannot seed cache.

Bump the United capability to v4 and extension to 0.6.61 so the existing matching
worker/extension handshake rejects older code. Build and test before activating
both components through established maintenance, keeping the native Keychain
helper, credentials and browser profiles unchanged. Do not update during a live
credential/search operation. No new browser mode, direct API, login change or
relaxed completeness rule is included.

Acceptance: strict protocol tests reject unknown/private fields; isolated Chrome
fixtures separately exercise partial counts, an above-limit count and duplicate
keys while retaining existing malformed-input checks. Typecheck, builds, standard
tests and the affected packaged browser checks must pass. Review the actual diff,
then use one normal United request to identify the live failing category. This
increment does not count as a successful flight search; any subsequent retrieval
fix needs its own realistic fresh-subagent acceptance through the documented skill.

Delta test handling: the earlier consumer cancelled its verification flow within
about 14 seconds of the notification. It did not observe the visible page. A
source-labelled readiness message is not proof of what the user saw. The new
ordinary request remains pending for human completion, rather than being cancelled
to measure latency. The user reports completing United; the latest ordinary United
search passed the account-before stage without another recovery prompt.

## U77-R1 — identify partial-list and airport-control failures (September 11)

Status: diagnostic implementation; retrieval fixes still pending. The ordinary
United request verified the account and failed results-count-partial. This does
not distinguish pagination from native filters. Delta verified recovery and
reopening, then failed the origin form guard. No human step is currently pending.

Add only bounded safe metadata to United partial-count failures: displayed/total/
visible-row counts (0–10000), truncation flag, up to eight visible pagination
controls mapped to a fixed label category, enabled state and counter-ancestor
distance (0–4, 5 means outside). Omit unknown page text, attributes, URLs and
account fields; exact-key validators guard both boundaries and diagnostic logs.
Delta's existing fixed airport-control checks distinguish absent, hidden, multiple
and mismatched controls. Form actions, account verification, retries, result
limits, capture/cache coverage and prices remain unchanged. No pagination click
is authorized by these diagnostic observations alone.

Verify strict shape/privacy rejection, log cloning/propagation and isolated Chrome
fixtures with partial lists/pagination controls and missing/hidden/ambiguous or
mismatched airport controls. Bump source capabilities and package version, activate
only while no provider request is active, then repeat ordinary requests one at a
time. Later retrieval changes require their own evidence and fresh-subagent live
acceptance. Native credential helper and saved credentials must remain unchanged.

Codex and Claude aligned on U77-R1 before source changes. The pagination candidate
set is precisely visible buttons/role-buttons with normalized text or aria-label
matching show/view/load more/all (optionally flights/results), or more flights.
Unknown near-counter controls are not emitted. The finite other category means
the remaining known load-all phrase. Controls are observed only, never clicked.
The count mismatch alone does not establish displayed < total; numeric evidence
will establish that direction.


### U78-R1 — reveal United's complete initial result list (2026-09-11)

Observed ordinary SEA/EWR Oct5–8 search verified the account, then returned 35 of 39 visible rows and one enabled show-all control in the counter's immediate parent. Codex and Claude explicitly aligned on this revision. Local review records confirm successful review without permission denials.

Add fixed show-all-results action. After all query/date/locale/pax/form guards, accept only positive numeric displayed<total<=50, visibleRows=displayed, and exactly one visible enabled button with normalized label matching /^show all(?: flights| results)?$/i inside the counter's immediate parent. Revalidate synchronously before click. Already-complete is a no-op after row validation. Never broaden to incremental buttons or accept a partial list.

Only initial loading state reads may attempt this action, once per phase, with the attempted flag set before injection. No replay after failure. Subsequent partial reads wait within the existing 20-second allowance; no additional allowance. Panel/final reads remain strict. Existing 50-row cap, parser, uniqueness, account checks, early filters, cache and public interface remain. Bump United capability and extension together.

Validation: compiled DOM fixtures for full reveal/delayed reveal and disabled/ambiguous/misplaced/malformed/query-change guards; flow fixtures for one attempt/no progress/failure/final checkpoint; packaged fixture ensures revealed summaries pass early filters before panels; then a fresh subagent invokes the ordinary live tool. Delta investigated separately.


### U79-R1 — Delta observed airport-control rename (2026-09-11)

Ordinary authenticated search failed form-origin-absent. Public form observation found the new exact IDs one-way-route-picker-apps-desktop-ow-origin-button and ...destination-button. Raw codes, committed city labels, exact predictive options, dates, trip, passenger, checkbox, discount and submit controls are unchanged. Selecting public SEA committed Origin, SEA, Seattle, WA. No search/auth submission or browser-storage reads were needed.

Codex and Claude explicitly aligned on this revision; local review records confirm successful review without permission denials. Allow a fixed union of old and observed new IDs in both form driver and finite diagnostics, still exactly one visible control per field. Keep all other guards and waits unchanged. Duplicate-visible and mismatched code fail; hidden alternate retains existing semantics. Delta capability v6 with United v6 in extension0.6.63. Validate both layouts, ambiguity and mismatch in compiled fixtures, updated packaged ordinary search, then fresh subagent live tool acceptance.


U78/U79 implementation verification: TypeScript and both builds passed. Standard regression suite passed 262 cases before the Delta capability bump; the combined run had one stale test expectation, corrected and verified with six focused capability/protocol checks. All seven targeted browser tests passed, including both packaged ordinary-tool paths, full 39-row United reveal with early pruning, and Delta old/new IDs with ambiguity guards. Claude reviewed the source diff with no blockers. Its diagnostic-preservation suggestion was adopted and five focused reveal-flow tests passed. The same device installation activated extension 0.6.63 with a fresh connection; the native credential helper remained unchanged. Fresh live consumer acceptance is pending.


### U80-R1 — United available fare variants (2026-09-11)

Fresh ordinary Oct5–8 SEA/EWR acceptance passed account checks and progressed beyond partial results, but refused unsupported products. Anonymous observation of all39 rows found Economy cells labeled ECONOMY when Basic is absent, unavailable PremiumPlus/EconomyPlus cells, and selectable PremiumPlus Standard/Flexible. Codex and Claude aligned on U80-R1. The reviewer initially cited Delta's header-count check as United's; code inspection resolved that mix-up. United retains its existing known/nonempty/unique cabin checks, with no invented header invariant.

Canonicalize actual ECONOMY to logical ECO-BASIC, resolving exactly one visible cell through a fixed union. Actual ECONOMY expects Standard/Flexible only, composed with existing return-noBasic logic. Known unavailable cells require exactly one visible PriceCard-styles__notAvailable-- marker with exact Not available text and zero visible price buttons; hidden mobile USD0 is ignored. Unknown, conflicting, missing or duplicate controls fail. ECO-PREMIUM-BASIC is recognized only when unavailable.

Add ECO-PREMIUM with Premium Plus Standard/Flexible, preserving exact experience names. Its coarse filter tier is Main like EconomyPlus; document this limitation. Maxima expand from3to4cabins and7to9fares. Update both private responsecandidate classifiers consistently, without enabling response prices. Selected-outbound control resolution, hard filters,50rowlimit, account/query/currency/cache guards stay. UA capabilityv7, extension0.6.64. Acceptance: old behavior regression, compiled new variants/NA/hidden0/conflicting/duplicate cases, packaged initial and selected return, then fresh ordinary live consumer. No password/account changes or booking.


### U81-R1 — finite Delta list mismatch diagnostics (2026-09-11)

Fresh ordinary authenticated search now reaches results but reports row-count-mismatch. Anonymous public retry instead hit SFAF001; it provides no evidence for the list mismatch and will not be repeated. Codex and Claude aligned on diagnostic-only U81-R1 before behavioral changes.

Preserve existing waiting/20-second behavior. On mismatch, project expected total, visible prefix grids, allGrids (independent visible exact Flight from origin to destination semantic groups), numeric-suffix indexed grids, other prefix grids, at most51 numeric indices, clamped counts, truncation, and at most8 finite known pagination-label categories/enabled flags. Independent semantic-group count distinguishes a changed ID prefix from absent result rows; no raw IDs/labels/text/account data are returned. Exact validators allow this only on waiting row-count-mismatch and final error row-count-mismatch. A later timeout or other reason cannot inherit it. Persist the latest validated cloned snapshot in existing private logs; public errors remain unchanged. Delta capabilityv7 bundled withUA7/extension64. Tests: strict wire/unsafe extras, compiled mismatch fixtures, flow-to-provider diagnostics propagation. Actual fix awaits ordinary live evidence.

U80/U81 verification: TypeScript, extension and worker builds passed. The final standard suite passed 264 cases (58 opt-in skips). Eight targeted browser cases passed across the compiled parsers, strict guards and packaged initial/selected-return paths; the packaged United run took 155 seconds and includes multiple requests and intentional refusals. Two legacy fixtures were decoupled from the expanded product catalog, and a new assertion was narrowed to fare labels rather than explanatory notes. Claude reviewed the production diff with no blockers. The narrow skill update passed validation. Worker/extension 0.6.64 activated through the existing local updater with the native Keychain helper unchanged. These are implementation checks; live consumer acceptance remains separate.


### U83-R1 — Delta query guard diagnostics (2026-09-11)

The fresh ordinary search failed query-mismatch in94seconds without requesting human login. No row-count diagnostic applied. Codex and Claude aligned on diagnostic-only phase/action/check enums identifying the exact failing query guard. Split combined checks without changing boolean conditions, evaluation order, or the returned query-mismatch reason. Throwing row/detail checks set their finite metadata before throwing. Carry the latest read failure through the flow, attaching only when the final reason is query-mismatch; another failure or timeout cannot inherit it. Strict validators and cloned private logs contain no observed page values. Existing auth, clicks, waits, acceptance rules and public errors remain. Verify current query-refusal tests plus per-check compiled fixtures, wire/privacy checks and ordinary flow propagation. Delta capabilityv8, extension65; actual retrieval fix awaits observed guard evidence.


### U84-R1 — current United reveal-refusal snapshot (2026-09-11)

The bounded reproduction did not repeat the readiness timeout. It refused Show all while preserving a prior35/39 snapshot whose controls matched. Public observation confirms an enabled BUTTON in the expected parent, so a selector-format change is unsupported. Codex and Claude aligned on retaining the actual synchronous refusal snapshot. Share the existing finite list collector between normal partial reads and reveal refusals; optional reveal metadata identifies the first failing guard (invalid-count,row-count,button-count,disabled) and bounded matching-button count. Preserve the conditions/order, no-click refusal, once-only action/deadline and public error. The flow already prioritizes a returned current snapshot over its previous fallback. No new retry or readiness instrumentation. Tests preserve all old refusal/positive cases and validate current-over-prior snapshot and privacy. United/Delta capabilityv8, extension65.

U83/U84 verification: TypeScript and both builds passed; the standard suite passed267 cases with59 opt-in skips, and a subsequent focused current-over-prior snapshot test passed. All five browser tests passed, including the packaged Delta ordinary search and query-diagnostic propagation, existing query/currency/selection guards, new per-check cases and all United reveal/refusal cases. Claude reviewed the exact production diff and verified condition/order preservation with no blockers. Extension/worker65 activated with the native credential helper unchanged. Ordinary live diagnostic reproduction remains separate from successful retrieval acceptance.


### U82-R1 — finite readiness timeout evidence (2026-09-11)

The initial bounded retry did not reproduce the readiness timeout, so instrumentation was deferred. A later ordinary United request failed ready-timeout-probe-timeout again before parsing. This satisfies the condition Codex and Claude agreed on. Add only finite metadata already available from tabs.get (status, frozen, discarded, autoDiscardable), probe counters and elapsed duration. Missing fields remain null/unobserved. Capture before cleanup; attach only on an actual readiness timeout, not cancellation, another error or an overriding operation deadline. United alone projects it through strict error validation and cloned private logs. No URLs, tab/document IDs, titles, page data or credentials. Existing visibility,20-second allowance, readiness logic, initializers and cleanup stay unchanged. Frozen/busy causes remain hypotheses until observed. Test strict fields/privacy and real ready-loop behavior with frozen,loading,stalled and cancelled fixtures. Bundle with the next Delta fix; account commands otherwise ignore the optional internal error metadata.


### U85-R1 — Delta See More Results pagination (2026-09-11)

The ordinary request reported38 flights but only20 contiguous rows and no recognized show/view/load control. Public normal-browser search exposed one enabled button.see-more-button with exact See More Results text; one click loaded all38 contiguous rows and removed the button. Codex and Claude aligned on this observed mechanism, with the general positive partial-count guard rather than a hardcoded block size.

Add a fixed show-more-results action. Preserve query, count, zero-active-filter, currency and loaded-row summary checks. Require positive loaded<total<=50, contiguous indices, matching independent route-group count, no unexpected grids, exactly one visible enabled known button, and loaded count equal to the internally supplied expectedRows. An already complete list is a validated no-op. The full-row response-keyed currency fallback stays refused on partial rows; do not weaken currency proof.

Only initial-phase state loading may paginate. Within the existing20-second phase budget, allow at most2 attempts, once per strictly increasing loaded count, marked before injection. No replay after an error, missing response or timeout, and no repeat click at unchanged count. No applicable button means existing bounded waiting/refusal. Validate the complete list before filtering/secondary reads; final/panel checkpoints cannot paginate. Add exact See More Results as finite see-more diagnostic label. Fixtures cover both advances, no progress, malformed/current-changed guards and early pruning. Fresh ordinary subagent acceptance remains required. Bundle Delta behavior and independent United readiness diagnostics as extension66/capabilitiesv9, native helper unchanged.

U82/U85 code-level verification: Claude reviewed the exact production diff and approved without blockers. TypeScript and both builds passed; standard suite279pass/60opt-in skips. Four browser regressions passed across the final runs: compiled pagination and existing guards/fare parsing, plus packaged ordinary CLI capture/return/cache/refusal behavior. The new packaged pagination case verifies a minute-specific filter is forwarded before secondary reads; its legacy test adapter initially dropped that argument and was corrected for this case. Production registry already forwards it. Extension66/capabilitiesv9 activated with the native credential helper unchanged. Live acceptance is running separately; these checks do not establish live success.

### U87-R1 — confirm United expansion after a successful Show all (2026-09-11)

Fresh consumer V3 failed after39.474seconds with35/39, no reveal-refusal metadata, and last execution show-all-results-run. The acted click can consume the initial read allowance; the loop then exits without another state read. Codex and Claude aligned: after the one successful acted Show all only, reset the loading read deadline once to20seconds for expansion confirmation. The existing120-second operation cap, one-click rule, strict query/count/currency checks and error cleanup remain. Lost/error clicks never reset or replay. Repeated partial reads end with their latest snapshot and state execution stage. A regression first reproduces expiry during the successful click, then proves full-state confirmation; stalled expansion, refusal, lost click and final partial still fail. No visibility/permission changes. Version67, United capabilityv10; Delta remainsv9 until its separate fare-layout fix.

### U86-R1 — Delta sold-out cabins, Premium Select and mixed offers (2026-09-11)

Public SEA–JFK October5–8 observations identified the real fare-brand-name mismatch: BDCP outbound cells have no brand/amount and one exact Sold Out marker; available labels retain Delta Main/Comfort/First. Mixed CFIRST lists First,Comfort; CDCP lists Comfort,Main; CDPS lists First,Premium Select. The eligible CDCP row arrives17:30. CDPS drawer products are Premium Select Classic/CDPS and Extra/EDPS; CDCP drawer retains Comfort Basic(sold out),Classic,Extra. All38 public rows expose these same variants. No authenticated storage/page dumps were used.

Codex and Claude aligned on a complete, strict fix: add only observed Premium Select Classic/Extra codes, derive family by removing the final experience word, and group native selections by code suffix. Validate all cells/counts/codes; a known sold-out cabin requires empty name, one exact marker and no price, and is excluded from secondary reads. Empty available-cabin rows remain in full-summary checkpoints and are skipped for pricing. No partial list or guessed price is accepted.

Represent a mixed offer with finite known family names(Main,Comfort,First,Premium Select), unique2–4 labels, native family present and label count no greater than segment count. Enforce observed comma format. Preserve per-cell mix in optional row metadata and each captured fare; JSON row keys and final checkpoints include it, preventing changed mixes from being selected. Retain native product names for selection; use existing fare indicators to display Mixed cabins. Unknown labels/codes/layouts fail. Mixed selected-return parsing needs a separate public return-contract observation before claiming support; outbound evidence does not establish it.

Define mixed Fare.tiers as the canonical union of the native product's existing tier plus every advertised cabin-family tier(First→First; other known families→Main). This preserves explicit Basic restrictions without inventing per-leg fare experiences. Every applicable tier must meet a requested comparison in both early capture and local filtering. Homogeneous fares retain the existing single Fare.tier path unchanged. Examples: First Classic with First/Comfort→Main,First; Comfort Basic with Comfort/Main→Main; Main Basic with Main/First→Saver,Main,First. Homogeneous Main Basic remains Saver. The last mixed example fails >=Main; First/Comfort fails =First and <=Main but passes >=Main. Test all five operators and retain Alaska/United single-tier regressions.

Required validation: strict wire metadata, catalog/family parsing, availability, mixed-label/arity/unknown/comma guards, unchanged query/count/currency proof, row-key/checkpoint mutation checks, tier-union and early/local consistency, packaged ordinary pagination/filtering, and fresh ordinary live acceptance. Upgrade Delta capability after code review/testing; never update a shared installation during another live request.

U86 implementation verification: the standard suite passed283 tests with62 opt-in skips. Four targeted browser regressions passed, including the packaged ordinary tool with full38-row pagination, mixed/Sold-Out/Premium Select prices and early/local filter equivalence. The final packaged run additionally passed existing Main Basic and Main Classic selected-return flows in76seconds. Follow-up tests prove mixed return-label refusal and unscoped all-sold-out no-results without secondary reads; a duplicate-row bug in the new small-list pagination fixture was corrected. Type checks/builds, nine final focused checks and skill validation passed. Claude reviewed the actual implementation and subsequent stricter priced-option cabin guard with no blockers. These are regression checks, not live acceptance. Extension68/Delta capability10 is ready for one fresh ordinary live consumer request; United capability10 is unchanged.

U87 live acceptance: after the expansion-confirmation fix, a fresh subagent's ordinary United SEA–EWR October5–8 request returned live initial fares without human login in109.151seconds. This validates retrieval for that request, not selected-return prices, a three-night stay for overnight arrivals, or a general speed improvement.

### U88-R1 — reveal Delta rows using complete response currency evidence (2026-09-12)

After the user completed Delta login, the ordinary V6 call verified the account again after reopening and resumed search. It then failed fare-currency-response-mismatch with20 visible flight rows and a USD response. U85 required full response/DOM equality before its See More action, preventing the remaining rows from loading when currency tabs were absent. The live log does not record the response-key count; the new guard still refuses if it is incomplete. Codex and Claude explicitly aligned on U88-R1.

Only within the existing response-USD fallback and a guarded partial show-more-results action, require unique loaded flight signatures to belong to the response set, with unique response-key count equal to the declared total. Preserve query/phase/adults/cash/USD response validation, loaded<total<=50, contiguous row indices, known row/fare layout, expected loaded count, independent route-group count, zero website filters and one enabled fixed See More button. A partial or mismatched response cannot authorize the reveal. This revises U85's unconditional partial-proof refusal based on the observed blocked reveal; it does not permit partial results or inferred currency.

Every complete state, detail, fare or selection operation still requires the original exact full-flight-set equality. A complete-list Show More no-op also keeps that equality. Existing two-attempt/increasing-count bounds, deadlines, no replay after lost clicks, account checks, background behavior and cleanup remain. No password or session changes. Extend existing synthetic fixtures to combine absent currency controls, full USD response, pagination and early filtering. First reproduce the refused valid reveal; then test38/50-row success, wrong/duplicate/stale/absent proofs, wrong query/count, explicit Miles, and changed full set after reveal. Run packaged ordinary CLI capture, type/build checks and focused guards; request actual code review, preserve the signed helper during activation, then use a fresh ordinary live subagent. Delta capability11, United10, extension69. Live completeness and latency remain acceptance questions.

U88 verification: the new regression failed before the change with the same fare-currency-response-mismatch as the live run. After the change, nineteen focused tests and three browser regressions passed:38/50-row response-proof pagination with strict refusals, unchanged original pagination guards, and the packaged ordinary CLI with absent currency controls, complete USD response, full38-row validation and one eligible fare-panel read. Type checks and both builds passed. Claude reviewed the actual diff and approved without blockers. This proves the conditional complete-response path in regression tests; the next fresh live request must still establish that the airline supplies matching complete evidence.

### U89-R1 — diagnose Delta response/row disagreement (2026-09-12)

The fresh ordinary V7 request again failed currency-response comparison at20 loaded rows after43.650seconds, with USD response evidence and no human-login prompt. U88 is not live accepted. Existing evidence cannot distinguish response-count differences from individual schedule-field differences. Codex and Claude explicitly aligned on this diagnostic-only revision; retain every U88 comparison, action, deadline and authentication rule.

At only the existing currency-response mismatch, attach finite `currency.match` metadata: phase/action; total, loaded, proof/unique/matched row counts; unpaired count; per-field mismatch counts for origin, destination, departure date/time, arrival date/time, duration and stops. Pair in memory only when exactly one proof signature has the same flight-number sequence. At most50 signatures are parsed defensively; malformed or ambiguous candidates do not become evidence. Return counts only, never flight identifiers, times, keys, amounts, URLs or raw provider/account data. Populate the currency diagnostic even for missing widgets, allowing an empty bounded node list; otherwise missing-widget comparisons could silently discard this metadata. Strict validators bind match metadata to the mismatch reason and reject unknown fields or out-of-range counts. Existing private diagnostic writers clone validated data.

Delta capability12, United10 unchanged, extension70. Verify counter discrimination in compiled browser fixtures, strict schema/privacy and private-log propagation, and a packaged ordinary error path; run focused tests and type/build checks, request actual review, preserve native helper during activation. Then one fresh ordinary live subagent provides missing comparison evidence. No claim of retrieval repair or speed improvement. Any later relaxation of the exact-set assumption requires evidence and a separate agreed revision.

U89 final verification:13 focused validation/privacy tests and5 host-capability tests pass; compiled per-field/count diagnostics, the packaged ordinary error path, and original guarded pagination pass. Type checks and both builds pass. The new ambiguous-flight fixture initially included an exact displayed key and therefore correctly permitted loading; its corrected mismatch setup now passes without changing production guards. Claude reviewed the actual diff and a final lazy-initialization correction, with no blockers. Empty-widget metadata is created only at an actual response-comparison failure. Routine/success paths and unrelated absent/hidden-widget errors gain no browser calls; a newly instrumented empty-widget comparison error can use the existing error-diagnostic observer read. This is diagnostics only; U88 remains unverified live.

### U90-R1 — responsive Delta currency controls (agreed follow-up, deferred)

Objective: ordinary paginated Delta searches must validate the grid's currency even
when the visible responsive widget is an empty placeholder. The latest live
comparison had 20 response rows versus 38 displayed results; nine durations differed,
while all paired flight numbers, routes, dates, clocks and stops agreed. These facts
cannot establish complete response coverage and must not weaken schedule validation.
Public desktop/mobile observations show two responsive price-mode widgets: one can
be hidden with its selected USD tabs while the other is empty until opened.

Codex and Claude align on this revision: inspect the known tab controls across both
responsive widgets. Reject more than two widgets, multiple visible widgets,
contradictory selections, malformed/unknown labels, and every non-USD selection.
Each populated widget must have exactly one selected tab. Preserve the ordinary
visible USD path. A hidden selected USD path additionally requires the complete
observed USD/Miles/Miles + Cash tab family and an independently correlated all-USD
response for this query and phase. The existing `deltaCurrencyRows` proof already
provides that provenance; this supported UI path uses its currency evidence without
requiring equality between response and displayed schedules. True missing-control
fallback retains its existing strict row comparisons. Never infer USD from `$`.

No new website action, currency change, filter reordering, duration tolerance,
pagination merge, authentication behavior or deadline change. Complete row/count,
query, selected-outbound, local filter, fare and detail checks remain. Failure
metadata includes bounded finite classifications of controls from both widgets,
including hidden controls, so a missing hidden selection refutes this hypothesis
in the next ordinary live request. It contains no account/browser-storage values.

Implementation: update only currency validation/diagnostic control enumeration;
raise Delta capability to v13 and extension version to 0.6.71; United remains v10.
Regression acceptance covers the observed empty-visible/hidden-USD layout on a
38-row paginated list with only 20 response rows, mixed/contradictory/malformed
controls, missing/wrong query or phase evidence, and no fare action before proof.
Run compiled page and packaged ordinary-interface fixtures, types/builds and affected
capability tests; then deploy without rebuilding the signed credential helper and
repeat a fresh subagent's real ordinary search. Fixtures are not live acceptance.
If the hidden control is absent live, keep the refusal and use its finite diagnostic
to choose the next fix. This change does not claim reliable multi-source completion.

### H-Hyatt-R1 — ordinary Chrome account binding and Keychain recovery (2026-09-24)

Hyatt uses a source/profile-owned device binding that points to an explicitly
selected Hotels extension connection. The binding stores only a fresh salt, the
salted digest of the verified member identity, transport source/profile, extension
ID and establishment time. Raw member identifiers, cookies and credentials never
enter repository files, connection state, logs or protocol results.

The Keychain record has exactly three provider fields: membership number or
username, last name and password. Recovery first performs a credential-free account
check in a new inactive owned tab. Only an exact signed-out result for the bound
proof permits one credential delivery to Hyatt's fixed traditional sign-in page.
Durable replay suppression is written before dispatch. Same-tab login evidence is
provisional; final success requires a separate fresh account-check command, the
same salted proof, unchanged route/binding/connection, confirmed owned-tab cleanup
and clean host shutdown. A verified existing session returns before credentials
cross the worker boundary.

`auth setup` attaches a first-time account or checks an existing binding. `auth
login` opens the fixed traditional password route without reading Keychain; after
human sign-in, `auth check` verifies an existing binding and clears matching stale
suppression, while `auth attach` is only for a first-time profile. Automatic
recovery remains suppressed after an uncertain saved-password attempt until an
independent successful check or explicit `auth reauthorize`. The implementation
and offline tests do not establish installed live acceptance.

### H-Marriott-R6 — response exit and fresh-proof evidence (shared Marriott capability v6)

Diagnostics only; every result, branch, marker and budget is unchanged.
- **Response observation.** Phase `response` is the extension's observation
  loop. It runs after the one credential click, and also for a manual or
  challenge observation, so it does not by itself mean a password was submitted.
  When that loop ends `password-effect-unknown`, the result names how it stopped
  with one fixed `marriott-response-*` stage. Each stage comes only from the
  URL and document checks the loop already makes:
  - `pending`: no committed URL;
  - `origin`: another origin;
  - `path`: another Marriott URL;
  - `document`: a different or not-ready document;
  - `pin-error`: the pin threw;
  - `page-unknown`: the page read returned unknown;
  - `deadline`: the loop's time ran out.

  The stage is valid only for that status and phase, and only for a Marriott
  scope. The worker records it as an event.
- **Fresh proof.** After dispatch, the worker records the validated fresh
  proof's fixed outcome and stage
  (`marriott-proof-fresh-outcome-<outcome>`, `marriott-proof-fresh-stage-<stage>`)
  for every non-authenticated proof. The existing signed-out, branch and
  unknown-effect events and the existing results follow unchanged.
- **Gates.** The extension reports Marriott account-proof version 6. The worker
  requires it in the existing probe before its first proof, so before any
  credential dispatch. The worker manifest declares `hotelMarriottRecovery`
  `ordinary-extension-v2`, and the credential client and harness refuse older
  values.
- **In-flight sign-in window (capability v7).** A live attempt ended
  `marriott-response-page-unknown`: the post-click read of the same pinned login
  document was unknown, and the owned tab then closed. While the site processes a
  sign-in, a disabled form or a spinner can read as unknown.
  - **The change.** After the one credential click only, an unknown read of that
    same pinned document is re-read read-only every 350 ms for one window: at
    most 8 s from the first unknown, ending at least 1 s before the flow's own
    deadline.
  - **Unchanged:** challenge, rejection and denial stay terminal; any pin change
    still returns its stage immediately; an unknown that persists ends with the
    same `marriott-response-page-unknown`; manual and challenge observation
    return an unknown at once, as before.
  - **Never:** a refill, a second click or any other read. This removes a
    premature close; it is not a claimed root cause or a success signal, and only
    the independent fresh proof can authenticate.
  - **Gates:** the extension reports version 7, and the worker manifest declares
    `ordinary-extension-v3`.

### H-Marriott-R8 — unavailable account-proof detail (shared Marriott capability v8)

Diagnostics only; every outcome, request option, read order and budget is
unchanged. An `unavailable` account proof (reported as `SESSION_UNKNOWN`, step
`marriott-account-complete`) did not say which read failed or why.
- **Page.** The page reader's `unavailable` answer now carries
  `failure:{read,failure}`.
  - `read` is the fixed read in progress: `session-1`, `identity`, `session-2`,
    or `digest` after the reads.
  - `failure` names the existing check that failed: `pin`, `response-url`,
    `http-4xx`, `http-5xx`, `http-other`, `mime`, `body-absent`,
    `declared-length`, `oversize`, `body-empty`, `json`, `shape`,
    `fetch-timeout`, `fetch-failed`, `authenticated-field`, `exception`, and
    the identity checks `consumer-id`, `consumer-conflict`, `consumer-changed`,
    `identity-status` and `mem-state-unauthenticated`. `member-number` remains
    valid for older receipts but is no longer produced.
  - No value, URL, header, identifier or body is carried. 401/403/429 and the
    budget timeout keep their existing outcomes.
- **Read shape (capability v9).** The page detail also carries
  `shape:{session1,identityStatus,session2}`, built only from bodies already
  read before the failure. A read that was not reached, or was not JSON, is
  `unobserved`; no request is added for it.
  - **Session reads.** Each session read classifies the site's own session-data
    paths: `cacheData.data.consumerID` and `data.consumerID` as `absent`,
    `null`, `empty`, `string` (1–64 characters, no control characters),
    `number` or `other`; and `cacheData.data.AriesCommon.memState` and
    `data.AriesCommon.memState` as `authenticated`, `remembered`,
    `unauthenticated` (the site's own values), `other` or `absent`.
  - **Identity read.** `status` is `success` (case-insensitive), `other` or
    `absent`.
  - **Never carried:** values, key names or lengths.
  - **Surfacing:** the harness step appends
    `s1-cc-<c>-dc-<c>-cm-<m>-dm-<m>-st-<s>-s2-…`, and the worker records
    `marriott-proof-shape-*` events. Candidate acceptance is unchanged.
- **Proof result.** It gains `unavailable:{proofRead,read,failure}` (with
  `proofRead` `first-read` or `second-read`), non-null only on an `unavailable`
  outcome. Like `branch`, it is diagnostic only.
- **Harness.** The `SESSION_UNKNOWN` step becomes
  `marriott-account-unavailable-<proofRead>-<read>-<failure>`. Without a detail
  the step stays `marriott-account-<stage>`.
- **Worker.** For the initial or fresh proof it records
  `marriott-proof-unavailable-proof-*`, `marriott-proof-unavailable-read-*` and
  `marriott-proof-unavailable-failure-*`. Results and the marker are unchanged.
- **Gates.** The extension reports version 10, and the worker manifest declares
  `ordinary-extension-v6`.

**Marriott account identity (capability v10).** The account proof uses the
site's own customer identifier, as its public application does: session
`consumerID` (used for its customer queries), the top-level session
`authenticated` flag, and userDetails `status` (its signed-in check).
`userDetails.memberNumber` is not used: it can come from a remembered browser.
- **Same requests.** The fixed GETs are unchanged and in the same order:
  session, userDetails, session.
- **Each session read:**
  - `authenticated` must be `true`; `false` is signed-out, as before;
  - an explicit memState `unauthenticated` on either path is a contradiction
    (`mem-state-unauthenticated`). `authenticated`, `remembered` and other values
    are not gates;
  - the identifier is `data.consumerID`, or `cacheData.data.consumerID` only when
    the first is absent. Any present path must be a 1–64 character string with
    no control characters, never coerced or trimmed (`consumer-id`). Two
    present paths must be equal (`consumer-conflict`).
- **Across reads.** The identifier must be identical in both session reads
  (`consumer-changed`), and userDetails `status` must be `success`
  (case-insensitive; `identity-status`).
- **The candidate** is SHA-256(salt + NUL + consumerID). The existing rule
  requiring two equal proof reads still applies, and the identifier never leaves
  the page.

### H-Marriott-R4 — structural readiness with a bounded wait for the site's submit (v4)

A credential-free probe of the live page found a valid blank sign-in form whose
"Sign In" button was disabled until filled, which v3 refused before the fill.
Since v4:
- **Readiness is structural.** `inspect` is `ready` when it finds a trusted route,
  no notice, and exactly one visible form with one text username, one password
  and one exact "Sign In" submit. Both fields must be editable (not disabled,
  read-only or `:disabled`) and the action and target must be same-origin and own.
- **Fill.** It fills the username, then the password.
- **Re-checks.** After each write, and on every poll of a wait of at most 1500 ms,
  the page re-resolves the unique form and controls from scratch. It compares them
  with the captured nodes and checks:
  - the captured document;
  - notices;
  - field editability;
  - every action and target against the current base URI;
  - both values.
- **Deadline before readiness.** The deadline is checked before button readiness
  on every poll and once more before the single click. The click needs
  `!:disabled` and `aria-disabled !== "true"` on the same button. Nothing forces
  the button enabled, and no submit or Enter event is dispatched.
- **If the button never enables,** there is no click, the written fields are
  cleared, and the result is `password-submit-not-ready` in phase `submission`.
- **Fixed effective endpoint.** At the start the page captures the effective
  submission action and target:
  - action: the button `formaction` if present, otherwise the form `action`
    (empty means the document URL), resolved against the current base URI;
  - target: button `formtarget`, then form `target`, then an inherited
    `<base target>`.

  The action must be same-origin and the target must be self. Both must stay
  exactly equal throughout, so a same-origin change to the endpoint or a new
  inherited target stops the submission. The values are never returned or logged.
- **Caller expiry.** `fill-submit` carries one absolute expiry,
  `min(flow end − 500 ms, dispatch + 3500 ms)`. The flow refuses
  deterministically with `budget-insufficient` / `submission` before dispatch if
  less than 1000 ms would remain.
  - The page rejects a missing, invalid, past or implausibly distant expiry before
    any write.
  - It checks the expiry before and after each write, bounds the readiness wait
    to `min(1500 ms, expiry)`, and re-checks after the final structural read
    immediately before the click.
  - The flow stops waiting shortly after the expiry.
  - This prevents any late click after a known timeout. It does not claim to
    handle arbitrary external cancellation of an already running script.
- The credential object is always scrubbed.
- The read-only shape diagnostic still reports `submitDisabled`; its reason
  describes the current form shape, not a refusal to fill.
- Credential recovery is gated by the worker's fresh account proof, which
  negotiates the shared Marriott capability version 4 before arming or dispatch.

### H-Marriott-R3 — finite sign-in form diagnostics (shared Marriott capability v3)

A Marriott recovery whose initial read-only `inspect` refuses the sign-in form
stops before any fill. It now runs one read-only `marriottRecoveryShape` read
and reports `phase:'form'` with one fixed stage, `marriott-form-<reason>`, which
the worker records as an event. The reason is the first failing check in
`inspect`'s order:
- `untrusted`, `notice`, `forms-none`, `forms-many`
- `username-count` (`input[type=text]`), `password-count`, `submit-count`
  (exact "Sign In")
- `detached`, `field-disabled`, `submit-disabled`, `action-foreign`,
  `target-foreign`, `read-failed`

The developer command `HOTEL_DEV_OBSERVATION=1 hotel dev marriott-form-probe
--source marriott --profile NAME` returns the full value-free shape. It runs under
the Marriott target and transport locks, as the credential-free recovery operation
`probe-form` over the existing transport. The shape gives counts for visible forms,
text, email and other username inputs, passwords, submits and "Sign In" submits,
plus disabled, action and target booleans.
- `probe-form` has no credential field; its validator refuses one, and
  `recoverMarriott` refuses the probe.
- Probe results are accepted only for a probe scope, and form stages only on the
  form phase.
- The host requires the Marriott account-proof version 3 probe first, so older
  extensions and workers are refused before dispatch.
- Nothing is filled, clicked, stored or cleared, and no input value, URL or text
  is returned.

### H-Marriott-R2 — budgeted account proof (proof protocol v2)

The host turns the caller's timeout into an explicit command budget. The time
spent on version negotiation and installation probes counts against that timeout.
`budgetMs` = remaining caller time − 1500 ms, clamped to 15000–68500. Less than
16500 ms remaining is refused before dispatch, and the host timer equals the
remaining time. The extension reserves cleanup inside the budget
(clamp(budget/7, 4–10 s)), so its flow deadline is budget − cleanup. Each of the
two equal identity reads, 3 s apart, gets an equal share of what remains after
setup. A closing-pin reserve of 1.5–6.5 s, proportional to the window, is withheld
from the page. The page bounds every fetch by its budget and reports `timeout`
when that budget is exhausted. No proof is returned once the flow deadline has
passed. The recovery worker keeps its 22 s proof allocation and checks the
minimum before each proof (`hotel-budget-insufficient`); suppression handling is
unchanged. The sign-in page clears only fields it wrote, so inspect and refused
fills leave page values untouched.

### H-Marriott-R1 — session-first ordinary Chrome bootstrap (2026-09-24)

An unbound Marriott profile first proves the selected ordinary-Chrome session in
an inactive owned tab. A positive authenticated proof establishes the immutable
source/profile binding only after tab and host cleanup. Only a positive signed-out
proof may reach Keychain status, enrollment and credential recovery.

The Marriott recovery worker reuses the selected Hotels extension; it does not
launch or copy a managed browser profile. Before credential delivery it writes a
device-local bootstrap suppression record bound to the exact route, transport,
extension and proof salt. Bound recovery reuses the binding salt and accepts the
fresh session only when its identity digest matches the immutable binding. The
worker honors both bootstrap and account-level suppression records, and a later
independent exact account check clears them together. The fixed sign-in form is submitted at most once. Form
navigation and same-tab state are never authentication proof: a separate Marriott
account-proof operation must return the salted member digest, all owned tabs and
the host must close, and route/connection state must remain unchanged before the
binding is written; a bound account is never replaced. Any unknown password effect retains suppression. Credential
unavailability or a conclusive pre-submit refusal may use one tool-owned human tab;
suppression forbids that fallback after an uncertain submit. Offline tests cover
these invariants; installed Keychain and live Marriott acceptance remain pending.

### H-IHG-R1 — credential-free saved-session bootstrap (2026-09-24)

An ordinary IHG account check begins on the fixed home route in one inactive owned
tab. When that pinned document gives positive signed-out evidence, the check may
invoke IHG's observed login control exactly once in the same tab. This is a
site-directed session restoration attempt: it does not read Keychain, deliver a
credential, show the tab, or request human action. Authentication on the login
route is provisional; the check returns home once and accepts only the expected
bound identity from a fresh pinned document. A stable login form returns signed
out, identity drift is rejected, and every other state remains closed under the
existing finite deadline.

The developer request-contract flow applies the same rule only to its initial
proof. Its final proof always follows the existing direct home re-proof and never
retries restoration. Production hotel search remains inactive and silent; this
bootstrap adds no activation, focus, credential fallback, or visual search path.

### H-IHG-R3 — read-only ownership inspection

`HOTEL_DEV_OBSERVATION=1 hotel dev ihg-ownership-probe --source ihg --profile NAME`
classifies the extension's durable IHG ownership record as saved-credential
recovery sees it. Recovery doesn't use the stale-anchor opt-in, so this view
differs from `auth check`.

**Inputs and locks**
- It holds the Hilton transport and IHG target locks.
- It reads only the existing binding, and uses its proof only to match the
  record's context.
- It never reads Keychain and never writes a binding, suppression marker or
  outcome.

**Transport**
- The request is `{source:'ihg', profile, action:'inspect-ownership', expected}`.
- It has no credential field and uses the existing command transport.
- The IHG account version probe (8) refuses older extensions before dispatch.
- Results are accepted only for this request; ordinary account requests and
  results refuse this variant.

**In the extension**
- It reads only local and session storage, and checks recorded tab IDs with
  `tabs.get` for existence.
- It writes no storage, opens, closes or navigates no tab, and never retains
  ownership.
- Only the exact "no such tab" error counts as absent; any other lookup error is
  `probe-error`.
- Both stores are re-read after the probes; any change gives
  `changed-during-read`.

**Results.** One fixed class, with no IDs, URLs, salts, digests or generations:

| Group | Classes |
|---|---|
| No usable record | `none`, `context-mismatch`, `record-invalid`, `generation-invalid`, `storage-unavailable` |
| Current generation | `current-v1`, `current-v2-root-live`, `current-v2-root-absent` |
| Overflow | `overflow-current`, `overflow-stale` |
| Stale generation | `stale-v2-live`, `stale-v2-absent`, `stale-v1-live`, `stale-v1-absent` |
| Errors | `probe-error`, `changed-during-read` |

`stale-v2-live` is a stale v2 anchor whose recorded tab still exists.

**Recovery beside a stale anchor (IHG account version 9).** Saved-credential
recovery opens its owned account tab exactly as `auth check` does beside a stale
v2 anchor: one fresh tab, while the old record, generation and tabs are never
adopted, closed, navigated or rewritten. The stored record and generation must
stay exactly as first observed, checked at three points:
- immediately before the credential is dispatched (otherwise nothing is filled);
- when any proof is accepted, including after human completion;
- after cleanup, within the same cleanup allowance.

Any change ends as `site-changed` with stage `ihg-anchor-stale-changed` in the
final-account phase, never as success. Stale v1 records, overflow, invalid storage
and a context mismatch are still refused at opening, with their stage in the
initial-account phase. Suppression rules are unchanged.

**Credential-free preflight.**
`HOTEL_DEV_OBSERVATION=1 hotel dev ihg-ownership-probe --source ihg --profile NAME --target recovery-preflight`
runs recovery's own opening helper and initial account read, under the same locks
and version gate, with the selected identity verified against the binding. It then
runs the same continuity checks and the cleanup. It never reads Keychain, never
navigates to or clicks login, never shows a tab and writes no marker. It returns
only `{status:'preflight', outcome, stage?}`:
- outcomes: `authenticated`, `signed-out`, `identity-mismatch`, `challenge`,
  `access-denied`, `site-changed`, `permission-required`, `browser-required`,
  `cancelled`, `timeout`, `network-error`, `cleanup-failed`;
- no proof or digest.

Its cleanup is the same as recovery's.

### H-IHG-R2 — checks beside a stale-generation session anchor (ihg account v7)

A Hotels extension reload clears `storage.session`, so a durable v2 session
anchor from before the reload no longer matches the ownership generation, while
its tab is normally still open. A browser restart looks the same, and a live
recorded ID may then belong to an unrelated user tab. Recorded IDs are therefore
only probed for existence: they are never adopted, closed, navigated or read.

The ordinary `auth check` and authenticated IHG price search opt in to an
ephemeral mode. For a valid, matching, non-overflow v2 anchor with at least one
live recorded ID, they prove the account in one fresh owned inactive tab, write
no new anchor or generation, and close only that tab. The stored record and the
observed generation are re-validated before a proof is returned (account check:
before the authenticated result; price search: after the initial and the final
account proofs). Any change ends as `site-changed` / `ihg-anchor-stale-changed`.
Normal anchoring resumes once every recorded ID is confirmed absent.

Password recovery, manual sign-in and v1 human-handoff records stay fail-closed.
Stale-generation failures now carry finite stages: `ihg-anchor-stale-live`,
`ihg-handoff-stale-live`, `ihg-ownership-stale-probe-error`,
`ihg-ownership-stale-changed`, `ihg-ownership-generation-invalid` and
`ihg-anchor-overflow-stale`. No IDs, URLs or record values are recorded.
