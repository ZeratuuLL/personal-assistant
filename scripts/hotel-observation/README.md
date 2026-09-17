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
`3.13-marriott-cached-application-r2` adds Marriott in Hotels0.1.31. Use the existing
Hotels connection and the source's existing site permission:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/static-cache.mts \
  --source marriott --profile PROFILE --connection-profile INSTALLED_PROFILE
```

Omit `--source` for the compatible Hyatt default, or pass `--source hyatt`.
Both profile arguments are explicit. No URL, script or tab input is supported.
Marriott requires the cache capability from Hotels0.1.31 before tab creation;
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

Plan/spec `docs/plans/marriott-direct-results.md`, revision `direct-r1`, adds a
developer-only action under independent Marriott public-price capability3.
Ordinary search retains its native homepage entry. Its shared price reader now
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
success does not establish ordinary search acceptance. Installation, actual-source
review and fresh live command acceptance remain pending until recorded in the spec.
