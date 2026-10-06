# Hyatt requested-stay public prices
Current revision: hyatt-public-r10 (bounded readiness amendment below). Original revision hyatt-public-r1. Status: jointly aligned by Codex and Claude Code; implementation authorized within existing task. This is a first cash slice of the four-provider goal, not a reduction of that goal.

## Objective and evidence
Hotels045 fresh native acceptance succeeded using an explicitly supplied normal Hyatt homepage: actual offered Miami, FL, USA, one submit, result /search/hotels/en-US/Miami%2C%20FL%2C%20USA. Observed query keys/values checkinDate2026-09-16, checkoutDate2026-09-17, rooms1, adults1; kids/rate/accessibilityCheck were present but untyped by our classifier, so their actual values remain unknown. The classifier omitted kids because its count-name pattern did not include that observed key. Rendered destination/full dates/one room-one guest match. Currency combobox, Points switch, named map labels with dollar amounts or Unavailable and distance, and View Rates links were observed. Amounts lack proven currency and unit; one-night default search cannot distinguish nightly from stay-total. See docs/plans/hyatt-native-search.md r3. Ordinary requested-stay prices and quiet fresh entry are unverified.

## Scope and contract
Implement the ordinary search/compare public cash slice plus a documented developer existing-tab mode, sharing ONE fixed URL builder, query contract, reader, result protocol and price normalizer. One room,1–4adults, no children, exact future dates, USD only. Arrival-window/filter/compare can reuse common orchestration after ordinary exact search works. No account identity assertion or credential recovery for this public slice; use explicit source/profile and saved explicit existing ordinary Chrome transport like Marriott. Do not create a dummy account or default personal profile. Unsupported multiroom/children/currency/points-only/mixed return explicit unsupported coverage/errors; default cash+points may return cash with points not attempted. Unknown fees, taxes, refund/room type, rate audience and stay totals remain unknown. Reward/mixed/multiroom remain later four-provider requirements.

Construct only the observed https://www.hyatt.com/search/hotels/en-US/<encoded requested destination> using URLSearchParams for checkinDate,checkoutDate,rooms=1,adults. Omit kids/rate/accessibilityCheck rather than guess. Validate real ISO dates/order, explicit safe destination/full place and input bounds before touching a tab. At results require exact same HTTPS origin/no userinfo/own-destination path, exactly one occurrence of each managed query key matching request. Require site-added kids=0 exactly once as occupancy evidence; other site-added values remain private/uninterpreted. No arbitrary caller URL/selector/script, URL replay, API call, navigation retry, login or challenge bypass.

Use an independent Hyatt public-price capability1/action search-hyatt-public-prices-v1 and distinct kind, without changing existing nativeHyatt2/globalhello11/Marriottnative5. Strict request/result matching includes input query and inspection mode, bounded safe evidence, positive finite amounts, per-property proof and no native-selection assertion from a constructed URL. Required failure data should name failed proof and stage, not turn missing information into success. Fresh/stale bundles fail before page actions.

## Two entry modes, one reader
Ordinary mode uses HotelTabs owned lifecycle: initialize selected allowed site/normal window, create one inactive about:blank tab, register ownership before website navigation, one fixed results URL update, cleanup only owned tab and descendants on all outcomes. Factor/reuse existing owner bookkeeping; no generic navigation method. No focus change/new browser process/window. Explicit developer existing-tab mode performs permission and exact supplied tab/document pin checks against conservative ENTRY paths / or /loyalty/en-US, then permits exactly one tabs.update on that supplied id to the fixed requested results URL. It has no create/query/activate/listener/close/window actions; the operator owns cleanup. Never infer an active tab or use this as ordinary foreground fallback. Result predicates apply only after that intentional navigation; never repin a failed pre-navigation guard.

Use committed-document readiness (interactive/complete) with exact fullhref checked inside an isolated injection and identity around it; tabs.status loading alone is not failure, pending replacement remains pending. Two equal ready href/document samples within a12second result observation window, capped by a60second global deadline; reads/pauses use remaining bounds. No timing increase/retry. After settling, exact before/after reader pins are terminal on change. A single guarded serialized reader traverses light/open-shadow composed public DOM with existing Hyatt visibility/private context/sensitive-form guards and fixed bounds; no frame/closedshadow/control secret reads or generic body export. Missing result hydration returns explicit proof failure, not a repeat navigation.

## Query and price proof
Require unique safe rendered destination header with full normalized request agreement, rendered full requested dates, one room and requested guest count. Also require the settled URL echoes adults=N and contains exactly one site-supplied kids=0: our builder omits kids, so this is a site response rather than a constructed assertion. Missing, duplicate or nonzero kids gives a finite occupancy proof failure for every adult count, including one; no single-guest inference exception. Add kids to the native observation classifier count-name pattern. Require the unique public Points switch exposes explicit false state (standard aria-checked/aria-pressed; absent state is missing, never off) and the public Currency combobox's selected visible text is USD or an exact member of a fixed unambiguous USD-name table (US Dollar, US Dollars, U.S. Dollar, U.S. Dollars). No fuzzy or symbol-only mapping. No clicking Points or currency. Do not infer USD from dollar sign or US location.

Parse known map accessible labels by anchored amount-or-Unavailable followed by numeric distance plus mi, preserving commas inside hotel names and allowing absent stars/reviews. Reject ambiguous anchors/unsafe labels or amounts. Never zip label and View Rates arrays. For a price, independently associate a bounded public semantic property card using the same exact safe property name and amount; require an explicit rendered per-night/average-night/per-room-night qualifier in that card or exactly one public list-level legend applying to that card set before assigning per_room_night. Record unitSource=card|list-legend. A legend must be within the same guarded result-list context, not arbitrary page text; conflicting unit statements invalidate proof. No unit inference from amount or single-night stay. Do not climb to document/html/body or accept a container spanning multiple properties; missing/ambiguous card/unit cannot yield an offer. View Rates path can be optional reference only if actually associated; otherwise use a safe query-derived public search reference without opaque parameters and without booking/reproducibility claim. Unavailable is the site's displayed inventory signal, not guaranteed lack of booking options.

Prices emit only after every query/payment/currency gate and each property unit gate passes. Partial valid properties may survive rejected cards with explicit coverage. If none passes, return pricing-unavailable or query-unverified as appropriate, no amounts represented as offers. Bound scans/defaultlimit40 and existing output size conventions. Common normalized HotelResult uses identity-unverified, rate audience unverified, explicit per-room-night scope, unknown total/charges/refunds and hard-budget exclusion when all-in cost cannot be verified. Preserve honest filters and coverage.

## Failure evidence
From the SAME guarded reader, return finite proof status verified/missing/mismatch/ambiguous/unsafe for destination, dates, occupancy, cash mode, currency and per-property unit/card. Include bounded counts of priced labels, Unavailable labels and View Rates links. Up to three safe public card excerpts surrounding an amount, maximum512characters each and2048total, may explain unit failure after the same composed visibility/account/private/sensitive-form checks; exclude form values, account areas, secrets, fullhref/HTML/scripts or broad page text. Missing suitable card means no excerpt, not wider scraping. No raw destination field values or account identity. Currency/points safe visible label/state may be returned as bounded public evidence for their own failed proof. Store developer sanitized artifact privately; ordinary tool errors give concise finite reasons and an actionable diagnostic reference, preserving this evidence without claiming prices.

## Sequence and verification
1. Both providers explicitly align on this revision, including the critique resolutions below. Integration references are listed below; implementation may proceed.
2. Implement source-specific reader/protocol/flow and ordinary explicit public route using existing host and lifecycle; developer CLI accepts supplied tab only for the finite existing mode. Keep other providers behavior and shared credential helper unchanged.
3. Meaningful serialized real-shape regressions: composedtree/query proofs, Points missing versus false, explicit USD versus bare dollar, commas/optional reviews/unavailable, exact name+amount card association, ambiguous/multiple/private/oversized contexts, rendered nightly qualifier required from card or uniquely scoped list legend, site-added kids=0 required even for one adult, no positional links, unknown fees/budgets. Flow tests both modes, entry/result split, exact identities, pending/loading resets, deadline/read/pause classification, one navigation, ownership/late cleanup and no unrelated actions. Host/worker capability/strict matching; ordinary wrapper/CLI/compare and unsupportedinputs before tab.
4. Appropriate focused tests, npm run check, npm run build:hotel-browser-extension, git diff --check; actual source review with Claude. Root installs Hotels046 with protected sharedruntime/account/connection hashes unchanged. No helper rebuild.
5. Same build, sequential live tests change one variable: fresh consumer existing-tab developer requested stay MiamiFLUSA Nov23–26,2026 twoadults1room cash FIRST. Parent creates/closes one explicitly authorized normal page. If reader succeeds, fresh subagent ordinary skill tool with SAME request via ownedinactive entry SECOND. Existing pass/ordinaryfailure isolates entry lifecycle from reader in that pair without claiming general cause. No ordinary completion before both pass; if failed, use returned finite evidence, no blind retry/login. Then broader four-provider acceptance/payment work remains.

## Decisions, alternatives, recovery
Separate release for reader and tab lifecycle rejected: sequential same-query tests in two finite modes isolate the variable without a second build. Original native current-date pipeline remains untouched. Opaque URL seed reuse rejected because values are unavailable and would reintroduce homepage submission; omit-and-prove is a testable hypothesis, not established optionality. Amounts with unverified currency/unit rejected because cross-provider comparison would be misleading. No propertyroom navigation before actual public card evidence requires it. Revert isolated Hyatt slice if wrong; do not fix website refusal by changing browsermode/fingerprint or reading credentials. Open risks: unknown omitted-parameter defaults, currency/switch state exposure, card/unit association, background entry, locale beyond observed en-US, providercanonicalization. Those must remain explicit failures until demonstrated.

## Integration references and alignment
Use source catalog/session validation, search dispatch before credential recovery, explicit source-owned public route patterned after marriott-public-route.ts, and independent host/worker public action. Extend HotelResult/offer validation and render/compare coverage narrowly for Hyatt; empty room metadata requires proved per-room-night public cash. Existing hard all-in budgets stay unverified. Sources/setup must report public-only capability and reject unavailable credential enrollment early. Original native flow remains otherwise unchanged.

Codex and Claude Code explicitly aligned on hyatt-public-r1. Critiques resolved: same release with sequential explicit-existing/owned tests; exact USD name table; card or uniquely scoped list legend; omitted kids plus site-supplied zero rather than assuming child state. We choose the conservative zero requirement at every adult count; the optional one-adult exception is not adopted. A Rooms & Guests disclosure click is deferred because popover shape and card unit are separate unknown contracts. If later needed, revise the plan: read prices first, then one bounded disclosure and exact document recheck; do not silently add it here. accessibilityCheck classification is optional and deferred; rate stays omitted. No unsupported success is introduced to satisfy acceptance.

## Implementation checkpoint: Hotels046
Implemented the two entry modes, shared proof reader, ordinary route/search/compare
integration, and documented developer command. Codex reviewed the implementation;
Claude Code reviewed the actual source and the final two-file delta and approved
one bounded live test with no remaining source blockers. The final delta handles
only the exact pre-navigation entry URL during settling and narrows map-label
candidate reads to public controls/explicit metadata. Neither change relaxes result
proof or the terminal evidence guards.

Validation: core reader/query/protocol/flow30/30, harness29/29, Hyatt host14/14 and
bundled worker2/2 passed. Other existing host cases passed in the earlier run;
the initially failing optional-tab request validation was fixed and retested.
Typecheck, extension build, skill validation and diff check passed. Mocked fixtures
are regression evidence only. Hotels046 installation preserved shared credential
runtime/account/connection hashes and the device extension identity; the installed
worker matched the build. Fresh requested-stay acceptance failed as recorded below.

## Hotels046 live outcome

A fresh consumer made the documented supplied-homepage request for Miami, FL,
USA, November 23–26, 2026, two adults/one room/cash. It returned query-unverified
at price-read/query-proof (exit 1). Reader diagnostic elapsed was 7,512 ms, stage
688 ms; wrapper wall time was 34.159 seconds. Destination, full dates and cash
mode were verified; the Points switch was off. Currency rendered as Hotel Currency
and was not verified as USD. Occupancy proof was missing: the site did not add
kids=0, refuting that hypothesis for this route. All 18 priced map labels lacked
accepted card association and unit evidence; 18 View Rates links and two
Unavailable labels were also observed. No price was accepted.

The parent closed its supplied test tab. No ordinary owned-tab acceptance followed
the failed first mode. These outcomes do not establish a login problem or lack of
availability. Card association ran independently of the currency/occupancy gates,
so its universal failure needs structural evidence before a reader correction.

## hyatt-public-r2 — actionable failure structure evidence

Status: Codex and Claude Code explicitly aligned on this identified revision,
including the critique resolutions below. Implementation authorized; r1 acceptance
remains failed. This is an investigation increment, not completion of public search.

Keep the same action, entry modes, one fixed navigation and all price gates. Add
one bounded structure diagnostic to the same guarded reader and closed protocol;
independent Hyatt public capability 1 becomes 2. Existing counts/proof meanings are
unchanged. No clicks, selections, extra navigation, broader timing, account reads
or credential recovery.

Sample at most three public candidate scopes. Report finite card rejection reasons
(no name seed, semantic scope, amount, rendering bound, context or ambiguity) and
whether exact safe bare hotel names occur in existing heading/anchor seeds or
alternate visible leaf/custom elements or explicit public metadata. Avoid generic
root/ancestor rendered-text sweeps. A sample may start at an exact name seed or an
independently accepted View Rates anchor: never zip map labels and links or imply
association from order. Record seed provenance and null property name unless
independent exact-name association is proved.

Each sample explores at most 12 ancestor levels, stopping before HTML/BODY,
private/sensitive context or multiple property scopes. Report tag/finite role,
name/rates/amount match counts and finite rejection/boundary reasons. A positively
public single-property scope can yield a small mini-tree and fragments limited to
exact known hotel names, dollar/USD amounts, nightly-unit phrases and View Rates.
A split price can record its separate currency symbol and a numeric fragment
matching the known map amount within an independently named candidate scope;
this establishes neither currency nor an accepted price.
Do not export whole rejected text, arbitrary attributes/classes/IDs, control
values, full hrefs, HTML, body text, account content or hidden/closed-root content.
A fragment is diagnostic evidence, never an offer. At most three 512-character
excerpts, combined at most 2,048 characters, retain existing privacy checks.

Hard additional diagnostic work budgets: at most 4,096 public candidate checks,
96 bounded rendered-text calls (each existing 256-node/2,048-raw-character bound),
and 256 fragment/mini-tree nodes total. At most three ladders/36 levels total.
Report truncation when the diagnostic budget is exhausted; do not change the
existing price scan counts or silently expand its bounds.

For the unique public Currency and Rooms & Guests controls, record tag/finite
role, safe accessible name separately from rendered text, native-select identity,
standard expanded/haspopup state and same-safe-context active-descendant presence
and safe visible content. Occupancy separately reports the existing header proof
and kids missing/zero/nonzero/duplicate. For Currency aria-controls/aria-owns,
record whether a referenced listbox exists and is public and visible, its bounded
option count and whether safe visible option text contains an exact existing USD
name. No hidden option sweep or option/control values. An absent or hidden listbox
remains an explicit observation, not evidence that no options exist.

Verification: serialized real-shape regression failures expose useful provenance
and structure even without original name seeds or with overlong cards. Test
private/hidden/multiproperty stops, work/output caps, unchanged offer gates/counts,
closed-schema malformed evidence and capability rejection. Run affected suites,
typecheck, Hotels extension build, diff check and actual-source Claude review.
Install Hotels047 preserving shared credential/device state. One fresh supplied-
page command repeats the same requested stay and records failure evidence. An
expected proof failure passes only this diagnostic investigation, never price
acceptance. Then design any reader/selection correction from actual structures;
ordinary owned-tab acceptance still requires successful requested prices.

Critiques resolved: Hotel Currency is rendered content, distinct from accessible
name Currency; no inference of USD or mere labeling bug. Site-added kids=0 is
refuted for the observed route. Added visible controlled-listbox evidence, explicit
work budgets and unchanged count semantics. The likely next step is a separately
aligned bounded currency choice and guest disclosure against observed controls;
read-only evidence is not a permanent product restriction. Existing authorization
covers ordinary public search interactions when their concrete behavior is known.
Recovery: revert this isolated evidence increment; never relax price proof to
relabel failed acceptance.

## Hotels047 implementation and review checkpoint

Implemented r2 in the existing serialized page reader and closed protocol. Local
card exploration starts from original name seeds or independent Rates anchors,
climbs past Rates-only wrappers, and records explicit provenance. Separate symbol
and exact known numeric amount fragments are diagnostic only. Card scoping and
control options use bounded local walks; unrelated page prefixes do not consume
a global name-index sweep. Offer gates and entry lifecycle remain unchanged.

Root and Claude Code reviewed the actual 046-to-047 source delta and approved it
with no blockers. Core reader/protocol/flow 42/42 and shared host/bundled worker
17/17 passed. Harness tests passed 9/10 initially; the ordinary CLI fixture lost
its helper import when serializing its synthetic response. After restoring that
import and its fixture module resolution, the affected ordinary CLI test passed
1/1. This was a test-fixture correction, not a provider or production failure.
Typecheck, hotel-only extension build and diff checks passed. Reviewed production
hashes were verified before installation. Hotels047 installation preserved the
shared credential runtime/account/connection state and device identity; installed
worker bytes matched the build. Fresh live outcomes are recorded below.

Nonblocking review suggestions: skip structure collection on successful price
results when optimizing later, and remove unused alternate-name seed enum values
if no producer needs them. Neither alters current failed price acceptance.

## Hotels047 live outcome

The fresh supplied-page request still failed price acceptance: query-unverified
(exit 1), elapsed 7,710 ms, reader stage 265 ms, wrapper wall time 17.610 seconds.
Destination/dates/cash were verified; the one-room/two-guest header was verified
but zero-child URL proof was missing. Currency is a button with role combobox,
accessible name Currency, rendered Hotel Currency, expanded false, and no visible
controlled listbox. Rooms & Guests is a button exposing haspopup dialog.

Eighteen priced labels and Rates links still yielded no accepted card pairings.
Three independently sampled Rates neighborhoods now show dollar amounts beside
/Night, but no property name: the walk stopped at the inner price panel. These
are useful unit/structure observations, not offers, USD proof or name association.
The next reader correction must continue toward the enclosing named card and
resolve currency/guest controls through ordinary public UI. No assumption of
array ordering is justified. The parent closed its own test tab after the run.

## hyatt-public-r3 — normal currency and guest controls, named rate cards

Status: Codex and Claude Code jointly aligned on this revision before implementation.
This supersedes r1's no-click currency restriction and URL-only zero-child proof;
those experiments failed on the actual page. The four-provider goal is unchanged.

The 047 reader saw a collapsed Currency combobox showing Hotel Currency and no
visible controlled list, not proof that options do not exist elsewhere in the DOM.
It saw public Rooms & Guests with haspopup dialog, and Rates price panels with
amount and /Night but no hotel name. The current walk stops too early. Longer
card text exceeding the old rendering limit is a possible contributor, not an
established sole cause. No scheduling root cause is established.

Run these bounded stages in both existing-tab and ordinary owned-tab modes, under
the existing 60-second global limit and fixed per-injection limits:

1. After the existing fixed navigation/settle and exact query/document guards,
   read binding evidence (pass A). Emit no offers from this pass. Start at actual
   accepted /shop/rooms/<code> Rates anchors and climb beyond an inner price panel
   until exactly one distinct known map hotel name, its matching amount and an
   explicit nightly unit share a public enclosing card. Never zip arrays. Inspect
   bounded visible leaf content or explicit public metadata instead of requiring
   all card text to fit 512 characters. Stop before BODY/HTML, private/sensitive
   context, multiple property names or work bounds. Keep the 12-level cap and
   failure ladder, recording nullable nameLevel/amountLevel/unitLevel provenance.
   A failed currency operation must still return this independent binding evidence.
2. If the unique public Currency combobox already explicitly displays USD, skip
   selection. Otherwise one fixed guarded async injection records currently visible
   public option lists, clicks that unique Currency combobox once, waits within
   its existing injection deadline, then identifies exactly one newly visible
   public list. Within that list, re-acquire exactly one option matching the fixed
   USD-name table (including United States Dollar), re-check context/uniqueness
   with no awaited gap and click once. Do not transfer element identities/selectors
   across injections. No match, ambiguous matches, unknown shape, changed context,
   refusal or exhausted deadline yields finite evidence and no forced choice.
   Confirm the displayed selection is explicitly USD; a dollar symbol is insufficient.
   This ordinary currency choice may persist as a site preference; report that
   possibility with the operation's result, without exposing account content.
3. A tool-initiated currency change may establish a new settled pin B after its
   own bounded two-sample settle. B must still satisfy the exact same requested
   destination, checkinDate, checkoutDate, rooms and adults URL predicate. A failed
   guard never permits re-pinning or a recovery probe. Prices are then re-read
   against B (pass B); pass A prices never become offers after a later state change.
4. Capture price bindings before clicking the unique public Rooms & Guests control
   once. Read the newly disclosed public counter context without changing values,
   submitting or clicking Apply/Done/close. Require unambiguous Rooms=1,
   Adults=requested and Children=0 from native number inputs, aria-valuenow, or a
   visible counter correctly associated with its label and controls. Age limits
   and header guest totals cannot stand in for counters. Missing/ambiguous shapes
   return bounded counter-row evidence, not an inferred zero. Require the same
   requested query and document after disclosure. Existing query/date/cash/currency
   and per-property gates plus these counter proofs are required before offers.
   A missing URL kids key is allowed only when counter proof is complete; an explicit
   conflicting or duplicate kids value remains a failure.
5. Ordinary ownership closes the task's tab on every outcome, including its open
   guest dialog. Supplied engineering tabs remain parent-owned for cleanup. No
   activation, broad browser inventory, new browser/window, extra navigation,
   login, credentials, arbitrary script/selector/URL or challenge bypass is added.

Hyatt public capability advances 2 to 3; original native/global/other provider
capabilities are unaffected. Keep a small fixed operation set, fixed selectors
and explicit protocol evidence. Bounded safe option/counter evidence may report
public labels and numeric occupancy state, never secret values, account details,
full URLs, generic body/HTML dumps, or unrelated/private contexts. Preserve existing
size/work budgets, unknown fees/refunds/totals, hard-budget exclusions, and cash-only
one-room scope. Unsupported inputs remain explicit. Add finite stage failures and
concise ordinary rendering so consumers can act without reading implementation.

Verification includes actual serialized page fixtures for the observed DIV price
panel and enclosing named cards, long promotional card content, split amounts,
multiple names/amounts/units and context/budget failures; USD selection already-set,
portal/new-list association, wrong/duplicate options, async hydration/context/deadline
failure, exactly bounded clicks and no selector replay; genuine room/adult/child
counter association versus age text, unknown/ambiguous controls and overlays;
staged pin changes allowed only after a successful intentional operation, no re-pin
on failed guard, no offer from pass A or incomplete guests, and cleanup in both
entry modes. Run focused browser/harness/host tests, typecheck, hotel extension build
and diff checks. Root plus Claude review actual source. Preserve installed shared
credential runtime/account/connection hashes. Fresh subagent repeats the documented
same-query supplied-page request, parent cleans up, and only after prices pass,
a fresh ordinary tool request tests the quiet owned mode. Remaining providers,
payment modes and cross-provider comparison still require live acceptance.

Critiques resolved before implementation: add independent pass A so failed currency
selection cannot conceal card-binding progress; perform open/find/select in one
injection with same-injection newly-visible-list ownership; explicitly permit
post-operation query-preserving re-pin, never post-guard failure. Codex accepts
these Claude corrections and both align on hyatt-public-r3 as recorded here.

### Hotels048 implementation checkpoint

Implemented r3 with separate fixed currency and guest injections, binding evidence
before currency selection and a fresh price read afterwards. Prices become offers
only after the actual guest counters and all existing proofs pass. Root review
corrected modal background handling, the single stage reserve, truthful selection
side effects, outcome propagation, ambiguity checks beyond the scan limit and
split-money fragment reuse across ancestor scopes before freezing the source.

Core regressions pass 41/41; serialized currency/guest controls pass 26/26; ordinary
and developer wrappers pass 11/11; transport and actual bundled-router checks pass
18/18. Typecheck, hotel extension build and diff check pass. Root verified frozen
production bytes before installation. Claude actual-source review is clear with no blocking findings;
Hotels048 is installed; its bundle matches the reviewed build and the shared
worker/helper/account/connection hashes are unchanged. Live requested-price
acceptance is pending; the previous Hotels047 attempt failed. The full four-provider goal remains
incomplete regardless of these regression checks.

### Hotels048 live result and r3 currency repair

Fresh supplied-page acceptance on the unchanged Miami Nov23–26, 2026, two-adult
request failed at currency/query-proof. Binding pass A now associates17 properties
from18 priced labels with public nightly units, but these remain diagnostic
bindings, not accepted offers. Currency opened and returned unverified/context
with no option evidence or selection; guest disclosure did not run. The parent
closed its sole test tab. Ordinary mode acceptance remains pending.

Within the existing r3 normal currency-selection contract, inspect and regression
test the captured opener's visibility/identity guard after opening the menu. Like
the guest disclosure, a public overlay may hide its background opener. The result
establishes a guard failure, not that this is its live cause. Any repair must keep
the original connected, same-document public opener and unique newly visible
public list association; no replacement control, extra click, selector guessing,
guard-failure re-pin, or acceptance without visible confirmed USD. Document source
review and fresh same-query acceptance separately from fixtures.

The r3 currency repair reproduces the exact failure shape against the old source
in a serialized modal fixture and passes after allowing its original public
opener to remain hidden while the newly disclosed list is active. Removal,
replacement, private context and competing controls still fail. Confirmation
requires the same opener visibly showing USD. Root and Claude reviewed the actual
two-file change with no blocking findings;29/29 currency/guest regressions and
typecheck pass. Live cause and requested-price acceptance remain unverified until
Hotels049 is installed and the fresh same-query request runs.

Hotels049 is now installed and its bundle matches the source-reviewed build.
Saved connection, account, shared worker and helper hashes are unchanged. The
fresh same-query supplied-page consumer is running; no live success is claimed
from the fixture or installation checks.


## hyatt-public-r4 — follow the observed two-step guest disclosure

Status: Codex and Claude Code explicitly aligned before implementation; Hotels050
implementation and live acceptance pending. Extends r3; the four-provider scope
and previous failed acceptance results remain unchanged.

Hotels049 selected and confirmed United States Dollar on the fresh supplied-page
Miami, FL, USA November23–26,2026 two-adult/one-room request, then failed in guests
with opened=true/site-changed/context. The flow mislabeled this as refusal.
Its17 property/nightly bindings are diagnostic, not offers. A separate same-query
engineering read followed by the existing public entry reader showed that the
first Rooms & Guests click opens a search editor containing a second Rooms &
Guests button, search-term destination input, check-in/out controls and Update
Search. The observed nested button ID was room-guests-dropdown-toggle. The capped
control list did not include counters; that does not establish their absence.
Both parent-owned test tabs were closed. Ordinary price acceptance is pending.

Retain all r3 query, currency, card/unit and actual-counter proofs. The fixed guest
injection may make at most two normal clicks in one pinned document. Preserve the
existing direct one-click counter-disclosure path. For the observed search-editor
path, identify exactly one newly visible Rooms & Guests button, absent before the
first click, in a bounded public editor scope associated with the observed
search-term input, check-in/out buttons and Update Search. The nested button's ID
is evidence, not a required selector. Capture actual control/context identities
within this injection. Require only the expected original connected public
control (possibly hidden) plus this unique nested control; reject replacements,
competing controls and private context. Never use BODY/HTML as an editor scope.
After the second click read existing actual-counter proof only from a uniquely
associated newly visible/controlled public scope. Its live counter shape remains
unknown: do not invent counter selectors or substitute summary text as proof.

No guest value changes, Update Search/Apply/Done/Close actions, navigation, re-pin,
retry, focus or authentication. Increase guest outer injection, supplied deadline
and in-page deadline validation together from4s to6s, keeping one500ms reserve and
the60s global deadline. This accommodates two disclosures and repeated composed
scans; the observed first-step failure took1334ms on5048 elements/219 open-shadow
hosts. No other timeout or interaction limit changes.

Expected ambiguity returns finite unverified reasons with honest opened state;
it must not throw into the unexpected/boundary catch. Preserve safely collected
counter rows on these expected ambiguity returns and timeout only. Clear rows and
counts for document change, refusal, private boundaries or unexpected exception.
Rows are diagnostic unless outcome is verified. Missing/ambiguous rows are evidence
only after a valid public counter scope was inspected. Map site-changed/document
to document-changed and site-changed/context to page-invalid, never refusal.
Independent public Hyatt capability advances3 to4; guest fields stay unchanged.

Implementation: adjust the guest injectable and serialized regressions, then its
flow bounds/reasons and capability integration. Review actual source with Claude,
run focused controls/flow/protocol/wrapper/transport tests, npm run check,
npm run build:hotel-browser-extension and git diff --check. Preserve protected
shared credential runtime and saved account/connection/config files at install.
Tests cover observed two-step and original direct shapes, maximum two clicks,
partial-step failure, duplicate/replaced/private controls, changed document,
deadline, no value edits/submission, safe evidence preservation and wrong-document
clearing. Fresh subagent runs the documented supplied-page same-query request;
parent closes that owned page. Only after prices pass, run a fresh ordinary quiet
same-query skill request. Diagnostics/fixtures do not establish acceptance.

Critiques resolved: co-located new control instead of brittle ID selection; strict
scoped identity/uniqueness; measured6s combined budget; cause-sensitive preservation
of safe diagnostic evidence; no absolute absence claim from a capped projection.
Both providers explicitly align on this revision. If the actual counter shape
remains unsupported, return the finite failure and inspect existing public
metadata; do not widen to unrelated/private scopes. Recovery is reverting the
isolated disclosure change. Points/multiroom/fees and cross-provider acceptance
remain unmet requirements, not deleted requirements.

## hyatt-public-r5 — observed native guest counter identities

Status: Codex and Claude Code jointly aligned before implementation. Extends r4;
Hotels050 acceptance failed, and the four-provider goal remains incomplete.

Hotels050 reached the two-step guest panel and confirmed USD, but returned missing
Rooms, Adults and Children. A same-panel public observation showed native number
inputs named num-rooms, num-adults and num-children, with labels Rooms, Adults Per
Room and Children. The adult alias is unsupported. Missing Rooms/Children may be
association or unreadable values; the old diagnostic conflates these conditions.

Within the already proven, visible, public guest scope only, recognize those three
exact native number-input names as provider-specific identities, and recognize the
exact Adults Per Room label. Reject conflicting recognized label/name identities
and duplicate counters as ambiguous; never override one with another. Retain all
scope, document, privacy and integer/aria-valuenow consistency guards. Read values
only after identity proof. No new selectors inferred from IDs, broader containers,
placeholder guesses, value edits, submissions, focus changes or credential work.
Adults Per Room may establish the requested total only when the actual rooms
counter is exactly one; missing or different rooms cannot yield verified occupancy.
This slice remains single-room. Preserve the actual source for a recognized but
unreadable counter with value:null, distinguishing it from absent identity; both
remain failures. Independent Hyatt public capability advances4 to5. No new fields.

Implement the counter identity/source correction and serialized regressions for
observed inputs, label/name conflicts, duplicates, private/out-of-scope fields,
malformed/inconsistent values and one-room dependency. Review actual changes with
Claude, run focused controls/flow/transport tests, typecheck/build and diff check.
Install Hotels051 preserving shared runtime/account/connection state. A fresh
subagent must run the same supplied-page dated request; only if prices pass, run
the ordinary quiet skill call. Mocked tests or clearer failures do not pass live
acceptance. If still missing, use the finite evidence rather than broadening scope.

Critique resolution: distinguish identity absence from unreadable values; explicit
one-room dependency for the per-room adult label; capability bump despite stable
field list. Codex accepts all three corrections. Both providers align on r5.

Hotels050 live checkpoint: fresh supplied-page request Miami, FL, USA,
November23–26,2026,2adults1room cash failed at guests/deadline. Both disclosures
opened; USD confirmed; three diagnostic rows missing.17 property bindings remain
unaccepted. Parent closed the supplied tab. No ordinary acceptance followed.

Hotels051 r5 source review: Codex inspected the two-file delta and Claude reviewed
it with no blocking findings.48/48 serialized guest/currency checks pass. The
43 reader/flow checks had one stale capability assertion; it was corrected to5
and that check passed, while the other42 had passed.11 harness and39 shared
transport checks plus2 bundled worker checks pass. Combined typecheck/build/diff
checks pass. Installed051 preserves protected shared runtime/account/connection
hashes. Live requested-price acceptance remains pending. A conflicting control
marks all recognized kinds involved ambiguous, even when another clean counter
exists; diagnostic ambiguity must not be misread as one specific field failure.

Hotels051 supplied-page live result: a fresh consumer ran the documented request
for Miami, FL, USA, November23–26,2026,2adults/1room/cash. Exit0, wall26.717s;
all five query/payment/currency proofs verified and actual guest counters1/2/0.
The reader returned17 named USD per-room-night prices, rejecting one card.
Examples: Hyatt Place Miami Airport-East108USD/night and Hyatt Regency Miami
199USD/night. Stay totals, taxes/fees, refunds and account identity remain unknown.
The parent closed only the supplied test tab. A separate fresh ordinary skill
consumer is now testing the same request with owned inactive-tab lifecycle.
The supplied-page pass alone is not ordinary acceptance or four-provider completion.

## hyatt-public-r6 — tolerate delayed guest disclosure on ordinary entry

Status: Codex and Claude Code jointly aligned before implementation. Hotels052
pending. The ordinary051 skill call failed guests/deadline at6,007ms with
operations.guests:null; the outer timeout fired before a guest operation returned.
Afterward, a supplied-page test using an inactive homepage tab passed17 prices and
all proofs without activation. The parent closed it. Thus supplied active and
inactive paths work; ordinary newly created direct-results entry remains failed.
This suggests entry/hydration/timing differences, without establishing the cause.

Change guest timing only: outer bound, passed in-page deadline and injectable
deadline-input maximum all move6s to12s. Internal reserve moves500ms to1500ms
as defensive headroom; it is not established as the fix. Keep global60s, max2
clicks,100ms pause, actual-counter proof, privacy/document/scope guards and
cleanup unchanged. No homepage warmup, retry, foreground action, visibility
change, browser flag or animation shim. Public capability5 to6; no new fields.
Chrome's timer guidance explains why100ms is not a guaranteed callback time,
but does not establish this failure's cause:
https://developer.chrome.com/blog/timer-throttling-in-chrome-88

Test second-disclosure readiness after6s,100ms timers delivered at1000ms intervals,
and finite in-page timeout before the outer bound under these tested schedules.
The failure path should return an operation with honest available rows, rather
than lose all progress; missing scope may still mean empty rows. Browser suspension
beyond any reserve can still produce an outer timeout, and is not a diagnostic
pass. Preserve short remaining-global-budget behavior and all action limits.
Source review, focused tests/typecheck/build, protected-state installation, then
a fresh ordinary same-query skill call FIRST. Actual returned prices and ordinary
owned-tab cleanup are required for that slice's acceptance. Clearer timeout
evidence is useful but cannot satisfy hotel-price acceptance or the broader goal.

Critiques resolved: all three budget sites move together, reserve is defensive
rather than a proven cause, and finite failure return is an explicit regression/
diagnostic requirement. Both providers align.12s is a bounded tolerance choice,
not a measured provider latency guarantee.

Hotels052 r6 review/build checkpoint: Codex inspected the frozen three-file timing
delta and Claude reviewed it with no blocking findings.74/74 focused controls/
flow checks pass. Two initial fixture-only timing failures were corrected; source
was unchanged between runs.41 shared transport and2 bundled worker checks pass.
Final typecheck/build/diff checks pass. All reviewed source hashes were verified
at installation; protected runtime/account/connection files stayed unchanged.
The installed bundle matches the build. Fresh ordinary same-query acceptance is
running. With under1500ms remaining, disclosure now returns timeout before clicking;
that conservative outcome is not evidence of a site problem.


## hyatt-public-r7 — bound and reduce synchronous guest-reader work

Status: Codex and Claude Code jointly aligned before implementation. Extends r6;
Hotels052 ordinary acceptance failed again, with no guest operation returned.
The guest stage includes its pre-read document checks, so its19,546ms elapsed
is not itself proof of a broken12s injected-operation timeout.

An isolated real-clock test of the current serialized reader demonstrates a
synchronous deadline gap:13,665 public elements/21,470 nodes returned at13.461s
against a12s budget, with104,041 style calls in one13.427s unguarded span.
A5,055-element fixture returned timeout at10.744s after three unguarded spans
of4.056/2.848/3.780s, each about38,441 style calls. These synthetic240/650-card
fixtures exceed the18 observed hotel cards and do not prove the live cause.
They establish redundant work and incomplete deadline enforcement.

Within EACH scan, cache each ancestor's local style/hidden eligibility and local
public-context eligibility. Keep the ancestor walks, queried64-depth limits,
early stops, shadow/slot parents and per-query getClientRects checks unchanged.
Never retain caches across scans, clicks or waits. Add periodic work guards at
loop boundaries across scan/filter/rendered/editor/counters/under work. Keep
counter value/row assignments atomic between checks; a deadline may preserve
honest partial rows, but cannot return verified occupancy. Retain the existing
post-counter guard before success. No ancestry-set optimization is needed now.
No new fields, private reads, selectors, edits, submissions, navigation, foreground
changes, retries or timing increases.12s guest/60s global/1500ms reserve and at
most two disclosure clicks remain. Public capability6 advances to7.

Use deterministic clock advancement during synchronous style/descendant work to
verify deadlines and partial-state validity, plus inherited context/style/depth,
shadow and post-click invalidation regressions. Record real-clock before/after
measurements as non-gating evidence, not a browser speed guarantee. Review actual
source with Claude, run focused tests/typecheck/build, install Hotels053 preserving
shared device state, then require a fresh ordinary same-query live consumer.
Prices and owned cleanup remain the acceptance target; a clearer timeout is not
completion. Homepage-entry changes are deferred until this result gives evidence.

Critiques resolved: cache local eligibility rather than suffix results, retain
query-relative depth and rect checks; reset caches per scan; place deadline checks
between atomic output assignments; keep the existing post-counter success guard.
Both providers align on this revision. Recovery is reverting this bounded module
change. The four-provider/payment/room/fee/comparison requirements remain unmet.

Hotels053 review/build checkpoint: both providers reviewed the actual isolated
source changes with no blocking findings. Hyatt66 focused tests and Marriott225
focused/native regressions pass; shared transport43 and bundled worker2 pass.
Combined typecheck/build/diff checks pass and all reviewed production hashes match.
Installation and fresh live price acceptance follow; these checks are not live
provider acceptance. Supplemental Marriott failure capture remains strict and may
return pin-changed after a presentation addition; primary public price checks use
the narrow equivalence. Hyatt's synthetic5,055-element sample changed from timeout
at10.744s to verified at3.377s; this is not a Chrome speed guarantee or proof of
the live failure cause.

Hotels053 ordinary outcome: fresh same-query search timed out at result settling
with tab-unavailable evidence. One separately recorded identical replication reached
the guest stage but returned an outer deadline and no guest operation or prices.
The stage also includes pre-injection guards, so these timings do not establish
where execution stalled. Supplied-homepage051 prices remain a distinct earlier pass.
A read-only audit found cold direct entry versus settled homepage preparation,
and that pass-B diagnostic card evidence is cleared before guest timeout paths.
A separate bounded warm-entry trial is under joint discussion; no such behavior
has been adopted by Hotels054, which changes only Marriott URL equivalence.

## hyatt-public-r8 — bounded owned-homepage trial (implemented, live acceptance pending)

The passing supplied-page examples start from a loaded Hyatt homepage; ordinary
search creates a never-active tab directly at results. A supplied inactive example
still briefly selected its blank tab before loading, so it does not isolate entry
preparation. Codex and Claude align on this bounded trial, to follow Marriott's
ordinary adoption. A pass establishes one example, not a cause or goal completion.

Owned mode will reuse `initialize()` and `open('home')` to create one owned inactive
tab at the fixed public homepage. Observe preparation for at most8s clipped to the
unchanged global60s budget. Initial blank/loading/pending states are observations,
not navigation retries. Restrict ready entry to the trusted Hyatt origin and `/`
or `/loyalty/en-US`; unsafe paths/origin, permission and API errors remain terminal.
Require two consecutive equal ready href/document pins. During preparation, an
allowed entry URL or candidate document change resets the candidate within the
same budget. Do not treat a changing allowed homepage as a settled result document.

Set entryHref, then navigate that same owned tab once to the fixed requested result.
Factor the existing fixed update into `navigateHyattResults(ownedId,query)` with
Hyatt-source/ownership checks; preserve direct method delegation. Never create a
second tab. In owned result-settling only, a still-allowed homepage is pending;
keep supplied-mode checks unchanged. No activation, new browser, login, borrowed
user tab, caller URL/script/selector or persistent preference. Result12s, currency4s,
guest12s/reserve and all result query/price/document checks remain unchanged.

Separately retain validated pass-B public diagnostic card/control evidence through
guest guards and outer timeouts using the existing schema. It is historical
nonoffer evidence, not occupancy proof. Clear on final-page/ready assembly, known
post-disclosure document invalidation and cleanup failure. Do not add scraping.
Keep this correction separable from the lifecycle trial for selective recovery.

Implement capabilityHyatt7→8/Hotels055 with Marriott11 unchanged. Regression tests
cover same-owned-tab API ordering, no activation, supplied behavior, preparation
reset/invalid entry/errors/deadlines, global clipping, late-owned cleanup, timeout
evidence retention, and clearing ready/stale/cleanup evidence. Actual source review,
focused tests/typecheck/build and protected installation precede one fresh ordinary
skill consumer for Miami Nov23–26 2026, two adults, one room, USD cash. No parent
preparation or activation. A global deadline or entry failure is inconclusive about
reader performance; do not invent a usable-budget threshold. If it fails to improve
ordinary acceptance, preserve the observations and restore direct entry rather than
keep an unhelpful trial; diagnostic retention may remain. If retained after success,
the homepage round trip adds latency. No blind retries or additional login.

Critiques resolved jointly: preparation identity resets; owned-only homepage-pending
classification; stale diagnostic clearing; interpretation based on actual global
expiry rather than a guessed six-second cutoff. Source-local timing/progress fields
are deferred until needed by evidence. Hyatt's request-derived resolvedDestination
also requires a separate truthfulness correction; it is not native resolution.


Hotels055 source checkpoint: both providers reviewed the actual isolated source
and found no blockers. All32 focused flow tests,21 affected host tests and2 bundled
worker tests pass; root typecheck/build/diff checks pass. Reviewed production hashes
match. The navigation stage labels both home navigation and result navigation;
artifacts must not interpret the stage alone as proof of which navigation failed.
The build is a trial, not live acceptance. If its ordinary call does not improve
acceptance, restore direct entry and retain only useful independent diagnostics.


Hotels055 ordinary outcome: one fresh consumer returned entry-pin/deadline,
11,287ms operation/11,239ms stage,21.041s CLI wall, no page or prices. Currency,
guests and historical binding evidence were null. The result did not establish
which browser call consumed the time. Per the agreed recovery rule, the homepage
trial is removed; direct owned entry and its existing budgets are restored. Only
the independent historical-diagnostic retention remains, with capability8. Exact
restoration passes26 focused tests. This does not establish ordinary acceptance.
A finite operation observation is under discussion; no causal claim follows from
wall time or an unreturned injection alone.


## hyatt-public-r9 — identify the operation at failure

Codex and Claude explicitly align on this revision before implementation. Hotels056
combines the agreed direct-entry restoration with bounded operation evidence; it
is not another loading strategy. Prior full-stage timeouts cannot distinguish a
tiny document guard, tab API, pause or heavy reader. No extra browser calls, waits,
retries, focus, login, tab borrowing or provider reads are introduced.

Add nullable `read` evidence to the closed Hyatt diagnostic shape:
`{operation, settlement, elapsedMs, budgetMs}`. Operation is one of permissions,
initialize, navigation, entry-tab, entry-document, result-tab, result-document,
price-page, currency-page, guest-page or pause. Settlement is pending, resolved or
rejected. Elapsed is an integer0..60000; effective budget is an integer1..60000.
No identifiers, URL, page value or error text. Initialize/navigation describe
existing aggregate HotelTabs calls, not a single Chrome API. Pause also wraps an
existing nested timeout and must not be interpreted as a raw timer result.

The existing read wrapper clears the observation before its precheck, records
start/effective budget before invocation, and observes settlement of that same
operation promise. `enter(stage)` clears prior-stage observations. A returned
diagnostic copies finite fields synchronously, so later promise settlement cannot
mutate it. Elapsed measures snapshot time minus operation start, clipped60000;
settlement describes the underlying operation, not the outer race. Keep the
post-await deadline check: a late resolved operation still fails. A precheck
failure has no current operation. Ready diagnostics remain null; cleanup evidence
contains no stale read. Existing timer/operation cancellation semantics stay intact.

Pending means no settlement observed before that snapshot; it does not prove the
operation was never dispatched. Timing cannot identify the responsible process
or rule out page-side causes. Each observation identifies the next operation to
investigate, not a cause or justification to lengthen deadlines. Keep global60s,
result12s, currency4s, guest12s and internal reserve unchanged.

Advance public capability8→9, Hotels056. Test pending/resolved-late/rejected,
precheck and stage resets, snapshot immutability, unchanged calls/budgets, closed
schema bounds and stale capability rejection. Actual source review, focused tests,
typecheck/build and protected install precede one fresh ordinary same-query
consumer. Failed diagnostic capture is not price acceptance. Recovery removes
instrumentation with a corresponding capability/build update; preserve evidence
and the independent historical-card diagnostic correction.

Interpretation clarification after source review: `read.elapsedMs` is age since
the call started at diagnostic assembly, not time-to-settlement. For a resolved
or rejected call it includes any subsequent synchronous validation before the
snapshot; elapsed greater than budget does not alone prove a late response. Both
providers reviewed the actual r9 source with no blocking findings.

Hotels056 r9 live outcome: the fresh ordinary same-query consumer failed after47.14s CLI wall. It returned guests/deadline (27,677ms flow/17,407ms stage), with guest-page pending, age17,405ms against12,000ms budget. Currency was already USD; the earlier public header proved1Room/2Guests, but no priced cards had been captured. No guest operation returned. This identifies the unreturned operation, not its internal cause or when the timeout callback ran.34 focused tests,24 host,2 worker,11 harness and check/build passed; source review cleared, protected installation matched. Ordinary prices remain unverified.


## hyatt-public-r10 — bounded DOM readiness before proof collection

Status: Codex and Claude Code explicitly aligned before implementation. This
revision fixes two independently reproduced timing gaps; neither is established
as the cause of the live056 failure. The four-provider goal remains unchanged.

Evidence: a serialized guest fixture verifies when disclosure is synchronous,
but stays pending with page timers withheld when identical counters appear in a
microtask. Separately, price cards can hydrate during guest disclosure after the
final price capture has already recorded zero cards. Moving that capture after
disclosure is insufficient: the saved public layout has two visible Rooms &
Guests headers and the current exact header proof correctly becomes ambiguous.

Keep the guest operation in its existing injected closure, retaining original and
nested DOM identities, counter proofs, two-click ceiling, no field edits or
submission,12s deadline/1500ms reserve, periodic work guards and output contract.
Observe the document before the first scan. Collect open shadow roots during the
existing composed walk; after its context/auth guards exist, observe each root
whose host passes context(), including hidden hosts. Deduplicate registrations.
Observe childList/subtree and only hidden,aria-hidden,class,style,role attribute
changes. Ignore MutationRecord values: callbacks only set a dirty flag and wake
one armed waiter. Consume an already dirty flag before waiting, avoiding lost
mutation-before-resolver races. Race a mutation wake with the existing100ms
fallback; clear the losing timer/resolver. At64 consumed observer wakes or1024
registered shadow roots, disconnect and retain timer-only pacing. These are
finite defensive bounds, not measured optimal limits. Finally disconnect and
clear outstanding timer/resolver on every exit. Detached roots may still mutate;
the caps bound that case. Value-property updates, CSS-only transitions, a new
root with no observable parent mutation and renderer suspension may still require
timer delivery. No callback delivery or live-success guarantee is implied.

Add bounded price-card readiness after currency settles and before the existing
second/final heavy capture, which must still precede guest disclosure. Eligibility
requires pass A to have zero bindings,candidates and unavailable cards, no failures,
and verified destination,dates,cashMode; currency must be already-usd or selected.
Existing invalid,ambiguous,refused or unavailable results are not called loading.
An internal synchronous readiness mode on the existing serialized price kernel
shares its composed traversal, URL, visibility, public-context and safe-label
rules. Its closed response is sampled/context-changed plus two booleans: a parsed
priced map label and a public exact View Rates anchor at the existing same-origin
/shop/rooms/<code> path. Both must be present to end waiting early. Export no
text,amount,name or identifier. Hints cost a composed walk and supply no offers or
query proof. Natural expiry also proceeds to the unchanged final capture. Exactly
two heavy price captures remain; every final price/query/unit gate remains intact.

Use stage price-ready and read operation price-readiness. Fix cutoff C to
min(stageStart+12000,globalDeadline-20000), with at most12 hint injections and
1000ms scheduled pauses clipped to C. If C is already past, skip waiting. A hint
uses the original documentIds, validates returned identity and the closed shape,
and checks exact URL/readyState inside the kernel. Its budget is min(2500,time to
C); check before dispatch. In-flight timeout,rejection,malformed response or
context change is terminal; never overlap or retry. Natural pre-dispatch expiry
continues to pass B. Pause outer bound is C+2000 to avoid the exact-cutoff timer
race; by construction this is at most globalDeadline-18000. Thus the effective
remaining opportunity is18s, not a promised20s or completion guarantee. Overshoot
fails; no lease renewal. The currency branch's final guard/settle and collect()'s
opening guard already bracket the new stage; do not duplicate them. Restore the
global readDeadline on every path continuing to pass B: early readiness, natural
expiry and no-reserve skip. Global60s and guest12s are unchanged.

Advance public capability9 to10 and Hotels058. Keep the two corrections separable
for recovery; no commits are required. Relevant code is the existing Hyatt guest
kernel, price kernel, public flow/protocol and their host/worker compatibility.
There are no new caller-controlled URLs, selectors, scripts, login steps,
foreground behavior, provider API access or credential changes. Marriott057 must
finish its live acceptance before source changes begin.

Verify the actual serialized guest with inert timers and microtask first/second
disclosures, open-shadow hydration, registration races, role changes, cap storms,
fallback and cleanup, retaining privacy/duplicate/replacement/work-deadline tests.
Verify eligibility, both hint shapes/privacy, cold hydration, exactly two heavy
captures, invalid/unavailable skip, never-arriving cards, fixed deadlines, serial
calls, original pins and the pause-bound race. Explicitly test readDeadline
restoration for readiness, expiry and skip; a stale deadline must not clip pass B
or guests. Run focused regressions, npm run check, npm run build:hotel-browser-extension
and git diff --check, then actual-source Claude review and protected installation.
A fresh subagent must repeat the ordinary skill Miami Nov23–26,2026,2adults/1room,
USDcash request, without parent preparation or login. Named prices, all five
proofs, actual1/2/0 guest counters and owned cleanup are acceptance. If it fails,
preserve finite observations without promoting fixtures or diagnostics to success.

Critiques resolved: observe existing nested roots, not only four guessed roots;
role changes wake; detached roots remain active and need caps; both card shapes
are required; invalid/unavailable candidates skip waiting; retain final capture
before disclosure; simplify the outer bound algebraically to C+2000 and state18s;
reuse existing bracketing guards; test restoration on every continuing path.
Both providers align on these choices. Recovery reverts either correction with
matching capability/build changes; no goal requirement is relaxed.

Review clarification: a readiness kernel context-changed result may include a
failed work/privacy/query bound; the flow reports page-invalid, not an unproved
document-changed. It remains terminal rather than inventing a valid negative
sample. A dispatched hint is accepted only if validation completes before C;
read() retains its strict trailing deadline check. Even an underlying promise
resolved just before C may be rejected if validation reaches C. This intentional
conservative boundary is distinct from the pacing pause's C+2000 outer bound.
Pre-dispatch expiry proceeds to pass B; a late dispatched hint never does.

Hotels058 implementation checkpoint: observer guest kernel51/51 and price
kernel/flow/protocol67/67 focused tests pass. Host26/26,bundledworker2/2 and
harness11/11 pass (the harness needed local lock IPC permissions; its initial
sandbox failure was not a provider failure). Full typecheck, extension build and
diff check pass. Root and Claude reviewed actual production; the over-specific
readiness document-changed label was corrected to page-invalid with its focused
regression passing. The strict trailing hint deadline was deliberately retained
and the review finding withdrawn. Final review is clear for that exact correction;
no claim of live success follows. The installation preserves existing connection,
account and shared credential runtime; fresh ordinary acceptance follows.

Hotels058 ordinary outcome: the fresh CLI subagent read only AGENTS/skill and
made the same ordinary Miami Nov23–26,2026,2adult/1room/USDcash request. Its first
command failed at local tsx IPC before provider access; the identical authorized
provider call returned HOTEL_SEARCH_TIMEOUT, exit1, no prices. Execution waits
were reported as62.7s; exact provider start/end timestamps were not captured.
Public diagnostic: guests/deadline,flow47,969ms,stage25,181ms,guest-page pending
age25,178ms against12,000ms. Currency was already USD and the historical guest
header was verified, but the final price capture still contained zero candidates.
The observer/readiness corrections did not establish live acceptance. No login,
parent preparation or provider retry occurred. The report did not expose cleanup
evidence. Neither cause nor exact guest execution progress follows from pending.

## Revision hyatt-public-r11 — initial hotel data for ordinary searches
Status: Codex and Claude Code explicitly aligned before implementation.

### Objective and evidence
The user can use Hyatt manually; ordinary058 still times out in guest controls.
The bounded collector in hotel-flight-props-r1 read one complete initial props
candidate in7260ms for Miami,2026-11-23 through26,one room,two adults. It contained
20 hotels,18 with positive USD cash rates and both status fields BOOKABLE. Dates,
destination, rooms, adults, zero children, three nights and cash mode agreed in
the same props object. The reader required no visual hydration, guest controls or
login. Owned cleanup and exact058 restoration were verified. This is diagnostic
evidence; ordinary acceptance still requires a fresh consumer.

The ordinary tool will use that source for its existing one-room,1–4 adults,
no-children,USD cash slice. Four-provider search, points/mixed, broader occupancy
and comparison remain requirements of the larger feature, not completed by r11.

### Chosen implementation
Promote the reviewed bounded JSON-only reader and closed projection from
docs/plans/hotel-flight-props.md into production hotel modules. Reuse one implementation
through developer re-exports; no production imports from scripts. Preserve its
script/byte/row/node/reference caps, strict framing, one candidate, no raw/private
payload export, no network/server action and immutable original document pins.
Do not evaluate page scripts or imitate a different browser.

Use the existing public-price action with capability11 and Hotels0.1.65.
Ordinary requests (no supplied tab ID) use a new owned inactive initial-data flow:
initialize6s, navigate8s, bounded settle12s, original URL/document pre/post guards,
one synchronous read with min(8000,remaining-2000)ms and4000ms dispatch floor.
Global60s and owned cleanup10s remain. No fallback into the known failing UI path
after an invalid initial capture. Supplied-tab developer requests retain the
legacy DOM flow for comparison; its proof rules remain unchanged.

Keep the legacy wire result unchanged. Add a disjoint initial variant identified
by the required initialData field, present even as null on early failure. Its
non-null value has kind initial-props, normalized proof/properties/counts/time
and separate parser/scan truncation flags. Its legacy page, bindingEvidence and
currency/guest operation values are all null. No raw projection leaves the
extension in ordinary results. Initial failures serialize initialData:null (never undefined). Require inspection
owned-tab and the exact generated results reference for this branch.
DOM results cannot contain initialData. Validate
each closed branch independently; never fabricate card proofs or operated controls.

### Context and rate contract
Same current owned document/exact generated URL, one complete props candidate,
and coherent sibling query/quickbook values establish provider-page search context.
They are not an independent backend response echo; such an echo is not required
for this page adapter, just as it was not required for DOM results.

- Quickbook and searchParams dates must match requested exact dates. Parse guest
  numbers only as finite integers or one/two decimal digit strings; require
  requested adults, one room and explicit quickbook children0. Supplied optional
  kids values must agree. Null is not silently zero.
- Decode destination exactly once, rejecting malformed sequences; compare it and
  quickbook searchQuery with the requested destination using existing place
  normalization. Empty quickbook spiritCode is valid for a city and is not identity.
- Require isDatedSearch true and lengthOfStay equal requested calendar-date difference.
  Quickbook isUsingPoints and aiDefaults isSearchingWithPoints must be false;
  supplied optional usePoints values must not contradict. Require observed
  PER_NIGHT display mode for this slice.
- Each accepted rate has literal currency USD; optional query/default currency
  must not contradict it. A selected currency never substitutes for denomination.
- Accept only both bookabilityStatus and leadingRate.status equal BOOKABLE;
  positive finite raw leadingRate.rate below100000; valid bounded hotel name;
  spiritCode matching lowercase alphanumeric3–10. Deduplicate by spiritCode.
  Reject unknown/unavailable/zero/invalid entries with finite counts. This reports
  a provider search leading rate, not a complete room-reservation guarantee.
- Normalize strict numeric strings without broad coercion. Use raw rate, not
  frontend rounding, conversion, points fallback or a derived stay total.
  Unit per_room_night, modifier from-average, provenance initial-props.
- Preserve optional positive finite below100000 provider values
  rateIncludingFeesBeforeTaxes and rateAfterTax as numeric
  publicPrice.nightlyIncludingFeesBeforeTaxes / nightlyAfterTax. Render them as
  separately labelled provider-reported nightly search figures. They are not
  additive fees or stay totals; do not subtract, combine or budget against them.
  Emit them only in this USD initial-props variant.
- cash.amount is the base leading nightly rate. Keep taxes/fees/mandatory-charge
  coverage unverified, cash.total absent, charges/feeInformation empty, cancellation
  empty, rooms empty. No points or mixed offer; requested points remain unverified.
  The existing budget conservatism remains, including whole-stay budget-unverified.
- Preserve HotelResult version6 and unverified account/rate audience. Stable hotel
  code is hyatt-spiritCode; exact result URL is a reference, not a quote guarantee.
  Report total candidates, examined count up to scanLimit40, accepted unique count,
  parser cap50 and scan cap separately. Empty results are not proof of no availability.

### Verification, scope boundaries and recovery
Test coherent captured shapes and synthetic edge cases: contradictory/missing
dates/occupancy/cash/currency; decode failures; status/amount/identity rejection;
duplicate codes; truncation; typed alternative-nightly figures; no invented totals;
closed branch isolation; unchanged legacy DOM validator; cancellation/stale-document/
owned cleanup. Run focused extension/harness/offer/host compatibility tests,
strict typecheck and build. Claude reviews actual changes. Install065 preserving
device connection/account/shared worker/helper state, then a fresh skill-only
consumer must perform the ordinary Miami Nov23–26/two-adult cash request and read
real normalized prices, including fee evidence and cleanup. A fixture or another
developer observation is not acceptance. Retain exact058 rollback until verified.

This design supersedes UI guest/currency interaction only for the ordinary
initial-data branch. Authentication, device credential recovery, private account
data, booking, payments, points availability and multiple rooms are outside this
cash extraction change. Follow-up work must extend their actual contracts.

Joint r11 critique resolution: both providers accepted coherent same-document
page context in place of the failing UI controls. Claude proposed typed optional
nightly alternatives on publicPrice, exact BOOKABLE statuses and branch separation;
Codex accepted. Codex proposed required initialData presence (including null failures)
to preserve legacy DOM validation; Claude explicitly aligned, adding owned-tab and
exact-reference requirements, accepted here. No material disagreement remains.

Hotels065 implementation checkpoint: production reader promoted with developer re-exports; ordinary initial-data wire branch, adapter and typed alternative-nightly figures implemented. Root harness14/14 pass; affected host, bundled-worker, legacy flow, offers and CLI group had321/322 pass with one stale capability10 assertion, corrected to11 and its focused test passed. Full typecheck and extension build pass. Claude reviewed actual production and returned CLEAR after withdrawing a currency concern: optional query/default settings may be absent, while each accepted source rate still requires literal USD. A dedicated regression covers absent optional settings and rejects non-USD source rates. PER_NIGHT and suppression after failed cleanup remain deliberate r11 requirements. Live ordinary acceptance remains pending; no fixture or diagnostic is promoted to completion.

Hotels065 live acceptance: a fresh subagent read only AGENTS and the hotel-search skill, then used ordinary search for Miami, FL, USA, November23–26,2026, one room/two adults, USD cash and limit5. One local tsx IPC refusal occurred before provider access; the identical authorized command then exited0 in11.05s with empty stderr. Eighteen named prices were accepted from20 examined candidates, with two status exclusions; five were displayed. Dream South Beach returned155.17 base,200.17 including fees before taxes and228.20 after tax, all USD per room/night. No login, implementation hints, parent page preparation, developer interface or provider retry occurred. Final totals, cancellation, account identity and rate audience remain unverified. Nearby Fort Lauderdale results may appear; no city-boundary filtering is claimed. Ordinary output does not independently expose focus or cleanup; the normal transport accepts success only with the worker's completed-cleanup acknowledgment. Installation verified capability11 and unchanged protected device state, with its reload tab absent. This passes the specified ordinary dated cash example, not points/mixed/multiple-room or the larger four-provider goal. Final extension regression coverage35 unique tests and the offline captured-public-data replay18/20 passed.

## Revision hyatt-public-r12 — ordinary points and cash comparison

Status: Codex and Claude Code explicitly aligned before implementation. Extends
accepted r11 cash behavior to one room, 1–4 adults, no children, points and
cash,points. Cash remains USD. Mixed payment, certificates, other occupancy,
booking, authentication changes and derived stay totals are outside this revision.
Public client source establishes rateFilter=woh as the points toggle and raw
leadingRate.points as points per night, with mr_mrs_smith properties suppressed.
It does not prove that a fresh navigation honors the toggle; live proof is required.

Add optional HyattPublicQuery.payment, cash or points; omission retains cash.
Points URLs add rateFilter=woh. Managed URL checks reject duplicate or contradictory
mode parameters. Reject supplied-tab developer points requests; the legacy DOM
cash branch and its proofs stay separate. Extend the bounded public projection
only with searchParams.rateFilter and hotelDetail.brand.

Initial-data proof becomes destination/dates/occupancy/paymentMode/denomination,
with explicit data.payment. Require both quickbook.isUsingPoints and
aiDefaults.isSearchingWithPoints equal the requested mode, plus PER_NIGHT. Optional
usePoints/rateFilter must not contradict; absence does not override coherent
same-document flags. Raw points in a cash response never establish points mode.
Cash denomination retains the r11 USD rules. Points denomination is World of Hyatt
points, never an asserted USD denomination. No new browser interaction, network
request or foreground fallback if the server ignores the mode.

Initial properties use a closed payment discriminant. Shared fields are code,
name, amount, unit per_room_night, unitSource initial-props and exact mode URL
reference. Cash adds currency USD, modifier from-average and the existing optional
nightly fee/tax alternatives. Points adds program World of Hyatt and modifier from,
with no cash/fee fields. Accept raw leadingRate.points only as a positive safe
integer, including strict numeric strings, under both existing BOOKABLE statuses.
Require a bounded nonempty brand and exclude mr_mrs_smith. Keep identity, deduplication,
projection caps and finite rejection counts. Zero points on otherwise bookable
cash hotels is not an award offer. Never substitute a cash fallback or multiply
nightly points into a stay total.

Harness publicPrice is a discriminated union: cash adds payment:cash to the prior
shape; points has source:hyatt, payment:points, paymentModeProof:verified,
unitSource:initial-props and modifier:from. The narrow points validator requires
positive World of Hyatt points, per_room_night, empty rooms/cancellation and no
cash/mixed/fee/total data. Amend both Hyatt rejection clauses and the empty-rooms
exception. Render points explicitly per room/night, with stay total, additional
cash fees and cancellation unverified. Existing whole-stay budgets remain
budget-unverified. Preserve existing ranking: leading nightly rates, no price
ordering or global-cheapest claim. Public ordinary searches bypass the persisted
hotel cache; old publicPrice records are not reused by this path.

For cash,points, run two sequential existing capture lifecycles under one profile
lock. Each owns and closes its own tab and host before the next starts; do not
introduce a shared-tab flow or concurrent invocation. No retry of browser-required.
Any capture, cleanup or cancellation failure suppresses combined success. Normalize
each with its single-payment query, merge hotels by stable code, retain each offer's
own capturedAt, and use the latest capture at result/hotel level. Hotel payment
coverage must reflect offers actually present, not global availability. Coverage
states that captures are sequential and non-simultaneous.

Do not sum inventories from two captures. ScanCoverage candidateHotels/scannedHotels
become number|null; both are null together only for the merged case, since the
unique union of examined/rejected candidates is unknown. Optional captures holds
payment, candidateHotels, scannedHotels, truncated and capturedAt for each capture.
Priced/eligible counts remain unique merged hotels; budgetUnverifiedOffers counts
actual offers. Report per-capture counts and unknown deduplicated candidate union
in text, plus unique priced-hotel count. Other providers retain numeric counts.
Validate the paired-null state with the capture list, rather than interpreting
null as zero.

Implementation: extension query/projection/adapter/closed wire validation; harness
normalizer/serial orchestration; shared offer types, validation and rendering;
capability Hyatt11→12 and Hotels067→068 (Marriott13 unchanged); documentation and
regressions. Tests cover contradictory/missing mode, cash-mode raw points, brand
suppression, positive numeric policy, no fallback, branch isolation, serial cleanup,
second-capture failure/cancellation, per-offer timestamps, per-hotel coverage,
paired-null counts, rendering and budgets. Run affected extension/harness/transport
and compatibility tests, strict typecheck and build; Claude reviews actual source.
Scoped installation preserves connection/account/shared helper state and exact067
rollback. Fresh skill-only ordinary consumers must retrieve actual points and
combined prices for Miami, FL, USA, November23–26,2026, two adults/one room.
Fixtures are not acceptance. If mode proof fails, report it and reassess the real
page contract; do not relax proof merely to make the fixture pass.

Critiques resolved: positive amount is enforced in the new narrow branch despite
the common nonnegative validator; both empty-room gates are amended; no invented
nightly ranking; per-capture counts replace misleading summed hotel inventory;
explicit payment discriminants; paired null counts; no assumed server mode.
Worker result-send and active-slot clearing are synchronous in one task; closing
the first host before the second adds lifecycle separation. Both providers align
on this exact revision with no remaining material disagreement.

R12 pre-live checkpoint: extension88/88, harness24/24, shared offer/contract14/14,
Hyatt transport27/27 and bundled-worker2/2 tests pass; strict typecheck and build
pass. Root review fixed malformed-request validation, the points empty-failure
factory and a merged timestamp bug (cash-only properties retain their own capture
time). Both source workers froze after these fixes. Claude reviewed the extraction
and remaining orchestration/schema in two passes and returned CLEAR; root separately
checked the two long request/closed-field guards that its second review did not
read directly. Actual bundled-worker tests include points permission failure and
busy replies with valid initialData:null. No live points success is claimed yet.


R12 live acceptance (Hotels0.1.68, September17,2026): a new skill-only consumer
used ordinary search for Miami, FL, USA, November23–26,2026, two adults, one room,
points and limit5. The first local invocation failed at tsx IPC before provider
access; the identical narrowly escalated invocation exited0 in28seconds. It
accepted16 leading nightly points prices from20 examined candidates (two status
and two brand exclusions). The same consumer then used ordinary compare with
cash,points; exit0 in21seconds,18 unique priced hotels from18 cash and16 points
hotels. Dream South Beach returned USD155.17 nightly cash, with alternative
USD200.17 fee-inclusive-before-tax and USD228.20 after-tax figures, versus12,000
World of Hyatt points per room/night. Both commands displayed five requested
results with empty stderr. Fresh navigation honored the points mode and passed
its same-document proof. No login, developer interface, parent page preparation
or provider retry occurred. The initial wrapper's unsupported date format failed
to record the local-failure duration; successful invocations used supported timing.

Cash and points are sequential captures, not simultaneous or a mixed-payment
product. Final stay totals, award cash fees, cancellation, account identity and
rate audience remain unverified. Ordinary output does not independently expose
focus/cleanup; success requires the worker's completed-cleanup acknowledgment.
Installation verified both provider capabilities, unchanged protected state and
closure of its owned reload tab. This accepts the r12 one-room examples only;
Marriott ordinary retrieval, current IHG/Hilton recovery and the full four-provider
comparison remain incomplete. Full source/test review and checks are recorded
in the pre-live checkpoint above.

A second fresh consumer completed one ordinary Marriott+Hyatt comparison for the
same Miami dates/occupancy, cash and points, exit0 in43.48s. Marriott returned ten
cash hotels with points explicitly not attempted; Hyatt returned eighteen cash
and sixteen points hotels from sequential captures. No login or provider-result
retry occurred. This validates the supported two-provider comparison, not the
remaining Marriott payments or the required all-four-provider acceptance.

## Hyatt room-surface discovery — hyatt-room-surface-r1

Status: Codex and Claude Code explicitly aligned before implementation. This
bounded investigation supports the remaining ordinary room-quote requirements;
it is not price acceptance and does not reduce the four-provider goal.

The observed public search application builds a native View Rates URL from
`envVars.fullDomain + '/shop/rooms/' + id` and stringified `searchParams`.
Its source maps `hotelDetail.spiritCode` through the component id to this URL.
A sanitized prior public cash capture identifies BOOKABLE Hyatt Regency Miami,
code `miarm`, and November23–26,2026, two adults/one room. It contains null kids,
so this diagnostic uses only observed non-null `checkinDate`, `checkoutDate`,
`adults=2` and `rooms=1`; omit kids and leave child occupancy unverified. This
source contract supports navigation, not live route or quote acceptance. Empty
params can yield an undated link. The native handler's new-window branch is
conditional, so this investigation makes one explicit background navigation.

Implement a temporary developer-only fixed operation under
`scripts/hotel-observation/`, with a separate build entry. No ordinary protocol
or result changes. Reuse `HotelTabs` ownership: create one inactive owned blank,
then update it once to the fixed dated `https://www.hyatt.com/shop/rooms/miarm`
URL. No arbitrary caller URL, provider action, eval, login, credentials, cart,
reservation, book/select click, browser launch or focus change. Use exact origin,
URL/query and original-document pins before and after each read. Two consecutive
ready identical pins establish the original document within a12s settle bound.
Global deadline60s, owned cleanup10s; late/cancel/malformed evidence fails closed.

Read the existing `hotelDiscoveryPage('hyatt')` descriptor once and unchanged
`publicAssetsPage` once, under their strict existing validators. Hyatt descriptors
contain bounded controls/labels, links, scripts, layout/config; they do not export
Marriott-only pageText, headings or leaf text. No validator widening. Asset
allowlist rejections stay explicit; do not guess new paths. No hidden/private
text, input values, cookies, storage or arbitrary application bodies. Return only
finite stage/outcome, elapsed time, cleanup and those validated public descriptors.
No price, schema, property identity or requested-query acceptance is inferred.
`nextData`/`nextRoot` are markers only; presence is not a usable room schema and
absence does not rule out initial props. The question is which public application
surface loads on this dated route, to guide an actual room-quote reader.

Use the existing single-request tokenized localhost developer-worker pattern.
Host watchdog80s plus10s first-failure grace; retained runner patience120s and
finally restoration of exact installed076 bytes and provider-free verification.
Preserve connection/account/helper state; close only owned tabs. No concurrent
provider operation during temporary installation. A failed observation does not
justify unchanged retries or reporting no availability.

Verify fixed navigation, original-document and URL drift, deadline/cancellation,
strict result validation, no extra navigation/action, and cleanup with fixture
regressions; run standalone typecheck/build and get actual-source Claude review.
Then one live room-surface observation, followed by exact076 restoration. A usable
descriptor is discovery evidence only. Next product acceptance requires a fresh
ordinary Hyatt room quote with supported totals/fees/cancellation. Native mixed,
multiroom and the full four-provider comparison remain outstanding.

Critique resolutions: omit unobserved kids=0, preserve Hyatt descriptor limitations,
keep initial-data markers inconclusive, and leave enough runner time for host
failure cleanup. Source-grounded spiritCode mapping replaces an earlier tentative
inference. Both providers explicitly align on this corrected revision. Local raw
assets, sessions and device paths stay in ignored scratch.

Implementation detail for room-surface-r1: the existing blank-tab helper is
private. Reuse `openHyattResults` with a narrow developer-only API adapter that
accepts exactly its single fixed expected search-URL update and translates it to
the fixed room URL before the browser call. Reject extra updates or options.
There is still one actual blank creation and one actual room navigation, with no
search-page navigation, ownership bypass or production `HotelTabs` change.

Room-surface-r1 live evidence: the single observation completed in11.6s with owned
cleanup. The descriptor returned site-changed/no evidence; it established no room
content or quote. The pinned dated route loaded the public room application
`https://www.hyatt.com/shop/abs_assets/main.a1a2f590.js` (resource metadata6701607
decoded bytes) among20 catalog entries. Exact076 restoration, provider-free
handshake and unchanged protected files were verified. One direct unauthenticated
asset download returned403 and zero bytes; it was not retried.

## Hyatt room source — hyatt-room-source-r1

Status: Codex and Claude Code explicitly aligned before implementation. Retrieve
only the browser's already loaded public script from cache to establish an actual
room-data contract. Cache absence/refusal ends this path. No network fallback,
retry, changed identity/headers, challenge bypass or private application-state
read. This is source discovery, not room-price acceptance.

The fixed developer-owned URL is the exact main.a1a2f590.js asset above. Reuse the
shared serialized `hotelStaticCachePage` rather than duplicate its policy. Add an
optional closed limits object: undefined retains1MiB/file,4MiB total,8s/file. The
only accepted nondefault object has exactly three numeric own keys:
`{fileLimit:8388608,totalLimit:8388608,fileTimeoutMs:20000}`, and requires exactly
one URL. Reject every other shape/value before fetch. Limits and URL are source
constants, never caller/request input. Keep only-if-cached, same-origin,
credentials omit, redirect error, exact URL/status200/script MIME, UTF8 and
private/no-store rejection, streaming limits, document pins and cancellation.

Correct the existing timer-dependent per-file bound in both modes: establish
`fileDeadline=min(pageDeadline,now+fileTimeoutMs)` before fetch and compare the
clock in every guard. Materialize base64, check the deadline again, then return.
Previously a synchronous conversion or late promise could overrun8s before its
timer callback ran; defaults now reject that overrun deliberately. No assertion
is made about live conversion speed, cache presence or whether20s will suffice.

Add a separate temporary room-source operation, reusing room-surface-r1 fixed
owned navigation and original pins. Replace descriptor/catalog reads with one
cache-only read of the fixed script; no room selection/cart/booking action.
Require at least20s available for a min(25s, remaining-global-2s) cache stage.
Global60s/cleanup10s, host80s plus10s failure grace, runner120s and exact076
restoration remain. One8MiB file maximum,12MiB-512 closed result bound and12MiB
transport reserve envelope room. Strict independent base64/UTF8/MIME/bytes/URL
validation; no successful price/query/property proof. Decode and hash confirmed
public bytes offline, never execute them. Do not change the old asset list or
ordinary protocol. Shared default timing correction is a production-source change;
the installed ordinary076 bundle remains unchanged during this investigation.

Run the existing serialized cache/page/flow/protocol corpus plus regressions for
closed invalid limits, single-file coupling,8MiB accepted/8MiB+1 rejected,8s default
and20s large absolute deadlines, late response surrendered before body read,
after-base64 deadline and no network fallback. Verify new closed protocol and
owned lifecycle, typecheck and separate build; obtain actual-source Claude review.
Then perform one cache-only observation and verify exact076 restoration. Timeout
is inconclusive; unavailable/rejected is not permission for another fetch route.
Room quotes with totals/fees/cancellation, native mixed and multiroom still require
ordinary implementation and fresh acceptance within the unchanged full goal.

Room-source-r1 verification:54 unique affected regressions passed across the root51-test run and separate13-test run (three helper tests unique to the latter); strict checks, independent bundle build and diff checks passed. Claude actual-source review was CLEAR. The single cache-only live capture succeeded in7.54s, returning6701607UTF8 public JavaScript bytes, SHA256 `1ad2ca393014d689c8a5d65b817167bde29e695feb3bc093c1b2908fff131f71`. Owned-tab cleanup and exact076 restoration/provider-free handshake were verified. The source was decoded and formatted offline without execution. This establishes public-source retrieval only; property/query/price/child-occupancy verification remains explicitly unverified. Next work is source-grounded room-data contract planning, not another unchanged cache attempt.

## Hyatt public room seed — hyatt-room-projection-r1

Status: Codex and Claude Code aligned before implementation, with the final
currency-provenance, traversal-budget and rejected-category corrections below.
Objective: establish the public room data actually supplied to the fixed dated
room page. This is a reusable reader and a diagnostic milestone toward ordinary
room quotes; it does not complete price/search acceptance or the four-hotel goal.

Source evidence from the captured public room application: `window.STORE` seeds
a separate Redux store; later room-rate requests update Redux, not necessarily
that bootstrap. The current reducer spreads a room map into `roomRatesService`;
a legacy mapper instead mentions `.roomRates[].rates`. The normal UI enumerates
four-character room codes. Public pricing categories include CASH, POINTS,
POINTS_CASH, CASH_POINTS, AWARD and UNKNOWN. `rateFee.value` is an alternative
inclusive price, never an additional fee. This milestone leaves monetary units,
taxes/fee completeness, refund interpretation and account identity unverified.

Implement `hyatt-room-seed-page.ts`, its closed protocol and serialized tests.
Adapt the existing `hyatt-room-surface` developer flow/protocol to a seed-only v2
result, retaining its worker, host, build and owned-tab lifecycle. Remove the
old descriptor/catalog reads rather than copying another transport framework.
Existing fixed query/URL helpers remain compatible with the source-cache reader.
Only the new seed read executes in MAIN; document/URL pins remain ISOLATED.
MAIN is already used by the Hilton native reader. Inline its own-data-descriptor
idiom because the serialized function must be self-contained; never invoke
getters, page functions, Redux accessors or provider requests. Do not enumerate or
clone the whole store, read storage/cookies, or traverse private account state.

Capture only these public paths, with bounded strings/numbers/booleans or null:
- `hotelDetail.info.{spiritCode,name,isFuelProperty}` and root `isFuelProperty`;
- `quickbook.quickbook.{checkinDate,checkoutDate,numRooms,numAdults,numChildren,rateFilter}`;
- `currency.{currencyCode,hotelCurrencyCode}` separately, never interchanged;
- root `allInPricing` and `includeAllTaxesAndFees` booleans;
- flattened `roomRatesService` four-alphanumeric-character room keys, each with
  its own `currencyCode`, `roomType.title` and bounded `ratePlans` array;
- plan `id,name,ratePlanCategory,rate,points,rateAfterTax,paymentDescription,
  penaltyDescription,ratePlanDescription,guaranteeType,ratePlanType,mealPlan`, and
  `rateFee.{value,transKey}`. No whole plan object or arbitrary extra fields.

Read each plan's bounded scalar `rateFlags` first. Missing/malformed flags or
CONFIDENTIAL/QUALIFIED_RATE reject the plan before any amount/prose read. Export
only CASH/POINTS/POINTS_CASH/CASH_POINTS; AWARD, UNKNOWN and other categories count
as rejected. A member-discount plan does not establish eligibility or identity.
Never read/export `qualifiedRateData`, offer/group codes, profile, reservation,
membership, tokens, payment details or award records. Do not read queryString.
Private-looking prose (including emails/long identifiers) is rejected or null;
absence never becomes zero. Meal presence does not itself establish inclusion.

Require exact miarm, 2026-11-23/26, two adults, one room and explicit zero children
before exporting rates. Numeric counters accept numbers or canonical decimal
strings only. Missing context and mismatched context are distinct; both retain
only the bounded context projection and no rates. Absent/null/standard rateFilter
is the fixed cash context; woh mismatches. A true fuel-property flag returns an
unsupported branch; missing flags remain unknown. The navigation still omits an
unobserved kids parameter. Bootstrap context is not a response query echo or a
claim that this snapshot follows later application updates.

Return finite shape missing/empty/flattened-map/legacy-array/unsupported.
Recognize a legacy `.roomRates` array but do not traverse it. A nested unsupported
container is not silently treated as the current flattened map. Scan at most256
own room-container keys; excessive structure yields a bounded oversized result.
Capture at most12 rooms and40 plans total, with rejected and truncated counts.
Enforce a96KiB UTF8 result budget during traversal, retaining a bounded partial
projection with explicit truncation rather than failing only at final transport.
A4s absolute deadline is checked throughout and after serialization. The host
independently validates closed keys, context, counts, bounds and unverified
interpretation labels; MAIN output is untrusted data.

Reuse one inactive owned tab, exact fixed dated room URL, original document pins,
12s settle,60s global deadline and10s owned cleanup. One seed injection, no polling,
fetch, clicks or automatic fallback. Host80s plus10s failure grace, runner120s,
128KiB transport; restore exact installed076 bytes and verify provider-free
handshake/protected state afterward. Empty/unsupported seed proves only that this
bootstrap did not provide usable rates, never no inventory or login required.

Verification: serialized real-function fixtures cover descriptors/private getters,
context/shape variants, concealed categories, malformed data, numeric/string
bounds, byte truncation and deadlines. Flow tests cover MAIN seed with ISOLATED
pins, one read, drift/cancel/late results and owned cleanup. Run affected source
and flow regressions, strict typecheck/build, then Claude actual-source review
and one live capture. Ordinary quotes, totals, native mixed, multiroom and a fresh
four-provider comparison remain required afterward. No offer schema is changed
for this diagnostic; a grounded native GET proposal requires separate discussion
if the seed is absent. Recovery is exact extension restoration, with no account,
credential or browser-launch change.

Actual-source review refinement: each captured room also reports
`plansShape: array|missing|unsupported`. Missing/null plan containers differ from
a genuine empty array; accessors and other container types are unsupported and
never invoked. Non-array shapes carry no plans. Closed validation and serialized
regressions enforce that distinction. This corrects missing diagnostic evidence,
not availability semantics. Prose-rich pages can reach the byte cap before40
plans; explicit truncated counts describe that bounded partial capture.

Room-projection-r1 verification: final35 affected regressions passed, independent
build passed, and Claude actual-source re-review was CLEAR after fixing plan
container classification. The single live projection completed in4.519s with
matched property, exact dates, adults/rooms and explicit zero children. The normal
property branch was confirmed; selected currency was explicit. The bootstrap
room-rate container was missing. This proves neither no availability nor a login
requirement: the source separately loads rates into Redux. Owned cleanup, exact
ordinary extension restoration and provider-free capability verification passed.
Next step is the source-grounded read-only room request, with public projection;
no ordinary quote/total/mixed/multiroom acceptance is claimed from this result.

## Hyatt native room request — hyatt-native-room-r1

Status: Codex and Claude Code explicitly aligned before implementation. This extends the existing room
reader toward ordinary room quotes after the bootstrap-only live read proved the
room-rate container absent. It does not narrow the four-provider acceptance goal.
The public source constructs a same-origin GET of the locale-prefixed
`/shop/service/rooms/roomrates/{spiritCode}` with `spiritCode`, public quickbook
query fields and `suiteUpgrade=true`, then stores response.roomRates in Redux.
No raw bootstrap, account state, request query string or response body is exported.

Extend the self-contained `hyattRoomSeedPage` with explicit seed/native mode and
one shared room/plan projector. Retain seed mode for regression tests; the adapted
existing room-surface developer flow uses native mode. Add closed nullable native
metadata: attempted, finite outcome, HTTP status or null, content-type class,
received bytes, request correlation, and response-query-echo unverified. Preserve
all existing room/plan bounds, concealed-rate screening, independent validation
and unverified account, monetary units, fee, refund and meal interpretation.

Before any request, require the existing fixed property, dates, adults, rooms,
explicit zero children and standard public-rate bootstrap context. Read only own
data descriptors for public queryString, locale, isRightToLeft and
roomRateFilters.accessible. Do not invoke getters or read profile/reservation.
A missing/null/empty locale uses the site's source-default en-US; explicit en-US
also works. Other/malformed/accessor locales or true/malformed/accessor RTL stop.
Missing/null/false RTL and accessible flags use the source's false behavior.

Parse at most4096 characters of the own queryString. Reject duplicate keys,
unknown fields, corporate/offer codes, reservation fields, requestType, ratePlanCode
and other private/qualified context. Rebuild in a fixed order rather than copying
raw text or reusing a Performance URL. Require checkinDate, checkoutDate, rooms and
adults to match the verified context. A present kids must be0; an absent kids stays
absent, supported by explicit zero children in the bootstrap. Optional currency
must match selected currency; rateFilter may be standard; rate may be empty,
Standard or standard. Optional spiritCode must match and is emitted only once.
An optional four-alphanumeric roomTypeCode is omitted as in the source controller.
ChildAge fields are unsupported for this zero-child milestone. Preserve observed
accessibilityCheck=false only with a false/default public accessible flag; reject
true or malformed/accessor context. Do not synthesize it when absent. Append only
the source's suiteUpgrade=true; never cart-only ALL/showTaxes extras.

Fetch once in MAIN, native browser fetch, GET, credentials same-origin,
redirect:error, no custom headers, overrides, retry or fallback. Require200,
no redirect, exact response URL and JSON content type. Stream at most2MiB with a
20s absolute request/decode/parse budget and cancellation of pending fetch/read;
check document, URL and original public context before/after awaits and commit.
Reuse the existing4s projection budget within a24s total native deadline. Release
and cancel reader/abort controller in finally. The extension uses a25s injection
lease inside the unchanged60s overall deadline and10s owned-tab cleanup.

Outcomes distinguish context-missing/mismatch, locale-unsupported,
query-unsupported (no request), request-failed, too-large, timeout,
invalid-response, and observed. Missing or unsupported response.roomRates yields
finite shape and no rates. A valid empty map is observed-empty with availability
unknown. No outcome means sold out or login required. Correlation to the owned
request is distinct from response query echo, which remains unverified. Failures
must discard rates and preserve only bounded diagnostic metadata/context as
explicitly allowed by the independent validator. No arbitrary provider error text.

Tests execute the actual serialized page function: canonical query reconstruction,
optional defaults, duplicate/excluded/unknown keys, context drift/getters, exact
GET/credentials/redirect behavior,200/error/MIME/URL handling, bounded stream,
abort/hung requests, late decode/parse/projection, concealed flags and room-plan
shape variants. Update existing seed tests and owned-flow tests; run affected
regressions, strict typecheck, independent bundle, Claude actual-source review,
then one live request and exact ordinary-extension restore. Keep device/private
operations in the root agent; collaborators receive only source and synthetic
fixtures. This developer route is not ordinary skill acceptance.

Defer selected-plan summary GET until the response contract is observed. Its
rateFlags parameter needs a deliberate design because the current public
projection retains only MEMBER_DISCOUNT. Neither rounded nightly multiplication
nor rateAfterTax's name establishes whole-stay totals. Ordinary room quotes,
summary/tax reconciliation, native mixed, multiroom and fresh four-provider
comparison remain required. Reuse the existing transport; do not add another
host/worker copy. Recovery is exact ordinary extension restoration and owned
cleanup; no credentials, browser launch or user-profile changes.

Joint critique resolution: canonical reconstruction rejects unknown/qualified
context instead of silently changing it; source-default locale and documented
false accessibility behavior replace unnecessarily strict missing-field stops.
Native failures never substitute bootstrap rates. Existing60s global budget stays;
a native-stage timeout may reflect the overall deadline. Same-origin cookies may
affect returned public plans, so account eligibility remains unverified.

Native-room-r1 verification:27 serialized page regressions plus8 owned-flow,
10 existing source-flow and3 shared failure regressions passed (48 total).
Project and scoped strict checks, independent build and Claude actual-source
review passed. The first live attempt was interrupted by the temporary reload
helper with no validated provider snapshot; it is inconclusive. After correcting
only that helper's handling of an already-submitted reload tab disappearing,
the bounded live read completed in5.898s: HTTP200 JSON,65940 bytes, matched public
bootstrap context, eight room entries and40 public plans captured; five plan slots
were explicitly truncated. Cash plans included nonrefundable prepayment and
standard cancellation wording, explicit room currency and rate/rateAfterTax.
Meal-plan and generated inclusive-fee fields were absent, so no inclusion guarantee
or complete total is inferred. Account eligibility, response query echo and
monetary unit interpretation remain unverified in this diagnostic schema. Owned
cleanup, exact ordinary extension restoration/protected state and provider-free
capability verification passed. This validates the native read path only;
ordinary room-quote integration, charge reconciliation, points/mixed/multiroom and
fresh cross-provider acceptance remain outstanding.

## Ordinary room quotes — hyatt-room-quotes-r1

Status: jointly aligned by Codex and Claude before implementation; ordinary live
acceptance pending. This section supersedes the diagnostic-only unit restrictions
for a new explicitly discriminated production path. The earlier diagnostic and
ordinary hotel-card evidence retain their original scope. Reference public source:
Hyatt shop `main.a1a2f590.js`, including room list controller, room modal and
summary-of-charges consumer; do not execute or copy the site bundle.

### Objective and boundaries

Make the ordinary hotel search automatically add reusable, dated room quotes to
Hyatt public cash/points results, reusing the existing selected browser session.
Inputs remain destination, dates, occupancy, currency, payment and existing local
filters. No new required knob, diagnostic command or manual page staging. No
booking/cart action, account assertion, password read, browser restart, challenge
bypass or unrelated tab manipulation. Existing verified hotel-card offers survive
an unavailable room or summary read. Public rate eligibility remains unverified.
This stage starts with one room, 1–4 adults, zero children, USD, cash and points;
the full four-provider goal is not reduced by staging.

### Design and sequence

1. Parameterize the existing bounded serialized room reader and its independent
   validator for a production query rather than fixed diagnostic dates/property.
   Keep diagnostic compatibility. Owned request plus matching public seed is
   query provenance; absent response identity echoes remain labelled unverified.
   Add GROUP_RATE, EMPLOYEE_COMP, OWNER and FRIENDS_AND_FAMILY exclusions alongside
   CONFIDENTIAL/QUALIFIED_RATE. Fuel/unsupported shapes stop with finite coverage.
2. New closed action on the existing host/worker transport, exact capability13,
   scoped owned inactive room-tab lifecycle and normal cleanup. Do not introduce
   another host/worker copy or require the agent to orchestrate tabs. Reader and
   validator must agree before browser work. Public search remains capability12;
   the new room capability is independent for backwards-compatible card results.
3. Automatic bounded enrichment: take safe provider hotel codes only from verified
   initial data, using the same brand/name filters and ranking as display. Apply
   the display limit first, then enrich the first shown hotel with a safe code,
   at most one property and one room request per supported payment mode. When no
   hotel is displayable, only budget-unverified candidates may be provisionally
   enriched, ordered by leading nightly cash/points then code (identifier order
   for multiroom); only requested-payment alternatives with unknown budget eligibility permit this fallback; a different excluded alternative does not exclude the whole hotel. Room quotes
   do not establish complete fee coverage. DOM-name hashes cannot become property codes. Report
   unenriched/failing coverage; never silently claim all hotels/rooms scanned.
4. One MAIN invocation performs list GET, in-page selection, bounded summary GETs,
   and closed projection. Original screened rate flag arrays remain page-local.
   Native URLs follow public source: locale roomrates GET with suiteUpgrade=true;
   summary GET `/shop/rooms/summaryofcharges/{property}/{room}/{plan}` plus the
   screened native query and selected original flags. No custom headers,
   credentials override, alternate endpoint, retry or booking mutation.
5. Choose the room with cheapest valid cash rate, deterministic code tie-break;
   for points-only use points. Prefer explicit ROOM_ONLY, then unknown meal plan,
   then other explicit meal plans. Within the room take up to two unconditional
   cash plans with distinct normalized cancellation descriptions, and at most one
   points plan. Do not replace public plans with MEMBER_DISCOUNT plans; any later
   conditional extra must be explicitly identified. Exact closed `NO REFUND`
   wording can establish refundable=false; otherwise preserve policy prose and
   leave refundability/deadline unknown. Never infer breakfast from branding.
6. For selected plans read summary.response.rateDetail using the source contract.
   Return bounded nightly rows (at most30), totals, up to20 itemized taxes/fees,
   summary flag proof and request provenance. Read summary rateFlags as a keyed
   object, list flags as an array, gate before reading amounts/prose. Confidential
   summaries reject; rateChanged records that the summary supersedes the stale
   nightly figure for that summary offer. Failed summaries preserve list offers.
7. Independently validate in the host: exact night date set, no duplicates, cash
   nightly sum=beforeTax, beforeTax+tax=afterTax, itemized sum=tax, and points sum=
   totalPoints when applicable. Missing is null, never implicit zero. Normalize
   finite nonnegative USD values to integer cents only when distance from rounded
   cents is <1e-6; retain separate integer points. Bounds apply before iteration,
   string/JSON output and arithmetic. No page-computed reconciled boolean as proof.
8. New native offer provenance must be admitted explicitly by HotelOffer validation,
   separate from roomless hotel cards. List offers are per-room/night using the
   public UI contract; summaries are per-room/stay. For one room their requested
   scope is all_rooms_stay. Keep provider amount basis explicit. List cash.amount
   is the source per-room/night rate with taxes unverified; summary cash.amount
   is the verified after-tax per-room/stay amount. cash.total stays absent while mandatory hotel charge
   completeness is unknown. Preserve itemized source labels and inclusion/scope as
   taxes-and-fees information, never guess TAX versus FEE. Budget checks requiring
   complete cash totals remain budget-unverified. Correct CLI/source/skill help.

### Bounds, failure handling and later stages

Per property: navigation/settling10s, list GET10s, each summary GET6s, projection3s,
MAIN absolute budget32s and injection lease35s; retain owned cleanup reserve.
Overall enrichment work deadline60s includes up to3s connection wait,3s capability
probe,45s flow work and8s owned cleanup (59s normal bound). Exceptional timeout
allows up to10s acknowledgement grace before a cleanup failure (about70s hard
bound). Caller cancellation is fatal; internal enrichment timeout preserves cards
only after acknowledged cleanup. Pass the remaining injection lease minus1s to
the MAIN reader (4000–32000ms) so it can skip summaries before expiry. Degrade
summary count rather than overrun the page deadline.
All reads require same document/query around awaits, expected origin/URL/status,
JSON MIME, bounded body and abort/cancel/release in finally. Statuses distinguish
unsupported/missing data, denial, timeout, cleanup failure and invalid response;
none may be called sold out or login-required without evidence. No stale fallback.

Homogeneous multiroom is UNTESTED, not impossible: the site multiplies per-room
stay totals by requested room quantity. Later enable after two-room live acceptance
with separate perRoomStayTotal/quantity and host recomputation; label
`derived-per-room-times-quantity`. Heterogeneous occupancy/children need their own
supported request representation and acceptance. Native mixed can be represented
by one CASH_POINTS/POINTS_CASH plan containing both components, with separate
refund/split rules unknown; never combine unrelated cash and points plans. Keep
IHG's existing mixed representation compatible. Enable this stage only after live
native mixed evidence and ordinary acceptance. Reward certificates remain deferred.

### Verification and recovery

Serialized reader fixtures must exercise arbitrary dates/property/adults,
restricted flags/getters, room selection/policy diversity, exact GET arguments,
summary failure survival, keyed flags, nightly/tax reconciliation including binary
cent tails, late/hung reads and cancellation. Transport tests assert exact new
capability, malformed response rejection, cancellation and owned-tab-only cleanup.
Harness regressions assert preservation of cards, automatic selection/filtering,
native provenance rejection cases, scope/units/charges, partial coverage, budgets
and ordinary cash/points comparison. Run relevant node tests, npm run check,
build:hotel-browser-extension and actual-source Claude review before installation.
Then a fresh subagent must use only the skill and ordinary hotel command on a
realistic synthetic request: cash plus points, dated rooms/cancellation and visible
charge uncertainty. Mocked fixtures or developer success do not pass acceptance.
Root alone handles device installation/private state and exact rollback to prior
extension bytes if handshake/cleanup fails. No credentials or account changes.

### Alignment and critique resolution

Codex and Claude explicitly align on hyatt-room-quotes-r1. Initial objections
resolved: missing response occupancy echo does not prohibit labelled arithmetic;
an IHG-specific mixed type cannot define Hyatt's capabilities; retain source
itemized charges instead of discarding them; host must independently reconcile
nightly rows; choose distinct cancellation options instead of two cheapest copies;
no user-facing enrichment flag. The new room action advertises its own capability13
while existing card capability12 remains compatible. Public-source-only discussion
was sufficient; live/private device data were not needed for collaborator review.

Room-quotes-r1 review timing correction: both providers aligned on the60s normal
enrichment work deadline plus10s exceptional cleanup acknowledgement grace. The
original45s harness and45s flow collision could discard a correct partial result;
passing the actual remaining MAIN budget fixes slow-navigation truncation.


### Room-quotes-r1 implementation review

The ordinary integration is implemented and source-reviewed by Claude Code. The
review found a harness/flow deadline collision and nullable points-filter mismatch;
both are fixed, with regression coverage. The final source verdict is CLEAR.
The affected suites passed389 tests (108 reader/flow/harness and281 host/worker);
TypeScript checking, production extension build and diff checks passed. These are
regression checks, not live acceptance. A fresh ordinary skill consumer returned cash and points hotel cards, but no
selected room or charge summaries. Room-quote live acceptance therefore failed;
exit0 alone is not a pass. The broader four-provider goal remains
incomplete, including Marriott reliability/points and current saved-credential
recovery for IHG/Hilton.


Room-quotes-r1 live finding: combined cash/points selected the points-filtered
room route while requiring a cash candidate to select a room. Synthetic fixtures
incorrectly placed both categories on one filtered list and missed this gap.
Public provider source separates standard cash and points-filtered room results.
The correction must request each payment mode independently and preserve each
actual room identity rather than infer cross-payment room equivalence.

## Separate room payment captures — hyatt-room-quotes-r2

Status: jointly aligned by Codex and Claude Code before implementation; live
acceptance pending. This corrects r1's incompatible combined request, not the
requirement to return cash and points room options through the ordinary tool.

For the one selected matching hotel, issue one room request for each requested
payment in cash-then-points order, with an exact single-payment query. A standard
room result supplies cash plans; a points-filtered result supplies award plans.
The normal tool handles this automatically. The production reader, transport,
capability13 and installed extension remain unchanged. No additional setup,
credential access or browser mode change is required.

Each operation has its own controller,60s work budget and10s exceptional cleanup
acknowledgement grace. Close the host and its owned tab before the next request,
while holding the existing profile lock. Combined enrichment therefore allows
120s normally and approximately140s exceptionally, in addition to hotel-card
retrieval. The OS lock has no owner lease; comparison has no outer timer. No
provider-result retry is added.

Normalize each response against its exact single-payment query; only issue modes
present in the original query. Validate all final offers against the original
query. Retain the actual selected room code per payment; cash and points may
refer to different rooms and must not imply equivalent room products. Count
distinct selected room codes. At most two cash plans and one points plan, each
with a list and optional summary offer, preserve the six-native-plus-two-card
bound. Room display limits apply to room selections, not payment modes: the
default three includes both, but an explicit one may hide a payment selection.

Accumulate per-mode outcomes in roomsCoverage. Successful room offers and hotel
cards survive another mode's soft failure. Set scalar roomsError only when no
native offers were produced; do not label a partial success wholly unavailable.
Caller cancellation and unconfirmed cleanup remain fatal to the whole search,
including previously collected offers. Coverage detail mentions reconciled
summaries only when a room-summary offer exists for that mode. Empty supported
quotes, including a mixed-only award response, never establish no availability.
All fee, budget, eligibility, mixed-payment and multiroom limitations from r1
remain unchanged.

Harness fixtures derive categories from a single request's filter and refuse
combined room input. Reader fixtures default to source-shaped payment-separated
lists; deliberately mixed shapes are identified as adversarial selection tests.
Regression coverage must assert cash→close→points ordering, both partial-failure
orders, independent deadlines, cancellation/cleanup stopping later modes, distinct
room identities, eight-offer bound and honest projection/coverage. Source review
and a fresh ordinary skill-only combined consumer are required before acceptance.

Joint critique resolution: rejected an in-reader second filter request because it
would change same-document proof; rejected a single-filter shortcut because it
loses requested payment coverage. The subset relation permits future per-offer
payment validation; no rule forbids it. Profile-lock and comparison bounds were
checked in source. Both providers explicitly aligned on this revision.


### Room-quotes-r2 review and live result

Claude Code reviewed the frozen correction and returned CLEAR after checking the
existing independent per-payment cap (two cash, one points). No extension change
or reinstall was needed.118 affected regressions, TypeScript and diff checks
passed. The ordinary search boundary now also validates the final combined result.

A fresh skill-only consumer ran the ordinary cash/points search for Hyatt Regency
Miami, November23–26,2026, two adults in one room, without login or provider-result
retry. The provider-reaching command exited0 in37seconds. It returned cash room
ADDT with two plans, two reconciled stay summaries and included itemized taxes:
Advance Purchase688.17USD and Standard Rate810.21USD. Policy/payment prose was
preserved; complete mandatory charges and categorical refund guarantees remain
unverified. The hotel card also returned8000World of Hyatt points per room/night,
but zero supported selected award rooms and no award summary. This is partial
acceptance, not completion of award-room comparison or the four-provider goal.
No award availability conclusion follows from the empty selected quote set.


## Public award points visibility — hyatt-room-quotes-r3

Status: jointly aligned by Codex and Claude Code before implementation; live
acceptance pending. This corrects an overbroad confidentiality
filter; it does not relax account or rate-eligibility verification.

Hyatt's public room-price renderer displays POINTS before the confidential cash
fallback, and the nightly/total renderers exempt point categories from cash
confidentiality. The source's isConfidentialRate helper applies to CASH only.
Our quotes reader must retain public pure-point rates while omitting their cash
fields entirely. Public evidence: main.a1a2f590.js, room-rates-modal price renderer,
isConfidentialRate, shouldShowNightlyConfidentialRate, review-price-breakdown.

Scope: ordinary quotes mode only, exact POINTS category. Read category and flags
through own-data descriptors before any amounts or descriptive fields. Retain
CONFIDENTIAL in the bounded sanitized flags only for POINTS. All other audience
restrictions continue to block the rate. Existing seed/native diagnostic behavior
remains unchanged. Raw valid flags stay page-local for the existing summary GET.

Project POINTS list cash fields (rate, rateAfterTax, rateFee) to null without
reading them. For POINTS summaries project nightly cash, all cash totals and taxes
to null/empty without reading the raw monetary fields; validate dated nightly
points and independently reconcile their sum to totalPoints. Additional cash fees
remain unknown, never zero. Cash behavior and validation remain unchanged.

Malformed flags/accessors, unknown categories, audience restrictions and query
mismatch remain failures. Independent quotes validation checks every POINTS
plan's cash projection and every POINTS summary's null cash values; changing the
category or injecting old monetary fields cannot pass. The shared seed validator
accepts CONFIDENTIAL only for POINTS with the restricted cash projection.

No new endpoint, login, tab behavior, deadline or recovery path. Same action, capability14 and Hotels0.1.82. An outdated extension produces
update-required before opening a room tab; card capability12 is unchanged. Regression checks cover exact flags, category
mismatches, descriptor/getter traps and sentinel exclusion, sums/dates, and all
cash regressions. Source review precedes root-only guarded installation and a
fresh ordinary skill consumer. Live failure remains a failure of acceptance.

The shared seed validator allows CONFIDENTIAL only for POINTS with null cash,
while the quotes validator enforces null cash for ALL POINTS list plans. This
preserves seed/native diagnostics. One flags traversal retains a checked snapshot
for the native summary request, avoiding a second read of the raw array.

Boolean allConfidential and stayConfidential do not hide pure points: source
TotalPoints and shouldShowConfidentialRate exclude POINTS from cash concealment;
stayConfidential affects only a TotalCash footnote. Permit boolean true only on
POINTS; retain malformed/accessor rejection and all CASH guards. Both providers explicitly aligned on this final
revision after reviewing the additional public TotalCash/TotalPoints source.


Verification: run the serialized reader and independent protocol tests, all
Hyatt harness/offer/flow regressions, host/worker compatibility tests, TypeScript
checking and production extension build. Review the frozen source, then ROOT
installs only the reviewed hotel worker/manifest with exact rollback and verifies
card12/room14/Marriott14 without provider navigation. A fresh consumer must use the
skill and ordinary combined cash/points search and report actual room quotes,
stay totals, fee limitations, exit status and cleanup evidence. Do not call a
card-only result an award-room pass. Recovery is exact prior worker/manifest;
credentials, helpers and unrelated tabs remain untouched.

Joint critique resolved: blanket shared-validator enforcement would change seed
contracts, so use a quote-specific all-POINTS check. Version14 makes stale installs
explicit. A second raw flag read could diverge from the screened snapshot, so
retain the validated copy. Source evidence resolves stayConfidential without
assuming that any particular rejected live rate carried that flag. Native mixed
and broader occupancy remain outside this revision and within the overall goal.


### Room-quotes-r3 source review and regression verification

Claude Code reviewed the actual frozen reader, both validators and serialized
tests against r3: CLEAR, no blocking findings. The root verified the manifest and
host/worker capability propagation. All406 affected Hyatt/offer/flow/host/worker
regressions passed, along with TypeScript, extension build and diff checks.
The guarded update to Hotels0.1.82 verified card12, room14 and Marriott14; its
owned reload tab closed and protected device state was unchanged. Live ordinary
acceptance remains pending and is required before calling this correction proven.


### Room-quotes-r3 ordinary acceptance

A fresh ordinary skill consumer completed one cash/points call in32seconds,
exit0, without login or provider-result retry. It returned a named POINTS room
and award plan at8000points per room/night with provider cancellation/payment
prose. This establishes the corrected public-point list path through capability14.
The award summary returned invalid-response, so no reconciled stay points total
was available. Cash hotel cards remained available, but the cash room operation
returned connection-required in this run. Earlier cash summary success must not
be combined with this run to claim a complete simultaneous room comparison.
Overall acceptance remains partial and the four-provider goal remains incomplete.


## Room connection and summary rejection evidence — hyatt-room-quotes-r4

Status: jointly aligned by Codex and Claude Code before implementation; live
acceptance pending. This preserves r3's parsing and visibility rules while making
ordinary room reads tolerate the existing reconnect schedule and explain failures.

Room-mode host.wait uses35000ms, matching the card/default host contract. The
existing worker retries reconnects every500ms before its30-second alarm;3000ms can
reject a healthy connection. No provider retry or host-lifecycle change is added.
Keep the original per-mode60000ms work timer and10000ms exceptional cleanup grace,
including handshake time; never reset it after handshake. A long handshake leaves
less room-reading time. A dead connection can cost35s per requested mode, bounded
by the existing mode deadline. Caller abort and failed cleanup remain fatal.

Extend only the summaryStatus enum with invalid-shape, invalid-category,
invalid-flags, invalid-currency, invalid-points, invalid-dates and invalid-sums.
Replace summary guard rejection tokens at their existing positions; do not reorder
guards or relax any accepted value. Category mismatch/accessor -> category;
flags and confidential controls -> coarse flags without revealing the flag name;
USD requirement -> currency; non-object containers, arrays, cash scalar/tax shape
-> shape; bad or missing required points -> points; date format/duplicates/range
or night count -> dates; unsafe sums or arithmetic disagreement -> sums.
Split combined missing-points/sum and missing-cash/missing-points guards so their
classification is exact. Non-object screenFlags container is a shape failure.

The catch first preserves fatal context change/total deadline behavior, then maps
only known tokens. Its default is invalid-response, never unavailable; unavailable
is preserved only for the explicit native-envelope failure. Malformed JSON remains
invalid-response. Every failure keeps summary=null and is counted as a failed
attempt; nightly list offers survive. Existing coverage groups the finite statuses,
so no extra harness mapping, diagnostic command or user orchestration is needed.
No raw values, arbitrary errors or new page fields are exported.

Room capability15 and Hotels0.1.83 identify the new behavior. Card12/Marriott14,
endpoints, credentials, tabs, profile locks, cash guards and other providers stay
unchanged. Numeric-string and currency relaxation remain deferred until the gate
is evidenced; this revision changes diagnostics, not provider-data acceptance.

Tests: delayed handshake beyond3s succeeds; disconnected handshake bounded; caller
cancel prevents dispatch; handshake consumes the same unreset60s; cleanup unchanged.
Each summary guard emits the intended finite status, malformed JSON/unknown errors
remain generic, and valid/restricted/hidden-field regressions still pass. Run
focused tests, TypeScript, full affected regressions, extension build and frozen
source review. ROOT installs reviewed worker/manifest with exact rollback and
provider-free verification; fresh skill-only ordinary consumer tests the actual
cash/points room response. Partial or rejected quotes are not full acceptance.

Alternatives: another private diagnostic build would leave ordinary errors opaque;
a single persistent host would require a larger lifecycle change. Both are deferred.
Joint critique resolved the catch fallback, guard ordering, split classifications,
coarse flag reporting and unreset deadline test. Optional minimum-work-window and
separate cash-scalar bucket were declined to keep this correction bounded.


### Room-quotes-r4 source verification

Claude Code reviewed the frozen reader, protocol, harness and synthetic tests
against r4: CLEAR, no blocking findings. Root verified the manifest and capability
propagation. All 413 affected regression tests passed, as did TypeScript, the
production extension build and diff checks. The guarded Hotels 0.1.83 update
verified card capability 12, room capability 15 and Marriott capability 14,
with protected device state unchanged and the owned reload tab closed.
A fresh ordinary skill consumer is required for live acceptance.


### Room-quotes-r4 ordinary acceptance

A fresh ordinary skill consumer completed one combined cash/points search in
63 seconds, exit 0, without login or provider-result retry. Both requested modes
returned a named room and policy prose. Cash summaries reconciled for two plans;
the points nightly rate was retained but its stay summary failed with the new
`invalid-currency` status. This run establishes combined cash-room and nightly
award-room retrieval, not a verified full-stay points comparison. The reconnect
change worked in this invocation; repeated-run reliability remains unproven.
The next correction must remove the points summary's unsupported dependency on
cash currency metadata while preserving points/date/flag validation.


## Pure-points summary currency — hyatt-room-quotes-r5

Status: explicitly aligned by Codex and Claude Code before implementation; code and
ordinary live acceptance pending. Hyatt's public RateType dispatcher passes no
currency to Points, while Cash and mixed modes receive it. Points and TotalPoints
render numeric points independently of cash currency metadata. Requiring USD on
a pure POINTS summary is unsupported by this source contract.

For exact POINTS only, keep category and flag checks first, then short-circuit the
existing USD guard before reading currencyCode. Project both currencyCode and
hotelCurrencyCode to null without reading either property. Keep the USD guard at
its current position for CASH and preserve every cash validation rule. Keep
numeric points, dates, categories, flags and independent sum reconciliation strict.
No numeric-string normalization, mixed/certificate support or new endpoint.

Wire currencyCode becomes USD|null. Independent validation requires USD and the
existing hotel-currency rule for CASH, and exactly null/null for POINTS. Test both
cross-direction injections. Top-level query/context and room-list USD checks stay
unchanged. Amountless normalized cash blocks retain the existing requested USD
context; null wire metadata does not establish any award cash amount or fee.

Room capability 16 and Hotels 0.1.84 are required because the points wire changes;
card 12 and Marriott 14 remain unchanged. No browser, credential, lifecycle or
recovery changes. Tests cover absent/null/non-USD/malformed/accessor metadata with
zero POINTS descriptor reads, cash USD enforcement, points/date/flag/sum failures,
wire currency injection, and normalized stay points with unknown cash fees.

Verify focused tests, affected regressions, TypeScript, extension build and frozen
source review. Root installs only reviewed worker/manifest with exact rollback,
provider-free capability verification and owned-tab cleanup. A fresh consumer
uses the ordinary skill search for cash and points. Partial output is not full
acceptance; remaining failures are reported by the existing finite statuses.

Alternatives: fabricated USD or copying unused currency would retain the incorrect
dependency. Null projection follows the existing pure-points cash omission.
Joint critique resolved explicit CASH-side USD enforcement in the validator,
short-circuit operand order, unchanged guard position, required version bump and
the distinction between wire currency metadata and amountless normalized cash.


### Room-quotes-r5 verification and ordinary acceptance

Claude Code reviewed the frozen reader, protocol, fixtures, tests and compatibility
changes: CLEAR, no blocking findings. All 417 affected regression tests passed,
as did TypeScript, production extension build and diff checks. Guarded installation
of Hotels 0.1.84 verified card 12, room 16 and Marriott 14, preserved protected
device state and closed the owned reload tab.

A fresh ordinary skill consumer searched Hyatt Regency Miami for November 23–26,
2026, two adults and one room, cash and points. One provider-reaching command
completed in about 62 seconds with exit 0 and no new login or provider-result
retry. Both cash plans and the points plan had reconciled stay summaries: USD
688.17 advance purchase, USD 810.21 standard, and 24,000 World of Hyatt points.
The named room and cancellation/payment prose were returned for all three plans;
included state and occupancy taxes were itemized for cash. The points summary
passed its date and independent sum checks after removal of the cash-currency
dependency. This accepts the ordinary one-room cash/points room-quote slice.

It does not establish exhaustive room coverage, product equivalence, account
identity, complete mandatory charges, refund guarantees, native mixed payment,
broader occupancy or reliability across arbitrary searches. Additional award cash
fees remain unknown. Marriott reliability and current IHG/Hilton credential
recovery remain separate unfinished work in the four-provider goal.

## Two identical adult rooms — hyatt-multiroom-r2

Status: final behavioral plan explicitly and unconditionally aligned by Codex and
Claude Code before implementation. This extends room-quotes-r5; the four-provider
goal remains incomplete. A manual user check confirmed Hyatt and Marriott pages
work with or without login; no further login is justified by those observations.

Support one or two identical rooms, each with 1–4 adults and no children, cash and
points separately or together, USD, through ordinary search/compare. Reject other
quantities, heterogeneous occupancy and children before browser work. Query room
count is optional for compatibility (omission means one); explicit counts must
be numeric integers 1 or 2. Send adults per room, not summed adults. Verify actual
search parameters and quickbook siblings, native room bootstrap and native query
all agree with the requested count; provider clamping or missing counts fail proof.
The existing-tab DOM diagnostic remains one-room cash only.

Hyatt's public TotalCash/TotalPoints and tax renderers multiply per-room stay
summary amounts by numRooms. Carry room count through the native room and summary
GET query. Keep the extension wire faithful to observed per-room amounts; reconcile
nightly dates, totals, taxes and points independently before normalization. The
harness alone scales summary cash, points and every included tax row once, using
safe integer cents/points. One selected room type has quantity equal to the query
room count. No booking, cart, hold, credential or browser-lifecycle changes.

The two-room hotel-card and room-list amount units remain unverified: PER_NIGHT
and a renderer without multiplication do not prove per-room versus aggregate
meaning. Keep amounts unchanged, use unverified scope/basis, and prohibit budget
verdicts when a budget is requested. One-room prices retain existing scopes. For
two-room property selection use the displayed window; when only budget-unverified
candidates remain, use deterministic identifier order for provisional enrichment.
Neither selection claims the cheapest/best property. No inferred stay totals
from leading cards or nightly lists.

Normalized native provenance uses amountBasis: provider-per-room for one-room
quotes, unverified for two-room lists, derived-per-room-times-quantity for two-room
summaries. providerAmountBasis also becomes unverified for two-room lists. Derived
cash requires providerPerRoomCash, providerPerRoomTaxTotal and ordered
providerPerRoomTaxes (name/amount rows), and forbids a points multiplicand. Derived
points requires providerPerRoomPoints only. Non-derived offers forbid multiplicands.
Validate safe integer cash-cent/point products, every tax name and scaled row, source
row sum against source tax total, and scaled row sum against scaled source tax total.
Render the per-room multiplicand and derived all-room amount separately. Mandatory
charge completeness, award cash fees, response query echo, account/rate eligibility
and product equivalence stay unverified. These are incomplete quoted amounts, not
verified final payable totals. Native mixed/certificates remain out of scope.

Relevant code: browser-extension hotel hyatt-public-query, hyatt-initial-price,
hyatt-room-seed-page/protocol and hyatt-room-quotes-protocol; hotel-harness
hyatt-public-search, hyatt-initial-search, hyatt-room-quotes, offers and types.
Sequence: propagate count and proof; normalize units/derived summaries; update
rendering/contracts/skill; regressions and build; guarded device update; fresh
ordinary consumer acceptance. Card capability 13 and room capability 17 move
together with Hotels 0.1.86; other capabilities remain unchanged. Unsupported
occupancy coverage describes identical rooms only rather than calling all
multiroom unsupported. Preserve exact previous worker/manifest for rollback and
verify protected device state and owned-tab cleanup.

Verify query/count/type/URL mismatches, missing/defaulted/clamped source counts,
unsupported occupancy, unscaled wire arithmetic, unknown two-room card/list units,
quantity equality, exactly scaled totals and individual taxes, closed provenance,
unsafe numeric products, scaled point-budget verdicts and unknown cash budgets,
one-room regression, capability rejection and cleanup. Run affected Node tests,
`npm run check`, `npm run build:hotel-browser-extension`, and `git diff --check`.
A fresh skill-only consumer requests Hyatt Regency Miami, November 23–26 2026,
two rooms with two adults each, cash and points. Report actual named room/policies,
provider per-room and derived all-room figures/taxes, and ambiguous card/list
units. Mocked fixtures, missing modes or login fallback are not acceptance.

Alternatives rejected: blindly retaining per-room card/list units; multiplying in
the extension; scaling headlines without tax rows; loosening quantity without query
proof. Joint critique resolved these plus closed multiplicands and honest budget
routing. Claude planning used only requested behavior and public Hyatt source;
repository-source export was rejected by automatic approval review, so no Claude
implementation review is implied. Session IDs/raw exchanges stay in local scratch.
Outstanding: implementation and live acceptance; broader rooms/children, mixed,
Marriott reliability, IHG/Hilton recovery and final cross-provider E2E.

### Multiroom-r2 implementation verification

Implemented count propagation and proof, unknown two-room card/list scopes,
closed per-room derivation metadata, cash/points/tax scaling, budgets and rendering.
All 613 affected regression tests passed. Final safe-number/null-row hardening
passed all 13 quote tests; adjacent shared-provider regressions passed 50 tests
with two existing skips and no failures. TypeScript, extension build and diff checks
passed. Source review was local; Claude's alignment covers the behavioral plan,
not an implementation review. Hotels 0.1.86 installation verified card 13/room 17
and unchanged Marriott capabilities, protected device state and owned-tab cleanup.
Fresh ordinary two-room live acceptance is running; no live success claimed yet.

### Multiroom-r2 fresh ordinary result and discovered provider limit

A fresh skill-only subagent ran the ordinary combined two-room search once after
an initial local IPC denial was retried identically through normal approval.
The provider-reaching invocation completed in 51.608 seconds, exit 0, empty stderr,
without new login or provider-result retry. Hyatt Regency Miami, November 23–26
2026, two rooms with two adults each: Advance Purchase USD 688.17 per-room stay
became USD 1,376.34 for both rooms; Standard USD 810.21 became USD 1,620.42.
Included state/occupancy tax rows were respectively USD 85.26/73.08 and
USD 100.38/86.04 for both rooms. Named room and policy prose survived.
Points enrichment selected zero rooms/plans. The retained 8,000-point card and
cash cards USD 198.94/224.81 had explicitly unverified units. This is a cash
success and a failed combined stay-points acceptance, not a full r2 pass.

Subsequent inspection of Hyatt's public room client found a stronger boundary:
WOH rateFilter plus numRooms >= 2 triggers invalidSearch/roomQuantityLimit and
suppresses generic no-availability messaging. The generic TotalPoints multiplier
used to justify r2 does not establish that the points route accepts two rooms.
The correction must explicitly report unsupported two-room award quoting and
preserve cash, rather than infer no availability, retry login, reduce occupancy
silently or multiply a one-room award. Joint planning on that correction is open.

### Revision hyatt-multiroom-r3 — aligned, implementation pending

Codex and Claude Code explicitly align on this revision. Public Hyatt client
code distinguishes WOH plus two rooms as invalidSearch/roomQuantityLimit from
unavailability. Retain tested two-room cash; override requested two-room points
coverage to unsupported even if an informational card exists. Explain the room
quantity restriction, recommend a one-room points search, and explicitly forbid
multiplying the card into two-room inventory or a verified stay total. Keep card
capture for now; Claude recommended omitting it as an optional optimization.
Skip two-room points room work before creating its host or tab. Do not silently
reduce occupancy or issue an extra one-room request. Reject two-room points,
including combined native requests, at request/schema/serialized reader layers;
reject derived multiroom points in normalized offers. One-room points remains
unchanged. Preserve per-room cash/tax reconciliation and scaling exactly once.

Scope: current Hyatt public card/room path only. No authentication, helper,
Keychain, browser startup or other-provider changes. Room capability 18, card 13,
Hotels 0.1.87; install with exact 0.1.86 rollback. Implement narrow guards and
coverage, update skill and regression tests, typecheck/build, then fresh ordinary
subagent E2E of the same two-room combined example. Acceptance is real cash plus
explicit unsupported award coverage and no award room request, not all requested
payment modes or the broader four-provider goal. Test one-room preservation,
combined rejection before page access, unknown-unit budget honesty, and retained
cash. Source review remains local; Claude reviewed behavior/public evidence only.
Risks: provider restrictions may change; retain actionable limitations and avoid
invented inventory. No material disagreement remains. No new human approval is
needed for the already authorized implementation.

### Multiroom-r3 verification and bounded live acceptance

Implemented the aligned correction and installed Hotels 0.1.87. The 617 affected
checks initially had two failures (a stale capability assertion and page access
before the new early refusal); both were fixed. Final affected page/shared-provider
checks passed 103, with two preexisting skips; the other 615 affected checks had
passed. TypeScript, extension build and diff checks passed. Capability handshake
verified card 13/room 18 and unchanged Marriott capabilities; protected device
state stayed unchanged and the owned reload tab closed.

A fresh skill-only subagent executed one provider-reaching ordinary combined
cash/points query, after an identical approved retry of a pre-provider IPC denial.
Exit 0 in 43.96 seconds, no login or provider retry. Hyatt Regency Miami,
November 23–26 2026, two rooms/two adults each: Advance Purchase USD 688.17 per
room became USD 1,376.34, Standard USD 810.21 became USD 1,620.42; both summaries
and included tax rows reconciled. Points coverage explicitly reported the
one-room award restriction and remedy. The retained 8,000-point card remained
unknown-unit and was not presented as two-room award inventory or total.
Cash selection, source policy prose and count/fee uncertainty survived. Consumer
found no blocking usability defect but noted verbose repeated coverage and the
need to read policy prose under cancellation-unverified headings. No new helper
or credential work occurred. This accepts this bounded example and truthful
limitation only. Broader four-provider goal, Marriott reliability and current
IHG/Hilton session recovery remain incomplete.
