# Marriott ordinary public hotel prices

Revision: **3.16-marriott-public-price-r4**. Status: bounded public failure evidence jointly aligned and implemented; focused regressions/check/build passed; actual-source review approved; no live requested prices verified.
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
