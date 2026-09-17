# Marriott native search contract

Revision: **3.15-marriott-native-search-r9**. Status: Codex and Claude explicitly align on the r9 bounded submit readiness and public-label correction below before implementation. Local implementation is frozen and affected regressions/typecheck/Hotels-only build pass after the deadline amendment. Claude reviewed prior production and aligned the exact amendment design; root directly reviews actual amended code. Fresh live acceptance pending. The r8 live request verified selection, then failed submit readiness; its immediate cause remains unknown. Ordinary dated prices remain incomplete. Supplements `docs/plans/multi-hotel-search.md` and `docs/plans/marriott-visible-choices.md` revision3.14-r2.

## Objective and actual evidence

The ordinary owned-tab destination observer now returns five real options for
Miami. The exact city label is `MiamiFL, USA` (no separator between its nested city
and region text), in one declared public catalog. Its IDs are runtime-specific.
Other observed controls are Clear Destination,1 Room,1 Guest,Lowest Regular Rate.
A separate existing-tab read saw date-picker and Find Hotels controls. Neither
those earlier controls nor prior IDs may be reused without live reacquisition.

Reach a native public search and learn its current URL contract. Default dates and
occupancy are acceptable for this development investigation, explicitly not the
user's requested stay. Subsequent ordinary search must apply and verify the actual
requested dates, occupancy, payment preference and account context before pricing.
Existing IHG/Hilton exploration does contain provider-specific calendar mechanics;
they are not evidence of Marriott's calendar behavior.

## Proposed interface and behavior

One development command takes explicit Marriott/profile/installed connection,
destination and exact public option label. No arbitrary URL, selector, JavaScript,
IDs or endpoint arguments. It owns one inactive tab and cleanup, using the current
Marriott homepage, destination filling and privacy/refusal/document guards.

1. Obtain the normal current single catalog after the existing one-time fill.
2. In the same pinned document, reacquire that declared catalog and a unique,
   enabled, visible public option with the requested exact label. Click it once;
   no fallback event variants or old-ID replay. Verify accepted destination by
   a nonempty boolean comparison of the field against the selected label after
   Unicode NFKC normalization, removal of non-letter/non-number characters and
   lowercasing. Also require either dismissal of the selected catalog or that
   the normalized selected label differs from the destination just filled: a
   no-op click must not pass merely because input already matched before clicking. Read only the known field
   we just filled; never export its raw value or inspect preexisting values.
   A mismatch is finite unverified selection and prevents submission, not a successful city match.
3. Reacquire a unique enabled visible public Find Hotels button. Apply the same
   account/form/container privacy guards and reject known auth/reservation/payment
   form actions. Submit the site's public search once, with no reservation or
   payment controls. No date/guest manipulation is claimed by this investigation.
4. Observe the resulting same-tab, settled same-origin document/URL under a bounded
   deadline. The old pin protects all pre-submit actions; navigation after the
   deliberate submit is expected. Reject off-origin outcomes; do not navigate a
   substitute page. A lost submission acknowledgement must remain distinguished
   from verified submission, and must never trigger a second click.
5. Return a sanitized public URL contract only after validating the settled
   result document for provider refusal/challenge and excluding private paths.
   Export a bounded pathname and safe parameter names. Values are limited to
   recognized calendar dates, small occupancy integers, booleans, public geographic
   coordinates under explicit coordinate keys, and values matching the explicit
   selected location. Everything else is omitted by type, never raw opaque tokens.
   This is observed URL structure, not proof of query acceptance or prices.
6. If the website stays on its form requiring dates or another public input,
   return the existing bounded public control metadata as unresolved evidence.
   Do not guess another selector, open a calendar speculatively, retry submission,
   request credentials or reinterpret navigation controls as search success.

## Resolved implementation mechanics

Reuse the existing serialized Marriott page function with finite modes: default
observe (legacy behavior), select with exact label (same one-time fill, then
selection, never submission), and submit (no fill or option click; freshly verified
Find Hotels only). Keep the shared privacy kernel inside that function. Mode-specific
validators preserve the exact old result contract for ordinary destination observation.
Selection injection and its full URL/document checks must complete before a single
submit injection into the same original documentId. Return bounded public control
evidence on unverified selection or retained form where available; no raw values.

A successful submit result acknowledges a click. Missing/failed injection response
means submission was attempted but unconfirmed: zero or one click may have occurred.
Never infer that loss proves a destroyed world, a click, or navigation cause. Never
retry. After a verified selection and issued submit attempt, observe the owned tab
for up to8 seconds within an overall60-second operation. Settled same-origin changed
href or document is observed navigation; settled original href/document is retained
form after the wait. Keep acknowledgement and observed navigation as separate fields.
A pending/off-origin/error/changed-again result is a finite failure, not a new route.
Validate the new document once with the existing refusal-aware collector and guard
its full href/document before/after. On a navigated results document use only its
state for refusal/challenge classification, discarding its entire evidence: no
pageText, prices, links, scripts or account payload is exported. On retained-form
or unverified-selection branches expose only its existing HotelEntryControl[]
control descriptors under the unchanged40-row/string/privacy caps. Use the existing
collector plus validator under the current document pin, then project controls;
do not introduce a third DOM reader. Other collector fields stay unexported. The
v6 destination evidence is not sufficient for this fallback because its unresolved
form scope omits known date-picker controls. This operation never quotes prices.

New fixed development action and exact request/result validator use independent
capability version1 before provider work, Hotels0.1.33, existing globalhello11. Add
normal host/worker/owned-flow/wrapper/CLI integration with existing lock, cancellation
and authenticated correlation semantics; unknown/old capabilities stop before tabs.

URL output: at most32 unique parameter keys, each at most64 characters matching
`[A-Za-z0-9_.-]+` and existing privacy exclusions, plus a public pathname up to512
characters. Entire contract at most2KiB. Unsafe names are omitted with a count.
Prioritize valued rows, then omitted/null rows, preserving order within groups.
Fail only if valued rows alone exceed the key/byte caps. Retain an omitted-row
count for records excluded by caps. Duplicate keys become one omitted/null row.
Bound raw href processing at16KiB and256 parameter occurrences before projection;
exceeding these input bounds returns contract-unavailable with no partial contract.
Rows have kind date|integer|boolean|coordinate|submitted-label|omitted and a nullable
value. Permit valid ISO YYYY-MM-DD, compact YYYYMMDD, and valid slash-form date text
MM/DD/YYYY; preserve original strings and format, never claim parameter semantics.
Integers0..99; exact true/false; bounded decimal coordinates only under literal
latitude/longitude/lat/lng and destinationAddress.latitude/destinationAddress.longitude
keys; or strings with the same nonempty normalization as the selected label. Other
values are null, including tokens, private key names and unrelated strings. No broad
safe-token export. If no permitted date is observed, report date values unavailable
in this bounded contract. That does not prove dates absent from the URL or that a
URL-based search is impossible. The raw resulting href remains in memory only.

## Verification and acceptance

Meaningful serialized DOM tests cover unique/ambiguous/stale option selection,
selection not taking effect, source form re-render, public-value non-export,
privacy/refusal precedence and at-most-once click behavior. Flow tests cover
navigation races, original document pinning, same-origin SPA/full navigation,
private/off-origin routes, malformed results, deadlines, cancellation and only-owned
cleanup. URL fixtures cover tokens/credentials, unsafe keys, duplicate parameters,
size caps and omitted values. Preserve existing Marriott observation tests.

Run focused tests, typecheck, Hotels build and Claude actual-diff review. Update
only Hotels after checking protected device state, then use a fresh documented
consumer against the real site. Record actual selected option, verified or
unconfirmed submission, observed URL contract or precise failure, and cleanup.
Neither this evidence nor fixtures complete the all-four dated-price goal.

## Alternatives and recovery

A calendar-only observer would leave the native search route unknown. A speculative
full calendar/occupancy driver would implement unobserved behavior. Trying native
public submission first may reveal enough to avoid that work; default dates could
still be rejected, or the result could be opaque. Those outcomes narrow the next
step without altering the intended ordinary search requirements. Keep the previous
Hotels bundle for rollback and retain native/account/connection state unchanged.

Codex proposes this r1 following Claude's select/verify/submit suggestion. Codex and Claude explicitly aligned on the resolved r3 mechanics before implementation. Claude accepted the existing control-descriptor projection after withdrawing an ineffective v6 form-scope fallback; acknowledgement and date-availability overclaims were corrected. Session transcripts and device paths remain local scratch.

## Local implementation and verification

The r3 fixed developer operation is implemented through the ordinary
wrapper/CLI, authenticated host, bundled worker and owned-tab flow. Marriott
observation operation6 and global hello11 are unchanged; only Hotels moves to
0.1.33 with independent native-search capability1. The shared serialized kernel
implements finite observe/select/submit modes. Submission freshly rechecks the
selected own-filled value and native form actions; dismissal proof uses current
declared catalogs so a visible remount cannot make a no-op pass.

Local verification passed:

- 343 focused tests, including existing Marriott observers, native serialized
  DOM/URL/protocol/flow, host capability/correlation/concurrency, bundled-worker
  cancellation/concurrency, wrapper locking, fixed CLI and affected Hilton
  regressions. The observation-boundary race returns finite failure without a
  collector read or another submit.
- `npm run check`.
- `npm run build:hotel-browser-extension` (Hotels bundle only).
- `git diff --check`, plus whitespace checks for all new files.

Claude reviewed the actual frozen production diff against this r3 spec on the
uncommitted `codex/hotel-search` worktree based on `6787631`, with no blocking
findings. Suggestions to retain the documented late-navigation refusal and
distinguish contract-unavailable causes do not change the r3 behavior. Final
test/diff confirmation and installed live acceptance are performed separately.
No provider/browser call, install, credential access, native-helper/credential-worker
build or commit was used during implementation. Synthetic fixtures establish
regression behavior; they are not fresh live acceptance. Native selection,
website-default submission, actual observed URL contract and cleanup still need
one fresh documented real-site consumer. Requested dated search, occupancy,
payment/account verification and prices remain unfinished.

## Fresh installed acceptance — 0.1.33

A fresh consumer used the documented skill and native-search command for Miami
with exact city option label `MiamiFL, USA`. After ordinary local permission
escalation of the same request, it returned exit1, `site-changed` at `selection`,
diagnostic `input-readiness/input-missing`. Selection was unverified, submission
not attempted and navigation not observed. No cleanup failure was reported;
the public result has no independent cleanup field. No provider retry followed.

This is failed live acceptance, despite 343 passing regression checks and Claude's
actual production/test/documentation reviews finding no blockers. Hotels-only
installation preserved the account, connection and native-utility state. The
earlier destination observer returned five real choices, so availability varies
between runs; cause is not established. The new native flow omitted the existing
observer's same-document readiness-failure context, leaving no public form evidence
in this result. Correct that diagnostic parity before another live run. Requested
dated prices and the four-provider comparison remain incomplete.

## Revision r4 — preserve existing readiness failure evidence

Reason for change: the fresh r3 run failed at input readiness and discarded the
same-document context that the existing destination observer already captures.
This corrects that omission; it does not redefine a failed search as success.

Add `failureContext: MarriottDestinationFailureContext|null` to the native result.
Reuse the existing context type/validator and finite structural reason set without
changing the collector. Use a separate native eligibility predicate: only
`site-changed`, phase `selection`, diagnostic stage `input-readiness` with an
existing eligible structural reason, unverified selection, submission
`not-attempted`, navigation `not-observed`. The destination observer's different
phase/evidence vocabulary must not leak into this predicate.

Eligible terminal results require a non-null valid failure context and null
`controls`. All other results require null failure context; non-null controls
still occur only on the existing selection-unverified/retained-form branches.
Capture exactly once from the original pinned document, preserving the primary
outcome/diagnostic if the supplemental read fails, times out or sees a changed pin.
Use existing captured/pin-changed/timeout/read-failed/omitted-size statuses. The
complete result remains at most24KiB and existing context at most23KiB; on combined
overflow return omitted-size with no partial context. Cleanup failure retains
precedence. No further fill, selection or submission follows readiness failure.

There is at most one context collector call in the entire operation: the new
readiness failure branch, existing selection-unverified branch, and verified
selection/result-observation branch are mutually exclusive. Navigated-result
evidence remains discarded, and retained forms keep their controls-only projection.
Full existing sanitized context on readiness failure includes layout counts needed
to describe the actual observed document; counts alone do not establish cause.
No new fields, raw values, arbitrary URLs or diagnostic framework are introduced
inside the shared context.

Native capability becomes2 and Hotels0.1.34; old observer6/globalhello11 remain.
CLI describes the context status and existing public evidence concisely. The
request, single-action limits and readiness timings are unchanged.

Verification: exact trigger/provenance and controls exclusion, one supplemental
read, refusal/pin/deadline/cancellation/size/cleanup behavior, forged-context
rejection on other phases and states, old-capability rejection before tabs,
wrapper/CLI delivery. Run affected regressions, typecheck and Hotels build,
actual-diff review, protected install and one fresh documented consumer. That
live run may proceed normally if the field is available; otherwise it must retain
the original failure plus bounded current context. Neither diagnostics nor URL
structure complete ordinary dated-price acceptance.

Claude explicitly aligned on r4 with the separate predicate, mutual-exclusion and
per-run one-read refinements; Codex accepts all three. The existing sanitized
context contract remains unchanged. No timing/focus/session/login cause has been
established, and no credential retry is justified by the missing input.

### r4 local implementation verification

Native failure-context eligibility, mandatory context/controls exclusion, preserved
primary metadata and a per-operation one-read guard now reuse the existing
destination context contract. Native capability2 and Hotels0.1.34 keep old
observer6/globalhello11 unchanged. Collector, page actions, request and readiness
timings are unchanged.

311 focused tests passed, covering the existing Marriott observer, native
serialized page/flow/URL/schema, readiness provenance/read-count/refusal/pin/size/
cleanup, real pending per-read/outer timers, capability2/old-capability transport,
wrapper delivery and actual bundled CLI context summaries with failed-search
exit status. `npm run check`, `npm run build:hotel-browser-extension` and
`git diff --check` passed. The test-only CLI request literal was made const
after that runtime run; it changes no generated behavior.

Claude actual-production-diff review against r4 found no blockers on the
uncommitted worktree based on `49c379e`; root's source review also found none.
The sole post-review production edit was a compile-only `result as unknown`
validator argument, following the existing destination flow pattern. Root
verified that it has no runtime change. No further production edits followed.
Local fixtures and CLI delivery do not establish live provider acceptance; the
0.1.33 failure above remains the latest live evidence until a fresh 0.1.34
consumer runs. Dated pricing and the all-four comparison remain unfinished.

## Fresh installed acceptance — 0.1.34

A new consumer repeated the documented native-search request through the skill.
It returned exit1, the same `site-changed` / `selection` /
`input-readiness/input-missing` failure, with no verified selection, submission
or observed navigation. This time the original-document readiness context was
captured: document complete, 31 elements, zero native controls, zero open shadow
hosts, one hidden frame, and no exported controls, links, scripts or text.
Control omission counters were all zero. This establishes the diagnostic
correction, not a successful search or a cause for the minimal document.
There was no cleanup-failed response; no independent browser inventory claim.

The same exact request first encountered a local pre-provider permission failure
and then ran once with normal scoped permission. No provider retry followed.
Hotels-only installation preserved protected account, connection and native
utility state. Claude's actual r4 production review found no blockers; the only
later source edit was a TypeScript-only `as unknown` narrowing correction.
311 focused tests, final typecheck, Hotels build and whitespace checks passed.
The earlier successful background destination observation and manual populated
form remain separate evidence; neither proves this failure is authentication,
visibility, timing or browser-profile related.

## Revision r5 — fixed search on an explicitly selected homepage tab

The user successfully used Marriott's ordinary homepage with and without login.
Earlier exact-existing-tab reads of a normally opened page found its populated
booking form. Owned inactive tabs have both produced a valid destination catalog
and returned minimal documents. These observations do not establish why pages
differ. Apply the existing fixed search operation to one explicitly selected
homepage document so a known working entry path can exercise selection/submission.
A URL contract, retained form or finite failure are all possible; dates, occupancy
semantics and background results rendering remain unverified.

Add optional explicit `--tab-id` to the same development command/request. Require
a positive integer1..2147483647, strict CLI decimal syntax, no duplicates/coercions
or additional capabilities. Omission preserves owned inactive creation. Borrowed
mode checks scripting/site permission and the explicitly identified HTTPS Marriott
homepage, with configured homepage pathname, no userinfo, and full href/document
pinning before actions. It performs no browser tab creation/query/update/removal,
window operations, activation, navigation, replacement or ownership/listener
registration. Initial document readiness uses the existing bounded native flow;
only the configured homepage may be accepted initially. After selection is pinned,
all original document guards apply, with expected same-tab public navigation only
after the deliberate submit.

The sole interactions remain the existing one-time destination fill, unique
exact-option click and verified Find Hotels submission. No additional selectors,
scripts, arbitrary actions, waits or account/reservation/payment behavior. The
existing 60-second budget, acknowledgement/navigation distinction, r4 failure
context and refusal rules remain.

Reuse HotelTabs with a constructor-scoped optional borrowed Marriott target.
Reject borrowed configuration for other providers. Factor shared permission
checking from normal-window selection: borrowed initialization performs only the
former. Guard both onCreated registration and removal; borrowed mode has neither.
Widen the owned-target predicate in only marriottDestinationDocument,
marriottNativePage and marriottFailureContext. All Hilton, Hyatt, cache, ordinary
discovery and other ownership guards remain unchanged. Borrowed mode cannot open
a tab or add anything to the owned set. Close exits before query/removal and is
bookkeeping only; tests require an empty owned set and zero close/query calls.
Unexpected ownership is a finite cleanup failure, never permission to close a
borrowed tab or its descendants.

Add exact optional result marker `inspection:'existing-tab'`, required iff the
request supplied tabId and forbidden otherwise by request matching. Preserve it
through empty/error results, without exporting raw tab IDs. The wrapper and CLI
retain explicit provider/profile/connection scoping. Native capability3 and
Hotels0.1.35 reject old bundles before page actions; observer6/globalhello11 stay.

The existing-tab command interacts with the fixed public search form and leaves
the tab open. A parent launcher may later open a single task-owned page through
the previously working ordinary native opener, supply its observed ID, and close
only that parent-owned tab after completion. It must not adopt/close unrelated
user tabs. Preparing this capability needs no new user approval. Actually showing
one visible test page requires the user's go-ahead because of their explicit
quiet-browser preference; there is no automatic foreground fallback.

Focused verification covers forbidden browser/window/listener APIs, unchanged
owned behavior, empty borrowed ownership, missing/wrong-origin/private/non-homepage
targets, stale URL/document, pending navigation, cancellation/deadline, same-tab
result navigation, retained form/readiness capture, exact provenance and old
capability rejection, strict CLI validation before device access. Run affected
regressions, typecheck and Hotels build, actual-diff review, then prepare the
concrete test before requesting visibility permission. A fresh consumer uses the
documented skill/command with the explicit current tab ID and reports actual
outcome. Public price retrieval and four-provider comparison remain separate.

Claude and Codex explicitly align on r5 including constructor/listener guards,
three-method-only target access, borrowed cleanup before queries, tested empty
ownership, split permission/window initialization and initial homepage validation.
Claude withdrew the earlier guaranteed URL/date-contract claim and unnecessary
separate public-interaction permission requirement. User authorization for public
search comes from the task; visibility remains a real preference constraint.

### r5 local implementation verification

The optional explicit tab path is implemented with constructor-scoped borrowing,
permission-only initialization, no registration/removal of ownership listeners
and bookkeeping cleanup before any query/removal. Only the three agreed Marriott
target guards accept the borrowed ID; the destination observer remains owned-only.
Initial borrowed pathname must equal the configured homepage. Native capability3/
Hotels0.1.35 keep observer6/globalhello11 unchanged. Exact request/result matching
requires existing-tab inspection iff tabId was supplied; results omit raw browser IDs.

328 focused tests passed. These include the existing owned route, borrowed
forbidden browser/window/listener calls and empty ownership, unexpected ownership
cleanup refusal, wrong/missing/private/non-homepage targets, original href/document
races before actions, same-tab results/lost acknowledgement, retained form, r4
readiness context, cancellation/deadline, capability/provenance transport, wrapper
delivery and actual bundled CLI strict numeric-ID/provenance behavior.
`npm run check`, `npm run build:hotel-browser-extension` and `git diff --check`
passed. One test expectation was corrected for Node's direct rejection of a
separately supplied negative option value; production parser behavior is unchanged.

Claude reviewed the actual core production diff against r5 with no blockers. Root
reviewed the current diff without blockers; final wrapper/CLI/manifest/test/document
confirmation remains with the root. The sole type-only property-cast correction
replaced a redundant result-interface cast with the already narrowed inspection
property access; it generates the same runtime behavior. No later runtime source
change followed. The optional suggestion to repeat a Marriott source guard in the
owned-only destination observer was left as a suggestion because its immediate
document guard already requires Marriott, while borrowing is rejected before that
call. No live/browser/install/credential/native helper or credential-worker build
or commit was performed. Parent-owned live acceptance remains separate, using
the session's actual visibility authorization; the quiet preference never creates
an automatic foreground fallback. Ordinary dated prices remain unfinished.

## Fresh installed acceptance — 0.1.35 existing tab

A fresh consumer used the documented skill and unchanged native-search command
with an explicit current task-owned Marriott tab. The initial local pre-provider
permission failure was followed by the same request with normal scoped permission.
The live request returned exit1, `site-changed` at `document-pinning`, diagnostic
`initial-pin/url-changed`, with `inspection: existing-tab`. Selection was
unverified, submission not attempted, navigation not observed, and URL contract,
controls and failure context were null. No alternate page/action/provider retry
or borrowed-tab cleanup followed; the task-owned page remains available.

Root subsequently read that page as HTTPS `www.marriott.com` with no userinfo
and pathname `/default.mi`, an ordinary homepage redirect from `/`. The r5
borrowed initial-path predicate accepts only the configured `/` pathname, so it
stops this observed homepage before any selection. This identifies a narrow
entry-contract mismatch; it does not establish form visibility, query acceptance
or dated prices. Other current document/page/context/URL guards do not exclude
`/default.mi` merely by its pathname: they preserve same-origin, full href/document,
public-path and privacy checks. Any actual document change after pinning must
still fail under those unchanged guards. Proposed r6 planning remains separate
from this failed r5 evidence; the subsequent r6 correction is recorded below.

## Revision r6 — observed redirected homepage path

Reason: the fresh r5 borrowed request stopped before actions because the page
opened from the ordinary `/` homepage had settled at `/default.mi`. Root read
that exact same task-owned HTTPS Marriott page with no userinfo. Both are public
homepage entry paths; the initial predicate was narrower than r5's intended
homepage behavior. Other current guards already permit `/default.mi` by pathname.

Permit exactly `/` and `/default.mi` in the borrowed initial pathname predicate,
case sensitively, without prefix, suffix, percent-decoding or arbitrary-route
expansion. Retain same HTTPS origin/no userinfo, original full href/document pin,
pending/refusal/privacy rules and every fixed public action/one-read/timing/
acknowledgement/provenance/ownership guard. A later change between these accepted
paths still fails the original full pin. Owned creation, request/result schema
and native capability3/observer6/globalhello11 remain unchanged. Hotels becomes
0.1.36. No new page, selector, action, URL builder or browser route is introduced.

This is an evidenced correction of the existing r5 homepage requirement, not a
material architectural/new behavior change. Root authorizes the exact correction
under the existing feature task. Prior Claude r5 core source approval remains
recorded for its reviewed diff. The attempted r6 Claude planning run returned
`Not logged in · Please run /login` under restricted local shell access. Root
checked the same read-only status with normal scoped access and confirmed the
existing authentication; no authentication was changed. The same exact Claude
session subsequently reviewed the frozen r6 flow-predicate and manifest diff
with scoped read-only access and approved it, with no blockers. This is actual
postimplementation approval of the narrow correction, not preimplementation r6
joint alignment. The prior r5 approval is unchanged; tests, spec and documentation
remain root-reviewed scope.

Acceptance and verification: regress both accepted paths and near/wrong/private
paths; require zero borrowed browser/window/listener mutations and no actions
on rejected initial paths; preserve failure on post-pin href/document changes.
Run focused native-flow regressions, typecheck, Hotels-only build and whitespace
check, with root actual-diff review. Reuse the already opened task-owned page for
one fresh documented consumer under the existing authorization; do not create or
replace a tab. URL/default-form evidence still does not establish actual requested
dates, occupancy, account, prices or the all-four comparison.

### r6 local implementation verification

The borrowed initial predicate now accepts exactly `/` and `/default.mi`; the
manifest is Hotels0.1.36. Native capability3 and schema are unchanged. Production
was frozen before Claude reviewed those two changes; no subsequent runtime source
change followed. Root reviewed both accepted homepaths, near/encoded/private-path
rejection, and the allowed-path transition race regressions.

31 focused native tests passed, including the three added r6 regressions.
`npm run check`, `npm run build:hotel-browser-extension` and `git diff --check`
passed. The rejected targets and post-pin path transition perform no selection,
submission, collector read or borrowed browser/window/listener mutation. No live
browser, install, credential operation, native helper/credential-worker build or
commit was performed by the implementation worker. Fresh parent-owned acceptance
on the retained task-owned page remains pending; dated pricing remains incomplete.


### r6 live result

After the protected Hotels0.1.36 update and scoped extension reload, a fresh
consumer read the skill and documented interface and made one native-search call
against the explicitly provided normally opened Marriott homepage. The response
was `selection-unverified` at `completed`: selection false, submission not
attempted, navigation not observed, and no URL contract. It exposed nine public
form controls, including Destination, date-picker, occupancy, Use Points/Awards
and Find Hotels. This establishes that this page presents the public form; it
does not identify which selection branch failed or prove a selected destination,
requested stay, account state or price. The developer command exited0 for this
observation outcome; the consumer correctly reported native-search acceptance
failed. The parent closed only its recorded created page after this result; its runtime
tab ID must not be reused.

Remaining work: resolve the native destination-selection failure, then complete
exact-date/occupancy/payment handling and price retrieval through the ordinary
tool. Neither the passing local regressions nor this populated-form observation
complete the hotel-search goal.

## Revision r7 — bounded wait for the exact selection option

Objective: fix the select-mode premature terminal zero-match behavior found in
source review. A catalog can show defaults before the requested exact option.
This source defect does not establish the cause of the actual r6 live outcome.
Observe mode still returns its first catalog and remains schema/behavior compatible;
it does not wait for the requested label.

When select-mode sees zero exact matches, keep polling under the SAME existing
10-second catalog deadline at 250ms, capped by the operation deadline. Do not
refill, refocus, dispatch another event, click a default, or extend either timer.
A late callback or fresh usability work crossing this same catalog deadline must
stop before candidate processing/click; current-evidence expiry reports ambiguous
for still-multiple initial catalogs, otherwise no-option, subject to earlier
pin/refusal/inspection failures. Final preclick expiry reports no-option.
No deadline extension or observe-mode behavior change is permitted.
An initial multi-catalog state retains the existing bounded readiness wait and
reports ambiguous if still present at the same catalog deadline. Once an initial
scan has selectable options, fresh-scan multiple catalogs or more than one exact
match remain immediately terminal ambiguous.
A reacquired exact option that is unusable remains terminal, without clicking.
Preserve existing finite bounded public inspection, fresh IDs, pin/refusal/input/
privacy guards and one-click action budget; no new raw field values or reads.

Native page and final results require nullable `selectionReason`, exactly one of
`no-option`, `ambiguous`, `option-unusable`, `post-click` iff the outcome is
`selection-unverified`, and null for every other outcome. No target at the existing
deadline reports no-option. Persistent initial multiple catalogs or fresh multiple catalogs/matches report ambiguous;
failed exact-option usability reports option-unusable. Every unverified selection
after the single click reports post-click, including later catalog ambiguity.
Pin/refusal/native failures preserve their current outcomes/diagnostics with null
reason. The outer flow propagates the reason only while its final outcome remains
unverified; context/cleanup failures clear it. Legacy observe results are unchanged.
Native capability becomes4 and Hotels0.1.37; observer6/globalhello11 stay unchanged.
The fixed CLI shows this concise finite reason. No browser/ownership/date/URL/
account/price/action-policy change is introduced.

Codex and Claude explicitly align on this same r7 correction before source edits.
Claude's observer-mode aside was clarified: observe currently returns its first
catalog rather than waiting for an exact label; the select-mode defect and bounded
correction remain agreed. Root accepted that clarification and the post-click
reason precedence, null coupling and context-failure clearing. There are no design
blockers. Alternatives of additional actions, longer waiting, guessing IDs or
selecting default entries are excluded by the retained action/deadline contract.

Implementation sequence: persist this spec; change select waiting and native
reason validators/propagation; bump only native capability/Hotels manifest; add
CLI/docs; freeze production for Claude actual-diff review while regressions run.
Tests cover delayed defaults replaced by target (one fill/event/click), no target
(deadline, no click), ambiguous/unusable (no click), post-click failure (one click),
pin/refusal during wait (no click), strict reason coupling/provenance, wrapper/CLI
delivery and old-capability rejection. Run focused serialized page/flow/protocol/
transport/wrapper/CLI suites, typecheck, Hotels-only build and diff check. Parent
performs fresh documented live acceptance on a newly task-owned page under existing
authorization; worker performs no browser/install/device/credential/commit actions.
Risks/recovery: bounded waiting may still end without an option; return the finite
reason and existing sanitized controls rather than retrying. Local fixtures are
regressions, not live acceptance. Ordinary dated pricing remains unfinished.

### r7 review amendment — preserve initial catalog readiness waiting

Claude's actual initial production review identified that the new early
multi-catalog terminal would shorten pre-r7 readiness waiting: inspect exports
zero options for an initial multi-catalog state, so the original loop waits. Root
accepted this evidence and Codex agrees. Preserve that initial bounded wait; if
it resolves to one catalog, select the exact fresh option once. If multiple
catalogs remain at the existing deadline, report ambiguous without clicking.
Fresh-scan ambiguity after an initial selectable catalog and duplicate exact
matches remain immediate terminal failures. No deadline reset, new read/action,
observe change or ambiguous click is permitted. The earlier r7 statement of all
preclick multiple catalogs being immediate is superseded by this agreed distinction.
The late-callback/fresh-work guard stays: at the current-evidence deadline report
ambiguous for multiple catalogs, otherwise no-option; immediately before click
return no-option if its existing catalog budget expired. Add transient two-to-one
and persistent-two deadline regressions and re-review these amended lines plus
the late-deadline checks against the same r7 spec before installation.

### r7 local implementation verification

323 focused tests passed across serialized native/legacy destination pages,
native flow/URL/protocol, host concurrency/correlation/capability, bundled worker,
wrapper and actual bundled fixed CLI. Regressions cover delayed defaults-to-target
(one fill/event/click), no target at ten-second/operation budget (no click/value
read), duplicate exact matches/unusable options (no click), post-click ambiguity/
unchanged field (one click), pin/input/refusal changes during wait, transient
initial two-to-one catalogs and persistent deadline ambiguity, and strict mandatory
string/null reasons with exact existing-tab provenance through delivery layers.
The pre-r7 native capability3 is rejected before commands; legacy observer6 and
globalhello11 remain unchanged. Late timer/fresh-work expiry was reproduced before
two select-only guards were applied, then passed with zero clicks; observe is
unchanged. One new CLI test request needed an `as const` type correction only.

`npm run check`, `npm run build:hotel-browser-extension` and `git diff --check`
passed. Production is frozen after the accepted initial-readiness amendment and
two select-only late-budget guards. Claude approved the actual amended page
lines, including initial catalog readiness and late-budget checks, with no
blocking finding; the prior protocol/flow/capability review stands. The review
completed without reported provider error or permission denials. This approval
covers production; tests/spec/docs are root-reviewed scope. Parent owns review/install/fresh documented live acceptance. Worker
performed no live browser/device/install/credential/commit actions or native helper/
credential-worker build. Fresh r7 live acceptance is recorded below; ordinary dated prices and the overall hotel comparison remain incomplete.


### r7 fresh live acceptance

After installing Hotels0.1.37 and reloading only the Hotels extension, a fresh
consumer read the documented skill and called the native-search developer tool
once for Miami with the exact public city label, on a newly task-owned Marriott
homepage. The call returned selection-unverified at completed, reason post-click,
selectionVerified false, submission not-attempted, navigation not-observed, null
contract and ten bounded public controls. This establishes execution reached the
option-click branch but does not identify the failing post-click verification
condition, prove successful destination acceptance, or establish any dated price.
The parent closed only that recorded test tab; there was no retry or login request.
The installed shared helper, credential worker and private state hashes were
unchanged. Live native search acceptance failed; the hotel-search goal remains
incomplete. The user's successful manual signed-in and signed-out page access supports
investigating native public search without requiring another login.

## Revision r8 — bounded post-click readiness and narrow evidence

The fresh Hotels0.1.37 native request returned post-click selection-unverified
with ten bounded controls, without submission or navigation. Root closed its own
page afterward; do not reuse that runtime ID. The actual live cause is unknown.
Source review identifies two bounded verification corrections; neither establishes
the cause of that live result.

After the one exact option click, a temporarily unavailable accepted input must
keep polling at the existing 250ms interval within the SAME two-second verification
deadline, unless selectInput marks the condition terminal or the budget expires.
Do not add/reset a timer, click/refill/refocus again or change any action budget.
Accepted-input privacy, refusal, original full URL/document pin, exact nonempty
normalized value equality and all existing inspection bounds remain required.
Apply the existing catalog-invalid gate only when the filled destination normalizes
to the option label and dismissal is therefore actually required. If the newly
accepted value equals the different normalized label, an irrelevant malformed
relationship must not reject that already verified value. Keep the existing inspect
and field getter; no new DOM reads or weaker comparison are introduced.

Native page/final results require nullable `selectionEvidence`, nonnull iff outcome
is selection-unverified and selectionReason is post-click. Its exact shape is
`{reason, acceptedDestination}`. Reason is input-unavailable, catalog-invalid,
value-mismatch or catalog-not-dismissed. acceptedDestination is null except that
value-mismatch MAY include a string from the EXISTING native getter on the exact
public field filled by this operation after its click. That string must be at most
160 characters and pass the existing safe text guard plus account/history context
regexes, with the accepted field's existing contextReason check null. Unsafe, empty
or oversized values export null. Do not read preexisting values or add a field read.
Validators strictly duplicate the narrower export predicates as needed. No raw
logging; only this validated bounded value is eligible for concise CLI evidence.

Terminal/unavailable input reports input-unavailable. The relevant catalog gate
reports catalog-invalid. At the unchanged deadline, failed exact comparison reports
value-mismatch; otherwise missing required dismissal reports catalog-not-dismissed.
Other outcomes/reasons require null evidence. Pin/refusal/native failures keep their
existing outcome/diagnostic and null reason/evidence. Outer flow propagates evidence
only while final outcome remains selection-unverified/post-click, clearing it on
context/cleanup failure. Legacy observe schema/behavior stays unchanged. Native
capability5/Hotels0.1.38 replace capability4/037; observer6/globalhello11 remain.
No new action, URL, browser mode, account/auth behavior or dated-price claim.

Codex and Claude explicitly align on this same r8 revision, including all three
corrections and strict evidence provenance/privacy/coupling. Root accepted them;
Codex agrees with the bounded readiness wait and dismissal-gate distinction. No
design blocker remains. Alternatives of another click/fill, longer timers, broader
raw page evidence, relaxed equality or guessed routes are excluded.

Sequence: persist this spec before source; implement finite post-click wait/gate/
evidence validators and propagation; bump native version/manifest and CLI; freeze
production for Claude actual-diff review while focused tests/docs finish. Tests
cover transient missing input recovery within the same budget, terminal private
input and expiry, irrelevant malformed catalog with changed matching value,
required invalid-catalog failure, mismatch safe value export/privacy redaction,
strict page/final evidence coupling/clearing, wrapper/CLI delivery and old-capability
rejection. Run focused serialized page/flow/protocol/transport/wrapper/CLI suites,
typecheck, Hotels-only build and diff check. Root performs install/fresh documented
live acceptance on a newly task-owned page; worker performs no browser/device/
install/credential/commit or native helper/credential-worker build. Fixtures are
regressions, not live E2E. Recovery remains finite sanitized failure without retry;
ordinary dated prices and the overall comparison remain incomplete.

### r8 production review and limits

Claude approved the actual frozen page/protocol/flow/capability/manifest/CLI
production diff without blocking findings. The review process exited0, reported
no provider error and no permission denials; the reviewer ran no tests. Production
remains unchanged after that freeze. Final regressions and root review of tests/
spec/docs remain separate from the scoped production verdict.

Nonblocking limits are retained rather than expanding this correction. The
existing unconditional inspect may still fail its bounds even if a changed
matching value would be sufficient; changing that inspection is deferred. Mismatch
evidence is only the bounded own-filled public destination field after this click.
A safe city string may be a site-provided saved place; lexical privacy checks and
public field provenance provide no general classification or query-acceptance
proof. No account/price inference follows from that value or manual page access.

### r8 final local verification

The focused run contained332 tests:331 passed and one CLI test failed because
its generated random artifact filename happened to contain the fixture tab ID.
This was an assertion false positive, not ID disclosure. The test now removes
only the observation filepath before checking semantic output and still compares
the saved JSON to the exact validated response; it captures the artifact path
before assertions for cleanup. The corrected CLI-only suite passed5/5, exit0.
These are separate runs, not a claim of one332/332 result. All other focused
serialized/native/legacy/flow/URL/protocol/host/concurrency/worker/wrapper tests
passed in the full run. Actual bundled CLI coverage verifies both post-click
evidence reason and bounded safe accepted destination in printed/saved output.

Earlier native getter fixture expectations were corrected because text inputs
strip newline characters before the native getter; preserved control characters
still redact. Protocol tests independently reject unsafe newline evidence. Two
nullable test accesses were narrowed with assertions. No production runtime edit
followed the reviewed freeze. `npm run check`, Hotels-only
`npm run build:hotel-browser-extension` and final `git diff --check` passed.

The implementation worker performed no real browser/device/install/credential/
commit actions or native helper/credential-worker build. Root owns installation
and fresh documented live acceptance on a new task-owned page. Latest live r7
selection failure remains cause-unknown; no submission/navigation was observed.
Ordinary dated search/pricing and the overall comparison remain incomplete.


### r8 installed fresh live result

Hotels0.1.38 installed and reloaded successfully; protected helper, credential
worker and private state hashes were unchanged. A fresh consumer used the skill
and fixed native-search command on a newly task-owned homepage. The exact Miami
city selection verified. The call then returned site-changed at submission with
catalog-read/input-missing, submission unconfirmed, navigation not-observed and
null contract. The flow marks submission unconfirmed before the submit injection;
this particular source diagnostic is returned before its click. No successful
search submission, requested stay, account or price was established.

One subsequent documented read-only inspection of the same owned page returned
ten public controls, including Destination, date-picker and Find Hotels; it
performed no click or navigation. This later read does not establish immediate
submit readiness or isolate a label/disabled/context/timing cause. Parent closed
only its recorded test tab afterward. Ordinary dated pricing remains incomplete.

## Revision r9 — bounded submit readiness and benign blank-label fallback

The fresh Hotels0.1.38 request verified the exact destination selection, then
returned site-changed at submission, catalog-read/input-missing, without an
acknowledged click, navigation or URL contract. A later ordinary read found
Destination, date-picker and Find Hotels. That later public form does not establish
immediate readiness or distinguish missing input/button, label, context or timing.
Its actual cause is unknown. Root closed its own page; do not reuse the runtime ID.

Use a fixed two-second submit readiness loop at 250ms, capped by the existing
global operation deadline. Raise only the native submit injection bound from4s
to8s, still capped by that operation deadline. Do not refill/reselect/click again,
add a collector/command/stage/enum/schema or change accounts/auth/browser mode.
Hotels becomes0.1.39; native capability5, observer6/globalhello11 remain unchanged.

Public labelOf metadata handling falls through exactly for benign blank attributes:
length at most128, not matching existing privateText, and /^\s*$/. A nonempty
unsafe attribute or oversized whitespace rejects rather than hiding it with
fallback text. Normalize whitespace in the public Find Hotels submit label to
match the existing inspect predicate. Exact option matching uses current.label
unchanged. This shared label correction may change observed public values while
keeping the legacy observer schema unchanged.

Each submit iteration preserves original full href/document pin and refusal,
identifies unique visible public Find Hotels candidates independently of enabled
state, then checks enabled as waitable readiness. Multiple visible public labeled
candidates, including disabled copies, are immediately terminal; hidden responsive
copies are ignored. Do not read excluded/private labels to identify a candidate.
Once a candidate is identified, retain terminal public button/form/parent/action
checks, including same HTTPS Marriott origin/no userinfo/private paths; check these
before waiting even if another readiness condition is missing/disabled. Do not
wait away a known candidate privacy/action rejection.

Input absent/hidden/disabled or exactly empty is waitable unless selectInput marks
it terminal. Ambiguous/private/changed-type inputs and nonempty normalized-value
mismatch remain terminal. Read only the freshly accepted known public own-filled
destination field using the existing getter; no private/preexisting values. Exact
nonempty normalized equality remains required. When all readiness/public checks
pass, complete the last full checks and pin, then explicitly check both submit
readiness and operation deadline immediately before the ONE native click, with
no await between. A late callback or synchronous scan crossing the deadline must
not click. Preserve existing missing-acknowledgement zero-or-one-click uncertainty
and separate navigation observation; no postclick retry.

Codex and Claude explicitly align on this same r9 revision. Root accepts the
revisions with exact two-second/250ms readiness and eight-second submit host bound.
Codex agrees with terminal known-rejection ordering, disabled candidate ambiguity,
strict label fallback, unchanged option matching and explicit final deadline guard.
No design blocker remains. Alternatives of longer readiness, extra actions,
private label probing, weakened equality or a new diagnostic schema are excluded.

Sequence: persist this spec; implement the existing finite submit mode and narrow
labelOf correction plus host bound; freeze production for actual Claude review;
finish focused tests/docs/checks. Tests cover benign blank vs unsafe/oversized
metadata, whitespace Find Hotels labels, transient missing/hidden/disabled/empty
input and missing/disabled button, readiness/global deadline and late callbacks/
synchronous work, nonempty mismatch/ambiguity/private/refusal/pin changes with
zero clicks, exactly one ready click, legacy observer values/schema, native
capability ordering and host injection bound. Run focused page/flow/protocol/
transport/wrapper/CLI regressions, typecheck, Hotels-only build and diff check.
Root handles install/fresh documented consumer on a new task-owned page; worker
performs no browser/device/install/credential/commit or native helper/credential-
worker build. Fixtures are regressions, not live E2E. Finite failure is recovery;
no retries or successful dated-search/query/account/price claim follow. Existing
nonblocking inspect/evidence limits are deferred; ordinary dated pricing and the
overall comparison remain unfinished.

### r9 local verification

Two focused groups passed independently:103/103 serialized native/legacy page and
native flow/URL/protocol tests, and237/237 host/worker/wrapper/actual fixed CLI
delivery tests, both exit0. All new label fallback/readiness/deadline/terminal
privacy/ambiguity/one-click and host-bound cases passed without fixture failure.
Legacy observer output keeps its exact old schema and option evidence while
benign blank public labels may now become visible. Native capability5/observer6/
globalhello11 ordering remains covered.

`npm run check`, `npm run build:hotel-browser-extension` and `git diff --check`
passed on the early freeze before the deadline amendment below. These are
scoped preamendment checks; amended checks are recorded separately. Root owns
install and fresh documented live acceptance. Worker performed no real browser/
device/install/credential/commit or native helper/credential-worker build. The
latest live outcome remains r8 verified selection followed by cause-unknown
submit readiness failure; default query/dates/accounts/prices and the ordinary
dated hotel comparison remain unverified/incomplete.

### r9 review amendment — truthful expired-ready outcome

Claude's actual initial review found that a historical input-missing fallback
would fabricate a missing-input cause when an initially ready scan simply crossed
its deadline. Root and Codex accept this finding; the same Claude session explicitly
aligned on the exact correction before amended source. Delete the historical
readinessReason. Retain the final immediate preclick deadline check: if currently
unready, return its existing current diagnostic; if currently ready but expired,
return the existing timeout outcome with null diagnostic, without clicking. No
new schema, enum, timing/action change or top-only guard is introduced. The outer
flow retains its existing pre-injection unconfirmed marker while returning valid
timeout at submission; that marker does not imply an actual click. The late/sync
ready-expired page regressions and explicit flow timeout mapping verify this.

The earlier103/103 and237/237 checks are preamendment results. Rerun affected
native page/flow tests, typecheck and Hotels-only build after this tiny production
amendment; do not repeat unaffected host/delivery/legacy tests. Root directly reviews the actual affected source; no extra Claude turn is required
under the scoped workflow clarification below.

### r9 review workflow scope

Root directly reviews the actual amended timeout lines and tests. Claude's actual
review covers the prior frozen production, with the historical-reason finding
accepted; the same Claude session explicitly agrees with the exact correction
design. That prior verdict does not blanket-cover later code. An additional
Claude actual-code turn is not an installation prerequisite for this tiny agreed
correction. No PR exists, so the exact-head post-PR review rule is not triggered.
Record root actual amended-code review separately; do not add a new review ceremony
or claim that design agreement is an actual-code verdict.

### r9 amended verification and final handoff

After the accepted deadline correction,63/63 affected serialized native-page and
native-flow tests passed, exit0. They verify that ready-but-expired late callbacks/
synchronous scans return timeout with zero clicks and null diagnostic, while
currently unready expiry retains its current finite diagnostic. The outer-flow
page timeout remains a valid submission-phase failure with the existing unconfirmed
marker, no navigation/collector read and null diagnostic/evidence; that marker
makes no causal click claim. No fixture failure occurred.

Amended `npm run check`, `npm run build:hotel-browser-extension` and final
`git diff --check` passed. The prior103/103 and237/237 groups retain their separate
preamendment scope; unaffected legacy/delivery suites were not repeated. Production
is frozen at the exact agreed timeout amendment. Claude's clean prior actual
review and clean exact-amendment design agreement are distinct scopes; root directly
reviews the actual amended code/tests, as clarified above. No later runtime source
edit followed. Fresh parent-owned live acceptance remains pending; worker performed
no real browser/device/install/credential/commit/native helper or worker build.
Ordinary dated query/account/prices and the overall comparison remain incomplete.

### r9 live evidence

Root reviewed the actual amended source/tests and approved them. Hotels0.1.39
was installed with protected device/native/account/connection hashes unchanged.
A fresh consumer made one documented native-search call on the authorized existing
homepage. Destination selection was verified and submission acknowledged. The
call then returned site-changed at result-observation with final-pin/document-changed,
no contract and no price claim. No submit replay occurred.

A separate parent read of that same owned tab subsequently found the public
/search/findHotels.mi result page. Its visible controls displayed the website's
default September16–17 dates and one room/one guest; hotel name buttons and public
USD/night links were present. A read-only projection of that tab's URL exposed
fromDate/toDate, corresponding date aliases, lengthOfStay, roomCount,
numAdultsPerRoom, childrenCount, useRewardsPoints and the submitted destination.
This later evidence proves a useful public result path exists; it does not turn
the failed normal call into a pass or verify requested November dates, a named
quote, taxes/fees, account state or ordinary hotel pricing. The parent closed only
its owned result tab.

The next correction concerns bounded post-submission document settling; strict
pre-submission identity checks remain appropriate. Date and occupancy parameters
are now observed, so subsequent dated-price work can be based on the site's own
URL rather than guessed API endpoints. Joint design for that work is pending.
