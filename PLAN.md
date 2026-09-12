# Flight implementation checkpoint — September 12, 2026

Current one-way requirements, implementation and acceptance are recorded in
[the one-way flight spec](docs/plans/one-way-flight-search.md). Alaska and United
completed the latest Florida consumer task; Delta follow-up was deferred by the
user. All three retain round-trip support. Main/standard economy is the default
skill choice, with Saver/basic excluded.

The latest October comparison completed 22 live Alaska searches in 10.7–17.5
seconds each. United found a signed-out/password page and entered credential
recovery, then timed out in human fallback without a recorded password form action.
No request remains pending. This does not establish a provider session lifetime.
Separate Chrome session storage per profile is the next investigation, not an
implemented feature.

## Earlier goal — G3: one consumer, three airlines, five recommendations

The current completion criteria and live evidence are in
[authentication-design.md](docs/authentication-design.md), section G3. Use a fresh
subagent with the documented skill and ordinary tools on an uncached week/city.
G3 passed on September 12: the same fresh consumer returned five actual selected-
return itineraries across Alaska, Delta and United for November 16–19 SEA–LAX.
Every successful search fetched live data. United completed human verification in
an explicitly requested retry, then reused that session for selected returns.
No request remains pending. See the G3 evidence and limitations in the spec.
The separate October Delta currency/pagination failure led to later U90/U91
changes, now implemented and deployed; their latest live acceptance was deferred.
See the one-way spec for the current evidence.

The implementation checkpoints below are historical; their statements about no
pending login apply only to the dated attempt they describe.

## Implementation scope — United, Delta and shared flight-tool restructuring

Implement and verify United and Delta flight search while restructuring the shared
tooling so one explicit source/profile request owns authentication, credential
recovery, account verification and information retrieval. Return concise plain-text
results or actionable terminal login/setup errors. Keep routine operations in the
background and retain Alaska as a working regression baseline.

Completion requires a reusable extension package independent of account aliases,
source/profile-bound local credentials and sessions, a consolidated secure setup
flow, deterministic runtime recovery with bounded retries, provider-specific search
and pricing semantics, and fresh-subagent end-to-end acceptance through the ordinary
public tools. Subagents are testers, never the runtime login mechanism. Verify actual
credential recovery and account switching without cross-account results. Supporting
only United, only Delta, only probes, or only a successful saved-session Alaska
search does not complete this goal. See the S2 contract in
[authentication-design.md](docs/authentication-design.md).

## Latest verification — United login and fresh early-filter search

The user returned to the device on September 9 and requested login prompts.
The ordinary United login for lifeng_wei reached verification, completed, reopened
United and verified the account again, exit 0. There is no pending login flow or
unanswered United availability requirement from that attempt. Its safe outcome
contains verification/account evidence, not proof of password submission.

A fresh subagent then made one ordinary forced-refresh United search: SEA–SFO,
November 9–11, one adult, nonstop, departure strictly after 17:00. It returned
three matching initial candidates in 30.889 seconds, exit 0, without another
human prompt: UA1334 from USD137, UA677 from USD147 and UA5402 from USD279 per
person round trip. No auth preflight, manual browser work or external retry.
This passes current live initial-search acceptance with early filters; one sample
does not prove the exact speedup or long-term session persistence. Current Delta
query-validation reliability and speed remain unresolved. No further manual login
is currently known to be required; let ordinary future requests detect new needs.

## Current work — default early filtering for Delta

D37-R1 is implemented, reviewed and installed as extension 0.6.60. Delta now uses
United's shared hard-filter predicates and scoped cache before secondary reads.
Typecheck, builds, 254 standard tests and four browser cases pass. Controlled
comparison preserves eligible choices with 1 detail/1 fare open versus 3/9.

A fresh subagent's one ordinary forced-refresh Delta request returned two matching
initial options in 205.857 seconds without human help. The existing safe outcome
confirms automatic credential recovery during that request, taking about 40.5
seconds. This is live retrieval evidence, not a speedup over the historical 120s.
The same consumer's identical follow-up failed in 68.522 seconds with
UNEXPECTED_RESPONSE / delta-dom-search-query-mismatch and returned no options.
The current diagnostic does not identify which query assertion failed. No retry,
manual browser workaround, parser relaxation or stale-cache fallback was used.
Early-filter implementation is verified; repeat reliability and live speed remain
open. See D37-R1 in the existing authentication spec for evidence and boundaries.

## Account availability clarification

The user confirmed on September 9 that no second account is available for now.
Live same-source account-switching acceptance is deferred; fixture coverage remains
separate evidence and is not a live pass. Continue the available single-profile
work with lifeng_wei. Revisit live switching when another account becomes available.
United login completion is now verified in the latest checkpoint above.

## Earlier verification — Alaska regression and United login blocker

A fresh subagent made one ordinary forced-refresh Alaska search for SEA–SFO,
November 9–11, one adult, nonstop and departing after 17:00. It returned three
matching options in 27.83 seconds, exit 0, without human login. This confirms the
current shared-tool regression; it does not prove password submission. Currency
remains explicitly unverified. Public search code contains USD formatting and a
currency-converter disclosure, but that is not per-request currency evidence.

The installed United auth check again reported a signed-out password page on
September 9. No credentials were submitted by this diagnostic. The two preceding
ordinary searches had already timed out awaiting human completion at that stage;
there was no active login flow, and availability was then unanswered. This blocker
is superseded by the successful login and fresh search above.
Only the lifeng_wei alias is configured for each source, so real same-source
account switching cannot yet be tested with a second account. Do not create a
second identity, reset a working session or repeat the same long human wait to
manufacture acceptance. United live early-filter latency was still unverified at that checkpoint.

## Latest checkpoint — early filters, live Delta capture and filter repair

United early hard time/stops/duration/cabin filtering (U72-R1a) is implemented,
reviewed and installed. Packaged comparisons preserve eligible choices with fewer
panel reads; the later fresh consumer result above now verifies current login and
initial live search in about 31 seconds. A controlled speed comparison is separate.

D36-R1a added bounded fare-panel diagnostics and activated extension0.6.59 while
preserving the native Keychain helper. The next fresh ordinary Delta capture
completed in119.886seconds without human login. The loader failure did not recur;
this does not show the diagnostic repaired retrieval or establish a live failure
signature. Initial zero matches exposed a separate operating-airline filter bug.

F1-R1 now rejects unsupported operating-airline restrictions on Delta/United before
profile/cache/browser work, instead of dropping every flight. Other filters and
Alaska behavior remain unchanged. Typecheck and250standard tests pass (54optional
browser skips); relevant D36 browser regressions and skill validation pass. Claude
actual-code reviews passed. Both ordinary unsupported-filter calls returned49.
A fresh subagent's normal cached Delta request returned two matching real options
in1.363seconds. This proves local filter usability/cache behavior, not new live
browser or password acceptance. Fresh live search latency remains about120seconds.

At that earlier checkpoint no process was waiting and United availability remained
unconfirmed. The latest login and fresh search above supersede that condition.
The broader goal remains open: Delta reliability/speed, controlled performance and
credential recovery/account-switching gates, and remaining Alaska verification.
The next Delta fare-panel investigation needs an actual recurrence; no new browser
mechanism or timeout relaxation is justified by the latest successful capture.

## Previous checkpoint — shared setup and Delta retrieval evidence

S3-R1b extends the existing consolidated setup command to Alaska, Delta and United.
It checks local prerequisites, enrolls only missing credentials, uses the existing
adapter login flow and validates the saved account proof after live verification.
Reporting distinguishes reuse, credential attempts and human handoff. No new UI,
login mechanism or native helper update. Both providers aligned before code.

Typecheck and both builds pass;245 standard tests pass (54 optional skips). The
packaged Delta ordinary setup browser regression passes; skill validation passes.
Claude actual-code review passed without required fixes. Fresh consumer Delta
setup passed on its first ordinary call in41.19seconds: credentials stored, session
authenticated, account verified, existing session reused, no human action. This
setup call did not exercise password submission or acceptance. United setup live
acceptance and broader retrieval/performance/account-switching gates remain open.

The latest separate fresh Delta search recovered login automatically, verified
the account after reopening and resumed search, then returned FARE_DATA_UNAVAILABLE
for a persistently loading fare panel after202seconds. No flights or human step.
The parser already ignores hidden loaders, so that hypothesis did not explain it.
United live testing still awaits the pending availability answer; no login
operation is currently waiting for the user.

## Previous checkpoint — early hard filters and scoped cache

U72-R1a is implemented in source: United applies existing hard time/stops/duration
constraints before details, limits fare groups by cabin, and skips return loading
when the selected outbound fails a hard leg constraint. Full result-list and final
account checks remain. Cache v5 keeps broad and narrowed captures separately and
reuses only a covering snapshot; no new user-facing switches. Other sources still
capture their full results.

Typecheck and both builds pass;239standard tests pass (54optional skips). The
packaged ordinary-tool browser tests pass, including identical full/local versus
early-filtered choices, fewer panels, return selection, empty results, scope-safe
cache, excluded-row changes and wrong-account withholding. The dormant U71 path
also passed its browser regression. Claude actual-code review passed without
required fixes. Worker/extension0.6.58 is installed and reconnected with the new
capability; the native Keychain helper is unchanged. Activation sent no website
commands. These are synthetic regressions, not live E2E or latency acceptance.
A current ordinary auth diagnostic on0.6.58 finished in22seconds and reported
signed out at the password page. It submitted no credentials and opened no human
flow. A fresh availability question is pending before another ordinary live test;
the previous two search attempts timed out waiting at this stage.

## Previous checkpoint — faster reader tested in source; live comparison pending

Worker/extension0.6.57 (U70-R1) is installed and its new authenticated connection
verified. Native Keychain helper unchanged; activation sent no website commands.
The build-pinned shadow candidate can now finish past unknown stream events,
retains finite unsupported-data reasons, and compares normalized details/prices
against independent DOM capture. Required fare coverage prevents vacuous price
matches. Public results/cache still use the DOM; no speed improvement is claimed.

Typecheck, both builds,226standard tests (53optional skips),16focused candidate
cases, both final packaged-browser cases and Claude's full/final-delta reviews pass.
The browser tests include pinned/unpinned streams, response price mismatches with
unchanged public fares, filters/cache, selection and account boundaries.

The latest fresh ordinary consumer used runtime0.6.56. It offered human login,
then ended LOGIN_INCOMPLETE after16m16s including the human allowance. Last observed
state: password, username absent, submit ready, one required field invalid, no
provider error. No password submission or flights were recorded. Do not infer a
rejected password or a specific remembered-page variant from this evidence.
The generic progress line was misleading and now only says the request is running.

No live request is active. The user has not confirmed whether login was completed
or the page appeared; a concise question is pending. Do not reopen blindly. On a
fresh availability/completion response, prioritize the ordinary tool and actual
human page handling. Live response/DOM parity, automatic recovery, multi-account
acceptance and speed improvement remain incomplete. Main unchanged; no commit/push.

The U71-R1a response-based capture path is implemented, built and reviewed in
source with a private false-default policy. Shared validation, non-destructive
snapshots, exact DOM key/cabin matching and whole-phase fallback pass regression.
An unfinished sibling-response guard was reproduced before its fix and verified
afterward; it prevents finalization from accepting potentially superseded fares.

Final typecheck and both builds pass;230standard tests pass (54optional skips).
The ordinary packaged browser regression and internal response-reader fixture
passed together; the internal fixture passed again after the final guard. It
returns identical initial/selected-return options while skipping all per-row
panels, retaining one native outbound selection and final account verification.
Claude's actual-code and final-guard reviews pass. These are synthetic regression
results, not live parity, speed or fresh public-consumer acceptance. U71 is not
installed or activated; installed U70.57 remains unchanged. All checks/reviewers
are terminal. Next live step still depends on the pending login response. See the
existing authentication design spec; exact sessions and process handles are local.

## Prior checkpoint — United login verified; unsuccessful speed experiment removed

User-requested ordinary United manual login completed with expected-account
verification before and after reopening. Subsequent fresh ordinary selected-return
searches reused the session with no human help. Latest U64-R1 trial passed in
119.992s: UA2279 November11 SFO16:17 to SEA18:33, Economy Basic183USD/person full
roundtrip with UA677 Basic. Earlier157 was an older live fare. Nothing is waiting
on the user; every CLI/reviewer/subagent process from this increment is terminal.

U64-R1 reduced measured readiness30.225s to2.253s, but execution/poll costs rose;
browser remained101.606s versus100.128s. Overall130-to120s tracks connection variance
(27.189-to17.014s). No runtime speedup demonstrated. Codex and Claude agreed to
remove this extra readiness path rather than maintain an unsuccessful optimization.
Exact pre-U64 AccountTab/search-flow restored;201standard tests47skip, check/build
and exact file comparison passed. Worker/extension0.6.48 installed; authenticated
connection and unchanged native Keychain helper verified. Runtime is the previously
live-verified U62 implementation; no new live search after this exact restoration.
Main unchanged; no commit/push. Broader goal remains incomplete.

U63 public-code research identified newline-delimited streamed events (including
array/items envelopes) and cash prices summed across Fare/Fee/APDDIFF/Tax. Offline
reconciliation now confirms the historical initial fixture contains13rows with all
seven fare families per row; each price is a single Fare entry. The derived first
Basic amount137 differs from amountBySlice69. This fixture cannot prove current
full-trip scope, multiple cash components, selected-return parity or wire framing.
This evidence motivated U65-R2 above. Response-derived public pricing remains
unimplemented; do not repeat broad login or DOM micro-optimization experiments
without new evidence. See U63/U64/U65 in the spec.

## Prior checkpoint — United and Delta live return searches pass (September 8)

The user's Alaska login is complete. A30 repaired binding through the tool's
explicit human-completion path; A32 corrected provisional price sorting when
currency is unverified. Fresh ordinary live searches reused that session in
14 and 13.6 seconds. No new Alaska login is required.

United U50/U52 now use the verified protected MyUnited account summary in normal
flows, retaining exact account checks and native sign-out before profile changes.
A fresh consumer's single ordinary refreshed search returned correctly priced
outbound candidates in 138 seconds with no human prompt. Live initial retrieval
passes; that run did not establish automatic password submission.

Delta's live Keychain recovery and later session reuse were already verified.
D44 fixed airport selection, D49 waits for genuinely loading fare panels, D51
observes late account restoration, and D53 records finite readiness failure causes.
The next fresh ordinary live search passed in 107 seconds without human help,
returning correctly priced outbound candidates. The previous loading timeout did
not recur, so its cause remains unproven and no readiness deadline was increased.

Installed extension and signed worker: 0.6.45; native Keychain helper unchanged.
U54 measured United's successful initial request at 109 seconds, with 85 seconds
in outbound capture and about six seconds each for account checks and navigation.
U55/D56 skip discarded fares for nonmatching outbounds in selected-return mode;
all flight identification, returned coverage and account checks remain intact.

D57 closed Delta's form-preparation boundary with one final fully revalidated first
submission. A fresh ordinary live Delta return request then passed in 107.273 seconds
without human help: DL3707 at 17:53, Main Basic $157/person round trip, among three
matching options. Initial and selected-return retrieval are now live-verified.

Before U61, United selected-return tests failed. The original timeout was followed by
a 28-second unrecognized-page failure; U58's next fresh call failed at 49 seconds
while reading initial outbound rows, before selection. U58 preserves fixed execution
stage/cause; U59 adds four finite loading-condition tags so the next ordinary call
can distinguish a loading indicator, absent/duplicate count or missing rows.
These diagnostics preserve parsing, timeouts, public error codes and auth behavior.
U59's next call finished both captures but hit the total deadline at final account
verification. U60 now retains completed phase timings and four aggregate cost
counters on failure. Its live call failed at return-state-ready/probe-timeout after
80 seconds overall; page-call cost was 13.8 seconds readiness, 21 execution and
17 explicit waits. This does not prove a single performance cause.

U61 fixes a demonstrated premature readiness failure: a 2.5-second stalled read-only
probe closed the tab before its 20-second allowance could be used. It now retries
only that probe, rechecking metadata/origin within the existing deadline. Late
results cannot retarget actions. Local reproduction changed from failure at 2.5s
to success at 2.6s; no credential/action replay or global timeout increase. The
37 focused tests, packaged United search and shared account-switching fixture,
196 standard tests (43 optional skips), and Claude code review pass. The old shared
fixture's rejected-credential expectation was corrected to the already implemented
human fallback/cancellation behavior; runtime login behavior was not changed.
Activation passed. A fresh subagent's single ordinary live return request then passed
in 115.966 seconds, with no human prompt: UA2279, SFO November 11 at 16:17 to SEA 18:33,
Economy Basic $157 USD/person for the full round trip with UA677 selected outbound.
Only one choice matched the local 16:00–18:00 window. The safe successful diagnostic
confirms final account verification completed. Browser operation 99.3s: initial
account 5.4s, navigation 2.2s, outbound capture 29.5s, selection/return capture 57.2s,
final account 5.0s; connection 14.2s. Readiness 22.7s, execution 37.3s and explicit waits
26.7s are mixed costs, not proof of a single bottleneck. Live initial and return
retrieval now pass for both extension airlines. No live process or human action
is pending. This does not prove arbitrary-query reliability or live multi-account
switching; the broader goal is not marked complete.

Outdated blanket verification-pending messages are corrected; Delta's whole-trip
experience warning is now included with initial candidates as well as returns.

Remaining: performance/reliability improvements and live multi-account switching. A/B/A switching, wrong-account refusal, recovery
and human continuation have packaged fixture coverage; it is not live acceptance.
The broader goal is incomplete. No human action is pending. Main is unchanged;
no commit/push. Exact sessions, process handles and raw results are in local scratch.

## Prior checkpoint — live tests disprove a purely human blocker

September 8: user explicitly requested testing the complete automatic path while
away. That supersedes the earlier test pause; do not infer missing authorization
from those historical notes. The same ordinary request was approved after this
latest instruction was supplied to automatic approval review.

Delta's forced-refresh SEA–SFO November 9–11 request used Keychain, performed the
password-form action, verified the expected account, independently reopened and
verified it, then resumed search without human help. It failed afterward with
fare-unrecognized (147.94 seconds overall). A diagnostic-only update split that
broad error into six fixed tags without weakening validation or adding retries.
A second ordinary request reused the saved session with no credential recovery,
then failed at delta-dom-search-fare-currency (45.17 seconds). Immediate session
reuse and actual automatic recovery are observed; long-term durability is not.
The current Delta blocker is the currency DOM contract/readiness check, not login.

United's ordinary request used the credential-recovery path and reported human
login/verification readiness after about 23 seconds. The waiting attempt was
canceled because the user is away; no pending human tab/process remains. Its log
preserves the handoff but loses the triggering verification/error distinction on
cancellation. Do not claim confirmed MFA or completed password acceptance from
that event. A separate credential-free diagnosis found a ready identifier form.

Extension and worker 0.6.12 are installed/active, with an unchanged native helper.
Typecheck, all six diagnostic DOM cases and the standard suite (149 pass, 35 skips)
passed. The diagnostic change was aligned with Claude 108 before edits. Main stays
unchanged; no commit/push. The overall goal remains incomplete.

Next: observe Delta's precise currency widget shape/readiness through a bounded,
nonvisual diagnostic, then fix and test the actual discrepancy. Do not guess a new
currency, relax the USD requirement, or ask for another Delta login. United needs
preserved handoff-cause evidence before assuming the final blocker is only MFA;
avoid repeating code requests without that diagnostic improvement. The existing
account flow, profile storage and native helper do not need another redesign.

## Prior checkpoint — Delta and United experimental search installed

D16-R1a enables ordinary Delta search alongside United (D15): one-adult cash round
trips, all-row capture before local filters, exact native products, named-outbound
return choices, minute windows, provider durations and account-bound cache reuse.
Both use the existing owned background tab, before/after account verification and
shared automatic recovery/final human continuation. Unsupported scope fails before
profile/cache/auth access. Existing Alaska tests and United's time regressions remain green.

Delta reads the observed DOM contract rather than the dormant response-capture
prototype: explicit result count and zero filters, all known experience panels,
Sold Out status and connecting/overnight dates. Initial amounts are starting USD
round-trip totals per passenger including taxes/fees; returns are full trip totals.
Its required warning explains that a different return experience may change the
outbound experience and price. The selected outbound fare is not a guaranteed final
trip product. Both sources' live authenticated acceptance remains unverified.

Final typecheck passed. Standard tests: 149 passed, 35 optional skips, zero failed.
United's fresh synthetic consumer passed both tests (72.14 seconds). Delta's fresh
consumer passed first and after public-registry promotion; final run passed both
in 90.576 seconds, recommending complete Basic/Classic trips and explaining the
explicit two-minute cached snapshot. These prices are synthetic, not live quotes.
Anonymous production DOM reads separately verified Delta's 14 outbound/19 return
rows, Main/First panels and connection/date contracts. Claude 105 aligned the spec;
106 and 107 passed scoped implementation and promotion reviews.

Worker and extension 0.6.11 are installed and active. Activation observed the old
connection close and a fresh authenticated capability handshake, zero website
commands. The native Keychain helper bundle is unchanged. No live login/code
requests while the user is away; six credentials remain enrolled. Main unchanged;
no commit or push. Agent-opened anonymous research tabs are closed.

Remaining acceptance: live bound-account session reuse, actual Keychain credential
recovery, correct-account switching and a complete authenticated search for both
Delta and United, with genuine human verification only when required. Prior Delta
login/check success followed by LOGIN_INCOMPLETE is not reliable-reuse acceptance.
Do not mark the overall goal complete or claim synthetic browser tests prove live
authentication. No more speculative browser mechanisms are required by this result.

Coverage/performance boundaries are in the existing authentication spec: unknown
products, unrecognized cabin-column layouts or incomplete reads refuse all results;
the 120-second search deadline may stop large captures rather than return partial
flights. Live latency at that bound remains unmeasured.

## Prior checkpoint — source-owned account caches verified

D14-R1a removes the shared cache's assumption that every source uses Alaska's
managed-browser account file. Delta and United now use their validated extension
account binding and current device connection; Alaska keeps its existing hash and
cache compatibility. Missing, invalid or changed proof cannot release an old
account's cached result, and failed refresh never substitutes stale data.

The fresh consumer used the documented ordinary-CLI fixture: cached synthetic
$212 fares changed to $289 after account replacement; mid-fetch replacement
withheld results; missing/invalid proof and failed refresh returned ordinary errors
with verified private diagnostics. Its first run exposed missing result/error
output; the next exposed vague repair guidance. Both were corrected and the final
4-test consumer run passed in about 1.7 seconds. The standard suite passed 135 tests
with 31 optional skips; the final focused tests passed 28 tests. A standalone
typecheck exited zero, correcting the previous D13 reporting error below. Claude
review passed the production cache change and the subsequent test strengthening.
The final error wording was independently consumer-tested. No deployment is needed
for this library change; installed extension/worker remains 0.6.9.

Anonymous United research confirmed all ten return rows were displayed, connecting
flight details expose individual segments, and expanded Economy/Plus/First products
show Standard/Flexible totals. This used no credentials or code requests. It does
not establish complete production extraction or authenticated search. Public Delta
and United search remains SEARCH_NOT_IMPLEMENTED; live pricing/return integration
and human-completion acceptance remain required. No live login while the user is
away. All six credentials remain enrolled; main unchanged; no commit/push.

## Prior checkpoint — final human login fallback verified in controlled tests

D13-R1a and its D13-R1b correction let one ordinary Delta/United request keep its
owned login page when recognized automatic recovery cannot finish. Human completion
is followed by private profile verification and a separate account check before the
original request resumes. An already-bound alias also supports a fresh manual page
for initial verification or a locked Keychain. Unknown pages, invalid bindings and
connection failures remain actionable errors. No repeated password action follows
handoff. Closing the page cancels; the human completion window is 15 minutes.

The first parent and consumer tests timed out: a completion page's account response
arrived before the periodic observer. A scoped navigation listener now attempts the
read-only observer earlier. The unchanged timing reproduction passed, as did the
fresh consumer's three ordinary-request scenarios in 86.09s. Runtime tests passed:
131 tests and 31 optional skips; skill validation passed. A later D14 audit found
the earlier typecheck log contained a listener-test typing error, despite the
checkpoint having reported PASS. D14 corrects that test and reruns typecheck. Existing MFA browser
regression also passed. These tests replace airline responses and native credential
delivery; the displayed flight result is synthetic. Live human completion and public
Delta/United search are still unverified. Claude's scoped review and controlled
acceptance both passed. Worker and extension 0.6.9 are installed and active: the old
connection closed and a fresh authenticated connection advertised the new capability
set. Activation sent zero website commands; the native Keychain helper is unchanged.

No live airline login while the user is away; no new United code request. Next work
is real Delta flight data/pricing, return selection, and United search integration. D14 above closes source-owned cache provenance. Public Delta/United searches currently return
SEARCH_NOT_IMPLEMENTED. All six credential entries remain enrolled. Main unchanged;
no commit/push. The earlier Delta live stall below remains unresolved evidence.

## Prior checkpoint — Delta search routing and recovery corrected

D12-R1a now verifies account identity on the homepage, navigates the same inactive
owned tab to Delta's search, and rechecks the homepage identity before releasing
the flight projection. Search and login share source-specific recovery rules;
one recognized Delta unconfirmed session can invoke saved credentials and resume.
The raw collector never initiates credentials itself. Public Delta search still
waits for real data/pricing, return selection and cache provenance.

Typecheck and 126 tests pass (30 optional skips). The corrected packaged fixture
passed in 69.23s, including account changes after capture and one synthetic recovery
callback. Review PASS, native helper unchanged. Worker and extension 0.6.8 installed;
activation succeeded with no website commands. The independent consumer retest passed in 66.98s.

Live D12 evidence: direct booking-page account check returned unknown contract
(exit 41, 22.233s) before submitting any search. A separate homepage check recognized
an unconfirmed session (exit 44). Neither establishes expired credentials. The
corrected capture used normal searchWithRecovery + source capture + existing
session login. It made one saved-password form action, then ended LOGIN_INCOMPLETE
after 134.67s, last stage identity/page password, no observed form error or
verification challenge. No flight sample was captured. This does not establish
why Delta did not complete login. No United login while the user is away. Main unchanged; no commit/push.
Full pricing/returns/search integration remains open. D13 above supersedes this
checkpoint's pending human-fallback work.

## Prior checkpoint — Delta homepage recovery and human continuation installed

D11-R2a adds a best-effort early session observer and uses Delta's observed
homepage login dialog for one saved-credential recovery when its session cannot
be verified. A missed early observer falls back to later checks. Unknown pages
remain terminal; sign-out and account identity are never inferred from a missing
response. The normal session utility owns recovery and an independent final check.

D10-R1a keeps a post-password Delta/United verification page in the same operation,
shows that tab for the human, and waits up to 15 minutes for completion or close
to cancel. It verifies the selected profile's private account identity before
resuming. Before-password challenges and broader manual fallback remain unfinished.

Both increments are installed, including extension 0.6.6 and its matching worker.
Remote activation observed the old connection close and a fresh authenticated
connection with zero website commands. The native Keychain helper is unchanged.

Validation: final typecheck passed; general suite 123 pass, 29 optional skips.
Updated Delta and human-verification browser fixtures passed; the independent
Delta consumer retest passed in 51.99 seconds. It covers session reuse, one
password recovery, fresh account check, early observer failure and unsupported
pages returning concise errors/log paths without retry. A/B/A and form guards
also passed. Claude's initializer-lifecycle finding was fixed and reviewed PASS.
These controlled tests substitute airline responses and native credential delivery;
they do not prove real-provider password acceptance or installed CLI continuation.

Live history: United's D8 login reached verification in 13.890 seconds and sent a
code; that old operation closed its tab. No more United login attempts have been
made while the user is away. Earlier Delta password login worked once but later reuse failed. With D11 installed,
a live check recognized the homepage login entry (SESSION_UNCONFIRMED, 31.8s).
One ordinary auth login then recovered from Keychain, completed the password form
action, and verified the account independently (exit 0, 117.1s overall). Another
separate auth check also passed after the login process closed. No human interaction
was required. This proves this recovery/reopen sequence, not long-term persistence.

Next: use the working Delta account path to implement its flight extraction;
continue United search-contract work and broader manual fallback independently.
Verify installed United human continuation when the user is available. Avoid
repeating successful Delta enrollment/login tests without a new diagnostic reason;
the 117-second recovery latency still needs targeted improvement.
United and Delta searches still return SEARCH_NOT_IMPLEMENTED. All six requested
credential entries remain enrolled. Preserve Alaska as the search regression
baseline. Main unchanged; no commit/push in this increment.

Older sections below retain history; this checkpoint supersedes their next steps.

## Current status — reusable extension verified live

The repository package in packages/browser-extension contains extension source,
manifest, build, private device setup and the public resource-check command. Root
setup builds it. Repeated setup preserves the folder and connection identity;
other devices create independent private identities. The user installed the stable
package. See its README and docs/plans/browser-extension-package.md, revision G2-B.

On September 7, the parent check and a fresh consumer's two separate invocations
all passed against real Delta resources in ordinary Chrome. Consumer runs took
20.236 and 12.748 seconds, with no Chrome Reload or further human intervention.
Both resources returned HTTP 200; the document was HTML with no static form markers,
and the config was a JSON object with 44 top-level keys. An initial sandbox IPC
failure was resolved by ordinary escalation. This completes G2's background
connection/reuse acceptance, not airline authentication or flight search.

The skill now points agents to this package instead of the old United tab bridge.
Source, tests and setup are in the feature worktree; generated connection state is
outside Git. No commit or push was performed for this increment.

## Remaining work

The controlling acceptance requirement is now the [S2 public execution
contract](docs/authentication-design.md#public-execution-contract--s2): one ordinary
source/profile/search call must own account selection, automatic login, identity
verification, fetching and applicable recovery. Subagents test that public
operation; they are never part of the runtime login flow. Separate diagnostic,
authentication and fetch successes do not constitute end-to-end completion.
S2-R1 now connects supported Alaska search to automatic recovery and resumption,
with one recovery attempt, one transient fetch retry and no mid-search enrollment
or visible-browser fallback. Type checking passed; the final full suite passed 77 tests
with 22 optional skips. The background browser fixture passed automatic synthetic
login and resumed fetching in one CLI call (43.423 seconds). A fresh consumer
returned live Alaska options in 17.52 seconds using one search command, with no
manual login or workaround; actual password submission was not exercised live.
Delta failed locally with SEARCH_NOT_IMPLEMENTED in 1.30 seconds. The extension has no
credential-login or account-fetch operation yet.

Latest user priority: easy, correct switching between account profiles matters
more than preserving a login. Reauthentication on switching is acceptable; keeping
sessions across tasks is now optional and must not dictate account selection.
Distinguish durable Keychain credentials, browser device/trust state and short-lived
authenticated sessions. Even a nonpersistent design needs a session between login
and fetching. Do not remove working profiles or sign out ordinary Chrome merely
to test the idea. First establish a verified automatic login and read-only account
operation, then test switching A → B → A with no cross-account reuse. The secure
ordinary-Chrome credential path remains unimplemented, so changing session lifetime
alone cannot establish background account access. Codex and Claude accepted the
S1 functional account-switching policy. Secure credential delivery, background
context reachability and provider identity binding still need concrete implementation
agreement and live proof. No new runtime or logout behavior has been implemented.

User clarification: account aliases and the extension installation must be separate.
The current installer copies one shared build into a per-source/profile folder,
bakes that binding into config and assigns a separate extension ID. This is a
prototype restriction, not the desired multi-account architecture. Multiple such
copies in one ordinary Chrome profile do not isolate its airline sessions.

Target for the next design: one reusable extension package/build with provider
operations selected at request time; a separate session manager binds each explicit
source/account alias to verified account state and the appropriate browser context.
Login/recovery establishes or renews that state; fetching consumes the chosen
session without reimplementing login. If separate Chrome profiles are required for
two accounts on the same airline, use the same extension package in each context,
not a separate build per account or airline. Provider-supported independent tokens
or account switching need evidence before claiming one Chrome context isolates
multiple accounts. This direction is not yet jointly planned or implemented; do
not merely rename the extension and claim multi-profile support. Preserve the
current working connection. Its already-authorized live probe is complete; do not
repeat it without new diagnostic evidence.

The next useful operation is positive Delta account-session inspection and supported
renewal, followed by account-aware search. Public static assets identified the
account-status request, PKCE flow and offer GraphQL endpoint; evidence is recorded
in the G2 spec. Keep tokens inside the tool layer and preserve provider verification.
The native Keychain helper currently authenticates only the separate managed
Playwright profile, not ordinary Chrome. This recovery integration is still owed.
Alaska remains usable; Delta and United flight extraction remain unimplemented.

Claude's review was successfully retried in the same session using user-selected
Opus 4.8. Both providers aligned on docs/plans/browser-extension-session.md,
G3-A0-r1, before source changes. The bounded active authorization probe is now
implemented; it makes one first-hop request and never exchanges codes or submits
credentials/device data. Its controlled Chrome fixture passed: four CLI processes,
ten fixed mock requests, no extra page targets or Reload. Normal setup updated the
stable device folder to 0.3.0 while preserving its identity. After the user reloaded,
the fresh consumer ran one public probe successfully. Repository type checks and tests
passed (67 pass, 21 optional skips); skill validation and installer update tests
passed. A provider state is feasibility evidence, not verified login. Claude's
implementation review completed with no blocking findings. The fresh consumer used
the public command with normal permission handling: the old worker first returned
EXTENSION_RELOAD_REQUIRED (exit 1), without a Delta request. After confirmed Reload,
the single probe returned authorization HTTP 200, IDENTIFIER_REQUIRED, 669 ms, exit
0. Background initiation is now observed. No code was issued/exchanged, no account
was verified and no credentials/device data were submitted. Total observed time
22.763 seconds includes approval/polling and is not precise utility runtime. Do not
infer global sign-out, require a manual login or retry unchanged. Next design must
address the source/account/session separation above and supported background
recovery; direct code exchange is not reachable from this measured state.
Keep existing sessions and the native helper unchanged. Port repair stays deferred.

The following sections retain earlier history; this status supersedes their next
steps and installation instructions.

## Current focus — extension

User direction on September 7: concentrate on the extension path and reduce further
exploration overhead. Keep the working Alaska implementation. Freeze additional
launcher variants, direct-request integration and Keychain expansion while G1-B
is evaluated. The already prepared diagnostic is the next live step; it needs
one-time installation in ordinary Chrome. Do not build a production extension
connector until that test demonstrates access to the two fixed Delta resources.
A positive transport result must still be followed by a scoped design for real
account/search operations, profile identity, background behavior and consumer E2E.
No existing session, installed native helper or working adapter should be removed
to simplify this experiment. If the test fails, report the measured blocker before
adding mechanisms. No renewed broad architecture search is the current task.

## Current increment — K3-F and G1-B

The [background authentication spec](docs/plans/background-authentication.md) is
implemented and the signed Alaska/Delta worker was updated while preserving the
complete native helper bundle. Routine auth is headless; manual mode is explicit.

Fresh consumer results on September 7: Alaska passed two independent saved-session
checks. Delta login and check failed because first-party page-data requests returned
444 and the form never appeared. The corrected public error is PAGE_DATA_UNAVAILABLE
(exit 34), not expired credentials or a layout change. No Delta enrollment or actual
password submission occurred. United still fails with a headless HTTP2 error.

Sequential alternatives were tested: hidden-target reopening failed; hidden headed
Chrome exposed windows; true headless Delta reached its form initially but failed
later. Anonymous Alaska HTTP requests returned 45 schedules in a separate process,
but fare/return differences prevent production parity claims.

Next: the isolated [ordinary Chrome diagnostic](docs/plans/browser-extension-probe.md)
G1-B tests two observed fixed Delta GETs with no tabs or response-body reads. Its
one-time Chrome installation is the remaining human action. It cannot establish
account identity, login or search success. Preserve the working Alaska profile.
This section supersedes historical R2 next steps below.

# Flight harness: current state and next work

Updated September 7, 2026. Feature branch: codex/flight-login-flow. Changes remain
uncommitted. Main and the separate hotels worktree are untouched.

## Objective and constraints

Build direct-airline search tools with concise plain-text output and explicit
source/profile selection. The selected alias is lifeng_wei. No screenshots, page
dumps, visual analysis, or credential values in agent context. Routine operations
must remain in the background, with no automatic visible-browser fallback.
This September 7 requirement supersedes the earlier visible-mode plan.

Minimize human help after device setup. Reuse saved sessions and login-page
renewal, then use the user-requested Keychain fallback before manual re-login.
Do not defer this implementation for weeks of expiry measurement. The agent runs
setup commands; secrets enter only native secure fields. Preserve browser profiles
and backups. No booking, purchases, account changes or challenge bypass. Extensions
remain optional; the isolated G1-B diagnostic is the only active extension experiment. Do not substitute Google Flights.

## Implemented and verified

Alaska supports initial flight extraction and return choices for an explicitly
selected outbound/fare. Prices initially mean starting-from round-trip per-person
amounts; selected-outbound return results have itinerary-specific amounts. Currency
verification, points/passenger combinations and authenticated search acceptance
still need work. Saver acknowledgement and Main continuation are handled.

Minute-inclusive and overnight windows, stops, ordered fare products, price,
duration, connections and airline filters run locally. A one-week cache retains
unfiltered normalized results by source/profile/query; narrower filters reuse it.
Forced refresh is supported. Return cache entries bind outbound flight and fare.
Cache hits never establish authentication.

Device profiles live outside checkouts under the user's Application Support /
Personal Assistant / browser-profiles directory. Migration preserved all three
legacy lifeng_wei profiles and their originals. Keep the earlier United backup in
.data/browser-profile-backups until relocation/verification is separately handled.
The shared browser lifecycle restores Chrome sessions, owns only its working tabs,
and uses a crash-safe flock compatible with the native helper. Never unlink lock
files or reset a profile to fix access failures.

Alaska has real reuse evidence: login recognized authentication without human input,
closed Chrome, reopened the same profile headlessly and verified it again. A separate
auth check passed. Corrected login preflight later finished in about six seconds
without opening manual setup. Earlier signed-out results did not prove session
loss. Duration over days/weeks and a device restart remain unproven.

The caller must wait for the actual readiness message before reporting a window
or requesting human input. A running log checkpoint is not proof of a live process.
Manual polling tolerates a correctable site error; automated recovery stops after
its failed attempt. Account-menu reads do not repeatedly toggle an open menu.

## Keychain setup: verified, airline recovery pending

Design revision K2 is recorded in docs/authentication-design.md. Codex and Claude
jointly aligned before implementation. Native enrollment, scoped Keychain storage,
profile locking, bounded private worker pipes, source/origin checks and one-attempt
recovery are implemented. No secret-read endpoint, account reset or bypass exists.

The user's one-time approval enabled local signing without trust changes. A real
K1 acceptance test exposed a native-rebuild restriction: build B was denied even
with the same signer and path; the original A read and removed its dummy item.
K2 corrects this by keeping the native helper immutable during routine updates
and validating a separate signed worker bundle with the same certificate.
Native upgrades are explicit maintenance and may need OS reauthorization.

npm run setup installs npm/uv dependencies. npm run setup:credentials additionally
configures the signing identity, builds the worker, runs a real dummy-item test,
and installs only after that passes. Both initial and repeat setup passed live.
The real test twice proved continued access after a worker update, refusal of
unsealed/ad-hoc/wrong-identifier workers, and denial of changed native build B.
Both test items were removed and absence verified. Repeat installation preserved
the complete native bundle byte-for-byte; installed signatures, packaged Node
and helper preflight all passed. All state is device-local, outside Git.

Validation: TypeScript check/build; 62 harness tests including opt-in browser
fixtures; 279 native tests. A real anonymous Alaska probe reached verification
before any password form. Existing Alaska saved-session reuse remains verified.
Alaska credentials for lifeng_wei were enrolled through the native dialog; real
password recovery and native-upgrade reauthorization remain unverified. No profile was reset or signed out.

## Historical R2 experiment sequence (superseded above)

Research decision R2 is recorded in [background access research](docs/background-access-research.md).
Codex and Claude aligned after primary-source research and evidence corrections.
Direct HTTP, invisible browsing and extensions are not ruled out; the extension
is not the only remaining path. No new runtime mechanism has been implemented.

1. Prioritize a bounded hidden-target lifecycle probe with a disposable profile
   and static page; verify no visible window/focus change, target ownership and
   clean exit. Pin the Chrome version because hidden targets are experimental.
2. After that passes, test Delta reachability with safe profile ownership. Resolve
   saved-tab restoration versus background operation before integrating recovery.
3. Keep direct flight-data requests as a separate unverified candidate. Public
   cash fares do not count as authenticated account access. Extensions remain
   secondary; official APIs would be separately selected sources with their own
   onboarding and coverage requirements.
4. Resume real provider recovery after a background transport is proven. Preserve
   the working Alaska session; no forced sign-out or reset to manufacture a pass.
   Native enrollment, vault access and saved-session reopening passed consumer
   E2E; real password submission remains unproven. Delta and United search and
   persistent-login acceptance remain incomplete.

## United and Delta evidence

United headless produced HTTP2 errors; visible Chrome loaded public search and an
earlier sign-in. That earlier session was lost on restart before restore-last-session
was added. Later checks showed signed-out controls; latest login failed after
Continue on the identifier step, before the password. No completed new login exists.
Delta returned HTTP 444 with explicit challenge evidence. Neither observation
proves bot detection, expired credentials or a need to replace the browser profile.

Chrome SIGSEGV reports share an unsymbolized main-thread frame; the parent scripts
were not conclusively identified. A background CryptoTokenKit frame is not proof
of cause. chrome-standard now passes headless explicitly and its visible fixture
runs cleanly. Live airline acceptance remains separate. Respect the user's prior
Remember me choice; its United effect has not been measured.

## United search evidence to implement after authentication

A development probe retrieved 13 public outbound options: SEA-SFO, November 9-11,
2026, one adult cash. An allowlisted flight-only example is preserved in local development scratch.

The search form uses semantic airport comboboxes. For exact SEA/SFO selection,
click the nested button inside the matching option, not its enclosing list item.
Date IDs: DepartDate and ReturnDate. Find flights submits the site's own form.

Initial endpoint: /api/flight/FetchSSENestedFlights, a finite SSE stream.
Records include meta, farefamilies, flightOption, progress and lookup tables.
flightOption.flight has schedule/connection fields and products/nestedProducts.
Use pricingType Fare and displayed amount; amountAllPax can differ for ancillary
products. Do not retain cart, session, product-selection or authentication identifiers.

United visibly says fares are total round-trip per person; initial buttons say From.
UA499 example had Basic 137 USD, Economy 217, refundable Economy 287, Economy Plus
372 and First 437. These are historical observations, not current quotes.

Select a fare to continue exposes accessible buttons for Basic/Standard/Flexible.
Basic requires the Basic Economy works for me checkbox before selection.
Selecting UA499 Basic loaded Return on: November 11. No return was selected.
The return endpoint differs and must still be identified and normalized.
No production United search parser or adapter has been implemented.

## Frozen alternatives

WebKit, the extension/loopback bridge and raw spawned-Chrome paths are development
experiments. No additional mechanisms are being added while the primary flow is
unverified. The extension was not installed or accepted as a working connector.
United and Delta still return SEARCH_NOT_IMPLEMENTED. The broader United objective
remains unfinished.

Additional September 7 acceptance: the real-item test also refused an ad-hoc native
copy and an incompatible worker protocol, then restored creator A and verified
dummy-item removal. Claude’s scoped K2 integration review found no correctness
blocker. Its error-mapping finding was fixed: invalid helper/worker installation
now returns KEYCHAIN_SETUP_REQUIRED, while actual vault denial remains distinct.
TypeScript check/build and six affected tests passed after that fix.

September 7 consumer E2E: a fresh subagent used the documented profiles and auth
commands. Auth check, auth login, and a separate auth check all succeeded with no
human prompt. The diagnostic reports saved-session reuse; password recovery was
not exercised. The consumer also completed the documented installed-helper checks below.
New repository policy in AGENTS.md / CLAUDE.md requires fresh-subagent acceptance
for new features and materially changed utilities; README defines evidence and
straightforward tool interface expectations.

Consumer E2E result for K2 (September 7, current uncommitted feature worktree):

- Native enrollment: completed through the secure dialog; values stayed in Keychain.
- Helper status with verify-access: enrolled, exit 0, no interaction.
- Installed helper recover: authenticated, exit 0, no verification prompt.
- Auth check after helper completion: authenticated, exit 0, fresh browser opening.
- Actual password submission: NOT DEMONSTRATED. An existing session was usable,
  and the public recovery result does not identify the authentication method.

The fresh consumer used only public instructions and documented interfaces, with
no implementation inspection, custom browser scripts, profile reset or sign-out.
Initial harness acceptance took 1m47s; helper acceptance took 1m32s, including agent
and tool overhead. Raw evidence and process handles remain in local development
records. Native-upgrade reauthorization and expired-session password recovery are
still incomplete; these passing observations do not replace those criteria.

## Latest increment — September 7 account binding and advance enrollment

S2-R2a in `docs/authentication-design.md` is implemented in source: background
credential-backed account binding, verified context selection, account-bound cache
and consolidated Alaska auth setup. The controlled real-Chrome fixture passed in
31.998 seconds with synthetic A/B/A accounts, wrong-session replacement, and
wrong-account credential refusal. A merely signed-in legacy session cannot bind.
Claude's two initially reported gating blockers were withdrawn after reviewing the
actual registry/custom Alaska login; defensive checks and guidance were retained.
Live airline password proof remains pending; this does not complete United/Delta.

The user requested advance credential storage and deferred building a new generic
enrollment interface. The existing native dialog enrolled Delta, United, Marriott,
Hilton and IHG under lifeng_wei; Alaska was already enrolled. All six entries were
confirmed through metadata-only native status. No website login was tested by
this enrollment step. A signed worker-only manifest update permits those six
storage namespaces while retaining prior runtime code; native helper unchanged.
Future builds preserve this declaration. Recovery/search capabilities remain
separate from storage. The new S2-R2a worker code is not yet installed at this checkpoint.

## Prior D13 failure — corrected by the latest checkpoint

The first D13-R1a parent and independent consumer browser tasks failed at their
deadlines after simulated human completion. Typecheck and general tests had passed;
those did not replace browser acceptance, so installation was withheld. Fixture
cancellation was corrected to end the pending request instead of leaving an isolated
test running. The completion page's SDK response could precede the one-second poll's
observer installation. D13-R1b added a scoped navigation observer after joint
agreement; the same reproduction and fresh consumer retest now pass as recorded
above. No live authentication or airline code request occurred during these tests.
