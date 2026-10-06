# 3.6-Hilton-native-prices-r6 — aligned implementation spec (revision r6.2)

Objective: finish the ordinary Hilton all-room award/native mixed path exposed by the live two-room code mismatch, without weakening final quote verification. The all-four hotel goal, device-local session/credential fallback, user-visible login only when needed, and fresh normal-tool comparison remain binding. r5 diagnostics/tax changes are complete; this is a semantic correction.

Evidence: the actual native rates handler selects the original redemptionRate.ratePlanCode. Payment modules71905/61612 derive per-room indices and cash/PAM codes from the returned roomRates before another totals read. Predicate6253 is !!ratePlan.redemptionType. The cash/PAM orientation uses current row versus its pamEligibleRoomRate, not the cashRatePlan field. The current reader normalizes the first totals response before allowing any mixed selection, and its aggregate-positive-points condition alone is insufficient to establish an award for every room. Same-room rate substitution does not prove absence or insufficient balance. All needed fields are already in the literal native query subset. The observed public assets belong to Hilton dx_reservation_app build10331d: rates-3c8b3129248f8397.js, payment-0f753723e15adb9b.js, shared4371-2fa82498c3410649.js and8998-55f0f61483c5bf3d.js. Rates selects the original award code; payment modules71905/61612 initialize indices/codes, shared6253 supplies redemption identity, and shared63692 supplies eligibility. These source facts establish the request design, not a live price result.

Chosen design:
1. Keep initial getShopAvail/getRoomRates/native payment requests and input builders. Store selected native full-award per-room totalCostPoints and selected redemption identity internally. No account-balance read/export, new query field, generic HTTP action, native UI mutation, cart/hold/reservation call, extra browser or session switch.
2. Separate intermediate candidate preparation from quote acceptance. Before deriving ANY tuple, validate complete requested room count, exact room-type correspondence using the existing order-independent multiset matching; reject only duplicate original (roomTypeCode,ratePlanCode) pairs whose per-room assertions such as occupancy or chosen points differ and cannot be distinguished, each row's matching top-level/nested type and rate code, requested occupancy capacity, currency, finite/reconcilable totals, add-ons zero and public code bounds. Intermediate data is unquoted, never an offer/cache record; original independent cash quotes remain usable. Any confidentiality condition relevant to a cash amount remains enforced before emitting a quote.
3. Derive orientation exactly as native61612: if current row.ratePlan.redemptionType truthy, PAM=current and cash=counterpart; otherwise PAM=counterpart and cash=current. Validate public safe codes and matching nested metadata where selected. The payment counterpart has top-level ratePlanCode and ratePlan.redemptionType, but no roomTypeCode or nested ratePlan.ratePlanCode; do not require or fabricate absent fields. Require PAM has a native redemption identity, and PAM code equals that room's originally selected award code. A changed returned rate must be the explicit linked cash counterpart for that same room; never adopt a same-room arbitrary rate or a code prefix. If code/link/orientation cannot be proven, preserve unverified and r5 evidence. Do not convert this to unavailable.
4. For an already verified base-award tuple preserve direct acceptance, while strengthening all points acceptance: every requested room has native redemption identity and positive points, safe integer sum of per-room points equals native aggregate. Do not require selection-time point equality on this direct base path: the native final quote can legitimately reprice the same award code. The requested original award code and redemption identity must still match. This prevents one award room plus one cash room from being called points. Explicit guest cash fees remain allowed under current confidentiality/amount validation.
5. If points was requested but base award cannot be accepted, prepare at most one explicit full-points tuple: every room needs a native zero-amountBeforeTax, positive-totalCostPoints increment with maximum points in that room's own returned increment array, matching its originally selected award amount. Choose that actual index and native PAM code. If an array/link/full-points entry is missing, do not invent it or call the provider again. Run one fixed payment query for a fully proven tuple. The native payment document does not echo pamIncrementIndex: verify the submitted index through its selected native code and expected per-room points, never invent an index echo. Final acceptance requires exact returned selected rooms/codes, occupancy, per-room chosen points and aggregate sum, currency/fullstay cash reconciliation, zero add-ons, confidentiality/refund/fee/policy guards and continuity. No second correction or adopting a new replacement. A missing full-points increment leaves points unverified, not unavailable. Corrective matching to the selection-time award amount deliberately fails closed on a possible native reprice; direct base quotes may still use their final repriced totals. The payment subset lacks rateChangeIndicator, so do not claim to identify repricing or add a query field for it.
6. Independently prepare requested cash_points from the ORIGINAL validated intermediate room rows; it does not depend on a pure-points quote succeeding. Stop emitting base-award-unverified in the new reader, since that dependency no longer exists. Retain its enum/validator support for historical data, but never use it for r6 mixed preparation failures; use an accurate existing normalization reason where applicable or plain unverified. A corrected points success must not coexist with stale dependent-mixed diagnostics. Each room needs the same proven PAM linkage and one native increment with positive cash and positive points. Keep the existing deterministic first such increment as one bounded representative split, not native default balance-aware allocation or a cheapest claim. Submit one fixed payment query for those actual indices/codes; match every final room and selected per-room points plus aggregate sum before publishing. No index -1 cash room in a purported points/mixed quote. Missing/inconsistent metadata remains unverified; existing explicit native absent arrays may support current narrowly scoped unavailable handling, not blanket inventory absence.
7. Preserve earlier requested verified quotes on a corrective pricing-contract failure under the existing r3 finite reasons. Explicitly extend the existing optional coverage.reason validator from cash_points to points ONLY for an unverified corrective points component, partial/timeout status and nonempty earlier requested verified quotes. This is a narrowly expanded allowed strategy for an existing field, not a new JSON shape. Old harness versions may reject this newly allowed case; install/review the updated harness and extension together. Account/recovery messages and shared worker paths are unchanged. Clear any stale validationReason/evidence when recording the finite contract reason. Stop further strategy/property requests after such a failure. Update normal error wording to name the failing points or mixed component rather than hardcoding mixed-payment. With no prior requested verified quote, retain existing fatal query-unverified behavior. Do not map a GraphQL/response contract failure to an unrelated validationReason. Refusal/auth/identity/doc change discards quotes and terminates; timeout retains only already-complete requested quotes after final account proof/cleanup. No repetition of failed requests. Successful corrected strategy clears stale validationReason/evidence; unrequested internal base points never becomes a displayed quote. Consider original failed baseline as data only, not a fatal result when separately proven mixed is possible.
8. Budget: existing strategies*(2R+1)+(mixed?1:0), plus one only when points is requested. Maximum nine-room all-payments becomes59, within existing60/hotel; operation cap120/deadline240s stays unchanged. Recalculate bounded hotel scan before work using shared nativeRequestBound; no room truncation. Increment native cache key revision1→2 to exclude previously validated aggregate-only award captures. Keep protocol11/capabilities and field shape unchanged, with the explicitly stated optional-reason strategy validation expansion, Hotels extension patch0.1.15, normal install and scoped activation. Shared Flights worker/helper and account/config files remain byte-identical.

Alternatives rejected: enum-only reclassification hides unresolved prices; deleting unknown-guarantee cash candidates loses valid final-verifiable quotes; balance-dependent default cloning is unnecessary for explicit requested price choices; speculative intermediate first-room requests have no causal evidence; arbitrary returned-code adoption violates selection correctness; another diagnostic-only live call adds no required fields.

Sequence: resolve critique with both providers and save aligned tracked r6 before code. Isolated worker implements native preparation/acceptance, shared request-bound/cache revision and meaningful regressions; root reviews integration, docs/skill/version, Claude reviews actual diff. Run focused native/flow/protocol/host/cache/service checks and typecheck once. Activate Hotels-only update with protected file checks and no active hotel request. A fresh consumer uses the documented skill and one ordinary Miami Hampton Nov23–26,2026 request, two rooms/adult counts2,1, USD all payments, scan1/limit1/refresh. Actual numeric points/mixed is required to call those paths live-verified. Cash/diagnostic success alone is not a reward pass. If native linkage/increments do not satisfy the contract, inspect the bounded failure and keep the gap explicit. Also verify a one-room reward/mixed regression through ordinary interface if new code materially affects it. Full goal still needs all four providers and broader acceptance.

Tests: linked award→cash intermediate with successful explicit points and mixed totals; unknown/wrong counterpart; top/nested mismatch; duplicate rooms and occupancy order; per-room zero/mismatched points and aggregate disagreement; missing/no-zero-cash/nonfinite/negative increments; final replacement/index price mismatch; mixed-only; preserving valid base path and cash/refund behavior; confidential cash; bounded query count/scan; transient/contract/refusal/auth/timeout cleanup behavior; stale cache invalidation. Existing native query documents and auth/proof/cleanup code unchanged. Fixtures do not prove live provider success.

Risks/recovery: real counterpart or full-points array may not support requested tuple; leave unverified and do not retry. Cache revision invalidates prior native prices only. Restore prior Hotels extension bytes if deployment/regression fails, preserving protected device/shared files. No change to IHG/Marriott/Hyatt code. No price-success claim before live consumer. Status: Codex and Claude explicitly aligned revision r6.2 before implementation. Critique resolution: preserve final repricing on the direct award path; reject genuinely ambiguous duplicate selections rather than all reordering; explicitly expand corrective-points finite contract reasons rather than mislabeling them as normalization errors; stop emitting obsolete base-award-unverified; validate only native fields actually selected. Both providers agreed the full-points construction uses a maximum over the complete valid native increment array, with zero before-tax cash and the independently selected award amount. Implementation is integrated, reviewed and activated; the fresh live retest stopped at credential recovery before pricing.



Implementation checkpoint (r6.2, September 14): native preparation and final acceptance,
corrective points and independent mixed requests, strict partial-reason handling and
request budgets are integrated in c5cb63e. The harness now uses native cache revision2
and names corrective points failures accurately. Hotels0.1.15 is activated; live price acceptance remains pending. Shared credential code and device state have not
been changed by this implementation.

Verification: 81 native/flow/protocol tests, 72 host tests, 18 offer-mapper tests and
28 service/cache tests passed (199 total), with TypeScript and diff checks passing.
The first service-fixture run failed to start its normal OS-lock helper under the
sandbox's default uv cache; repeating that suite with a scratch UV_CACHE_DIR passed.
These tests use synthetic data and establish no new live rate result. Claude reviewed the integrated r6.2 code with no blockers. Prior one-room and two-room cash acceptance
remains recorded below; multiroom points/mixed and all-four acceptance remain open.


Code review: Claude reviewed exact head2b6b2381de999d219ae409bd6c3de754ebb0094e
against r6.2 and reported no blockers. Two nonblocking suggestions remain deferred:
apply the new ambiguous-duplicate guard to preexisting cash acceptance, and add a
finite diagnostic for absent/inconsistent increment metadata. This correction
retains the existing cash behavior and already leaves that metadata unverified;
neither suggestion establishes a new live failure. Raw review completed without
provider errors or permission denials. No PR exists for this checkpoint. Live
acceptance still must establish real two-room reward and mixed prices.


Live attempt (September 14, r6.2): Hotels0.1.15 installed and reloaded through the
normal setup and scoped activation path; protected account/config/credential-app
hashes were unchanged, and no reload tab remained. A fresh independent consumer
used the hotel skill and one ordinary refreshed Hampton Miami/Brickell search for
November23–26,2026, two rooms with adult counts2,1, USD, cash/points/native mixed.
The command ended with LOGIN_UNCONFIRMED at hilton-recovery-response before any
property pricing. Current recovery evidence was unknown-page at response phase;
it does not establish password rejection or accepted login. No rates were returned,
and the one-room follow-up was not run after this account failure. The consumer's
claim that one hotel was priced is not supported by its tool output. No password
retry or alternate browser mode was attempted. Human completion and the same
ordinary query are next; the source-level auth discrepancy is being investigated
without another live attempt. This is failed price acceptance, not a pass.

## Historical design and verification through r5

The aligned r6 section above supersedes conflicting earlier selection, budget and diagnostic rules below. Earlier live observations remain evidence for their recorded scopes.

### 3.6-Hilton-native-prices-r5 — historical aligned spec

Objective: turn the successful ordinary saved-session Hilton booking path into real dated room-only prices through the normal hotel search tool. All-four-provider acceptance remains the parent goal. Credential recovery is covered separately by docs/plans/hilton-extension-recovery.md. Codex and Claude explicitly aligned r3 before its implementation. The parent spec is docs/plans/multi-hotel-search.md; all-four live acceptance remains binding.

Evidence: a live saved-session booking read completed in28.290seconds with both bound-account checks and owned cleanup. All25 literal reservation scripts returnedHTTP200. Their exact documents and callers establish the native getShopAvail, getRoomRates and getShopPaymentOptions chain; public search-app code establishes geocode_hotelSummaryOptions. Raw indexed artifacts remain in ignored local scratch. The collector's customerAppId flag did not test DX_AUTH_APP_CUSTOMER_ID; APP_NAME absence is expected in booking. This was the pre-implementation evidence; the successful live quotes are recorded below.

Design:
1. Fixed compiled Hilton price functions, not an arbitrary HTTP/JS/query tool. Logical input is destination, dates, per-room occupancy, currency, requested payment kinds and bounded scan limit. Provider codes used for booking must come from that destination's native catalog. First live validation uses already-observed MIABVHX, November23–26 2026, one adult/room, USD; this is a production-reader smoke test, not E2E acceptance.
2. Reuse the existing Hotels connection and account binding. Initial home account proof; pinned search application document for a single geocode_hotelSummaryOptions request using address; retain native resolved destination and bounded hotel set. Then one owned inactive tab navigates sequentially to native booking URLs, preserving exact dates, occupancy and currency. Final proof on home before returning/caching results. Refusal/challenge/401/account change is terminal and discards all prices, no refresh/logout/retry/mode change. Cleanup closes owned descendants only. No screen-unlock prerequisite.
3. Booking MAIN config reads own __ENV.DX_GRAPHQL_CLIENT_URI and APP_VER only; endpoint must resolve exactly https://www.hilton.com/graphql/customer, appName fixed dx-res-ui, version runtime or native dx-res-ui:0.0.1 fallback. Native six URL metadata keys include ctyhocn. Search uses its separately evidenced appName/version metadata. Account app IDs need no export or extra invented header.
4. Native POSTs execute inside pinned document with ordinary same-origin cookies, native JSON/dx-platform headers, no Authorization token collection. Read valid webGuestMetadata user guestId and sessionStorage ohwCacheId privately inside page. Use the native UUID fallback in memory if cacheId absent, without changing storage. Before and after each request require unchanged guest metadata identity and document. This is continuity only; binding proof comes from the two home checks. Export cache origin only as existing/ephemeral diagnostic enum. Bounded JSON <=2MiB/request, 15seconds/request, no redirects, no GraphQL errors/incomplete responses may produce a quote. An optional mixed-component contract failure can preserve earlier independently complete quotes only under the r3 boundary below. Never export guest/token/raw hydration/body/errors; only allowlisted public property/room/rate/amount/policy fields.
5. Use exact native getShopAvail then getRoomRates for a bounded candidate room type, then getShopPaymentOptions whose caller/selected-room builder is fully traced. Use a literal selection subset of this observed read-only document, removing payment/card/client/account branches without adding fields; keep the native variables and operation metadata. Do not use getRateDetails, whose singular roomRateCode caller is unobserved. GraphQL rejection stops further pricing; the r3 optional mixed boundary may preserve earlier complete quotes after final account proof. No fallback to the full document or immediate retry. No mutation, payment method, reserve/cart/hold, UI rate selection or add-on selection. Special rates default ordinary retail; hhonors true only for redemption shopping; no corporate/programAccountIds. knownGuest true, modifyingReservation false, adjoiningRoomStay false, current selection null. Optional native variables absent unless observed/needed; no invented eligibility flags. Existing query builder supplies occupancy.
6. (Bounded one-room fallback: for one-room searches, a strategy whose chosen room type returns no eligible candidate tries the next distinct occupancy-fit room types from the same getShopAvail response, at most three types in total, still selecting one quote per strategy with unchanged candidate ordering and final payment validation. Unexamined fit types leave the strategy unverified; exhausted types report none in examined room types; harness coverage never reports bounded Hilton absence as checked-unavailable. Multi-room searches keep the first fit type per room. The request bound adds two reads per strategy for one room. One-room cash cancellation fallback: when the final payment guarantee rejects a selected candidate whose room-rate refundability was unknown (validation reason cancellation), the strategy tries the next distinct untried room/rate candidate, remaining candidates in the same room type first and then further fit types within the same three-type limit, reusing that strategy's cached availability and room-rate responses; at most three payment-total reads per cash strategy. Known-refundability candidates, other rejection reasons, points, mixed and multi-room selections never retry; hard query, account and context failures stay terminal. A quote still requires the final guarantee to prove the requested refundability; refundable promotional rates qualify on their returned terms. A strategy still contradicted after its attempts remains unverified with its cancellation evidence. The request bound adds two payment reads per one-room cash strategy; the global handshake capability is unchanged.) Choose at most one native room type initially per payment/refund strategy, and trace every room separately with the prior selectedRoomRateCodes, occupancy and full requested numRooms. No multiplication or treating first-room rate as all-room price. roomOnlyRates and eligible hhonorsDiscountRate for cash, redemptionRoomRates for points. Exclude package/special/unproved confidential rates. For cash, pursue refundable and nonrefundable choices when returned. Cancellation categories only from the final selected-payment guarantee; otherwise unknown. Never inherit the parent guarantee for an Honors-discount child. Native PAM comes from an actual selected award room's pamEligibleRoomRate and returned pamIncrements; only one bounded representative split per property initially, explicitly partial split coverage, use its actual pamIncrementIndex while retaining the previously selected award ratePlanCode, then re-read payment total. The native selected-room mapper forwards that code unchanged and sets its points index separately; the exact slider caller remains unobserved; a successful mixed response is now recorded below. Unsupported/unavailable/incomplete mixed stays distinct.
7. Only final shopPaymentOptions with all requested room tuples, exact returned room/rate multiset and matching query currency can support all_rooms_stay. Use its explicit minor-unit integer as authoritative, divide by the currency ISO exponent from Intl currency fraction metadata and reconcile against numeric major amount within one minor unit. Return room/rate names/codes, numeric cash total/currency, taxes/charges and descriptions, numeric totalCostPoints, guarantee/refund text, dates and occupancy. No fabricated deadline, no treating nightly/formatted amounts as totals. Mandatory fees are verified only with enumerated numeric service charges and no disclaimer indicating further charges; otherwise preserve unverified budget status. Do not export any *Fmt values or promote guarantee deadline formatting to a cancellation deadline. Keep native numeric totals and service-charge descriptions; no blanket fees claim. Missing full totals may retain explicit unverified offer/coverage, not zero. Paid breakfast packages excluded; complimentary property breakfast may exist.
8. Wire fixed search action into versioned Hotels protocol/worker/host, account-bound harness dispatch and normal hotel-search skill. Reuse existing HotelOffer normalized format, retaining IHG behavior; correct generic cash+points rendering to describe native mixed mechanism. Cache only validated full results after final identity, keyed by source/profile binding/query/parser with15minute TTL. Limits initially20 native catalog hotels, scan3 default/max10, one room type per strategy, <=60 native price requests/hotel, <=120 requests/operation,240seconds overall including reserved final-account/cleanup time. Before browsing compute strategies=(cash?2:0)+(points or mixed?1:0), bound=strategies*(2R+1)+(mixed?1:0). Bound the explicitly reported planned hotel scan by floor(120/bound), caller limit and10. Never truncate a room selection. Ordinary timeout may retain only already-complete quotes after final proof; refusal or auth mismatch discards all. Return explicit bounded/partial coverage; requested limits do not imply all properties priced. Sequential requests, one tab, no auto retry. Tune bounds only from evidence, not silent truncation.

Sequence: implement serializer/native room reader + finite flow and regression tests; one first-party MIABVHX live smoke with scoped temporary worker restoration if integration isn't ready; use real successful price fixture to verify amounts/scopes; complete ordinary service integration and catalog; fresh independent consumer calls documented tool for same trip plus multi-room and payment/budget cases. No implementation hints/workarounds in consumer brief. Full goal needs Marriott/Hyatt granted+working and four-source comparison; IHG multiroom still separate gap.

Verification: serialized page tests for exact request construction, same-origin/session/document pinning, refusal/GraphQL failure, private-response stripping; room/rate/selection/occupancy/currency matching, missing totals, points/mixed scopes, cancellation/fees; flow initial/final mismatch, bounded timeout, owned cleanup; meaningful protocol/cache/render tests; npm run check and focused package tests; actual live smoke; fresh ordinary-tool E2E. No broad unrelated test reruns or shared Flights/helper changes.

Recovery: retain installed original bytes/modes for temporary test, use writeFile preserving0600, restore and verify production hello plus scoped audit; avoid old copyFile mode regression. Source stays isolated in hotel feature worktree. No personal config committed. If native API refuses, stop and surface that evidence rather than fabricate success or repeatedly launch browsers.

Critique resolution: Claude required selection-subset collection, positive allowlists, explicit cache origin, home-binding versus request-continuity distinction, absent APP_VER fallback, no guessed getRateDetails, no child-guarantee inheritance and no invented deadline. Codex accepted these and corrected the strategy-aware request budget and removed immediate query fallback; Claude explicitly aligned r2. PAM uses returned positional indexes, not an invented cash/award rate pairing. Runtime APP_VER and booking app-ID remain unobserved; no copied app-ID/header is required. Remaining empirical questions are successful native totals, fee reconciliation and multiroom/PAM responses. Single-room cash/points can land internally first while multi-room/mixed remain explicit unverified, but must not be called full feature complete.


Implementation checkpoint (r2, September14): native reader, catalog, protocol10,
normal service, cache and normalized rendering are implemented; Hotels0.1.10 is
active on the test device. Query review corrected absent special-rate fields and
confidential cash handling. Flow review corrected native URL canonicalization,
made capabilities explicit, and stopped later Hilton stays after any failure.
Claude accepted the native adult-room/currency boundary; obsolete UI-control
restrictions do not apply to native tuple validation. Account-stage diagnostics
are fixed enums confined to failed initial/final account phases.

Regression evidence: integrated hotel suite276 passed/3 optional skipped; new
host-price scope/cleanup checks passed; service/cache suite13 passed; native
reader21 serialized tests passed; flow16 passed. These are fixtures, not live
price acceptance. First fixed-hotel smoke timed out during initial account proof,
with owned cleanup and temporary extension restoration verified. The subsequent
ordinary search identified native-session-missing before any pricing request.
It now returns actionable HOTEL_SESSION_UNAVAILABLE instead of NETWORK_ERROR.
That checkpoint did not establish live quotes. The later r3 evidence below
supersedes its one-room cash, reward and PAM status; broader currency, multiroom
and the four-provider comparison remain outstanding.

IHG follow-up: normal saved-credential recovery succeeded without human help.
Public room-selection code proves that final multiroom Select creates/updates a
server cart before opening payment. No such write was made. Multiroom totals and
cart hold semantics remain unverified; the one-room guard remains appropriate.
Marriott/Hyatt extension permission checks still return permission-required on
the test device; no provider tabs were opened by those checks.


## R3 correction and verification boundary

Status: Codex and Claude aligned r3 after two review rounds; implementation is
regression-verified and fresh one-room all-payment retrieval has passed. Reason for
change: after successful manual login, the ordinary all-payment request reached mixed-totals response verification
and discarded an already validated award quote. Native code forwards the selected
award rate code with a separate PAM index; our substitution of the PAM candidate's
code lacked that evidence. A subsequent root normal cash/points-only call returned
real dated quotes, establishing that this optional failure suppresses useful data.
It does not establish independent E2E or mixed-payment success.

- Correct the selected code and partial-result handling together. Retain the
  actual PAM candidate linkage and positional increment validation; never invent
  a split, rate code, amount or relaxed returned-room match.
- Assign finite response-verification reasons at the failing native branch:
  response metadata, malformed JSON/envelope, GraphQL errors and property echo.
  Export no raw error code/message, response body, identity or credential. Keep
  HTTP401/403/429 and recognized equivalent GraphQL extension codes fatal; no
  password retry or alternate query results from a pricing error.
- Catch only the mixed payment request's explicitly whitelisted contract reasons,
  and only when an earlier requested, fully validated quote exists. Preserve those
  quotes, mark mixed coverage unverified with its finite reason, and finish partial.
  Stop subsequent property pricing after adding this property. Mandatory final
  bound-account proof and owned-tab cleanup still run before any return/cache.
  Their failure discards all prices. Auth/session/document/refusal/oversized and
  unknown internal failures remain fatal. No automatic request replay.
- For mixed-only requests, the supporting unrequested pure award remains private;
  no earlier requested quote means no demotion and the actionable failure stays.
  An absent or unrecognized demotion reason fails closed. Unknown provider error
  codes map to the explicit internal GraphQL-contract reason, not to a guessed
  auth or availability conclusion.
- Reuse existing partial status with an optional strictly validated finite reason
  on coverage/fatal diagnostic fields. No new generic script, request or recovery
  interface. Flow must break later properties on the demoted reason. Existing
  zero-offer partial already produces roomsError; preserve that condition and
  carry the finite error in normal payment-coverage prose.
- Cached results keep exact requested scope and unverified mixed coverage. Search
  wire additions are optional and fail closed for old strict readers. Retain
  protocol11 and the existing exact capability list so the installed shared
  credential worker's recovery handshake remains compatible. Update only the
  Hotels extension package/code; do not rebuild/redeploy the shared worker/helper.

Verification: replace the implementation-mirroring PAM-code fixture with the
observed native selected-code plus returned nonzero index contract. Test optional
mixed failures with cash/points retained, explicit mixed reason, no later hotel
pricing, final proof, cleanup, mixed-only fatal behavior, unknown-reason rejection,
GraphQL auth/refusal classification and full clearing on final mismatch/refusal.
Run typecheck and affected native/flow/protocol/harness tests, then build/reload
only Hotels. A fresh consumer must repeat the ordinary realistic all-payment
request and report actual numeric offers or explicit per-component failure.
Multiroom, flexible dates, budgets and four-provider comparison remain required.

Critique resolution: Claude proposed existing partial status instead of a new
flag; Codex agreed, added the missing break before later properties, and corrected
a mistaken review reading of the existing zero-quote roomsError predicate. Claude
explicitly accepted those corrections and the quotes.length gate for mixed-only.
Both aligned on the native code correction, finite reason whitelist, conservative
GraphQL refusal classification, final proof, and unchanged shared credentials.

Latest root smoke (September14, r2 baseline, one adult/room, Miami November23–26):
YOTEL Miami returned refundable Premium Queen USD582.40 and nonrefundable Premium
Queen USD610.54, each including its returned taxes and USD117 service-charge total;
additional mandatory-fee completeness remains unverified. Premium King reward
returned205000 points for the stay, so this is not a same-room cash/points valuation.
Manual login was verified before this request and its saved session was reused.
A fresh independent cash/points consumer also passed for three Miami hotels.
All-four acceptance is open.

R3 implementation checkpoint (September 14): native PAM requests retain the
selected award code and change only the returned index. Optional mixed contract
failures can preserve earlier requested quotes with one of five fixed reasons;
mixed-only requests and denial/session/document/oversized failures remain fatal.
The flow stops later properties, requires final bound-account proof, and clears
prices on proof or cleanup failure. Per-payment prose identifies the failed mixed
request and carries its finite reason; cached partial results retain exact scope.
Protocol 11, its exact capability list, and credential recovery are unchanged.

Validation: `npm run check` passed. The affected native, price-flow, hotel-protocol,
Hilton offer and Hilton service/cache suites passed 93 tests; the loopback-only
hotel-host suite passed 67 tests. These are synthetic fixtures. The host suite
required permission for localhost listeners; service fixtures used a scratch uv
cache and the existing Python environment. No provider/browser/credential or
deployment operation was performed by this implementation assignment. The native
suite now covers the selected-code PAM contract, finite optional failures,
HTTP/GraphQL denials, absent/unknown reason rejection, mixed-only privacy and
oversized data. Flow and service cases cover stop-before-next-property, final
proof/cleanup failure, partial cache scope and normal error prose. At that implementation checkpoint live PAM was pending; the acceptance below
now verifies one-room PAM. Multiroom and full four-provider acceptance remain open.


R3 live acceptance (September14): a fresh independent consumer used the documented
skill and one ordinary refreshed all-payment search for Miami, November23–26,
one adult/room, USD. It returned Hampton Miami/Brickell nonrefundable King cash
USD596.33, a different King Studio reward293000 points with returned cash
component USD120.15, and a native Points & Money offer for that same suite at
5000 points plus USD826.36. Grayson returned210000 points with zero returned cash.
Capture time was20:48:01Z; three of20 catalog hotels were priced, two displayed by
the requested limit. No human intervention, custom probe or replacement browser
was used by the consumer. Account proof and owned cleanup completed through the
normal tool. The successful mixed request verifies the selected-code correction;
optional-failure demotion has regression coverage, not a deliberately induced
live failure. Fee completeness, separate mixed refund rules and other native
splits remain unverified. Native multiroom acceptance and the parent comparison
are still required.

Code review: independent Claude Code reviewed implementation83d3af4 (integrated
as bc06871) against this r3 spec and reported no blockers. Two nonblocking
suggestions concerned local status assignment and retaining a mixed diagnostic
if a later timeout preserves quotes; neither changes the accepted quote boundary.
Hotels extension0.1.12 was installed; protocol11, its exact capabilities, account
settings and shared credential worker/helper were preserved. No PR exists for
this checkpoint. The consumer incorrectly called the reward cash component a conversion value;
subsequent code review confirmed its native guest-total origin and the
nonconfidential guard. Skill/render wording was clarified as specified below.

Reward cash semantics clarification: normalized points offers may include guest
cash payable in addition to points. This value comes from native
`guestTotalCostAfterTax`, reconciled in major/minor units; every matched row must
have confidentialRates false before any nonzero cash amount can be returned.
It is not a points conversion value. Both skill guidance and plain-text output
must call this a cash component while retaining unverified fee completeness.
IHG purchase semantics remain limited to offers explicitly declaring a
nonrefundable cash purchase; Hilton Points & Money already uses component wording.
Regression verification covers nonzero and zero reward cash, unverified totals,
and unchanged native-mixed versus IHG-purchase labeling. A fresh ordinary-tool
comparison must correctly interpret returned reward cash. No pricing, protocol
or authentication behavior changes for this clarification.

Fresh unequal-room acceptance (September14, capture20:51:46Z): one ordinary Hilton
search returned Hampton Miami/Brickell, November23–26, two King rooms for ordered
adult counts2 and1, USD1192.66 for the full stay and both rooms. The native final
selection matched both tuples; this was not a multiplied one-room quote.
USD137.20 taxes were included, service charges were zero, other mandatory fees
unverified. Refundable cash, reward and mixed remained unverified. This is a
passed cash multiroom example only. Source-wide multiroom reward/mixed, children,
other currencies and all-four acceptance remain open.

Reward-cash wording correction:26 focused Hilton offer/IHG mixed regressions and
typecheck passed; native pricing and installed extension remain unchanged. The
next fresh consumer compares IHG/Hilton for two adults and checks normal reward
cash interpretation.

Comparison usability finding: the fresh two-adult IHG/Hilton call retrieved both
sources but emitted83.7KB as one JSON line. The consumer could not read that line,
attempted denied shell processing/replays, then made a second cached plain-text
comparison. This is live retrieval evidence but not a passed one-call consumer
task. Default skill use must prefer ordinary text unless structured output is
requested; requested JSON must use multiline formatting so standard file reads
can paginate it. Preserve the data schema and limits. Repeat a fresh same-trip
consumer after this narrow output correction. The later cached plain output
correctly treated Hilton reward cash as payable alongside points.


## R4 — finite normalization diagnostics

Status: Codex and Claude explicitly aligned amended revision
3.6-Hilton-native-prices-r4 before source changes. Implementation and live
acceptance are pending. This extends r3 with diagnostics, not different prices,
eligibility, request builders or availability claims.

Objective/evidence: the fresh unequal-two-room Hampton result returned native
nonrefundable cash for both rooms. Refundable and base-award selections reached
payment but failed an undisclosed normalization guard; unverified base award
prevented a PAM request. No specific malformed input or bad price guard is
established. Report the first rejected guard before considering a semantic fix.

Design and invariants:
- Add optional `validationReason` to an unverified strategy coverage row, separate
  from r3 `reason`. Centralize a finite enum: totals-shape, room-count, currency,
  cash-total, cash-reconciliation, points-total, add-ons, room-selection,
  room-metadata, occupancy, confidential-cash, retail-rate, cancellation,
  payment-amounts, policy-text, fee-details, room-name, base-award-unverified.
  Each existing normalization rejection sets its first applicable category.
  Export no raw values, response/error text, identifiers or extra page data.
- Decompose existing compound guards in exactly their current evaluation order,
  preserving short-circuit safety and the accepted/rejected input set. Existing
  fixture inputs must remain unchanged; assertions may add diagnostic fields.
  Do not dereference a nested object before its existing shape/code guard.
- `validationReason` is valid only on unverified coverage with native status
  partial or timeout. Zero-quote partial/timeout is allowed by existing rules.
  Existing phase validation already requires completed for partial. Quoted,
  unavailable and unsupported rows cannot have this field. The reason
  base-award-unverified belongs only to requested mixed coverage after the
  internally selected base award fails normalization; no PAM request is issued.
  An unrequested supporting award never becomes a public quote.
- Retain both diagnostic fields on timeout, as independently valid quotes are
  retained. R3 reason still requires cash_points/unverified and at least one
  verified requested quote; its valid result statuses become partial or timeout.
  This keeps the status rule uniform even though a current r3-demotion-then-timeout
  path is not established. Do not inherit r3's nonempty-quote rule for r4 reasons.
  Other terminal failures clear both fields and keep existing quote clearing.
  The oversized path already rebuilds reasonless coverage via explicit
  strategy/status destructuring; preserve that behavior.
- R3 request-contract reason continues to stop later property pricing.
  validationReason never adds a stop, retry or request: later strategies and
  properties run exactly as before. Final account proof and owned-tab cleanup
  remain mandatory; their failure discards all prices. Do not reinterpret a
  validation rejection as expired login or unavailable inventory.
- Normal payment coverage prose names the unverified component and finite reason.
  Existing validated partial caching preserves diagnostics and exact query scope;
  no cache-key/schema-version change is required. Old entries with no optional
  diagnostics remain valid and cannot claim extra coverage.
- Keep protocol11 and its exact capability list byte-for-byte unchanged. Only
  search result fields are extended; the installed shared credential worker's
  unused bundled pricing reader does not require replacing it. Build/reload only
  a new Hotels extension version after review, preserving private configuration,
  binding, connection and shared worker/helper. No alternative browser access.

Implementation sequence: typed enum/coverage validation, native first-rejection
instrumentation and terminal cleanup, normal payment prose/cache tests, code
review and extension-only installation, then one fresh ordinary multiroom request.
Any later pricing correction requires actual returned reason and another scoped
agreement; this revision itself fixes no missing reward availability.

Acceptance/verification: preserve all existing malformed-input fixtures, adding
reason assertions for totals, multiset/metadata, occupancy, confidentiality,
cancellation and public-field bounds. Reject unknown/misplaced reasons; verify
zero-quote partials, timeout retention and fatal/oversized stripping. Assert
mixed skip/privacy after invalid base award, unchanged request counts and later
property continuation, final proof/cleanup and cached partial display. Run
`npm run check` and affected native/price-flow/protocol/host/Hilton harness suites.
A fresh consumer uses the ordinary tool for the same realistic two-room request,
with no implementation hints or ad hoc probe. It must return the exact rejected
category while retaining independently verified cash, or report a real terminal
failure. Diagnostics are not a successful multiroom reward quote. Parent all-four
acceptance, Marriott/Hyatt, IHG multiroom, fees and other payment gaps remain open.

Critique resolution: Claude verified that completed-phase and zero-quote partial
rules already exist, requested timeout retention to avoid losing the useful
rejection when later work times out, and required exact evaluation-order parity.
Codex accepted all three. Both explicitly aligned this amended r4, including the
separate nonempty-quote constraint for r3 reason and unchanged shared credentials.
Recovery: retain the previous Hotels extension files for rollback; preserve
validation rather than relaxing it if new provider evidence remains ambiguous.

The fresh JSON-readability retest made one live comparison and paginated the
multiline result with ordinary file reads, with no denied tool calls. Both
providers returned rates and reward cash was interpreted correctly. Its final
summary nevertheless confused IHG purchased points with the points cost and
called unverified reward cash zero. These are consumer interpretation failures,
not evidence to change the validated amounts. The skill now explicitly selects
default text for ordinary questions and names normalized points.amount as the
account cost, distinct from points purchased. Full consumer comparison acceptance
remains pending a correct retest.


R4 implementation checkpoint (September14): the seven-file diagnostic change
preserves native query/builders, guard order and fixture inputs. Coverage rejects
both diagnostic fields on one row and a skipped base award alongside quoted points.
The focused suites passed103 tests, the loopback host suite67, and typecheck passed.
Claude reviewed4521254 (integrated as1a3fc6e) against revision
3.6-Hilton-native-prices-r4 with no blockers. This validates instrumentation only;
the missing multiroom reward cause still requires a normal live request. Hotels
extension0.1.13 is prepared for installation without shared worker/helper changes.

A later fresh comparison consumer used the skill and one ordinary refreshed
plain-text compare for Miami, November23–26, two adults/one room, scan3/limit2 per
source. Both IHG and Hilton returned cash, points and native mixed prices; no human
login or custom browser probe was needed. Its captured85-line response was complete.
The consumer correctly distinguished IHG wallet points (78000+USD99 and
132000+USD216 mixed examples) from purchased points, and reported Hilton's
293000-point suite plusUSD120.15 guest cash. Unknown reward fees remained unknown.
This establishes ordinary two-source retrieval and payment interpretation, not
four-source acceptance. Do not adopt its unsupported comparative valuations
between different rooms or infer an exact expired deadline without a timezone.


## R5 — bounded native selection evidence and known-tax display

Status: Codex and Claude explicitly aligned r5 before implementation. R4's fresh
ordinary two-room Hampton request returnedUSD1192.66 nonrefundable cash, with
refundable cancellation rejection, reward room-selection rejection and skipped
mixed base award. Equal row counts passed, but selected/returned identity pairs
were unequal. This does not prove a valid award transformation or absent refunds.
A prior YOTEL refundable quote rules out a provider-wide refundable failure.

Objective: obtain the decisive public selection/guarantee evidence from the next
normal request, without weakening any quote validation or adding provider reads.
Repeated finer reason enums were rejected because they still hide actual code
and multiplicity differences. The existing r4 reasons remain unchanged.

- Add optional strictly bounded validationEvidence to native coverage only for
  room-selection and cancellation rejections. For selection, record the first
  failing index0–8, complete selected and returned identity arrays (1–9 entries,
  equal requested lengths at this rejection), each containing room/rate codes;
  returned nested room/rate codes may also appear. Every exported code passes the
  existing safe code predicate, otherwise null. Never export unchecked strings,
  account identifiers, amounts, descriptions, cookie/token/context or raw bodies.
- Cancellation evidence records desired refundable boolean, aggregate refundable
  tri-state, each selected candidate's guarantee tri-state, and native final
  nonRefundable/isAfterCxlDeadline boolean-or-null flags. No interpretation change.
- Exact wire validation gates each variant to its reason, strategy and unverified
  partial/timeout coverage; validate array lengths, safe codes and index bounds.
  An evidence field without its matching reason is invalid. Preserve evidence on
  timeout; clear it alongside both reasons on other fatal failures. Oversized
  coverage rebuilding already omits extra fields. Keep selected-room metadata
  internal to this read; no query, input tuple or accepted result changes.
- Use existing raw native cache persistence: after mandatory final account proof
  and owned-tab cleanup the validated complete/partial result is saved mode0600
  under the selected device profile. Engineering inspection reads only this
  request's bounded evidence after its ordinary call. No new public CLI option,
  generic probe, diagnostic file plumbing, normal result noise or shared worker
  change. Existing cached results lacking evidence remain valid.
- Host text rendering must show available validated TAX charges as well as fees,
  retaining existing full-stay amount and inclusion wording. A known included tax
  must not be hidden merely because additional fees are unverified. Never add it
  again or promote an unknown final total. This also affects IHG output and needs
  its existing included-tax regression coverage. No amount/filter/cache change.

Sequence: native types/collector/rejection and validator tests in an isolated
implementation worktree; host rendering and affected IHG/Hilton tests; review
actual diff; Hotels-only version bump/install preserving protocol11/exactcaps,
shared credential worker/helper and private bindings; fresh ordinary same-room
request, then scoped parent read of only that result's evidence. Any semantic
price correction follows separately from actual evidence, not these diagnostics.

Verification: unchanged existing fixture inputs, same requests/guard order/quote
acceptance; malformed evidence, unsafe or private-looking codes, lengths/index,
reason/status mismatch, zero-quote partial/timeout and fatal/oversized stripping;
normal cache round trip; typecheck and focused native/flow/protocol/host/service
checks. Render regression must distinguish known included tax from unverified
fees for Hilton and preserve IHG totals. Fresh consumer uses documented skill and
normal request only, reports actual partial prices/taxes; parent checks saved
bounded evidence without exposing private context. No live reward pass is claimed.

Critique resolution: Claude withdrew an enum-only plan and agreed full arrays
are needed to distinguish changed codes, room substitutions and multiplicity.
Codex accepted its use of already-existing raw cache instead of new user output,
and explicit IHG render coverage. Both aligned on r5's unchanged quote boundary,
privacy limits and single normal followup. All-four search, Marriott/Hyatt access,
IHG multiroom, unknown fees and renewal reliability remain open. Recovery keeps
original extension bytes for rollback; ambiguous evidence leaves rates unverified.


R4 live retest: a fresh consumer made one documented ordinary request for Hampton
Miami, November23–26, two adult rooms with counts2 and1. It returned the same
USD1192.66 native all-room cash quote; diagnostic categories were cancellation
for refundable cash, room-selection for points, base-award-unverified for mixed.
No human intervention or extra provider probe occurred. This verifies diagnostics,
not missing reward prices. R5's bounded evidence is implemented; its live result is recorded below.

An independent flexible-date/hard-budget consumer used one ordinary comparison
for November25–29 arrivals, two nights, no Friday/Saturday nights, two adults,
USD600 cash limit and one priced hotel per provider/stay. It planned and attempted
only November25–27 and November29–December1, for both sources. Hilton returned
refundable and nonrefundable cash for both dates, correctly excluded for unknown
mandatory fees. IHG priced the first stay with no eligible offer; the cross-month
second stay failed SITE_CHANGED/search-parameters. Date exclusion and honest
budget handling passed; full flexible-date retrieval and a positive budget
example remain open. This failure is being investigated, not counted as sold out.

Known-tax rendering is implemented: the38 affected IHG/Hilton/offer tests and
npm run check pass. Included tax details appear without changing the total or
promoting unknown mandatory fees; live display verification accompanies r5's next
ordinary request. No browser/credential/protocol change belongs to this render fix.


R5 implementation and live verification (September14): collector/types/validator
changes passed178 focused native/flow/protocol/cache/host tests and typecheck.
Claude reviewed the actual changes against r5 and approved them. Hotels extension
0.1.14 was installed and activated without changing protocol11, account bindings,
connection settings or the shared credential worker/helper.

A fresh consumer repeated the ordinary Miami Hampton two-room request with adult
counts2 and1. It returned the native USD1192.66 nonrefundable cash total and
USD137.20 in already-included taxes. No human intervention, extra browser probe
or credential retry occurred. The saved bounded evidence shows identical room
types in both award selections/responses, but the second room's selected rate
LHHSRR was returned as LHHH1P; the first room's LHHRR2 rate remained unchanged.
Refundable candidates had unknown individual guarantees; the final native quote
explicitly returned nonRefundable=true and isAfterCxlDeadline=true. Those quotes
remain unverified, and mixed was not requested because the base award was not
verified. Neither missing reward support nor insufficient points is established
by this evidence. Native request/selection sequencing remains under investigation.

Known-tax display now also passed a fresh ordinary IHG cross-month cash request.
The renderer lists included amenity fees, their taxes, city tax and sales tax
without adding them again. This completes r5's diagnostic/display acceptance;
it does not complete multiroom award/mixed pricing or the four-provider goal.


### Post-login r6.2 live retest — 2026-09-14

The normal human-login command verified the selected Hilton account and acknowledged owned-tab cleanup. The same fresh consumer then repeated the ordinary two-room Miami November23–26 request (adults2,1; all three payments; Hampton Miami/Brickell). It planned/priced one hotel and made15native requests. Nonrefundable cash again returnedUSD1192.66 for both rooms, includingUSD137.20tax; additional mandatory-fee completeness remains unverified. Refundable capture returned explicit nonrefundable/after-cancellation-deadline terms and was rejected, not classified as missing terms.

Both points and mixed remained unverified at room selection: the second selected KXTD/LHHSRR returned KXTD/LHHH1P, with matching nested returned metadata. Preparation did not issue a corrective payment query. No returned counterpart fields were saved, so their presence/linkage and the cause of this substitution remain unknown. Do not infer insufficient points, unavailable rewards, or an authentication problem. This retest proves immediate saved-session reuse and cash retrieval; r6.2 multiroom reward/mixed acceptance failed. Automatic saved-password acceptance, one-room r6 regression and the full four-provider comparison remain outstanding.


### 3.6-Hilton-linkage-evidence-r1 — aligned diagnostic refinement

Status: Codex and Claude explicitly aligned before source edits. The live r6.2 result leaves the native counterpart relationship unknown. This refinement records the structure already present in the existing payment response; it does not change pricing acceptance.

Each returned row in optional room-selection validation evidence may include an exact nativeLinkage object: currentRedemptionKind (`missing`, `null`, `empty`, `string`, or `other`), counterpartPresent (whether pamEligibleRoomRate is a non-array object), counterpartRatePlanCode (existing safe public code or null), and counterpartRedemptionKind (same enum). No redemption-string content or positional selected/returned pairing assertion is exported. Existing safe code arrays support cross-reference. No amounts, balances, account data, auth bodies, additional provider fields/queries or booking actions are introduced. Emission retains the existing one-to-nine-room/equal-length guard; the validator accepts legacy evidence without this block and enforces exact fields/types when present. Unverified partial/timeout gating and65KiB limit remain unchanged.

Install the matching Hotels extension and harness together. Protocol11, capabilities, shared worker/helper, quote validation and cache acceptance stay unchanged. Tests cover kind partition, counterpart absence/malformed structure, safe-code filtering, arbitrary extra keys/wrong types, omitted-block compatibility, and no private payload or amount leakage. Run native-price/protocol/flow tests and typecheck/build, then repeat one ordinary live query after activation. A diagnostic result is not reward-price acceptance. Recovery is the previous matched checkout/bundle; preserve connection identity and shared runtime.

Critiques resolved: Claude withdrew the claimed duplicate-selection defect after confirming roomOccupancy is capacity, not an adult-count echo; existing guards remain. The proposed redemptionMatchesOriginal field was dropped to avoid asserting a correspondence during a failed match. The unrelated malformed-increment missing-reason gap remains recorded for the phase where it occurs. The all-four-source goal remains open; local current grant state supersedes stale provider-state commentary in the code-only review.

Linkage-r1 implementation checkpoint: all83focused native-price/price-flow/protocol checks passed; typecheck and Hotels-only build passed. Independent Codex source review found no blocking issue and confirmed pricing acceptance and native queries are unchanged. Hotels0.1.16 was installed with unchanged shared runtime, connection and account binding. Live diagnostic acceptance remains separate from these checks.

Linkage-r1 live checkpoint: a fresh subagent repeated the documented two-room Miami/Brickell November23–26 search with adults2,1 and all three payment methods. The call reused the verified account without human interaction and returned USD1192.66 nonrefundable cash for both rooms/all nights, including USD137.20 taxes and zero returned service charges; other mandatory-fee completeness remains unverified. Refundable capture was rejected because native nonRefundable and isAfterCxlDeadline were both true. Points and mixed remained unverified on room-selection. The returned second-room cash rate had no redemption metadata and no PAM counterpart; the current original-award linkage requirement correctly rejected it. This is positive cash/session acceptance, not mixed/reward acceptance or a need for login. A proposed booking-level mixed-allocation revision remains in planning.

### 3.6-Hilton-mixed-allocation-r7.3 — aligned, implementation pending

**Objective and reason for change.** A requested cash+points payment describes the whole stay, so a native allocation with one Points & Money room and another cash room is valid when explicitly labeled. The prior every-room-positive-points restriction remains correct for pure points but excludes a native mixed product. Hilton's public payment module71905 (`kx`, `KB`) retains a non-redemption row's own cash code with no points index; such a row need not have a PAM counterpart. This is a selection change for an independently validated mixed quote, never acceptance of a failed original pure-points quote.

**Relevant code and sequence.** Update `packages/browser-extension/src/hotel/native-prices.ts`, its result types/validator and focused tests; update `packages/hotel-harness/src/hilton-native-offers.ts`, `hilton-native-search.ts` and their tests. Keep source unchanged until this revision is tracked. Implement, run focused native-price/protocol/flow/harness tests and `npm run check`, build the Hotels-only bundle, review the actual diff, then install matched harness/extension and have a fresh subagent use the ordinary documented tool. Update skill/spec evidence from that result.

**Provenance.** Internally retain at most128 unique safe retail codes from each chosen room's existing award-run `roomQuery.roomOnlyRates` and `hhonorsDiscountRate`. They must have matching top/nested rate codes, same room code, a public name and existing retail/nonconfidential validation. They come from that same room's occupancy, previous selections, cache, dates and `specialRates.hhonors=true`, never a separate cash run. No extra query or fields. Overflow disables mixed preparation as unverified, never truncates or breaks pure-points behavior. Missing/malformed candidate evidence cannot enable a cash fallback but does not break the existing PAM-only route.

**Preparation and pairing.** Preserve original-award/PAM-linked matching. For mixed only, add a cash match for a returned non-PAM row with its exact rate in that original selection's same-query retail set, matching room/nested metadata, strictly zero points, null/missing/empty redemption, positive numeric `amountBeforeTax`, and retail/nonconfidential flags. Do not require that cash row to have a PAM counterpart. Construct every returned row's complete candidate-selection set before assignment. Reject an empty set or candidates with different complete original Selection data, including the sorted cash-code set. Group equivalent selections by this signature; every row must belong to exactly one group and each group's row count must equal selection multiplicity. Pair only inside equivalent groups. This intentionally rejects locally ambiguous cases even if global matching could resolve them; no greedy cross-group or positional assumption. Retain the final ambiguous-selection guard.

For each linked PAM leg, choose the first actual positive-cash/positive-points native increment as before. An accepted non-PAM cash leg uses its independently observed exact code and null index. At least one PAM leg is required. A linked PAM room lacking a qualifying increment remains rejected; cash downgrade for that case is deferred. Malformed increments never become a cash fallback. Submit only one explicit mixed payment query within the existing limits; no balance-based allocation, combinations or retry loop.

**Final acceptance and output.** Carry an internal allocation discriminator. Every room must match the newly selected room/rate tuple and unchanged account, occupancy, currency, add-on, confidentiality, totals, minor-unit reconciliation, fee and cancellation checks. Cash legs must again have zero points, no redemption, retail/nonconfidential flags and positive `amountBeforeTax`; PAM legs require the selected redemption identity and exact expected increment points. Reconcile the sum of per-room points with the aggregate. Do not compare PAM cash fields whose bases are not proven equal. Mixed requires positive aggregate cash and points; pure points still requires redemption in every room.

Every new cash_points quote requires `mixed.roomAllocations`, an array of `points-and-money` or `cash`, with exactly `rooms.length` entries aligned to that order and at least one PAM leg. Export no per-room prices/points. Render the allocation explicitly (for example, one room Points & Money plus one room cash), with one allocation checked and others untested. Preserve all-PAM/one-room behavior. Bump the native cache revision to3 so old captures cannot omit the new guarantee. Install matching harness and Hotels extension; protocol11, capabilities and shared worker/helper stay unchanged.

**Verification.** Cover listed/unlisted/wrong-context cash provenance, mixed-only requests, zero/missing/malformed points/redemption, positive/zero cash, counterfeit metadata/confidential cash, exact final substitution, aggregate mismatch, all-cash rejection, missing increments, interchangeable rooms, ambiguous differing occupancy/candidate sets/original award assertions, safe-code and128-code limit, new mixed schema, one-room/all-PAM compatibility, old-cache invalidation and the one-query budget. Run focused package tests and typecheck/build. A fresh live consumer must retrieve actual dated results through `skills/hotel-search/SKILL.md` and the normal CLI; fixtures are not acceptance. Record unverified results honestly. Successful cash reuse does not prove mixed pricing, automatic password acceptance or long session lifetime.

**Scope, risks and recovery.** No new endpoints/native fields, balance reading/inference, credential changes, booking/cart/hold, certificates or four-source goal reduction. Unknown retail provenance remains unverified. Conservative grouping may reject otherwise usable native selections; this is intentional until distinguishability is proven. Revert to the prior matched checkout/Hotels bundle if needed, preserving device connection, account and shared runtime. Actual live membership of returned cash codes in the independently observed retail set remains unresolved, so this revision promises no availability.

**Alignment.** Codex and Claude explicitly align this revision before implementation. Claude withdrew its counterpart-only recommendation after confirming the native non-PAM branch and withdrew its cash-run-context objection because provenance is from the award run. Both selected conservative equivalence grouping over general matching, deferred the linked-no-increment fallback, and required positive cash per cash leg plus explicit output allocation. No unresolved design blocker; empirical acceptance remains pending.

R7.3 implementation checkpoint:136 focused native-price, price-flow/protocol, offer and service/cache tests passed; typecheck/diff checks passed. Parent inspected and integrated the scoped implementation. Claude reviewed the actual source/test diff against r7.3 and found no blocking issues. Nonblocking notes concern predicate consistency for already-rejected malformed metadata, diagnostic precision and redundant allocation prose; no acceptance guard was relaxed in response. Required allocation schema and cache revision3 are implemented. Build/matched deployment and fresh live mixed/one-room acceptance remain pending.

### r7.3 live acceptance checkpoint

The fresh consumer's ordinary two-room Miami request stopped before pricing with
`CREDENTIAL_ACCESS_DENIED`; it did not verify r7.3 mixed allocations. The earlier
r6 two-room cash result remains valid historical evidence. The next prerequisite
is normal macOS authorization for the existing credential, then the same ordinary
request. Recovery diagnostics now retain the finite entry stage when the helper
fails before returning its own stage (recovery spec r2.1). No new password
acceptance, session lifetime or price coverage is claimed by this result.
