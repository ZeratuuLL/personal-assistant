# Marriott direct public results experiment
Current revision: replacement-read-r3 (latest amendment below; direct-r10 URL rules retained). Original revision: direct-r1. Status: root Codex and Claude explicitly aligned, including the corrections below; implementation frozen with local regression/typecheck verification. Final affected-source review, parent-controlled Hotels-only build/install and fresh live acceptance remain pending. Extends docs/plans/marriott-public-prices.md r4; its proposed r5 diagnostic-only change is deferred.

Objective: test whether the observed Marriott public /search/findHotels.mi accepts the user's explicit destination and known date/occupancy/cash parameters without homepage autocomplete. Unknown opaque parameters are omitted, not fabricated. Their optionality is unverified. No authentication/challenge bypass, APIs, account reads, credentials, foreground fallback or mode change.

Use the existing authenticated Marriott public-price transport and common result validation/reader/cleanup, rather than a second parallel stack. Add one finite developer-only action search-public-prices-direct-v1 to existing request union; normal ordinary search retains search-public-prices-v1. Response kind must distinguish direct versus native, and matcher enforce request/result action-kind correspondence. Independent Marriott public capability2→3; global hello11, discovery12, nativeMarriott5, Hyatt version2 unchanged. Add documented developer CLI marriott-direct-results.mts with explicit source/profile, connection-source/profile, full destination, check-in/out and1–4adults, optional existing scanLimit. One room, zero children, public cash only. No caller URL, selector, tabID or script. Return existing sanitized request echo/status/property observations with provenance; native selection/resolved destination must not be asserted from direct input alone.

Build only https://www.marriott.com/search/findHotels.mi using URLSearchParams of destinationAddress.destination + marriottManagedValues(query). All names/types/date aliases are observed. No fake seed for buildMarriottRequestedUrl, no placeId/cluster/searchType guesses, no other query keys. Existing native builder remains unchanged.

Add fixed HotelTabs.openMarriottResults(query) using the existing inactive about:blank tab creation and ownership registration before exactly one results URL update. Factor private owned-blank creation if needed; preserve existing open semantics and pending creation/descendant cleanup. Do not expose a generic URL primitive. No homepage request/autocomplete/native submit, no fallback after direct refusal.

Direct settling: after that one navigation, within existing8s result settling and global60s limits, require two identical ready trusted results URL/document samples; pending/loading/changing resets. Use existing marriottDestinationDocument and exact requested URL match. About:blank is pending, never a fake trusted native pin; direct has no retained-form success. Use strict pre/post reader pins and exact innerhref validation, no repin on guard failure. Existing native flow stays separate until common price read/validation/cleanup.

The existing URL destination echo is circular in this experiment. Extend the pinned public price reader with independent visible results-input proof before prices can pass in either path: exactly one public native text input id search-destination, name destinationAddress.destination, type text, safe label Destination (grounded in actual039 reader). Apply existing public/sensitive-form/ancestor/visibility checks BEFORE native value getter; bound and safe-text-check only that field value; require nonempty normalized full-place agreement with explicit destination. Export finite destinationProof: verified/missing/ambiguous/mismatch/unsafe (no raw field value); fail query-unverified/no properties otherwise. Preserve rendered CHECK IN/OUT and room/guest proof and all property/name/rate protections, unknown totals/fees/tax/refund/member/payment limitations. Add destinationProof nullable only before destination check for challenge/etc; validator enforces ready requires verified. Missing field/value is an experiment failure, not proof sites blocked.

Read the guarded price collector once, preserving current snapshot behavior and bounds for this narrow experiment. If rendering is incomplete, return finite honest proof/pricing failure; do not add blind polls or speculative deadline changes in this revision. Inspect observed outcome before deciding whether public result readiness needs bounded hydration handling.

Tests: exact fixed URL contents/encoding and no opaque values; invalid inputs no tab; owned inactive creation-before-update; exactlyoneupdate/no nativeactions; two equalready result pins; pending/loading/change resets; wrong/private origin or requested mismatch no read; strict pre/post pins; own tab/descendant cleanup on success/error/late create, preserve unrelated tabs; native path regression; serialized actual-result field proof good/missing/duplicate/hidden/private/mismatch/unsafe, getters not read before guards; protocol variant/capability/stale rejection; CLI normal wrapper/lock/concise results. Run affectedtests/typecheck/Hotels-onlybuild/diffcheck; reviewactualsourcewithClaude; rootcontrolledinstallprotects sharedhelper/accounts/connection. Fresh subagent realistic documented command Nov23–26,2026 MiamiFLUSA2adults returns actual dated properties or explicit failure. Developer pass is not ordinarysearch acceptance: if it works, separately align adoption into ordinary tool and test through skill. No four-provider completion from partialpass.

Recovery: revert isolated developer action/reader addition if incorrect; never retry login or recover credentials because a public experiment failed. Required native shared reader strengthening can surface missing destination proof honestly. No user permission question required for already authorized read-only public hotel engineering.

Canonical provider changes to the managed query can return site-changed at
direct-settle. That outcome does not alone establish site failure or which omitted
parameter was needed. Do not infer that from a query mismatch or retry unknown flags.

## Alignment corrections and acceptance limits

Add finite diagnostic stages `direct-navigation` and `direct-settle` to identify the actual direct flow. Never use `open-home` for the blank/results navigation. The independent capability bump covers the new diagnostic and page proof shapes, with native regression tests.

`destinationProof: mismatch` means the guarded rendered value does not match under the existing normalization. It does not establish incorrect geocoding or a different actual destination: provider spelling such as Florida versus FL may differ. Keep the strict full-place rule; canonical spelling is unknown until observed. A missing or mismatched public field cannot count as accepted dated prices.

Strengthening the shared reader with independent rendered destination proof changes ordinary native price acceptance too: it now rejects a page missing that proof. The ordinary entry route remains native pending experiment/adoption. This is intentional honest query verification and must be covered by regression tests, not represented as no ordinary behavior change.

Claude inspected the actual Marriott pin condition and confirmed it already tolerates tabs.status loading when a committed URL exists. Hyatt r3's unconditional tab-loading issue does not transfer to this path. Root accepts these corrections. No material planning disagreement remains. Tests prove code behavior; only the specified fresh live command proves the experiment, and the documented ordinary skill must separately pass after adoption.

## Local verification commands

Run the affected Marriott public query, serialized public-price page, direct/native flow, authenticated host/worker, wrapper and developer CLI suites. Run `npm run check`, `npm run build:hotel-browser-extension`, and `git diff --check`. Record exact commands/results and the independent actual-source review below before live acceptance. No credentials, browser state or installation actions belong to the implementation worker.

## Implementation verification and handoff

The frozen implementation uses the existing public-price host/worker dispatcher
and independent capability 3, with exact direct action/kind correspondence and null
native resolvedDestination. The ordinary action retains native entry. Its shared
reader now requires the guarded results-specific destination proof. Tab creation
factors existing blank ownership registration; direct entry issues one fixed results
URL update and reads the price snapshot once after two stable requested result pins.
Each direct document read is additionally capped by the remaining eight-second
settling budget. No source changes to host.ts/worker.ts or the shared credential
helper were necessary. The manifest, release skill, device installation and live
provider action belong to the parent.

Verification scopes (separate results, not a combined pass count):

- `node --import tsx --test packages/browser-extension/test/marriott-public-price-page.test.ts`: final 16/16 passed, exit 0. Covers known-only direct query encoding and guarded rendered results destination proof, including missing/duplicate/hidden/private/mismatch/unsafe and zero getter reads before guards.
- `node --import tsx --test packages/browser-extension/test/marriott-public-price-flow.test.ts`: final 20/20 passed, exit 0. Covers native compatibility, one direct update/no native action, query/pin/race rejection, finite proof failures, pending/changing samples, exact eight-second hung-read boundary, descendants and late owned creation cleanup.
- `node --import tsx --test packages/browser-extension/test/hotel-host.test.ts packages/browser-extension/test/hotel-worker-compat.test.ts`: 231/231 passed, exit 0. Covers public capability 3, refusal of stale capability 2 before actions, direct/native kind replay rejection, actual bundled dispatch and existing shared transport behavior.
- The initial three-suite query/page/flow/ordinary-service command had 41/42 passes; its sole failure was a destination fixture changing a label target without changing the input ID. The corrected reader suite above passed. Ordinary service/normal CLI suite `packages/hotel-harness/test/marriott-public-search.test.ts` passed all 7 tests in that command.
- The final affected flow/developer-CLI/native command passed 60/61 tests; its sole failure was the hung-read regression's shared driver advancing an extra 250ms after rejection. Replacing that test driver with explicit 7999+1ms ticks yielded the clean flow result above without a production change. `packages/hotel-harness/test/marriott-direct-results-cli.test.ts` passed 3/3, exercising the documented command, real wrapper and actual profile lock with synthetic local transport. `packages/browser-extension/test/marriott-native-search.test.ts` passed 38/38 in that same command.
- Final `npm run check` and `git diff --check` both exited 0 after all source and test changes.

Initial actual-source review: Claude approved the frozen nine-file production
snapshot without blockers. Root separately reviewed that source and identified the
direct read's remaining-window bound. The final two-file delta adds that cap and
clarifies normalized destination agreement in CLI text; final affected-source
review is pending and must not be inferred from the older approval. Exact raw
outputs, production snapshots/hashes and session metadata stay in local scratch.

Local fixtures do not establish omitted opaque parameter optionality, rendered live
destination spelling, live query acceptance or actual dated Marriott prices.
Next: parent final affected-source review and controlled build/install, then a fresh
consumer makes the documented November 23–26, 2026 Miami, FL, USA two-adult command.
Record its actual ready result or explicit finite failure; neither developer success
nor an error fallback establishes ordinary search acceptance.

## Actual-source review and installation

Claude reviewed the nine-file production snapshot and approved it with no
blockers. Root independently found the direct settling read could overrun its
eight-second window; the final correction bounds the existing read by the
remaining time, with no additional page action and no native-helper change. Claude
and root approved that actual delta and the normalized-agreement CLI wording.
The deterministic hung-read regression passed using the exact deadline. A timed
out read may finish later, but cannot produce an accepted result or replay a
website action; owned-tab cleanup remains in force.

The combined Hotels045 build passed. All thirteen changed Hyatt/Marriott production
hashes matched their reviewed final snapshots. Installation preserved the shared
credential runtime, account and connection hashes; the installed worker matched
the build and the manifest preserved its device identity key. No login or
credential access was performed. Fresh live developer acceptance is pending and
ordinary Marriott search still uses native entry.

## Fresh live outcome

A fresh subagent ran the documented direct-results command once for Miami, FL,
USA, November23–26,2026, two adults/one room/cash, after a pre-provider filesystem
permission retry. It returned timeout at direct-settle, exit1. Diagnostic total
elapsed was17152ms and stage elapsed17112ms; wrapper wall time18.844seconds. No
page, independent destination/date/guest proof or prices were returned. The
eight-second configured observation bound does not establish the cause of the
larger measured elapsed time; no scheduling or page-read cause is asserted.

No cleanup-failed outcome was reported; the result does not contain an explicit
cleanup success field. A separate90second metadata monitor sampled no Chrome
focus, hidden-state or on-screen window-count change. No provider retry, login,
credential access, foreground fallback or browser restart followed the failure.
The experiment and ordinary requested-price acceptance remain incomplete; the
timeout is not evidence of no availability or incorrect destination resolution.

## direct-r2 — observe settling conditions

Revision direct-r2 jointly aligned by Codex and Claude Code; implementation may proceed. Original direct-r1 live failure remains recorded
above and is not relabeled a pass. No deadline increase or source action yet.

Add required nullable directSettling diagnostic data, meaningful only while stage
is direct-settle: finite lastState (pending-navigation, document-loading,
awaiting-stability, read-timeout, tab-unavailable, or null), iteration count,
maxReadMs and maxPauseMs from existing wall-clock observations. Bound counters and
durations in the closed validator; scope derives from actual stage, null outside.
Use an internal observation callback/result from existing document pin reads to
distinguish existing null outcomes without additional browser reads. Pending
replacement/about:blank means pending-navigation; unavailable tab, document or script result means
 tab-unavailable (no usable document, not proof that the tab was closed); non-ready committed document means document-loading; transient
same-origin identity disagreement/first or different candidate means
awaiting-stability. Preserve terminal wrong-origin/private/query failures.
A genuinely timed-out document read sets read-timeout; a pause expiry retains the
prior observation. Wrap existing pause by remaining direct-settle time for parity
with Hyatt. Keep8seconds/global60seconds and all actions unchanged. This improves
observability and timer consistency; JS bounds cannot defeat event-loop suspension.
Large durations do not establish scheduling, networking or provider cause.

Independent Marriott public capability3→4 covers the required nullable field;
existing global/native/Hyatt capabilities remain unchanged. Ordinary native errors
keep directSettling null. CLI calls the fields last observations/observed durations,
not root causes. No context injection this revision: first learn whether any
committed candidate existed, using reads already taken. No new URL, submit,
navigation, login, browsermode, credential action, foreground fallback or retry.

Acceptance: deterministic pending/documentloading/alternating-ready/hung-read/
pause-expiry cases verify truthful state, timing categories and finite bounds;
wrong-stage/malformed payload/stale capability cases reject; native regressions
remain valid. Run focusedtests, typecheck/build/diffcheck and actualsource review.
Root installs once with shared state unchanged; fresh consumer repeats exactly the
same documented direct query once. Failure with truthful observations remains
failed requested-price acceptance, but must support a specific next investigation.

## direct-r2 implementation checkpoint: Hotels046
Implemented and reviewed by Codex and Claude Code. Claude's only blocker was the
ordinary CLI diagnostic reconstruction missing the new nullable field; it now
supplies directSettling:null and the affected CLI test passes. Marriott browser
regressions80/80, developer CLI3/3 and ordinary harness7/7 collectively pass.
The observation callback uses existing reads, ignores late completions, and does
not change the native flow. Combined typecheck/build/diff check passed. Hotels046
is installed with protected shared state unchanged; fresh direct acceptance
failed as recorded below. Historical direct-r1 live failure remains a failure.

## Hotels046 direct-r2 live outcome

A fresh consumer repeated the documented direct Miami, FL, USA request for
November 23–26, 2026, two adults/one room/cash. It returned timeout at direct-settle
(exit 1), with no rendered query proof or prices. Total diagnostic elapsed was
11,298 ms, stage 11,247 ms, and wrapper wall time 24.696 seconds. The last
observation was awaiting-stability after three iterations. Maximum observed
document read was 18 ms; maximum observed polling pause was 6,149 ms. The pause
dominates the measured wait; these observations do not establish its system or
browser cause. No cleanup-failed outcome was reported; there is no independent
cleanup-success field. This remains failed requested-price acceptance.

## direct-r3 — confirm a ready result without a polling pause

Status: Codex and Claude Code explicitly aligned on direct-r3, including all
critique resolutions below. Implementation authorized; earlier acceptance remains
failed. Keep developer-only direct entry, existing capability 4 and payload,
native settler behavior and 8-second/global 60-second bounds.

Confirm a ready, validated result by at most two consecutive document reads,
with no polling pause between the pair. Each new pair starts with no candidate.
Only identical ready href/document IDs succeed. Pending/missing or a changed
second pin cannot succeed; after at most two reads, use the existing bounded
pause before another pair. Wrong query/private/origin errors remain terminal,
and each read and pause uses the remaining deadline. Iterations continues to
count individual reads, not pairs; existing observed timings and late-callback
handling retain their meanings. No navigation, submit, context injection, focus,
credential action or timeout increase.

This intentionally weakens the temporal stability signal: two samples separated
by a nominal 250 ms pause become two consecutive samples. Each document read
already checks tabs.get, guarded executeScript and tabs.get identity. Downstream
price reading retains strict before/after final pins, exact requested URL and
independent rendered query/price proof. A premature stable sample must produce
a finite proof or pin failure, never a wrong quote. This helps a page stable on
arrival; pending pages can still spend time in a delayed pause. It does not
establish or repair a browser/system scheduling cause.

Tests: stable pair succeeds without pause; pending/changing pairs pause rather
than tight-loop; individual iteration counts remain comparable; malformed or
changed pins cannot reach prices; deadline/hung read/late callback/abort/native
regressions remain sound. Run focused suites, typecheck/build/diff check and
actual-source Claude review. Root installs the combined Hotels047 build, then
a fresh consumer repeats the same documented direct request once. Developer
success still requires separate adoption and ordinary skill acceptance. Rollback
is isolated to the direct settler; no shared credential or native flow changes.

## direct-r3 implementation review

The implemented direct settler uses fresh pairs and the existing bounded pause
after missing or changed evidence. Native settling is unchanged. Root and Claude
reviewed the actual source delta and approved it without blockers. Focused flow
32/32, native/public-reader 54/54 and scoped synthetic developer CLI 3/3 passed.
The initial CLI run failed in restricted execution and is recorded separately
from the passing scoped rerun. Combined typecheck/build and live acceptance await
the Hyatt component of Hotels047. The capped iteration count 64 means at least
64 observations when saturated; its unit remains individual reads.

The combined Hotels047 typecheck/build and relevant Hyatt/shared regressions
subsequently passed. Root verified the reviewed production hash and installed
the hotel extension with shared credential/device state unchanged. The installed
worker matched the build; fresh direct acceptance is now pending.

## Hotels047 direct-r3 live outcome

The fresh direct request reached price-read after 1,324 ms (reader stage 15 ms),
removing the previously observed settling timeout in this run. It still failed:
query-unverified, rendered destination proof missing, no accepted prices. Wrapper
wall time was 11.608 seconds, exit 1. Candidate/property counts were zero because
the reader exited before parsing inventory; they are not evidence of no rooms.
The expected field could be absent, hidden, excluded or changed; hydration delay
is a hypothesis, not an established cause.

## direct-r4 — bounded in-page result readiness

Status: Codex and Claude Code explicitly aligned on direct-r4 before code changes.
Keep one navigation, the existing six-second price injection and global 60-second
operation limits, and all strict requested-query and before/after document pins.
The shared price reader used by direct and native entry becomes async with a
fixed nested synchronous collector. Its results and proof gates remain the same;
the native entry/selection/settling flow is unchanged.

Run the guarded collector immediately. Return immediately for ready, refusal,
unsafe, ambiguous or mismatched evidence. Only an eligible missing-destination
query-unverified result, or pricing-unavailable with no parsed rate candidates,
may wait. Use in-page 250 ms polling of cheap fixed structural hints: the known
search-destination input shape and the known availabilityCalendar.mi rate-link
path. Do not read field values/prices in the polling predicate. This reuses the
existing async injection mechanism and avoids repeated cross-process reads. It
does not prove that page timers are immune to scheduling delays; both page and
worker delays remain possible. No scheduling cause is asserted from r3 evidence.

The optional wait deadline is capped at four seconds and the operation remainder,
leaving a bounded reserve for the final snapshot within the existing six-second
injection. Pass the deadline as a fixed tool-derived argument, never caller script
or URL. Two collector calls maximum: initial and final after hint readiness or
wait expiry if time/context still permit. Every loop and final snapshot checks
exact href; a change is terminal and never re-pinned. The normal post-injection
document pin remains mandatory. A longer read can expose document changes that
previously occurred after the snapshot; reject those rather than return stale data.

Add closed finite readiness evidence: destination element absent versus expected
id present with wrong name/type shape, hidden, public-context rejected, visible
empty or visible; ambiguity and not-evaluated are explicit as needed. No field
values, raw URLs, account details or arbitrary text. Record hint presence, wait
outcome and bounded observed elapsed separately from inferred causes. Rate counts
need a ratesParsed boolean: before inventory parsing it is false and zero counts
mean not evaluated; ready requires true. The validator couples the flag to the
counts/properties/failures so premature zeros cannot be presented as availability.
Public capability 4 becomes 5; native/global/Hyatt versions remain unchanged.

When hints never appear, return the final honest failure; do not invent a
no-results marker or infer no availability. No login, credential access, browser
mode/focus change, request replay or new navigation. Polling is a passive bounded
read of the same document, not a provider request retry.

Verification: async serialized reader handles late control/rate insertion within
budget, stable absent/changed-shape/hidden/private cases, terminal refusal or
query mismatch, exact href change, two-pass cap, deadline expiry and no field
getter reads in hints. Preserve every original price/query proof and native path
regression. Validate closed readiness/count coupling and capability rejection;
update harness fixture/rendering to distinguish unparsed counts. Run affected
tests, typecheck/build/diff check, actual-source Claude review, then one fresh
direct requested-stay test in the combined release. Live success still needs
separate ordinary-tool adoption and acceptance. Recovery is reverting this
readiness increment without changing auth or lowering proof requirements.

### Hotels048 review correction

The first actual-source review found a readiness defect before live testing:
shape-only hints could end the wait when a destination field or rate anchor was
still hidden or in a private context. The correction shares the collector's
visibility, public-context and sensitive-form guards with each fresh hint poll.
No field values or price text are read during polling. Initial eligibility and
the two-pass limit remain unchanged. An already exhausted wait budget now returns
one snapshot with budget-exhausted rather than labeling it expired.

The corrected serialized reader suite passes 25/25, including delayed visibility,
private and sensitive-form contexts, and zero budget. Earlier flow/transport and
wrapper suites passed; combined typecheck/build and fresh live acceptance follow
integration with Hyatt. Claude re-reviewed the corrected actual source and cleared the blocker with no
remaining source issues. This covers the corrected Marriott source, not a combined
release build or live provider acceptance.

### Hotels048 live direct-r4 result

The fresh same-query direct request failed query-unverified at price-read. The
results-specific destination control remained absent after4104ms of bounded
readiness waiting; both destination and rate hints were false, with two collector
passes and ratesParsed=false. No usable prices or no-availability claim follows.
No further login or retry occurred. Investigate the actual public document shape
before changing selectors or widening timeouts; current evidence does not show
why the expected control is absent. Ordinary acceptance remains pending.

## direct-r5 — reuse public failure context for direct-result diagnosis

Status: Codex and Claude Code explicitly align on this revision before
implementation. Hotels048 direct acceptance failed with an absent destination;
a separate normal tab at the exact constructed URL contained the exact light-DOM
control, requested date/guest headers and138 results (2804 elements,189 native
controls,66 visible). That supports the route and selector in that document,
but does not establish the failed background document's state or the cause.

Preserve entry routes, pricing proof, four-second readiness/two-pass limit,
60-second global deadline, quiet behavior and owned cleanup. Only the developer
`search-public-prices-direct-v1` action, after terminal `query-unverified` or
`pricing-unavailable` at price-read, may make one call to the existing
`HotelTabs.marriottFailureContext(id, queryPin, deadline)`. Reuse its original
committed document, guarded bounded public projection and existing validator
without changing the collector. No navigation, re-pin, activation, retry,
additional price pass, account read or new public parsing capability is added.

Snapshot the original price diagnostic before capture. A nullable result-level
`failureContext` annotates that original status/timing; every capture exception
becomes null and cannot replace the price failure. Attempt only with at least
18 seconds of global budget remaining (two guarded pin checks can consume6.5s
each plus a4s read); otherwise omit it. Returned `pin-changed` is a first-class
observation, never a reason to re-pin or retry. Successful/ordinary/other-status
results require null context. Preserve the existing23KiB context and128KiB total
limits; cleanup failure drops all context and prices. Marriott public capability
advances5 to6; global/native/Hyatt capabilities remain unchanged.

Developer stdout prints concise finite context status and available layout counts;
its existing private sanitized artifact contains the validated context. Acceptance
is one fresh same-query direct request yielding useful background-document evidence,
not price success: compare shell/unlaid/changed/rich document evidence with the
normal reference. A later rich capture alone cannot establish causation. Only
then select a price retrieval fix; prior failed acceptance remains recorded.

Regression verification covers eligibility, original status/timing preservation,
short/expired global budget and capture exceptions, original pin/no retry,
protocol coupling/size, cleanup precedence and concise CLI rendering. Run relevant
flow/protocol/CLI/transport tests, typecheck, build and actual source review before
installation. Recovery is removal of this isolated annotation if defective.
No human decision is outstanding. Critiques resolved: catch all capture errors,
snapshot timing first, preflight the full capture budget, preserve pin-changed
as evidence. Codex accepts all four Claude corrections and the direct-only scope.

### Hotels049 direct-r5 implementation checkpoint

Implemented the three-file annotation without changing the existing collector.
Root and Claude actual-source review found no blocking issues. Forty flow/protocol
regressions, seven final r5 regressions, ten CLI/harness tests and77 transport
checks passed. Typecheck passes after correcting test-only callback annotations;
build and diff checks pass. Initial CLI tests encountered a confirmed local uv
cache sandbox denial; the same authorized command passed with normal access.
The reviewed production hashes and installed bundle match; shared device state is
unchanged. Fresh live direct diagnosis is pending, and this release makes no
claim that Marriott prices now work. Earlier failures remain the acceptance state.


## direct-r6 — identify the interrupted price-read step

Status: Codex and Claude Code explicitly aligned before implementation; Hotels050
implementation and fresh live diagnosis pending. Hotels049 failed site-changed at
price-read after5939ms in that stage, with page=null and failureContext=null. r5
only annotates returned query/pricing failures, so this caught failure produced no
public layout evidence. That timing does not prove a document change or refusal.
A normal-tab reference contained the exact existing destination control and138
results; no route/selector change is justified by current evidence.

Add a finite observer to the existing HotelTabs.marriottPublicPrices method,
following directSettling's flow-local observer pattern. Set the phase before each
operation/check: pre-pin, execution, page-invalid, post-pin. Preserve all existing
calls, pins, reader, waits, errors, routes, cleanup and budgets. Surface a nullable
diagnostic.priceRead object containing the last attempted phase only when that
call throws, including the native path. This identifies the interrupted operation,
not its underlying cause. Clear the phase after a returned page; no complete enum
is needed. Ready stays diagnostic=null. Strict validation requires priceRead null
outside price-read; returned-page diagnostics must also have null priceRead.
Update every diagnostic literal, including the ordinary CLI reconstruction, and
print the finite phase in the developer CLI. Marriott public capability6 becomes7.

Deliberately do not extend failure-context eligibility this release. r5's direct
returned query-unverified/pricing-unavailable annotation remains unchanged. No
new capture, injection, retry, re-pin, browser activation or authentication is
added. A phase-only result can avoid spending17s on a context capture when a pin
is already known to have failed. Prices and ordinary direct-route adoption remain
separate acceptance requirements.

Implementation covers the existing method/flow/protocol and renderers with focused
regressions for all four interruption sites, native/direct results, timeout,
cancellation, cleanup, ready and strict schema coupling. Run affected flow,
protocol, CLI, wrapper and transport suites, npm run check, hotel extension build
and git diff --check; root and Claude review actual source before protected
Hotels-only install. Then a fresh subagent performs the identical Miami, FL, USA
November23–26,2026 two-adult/one-room/cash direct command once. Use its phase and
original status/timing as evidence for the next fix; diagnostic success is not
price acceptance. Recovery is removal of this isolated observer/schema addition.

Critiques resolved: prefer finite interruption evidence before extending capture;
phase indicates last attempt, not demonstrated cause; attach only on thrown call;
include source and fixture diagnostic literals in schema migration. Both providers
explicitly align on direct-r6 and retain previous failed live results and the full
four-provider goal. No human decision is outstanding.


### Hotels050 direct-r6 implementation checkpoint

The four-file observer/schema/CLI increment and ordinary CLI reconstruction are
implemented. Root and Claude source review found no blockers. Flow/protocol45/45,
CLI/ordinary wrapper10/10 and updated shared transport/bundled routing checks pass;
typecheck and diff check pass. An initial CLI regression run encountered the local
profile-lock permission boundary and the same authorized normal-access run passed;
its failed output is retained separately. No live050 result is claimed yet.

Read status together with phase: page-invalid names the post-injection validation
position, which also checks cancellation/deadline, rather than establishing that
a returned page was malformed. pre-pin includes local ownership checks. The same
observer intentionally covers native and direct reads. Earlier live failures and
the full goal remain unresolved.

Hotels050 live checkpoint: fresh same dated Miami request reached and returned
from price-read (diagnostic.priceRead:null), with query gates verified but zero
property candidates. Same-document failure discovery showed0Results. Two later
read-only entry observations on one normal active tab at the exact constructed URL
both showed138Results. That tab was closed. This supports investigating loading
and visibility; differing timing/provider state prevent a causal conclusion.
Prices and ordinary acceptance remain unverified. Next bounded engineering test
uses one owned inactive tab and the existing entry reader before/after activating
only that tab; no production foreground fallback or new browser launch is added.

## direct-r7 — bounded readiness for delayed public results

Status: Codex and Claude Code jointly aligned before implementation. Hotels051
pending. A parent-owned inactive tab at the same fixed requested URL showed
138Results and eleven availabilityCalendar links without activation. The read was
about62seconds after creation, confounded by bridge startup and agent timing; it
does not measure exact hydration latency. It establishes that inactive loading can
work. The previous tool returned0Results after its4second readiness wait.

Retain the same pinned document, initial collect, eligibility (missing destination
or parsed zero candidates), guarded destination/rate-link hints,250ms polling,
immediate hint-ready exit and one final collect. Increase maximum in-page wait
from4 to30seconds and outer injection bound from6 to32seconds; global60seconds
unchanged. In-page wait deadline is min(now+30000,globalDeadline-20000). Outer
bound is min(32000,globalDeadline-now-18000), reserving2seconds for final snapshot
and an opportunity for the existing18second failure capture. If that outer budget
is already exhausted, skip waiting and use up to2seconds of remaining global time
for the initial snapshot. Capture still uses its actual remaining-budget gate;
post-read pins and browser delays can consume the reserve, so capture is not
promised. No extension for mismatches/refusal/private context, navigation retry,
re-pin, new tabs, focus change or credential access. Existing diagnostic fields
record actual wait; capability advances7 to8. Snapshot parsing reserve stays2s.

Tests: delayed hints beyond4s, early readiness exit,30s maximum, short remaining
budgets/reserve, absent hints, changed document and unchanged privacy/query gates.
Review actual source with Claude, focused reader/flow/transport checks, typecheck,
build and diff check. Preserve shared device state at install; fresh documented
same-query consumer must return actual dated prices. A timeout disproves only
completion within this bound. Inspect wait and stage timing; their difference
includes pins and initial/final parsing, not solely final collect. Fixtures or
inactive entry metadata alone do not satisfy price acceptance.

Critiques resolved: preserve a budget opportunity for r5 failure capture, retain
2s snapshot reserve and inspect timing, no claim that30s was empirically derived.
The longer wait is one bounded test of the loading hypothesis, not proof of it.

Hotels051 r7 source review: Codex inspected the frozen three-file delta; Claude
reviewed the actual changes with no blocking findings.75/75 reader/flow regressions
and typecheck pass. Combined39 shared transport and2 bundled worker checks,
build/diff checks pass. Installed051 preserves protected shared runtime/account/
connection hashes. A fresh same-query documented consumer is running; no live
prices are claimed from these regression or installation results.

Hotels051 fresh live result: the same dated direct request failed site-changed
at price-read/post-pin (operation15,267ms; stage8,076ms; wall33.052s). The page
returned and passed structural validation before the final document check failed.
Its contents and precise pin failure are not retained by the current diagnostic.
No prices or query proofs were returned, and no cleanup failure was reported.
Do not infer that the longer wait found rates or that the failure was URL change.
The next discussion concerns retaining finite non-offer evidence already in memory,
while preserving the terminal document guard.

## direct-r8 — retain finite evidence at a failed price boundary

Status: Codex and Claude Code jointly aligned before implementation, including
the three corrections below. Hotels052 pending; price acceptance remains failed.

Phase-only diagnostics hid the original guard reason and whether the validated
reader found candidates. Preserve only information already available at the
failing operation. Do not add browser reads, re-pin, navigation, retries, focus,
authentication, timing changes or relaxed proofs.

A non-null priceRead becomes {phase,reason,pageRead,urlChange}. Reason is null or
one of the six existing pin failures: document-unavailable, document-not-ready,
origin-mismatch, url-changed, script-failed, document-changed, and is non-null only
at pre/post-pin. pageRead is null or a non-offer projection of the already validated
page: status,ratesParsed,candidateCount,propertyCount,readiness. Only post-pin can
retain it. No properties, names, amounts, links, destination or card evidence.
Terminal error still clears page and fails; a normal return clears priceRead.
This changes diagnostic retention, never the acceptance of a failed boundary.

For url-changed only, classify expected/current URLs at the ORIGINAL failing
check using already-read tab metadata; after-read checks compare expected.href
to after.url. Keep metadata on the internal error, leaving existing destination/
native result shapes unchanged. Fixed precedence: unavailable, origin-changed,
path-changed, managed-query-changed, other-query-changed, fragment-only,
equivalent. Include sorted unique changed managed key names only from the fixed
destination+marriottManagedValues vocabulary, plus added/removed key counts.
Never emit values, site-supplied key names, URLs or hashes. Bound each URL to8192
characters and each parsed query to128 entries. Malformed/overbound inputs produce
unavailable with empty names/null counts. Compare per-key value lists including
multiplicity; equivalent permits only parsed equality despite ordering/encoding.
Pending navigation remains document-not-ready with no URL classification.

Keep protocol closed and coupled: reason only at pre/post-pin, projection only
post-pin with outer page null, URL classification only for reason url-changed.
Generic errors may leave reason null. Projection independently validates the same
page status enum, finite bounded counts, unparsed implies both counts zero,
propertyCount<=candidateCount and existing readiness couplings (paired hint
nullity, passes, not-needed/hints-ready/budget-exhausted/context-changed). Update
every nested exactKeys and priceRead fixture; null literals remain unchanged.
Independent public capability advances8 to9; Hotels052.

Test six reasons, strict contradictory objects, normal-return clearing, absence of
offers/amounts after failure, managed value/multiplicity changes, exclusion of
private site key names, fragment/equivalent/multiple-difference precedence,
malformed/oversize URL input, unchanged action counts and cleanup. Review actual
source with Claude; focused tests/typecheck/build/diff; preserve protected device
state; fresh same request once. This does not promise one run will explain every
cause, and zero candidates would not prove waiting irrelevant.

Critique resolution: explicit class precedence; independent projection consistency
checks; complete nested fixture/validator sweep. Both providers align on r8.

Hotels052 r8 review/build checkpoint: Codex inspected the frozen four-file delta
and root CLI renderer; Claude reviewed both with no blocking findings.56 flow/
classifier,48 native/destination and3 CLI checks pass.41 shared transport and2
bundled worker checks plus final typecheck/build/diff pass. Reviewed source hashes
matched at install; protected runtime/account/connection files remained unchanged.
Fresh direct acceptance remains pending. A projected pageRead.status of ready
is still unconfirmed if the outer result failed; it never constitutes a quote.
Equivalent permits cross-key ordering/encoding differences, while same-key value
list order and multiplicity remain significant.


## direct-r9 — tolerate observed public presentation URL additions

Status: Codex and Claude Code jointly aligned before implementation. Hotels052
fresh direct consumer failed at price-read/post-pin: url-changed, other-query-
changed, one added key, no removed or changed managed keys. The reader itself
returned site-changed/context-changed, parsed false and zero properties. A separate
owned inactive public results page showed deviceType=desktop-web and view=list;
only those public presentation names/values were inspected and that tab was closed.
This supports a narrow correction, not an assumption that rates will then work.

Public-price checks alone may compare URLs as equivalent when those two query
keys are absent or singleton exact observed values. Reject duplicates and other
values. Remove only these pairs, then compare origin/path plus full parsed query
key-to-values maps (preserve within-key order/multiplicity), require empty hashes,
no userinfo, and exact HTTPS www.marriott.com/search/findHotels.mi. Unknown query
additions/removals/changes and every managed query change still fail. Keep original
query validation, same pinned document ID, readiness/no-pending-navigation checks,
DOM destination/rate proof and ownership checks. Do not navigate, change a URL,
re-pin another document or retry a failed read.

Apply the comparator at all public-price in-page URL checks, with self-contained
literals because that function is serialized, and at both pre/post document
checks including before/after URL comparisons within a check. A narrowly scoped
optional comparator on the internal document method defaults to exact equality;
existing destination/form/native callers remain strict. No other flow uses it.
Existing r8 diagnostic fields and cleanup semantics remain. Capability9 moves10.

Test both observed additions individually/together and unchanged URLs; reject
wrong/duplicate values, unknown/managed changes, fragments, origin/path changes,
pending navigation and document swaps. Confirm native checks remain strict.
Review source with Claude, focused regressions/typecheck/build, protected-state
Hotels053 install, then one fresh documented direct same-query live test. Only
if accepted prices pass should ordinary integration be evaluated. Direct remains
a developer experiment; no rates from this route have yet been accepted.

Both providers align. Critiques resolved: update every standalone page check and
both URL comparisons inside the scoped document check; define normalized equality
precisely. Future different presentation values fail clearly. Recovery reverts
this public-price-only equivalence; broader goal requirements stay unchanged.

Hotels053 review/build checkpoint: both providers reviewed the actual isolated
source changes with no blocking findings. Hyatt66 focused tests and Marriott225
focused/native regressions pass; shared transport43 and bundled worker2 pass.
Combined typecheck/build/diff checks pass and all reviewed production hashes match.
Installation and fresh live price acceptance follow; these checks are not live
provider acceptance. Supplemental Marriott failure capture for the direct public
route uses the same narrow presentation equivalence as the primary price checks;
native and destination capture remain strict. Hyatt's synthetic5,055-element sample changed from timeout
at10.744s to verified at3.377s; this is not a Chrome speed guarantee or proof of
the live failure cause.

## direct-r12 — supplemental diagnostic URL equivalence (jointly aligned)

Status: implementation approved by Codex and Claude; diagnostic-only acceptance
pending. A verified zero-rate result may gain only the measured `deviceType`,
`view=list`, or literal `#/0/` presentation additions before supplemental failure
capture. Reuse the public-price comparator for that capture so these additions do
not become a false `pin-changed`. Keep pending navigation, document identity,
managed query values, all other query keys and values, origin, path, and every
other fragment strict. Do not re-pin, retry, navigate, or make a pricing claim.

## direct-r10 — observed initial-result fragment (jointly aligned)

Status: implementation approved by Codex and Claude; live price acceptance pending.
Hotels053 fresh direct search returned no prices. A scoped observation of the
actual next tool-created inactive tab established the same Chrome instance as the
manual tests: `deviceType=desktop-web`, then literal `#/0/`, then `view=list`.
The r9 comparator rejects that fragment; alternate browser routing is unnecessary
to explain this run. Earlier runs' browser routing remains unproved.

Only the public-price URL comparator may accept no hash marker or the exact raw
suffix `#/0/`. Validate both raw marker and parsed hash; reject bare `#`, encoded
variants, `/1/`, `/0`, other fragments, and all previously rejected query changes.
Both sides may contain the accepted fragment. Preserve same pinned document,
query and DOM proofs, pending-navigation exclusion, and every other r9 boundary.
A fragment can affect client routing; this is a measured literal exception, not a
claim that all fragment changes are harmless. No URL writes, focus, retries,
timer changes, native-route changes, credentials or profile changes.

Implementation: update both self-contained comparators; bump Marriott public
capability10 to11 and Hotels0.1.54, retain Hyatt7. Test shared accept/reject corpus,
serialized readiness transitions, all four document URL positions, managed-query
changes with the accepted fragment, and strict native checks. Run focused tests,
`npm run check`, `npm run build:hotel-browser-extension`, and `git diff --check`.
Review actual source with Claude; install preserving device settings/shared helper;
then one fresh documented direct test for Miami Nov23–26 2026, two adults, one
room, USD cash. Ordinary integration requires accepted direct prices first.

Critiques resolved: both raw and parsed hash rejections must change; raw marker
check distinguishes no fragment from bare `#`; the helper and serialized copy
must remain equivalent. Both providers align on direct-r10. Exact site literals
may vary; if another unobserved transition appears, revisit the route instead of
blindly expanding this exception. Recovery reverts only this price comparator
change. Four-provider goal, filters, account reuse and ordinary E2E remain pending.

Hotels054 source checkpoint: isolated comparator/capability change reviewed by
Codex and Claude with no blocking findings; focused regressions96/96, transport24/24,
bundled worker2/2, typecheck/build/diff checks passed. Installed Hotels054 matches
that build and preserves protected device configuration and shared credential
helper files. A fresh documented direct consumer is running; no live pass claimed.

Hotels054 fresh live result: documented direct command returned ready, exit0,
34.52s wall time. Ten paired properties returned USD nightly-from amounts for
Miami, November23–26 2026, two adults/one room: citizenM Miami Brickell128 through
W Miami405. Destination/date/guest checks passed; resolvedDestination stayed null.
One pre-provider sandbox failure preceded an identical scoped invocation; no
provider retry or login. No cleanup failure returned. Parent has not independently
inventoried the closed tab. This is direct-command acceptance only; ordinary
adoption/testing is tracked in marriott-public-prices.md revision r5.

## replacement-read-r3 — one confirmed replacement during passive hints

Status: Codex and Claude explicitly aligned on this revision; implementation and
fresh ordinary live acceptance pending. This narrow exception supersedes the
blanket no-repin statement only for direct public-results price capture below.
The four-provider goal remains unchanged. The latest direct failure had no query
proof/rates, then a rejected hints injection; a bounded observation positively
identified a different results document. This is a repair hypothesis, not proof
that the new document contains prices.

Only `search-public-prices-direct-v1` may recover, once, after a validated initial
snapshot has query-unverified, missing destination (absent or visible-empty),
no parsed rates/candidates/properties, and a positively known initial HTTP2xx.
A plain rejected passive hints injection must then yield a positively observed
ready different document in the same owned tab at the existing narrowly equivalent
requested URL, guarded before/after the observation. The observed identity is the
sole replacement candidate; two further strict ready-document samples must match
it. Any third document, pending/loading/unknown state or query/URL change fails.
No recovery after a refusal/challenge/rate limit, partial/successful rates,
malformed replies, a structured flow error, initial/final snapshot rejection,
cancellation or timeout. Absent/null/non2xx initial HTTP status does not qualify.

Keep the original 60-second global deadline, fixed capture end and cleanup reserve
including observation/guards. Require the existing final-snapshot minimum budget
before dispatch. Clear old document proof, HTTP status, hints, rates and diagnostics;
read one final snapshot with all existing destination/date/guest/room/currency,
privacy/schema and pre/post document checks and fresh navigation status. No new
hints wait or second recovery. Do not navigate, submit, click, activate or create
another tab. Public rates still do not establish account identity. Cleanup failure
discards the result; unrelated tabs remain untouched. Native-form action and
supplemental failure-context capture keep their original pins and behavior.

Expose only an optional finite `documentRead: replacement` marker on page/price
read diagnostics and host coverage/errors; this makes a second empty result
recognizable without leaking IDs or combining epochs. Bump Marriott capability14
to15 and Hotels0.1.90 to0.1.91; wire version11 and Hyatt capability15 unchanged.

Implementation sequence: update the strict protocol and direct-only opt-in,
bounded reader/observation, host result coverage, regression tests, build/install,
then fresh documented ordinary Marriott consumer. Tests cover successful and still
empty replacement, all nontriggers, wrong query/refusal responses, epoch purity,
repeated swaps including during guards/read, deadlines/cancellation, no added
navigation/actions and owned cleanup. Run affected Marriott/transport tests,
`npm run check`, `npm run build:hotel-browser-extension`, `git diff --check`.
Fixture success is not live acceptance. Install through the normal updater while
preserving device connection/account/config and credential helper. Recovery reverts
only this direct reader exception; do not relax URL/query proof to obtain rates.

Critique resolution: Claude required explicit readiness at each sample, distinct
second-empty outcome, replacement disclosure and epoch-purity tests. Codex adopted
these and tightened to direct-only, positive2xx and a single observed candidate.
Both explicitly align replacement-read-r3. Claude's contribution was source-free
design review; local source review and ordinary provider acceptance remain required.
No outstanding design disagreement; provider viability remains unverified.

replacement-read-r3 implementation checkpoint (Hotels0.1.91): independent Codex
source review passed with no findings after the final single-pass trigger gate.
128 affected Marriott regressions,28 host transport tests and3 bundled-worker tests
passed; typecheck/build/diffcheck passed. The normal updater preserved installed
connection/account/config identities, and the installation probe passed in the
existing Chrome instance. Claude alignment covers design only, as recorded above.

Fresh ordinary consumer: one provider-reaching Miami November23–26,2026, two-adult,
one-room cash request exited1. It returned query-unverified: destination absent,
no rates, hints false, wait expired after31,238ms; overall34,339ms. Initial HTTP200;
no replacement marker or rejected injection in this run. Saved supplemental
public evidence found a complete document with31 elements, zero native controls,
no accepted links/scripts and one hidden frame. This does not establish a cause
or a provider refusal. No further provider request was made. No cleanup-failed
error was returned; physical tab cleanup was not independently verified. The
repair is regression-tested but live recovery is unverified and price acceptance
failed. Keep the four-provider goal open and do not broaden query or document
proof simply to return a price.
