# One-way flight search — G4 / revision R2

Status: jointly agreed; implementation and live acceptance in progress.

## Objective and contract

The flight tool already accepts an omitted `--return`, but Delta and United reject
it. Support one-way cash searches for one adult across Alaska, Delta and United.
An itinerary arriving in Orlando and departing Miami is two independent one-way
searches, not a fabricated round trip. Preserve account-bound session reuse,
Keychain recovery and final human verification inside the ordinary tool call.

One-way queries have `returnDate: null` inside the extension protocol, converted
explicitly from the CLI's omitted return date. Chrome scripting removes null
object properties during injection (reproduced in an isolated browser). Page
functions accept that omission only at this validated boundary and normalize it
back to one-way; external query validators still require an explicit null. Reject outbound selection flags,
return-phase reads, purchase/select actions and return-only filters for one-way
queries before actions. Round-trip queries and selected-return behavior remain.
One-way exact-product fares are per-person, `priceScope: one-way`,
`priceKind: itinerary`, with `coverage: complete` within any stated capture scope.
The existing result type, renderer and cache already admit complete coverage.
Never attach a compatible-return warning or round-trip amount to a one-way fare.
No booking, multi-city cart, new authentication mechanism or response-only pricing.

## Observed website contracts

Anonymous public website research on September 12, 2026 established:

- Delta native form uses `tripType=ONE_WAY`, no returnDate, `Trip Type, One Way`
  and `Flight Date Field, DepartDate Nov 2`. SEA–MCO results have `Edit trip type:
  One Way`, a single travel date, context `One Way`, and exact disclaimer
  `Fares are per passenger, including taxes and fees.` Cell and drawer price labels
  are `One-Way`; no drawer From label. Some summary brands display known cell codes
  such as CMAIN; permit only an exact code matching its known cell identity. Actual
  fares retain drawer names such as Main Classic, never CMAIN as a product/tier.
  Main Basic can be Sold Out while Classic and Extra are available. Overnight
  arrival advisories must preserve the actual arrival date.
- United's native One-way tab generates `tt=1`, `sc=7`, no `r`, and still `tqp=R`.
  The result disclaimer is `Fares are for the entire one-way trip, per person.`
  The date control is a single Date field. Summary cells say From because they
  cover multiple fare products; expanded exact-product groups do not say From.
  Product names/group identities and USD/Money controls match existing parsing.
  A guessed tqp=O was corrected by the site to R and was not adopted.

Choose exact expected labels by trip type; never accept either disclaimer in both
branches. Delta currency observation must correlate exactly one requested leg and
trip index zero for one-way, exactly two for round trips. United's experimental
response candidate/comparison remains round-trip-only; one-way uses the DOM.

## Implementation and verification

Relevant files: browser-extension `delta-dom-search-{protocol,flow,page}.ts`,
`delta-search-{protocol,page}.ts`, `delta-currency-proof.ts`,
`delta-response-segments.ts`, `united-search-{protocol,flow,page}.ts`;
flight-harness `providers/{delta,united}-normalize.ts`, core, cache, sources, CLI;
flight-search skill and corresponding tests.

1. Thread nullable return date through validators, form URLs, DOM query/price
   guards and normalizers. Preserve early hard filtering and final account checks.
2. Test one-way and round-trip query/capture mismatches; refuse return-scoped inputs
   in CLI and direct service. Test both cache directions and filtered coverage.
3. Exercise serialized browser fixtures based on observed labels, wrong trip-type
   refusals, exact product amounts, overnight dates, no fare selection and no
   unnecessary detail/fare expansion. Run packaged ordinary CLI tests for both
   sources, plus existing round-trip regression suites.
4. Gate changed query contracts with Delta13, United11, extension0.6.71; verify old
   capabilities are refused. Build/deploy extension and signed worker together,
   preserving the signed native Keychain helper and all local profiles.
5. Fresh subagent reads the skill and ordinary tools only: flights SEA–MCO then
   MIA–SEA, 7/8 nights from actual Orlando arrival, nonstop, profile lifeng_wei,
   reasonable fresh November dates. Search all three sequentially, report useful
   recommendations, capture freshness, timings and honest source coverage. No
   manual browsing, implementation hints or agent-managed auth loop. A no-match
   result does not prove an airline has no service. Verify a positive live one-way
   result on a separate major-US route for Delta/United if Florida has no nonstops.

Verification commands: `npm run check`, `npm test`, `npm run
build:browser-extension`, `npm run build:credential-worker`; opt-in browser tests
with FLIGHT_BROWSER_TEST=1 and an installed FLIGHT_TEST_CHROME. Mocked fixtures
are regression checks, never live acceptance. No forced refresh is needed for new
queries. Cache key already includes return date/null; preserve account provenance.

## Risks, recovery and boundaries

Preserve credentials, sessions and main checkout. One live airline operation at a
time; close anonymous research tabs before live acceptance. No auth inference from
transport/parser failures. Human verification is the only user-action blocker.
The U90 Delta responsive currency/pagination issue was reopened under the agreed
revision below after it blocked the first live one-way consumer. Do not
claim universal route reliability or automatic password acceptance from session
reuse. Combine ticket amounts only when both currencies are verified and equal.

## Joint planning and decisions

Codex and Claude explicitly aligned on R2 after R1 critique and observed public DOM
research. Critique resolved: explicit null seam, correct one-way scope/kind/warnings,
return-filter refusal (CLI already had it; direct service needs guard), both
capability bumps, exact trip-specific labels, native product names, existing
complete coverage, cache isolation and honest positive live acceptance. R2 serves
as both plan and reference spec. Raw session records remain local scratch.

## Progress

- Implementation complete; live acceptance pending. TypeScript and both builds pass.
- Standard tests: 291 passed, 69 browser opt-in skips. Packaged one-way browser
  checks: 3 passed, covering both sources and wrong-trip/selection refusals.
- Browser injection initially dropped null fields, making valid one-way queries
  look like round trips. The page boundary now handles that observed behavior;
  external validators remain strict.
- Claude reviewed the exact G4 changes against R2: no blocking findings. All five
  existing round-trip browser regressions passed. The matching worker and extension
  0.6.71 are installed; a fresh authenticated capability handshake verified
  activation, with the native Keychain helper unchanged.
- A fresh consumer read the skill and started the actual Florida request. Alaska
  SEA–MCO on November 2 returned live nonstop options in 16.52 seconds. The consumer
  correctly used November 3 arrival for the overnight option when computing nights.
  Delta subsequently completed account recovery, then failed currency validation.
  United verified the account, then failed on a Flexible-only First summary.
  Both parser fixes below are now implemented; return-leg acceptance is outstanding.
  No successful all-source live acceptance is claimed.

## U90 revision R2 — responsive Delta currency controls

Status: Codex and Claude jointly aligned before implementation. This reopens U90
because G4's live Delta one-way search completed account recovery, then refused
currency on 20 loaded rows of 31: its same-query response proved USD for 20 rows,
13 schedules matched, and seven differed only in duration. The current diagnostic
inspected the visible empty placeholder; a hidden selected-USD control is still
unobserved. This change must refuse safely if that control is absent.

Enumerate both known `shopping-price-in-tabs` widgets, including hidden controls.
Keep the diagnostic bounded to widgets and tab/button controls (32 nodes), with
valid ancestor indices, so both widgets remain observable. More than two widgets,
more than one visible widget, contradictory selected values, unknown labels or
malformed selections refuse. Empty/tabless widgets contribute no selection. Each
widget with tabs must have exactly one selected tab; every selected tab must be
exactly `$USD`. Hidden evidence additionally requires the complete known three-tab
family (`$USD`, `Miles`, `Miles + Cash`) and independently validated same-query,
same-phase all-USD response evidence. OW correlation remains exactly one leg and
trip index zero; RT remains exactly two legs.

A valid visible selected-USD control retains its existing authority. A valid hidden
control plus correlated response currency is sufficient for the responsive path:
never compare response schedules/durations on that path. All existing DOM row,
query, price, details, account and action checks remain. Exact full row-set matching
stays unchanged as the fallback when no widget exposes usable selection. No new
clicks, authentication behavior, deadlines or schedule reconciliation.

Change Delta capability to v14 and extension to 0.6.72; United stays v11. Test
38 DOM rows against a 20-row response for OW and RT with a hidden valid control and
empty visible placeholder, plus contradiction, malformed selections, missing proof,
wrong query/phase, and diagnostics covering both controls. Retain strict missing-
widget fallback tests. Review the actual diff, build/install matching worker and
extension without changing the native Keychain helper, then repeat ordinary live
consumer searches. Fixtures are regression evidence, not live acceptance.

Latest live state: Delta account recovery succeeded before its currency refusal.
United likewise reused its verified account, then refused `unsupported-products`
on SEA–MCO. No airline operation remains active; returns have not started. These
are actionable parser defects, not expired-session blockers.

## United fare-column revision R2

Status: Codex and Claude jointly aligned before United source changes. Public
SEA–MCO November 2 one-way results showed a First summary cell whose exact
`aria-describedby` is `MIN-BUSINESS-OR-FIRST-UNRESTRICTED`. Its expanded drawer
contains exactly one `fare-option-label-MIN-BUSINESS-OR-FIRST-UNRESTRICTED` group,
United First Flexible (Fully refundable), with an exact one-way amount. Other
rows have the existing plain First summary code. No fare was selected.

Map only that exact summary code to canonical First, alongside the existing exact
ECONOMY-to-ECO-BASIC alias. Use one helper in summary collection, canonical duplicate
checking, and visible cell lookup. Do not widen to prefixes/regex or canonicalize
product group keys: First Standard and First Flexible remain distinct. Existing
family membership correlates the expanded groups. Only a raw Flexible-only summary
expects the singleton Flexible group; ordinary First still requires both products.
An incomplete ordinary drawer must wait/refuse. Other unknown aliases refuse.

Include the sorted, validated raw summary cabin codes in the opaque row key. These
are enumerated exact codes, not volatile IDs or arbitrary aria token lists. This
makes a plain-to-Flexible-only change fail existing targeted/initial/final row
checks. The round-trip capture algorithm and fare expectations are unchanged;
opaque row identity is stricter for both trip types. No auth, transport, deadline
or filter changes. Test the singleton price/scope, ordinary partial drawer,
canonical duplicate, unknown code, raw-code flip, excluded row with no expansion,
and ordinary CLI empty filtered result; retain round-trip regression coverage.

This supersedes U90's United-v11 deployment boundary: deploy United12, Delta14 and
extension0.6.72 together after code review and verification, preserving the signed
native helper. Live acceptance still requires the ordinary consumer tool calls.

United R3 correction (jointly agreed before candidate changes): the experimental
round-trip response matcher parses the old eight-element row key. It must validate
and reconstruct the new ninth element too: a nonempty, sorted, unique array of at
most five known summary codes. The matcher accepts the four normal codes, ECONOMY
alias and the existing unavailable ECO-PREMIUM-BASIC placeholder. It deliberately
refuses the newly observed Flexible-only First code, allowing the normal DOM
fallback until independent response support is verified. The DOM parser accepts
that code; these are different boundaries. Old eight-element keys and malformed
raw-code arrays refuse under United12. Existing exact schedule, flight-number,
count, cabin, response-completeness and account checks remain. Tests cover normal
response success and old/malformed/Flexible-only refusal. No flow change.

Current verification after U90-R2/United-R3: TypeScript and both builds pass;
291 standard tests pass, 75 browser skips. Six new browser checks pass (one RT
fixture URL expectation corrected), plus six existing RT/response regressions
pass. Strict missing-widget fallback checks pass. Independent code review found
no blockers. Matching extension0.6.72 and worker are being activated; live
acceptance remains pending.

## U91-R2 / U92-R1 — filtered currency coverage and larger United lists

Status: Codex and Claude jointly aligned before implementation. Live extension72
Delta SEA–MCO November4 refused20/28rows with five duration-only differences;
both responsive currency widgets were unmounted. The hidden-control fix therefore
did not apply. United SEA–MCO now passes with zero nonstop matches, and a separate
SEA–LAX request returned USD154 nonstops. United MIA–SEA exposed the50-row limit.
No current failure is an authentication blocker.

U91 separates navigation from pricing. Keep the first observed response page;
do not guess whether subsequent pages are cumulative, merge them, or request APIs.
Inspect subsequent observed flight requests/responses for contradictory query,
phase, cash mode, currency or malformed evidence. Such evidence invalidates the
latched capture. Ignore callbacks after observer removal. On each page guard read
and validate current observer evidence instead of caching proof by phase. An
explicit selected-return transition retains the existing observer reset.

Currency association uses route, departure/arrival dates and local clocks, stops
and flight numbers; duration remains in the separate details signature. With no
usable currency control, every proof identity must occur uniquely in the current
loaded grid before advancing pagination or returning summaries. Full grid count,
indices, zero source filters, query and final unchanged-summary checks remain.
This navigation proof does not price uncovered rows. Every targeted fare and every
retained final row must also be uniquely covered by the all-USD response proof.
An uncovered retained row fails rather than being silently dropped. A visible
selected-$USD control retains its existing authority; contradictory or malformed
controls always refuse. A verified complete hidden control retains U90 behavior.

Apply hard filters before response detail matching. Match each retained row by the
full signature including duration and validate local segments, connections and
normalization. Extra discarded response rows do not invalidate a matched row.
Missing or conflicting retained details use the existing DOM fallback without
returning conflicting or invented segments. No new selection, login, timing or
browser mechanism. Broad searches retaining rows outside the first proof page may
still refuse currency; collecting additional pages is deferred until evidenced.

U92 raises United's ordinary DOM summary/capture limit from50 to250, preserving
complete counts, uniqueness, final verification and early filters. The experimental
RT response observer remains bounded at50 and falls back to DOM. Update only
DOM-derived comparison diagnostic limits (domRows/skippedFareRows250,
comparedFares2250); response-derived limits remain50. Verify maximum structured
result encoding under the existing1,000,000-byte account transport limit.

Implement and test Delta15, United13, extension0.6.73 together. Regression cases:
20-response/28-DOM, discarded duration differences, first-page retained row succeeds
without details expansion; uncovered retained row refuses; later currency/mode/
query conflicts invalidate proof; removal ignores late callbacks; subset details
retain strict conflicts/time validation. Test United51/250 rows,251 refusal, one
retained row expands only its details/fares, and no matches returns an honest empty
result. Cover OW and RT, run type checks/builds, relevant existing regressions, and
independent diff review. Preserve the signed native Keychain helper on deployment.
Then repeat ordinary live consumer requests, followed by a fresh consumer task
through the skill. Fixture success does not establish live acceptance.

Critique resolved: latest-page retention was an unverified cumulative-response
assumption, and full-grid currency coverage needlessly included discarded rows.
The agreed boundary proves every quoted fare while keeping full summary checks.
United's capacity change remains finite and does not enlarge raw network captures.

U92 byte verification found a maximal250-option payload with long Unicode operator
names can exceed1MB (measured1,032,585bytes). Preserve the transport limit and add a
900,000-byte capture guard, leaving bounded envelope headroom. Oversized captures
return results-limit instead of truncation or a broken connection. This is an
implementation constraint of the agreed250-row bound, not a transport expansion.

### U91-R3 selected-return transition

Codex and Claude jointly aligned before this correction. The existing observer
reset must precede outbound selection so it can capture the return response. Carry
freshly validated outbound currency evidence across that reset only for the exact
selected outbound's select action (including the existing Basic acknowledgement
and one subsequent selection). Use it only while the newly armed observer is
watching; a new capture/error takes precedence. Do not carry it into state, fare,
detail or return reads. Keep current query/row/product checks and existing action
counts/deadlines. Test a selected-return request with unmounted controls in both
phases and refusal of invalid return evidence.

The United byte guard uses UTF-8. In addition to the900k capture bound, check the
complete successful envelope against990k before sending/accepting it. This enforces
metadata headroom without assuming a100k envelope size or raising the1MB host cap.

U91/U92 verification:293 standard tests pass,83 browser skips; targeted byte and
capability checks pass. New coverage/observer/large-list browser checks pass,
including selected-return USD success and CAD refusal. All six existing RT and
response regressions pass (the old51-row refusal fixture was updated to251).
Independent Claude diff review returned PASS with no blockers. Codex verified its
four confirmation items directly:250-option cap, emit-side byte refusals, comparison
limits and both capability/old-version assertions. The full-envelope guard also
refuses cyclic/BigInt values safely; targeted tests pass. Matching worker and
extension73 are installed; a fresh authenticated connection verified Delta15 and
United13, with the native Keychain helper unchanged.

Fresh consumer acceptance on November 6 has begun through the skill and ordinary
tools. Alaska returned three live nonstop SEA–MCO flights in 16.76 seconds. The
consumer correctly derived November 13/14 returns for November 6 arrivals and
November 14/15 for the overnight flight arriving November 7. Delta subsequently
emitted its actual human verification readiness message and remains pending in
that original request. No other airline operation is running. Live Delta/UAMiami
acceptance and the final combined recommendations remain unproven.

## U93-R2 — preserve exact airports in nearby-airport grids

Status: Codex and Claude jointly aligned before implementation. The user has
explicitly deferred Delta and requested Alaska/United results. Delta's pending
verification has expired; no Delta retry is part of this acceptance run.

Public United MIA–SEA one-way results show the requested MIA/SEA inputs and an
explicit nearby-airport notice, while rows include both MIA–SEA and FLL–SEA.
After the larger-list fix, the all-rows route assertion rejects this valid grid.
Keep all global query, dates, passengers, currency, complete counts, row structure,
uniqueness and final unchanged-grid checks. Permit differing row airports only
with exactly one visible `h2[id^="alert-header-"]` matching the observed anchored
nearby-airport sentence; its city portion must be nonempty, bounded and free of
control characters. This notice permits filtering, never substituting airports.

Preserve each row's actual airports and key. Skip off-route rows at the beginning
of the flow's per-row loop, before details, fares or selected-outbound processing,
using the reversed route in the return phase. Targeted page actions also reject
an off-route row. The experimental response matcher must explicitly require the
requested phase route: its prior internal row/response consistency did not prove
that route. A mixed response therefore uses the existing DOM fallback.

An all-foreign grid with a verified notice and full count produces an empty
capture. Permit zero capture options even without optional capture filters, since
exact airports are already an implicit hard filter in every query. Do not invent
filter metadata. Site loading, missing counts and malformed rows remain failures.
Cache remains keyed to the exact requested airports. No authentication, timing,
transport, booking, or extra browser mechanism changes.

Test mixed and all-foreign grids, hidden/absent/malformed/duplicate notices,
unchanged global query refusal, direct off-route action refusal, return-phase and
selected-outbound behavior, changed discarded rows, and a mixed response candidate.
Run the ordinary packaged CLI and existing United one-way/round-trip/large-list
regressions, type checking and independent diff review. Deploy United14 with
extension0.6.74, leaving Delta15 and the native Keychain helper unchanged. A fresh
consumer must use the skill and ordinary Alaska/United tools for the Florida task,
with proper results from every United request and honest five recommendations.
Normal cache use is permitted. Delta live acceptance remains deferred.

Critique resolved: the response candidate previously checked internal consistency
but could still match a nearby-airport row. An explicit requested-route predicate
is mandatory in both the candidate and DOM paths. No source was changed during
joint planning; this section extends the existing reference spec.

U93-R2 verification: type checking and both builds pass; 293 standard tests pass
with 86 opt-in skips. Eight browser tests pass, covering the new airport behavior
and existing United round-trip/large-list flows. The old test rejecting every empty
capture was updated to the agreed implicit-airport-filter behavior; unexpected
private fields remain rejected. Independent review returned PASS with no blockers.
The matching worker is installed with the native Keychain helper unchanged;
extension74 activation and fresh ordinary-tool acceptance are the remaining gates.

## U94-R1 — distinguish connecting flight summaries

Status: Codex and Claude explicitly aligned before implementation. U93/ext74 was
activated successfully, but the fresh ordinary United MIA–SEA November13 request
then failed with `results-duplicate-rows`. No authentication failure occurred.
Public DOM inspection confirmed52 rows, including distinct two-stop itineraries
with identical airports, times, total duration and fare columns. ORD/DEN layovers
were85/57 versus61/81 minutes; another IAH/DEN pair was199/68 versus90/177.
Their summary flight number is absent, so the previous key collides.

Extend the key with an ordered `[airport, minutes][]` tenth item only when the
observed stop-summary section is present. Nonstop and absent-section keys retain
exactly nine items, preserving the response candidate contract. When present,
require exactly one section,1–3 stops, airport and duration counts equal to stops,
uppercase three-letter airports and positive parsed minutes. Malformed sections
fail. Preserve duplicate refusal if the complete keys still collide. Never use
row indexes, mutable IDs, or extra detail requests to invent uniqueness.

Keep global query/count/currency checks, exact-airport filtering, final unchanged
keys, targeted re-resolution and early nonstop filtering. Connecting rows with
longer keys use the existing response-candidate DOM fallback; no candidate change
is needed. No authentication, timeout, transport, pricing or Delta changes.
A mandatory section was rejected because existing absent-section layouts remain
supported; ambiguity still fails safely. This is an optional identity enhancement,
not a promise to identify every possible connecting itinerary.

Verify direct parsing of the observed collision, identical-key refusal, absent and
malformed sections, changed/reordered connections, correct targeted resolution,
unchanged nine-item nonstop keys and mixed candidate fallback. Ordinary packaged
one-way and round-trip tests must retain the nonstop while opening no connecting
panels, preserve cache behavior, selected returns and changed-grid refusal. Run
United regressions and type checking, inspect the actual diff independently, then
deploy UA15/ext0.6.75 (Delta15 and signed Keychain helper unchanged). A fresh
Alaska/United consumer must finish the Florida task through ordinary tools.
Delta is explicitly deferred. Live success remains the acceptance gate.

U94 verification:293 standard tests pass,89 opt-in skips. The five existing
nearby-airport and ordinary United browser regressions pass; all three new identity/ordinary-flow browser
checks pass after correcting the fixture's connecting details from one segment to
three. The selected-outbound control path already reads exact-route identities
before selecting a flight; this behavior is unchanged. No connecting fare panels
open there. Initial one-way/round-trip and selected-return result filtering skip
connecting details and fares. The initial test incorrectly expected control reads
to be skipped and had invalid detail structure; no production change was needed.
Independent review returned PASS for the actual production diff. Deployment and
the fresh consumer remain pending; fixtures are not live acceptance.

The large-results test filename was omitted in the initial U94 browser command;
that suite is being run explicitly before deployment.

U94 final verification: the correct large-results suite passed all three tests;
11 browser regressions passed in aggregate. Extension0.6.75/United15 is installed
and its fresh authenticated connection verified, with the signed Keychain helper
unchanged. A fresh consumer completed SEA–MCO November6 and MIA–SEA November13,
14 and15 for Alaska and United. United returned zero nonstop matches; Alaska
returned five useful pairs. United November14 needed one parent-directed retry
after an outbound state injection failure; this recovery gap is addressed below.
Delta is skipped by the user's latest scope. All consumer processes have ended.

## U95-R1 — retry a transient United state read inside the tool

Codex and Claude explicitly align on U95-R1 before source changes. The live
November14 request failed with page-unrecognized plus validated execution
outbound-state-run/injection-failed; one identical ordinary retry succeeded.
The read-only injection boundary failed before selecting flights. Real parser
rejections must remain terminal and must never initiate credential recovery.

In the United search adapter only, map page-unrecognized to NETWORK_ERROR exactly
when validUnitedExecution accepts the metadata and stage is outbound-state-run
and cause is injection-failed. Keep the diagnostic emission before error mapping.
Reuse the existing single shared transient retry, after owned transport/lock
cleanup, with the same query, profile and capture filters. Add no timers, retry
budget, login attempt, capability or extension version change. Other stages,
causes, malformed metadata and actual parser errors keep existing behavior.
Repeated failure stays terminal after two attempts; this does not establish that
the browser's injection timeout is universally sufficient.

Verify ordinary CLI/core/adapter/recovery composition with a synthetic transport:
transient then success, repeated failure, terminal parser and other-stage/cause/
invalid-metadata failures. Assert identical inputs, cleanup before retry and zero
login attempts. Run type checking and relevant recovery regressions; review the
actual diff independently. Then give a fresh subagent the Florida task and skill,
normal cache permitted, with no parent retry directions. Existing live captures
and the original failure remain evidence; cached acceptance is labeled as cached.

U95 verification: type checking passes; all14 relevant ordinary-tool and shared
recovery tests pass. Independent review of the actual adapter diff and new tests
returned PASS with no blocking findings. The extension/worker are unchanged; no
device deployment is needed for this CLI-only change. A fresh Alaska/United
consumer is now running the documented task with normal cache and no parent
retry instruction. The previous live run and initial failure remain recorded.

Final scoped acceptance: the fresh consumer completed all eight Alaska/United
ordinary one-way searches, with exit0 on every request and no parent-directed
retry, auth preflight, manual browsing or human fallback. Normal cache returned
September12 captures in1.30–1.42 seconds per search; this verifies ordinary
consumer usability and does not re-prove live authentication or the transient
retry against the website. Prior live United returns succeeded in41.8,43.5 and
53.6 seconds. Alaska provides five compatible nonstop pairs; United has zero
captured nonstop matches for the checked routes/dates. Alaska currency remains
unverified, so individual fares are labeled and combined totals are withheld.
Delta remains explicitly deferred under the user's revised scope.

## U96-R1 — PR review follow-up

PR #4: https://github.com/ZeratuuLL/personal-assistant/pull/4. Claude Code
independently reviewed head6999ee9856f3f74604b39f1b814967b92ce029c5 against
G3 and G4/R2 throughU95-R1; verdict approve, no blocking findings. Review
spot-checked rather than exhaustively reviewed the later currency/connection
parsers and did not rerun opt-in/live browser tests.

F1: the emitter allows a900000-byte United capture and a result below990000
UTF-8 bytes, while the host rejects search frames over800000 UTF-16 code units.
Align the receiver with its existing1000000-byte WebSocket maximum, including
its outer envelope; use UTF-8 byte counts consistently. Keep the smaller8192-byte
limit for authentication/control messages and every result schema/account/scope
check. Add an actual loopback transport regression for a valid large capture
with escaped opaque keys above the old receive limit, and for oversized frames.

F2: exhausted recovery may mean wrong identity or further verification, so the
message must say the account session remained unverified rather than asserting
sign-out. Behavior and retry limits do not change.

Acceptance: type check, focused real-WebSocket/recovery/protocol regressions,
standard suite, then the same independent reviewer examines the new commit.
Existing live consumer evidence remains; these narrow transport/message fixes
do not establish new airline/session acceptance. No changes to credential ACLs,
Chrome profiles, Firefox experiments, search parsing or authentication actions.
Review disposition and final head will be recorded after verification.

U96 verification: the real loopback large-result regression failed before the
fix and passes afterward. Oversized frames and wrong-profile results still fail.
Type checking and32focused tests pass; the standard suite has299passes,89opt-in
skips and zero failures. F1/F2 are addressed; focused independent re-review of
the resulting commit is pending and will be recorded on PR #4. No new live
authentication or route acceptance is claimed from these transport tests.
