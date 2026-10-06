# Marriott ordinary public hotel prices

Revision: **3.18-marriott-public-price-r7** (latest amendment below). Status: controller readiness jointly aligned and implemented; regression validation and review corrections underway. Hotels054 developer prices passed; ordinary search remains unverified after the r6 execution timeout.
Reference goal: [multi-hotel search](multi-hotel-search.md), with the existing [native search](marriott-native-search.md) as the destination interaction baseline.

## Objective and evidence

Make the normal hotel search and compare commands retrieve named Marriott nightly cash prices for requested dates and occupancy, using the selected device-local ordinary Chrome installation and its saved session. Public rate reading must not require another login or Keychain authorization.

The Hotels0.1.39 live developer command selected Miami and acknowledged Find Hotels. It then rejected a changing result document. A later read of that same owned tab found `/search/findHotels.mi`, actual hotel-name buttons, rate links such as `401USD / Night`, and date/occupancy controls. Its URL contained all seven date aliases, lengthOfStay, roomCount, numAdultsPerRoom, childrenCount, useRewardsPoints and destinationAddress.destination. The dates were website defaults, not requested November dates. The tab was closed. This is evidence for an implementation route, not ordinary-price acceptance.

## Scope and expected behavior

- Ordinary `hotel search --source marriott --profile NAME` and comparison dispatch. Exact stays, one room, one to four adults, no children, USD, cash initially. Reject unsupported occupancy/currency before browser work.
- Default cash plus points requests return usable cash with explicit points-not-attempted coverage. Pure points and mixed requests remain unsupported until separately implemented and live verified. No certificate, booking, payment, account modification or private entitlement claim.
- Name filters and display/scan limits apply to actual captured properties. Unknown brand cannot satisfy a brand filter. Hard full-stay budgets cannot pass on nightly prices with unknown taxes and fees.
- Return a named property's displayed nightly-from cash amount. Do not multiply it into a stay total, invent a room type or classify unknown cancellation as refundable/nonrefundable.
- Reuse the explicitly selected browser installation and saved session; never interpret its Hilton binding as Marriott identity. No persistent Marriott price cache in this slice.

## Installation routing and service boundary

Normal setup records a small versioned, device-local route under the Marriott profile: `{version:1,source:'marriott',profile,transport:{source,profile}}`. Reuse existing explicit source/profile validation and private file conventions. An explicit setup option selects the already installed transport once; ordinary search requires only the requested Marriott profile. Document the CLI-consistent spelling chosen during implementation.

The resolver validates the route, transport settings and connection without reading the transport's account binding. Lock the transport so all aliases sharing an installation serialize correctly. Do not copy credentials or account files. Return actionable missing-route, connection, extension-version and permission errors. Dispatch public Marriott searches before managed `withHotelRecovery`; provider refusal, parser failure and absent private identity never trigger credential recovery.

## Native interaction and settling

Reuse the actual observed destination control and native selection kernels. Resolve an actual catalog choice by normalized exact text. The sole country synonym rule maps US/USA/United States only in the trailing country segment of user input and actual options. If normalization matches two different choices, return the real choices; never select the first arbitrarily. A bare city with no exact match returns bounded actual suggestions from one coherent catalog, requiring an explicit choice and performing no option click. Retain the last safe nonempty offered list during the existing zero-match wait, and clear it on multiple-catalog anomalies. `destination-ambiguous` means a choice is required and always includes at least one actual suggestion; a no-choice catalog anomaly remains selection-unverified/site-changed. No prefix selection is added. Location text must come from an actual offered option.

Fix the shared post-submission observation loop: preserve the strict original URL/document check before the sole submit. After it, poll only the same owned/explicitly borrowed tab within the existing eight-second budget. Every candidate must have the exact trusted origin and a public path. Two consecutive equal ready URL/document pins establish a candidate. A different allowed candidate replaces it; null/loading or a return to the original clears it. `transitionSeen` prevents a retained-form claim after a changed candidate and later reversion. Check the deadline after asynchronous reads as well as before them. An asynchronous read crossing the deadline is timeout. A no-transition wait with fewer than two consecutive ready original samples is timeout. A stable original form with at least two consecutive samples remains retained-form for developer compatibility; a changing page or transition reversion remains site-changed. A pending page at the boundary fails; do not extend the deadline or replay the click. No arbitrary transition-count cap is necessary. Preserve one strict pinned collector after settlement; a later race discards evidence.

Share this helper with price search and the existing developer command. This correction ships with the price capability, not as another diagnostic-only milestone.

## Requested URL and query verification

Inside the browser operation, retain the actual accepted result href in memory. Do not reconstruct it from the sanitized diagnostic contract. For one requested search, update only these observed fields:

- Dates: `fromDate`, `toDate`, `fromDateDefaultFormat`, `toDateDefaultFormat`, `fromToDate_submit`, `t-start`, `t-end`.
- `lengthOfStay`, `roomCount`, `numAdultsPerRoom`, `childrenCount`, `useRewardsPoints`.

Use the observed MM/DD/YYYY format and consistent check-in/check-out mappings. Reject duplicate managed parameters, absent required fields, invalid values, private/foreign paths and unexpected destination values. Preserve every untouched encoded query segment, including the place binding, and remove the fragment. When the accepted default result already echoes the requested query, reuse that same pin and perform the same strict collector/header verification without a redundant navigation. Otherwise perform one bounded same-tab navigation on the owned inactive tab using the normal tabs API; no generic executable script, guessed API or arbitrary URL interface is added.

Before emitting prices require both the final URL and rendered header to agree with the request. All date aliases, occupancy, destination and cash mode must echo correctly. Visible CHECK IN/CHECK OUT labels must match month/day; their year is supplied by the verified URL because the displayed labels omit it. The observed `rooms_and_guests_section` must match one room and the requested adult count. Pin the query document before and after the one collector. This confirms the requested public search, not account identity or booking eligibility.

## Semantic property reader

Implement the reader now from observed semantics; do not delay for another generic snapshot feature. Candidate anchors are visible public same-origin `/search/availabilityCalendar.mi` links with a strict positive USD nightly-price label. Accept observed integer and conventional thousands/cents formatting, rejecting ambiguous numeric text.

Hotel-name candidates are visible public buttons with no type attribute, as observed on all five captured hotel names. Remove repeated normalized control labels across distinct visible candidate buttons before pairing; retain the exact observed Go To Details label as a secondary exclusion. This may conservatively omit duplicate names; it must not fabricate a pairing.

For each rate anchor, ascend at most twelve ancestors to the first container with exactly one distinct eligible hotel name and one distinct visible rate product. Collapse duplicates only when their normalized price label and href agree. A rate-only wrapper is insufficient. Stop before private contexts, multiple names or multiple distinct rates. No index-order matching of the old flat controls/links arrays. Bound the pass to forty properties and the finite result byte limit. Return finite internal reasons for rejected cards. All cards rejected yields PRICING_UNAVAILABLE, not no availability. Only after that actual live failure may one bounded failing-card inspection be needed.

Keep source hrefs in browser memory. Export only reconstructed, validated public reference links; label them as references, never as booking links or guaranteed reproducible quote links.

## Result contract and presentation

Marriott emits result version6 with required `accountContext:'identity-unverified'` and `rateAudience:'unverified'` unless an observed provider label supports a more specific audience. Existing IHG/Hilton emit version5 unchanged. The shared result type/validator accepts the source-appropriate version; this is an explicit compatibility union, not a silent global cache migration. The new fields are optional for the shared legacy shape and required by Marriott validation. Do not accept a Marriott version5 result or claim verified identity.

Offers use `scope.unit:'per_room_night'`, `cash.amount`, no `cash.total`, taxes/fees/mandatory charges unverified, empty cancellation and rooms arrays, and the actual captured timestamp. Set a nightly-from product label. Existing offer validation and eligibility enforce unknown full-stay budgets. Keep ranking honest: native alternatives/no total ranking, or explicitly add a validated nightly-from ranking label if needed. Default cash/points coverage says points were not attempted, not checked unavailable. Preserve partial card failures and bounded inventory coverage.

## Implementation sequence

1. Persist this spec and joint alignment; checkpoint prior039 changes.
2. Implement shared settling, finite price protocol/host/tab flow and semantic collector; keep developer contract compatibility. Bump Hotels to0.1.40 and advertise the new finite price capability independently. Preserve shared credential apps.
3. Add explicit public route setup/resolution, normal service dispatch, source-aware result validation/normalization/rendering and documentation.
4. Run focused production-page/query/flow/protocol/host/service/CLI checks, typecheck and Hotels build. Review actual changes with Claude; fix concrete defects.
5. Install only the hotel extension while preserving native helper/worker and connection/account hashes. Configure the explicitly requested Marriott profile to the known existing installation through normal setup.
6. A fresh subagent reads the skill and runs the ordinary November23–26 Miami request, one room/two adults, cash/default cash+points, without source hints or workarounds. Check real named nightly prices, exact query, coverage, quiet behavior and owned cleanup. Correct failures and repeat the same ordinary task after a concrete fix.

## Acceptance and verification

Tests cover changing post-submit documents, pending/original resets, perpetual change, deadline crossings, private/foreign navigation, no replay and postsettlement races. URL tests preserve unknown segments and verify all aliases, duplicates, dates and occupancy. Page fixtures execute the real serialized collector against nested cards, repeated controls, duplicate responsive rates, two-rate/two-name ambiguity, private/hidden elements, localized/unparseable headers, inconsistent query and bounded failures. Service tests cover routing/lock ownership without binding, no credential calls, version5 legacy compatibility, required Marriott version6 context, unsupported inputs before browsing, partial cash/points and hard-budget exclusion. CLI/compare tests use the normal interface.

Commands: `npm run check`, `npm run build:hotel-browser-extension`, focused `node --import tsx --test` suites for affected modules, and `git diff --check`. Fixture success is not live acceptance. A fresh consumer must receive real named quotes for the requested November stay through the ordinary CLI. Output must not present a three-night total. No login prompt or account repair is part of this public-price acceptance.

A background homepage that remains an empty shell is an actual failure, not permission to activate a window, alter fingerprints or bypass verification. Cleanup closes only owned tabs. Unknown account, fees, refundability and points remain explicit. This first cash slice does not satisfy the complete four-provider goal, multiroom/payment/refund coverage or the final comparison.

## Alternatives, risks and recovery

Rejected: routing-only success milestone, another passive observer before trying the semantic reader, flat-array name/price pairing, rebuilding from redacted URLs, account-required public pricing, persistent cache before identity evidence, foreground fallback and unbounded navigation retries. The chosen slice uses observed public website contracts and exposes their limits.

DOM and URL contracts can drift. Fail with actionable finite errors; preserve the installed prior extension backup for rollback. The global goal and its acceptance criteria remain unchanged. Remaining uncertainty: quiet background rendering, the semantic card association, provider acceptance of changed date/occupancy fields and actual nightly quote inclusion. Live tests resolve these; they must not be rewritten into assumed successes.

## Joint alignment

Codex proposed the plan and accepted Claude's critiques on source-specific versioning, trailing-country-only normalization, reference-link labeling and repeated control labels. Claude explicitly aligned on revision3.16-marriott-public-price-r2 with those corrections. Claude withdrew an arbitrary four-transition cap after Codex explained the fixed time bound and consecutive-pin gate, and accepted the revised ancestor/card pairing after the observed button semantics disproved the initial proposal. Root accepts the final revision. Exact sessions, outputs and device identifiers stay in local scratch. The version5/version6 compatibility union is explicit; no global migration is authorized. Implementation uses one fixed `public-select` mode in the existing serialized destination kernel to resolve the actual offered label within the existing one-fill catalog loop. Root confirmed this concrete integration: no observe-then-refill, and old modes retain their contracts.

## Revision r2 review corrections

Claude reviewed the actual initial implementation and identified missing actionable suggestions for bare-city requests and empty-choice catalog ambiguity, plus timeout classification, already-requested query reuse and repeated sensitive-control scanning. Codex and Claude explicitly aligned on revision3.16-marriott-public-price-r2 before these amendments. Exact normalized selection stays mandatory; public-select preserves one fill/event and at most one option click. Multiple catalogs clear saved suggestions. Sensitive controls are computed once without changing private-form checks. Comparison prints Marriott-only query/account/audience uncertainty, partial card coverage, room/fee uncertainty and labeled references; legacy output remains unchanged. The initial review verdict does not cover amended source until affected review completes. Raw provider sessions and outputs remain in scratch.

Existing-installation setup is explicit; fresh-device transport setup generalization is deferred. Public Marriott pricing does not require Hilton or Marriott account attachment. Local fixtures are regression evidence, not live ordinary-price acceptance. Actual live cause and public-price acceptance remain unknown/pending.

Final r2 review clarification: choice-required mapping requires `selectionReason` no-option or ambiguous and nonempty actual suggestions. Option-unusable and post-click failures retain selection-unverified even if an offered label was saved. Restore consecutive original samples in shared settling: no transition and at least two stable ready originals returns retained-form; only insufficient unchanged samples time out. The prior no-transition timeout wording was ambiguous, and preserving the shipped retained-form arm is required. Claude reviewed r2 actual source and root accepted these two narrow conformance corrections; affected final source review is recorded separately.

## Implementation and local verification checkpoint

Hotels0.1.40 advertises independent public-price operation1; observer6, native-search5 and globalhello11 remain unchanged. Shared finite public-select resolves within the existing one-fill catalog loop. Setup spelling is `hotel browser setup --source marriott --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE`. Ordinary search uses only its requested Marriott alias. Route settings and connection are read directly without account binding, and the live service holds only the transport profile lock. No public-price account recovery or persistent cache exists.

The collector exports a distinct paired `propertyCount` separately from rate-anchor `candidateCount`; ordinary inventory counts use properties and coverage names rate anchors honestly. Offered and exported text remain bounded and private contexts excluded. References are validated bare public availability-calendar links with explicit reference labels. Offers have empty rooms/cancellation, a positive nightly amount, unverified inclusions and no stay total. Marriott version6 requires identity/audience unverified; legacy version5 remains compatible. A verified already-requested default query reuses its settled pin and strict collector without redundant navigation.

Focused commands were run from the hotel worktree, with raw separate results in local scratch:

- Page/query, public flow/protocol and normal service/CLI: `node --import tsx --test packages/browser-extension/test/marriott-public-price-page.test.ts packages/browser-extension/test/marriott-public-price-flow.test.ts packages/hotel-harness/test/marriott-public-search.test.ts` — 27/27 passed before final two review clarifications.
- Actual localhost host and bundled worker: `node --import tsx --test packages/browser-extension/test/hotel-host.test.ts packages/browser-extension/test/hotel-worker-compat.test.ts` — 197/197 passed.
- Legacy affected selection/tabs/transport/search/offers/compare: ten focused files — 244 tests,242 passed,2 existing skips,zero failures, before the final two review clarifications.
- Final changed flow/native compatibility: `node --import tsx --test packages/browser-extension/test/marriott-public-price-flow.test.ts packages/browser-extension/test/marriott-native-search.test.ts` — 49/49 passed, including option-unusable/post-click classification and stable-original retained-form compatibility.
- Final `npm run check` and `npm run build:hotel-browser-extension` — exited0 after all production corrections. Native helper/credential worker were not built or installed.

These are separate runs, not a single combined pass count. Earlier fixture failures were corrected: one duplicate query parameter was accidentally appended after a fragment; a6001-deep fixture overflowed jsdom teardown; the CLI fixture initially overmatched unrelated session modules and then lacked its profile-lock script because its bundled project root pointed at scratch. The corrected CLI uses the actual normal service/route and only synthetic private Sessions/finite host responses. One initial typecheck ran in the default parent checkout accidentally and is excluded from implementation evidence. All quoted final checks use the intended hotel cwd.

Claude actual initial and r2 reviews identified the recorded corrections; root reviewed the source and accepted the two final conformance fixes. No prior review is represented as covering later source. Exact frozen diffs, hashes, scope and final affected verdict are retained in scratch and handed to the parent. No commit, PR, browser/provider call, credential action or installation was performed by the implementation worker. A fresh parent-run consumer must still verify named nightly prices for November23–26/two adults through the documented ordinary tool.

Final actual-source review: Claude reviewed the affected conformance baseline and approved ordinary live E2E with no blockers; root independently reviewed final code and verified all nineteen production hashes unchanged. The final49-test/check/build results supersede the reviewer’s pending-test note. No implementation-worker source or build mutation followed final approval. Installation and real acceptance belong to the parent; neither is inferred from local fixtures.

## Revision r3 — public autocomplete text correction

The fresh Hotels040 ordinary consumer failed SITE_CHANGED at marriott-public-selection-unverified for Miami, November23–26/two adults and returned no prices. Its owned tab closed without focus/window-count change. A separate existing normal native diagnostic with full `Miami, FL, USA` and actual offered `MiamiFL, USA` reported post-click/catalog-invalid and no submit. Earlier039 had typed `Miami`, verified the same offered choice and acknowledged submit. The specific invalid relationship and broader live cause remain unknown; this is not a provider refusal or proof that login is required.

Only fixed public-select derives `searchText` from the trimmed first comma-delimited component of the full request. If that component is empty or fails the existing safe120-character predicate, use the full request. Thus Miami fills `Miami`, New York fills the whole `New York` phrase, and an unstructured destination stays unchanged. The one setter/event uses searchText. Exact option normalization continues to use the original full destination; Miami Beach cannot be prefix-selected. Post-click dismissalRequired compares the actual searchText against the observed full offered label. Exact full accepted-value equality, original pins, privacy/refusal checks and strict malformed/private catalog guards when dismissal is required remain unchanged. No additional DOM read, fill, click, retry, login or browser mode is added. Observe/native-select/submit retain existing behavior.

Hotels0.1.41 only; public capability1, native5, observer6 and hello11 stay unchanged because this is an internal correctness repair. Root Codex and the same Claude planning session explicitly aligned on revision3.16-marriott-public-price-r3 before code. Tests execute the actual serialized public/native kernel for full Miami/New York phrase, Beach-only nonselection, exact post-click full-value proof with irrelevant malformed relationship, degenerate fallback and unchanged native strict dismissal. Focused affected tests, typecheck, Hotels-only build and diffcheck precede parent-only installation/fresh ordinary E2E. No live-price success is assumed.

R3 local verification: the six affected serialized page/native/public-flow/ordinary-service suites passed135/135 with zero failures or skips. `npm run build:hotel-browser-extension` exited0. Initial typecheck caught only a nullable selectionEvidence access in a new regression assertion; an explicit assertion fixes the test narrowing without production changes. Final `npm run check` and `git diff --check` both exited0 after the test-only assertion correction. The immutable r3 production snapshot changes only public-select searchText handling and the Hotels041 manifest relative to the approved040 baseline. Parent owns actual affected-source review, installation and fresh ordinary acceptance. No live result or reviewer verdict is inferred from fixtures.

## Revision r4 — truthful bounded public failure evidence

Fresh041 ordinary acceptance failed after26seconds with LOGIN_TIMEOUT, step marriott-public-timeout and no prices. This does not establish login was attempted or browser state preserved. The provider cause and failed browser stage remain unknown; duration alone does not distinguish the24second selection bound from other bounded call combinations. Shared settling matches the approved reset/stability/retained-form/deadline behavior; no deadline, action, retry, collector or native-mode change is authorized by this evidence.

Root Codex and the same Claude session explicitly align revision3.16-marriott-public-price-r4 before implementation. Accepted critique resolutions: include ALL non-ready flow outcomes (destination-ambiguous, selection-unverified, query-unverified and pricing-unavailable as well as errors); invalid worker match-failure replacement must use diagnostic:null without carrying or reconstructing invalid metadata; use stage-only wire evidence rather than redundant phase; intercept only public timeout/cancel codes and retain other actionable host codes. Public capability2, native5/observer6/hello11 unchanged. Root coordinates Hotels042 manifest and skill; Hyatt discovery changes are independent.

Required nullable final-result diagnostic: {stage,elapsedMs,stageElapsedMs}. Finite stages: initialize, open-home, initial-document, select-execution, pre-submit-pin, submit-execution, default-settle, requested-navigation, requested-settle, price-read, result-validation, cleanup. Each stage is set immediately before the existing corresponding operation. Every non-ready flow-generated result carries its actual current stage and bounded nonnegative integer Date.now-relative counters (<=120000, stageElapsedMs<=elapsedMs); ready requires null. Preflow/unknown worker fallback and worker invalid-result replacement may use null; never invent a browser location for host-only failure. No URL/tab/document IDs, raw exception messages, destination values, DOM or account data in this evidence. Existing128KiB and provenance checks remain. Cleanup failure replaces successful/earlier-stage evidence with cleanup.

Public search timeout/cancel result, pre-aborted signal and HotelHostError timeout/cancel map to HOTEL_SEARCH_TIMEOUT/HOTEL_SEARCH_CANCELLED. Text states only public search timeout/cancellation and no prices claimed; no login/state-preservation/provider-cause claim. Other host codes keep existing mappings. Validated finite stage/time tokens are retained through existing HotelError.step and the ordinary private diagnostic.json; no general error framework; the ordinary CLI final error renderer prints only strictly validated Marriott stage/time tokens as a concise suffix. Host-only timeout/cancel has a fixed public-transport step and unknown browser stage.

Acceptance: affected finite flow tests cover selection/submission/default/requested settling/navigation/reader timeouts, native/page nonready outcomes, cleanup replacement, null ready and no replay; strict stage/counter/required-field/provenance validation; old publiccap1 refusal before tabs; ordinary service/bundled CLI public codes/evidence and unchanged login messages. Focused tests, typecheck, Hotels-only build and diffcheck require coordination with the independent Hyatt writer. Parent handles actual review/install/fresh E2E. No prices/query acceptance/provider cause inferred from fixtures.

R4 local verification checkpoint (separate runs, not a combined pass count): first public flow/protocol plus ordinary service/CLI run21/21passed; final ordinary service/bundled CLI7/7passed after validated human suffix added, including public timeout/cancel code and stage/time text plus private diagnostic retention. Full shared localhost host/bundled worker207/207passed. Final affected public host/worker14/14passed after adding required/invalid diagnostic and actual worker invalid-metadata replacement regressions. Unchanged native-flow compatibility38/38passed. Whole-project `npm run check` and Hotels-only `npm run build:hotel-browser-extension` exited0 with both writers’ source frozen; final test-addition `npm run check` confirmation also exited0. `git diff --check` exited0. No production mutation after the final five-file r4 freeze. Immutable review snapshot includes exact untracked module contents; prior four-file diff omitted untracked modules and is superseded. Root owns manifest/skill/install/live E2E; no implementation-worker provider action. Actual-source review and live-price acceptance are not inferred from these fixtures.

R4 actual-source review: Claude reviewed the final five-file production snapshot and approved with no blockers; root independently agrees. Local checks do not establish live Marriott prices or provider cause. Optional choices-prefixed human-suffix coverage was added within the existing bundled CLI fixture without production changes; only that affected CLI test was rerun and passed1/1, exit0. Parent verifies frozen hashes and owns Hotels042 installation/fresh acceptance.


### Hotels042 live result

A fresh consumer used the documented ordinary Marriott search for Miami, FL, USA,
November 23–26, 2026, one room and two adults, requesting cash and points. One
actual provider call followed a pre-execution sandbox retry. It returned
`SITE_CHANGED` at `select-execution`, with 14.4 seconds of flow elapsed time and
10.8 seconds in that stage. No prices, dates, occupancy or availability were
verified. The new error reporting worked; ordinary price acceptance did not.

One subsequent use of the existing bounded native-search diagnostic returned
`input-readiness/input-missing` before selecting or submitting. Its same-document
context contained 31 elements, no native controls and one hidden frame, with no
exported text or scripts. That separate diagnostic does not prove the precise
cause of the ordinary failure, a provider refusal or a hydration defect. No
login, password retry, deadline increase or browser-mode change followed.

## Revision r5 — adopt the verified direct public route

Current revision: 3.16-marriott-public-price-r5. Jointly aligned by Codex and Claude;
implementation authorized, ordinary live acceptance pending. Hotels054's fresh
documented direct test returned ten paired USD nightly-from prices for Miami,
November23–26 2026, two adults/one room, with destination/date/guest checks passing.
This evidence supports replacing ordinary native homepage entry, which failed
selection in the prior ordinary acceptance run. It does not complete the broader
four-provider goal, final totals, points, fees, refunds or location resolution.

Ordinary service and normalizer now request only `search-public-prices-direct-v1`
and require its exact response kind. Reject stale native-kind responses. Reuse
unchanged device-local route, transport lock, permission/capability11 checks and
public recovery bypass; no account/credential reads or login/native fallback.
Hotels054 already implements this action; no browser-extension change is needed.
Keep all input, paired-price, query/header, unknown-total/fee/refund/identity,
unsupported-payment and hard-budget rules. Existing native developer commands remain.

Omit optional normalized `resolvedDestination`: the direct result has null and
must not fabricate geocoding/native catalog selection from the requested string.
Rendering falls back to the requested destination. Coverage states requested
location text matches the rendered field; autocomplete disambiguation is no longer
part of ordinary search. Use a full destination. Matching text is not proof of
precise geographic resolution. Hyatt currently copies request text to this field;
correct that independently rather than silently expanding this change.

Update service/normalizer and bundled CLI fixtures to direct-kind provenance;
verify stale-native rejection, omitted resolved location, search/compare output,
request echo, route/lock behavior, errors, unknown charges and budget exclusion.
Run affected tests, `npm run check`, and `git diff --check`; review actual source
with Claude, then a fresh subagent calls ordinary documented search for the same
stay. Missing route setup may use the documented command. No provider retries or
implementation hints. A timeout remains a failure for that run, not evidence that
manual access or credentials failed. Recovery reverts the ordinary dispatch only.
Both providers explicitly align on r5, including loss of autocomplete resolution
and unchanged scope/limitations. No new user approval is required for this task.

R5 regression finding: the CLI rebuilt a full diagnostic from stage/time tokens
with directSettling:null, incorrectly suppressing direct-settle errors. Validate
only this display projection against the exported finite stage enum and integer
0..120000 elapsed / 0..elapsed stage bounds; do not invent nested browser evidence.
The realistic bundled CLI regression must pass before live acceptance.


## r5 ordinary outcome and r6 failure evidence

The fresh ordinary consumer used the same requested Miami November23–26,2026
query, two adults/one room/USD cash. Its sole provider call returned SITE_CHANGED,
underlying query-unverified, at price-read (36,028ms total;31,564ms stage); wall
45.924s. The first local IPC permission denial happened before provider work. No
prices were claimed. The service discarded validated page/proof diagnostics, so
this result does not identify the missing proof or justify another login.

Codex and Claude align on revision3.17-marriott-public-price-r6. After the complete
request-bound response matcher succeeds, preserve a failed public-price response
in an owner-only temporary directory (0700) and file (0600); the existing closed
schema and128KiB cap bound its contents. Invalid responses never reach this save
path. Add the path to the normal error, matching Hyatt's existing behavior. The
CLI's general diagnostic remains for consistency; consolidating both is outside
this narrow correction. Saving failure must never replace the original error.

A concise error may include only destinationProof, readiness enums/booleans/bounded
counts, closed card-failure reasons/counts, and failureContext.status. No property
name, price, reference or layout evidence enters this message. No new browser
action, scraping, protocol field, retry, capability or credential read. Success,
error codes and stage display remain unchanged. Granular header-gate tracing is
deferred; existing evidence can narrow but may not fully explain every failure.

Verify actual bundled ordinary CLI failure evidence, file modes, valid roundtrip,
invalid-response rejection/no observation, and filesystem-save failure retaining
the original error. Then require a fresh normal-tool live consumer. Better failure
evidence alone is not price acceptance. Recovery is reverting this service-only
diagnostic addition; earlier failed and passing observations remain recorded.

R6 regression/source review checkpoint:12 affected service/CLI tests and root
typecheck pass; both providers reviewed the compact diagnostic-file implementation.
The fresh ordinary consumer still failed: timeout at price-read,38,936ms total
and36,371ms stage,60.397s CLI wall. Saved validated evidence identifies execution
as the price-read phase, with no returned page summary. This excludes a failure
at the initial document guard for this invocation but does not locate work inside
the injected reader. It claims no prices. A controller-owned readiness wait is
being investigated separately; no change to provider timing has been adopted.

## Revision 3.18-marriott-public-price-r7 — return snapshots before readiness waits

Status: jointly and explicitly aligned by Codex and Claude Code before source
changes. R6's execution timeout does not establish whether the initial collector,
page timer, hints or final collector stalled. This experiment removes our page
readiness timer dependency and preserves an initial response; it does not promise
prices, faster rendering or a specific cause. The four-provider goal is unchanged.

Refactor the serialized price reader into one synchronous kernel with two fixed
internal modes, snapshot and hints, sharing its URL/privacy/visibility helpers.
Snapshot performs exactly one existing full collection. Hints use only the existing
fixed structural controls/links and guards, never input values, price text or names.
Return a closed sampled/context-changed result with two booleans. Both modes check
interactive/complete readyState and the approved URL equivalence before and after.
The readyState rule deliberately rejects a same-document rewrite after the initial
guard. No new public request modes, caller scripts/URLs/selectors or repinning.

In HotelTabs, preserve exactly two full guards: initial pre-pin and terminal
post-pin. Each injection targets the original documentId and validates the returned
ID and closed shape. No full guard per hint, initial post-pin or final pre-pin is
added. Hints cannot prove query/rates or populate offers. Pending navigation during
a hint can end a wait early but cannot yield accepted prices: the final snapshot
repeats every proof and the terminal full guard rejects pending/changed documents.
Keep native callers unchanged. An optional internal deadline on the existing guard
clips its individual calls/checks for this price path only, tightening the previous
possible global overrun. Late API completion does not authorize further reads.

After the initial guard, compute the existing fixed lease B=min(32000,
remainingGlobal-18000) when positive, otherwise min(2000,remainingGlobal), and
E=now+B. All initial/snapshot/pause/hint work shares E without renewal. The flow
still has its absolute60s bound; terminal post-pin is outside E but clipped by that
same global deadline. Existing cleanup and host bounds remain unchanged.

Only the current two cases wait: missing destination proof with absent or
visible-empty readiness; or parsed pricing-unavailable with zero rate candidates.
Bank their validated initial diagnostic before waiting. Do not add waiting for
mismatch, unsafe/private/refused pages, header failure or unpairable rate candidates.
Use controller pauses of1000ms and at most30 hint reads, each bounded by2500ms and
the remaining hint cutoff. This is an explicit cadence change from250ms page
polling to reduce extension transport overhead. The cutoff is
min(initialReturnTime+30000,E-2000), retaining the existing2s final opportunity.
One final snapshot at most follows ready hints or natural expiry, using remaining E.
The readiness path issues at most38 Chrome API calls: two snapshots,30hints and
six calls in two full guards; immediate results use seven. Actual deadlines often
allow fewer. No concurrent injections, retries or new deadline after a slow read.
A failed/malformed/timed-out hint is terminal; timed-out API work is not cancelled.

Readiness waitMs excludes initial/final collection; final destination readiness
comes from the final snapshot. Hints-ready/expired/pass2 keep their meanings.
If no wait/final opportunity remains after an initial response, return that initial
with budget-exhausted/pass1 only after the terminal guard; it remains unverified.
A failed hint/final read returns outer page=null, never stale initial offers.

Add required-nullable priceRead.initialRead (current finite pageRead projection
plus destinationProof) and executionPart (initial-snapshot, hints, final-snapshot
or null), and advance the independent Marriott capability11→12. The initial is
historical non-offer evidence, not post-pin proof, saved only for the two eligible
states after shape/ID validation. Phase rules: pre-pin has both new fields null;
execution records the attempted part, initial part has no initial projection and
later parts require it; page-invalid records the attempted initial/final/hints part
and retains any earlier valid initial; post-pin has part=null and valid pageRead,
with optional historical initial. Existing pageRead remains post-pin-only. Preserve
initial across notifications, original pin reasons/URL classifications, and clear
on normal return/cleanup precedence. An initial execution that never responds must
honestly retain null. R6's validated private save automatically preserves new fields.

Relevant code: marriott-public-price-page.ts, tabs.ts, marriott-public-price-flow.ts
and marriott-public-price-protocol.ts under packages/browser-extension/src/hotel;
shared compatibility fixtures and ordinary service diagnostic fixtures. Sequence:
implement isolated reader/controller/protocol change, run affected serialized page,
flow, host/worker and service/CLI tests; check/build/diff; inspect actual source with
Claude; install Hotels057 preserving device runtime/account/connection hashes;
require a fresh ordinary skill-only Miami November23–26,2026 two-adult/one-room
USD cash call. No parent page preparation, focus or credentials. Prices and owned
cleanup are acceptance; clearer failure evidence alone is incomplete.

Tests must cover inert page timers, unchanged URL/privacy/query/card corpus, hint
value/text getter exclusion, exact wait eligibility, serial call ceilings, cadence,
absolute lease/reserve/global clipping, cancellation/hangs/late completion, final
pending-navigation rejection, finite historical diagnostic persistence, and stale
capability rejection. Fixture success is not live acceptance. Recovery reverts the
controller experiment with a matching capability/build change; keep observed
failures. Risks: added transport cost, slow synchronous initial reads, unchanged
provider hydration and controller scheduling. MutationObserver alone was rejected
because it retains the unresolved page Promise and does not preempt renderer work.

Critiques resolved: two existing guards suffice; no failed-hint retry because API
races do not cancel execution;1000ms/30 reads bound overhead; existing2s reserve
replaces the audit's speculative8.5s; initial null is valid when none returned;
readyState applies explicitly to both modes; page-invalid preserves attempted part.
Both providers explicitly align on this revision, including these clarifications.


Hotels057 r7 ordinary outcome: the fresh skill-only same-query consumer failed
with timeout after41.001s CLI wall. Flow elapsed38,180ms and price-read33,232ms;
executionPart was final-snapshot. The initial synchronous read returned missing
destination and zero candidates/bindings; no final page returned. This shows the
flow reached final capture, not why that capture failed to return in its remaining
budget or whether hints saw readiness. No prices were accepted.85 focused tests,
full check/build,22 host/3 directtransport/16 harness/2 bundledworker tests and
actual-source Claude review passed before protected install. Installed057 bytes
matched and device state was unchanged. The ordinary response does not expose
cleanup evidence; do not claim user-visible proof of cleanup from this report.
Preserve this failure; no blind retry/login. Ordinary acceptance remains unmet.

## Revision 3.19-marriott-public-price-r8 — reserve the final capture

Status: Codex and Claude Code explicitly aligned on this revision before source
changes. The final snapshot in r7 shared its32second window with up to30seconds of
readiness waiting. It could receive only2seconds, or less after a delayed controller
pause. This is a source-proven starvation risk, not a proven explanation of057.
The initial066 catalog again saw an unpopulated results structure at5.3seconds;
its delayed controller pause prevented the late sample. Manual access works.

After the existing pre-guard, set one non-renewing captureEnd to the earlier of
now+40000 and globalDeadline-8500. Preserve initialSnapshotMs=32000; set
finalSnapshotMs=8000 and minimumSnapshotMs=4000. Each snapshot receives the lesser
of its ceiling and remaining capture window; below the floor, record its attempted
executionPart and throw the existing timeout without dispatching. The overall60s,
cleanup and host deadlines are unchanged. The8.5s trailer reserves the existing
maximum6.5s terminal guard plus2s slack. Timer scheduling cannot guarantee that
reserve survives; absolute checks and dispatch floors reject late execution.

Keep the two existing wait-eligible initial states,1s cadence,30hint limit and
2.5s hint ceiling. Cutoff is min(initialReturn+30000,captureEnd-finalSnapshotMs).
A controller pause uses its own clearable timer, bounded by that cutoff. A timeout
of only this pause ends waiting and permits the final snapshot if its floor still
fits: no browser request was running during the pause. Cancellation propagates.
A hint injection timeout remains terminal because its browser work may still run;
never start an overlapping replacement. Malformed/context-changed results remain
terminal. If the initial response leaves no wait opportunity, preserve existing
budget-exhausted/pass1 behavior after the terminal guard. Do not issue a final
capture merely to renew the budget.

Keep original document/URL checks, query/price/privacy proofs, serial call bound
and page parser unchanged. Initial diagnostic and attempted final-snapshot survive
failure as before; banked-hint evidence is deferred, with no added wire fields.
Advance independent Marriott capability12→13 and Hotels version0.1.67. Hyatt065
behavior is unchanged. Optional failureContext remains possible after quick
returned failures with at least18s globally available; it yields priority to price
capture when the window is spent. No mandatory work needs its former18s reserve.

Relevant changes are HotelTabs.marriottPublicPrices, capability/version fixtures
and the installed Hotels bundle. Sequence: implement controller and fake-clock
regressions; verify serialized parser and transport compatibility; typecheck/build;
actual-source review by both providers; protected scoped install; fresh skill-only
ordinary Miami November23–26,2026, two adults/one room/USD cash search. No parent
page preparation, focus, credential request or additional observation is required.

Regressions cover a4–6s final response after natural cutoff, hints ready early,
controller pause expiry with and without remaining dispatch floor, unchanged32s
initial ceiling, global clipping, budget-exhausted initial state, cancellation,
context changes, late completion, failed hint terminality, owned cleanup and stale
capability rejection. Fast failureContext remains covered; spent-window failures
must not reserve time for it. Fixtures are not live acceptance. Recovery restores
the exact previously working065 bundle; no account/connection/helper change.

Critiques resolved: preserve initial32s ceiling rather than introducing an unproven
8s regression; catch only the clearable pause timeout, not browser timeouts; reject
late dispatch without promising timer punctuality; do not claim known heading checks
exclude every denial page; preserve optional early failure diagnostics. Both
providers explicitly align on this exact revision. The four-provider goal and
all unsupported payments, rooms, fees/refunds and recovery requirements stay open.

R8 pre-live checkpoint:67 flow tests,26 focused Marriott transport tests and two
bundled-worker tests passed; typecheck, build and diff checks passed. The new
six-second-final-read regression failed on the prior implementation and passed
with this repair. Actual-source Claude review is CLEAR; root reviewed the narrow
method/capability diff. Reader-cost optimization remains deferred so the live
change tests only the timing repair. Installation and ordinary live acceptance
are being performed separately; these fixture results do not establish prices.

R8 live result (Hotels067): installation and capability13 verification succeeded. A fresh consumer read only the documented skill and ran ordinary Miami, FL, USA, November23–26,2026, two adults/one room/USD cash, limit5 with refresh. After one pre-provider local IPC refusal, the identical authorized command reached the provider once and exited1 in38.96s. The final snapshot returned query-unverified (destination missing, zero prices) after33.8s; readiness expired, passes2. A bounded failure-context read found a complete but nearly empty document:31 elements, zero native controls or shadow hosts, no Next markers. This repairs final-read starvation but FAILS requested-price acceptance. The result does not identify a challenge or prove a cause. No further timer adjustment is justified by this evidence. The earlier direct054 success and manual access remain distinct evidence; compare their page-entry path before another live attempt. Hyatt065 cash remains accepted; the four-provider goal remains incomplete.

## Revision 3.20-marriott-public-price-r9a — passive paired diagnosis

Status: Codex and Claude Code aligned before this temporary engineering check.
The hash-verified054/067 source comparison found no different entry, query builder,
settling or collector. Waiting moved from a page timer to controller snapshots;
that is not a demonstrated cause of the sparse067 document. Do not alter waiting
again on this evidence. Preserve installed068 and all production source.

Observe one ordinary same-query invocation with the existing native Chrome
scripting interface. First snapshot preexisting tab IDs per explicitly known
running Chrome process. Inspect only newly created tabs matching the exact public
Marriott results path and requested Miami November23–26,2026, one room/two adults,
cash query. Stop on ambiguity. Record process/tab/window and active boolean locally;
do not export unrelated page URLs/titles or inspect existing tabs' content.

At most two passive snapshots per matched task tab (first and approximately15s
later) use a fixed, internally guarded script. Require trusted origin/path and all
managed query fields again inside the script. Export only readyState, navigation
entry count, document responseStatus100–599 or null, resource-entry count, count
of at most1000 examined entries at the already-observed Marriott mi-static asset
prefix, truncation flag, and a destination-control-present boolean. Catch errors
inside the script. Main-world readings are advisory and may be interposed by page
code; they do not override isolated-world evidence. Missing/zero HTTP status means
unknown. A recorded resource does not prove successful loading or execution;
absence does not rule out blocked, incomplete, cleared or evicted records.

Stop if JavaScript through AppleEvents is disabled; do not enable a preference.
Physical matching remains useful even when script reading is unavailable. No
foregrounding, page creation, reload, login, browser restart, credential access,
body/header/frame/cookie/storage collection or tab closing by the observer. Normal
tool ownership and cleanup remain unchanged. Bound observer lifetime to100s and
retain separate output/exit status. This is diagnostic evidence, not acceptance.

If the ordinary response establishes refusal (normal tool or advisory HTTP error),
do not repeat it through another interface. If it does not, one conditional direct
developer invocation with identical query and observer can test whether the old054
success reproduces now. It is an engineering comparison, never an ordinary-tool
pass. Do not infer causality from a difference or treat historical054 as a current
control. If the observer is unavailable, physical routing evidence and the normal
result determine whether this conditional comparison would answer anything.

No product feature/protocol migration, new dependency or persistent device change.
Verification: compile the fixed helper; audit origin/query matching and closed
outputs; record exact ordinary/direct command outcomes and physical matching.
Retain only scoped public diagnostic records in local scratch. Remove temporary
observer use after the check. Recovery is stopping the passive observer; installed
production remains unchanged. Remaining goal and all rate acceptance requirements
are unchanged. Session IDs, absolute paths and raw output remain local.

R9a result: both ordinary and conditional direct commands ran once under unchanged
Hotels068 in the same existing Chrome process/window. Each task tab was observed
inactive and subsequently no longer present at the task query. The fixed
main-world projection was unavailable/rejected; it supplied no HTTP/resource
status and does not establish a disabled preference. Ordinary failed in52.45s
at price-read, final-snapshot timeout (flow45.1s, stage40.3s). Direct failed in36.22s
at direct-settle: first pending-navigation read11ms, a requested at-most250ms pause
returned15,055ms, exceeding the8s settling window. Neither returned prices. Thus
historical054 direct success is not currently reproduced, and these two failures
are not evidence of different wrapper/browser routing. No further provider retry,
preference change, foregrounding or new production install followed this check.
Delayed controller scheduling is observed; its cause remains unproved.

## Revision 3.21-marriott-public-price-r9b — reversible active-request ping trial

Status: Codex and Claude Code align on this controlled trial. R9a exposed a delayed
controller pause but no HTTP evidence. Public Chrome documentation supports either
WebSocket endpoint initiating messages for extension service-worker lifetime. The
existing worker already has a20s keepalive; no inspected source guarantees that
host pings improve timer latency or proves App Nap caused the failure.

Temporarily add a fixed1000ms Node-host interval only while a request owns the
pending slot. Send existing JSON type:ping on its captured authenticated socket,
only when that socket remains current and OPEN. The installed worker already
supports it; pongs are not results/progress and never renew any deadline. Keep
pings through the existing bounded cancellation-cleanup window, clearing/unrefing
the interval on every finish/failure/disconnect/close. Catch synchronous send
throws and asynchronous callback errors; only the same still-pending operation
may fail with cleanup-failed, followed by terminating its socket. Stale errors
must not affect a newer request. No idle pings, command replay, protocol change,
extension install, browser mutation, provider request change or deadline increase.

Capture the exact host baseline and inspect/test only this delta. Loopback tests
must distinguish ping and hotel-command frames, prove no idle/stale emissions,
pong cannot complete a request or postpone its timeout, exactly one command,
continued bounded cleanup, and stopping on all terminal paths. Preserve existing
delayed-continuation rejection. Review actual source with Claude. Then a fresh
skill-only agent makes one ordinary same-query Marriott cash call, and one Hyatt
cash regression call under unchanged installed068; no observer/AppleEvents or
parent page preparation. If Marriott fails, restore the exact host baseline and
retain evidence; do not iterate on its parser or deadline. Hyatt success remains
required to avoid trading away an accepted path.

A single Marriott pass would be consistent with this hypothesis, not attribution:
historical runs were variable. It does not alone justify shipping this cadence;
retention would need separate evidence and review. A failure weakens this proposed
workaround but does not rule out OS/process scheduling. Raw commands, source hashes,
results and interpretation stay in local scratch; accepted product behavior and
remaining four-provider goal are unchanged by a diagnostic trial. The independent
Hilton service work does not edit the host, so exact host-only rollback is safe.

R9b result: the reviewed host trial passed284 unique loopback regressions and
strict typecheck. Its fresh skill-only consumer returned no Marriott prices:
ordinary search failed in34.704s with network-error at price-read/hints
(flow26.021s, stage24.994s), after an initial query-unverified snapshot with absent
destination and zero parsed rates. This generic error is not proof of an HTTP
network failure. The same consumer then retrieved18 Hyatt cash hotels in7.104s.
Each command needed one identical narrowly approved rerun after a local tsx IPC
denial before provider access; each provider was contacted once. No parent page
preparation, observer or login occurred. As required, the exact pre-trial host was
restored and its new tests retained only as local evidence. Installed068 remained
unchanged. The ping trial is not shipped and no timer-causality claim is made.

## Revision 3.22-marriott-public-price-r10 — classify a failed page read

Status: FINAL, jointly aligned by Codex and Claude Code before implementation.
R9b failed after an initial sparse snapshot while the diagnostic phase was hints.
That phase is also set before a controller pause, so it alone does not prove an
injection rejection. Unknown thrown errors currently become network-error,
which is not evidence of an HTTP failure. Add precise provenance and a bounded
observation, without changing price parsing, navigation, waiting or acceptance.

In HotelTabs.marriottPublicPrices, make diagnostic observer dispatch nonthrowing.
Wrap only the existing executeScript await inside the read helper. Preserve
HotelFlowError timeout/cancellation unchanged; convert other script-call
rejections to a structured Marriott injection failure, reported as site-changed
with finite injection-failed reason. Do not retain raw errors, URLs or document
IDs. Other unknown errors remain outside that provenance; this does not claim
to classify every possible throw or change mappings across the whole protocol.

On that known injection failure only, observe the same owned tab once if the
signal is live and at least4s remain in the existing60s global deadline. The
observation has a4s total budget with checks after awaits. Read tabs.get, require
no pending navigation, trusted Marriott results origin/path and all requested
managed query fields using existing validators (only already-allowed presentation
changes). A rejected tabs.get means tab-unavailable, not proven tab removal.
Pending navigation returns navigation-pending. Untrusted or changed query returns
untrusted-or-query-changed without injecting. Otherwise inject the existing tiny
hotelEntryDocument reader in the current top document, ISOLATED, without targeting
an old documentId. Compare its returned documentId internally to the original
pin; export only a closed same/replaced/unavailable result. A bounded tabs.get
continuity check after that read must reject pending or changed URL as
context-changed. Missing budget, failed probe and unavailable data are explicitly
uninformative. Cancellation stops further observations. Never adopt the new pin,
read prices from the probe, retry a failed price call, or change owned cleanup.
The original operation still fails; observation outcome is separate from reason.

Capture only one nullable initial-document navigation responseStatus as additive
snapshot metadata: integer100..599 else null, once inside existing trusted/query
guards. Failure or absence must not invalidate otherwise-good prices. Retain it
in initial snapshot diagnostic if a later call fails. No resource scans/counts,
readyState expansion, body/header dumps, private controls, storage, cookies or
main-world application data. A status describes only that initial document, not
subsequent replacements; null is unknown. It does not authorize bypassing denial.

Relevant code: browser-extension hotel tabs, Marriott public price page, flow and
protocol; their regression fixtures and strict validators; host/worker capability
and bundled compatibility fixtures. Marriott capability13 becomes14, Hotels
0.1.68 becomes0.1.70 (069 was an uninstalled host-only experiment); Hyatt12 stays.
No new permissions, browser launch, activation, credential access, device identity
change or persistent browser preference. No install during another provider call.

Implementation sequence: capture scoped baselines; implement reader metadata and
known injection provenance/observation with exact validators; update capability
fixtures; run affected flow/protocol/page tests, transport and bundled-worker
compatibility, strict typecheck and build; inspect actual diff with Claude; install
using the existing identity-preserving update and scoped owned reload; have a
fresh skill-only consumer call ordinary Marriott cash search once. Synthetic
fixtures are regression evidence only, and a diagnostic failure is not live price
acceptance. Preserve previous passing price fixtures and all cleanup requirements.

Regressions cover owned-only observation, trusted origin/query guards, same and
replaced document, tabs.get rejection, pending navigation, post-read continuity,
invalid result, budget exhaustion and cancellation, finite sanitized outputs,
optional HTTP status limits, no re-pin or extra pricing call, and cleanup after
every failure. Observe-throw fixtures must leave provider behavior unchanged.
Uninformative probe outcomes do not establish document state; the compact4s
window can legitimately fail in a degraded page. A replaced document explains
that run's failure, not the independent r9a15,055ms pause overshoot. Any future
re-pin behavior requires a separate design and joint alignment.

Alternatives: rejected another timing patch without cause, Chrome-message text
matching, and another failed AppleEvents route. Dropped resource counts to keep
price-reader changes minimal; retained nullable HTTP status because earlier
observation could not obtain it. Recovery is scoped restoration of this delta and
previous installed068, preserving unrelated work, bindings and native helper.
Raw conversations, exact hashes and local paths remain in ignored scratch.

R10 implementation/review checkpoint: affected page/flow98 tests, transport27,
bundled compatibility2, harness16, strict typecheck, build and scoped diff checks
passed. Claude reviewed the actual final production delta CLEAR before install.
Hotels070 capability14 was verified in the existing installation; connection,
account and credential/helper bytes were unchanged and the owned reload tab was
closed. Hyatt capability12 is unchanged.

R10 live result: a fresh skill-only consumer ran ordinary search for Miami, FL,
USA, November23–26,2026, two adults, one room, USD cash. It returned ten distinct
paired properties (five shown), exit0 in17.41s. Examples: citizenM Miami Brickell
USD128 and Aloft Miami Brickell USD162 per room/night, from. Requested dates and
occupancy passed URL and rendered-header checks; destination text matched. No
login, parent preparation, developer path or provider-result retry occurred. An
initial local tsx IPC denial occurred before provider access; the identical scoped
approved invocation contacted Marriott once. This is the first fresh ordinary
requested-price pass; it does not establish long-term reliability, a cause for the
earlier failures, or that the diagnostic-only change repaired them. Final stay
totals, fees, cancellation, points and account identity remain unverified. The
full four-provider goal remains incomplete.

A second fresh consumer completed one ordinary Marriott+Hyatt comparison for the
same Miami dates/occupancy, cash and points, exit0 in43.48s. Marriott returned ten
cash hotels with points explicitly not attempted; Hyatt returned eighteen cash
and sixteen points hotels from sequential captures. No login or provider-result
retry occurred. This validates the supported two-provider comparison, not the
remaining Marriott payments or the required all-four-provider acceptance.

## Revision 3.24-marriott-public-price-r10 — cache local ancestor predicates

Status: jointly aligned by Codex and Claude Code before implementation. This
revision number distinguishes this optimization from the earlier 3.22 diagnostic
revision. The objective is to remove source-proven redundant ancestor work while
preserving the same public nightly-price contract. It does not claim to fix the
cause of live timeouts or complete the full hotel goal.

A fresh ordinary consumer after the earlier passes failed once in62.74s with
HOTEL_SEARCH_TIMEOUT during the final snapshot. The initial document returned
HTTP200 but lacked the destination control. No rates were returned. That evidence
does not establish final DOM shape, collector CPU cost or injection scheduling.
The offline serialized-reader audit found repeated shared-ancestor style and
privacy predicates; a160-card synthetic fixture improved from3348ms to569ms with
local caches and identical output. These are JSDOM measurements, not live Chrome.

Change only `packages/browser-extension/src/hotel/marriott-public-price-page.ts`:
cache each ancestor's local visibility and public-context boolean inside one
synchronous `guards()` invocation. Keep the full64-level walk for every queried
element and its own rectangle check. Preserve every Marriott predicate, including
long-class handling, auth-form/footer exclusions, refusal priority, text bounds,
query proof, card pairing and export limits. Never reuse a parent's aggregate
verdict to skip depth or geometry checks. No cross-invocation cache, asynchronous
yield, text cache, pairing rewrite, timing change or diagnostic protocol is added.
The Hotels manifest becomes0.1.76; public capability14 and all other contracts stay.

Verification: execute the actual serialized reader against shared-ancestor counted
style fixtures, private/hidden ancestors, per-element geometry, warmed64/65-level
boundaries and mutations between invocations. Run existing page/flow/host/worker
regressions, `npm run check`, `npm run build:hotel-browser-extension` and
`git diff --check`. Claude reviews the actual delta before deployment. Install
only the reviewed Hotels bundle, preserving device configuration/account/helper
bytes, and verify the provider-free handshake and owned reload cleanup. Restore
exact070 if deployment fails.

A fresh skill-only subagent then makes one ordinary Miami, November23–26,2026,
two-adult/one-room USD cash request. Acceptance requires real named dated nightly
prices and owned cleanup; a timeout is a failure. Do not repeat an unchanged failed
call. Passing proves that invocation, not long-term reliability or timeout cause.
The independent pairing cost remains unchanged. A repeat timeout requires actual
failure evidence; synthetic kernel timing cannot identify its cause. Hyatt room
quotes, broader payments/occupancy, IHG/Hilton recovery and all-four comparison
remain requirements of the active goal.

Codex accepted Claude's cache-isolation regression suggestion. Both explicitly
align on this scoped revision. Local session IDs, raw reviews and benchmarks stay
outside tracked files. No new dependency, permission, browser launch, focus,
credential action or account assumption is introduced.

Implementation076: Claude actual-source review CLEAR;394 affected regression tests,
typecheck, build and diff checks passed. The installed076 worker passed the
provider-free Hyatt12/Marriott14 handshake; protected device files were unchanged
and its owned reload tab was closed. The fresh ordinary consumer then FAILED,
exit1 in57s wall time, SITE_CHANGED at price-read (34.9s tool elapsed). Both
snapshots returned missing destination and no prices; readiness expired after
31.8s. Existing failure evidence captured a complete31-element page, one hidden
frame, no public controls/text/links/scripts, and initial HTTP200. This is a sparse
page under the existing reader, not proof of a challenge, no availability, or a
login issue. No unchanged retry was performed. The optimization remains tested
but live price retrieval is not accepted for076. The overall goal remains active.
