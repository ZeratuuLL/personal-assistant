# Marriott results document catalog

Revision: **marriott-results-catalog-r1**. Status: Codex and Claude Code explicitly
aligned before implementation. This plan is also the reference spec.

## Objective and evidence

The user can use Marriott manually with or without login. The ordinary057 dated
cash search still timed out during its final DOM snapshot. Its first snapshot
returned a missing destination before parsing any rates; zero candidates therefore
are not evidence of empty inventory. The direct054 investigation previously
returned ten dated DOM prices. No captured Marriott results-client source or
initial JSON rate contract has been established. See
[ordinary prices](marriott-public-prices.md), revision3.18-r7, and
[direct results](marriott-direct-results.md).

Inspect the actual requested results document for both public client assets and
known search structures/serialization markers. These are co-equal objectives.
The observation identifies what exists during two samples on one owned inactive
tab. It does not establish rates, query binding, a route-wide absence, or ordinary
acceptance. The larger four-provider search goal remains unchanged. Hyatt065
passed its ordinary dated cash example; historical IHG/Hilton price passes and
current credential failures remain separate facts.

## Scope and design

Add separate developer-only marriott-results-catalog page/protocol/flow/worker,
opt-in host, build entry and focused tests under scripts/hotel-observation and
packages/browser-extension. Do not change ordinary provider behavior or deadlines.
Reuse existing public asset entry types/order where appropriate; validators and
page predicates remain Marriott-specific. Never copy Hyatt's rate schema.

Use one HotelTabs instance for Marriott and one openMarriottResults call with an
explicit validated query/profile. The planned observation is Miami, FL, USA,
November23–26,2026, two adults, one room, cash. Reuse settleMarriottDirectResult,
then verify the settled URL against the generated query through
marriottPublicPriceUrlsEquivalent. Only its existing observed presentation pairs
(deviceType=desktop-web and view=list) and literal #/0/ fragment are tolerated.
Keep the original href/documentId; never repin or navigate again.

Each sample has its own pre- and post-guard through marriottDestinationDocument,
using that equivalence and a clipped deadline. Inject once per sample in ISOLATED,
targeting the original documentId. Validate the exact closed payload and returned
ID. Assign a sample only after its own post-guard succeeds. Failed samples are
never emitted. No focus, clicks, controls, input values, account/global state,
credentials, cookies, asset fetches, captured-code execution or network fallback.

### Bounded timing and cleanup

Global execution60s; initialize6s, navigation8s and existing settling8s, all clipped
to the global limit. Owned cleanup has10s separately. The host allows90s, then10s
for cancellation acknowledgement. No renewed deadline or concurrent injections.

At most two samples: initial immediately after settling; late targets30s from flow
start using only a controller pause. Before the late pre-guard, require23s global
remaining:6.5s pre-guard,8s capture,6.5s post-guard and2s margin. Otherwise report
insufficient-reserve. A complete guard consists of2s tab metadata,2.5s document
read and2s final metadata. Guard calls are clipped to global deadline minus2s.
Each capture receives min(8000,global remaining minus8500)ms, with4s dispatch floor.
This retains room for its post-guard. Initial capture also obeys this floor/reserve.

A long initial capture or controller pause may prevent the late sample. Return a
finite partial outcome and preserve an initial sample whose own post-guard passed,
including on late-wait expiry. It is explicitly historical evidence. Cancel or
failed cleanup clears all samples. Close only owned tabs/popups; no browser launch,
restart, tab adoption, automatic retry or extension permission change.

### Page payload

Catalog exact public same-origin https://www.marriott.com .js/.mjs asset URLs from
at most512 resource entries and128 document scripts. Deduplicate with provenance,
initiator and bounded encoded/decoded byte counts, as in the existing public-assets
catalog. Permit safe ordinary paths and literal/encoded Next bracket/group/slot
characters; this grammar is not evidence that Marriott uses Next. Reject query,
fragment, credentials, traversal/noncanonical URLs, over512-character URLs and
private/account/auth/login/member/profile/reservation/booking/payment/checkout/
session/token/admin path matches. Other origins are excluded, not returned.
Keep40 entries,12000 URL characters, sorted by script priority, encoded size, URL.
The excluded counter combines filtered and nonmatching URLs; it cannot identify
which filter excluded an entry.

Also return readyState (interactive/complete), observedAt, finite scriptCounts
(inline, external, json, nextData, flightPush, unexaminedInline), and structural
counts destinationControls and availabilityLinks. nextData means an actual inline
script with id __NEXT_DATA__ and type application/json; json counts inline
application/json scripts. For Flight markers, inspect only a160-character prefix
through nodeValue on an inline script with exactly one text child; otherwise count
it unexamined. Match only the already-recognized anchored self.__next_f push or
standard bootstrap prefix. Do not concatenate textContent, JSON-parse or export
any inline contents. Counts identify markers, not valid provider data.

Count the exact id search-destination, capped at2. Scan at most512 a[href] elements
using their resolved href property; count only same-origin
/search/availabilityCalendar.mi paths. No CSS/layout/text/value inspection or broad
DOM traversal. Explicitly mark each relevant scan cap/truncation. Two zero samples
establish only absence in those sampled windows. No names, rates or arbitrary
JSON key/value projections are part of this diagnostic.

Each result contains at most two closed samples (phase initial/late, elapsedMs,
catalog), finite stage/outcome, total elapsed time and cleanupComplete. The overall
wire cap is64KiB. Outcome cataloged requires both guarded samples and cleanup;
failures may retain only earlier guarded historical evidence as above. Cancellation
and cleanup failure retain none. Validate scope, ordering, counts, bounds and exact
keys independently in worker and host. Diagnostic errors never become hotel offers.

## Sequence, verification and recovery

1. Implement isolated page/protocol and lifecycle/transport with no ordinary edits.
2. Test serialized URL/privacy/marker/cap behavior, no raw/global/input/layout reads,
   context changes, closed validation and sample order; test original pins,
   cancellation, dispatch reserve, pause overshoot, late creation and owned cleanup.
   Run strict TypeScript and build; both providers inspect actual changes.
3. Use a distinct temporary diagnostic hello/action and extension version0.1.66.
   Keep all existing manifest grants/configuration. The root operational runner
   saves exact065 worker/manifest and protected device-state hashes, restores065
   in finally, reloads and verifies ordinary Hyatt capability11 plus owned reload
   cleanup. No account/connection/shared credential runtime change is included.
4. Run one owned-page observation, then inspect its finite result. If actual public
   client assets or serialization forms are present, establish their contracts in
   a separately bounded follow-up before any price reader. Otherwise investigate
   actual DOM dispatch budgets/hints; do not infer route-wide absence or extend
   ordinary waits blindly. Future ordinary changes require a fresh skill-only E2E.

Verification commands include node --import tsx --test on the new page/flow tests,
a strict standalone TypeScript check covering the new script files, npm run check,
the dedicated build script, and git diff --check. Fixture success is not live
acceptance. Recovery removes/reverts the isolated diagnostic files and restores
exact065; failed restoration is a blocker to further browser work.

## Alternatives and risks

Further DOM wait changes lack sufficient evidence. Initial JSON extraction lacks
an observed Marriott schema. Generalizing the tested Hyatt diagnostic wire would
add unnecessary regression scope. A single sample cannot distinguish delayed
structure from absence; two bounded samples improve evidence without asserting
full-page readiness. Delayed controller scheduling may leave one sample; preserve
its historical meaning. Asset filters may omit relevant scripts; record exclusion
and truncation rather than broadening access implicitly.

Unresolved: actual Marriott results assets, serialization format, and cause of the
ordinary final snapshot timeout. The catalog is intended to inform those questions,
not answer them by assumption.

Joint critique resolution: Claude proposed two samples, structural counters as a
co-objective, a single text-node prefix, resolved anchor URLs, explicit post-guard
discard and exclusion-count caveats; Codex accepted. Codex corrected the timing
arithmetic to the60s/23s reserve design, selected512 total anchors and clarified
historical retention through late-wait expiry. Both explicitly aligned on this r1.

Implementation checkpoint:9 serialized page tests and9 lifecycle tests pass; strict standalone TypeScript, dedicated build and diff checks pass. Actual-source Claude review is CLEAR. Its suggested late insufficient-reserve coverage already exists in the pause-overshoot test; the additional initial dispatch-floor regression was added and passed, proving no capture occurs without reserve. No production semantics changed after review. Live observation is pending and is not hotel-price acceptance.

Live observation: the initial sample completed after5.3seconds on the original
pinned document. It found seven external scripts and one inline script, no accepted
same-origin asset URLs, no JSON/Flight markers and no known destination/availability
structures. Sixteen resource/script entries were excluded; this does not identify
why or establish that the page lacks client assets. The controller pause targeting
30seconds returned after37seconds, leaving less than the required23second reserve,
so no late sample ran. Result: insufficient-reserve, one historical sample,
cleanup confirmed. Exact ordinary065 bytes were restored, protected device state
was unchanged, and a provider-free handshake verified Hyatt capability11. This
is incomplete diagnostic coverage, not a hotel-price result or a route-wide absence.
