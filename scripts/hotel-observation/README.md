# Fixed Hilton developer observation

Implements development milestone `3.4C-Hilton-observe-r1` and the observer
diagnostics in plan revision `3.5-four-source-pricing-r2` in
`docs/plans/multi-hotel-search.md`. It is not a supported hotel search or quote.

Prerequisites: the selected ordinary Chrome hotel connection is already prepared,
the current isolated hotel extension is installed/enabled (Reload an older bundle),
and normal masked account attachment plus a bound account check have succeeded.
The observer does not set up, install, attach, launch Chrome, request passwords,
focus a tab or repair missing prerequisites.

Run from the repository, substituting the explicit profile and future dates:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/hilton-search.mts \
  --source hilton --profile PROFILE --destination 'Miami, Florida, USA' \
  --check-in 2026-11-23 --check-out 2026-11-25
```

This accepts only the five shown data flags. Occupancy is one room, one adult,
no children, using the native cash search once. It returns a finite outcome and
a private sanitized JSON file under the OS temporary `hotel-dev-observations`
directory. No whole-page, app/account payload, request headers, tokens, raw error
messages or unrelated GraphQL responses are exported. Location-to-property binding
remains explicitly unverified. Native amount fields carry no interpreted price
scope, tax/fee inclusion, cancellation or availability claim.

Every result has a finite `phase`: `initialization`, `home-navigation`,
`initial-account`, `entry-navigation`, `entry-account`, `document-pinning`,
`search-account`, `controls-capture`, `final-account`, `final-proof`, `cleanup`
or `completed`. The account phases are separate checks at the initial page,
search entry, pinned search document and after capture. `final-proof` validates
the captured evidence against the requested stay and bound proof. A failure keeps
the phase where it occurred even when its outcome is `site-changed`, `timeout`
or `capture-unavailable`; `evidence` is null. This identifies the failing step
without treating an unknown page shape as a provider refusal.

The account fallback recognizes the fixed auth and search application configurations
and uses the same bounded guest read for each. The availability observer recognizes
the search application's five native URL metadata fields, verifies its public runtime
app version, and skips unrelated named operations before reading their bodies. These
compatibility repairs follow `3.5-Hilton-search-config-r2` and
`3.5-Hilton-observer-transport-r1` in the same plan.

An optional `stage` retains an existing finite hotel account stage, such as
`native-config-unsupported` or `native-request-failed`. Pending-account expiry,
timeout and cancellation retain the last stage for that account check; a later
successful check clears it. No identity, account value or raw error text is a
diagnostic field. Cleanup failure returns `cleanup-failed` at `cleanup`, retains
any preceding account stage, and discards evidence. Successful capture uses
`completed` with no account failure stage, after owned-tab cleanup succeeds.

An interaction failure also includes a finite `control` identifier naming the failed
search-form step; it contains no page text, form values or selectors. Cleanup
failure retains that identifier. Successful capture has no failure identifier.

`captured` means bounded developer evidence passed query/document/account checks
and owned-tab cleanup; it does not prove successful hotel retrieval. Other outcomes
exit nonzero. Unsupported transport or full navigation is capture-unavailable;
there is no retry, visible fallback or alternate browser mode. The normal hotel
search guard and caches remain unchanged. Remove or supersede this bootstrap after
real dated parsing and ordinary-tool live acceptance are implemented.

Packaged regression fixture (temporary browser and local synthetic routes only):

```sh
npm run build:hotel-browser-extension
HOTEL_OBSERVATION_BROWSER_TEST=1 node --import tsx --test \
  packages/browser-extension/test/hotel-observation-packaged.test.ts
```

Run browser fixtures only within a coordinated browser testing window. This test
does not replace the fresh consumer's real future-dated developer invocation after
installation, attachment and bound check. The existing account package fixture
remains `FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/hotel-packaged.test.ts`.

## Fixed Marriott and Hyatt entry discovery

Plan revision `3.5-four-source-pricing-r2` also provides a passive entry collector.
It uses the existing installed Hotels connection, selected separately from the
provider being inspected; it does not attach an account or claim that the browser
is signed out. The result context is `unverified-browser`, and it is not a quote.

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/entry.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE
```

Use `--source hyatt` for Hyatt. These are the four required data flags. The temporary Hyatt comparison below adds one optional flag. Marriott opens
its fixed official homepage; Hyatt opens the homepage entry
`https://www.hyatt.com/` (ordinary same-origin redirects are allowed). Each request
uses one inactive owned tab and returns only bounded search-control descriptors,
relevant public links and static script URLs, with no form values or account data.
It performs no clicks, submissions, password actions or programmatic site requests.
The browser's ordinary navigation still loads the provider's page resources.

Hyatt inspection includes standard open shadow roots under one 24,000-step
traversal budget and at most 32 nested roots; Marriott stays light-DOM-only.
Visibility and account exclusions follow slots and shadow hosts, with a 64-ancestor
bound. Password/email and sensitive-autocomplete fields exclude their native form
and immediate shadow host before label reads. No closed roots or frame contents
are inspected, and assigned nodes are not enumerated a second time. Label text
remains bounded to its local subtree. Hyatt layout counts include visited shadow
elements, so counts across providers are not directly comparable. Duplicate IDs
across roots can appear in descriptors; these are evidence, not unique locators
for a later action. Traversal overflow returns `site-changed` without evidence;
that outcome does not prove that the document changed or that the provider refused
access. See plan revision `3.5-provider-entry-r3.2`.

Discovery v2 retains safe native controls with `relevance: search` or `unknown`;
the heuristic does not establish that a control can perform a hotel search.
Hyatt may also return `tag: element` with an explicit button/searchbox/combobox
role and an attribute-only label, including a form container with such a role.
These descriptors do not establish that clicking or filling is appropriate. Unknown controls do not end the eight-second
readiness allowance early. Search candidates and search links rank before other
candidates under the existing caps. Low-priority complete records may be omitted
to meet the byte limit; absence from these bounded samples does not prove absence
from the page.

The installed Hotels bundle must support discovery implementation revision 11
(Hotels 0.1.30); the action and result schema remain v2. Legacy v1 callers keep
the original homepage entry. See plan revision `3.6-hyatt-entry-parity-r1`. The host checks that support
before opening a tab and returns an update error for older bundles. The global
protocol 11 handshake and v1 discovery route remain available for existing callers;
account and credential recovery do not use the new negotiation. Marriott and Hyatt access is
optional so updating the bundle preserves Hilton access. A `permission-required`
result opens no provider tab. Grant the specific site through the installed Hotels
extension icon's site-access popup, backed by packaged `sites.html` (Chrome displays its normal permission
prompt), then repeat the same developer command. The tool does not auto-grant site
permissions. An unavailable browser connection requires Chrome with the existing
Hotels extension enabled; the collector never launches or repairs a browser.

`ready` returns nonempty sanitized search metadata after owned cleanup. A zero-signal page returns `entry-unrecognized` and a nonzero exit; it may retain the latest empty descriptor arrays with bounded layout counts. Legacy responses may have null evidence. This does not classify a provider refusal. Layout reports element/control counts, excluded controls, open-shadow hosts and frames; these counts guide further inspection and do not prove where the search UI is located. Provider refusal, challenge,
rate limit, timeout, document changes and cleanup failures return finite outcomes
with null evidence. No visible fallback or repeated navigation follows a refusal.

Packaged discovery regression (temporary browser with local synthetic routes):

```sh
npm run build:hotel-browser-extension
HOTEL_DISCOVERY_BROWSER_TEST=1 node --import tsx --test \
  packages/browser-extension/test/hotel-discovery-packaged.test.ts
```


Hyatt's current developer inspection also supplements DOM script URLs from the
page's Resource Timing buffer. It reads only names, applying the same public
static URL filter and combined24-script cap. It performs no fetch or timing/body
read. An unavailable/oversized buffer contributes nothing, preserving DOM
metadata. This is a bounded, possibly incomplete asset sample; it establishes
neither a cached file nor a working search. See `3.5-resource-evidence-r3.4` in the
multi-hotel plan for the single-read stopping rule and remaining acceptance.


Plan `3.6-hyatt-frame-evidence-r2` adds optional Hyatt `publicFrames` metadata
(up to eight entries) to the same developer command. It reports a declared
Hyatt src pathname, or srcdoc/blank kind with null path, plus safe optional
id/title and visibility of the iframe element. These declarations do not prove
the loaded frame's origin, readiness or search contents. Frame bodies, query
strings, fragments, srcdoc content and other origins are not returned. The
aggregate `layout.frames` still includes omitted frames. No frame is entered,
navigated or clicked, and supplemental metadata is not search-readiness proof.

## Fixed Marriott native booking-form observation

Plan/spec `3.10-marriott-native-booking-evidence-r2` in
`docs/plans/multi-hotel-search.md` uses the existing Hotels connection:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/marriott-destination.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --destination Miami
```

Only these five data flags are accepted once each. Destination is a public place
name up to120 characters; account identifiers, credentials, email addresses,
tokens and control characters are rejected. Marriott operation version6
(Hotels0.1.32) is negotiated before any provider tab opens. Global protocol11 and
the shared native apps are unchanged.

The command holds the selected connection profile lock, requires existing Marriott
site permission, and opens one inactive owned tab at the official homepage. After
ordinary initial redirects it pins the full URL and document. It finds the uniquely
eligible visible Destination text input within eight seconds, focuses it, fills it
once with the native setter and sends one input event. If the first focus replaces
the input, it may focus the fresh eligible replacement once before filling. A second
focus-time replacement fails without entering text. It does not send synthetic
change or keyboard events, read control values, select options, open the calendar,
submit the form, activate the tab or focus Chrome. Later replacements are inspected
read-only within the original ten-second observation allowance.

The result preserves each declared public relationship separately, including finite
malformed, unresolved, excluded, mismatched or resolved status; one rejected
attribute cannot erase another. Explicitly linked public catalogs can be outside
the form. Options require exactly one resolved catalog and safe unique IDs.

The additional form scope is the nearest bounded public ancestor containing the
Destination input and a visible Find Hotels button. It excludes body/html, broad
subtrees, private/auth/history/saved/footer contexts, and arbitrarily associated
forms. It reports safe native form-control descriptors. Up to12 public candidate
controls are returned in this order: newly eligible descriptors anywhere in the
bounded light-DOM scan (`document-appeared`), explicitly linked public catalogs
(`aria-target`), then the captured form (`scope-descendant`). Candidates may lack IDs.
Marketing links or an Accordion button are generic controls, not verified destination
suggestions. No href, whole-container text, hidden content, HTML or application
payload is returned. A document-wide pre-fill baseline stores up to2048 unique
eligible descriptors independently of the output cap; overflow returns finite
`baseline-limit` before filling. Identity excludes relation and appeared, and
output is deduplicated by that identity. Moving a descriptor between containers
does not manufacture novelty. Newly visible or otherwise newly eligible controls
can appear; `document-appeared` always has appeared:true. Remounting alone with
the same descriptor does not establish novelty or a Miami match. Empty candidates
remain inconclusive because of eligibility filters and hydration timing.

`catalog` means public catalog options were captured. `structure` means bounded
structure and relationship status were captured, possibly with no usable form or
candidates. Both exit0 after owned cleanup; stdout reports scope and counts and
explicitly states what remains unverified. Neither proves accepted destination,
selection, calendar behavior, account readiness or hotel prices. The finite
scopeStatus distinguishes captured, unresolved, oversized, excluded and ambiguous
form scopes. Refusal/challenge, permissions, document changes, timeout/cancellation
and cleanup failures remain distinct; failures discard evidence. The full operation
has a45-second deadline plus bounded owned cleanup.

Sanitized evidence is saved owner-only in the OS temporary `hotel-dev-observations`
directory. There is no credential request, additional page, fallback navigation,
arbitrary selector/URL, asset request or automatic setup/browser launch. A consumer
uses this documented command once after a planned correction; returned controls
guide later freshly validated native selection and calendar work.

Portable regressions serialize the actual production page function with jsdom;
they do not contact Marriott or replace live acceptance:

```sh
node --import tsx --test packages/browser-extension/test/marriott-destination*.test.ts
```

Plan/spec `3.7-native-booking-diagnosis-r2` keeps these commands and adds bounded
failure information. Marriott reports finite diagnostic stages/reasons for input,
document and parsing failures, with no raw errors, metadata or values. Public
component IDs and provider branding do not alone make a search field private;
exported strings still pass independent privacy checks.

Hyatt may include supplemental diagnostics: control omission counts, visible
public custom-component tag names and descendant control counts, plus reasons
frame declarations were omitted. A visible public frame can report its declared
HTTPS origin only; hidden/private frames expose no origin. No frame content is
read. These samples share the existing evidence size bound and can be omitted to
preserve primary descriptors. Counts and declarations explain observation limits;
they do not prove booking readiness, account verification or prices.

Diagnostic interpretation: `authContext` includes conservative context-depth
rejections; `path-rejected` includes unsafe declaration origins as well as paths.
A `public` frame with null origin represents a blank/srcdoc declaration and makes
no claim about its loaded origin. Custom-host counts are structural descendants,
not a claim that every counted field is public, visible or ready for interaction.


## Temporary Hyatt active-tab comparison

Plan/spec `3.9-hyatt-active-comparison-r2` provides one development-only comparison
when the ordinary inactive observation misses a manually usable booking form.
It requires the existing Hotels connection and Hyatt site permission, as above.

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/entry.mts \
  --source hyatt --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --active-tab-check
```

The flag is Hyatt-only. Omit it for the unchanged ordinary inactive observation.
This mode creates one inactive owned tab, observes it, then briefly selects that
tab in its existing window. It does not bring the Chrome window forward, launch
a browser, log in, fill fields or submit a search. It waits up to eight seconds
in each observation period and preserves the same settled document and full URL
across the comparison. An unavailable prior active tab returns
`activation-unavailable` before selecting anything.

The tool restores the prior tab only if its own tab is still active and both tabs
remain in the original window. A user's intervening tab selection takes precedence.
It then closes only its owned tabs. The `comparison` field contains before counts
and layout, before/after document visibility, and the restoration outcome; the
normal `evidence` is the after sample. `restored` means the restoration update
fulfilled, not a guarantee that the tab remains active afterward. Interrupted,
unsettled or failed cleanup discards evidence and reports failure. Chrome's async
update requests cannot be cancelled, so a hung request can leave a late selection
effect; this must not be reported as successful restoration.

A hidden after sample is inconclusive about rendering. A visible after sample with
new controls supports state-dependent availability, but time and hydration also
changed. Identical samples establish only that this test did not expose the form.
None establishes account readiness, accepted search parameters or hotel prices.
Make one planned comparison; do not automatically repeat variants or ask for login
because the form is absent. This temporary flag will be removed or superseded by
the working native booking flow.

### Marriott readiness failure context

Plan/spec `3.11-marriott-same-document-failure-context-r3` extends the same Marriott destination command in Hotels0.1.29 (operation5). A terminal failure to locate an eligible destination field before any form action now attempts one bounded read of that same document before owned-tab cleanup. It preserves the original error and returns `failureContext` with `captured`, `pin-changed`, `timeout`, `read-failed` or `omitted-size`; unrelated outcomes carry null. There is no extra navigation, login or automatic retry.

A captured context contains the existing sanitized public entry evidence, including bounded leaf text and declared iframe origins when available. Document-title text is labelled as metadata; other captured text is visibly rendered. No values, account data, hidden text, HTML or frame contents are read into the report. Empty captured arrays mean the read succeeded without exportable records, not that the read failed or the site has no booking UI. Frame declarations and page size never classify a challenge. A recognized supplemental refusal is reported separately without replacing the original error.

The passive Marriott entry command shares these additional public fields. Hyatt behavior remains unchanged. These are development diagnostics; even useful failure context does not establish account readiness, query acceptance or hotel prices.

The0.1.29 fresh consumer exercised this capture on the actual failed Marriott
document:31 elements, no native/exported controls or public text, and one hidden
frame. It still returned input-readiness/input-missing and no destination choices
or prices. The hidden frame and small document do not establish a refusal or cause.


### Read an existing Marriott or Hyatt tab

For an explicitly requested development investigation, Hotels0.1.42 can inspect
one already-open Marriott or Hyatt tab using its current numeric browser tab ID. Follow
[plan/spec r1](../../docs/plans/hyatt-existing-entry.md). This is separate from creating a search
tab and does not attach the inspected page to an account profile.

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/entry.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --tab-id TAB_ID
```

Supply the explicit ID from current browser inventory; there is no personal or
active-tab default. Use `--source hyatt` for Hyatt. The option cannot be combined with
`--active-tab-check`, and is rejected before device access when malformed.
The existing Hotels connection and selected source site permission
(`https://www.marriott.com/*` or `https://www.hyatt.com/*`) are required. A
permission-required result means access is currently absent for this profile,
regardless of its history.

Discovery revision12 rejects older bundles before execution; global hello11 and
native capabilities remain unchanged by this reader. The tool reads current public
evidence once under a stable original document
and full-URL check, with a15-second overall limit. It does not create, navigate,
activate, focus, close or claim ownership of the selected tab. It never chooses a
replacement. Missing/changed/unavailable documents return a finite failure;
there is no login or automatic retry. Its `inspection: existing-tab` marker shows
which mode was requested, including on failure. No tab ID or URL is copied into
the sanitized result. Other user/site activity can still change the page.

Search controls show only that the reader can see a form in that current document;
they neither identify a new entry URL nor authorize interaction with the user tab.
No controls remains inconclusive about rendering or provider access. Aggregate
counts do not establish or exclude hydration. A newly opened reproduction has its
own document identity and cannot prove what the earlier manually usable page
exposed. Usable controls provide a contract for a native dated search; unchanged
limited evidence calls for targeted public booking-opener semantics from the normal
visible page before a correction. Make one planned read, record the result, and use concrete evidence for the next change.
Ordinary hotel prices still use the normal hotel skill and search command.

A fresh Hotels0.1.42 consumer passed this reader milestone through the documented
command: one actual live Hyatt read returned `ready/completed` with a
`search-term` text combobox, public check-in/checkout date buttons and `Find Hotels`
(ten descriptors, four search-related). The observed date labels were website
defaults; no submitted requested dates, account identity or prices were verified.
See the r1 plan's live acceptance record. Native dated pricing remains pending.


## Public static cache evidence

Plan/spec `docs/plans/marriott-cached-application.md` revision
`3.13-marriott-cached-application-r3` supports Marriott in Hotels0.1.85. Use the existing
Hotels connection and the source's existing site permission:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/static-cache.mts \
  --source marriott --profile PROFILE --connection-profile INSTALLED_PROFILE
```

Omit `--source` for the compatible Hyatt default, or pass `--source hyatt`.
Both profile arguments are explicit. No URL, script or tab input is supported.
Marriott requires cache capability2 from Hotels0.1.85 before tab creation;
`HOTEL_BROWSER_UPDATE_REQUIRED` means Reload the installed Hotels extension.

The command opens one owned inactive homepage tab and reads only its fixed public
script allowlist through native ISOLATED cache-only Fetch. Marriott reads its
same-build manifest followed by21 fixed application modules. Hyatt retains its
four fixed Bellhop modules. Misses report `unavailable` and never request network
revalidation or another route. Private/no-store responses, redirects, non-script
MIME, changed documents and invalid UTF8 are rejected. Limits are1MiB/file,
4MiB retained bodies and6MiB transport. Marriott's in-page read has30seconds;
each file has at most8seconds within the remaining allowance. Hyatt keeps its
existing per-file timing. The operation has60seconds plus separate bounded owned
tab cleanup. Timeout, cancellation, document change or cleanup failure discards
all bodies. A file exceeding the aggregate budget is omitted without losing
previous files; after the budget fills, later files are marked `too-large` without
body reads.

Output is a private temporary directory of decoded public scripts and a manifest
with source, status, URL, byte count and SHA256 provenance. A ready result with
some unavailable files can still provide useful evidence. No account state,
cookies, response headers or hotel prices are exported. Read the code as evidence;
do not execute it. Cached code retrieval does not establish a native search
contract or dated hotel-price acceptance. Make one planned call; missing code is
a research gap, not permission to retry the previously refused anonymous fetch.


Hotels0.1.85 fresh acceptance returned21/22 cached modules (1,081,645bytes) in
15.9seconds. The remaining application bundle exceeded1MiB/file. This establishes
partial public-code retrieval only; ordinary Marriott prices remain a separate
acceptance requirement.

## Marriott public native search

Plan/spec `docs/plans/marriott-native-search.md` revision
`3.15-marriott-native-search-r9` adds a fixed operation in Hotels0.1.39 with
independent native-search capability5.

Select-mode waits for the exact label under the existing ten-second catalog
deadline at 250ms, with one fill/event and at most one option click. An unresolved
selection reports `selectionReason`: `no-option`, `ambiguous`, `option-unusable`
or `post-click`; every other outcome has null. The concise CLI shows this reason.
Post-click verification keeps its existing two-second input readiness budget and
requires catalog dismissal only when the filled and selected labels normalize
equally. Post-click failure additionally supplies required `selectionEvidence`:
input-unavailable, catalog-invalid, value-mismatch or catalog-not-dismissed. Only
a mismatch may expose the bounded safe value from the existing getter on this
operation's own public destination field; unsafe values are null. Other outcomes/
reasons have null evidence. The CLI shows validated evidence concisely. These
fields do not identify the cause of the earlier live selection failure.
Submit-mode waits at most two seconds at 250ms within the global budget for its
own accepted destination field and unique visible public Find Hotels button.
Empty/temporarily absent/hidden/disabled input and missing/disabled button may
become ready; known private/action rejection, ambiguous visible candidates or
nonempty destination mismatch stop immediately. No additional fill/option click
or submit retry occurs. Benign blank label metadata may fall through to public
text; unsafe or oversized blank attributes reject. This may change observed
labels while preserving observer6 schema. Native submit injection is bounded
to eight seconds, capped by the operation deadline.

For an explicitly requested developer investigation, use the existing installed Hotels connection and Marriott site
permission:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/marriott-native-search.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --destination Miami --option-label 'MiamiFL, USA'
```

Marriott discovery composition includes a closed document path category and
bounded navigation type, redirect count, HTTP status and transfer category.
Unavailable navigation information is null. These fields read existing browser
performance entries without extra requests. The path category describes the
current URL; navigation metadata describes the initial document load, so client
routing can make them differ. A sparse HTTP-success document does not prove an
authentication failure or identify a challenge.

Supply the exact public option label from a current destination observation.
Labels are matched exactly within one freshly acquired declared catalog; runtime
option IDs are never caller inputs. Both source/profile pairs are explicit.
Unknown or old capabilities return an extension update instruction before tabs.

One owned inactive homepage tab receives a single destination fill and at most
one exact option click. Only a verified normalized comparison of that own-filled
public field permits one Find Hotels submission, with fresh privacy, public
form-action and original-document guards. Selection or submission is never
retried. Website default dates and occupancy are development evidence; this does
not apply or verify the user's requested stay. The operation takes at most
60seconds plus bounded owned-tab cleanup, with up to8seconds for post-submit
observation.

The private temporary JSON records selection verification, submission
acknowledgement and observed navigation separately. An unconfirmed submission
means zero or one click may have occurred. Its subsequent navigation does not
prove the click caused it. A settled same-origin result exports only a bounded
public pathname and parameter names/typed safe values. Opaque values and private
keys are omitted. A URL contract does not prove query acceptance or prices.
No permitted dates means date values are unavailable in this bounded projection;
it does not establish that dates are absent from the URL.

An unresolved selection or retained form returns only bounded public control
descriptors from the existing collector. Result-page text, links, scripts, prices
and account payloads are discarded. Off-origin/private routes, challenges,
refusals, changed documents and cleanup failures return finite failures.
Automatic authentication and calendar/guest manipulation are outside this
operation. Live acceptance remains separate from local regression fixtures.

A structural input-readiness failure preserves its original `site-changed`
selection outcome and diagnostic, with exactly one same-document context capture
from the original pin. `failureContext` reports captured, pin-changed, timeout,
read-failed or omitted-size. Captured context uses the existing sanitized public
page contract, including layout counts; it makes no claim about the failure's
cause. This readiness context is mutually exclusive with unresolved-form control
projection and navigated-result evidence. No further destination fill, option
click or submission follows that failure; cleanup failure keeps precedence.

To apply the same fixed public search to an explicitly selected current homepage
tab, append `--tab-id TAB_ID` to that command. IDs must use strict positive decimal
syntax in1–2147483647, without leading zeros, signs, fractional/scientific notation
or duplicates. Get the ID from current browser inventory; there is no active-tab
or personal default. The target must be the HTTPS Marriott homepage
with exact pathname `/` or its observed redirect `/default.mi`, with no userinfo, and must retain its complete href/document pin before
actions. Missing, wrong-route, pending or changed targets fail finitely; the
operation never creates or navigates a replacement in this mode.

The existing-tab path checks only scripting/site permission before its bounded
readiness checks. It does not create, query, update, activate or remove tabs; it
does not read/change windows or register ownership listeners. Its only interactions
are the same fixed destination fill, exact public option click and verified Find
Hotels submission. Native same-tab public navigation may follow submission. It
returns `inspection: existing-tab` without exporting the browser tab ID and leaves
the selected tab and its descendants open, including after failures. Omit
`--tab-id` to preserve the ordinary owned inactive-tab path and its cleanup.

There is no automatic foreground fallback. A separately prepared visible test
page requires the user's go-ahead under their quiet-browser preference. This
capability does not establish the cause of earlier minimal documents or a native
dated search contract; requested dates, accounts and prices remain unverified.

## Hyatt native public search investigation

Plan/spec [hyatt-native-search.md r3](../../docs/plans/hyatt-native-search.md) adds
one developer operation in Hotels0.1.45, negotiated independently as Hyatt-native
version2. It requires an explicit current tab ID for an operator-owned normal
Hyatt public page at `/` or `/loyalty/en-US`, with existing Hyatt site access.
There is no active-tab default, new tab, alternate URL or account attachment.

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/hyatt-native-search.mts \
  --source hyatt --profile PROFILE --destination 'Miami, FL, USA' \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --tab-id TAB_ID
```

This public-form engineering command fills the observed `search-term` input once.
A coherent offered catalog with exactly one normalized full-place match permits
one selection; unmatched choices return safe labels without submission. If the
bounded option-readiness period ends with no offered, pending or malformed
catalog, the tool may submit its own unchanged typed text. The resulting
provenance is `offered-option` or `typed-text`; the typed branch claims no resolved
destination. One associated `Find Hotels` click may navigate that supplied tab.
The tool does not create, query, activate, update, close or own tabs/windows.
The operator closes only its test tab and restores prior focus where appropriate.

The flow has60seconds overall, selection18seconds (input2/options10/accepted
value2), submit8seconds acknowledgement with2seconds internal readiness, and
post-submit settling12seconds; each bound is capped by remaining time. A lost
acknowledgement remains unconfirmed and is observed without replay. Two unchanged
original-document samples return `retained-form` (exit1), not a navigation success.
After a settled public result, the unchanged Hyatt reader runs once with original
result-document checks. Safe URL projection exports the actual public path,
bounded parameter names and classified date/count/submitted-destination values;
other values are redacted, fragments omitted and unsafe/sensitive parameter rows
omitted with a bounded count; those names and values are never exported.

The owner-only sanitized artifact and stdout retain stage/reason/elapsed failure
evidence, selection provenance and public form labels. `native-contract` exits0;
all finite failures, unmatched choices and retained forms exit1. This is native
contract exploration using website-default dates. It supplies no price quotes,
verified account identity, accepted requested dates or occupancy. Do not repeat
an unconfirmed submit or infer a dated result from URL values alone; rendered
proof remains required before designing ordinary requested-date pricing.

The r2 result guard accepts the observed `/search/hotels/en-US/<destination>`
route only after native submission. Its single segment must decode exactly once
and fully match this operation's supplied or selected destination; malformed
escapes, encoded separators, controls, residual percent and other locales fail.
The projection preserves the actual encoded pathname, including literal commas.
Initial entry and pre-submit checks remain restricted to the original public
entry document. The043 live call selected an offered place and submitted once,
but failed the earlier result-path guard; a subsequent reader captured public
result controls. Neither call establishes native contract or dated-price acceptance.

The r3 post-submit readiness check pins the exact full href and committed document,
accepting interactive/complete documents while browser tab status is loading.
Pending navigation still resets stability; two identical ready samples are needed
within the original bounds. Initial and pre-submit loading checks stay strict.
Both result-evidence guards require the same committed identity and never repin.
Failures at settling include a required nullable `diagnostic.settlingState` and
print a validated non-null value as `Last settling observation`: pending-navigation,
document-loading, awaiting-stability, tab-unavailable or read-timeout. This is the
last observed condition, not an asserted timeout cause; null means no observation.
The independent capability is2; older Hyatt capability1 rejects before page action.
No timeout extension or submit replay is added. The044 live call timed out after
one acknowledged submit; it established no native contract or requested-date prices.

## Marriott direct public-results experiment

Plan/spec `docs/plans/marriott-direct-results.md`, revision `direct-r10`, provides a
developer-only action under independent Marriott public-price capability12
(Hotels0.1.57).
Ordinary search now uses this direct public route under ordinary plan revision r5;
the developer command remains a separate diagnostic interface. Its shared reader
also requires the visible public results Destination field to match the full
requested place before any price can pass.

Use the existing installed Hotels connection and Marriott site permission:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/marriott-direct-results.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --destination 'Miami, FL, USA' \
  --check-in 2026-11-23 --check-out 2026-11-26 --adults 2
```

Inputs are explicit public destination, exact calendar dates,1–4adults and optional
`--scan-limit 1–40` (default40). One room, zero children and public cash are fixed.
The command owns one inactive tab, navigates once to the observed fixed public
results route with only known query fields, and closes only owned tabs. Unknown
opaque parameters are omitted; whether they are optional remains unverified.
No URL, selector, script or tab ID is accepted. No login, account recovery,
homepage fallback or foreground change is attempted.

The saved sanitized observation has kind `marriott-public-prices-direct-v1` and
echoes the validated request. It cannot claim native destination selection or
resolution: `resolvedDestination` remains null. A ready observation requires
exact URL plus rendered destination/date/guest agreement and paired public nightly
rate anchors. The finite `destinationProof` is verified, missing, ambiguous,
mismatch or unsafe; null means its check was not reached. No raw field value is
exported. Mismatch can reflect provider spelling and does not prove geocoding.
Incomplete rendering or proof failure returns an honest error with no prices,
without further reads or navigation. Direct stages are `direct-navigation` and
`direct-settle`; global60s and result-settling8s bounds remain unchanged.

Any displayed amounts are USD per room/night, from; stay total, taxes, fees, room
types, cancellation, identity and rate audience remain unverified. A developer
success does not establish ordinary search acceptance. Hotels054 passed the fresh
direct same-query example with ten prices; ordinary tool acceptance is pending.


## Hyatt requested-stay public prices

Plan/spec [hyatt-public-prices.md](../../docs/plans/hyatt-public-prices.md), revision
`hyatt-public-r10`, provides the shared reader for ordinary and developer modes in
Hotels0.1.58 (independent public-price capability10).

For a developer requested-stay test on an explicitly supplied normal Hyatt homepage:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/hyatt-public-prices.mts \
  --source hyatt --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --tab-id TAB_ID --destination 'Miami, FL, USA' \
  --check-in 2026-11-23 --check-out 2026-11-26 --adults 2
```

The supplied tab must start at the official HTTPS homepage `/` or `/loyalty/en-US`.
This mode performs one fixed requested-results navigation after checking that entry,
then reads public results using normal USD selection and guest disclosure; it
never creates, activates, closes or substitutes a tab.
The operator owns cleanup. Omit `--tab-id` only for the owned inactive developer
mode; ordinary questions use `npm run hotel -- search` instead. Inputs are one room,
1–4 adults, no children, cash/USD and exact dates; optional `--scan-limit` is1–40.

A sanitized private artifact records query, mode, finite proof states and bounded
public card evidence. No identity, total, fees or points are asserted. Price acceptance
requires independent rendered request agreement and room/adult/child counter proof,
explicit cash/selected USD and a public nightly unit. Missing proof is a failure,
not no availability. Test existing mode first, then the ordinary tool with the same
request in the same build; both must return verified prices before ordinary live
acceptance is claimed. No retry by switching browser mode or signing in.

Marriott direct-r2 also adds `directSettling` at the `direct-settle` diagnostic stage:
last observed state, iteration count and maximum observed read/pause durations.
These are observations, not timeout causes. Pause bounds match the remaining eight
seconds; JavaScript timers cannot guarantee wall-clock execution during suspension.
Other stages carry null. Ordinary Marriott routing remains unchanged.

Hotels047 preserves failed Hotels046 price acceptance and adds bounded Hyatt
public card/control structure evidence to the same observation, with no clicks
or selections. Diagnostic fragments are not accepted prices. Currency accessible
name and rendered content are separate; occupancy header and URL child evidence
are separate. The Marriott direct developer experiment confirms a ready result
with consecutive document reads before a polling pause (direct-r3); it retains
strict query/price proof and the existing deadlines. Neither change establishes
ordinary dated-price success until fresh live acceptance passes.

Hotels048 adds bounded public USD selection and room/adult/child disclosure for
Hyatt, with independent named-card evidence before selecting currency. The currency
choice may persist as a site preference. Missing or ambiguous proof remains a
failure, and the parent closes supplied test tabs. Marriott direct-r4 adds a bounded
readiness wait and explicitly distinguishes unparsed inventory from empty results.
Fresh price acceptance is still required; regression tests do not establish it.

Hotels049 preserves the Hyatt r3 operation/proof contract while allowing the
currency menu to hide its original opener. It still requires the same connected
public opener and visible USD confirmation after selection. Marriott direct-r5
(public-price capability6) preserves the direct price failure and optionally adds
one bounded existing public failure-context projection from its original document.
The developer stdout reports context status and layout counts; the private artifact
retains validated details. Capture failure, changed pins and short remaining time
never trigger a retry or replace the original pricing failure. Both fixes still
require fresh live acceptance; diagnostic context is not a price result.


Hotels050 implements Hyatt public r4: the read-only guest disclosure can follow
one nested public search-editor button (at most two clicks) before reading actual
room/adult/child counters. It does not change values or submit the editor. The
combined guest step has a6s limit within the unchanged60s search limit. A missing
or ambiguous counter still prevents prices; DOM changes are not labeled as a
provider refusal. Hotels050 Marriott direct-r6 (public capability7) reports the
last attempted price-read phase only if the read threw. This diagnostic identifies
an interrupted step, not its cause; routes, waits and r5 capture eligibility are
unchanged. Live acceptance must be established separately from these fixes.

Hotels051 adds Hyatt public r5: the guest reader recognizes the observed native
number-input names inside its proven public guest scope. Conflicting identities
remain ambiguous. A recognized but unreadable counter keeps its source with a
null value; this is diagnostic failure, not verified occupancy. Adults Per Room
can establish total adults only when actual rooms equals one.

Hotels051 also gives Marriott direct-r7 up to30seconds for public result hints,
within the same60second global limit and with a remaining-budget reserve. It
returns early when ready and keeps the same pinned document, query and price
checks. This bounded wait is not a retry or a foreground fallback.

Hotels052 adds finite Marriott boundary-failure evidence: the original pin reason,
an unconfirmed reader projection containing only counts/readiness, and a bounded
URL difference classification. No prices survive a failed final document check.
These diagnostics do not establish availability or authorize another login.

Hotels052 also allows up to12seconds for Hyatt guest disclosure within the same
overall60second limit. The timing change preserves the two-click and proof limits;
supplied-tab passes alone do not establish ordinary search acceptance.

Hyatt failure diagnostics may include a finite `read` observation: operation label,
underlying promise settlement at snapshot, elapsed age since call start and effective
budget. It adds no browser reads. Pending does not prove undispatched work; elapsed
is not time-to-settlement for a resolved/rejected call. No process or cause is
identified by these fields alone. Hotels056 removes the failed homepage trial.

### Temporary rendering baseline

`docs/plans/hotel-render-probe.md` revision `hotel-render-probe-r1` describes a
callback-delivery experiment, not a hotel-price command. Build its separate
worker with `node packages/browser-extension/build-render-probe.mjs`. It is never
included in the ordinary Hotels build. A developer must first prepare a private,
hash-checked backup and automatic exact restoration of the installed worker and
manifest; retain every permission, optional grant, extension key and connection.
The temporary build uses version0.1.59 only to trigger the existing reload flow.
Do not run an ordinary hotel job while this temporary worker is installed.

Start the host with explicit query and existing connection aliases, then reload
the temporary worker using the existing scoped reload page:

```sh
HOTEL_DEV_OBSERVATION=1 npx tsx scripts/hotel-observation/render-probe-host.mts \
  --profile PROFILE --connection-source hilton --connection-profile PROFILE \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 \
  --adults 2 --output /absolute/private/new-observation.json
```

It creates one inactive Hyatt tab through the normal lifecycle, samples independent
animation-frame and timer callbacks, and closes its owned tab. An observation with
zero callbacks can be valid; a missing sample is inconclusive. No prices, page
text, account data or credentials are read. Restore the exact prior extension in
`finally` even on failure and verify its provider-free Hyatt capability handshake.
The result does not establish the cause of a later price-reader failure or satisfy
ordinary hotel-search acceptance.

### Temporary Hyatt account identity proof

This developer-only check gates Hyatt saved-credential recovery. It does not read
or submit credentials. Build its separate worker with
`node packages/browser-extension/build-hyatt-account-identity.mjs`; the ordinary
Hotels build never includes it. The check opens one inactive owned Hyatt tab at
the fixed loyalty route, reads only exact allowlisted account labels twice on one
pinned document three seconds apart, and returns at most one salted `AccountProof`.
It never returns an account identifier, page text, HTML, cookies, storage, request
or response data. Ambiguity, navigation, challenge, refusal, cancellation or
uncertain cleanup returns no proof. An unavailable result establishes only that
the current bounded label set found no identity; it does not prove sign-out.

Before a live run, prepare a private automatic operator that:

1. Requires the expected installed Hotels release and saves the exact installed
   `worker.js` and `manifest.json` bytes in an owner-only temporary directory.
2. Hashes the device connection, account binding, suppression marker, config,
   instructions and extension UI assets. It must not print or copy their contents.
3. Starts `hyatt-account-identity-host.mts` with `HOTEL_DEV_OBSERVATION=1`, explicit
   target and connection aliases, a freshly generated 256-bit salt, and an absolute
   new owner-only output path.
4. Replaces only the installed worker and manifest version, preserving the exact
   extension key, permissions and optional origins, then uses the installed
   extension's scoped `reload.html` page. No ordinary hotel command may run while
   the temporary worker is installed.
5. In `finally`, restores the exact saved worker and manifest bytes, reloads the
   restored version, verifies every protected hash, and runs an ordinary account
   check through the restored worker. A normal authenticated result or the closed
   pre-existing `CREDENTIAL_RECOVERY_SUPPRESSED` policy outcome proves that the
   production protocol served the check; neither changes that policy. Restoration
   and that ordinary check are required even when the diagnostic fails.

The current device-specific private operator runs from the repository root as:

```sh
node .dev/run-hyatt-account-identity.mjs
```

It prints only the finite outcome, stage, candidate counts, cleanup status and
restoration status. A `stable-unique` result with confirmed cleanup and a successful
ordinary post-restore account check permits implementation of the separate Hyatt
credential-recovery path; it is not itself permission to submit a password. Any
other result requires a separately reviewed bounded diagnostic or a human fallback.

The identity component's direct regression command has 14 passing tests:

```sh
node --import tsx --test \
  scripts/hotel-observation/hyatt-account-identity-page.test.ts \
  scripts/hotel-observation/hyatt-account-identity-flow.test.ts
```

The broader focused command also includes the Hyatt recovery form and credential
worker suites; its current result is 19 passing tests and three intentional
browser-only skips. Run `npm run check`, `git diff --check`, and the dedicated build
before the live swap.

### Temporary Marriott account identity proof

This developer-only check validates Marriott's ordinary-Chrome account endpoint
before production attachment or Keychain recovery is enabled. Build its separate
worker with `node packages/browser-extension/build-marriott-account-identity.mjs`.
The ordinary Hotels build never includes it.

The check opens one inactive owned Marriott public-home tab. It accepts only the
root, `/default.mi`, or a locale `/xx-YY/default.mi` redirect without userinfo,
query, or fragment. In one pinned document it reads the fixed session endpoint,
the fixed user-details endpoint, then the session endpoint again. Both session
reads must say authenticated. The page hashes the bounded member number with the
request salt before returning; raw identity, bodies, cookies, tokens, page text,
HTML, storage and request bodies never leave the page. A second complete read
three seconds later must return the same digest, and cleanup must be confirmed.

Use a private operator with the same exact backup, temporary worker/version,
scoped reload, `finally` restoration, protected-state hashing and ordinary
post-restore account check described for the Hyatt probe. The current device
operator is `.dev/run-marriott-account-identity.mjs`. Its direct regressions are:

```sh
node --import tsx --test \
  scripts/hotel-observation/marriott-account-identity-page.test.ts \
  scripts/hotel-observation/marriott-account-identity-flow.test.ts
```

A `stable-unique` result with confirmed cleanup and exact restoration permits
production attach/check implementation. `signed-out` proves only the current
session state; it does not prove an account identity or authorize a credential
submission. Any other outcome remains diagnostic evidence only.

### Temporary public search-script catalog

`docs/plans/hotel-public-assets.md` (`hotel-public-assets-r1`) defines a developer-only
catalog of same-origin public JavaScript URLs loaded by an owned inactive Hyatt
search page. It reads no script bodies and performs no fetch. Build separately
with `node packages/browser-extension/build-public-assets.mjs`. It requires the
temporary worker and the exact backup/restore procedure in that plan; ordinary
installation and hotel search do not load it.

The temporary host requires `HOTEL_DEV_OBSERVATION=1` and explicit `--profile`,
`--connection-source hilton`, `--connection-profile`, `--destination`, `--check-in`,
`--check-out`, `--adults`, and an absolute, new `--output` file. Run
`scripts/hotel-observation/public-assets-host.mts` through the repository's tsx.
A `cataloged` result is diagnostic evidence only, including when empty. It does
not prove prices, full asset coverage, API availability or ordinary tool success.

Revision `hotel-public-assets-r2` adds a separate cache-only follow-up:
`node packages/browser-extension/build-public-assets-cache.mjs` builds the temporary
worker, and `scripts/hotel-observation/public-assets-cache-host.mts` uses the same
explicit arguments as the catalog host. Its five current route-script URLs are fixed from the revised live
catalog, not supplied by the caller. It uses native HTTP-cache-only retrieval,
never falls back to network, and reports unavailable/rejected files. Restore the
ordinary extension before inspecting captured source. Captured JavaScript is
untrusted data for static inspection; never evaluate it. A completed capture,
including all cache misses, does not establish prices or an API contract.

The temporary `flight-props-host.mts` and separately built `build-flight-props.mjs`
inspect initial Hyatt hotel data already present in a single owned inactive page.
See `docs/plans/hotel-flight-props.md` revision hotel-flight-props-r1. It accepts the
same explicit profile, connection and dated destination inputs as the public asset
collector, with a distinct handshake; no raw inline data is exported. This is a
bounded developer observation, not the ordinary hotel tool or a price acceptance.

## Marriott results catalog (temporary developer diagnostic)

Reference: [marriott-results-catalog-r1](../../docs/plans/marriott-results-catalog.md).
This separate temporary worker opens one owned inactive dated-results tab, samples
public asset URLs and fixed serialization/structure counters twice, and closes it.
It returns no hotel prices or account evidence. It neither loads nor evaluates
captured assets and never reads input values. A missing marker is only an absence
within the sampled window. Excluded URLs combine nonmatching and filtered entries.

Build with `node packages/browser-extension/build-marriott-results-catalog.mjs`.
The controlled operator must save exact working extension bytes, temporarily use
version0.1.66 without changing grants or configuration, then restore0.1.65 and
verify ordinary Hyatt capability11 even when the diagnostic fails. This developer
build is never used by ordinary setup. Do not run ordinary tools during the probe.

```bash
HOTEL_DEV_OBSERVATION=1 node --import tsx \
  scripts/hotel-observation/marriott-results-catalog-host.mts \
  --profile NAME --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 \
  --adults 2 --output /absolute/new-private-observation.json
```

The output path must be new. `cataloged` requires both guarded samples and owned
cleanup; other outcomes can retain only an earlier guarded historical sample.
Cancellation or failed cleanup clears all samples. This is investigation evidence,
not ordinary search acceptance or a reason to retry credentials.

## Marriott owned lifecycle comparison (temporary developer diagnostic)

`build-marriott-lifecycle.mjs` creates a separate worker that is never included in
ordinary Hotels setup or dispatch. It compares the current owned inactive results
tab with the same fixed results URL in a separate owned normal window created with
`focused:false`. It records a closed projection at settlement, +5 seconds,
+30 seconds and a final guard: structural discovery counts, readiness/visibility,
bounded script and hidden-frame counts, `__NEXT_DATA__` presence, the existing
sanitized initial price-read projection, T1 tab activation, and T2 window focus.
It returns no URLs, page text, form values, prices, cookies, storage, referrers,
headers, user-agent data or resource names.

Before running the reviewed operator, every existing normal Chrome window must be
outside fullscreen and locked fullscreen. The worker checks that condition before
creating either owned surface. The uniquely focused normal base window must have
valid geometry before either owned surface is created. T2 requests the shared
640×480 right-adjacent shape and must remain unfocused, `normal`, and within the
32-pixel size tolerance; position clamping is allowed. Other states or size drift
stop closed. After both documents settle, a pinned read records only each
document's closed visibility class. A non-visible T2 returns `document-hidden`
before layout or price reads, and `compared` requires settled T2 visibility
`visible`.

The result also retains a strict `settleProgress` class independently for T1 and
T2. Each leg can report only `not-started`, a pending tab or guard read, pending
navigation, unavailable or non-equivalent URL, unavailable or rejected guard,
awaiting stability, or `settled`. A settle timeout therefore identifies its last
closed pin/readiness boundary without returning a URL, document identifier,
browser error, or page data. It is diagnostic evidence and never triggers a retry.
Protocol v2 also retains only the last closed instability class per leg
(`document-changed`, `href-changed`, or `window-changed`) and a saturating count
from 0 through 64 after trusted equivalent guarded pins differ; it never exports
the changing document identifier, URL, window identifier, or raw error.

Build offline with `node packages/browser-extension/build-marriott-lifecycle.mjs`.
The host requires the same reviewed temporary worker backup/reload/restoration
procedure as the results catalog and these explicit arguments:

```bash
HOTEL_DEV_OBSERVATION=1 node --import tsx \
  scripts/hotel-observation/marriott-lifecycle-host.mts \
  --profile NAME --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --destination 'Miami, FL, USA' --check-in 2026-11-23 --check-out 2026-11-26 \
  --adults 2 --output /absolute/new-private-observation.json
```

The reviewed device-local operator is `.dev/run-marriott-lifecycle.mjs`. It backs
up the exact installed worker and manifest, requires the installed version to
match `manifest.hotel.json`, derives a bounded patch-plus-one temporary version,
applies only that worker through the scoped reload page, runs once, and restores
in `finally`. Before swapping bytes it reserves and prints an owner-only artifact
under Application Support `Personal Assistant/hotel-observations`; restoration or
post-restore verification failure does not delete a finite observation. It then
verifies the original bytes, hashes of protected connection/account files, and an
ordinary Hilton account check. Do not run the host directly on a loaded ordinary
worker or perform the temporary replacement by hand.

The output path must be new. The worker stops on activation/focus of the observed
owned surfaces, provider refusal, URL change, document replacement, deadline or
cleanup failure. It closes the T1 owned tab and removes the entire T2 window;
cleanup failure clears all samples. Its closed `diagnostic` object still preserves
the operation outcome plus a nullable T1 `tab-close-unconfirmed` reason and a
nullable T2 `window-unclaimed`, `window-remove-rejected`, or
`window-remove-unconfirmed` reason. These reasons contain no exception text or
browser data and do not authorize a retry. T2 removal uses bounded inventory
polling because Chrome can acknowledge removal before the window disappears. A
resolved or rejected remove counts as clean only after authoritative inventory
proves absence; persistent presence or inventory failure remains closed. This is
finite developer evidence only and
must not be run concurrently with ordinary hotel tools. It does not prove search,
account reuse, rates, or booking behavior.

## IHG entry branch diagnostic (developer only, protocol v2)

Reference: `docs/plans/hotel-everyday-chrome.md`,
`ihg-entry-branch-diagnostic-r2`. Build only with
`node packages/browser-extension/build-ihg-native-probe.mjs`. The explicit
`--mode entry-diagnostic` host variant accepts no destination, dates or adults.
It uses the native probe's same bounded entry guard and stability logic, then
stops after the pre-action document re-pin. Only finite branch classes are
exported, with at most sixteen samples. No query, form, embedded-state, account
or capture operation is reachable in this mode.

The host invocation under the reviewed temporary-install/restoration procedure is:

```bash
HOTEL_DEV_OBSERVATION=1 node --import tsx \
  scripts/hotel-observation/ihg-native-probe-host.mts \
  --mode entry-diagnostic --profile NAME \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --output /absolute/new-private-observation.json
```

The output must be a new private artifact. Restore the exact ordinary worker and
manifest and verify ordinary account operation afterward. This revision authorizes
one reviewed entry-only experiment, not a query retry. The separate native-query
request now requires `--mode native-query` and its existing dated query flags;
legacy v1 workers/requests are rejected. Ordinary extension capabilities are unchanged.

## IHG passive autocomplete structure (developer only, protocol v3)

Reference: `docs/plans/hotel-everyday-chrome.md`,
`ihg-autocomplete-structure-r2`. All native-probe modes now require worker/host
protocol v3. The new `--mode autocomplete-diagnostic` takes the same validated
destination/date/guest query flags as `native-query`, solely to run its unchanged
initial destination fill once. The fill is the last form mutation. Selection,
dates, guests, embedded/account state, capture and submission are unreachable.

After filling, a passive isolated observer samples the exact filled input and
document at approximately 0/1/5/14 seconds within 15 seconds. It reads only five
allowlisted fields plus the input reference from our operation-owned state, never
the stored query or selected destination. It returns finite structural classes
and bounded counts, never option labels, values, IDs, URLs or arbitrary attributes.
Mutation observation starts after the fill on the initial input-parent subtree and
explicitly linked containers. Later unlinked structures are not attributed to the
input. Up to four expanded/busy transitions and 256 mutation records/512 changed
nodes are retained; overflow stops as incomplete. Each sample scans at most 4096
elements and 512 matching structures. Hidden/unlinked/missing/incomplete evidence
does not authorize a selector change or another interaction.

Use the existing reviewed private-artifact and exact temporary-install/restoration
procedure for one run; this document is not a standalone installation command.
Restore the exact ordinary worker/manifest and signature afterward. No native-query
retry, automatic form repair or ordinary-search acceptance is part of this mode.

## IHG inactive direct-route viability (developer only, protocol v5)

Reference: `docs/plans/hotel-everyday-chrome.md`,
`ihg-direct-url-delta-r1`. All shared probe modes require v5. The explicit
`--mode direct-results-diagnostic` uses the same validated query flags to build
one fixed IHG dated-results URL and navigate one newly owned inactive tab once.
The original destination is unresolved. The fixed parameter inventory is qDest,
qCiD, qCoD, qCiMy, qCoMy, qAdlt, qRms, qChld, qRtP; qRtP is 6CBARC. USD remains
a request constraint with no encoded or verified currency claim.

The result records a finite route, exact-once parameter preservation states and
the existing reduced embedded JSON shape counts. It never exports the URL or
query values and keeps queryVerified false. Extra parameters, alternate URL
encodings, redirects, missing/changed/duplicate parameters stop without retry.
Fixed visible refusal markers are checked before and after the shape read; absence
of a marker is not proof of HTTP status or successful query acceptance. There are
no form, autocomplete, account SDK, capture, replay, property or price operations.

One reviewed run requires a live ordinary handshake before the temporary swap, a
new private artifact, exact worker/manifest restoration and ordinary signature
verification afterward. route-observed proves background route viability only;
destination, account, availability, currency and prices remain unverified.

## IHG document-start capture acceptance (developer only)

This one-run diagnostic tests whether the user's authenticated everyday-Chrome
IHG document issues the two already known catalog endpoints early enough for a
pre-boot observer to see them. It does not return or publish prices. The ordinary
Hotels worker, host protocol and build remain unchanged.

Build the two temporary files with:

```bash
node packages/browser-extension/build-ihg-document-capture-observation.mjs
```

The device-specific private operator performs the exact temporary swap and one
run:

```bash
node .dev/run-ihg-document-capture.mjs
```

It requires the expected installed release and an absent temporary capture file,
keeps the exact installed worker and manifest bytes in memory, hashes the worker and
the connection, IHG route, IHG binding, optional suppression state, and
manifest/config/UI assets, then starts the host. Chrome's LevelDB files are not
byte-hashed because an extension reload rewrites database bookkeeping even when
no key changes. The temporary worker only reads the existing installation ID;
the final ordinary account check verifies the semantic ownership state. Only after the host
is ready does it copy the dedicated worker and document-start bundle, bump only
the temporary manifest patch version, and use the installed extension's scoped
reload page. Its `finally` restores the worker and manifest byte-for-byte, deletes
the installed temporary capture bundle, reloads the
ordinary worker, verifies all protected hashes, and runs an ordinary IHG account
check. The check runs after confirmed restoration on every diagnostic outcome.
The finite observation is written directly to an owner-only device-local artifact
under `~/Library/Application Support/Personal Assistant/hotel-observations`, so a
restoration or post-restore verification error cannot erase the one-run evidence.
If the operator itself is forcibly killed, first restore/reload the ordinary
extension and close any leftover inactive IHG tab; do not repeat the diagnostic.

The worker requires the existing bound installation and a fresh matching IHG
account proof before and after capture. It creates one inactive owned tab, arms
one exact single-use marker for at most 120 seconds, registers a nonpersistent
MAIN-world document-start script, and observes only the fixed IHG hotel-info and
offers paths. The retained artifact is capped to endpoint state/status, exact
dates, counts and bounded hotel codes. It contains no bodies, headers, tokens,
cookies, credentials, account identity, URLs or price claims. Any active owned
tab, identity/route/connection/installation drift, document replacement,
unregister failure or owned-tab cleanup failure invalidates the evidence.

`captured` means one successful exact-date offers projection and one catalog
projection shared at least one bounded hotel code, followed by final account
proof and complete cleanup. It establishes only document-start capture viability.
Every other outcome is terminal for this one run; do not retry or vary the URL.
Do not run the host directly for the live acceptance and do not run an ordinary
hotel command while the temporary worker is installed.

## IHG unfocused-window document-start capture diagnostic

The developer-only capture is separate from ordinary hotel search and
from the inactive direct-navigation diagnostic. It creates one inactive
extension-owned IHG account tab in the uniquely focused normal base window,
verifies the bound account there, then moves that exact tab into a new
`focused:false`, `state:'normal'` everyday-Chrome window and re-verifies the
account. This diagnostic handoff tests whether the authenticated document can
survive the window boundary after a newly created IHG window was observed signed
out. It keeps the owned window unfocused for the rest of the run.
It never activates a user tab or focuses or raises the Chrome window. It drives
the fixed IHG form once, arms the temporary document-start observer before exactly
one submit, verifies the bound account again, unregisters the observer, and removes
the whole owned window.

Do not start the operator while any normal Chrome window is fullscreen or locked
fullscreen; that environment returns `window-environment-fullscreen` before an
owned window is created. The uniquely focused normal base window must have valid
geometry. The owned window requests the shared 640×480 right-adjacent shape and
must remain unfocused, `normal`, and within the 32-pixel size tolerance; position
clamping is allowed. Other states or size drift fail closed. After the
IHG document pin settles, one isolated read of `document.visibilityState` must be
`visible` before any form action or capture registration. A hidden document returns
`document-hidden` at `form`, without submission, registration, or replay.

The reduced artifact contains no prices, cookies, raw page data, endpoint URLs,
credentials, or account identifiers. Failed capture reports one closed gate:
`pin-null-route`, `pin-null-loading`, or `read-null`, plus before/after owned-window
state. A failed owned-window startup retains one closed operation reason and a
separate closed cleanup reason; neither includes exception text or browser data.
Refusal, unexpected focus, document replacement, uncertain cleanup, or account
drift stops the run without replaying submission.

Offline build and regression test (these do not install or contact IHG):

```sh
node packages/browser-extension/build-ihg-unfocused-window-capture-observation.mjs
node --import tsx --test scripts/hotel-observation/ihg-unfocused-window-capture-flow.test.ts
```

The reviewed one-run operator is shared with the inactive diagnostic and selects
this variant only when `IHG_UNFOCUSED_WINDOW_CAPTURE=1` is present. The handoff
and window are diagnostic-only and are not a proposed production search path.
The reviewed live handoff authenticated before the move and timed out only while
re-proving the same tab after the move. Do not repeat this diagnostic or adopt its
window lifecycle in production.

### Closed Chrome window-state probe

`build-window-state-probe.mjs` builds a separate developer-only worker that creates
one `focused:false`, `state:'normal'` window without provider navigation, form
actions, capture, or page reads. It takes one bounded normal-window snapshot and
exports only the created window's focus/state class, the uniquely focused normal
window's focus/state class or `none`/`ambiguous`, and the normal-window count. It
then removes the owned window and verifies absence. No tab, window identifier, URL,
title, page data, or raw error is retained. The existing private operator selects
this branch only with `IHG_WINDOW_STATE_PROBE=1`; exact restoration and the ordinary
post-restore IHG account check remain mandatory.

Protocol v3 requests one 640×480 extension-owned page immediately to the right
of the uniquely focused ordinary Chrome window. It accepts the visibility message
only after authoritative `focused:false`, `normal`, and bounded-size verification.
The diagnostic tolerates at most 32 pixels of browser-frame size adjustment;
Chrome may clamp the requested position to the available desktop. A hidden page
proves full occlusion, while a visible page proves the owned document can run
without focus. The user must
leave that region uncovered before any provider diagnostic uses the same geometry.

## IHG inactive list-surface observation (developer only, protocol v7)

Reference: `docs/plans/hotel-everyday-chrome.md`,
`ihg-list-surface-control-r1` and `ihg-hydration-root-r1`.
`--mode list-surface-diagnostic` reuses the
reviewed inactive direct route, refusal checks, embedded-state summary and final
document pin. It then passively samples the owned document at approximately
0/5/15/30 seconds. The closed result contains only bounded element, link,
progress, mutation and known IHG resource-endpoint counts. It never exports link
targets, property codes, text, form values, resource URLs or arbitrary attributes.

Protocol v7 tolerates only bounded same-Document root replacement and canonical
rewrites that preserve the exact allowlisted query inventory; every adopted root
is checked immediately for password or challenge context. The final tab URL and
document ID are revalidated before success. The diagnostic distinguishes a rendered property list, known hotel/offer network
activity, continuing page activity, a quiet surface and incomplete evidence.
None is a price or availability result. A password input, challenge frame,
cross-document replacement, terminal URL change, refusal marker, deadline or malformed result stops without
interaction or retry. Form, account, capture, property selection and price code
remain unreachable. Use the same private-artifact and exact temporary worker and
manifest restoration procedure. One source-reviewed run is permitted; ordinary
Hotels capabilities remain unchanged.

## Marriott inactive existing-window lifecycle diagnostic

The developer-only T1 diagnostic uses the exact silent production topology: one
extension-owned inactive Marriott results tab in the existing everyday Chrome
window. It never creates, focuses, moves, resizes, or removes a window and never
activates its tab. It samples the pinned document at settlement, five seconds,
thirty seconds, and final, retaining only bounded structural and price-count
projections. Known Marriott presentation-only URL variants (`deviceType`, `view`,
and literal `#/0/`) use the same closed comparator as production; any search
parameter, path, origin, unknown-query, document, focus, or activation change
stops closed. Cleanup is authoritative for the owned tab tree.

The first reviewed live run proved the destination and HTTP 200 response but
stopped after two samples because the diagnostic required byte-for-byte URL
equality. After aligning only that guard with the existing closed production
comparator, the reviewed follow-up completed all four samples. The hidden,
unfocused document reached ten paired price properties by thirty seconds and
remained stable at final. Exact extension restoration and the ordinary post-run
account check passed. A subsequent ordinary production Marriott search returned
ten real named Miami properties with nightly cash rates and owned cleanup. This
accepts the silent one-room USD public cash path; Marriott points, full stay
totals, fees, cancellation, and authenticated/member-rate audience remain
unverified.

## IHG public-asset cache diagnostic

`ihg-public-assets-cache-*` is a developer-only, fully silent diagnostic for the
authenticated IHG home document. It catalogs bounded public same-origin script
URLs and retrieves only bodies already available through native same-origin
`only-if-cached` fetches. It does not activate the owned tab, drive the search
form, load a results route, issue an intentional provider API request, or enter
ordinary hotel dispatch. The ignored `.dev/run-ihg-public-assets-cache.mjs`
operator is responsible for exclusive private output, exact worker/manifest
restoration, protected-state hash checks and a post-restore ordinary IHG account
check. Build and tests do not install or run the diagnostic.
