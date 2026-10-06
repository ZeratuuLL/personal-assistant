# Marriott public points observation

Revision: **3.23-marriott-public-points-r4**. Status: jointly aligned by Codex and Claude Code before implementation.
The R4 amendment below supersedes the R3 cash gate, timing and cash-readiness fields.
The remaining R3 requirements and historical evidence remain applicable.
Ordinary Marriott points search remains incomplete. This developer observation
must not emit accepted hotel offers.

## Objective and evidence

The goal is ordinary cash/points hotel search with verified location, dates and
occupancy, explicit rate units and honest fee coverage. Marriott cash and Hyatt
cash/points have passed fresh ordinary-tool consumers, including comparison.
Marriott points still needs observed display format and document-derived payment
proof before parser/normalizer integration and a fresh ordinary-tool acceptance.

R1 direct points navigation captured an interactive shell in 2.431s with a Points
filter and no cards. R2 waited 30s, completing in 34.221s after seven guarded hint
samples. Its final complete document had 31 elements, one hidden frame and no
controls, public text, links or scripts. Neither observation establishes absent
awards, a challenge, or the cause. Both cleaned up owned tabs and restored exact
production Hotels070, with Marriott14/Hyatt12 verification and protected device
state unchanged. Do not repeat those probes automatically.

Earlier public results-page captures (048, 050 and 051) recorded the actual
`Use Points/Awards` checkbox: input, type checkbox, name `useRewardsPoints`, role
checkbox, data-testid `checkbox`. They also recorded the `Update Search` button,
type button and data-testid `shop-FindBtn`, beside `search-destination`, requested
November 23–26 date headers and `rooms_and_guests_section`. These are results-page
controls, distinct from the homepage checkbox. R3 exercises these native controls;
it does not construct another points URL. A Next.js marker alone establishes no
props schema and does not justify extracting new data.

Relevant source: `scripts/hotel-observation/marriott-points-observation-*`,
`packages/browser-extension/src/hotel/tabs.ts`, Marriott public-query,
public-price-page/protocol, price-url-change and discovery-page/protocol.
The ordinary cash contract remains `docs/plans/marriott-public-prices.md`, r10.

## Scope and constraints

One owned inactive tab, one initial cash-results navigation, at most one checkbox
click and one Update Search click, one final public context capture. Use the
existing Chrome connection and device profile. No browser launch/restart/focus,
borrowed-tab navigation or broad tab cleanup. Only the initial `tabs.update` is
allowed; every subsequent explicit navigation is rejected. The website must
produce the points URL through its own public controls.

No production source changes, new price parser, new DOM collector, guessed API,
challenge bypass, frames, shadow roots, main-world access, cookies, storage,
credentials or private-regex relaxation. The actuator never reads input values.
The unchanged cash snapshot's guarded public destination-value read is the
existing, explicit exception needed to verify the requested query. It is not an
account-field read. Discard its prices rather than returning cash offers from
this diagnostic. Temporary version073 is restored to exact070 in finally.

## Workflow and budgets

Global operation:90s; owned cleanup:10s; result elapsed cap:100000ms. Host watchdog:
120s, retaining the existing one10s first-failure cleanup grace and late-evidence
handling. Every read has an absolute acceptance deadline checked after resolution;
a delayed timeout callback cannot make a late result acceptable. Cancellation and
global expiry take precedence over local-window expiry.

1. Initialize within6s and navigate the one owned blank tab to the requested cash
   URL within8s. Settle within8s with the existing cash query guard, two immediately
   identical real pins, strict unpinned URL comparison and no candidate carried
   across a pause.
2. Cash gate: reuse unchanged structural hints for at most10s. Require both hints,
   then inject the unchanged cash snapshot once with an8s deadline on the original
   document. Require the existing strict page validator, status ready,
   destinationProof verified and ratesParsed true. These require URL and rendered
   destination/date/occupancy proof. Guard the original pin around the snapshot.
   Failure stops without actuation or final context capture.
3. Native selection: a new developer-only synchronous serialized function supports
   select-points, confirm-points and submit modes. Each injection has at most2500ms,
   original-pin guards and post-await deadline checks. Pass the absolute deadline
   into the actuator and check it immediately before every click, so a queued late
   injection cannot act after the caller times out. Require exactly one visible,
   enabled public control matching the recorded shape and exact public label.
   Use established public-context/auth-form/visibility guards with at most6000
   controls,64 ancestors and256 text nodes; reject missing, ambiguous or private
   targets. Keep the URL equivalence helper consistent with its existing source.
4. Select-points reads checked only through HTMLInputElement.prototype's getter.
   Initially checked on a verified cash page stops controls-unverified. Otherwise
   issue one native prototype click and return issued only. Record dispatch attempt
   before executeScript. After the original-pin post-guard, a separate later
   confirm-points injection re-reads checked; no page timers or repeat click. Only
   a guarded checked acknowledgement on the same cash document confirms selection.
5. Submit only after confirmed selection and while the original cash document is
   still valid. Submit mode independently verifies checked true immediately before
   clicking the exact Update Search button once. Record dispatch attempt before
   injection. If selection itself navigates or an acknowledgement is lost after a
   possibly issued action, inspect the owned tab only; never repeat selection or
   submit blindly. A verified points transition skips unnecessary submission.
6. Points transition: within8s after a possibly issued UI action, allow the original
   cash document while waiting. Accept only two immediately identical pins whose
   actual URL passes the existing local points-query guard. A new pin is permitted
   only here, following the explicit UI operation. No candidate survives a pause.
   A different cash document, untrusted URL or managed-query drift stops. An
   unchanged original cash document at timeout is transition-unverified. Never
   capture cash fallback as points evidence.
7. After verified transition, reuse R2 structural hints for at most15s on the new
   original points pin. Set hintEnd=min(start+15000,globalDeadline-19000). Below18s
   reserve fails;18–19s skips hints. Require18s again before exactly one existing
   marriottFailureContext capture. No final context if points transition was never
   verified. Cleanup is owned-only and mandatory on every path.

Each hints loop uses the unchanged marriottPublicPricePage in hints mode only,
with response-status collection false. It targets the actual pin's documentId and
href, validates one matching result, and performs an after-only original-pin check
plus the phase's local query guard before committing a sample. Each injection has
its own2500ms acceptance deadline. The compound pin guard is nominally6500ms,
clipped to the loop window. Immediately attempt the first sample; subsequent
pauses are at most1s; at most30 injections. A non-committing read terminates the
loop. An individual timeout before window expiry is terminal; whole-window expiry
retains progress. No repinning inside a hints loop.

Readiness is positive-only. Destination hints do not verify values; rate hints
mean at least one visible public availability anchor among the first6000 anchors,
stopping on first match. More than6000 controls can yield false hints without a
scan. False destination with true rate is a valid intermediate page. No hint
combination, expiry or shell's0Results proves availability or absence.

## Result contract

Keep existing fixed points request/query binding,26KiB result cap and unchanged
inner public-context bounds. Add cashQueryVerified, cashReadiness and nativeActions.
Native action fields are selection(not-attempted/attempted/confirmed),
submission(not-attempted/attempted), transition(not-attempted/verified/unverified).
An attempt records dispatch, not a proven click. Confirmation is only a guarded
same-cash-document checked acknowledgement; points transition is independent.

Both readiness objects use exact fields state(waiting/ready/expired),
destinationHint/rateHint(boolean or null), elapsedMs(integer0..30000),
samples(integer0..30, fully guarded committed samples). Initially
waiting/null/null/0/0. Both hints null iff samples0. Ready requires a positive sample
and both true; expired forbids both true and may have zero samples. Commit only
after result, pin and deadline checks. Retain the last committed progress and
waiting state on terminal error; result.outcome names the cause. Clamp loop elapsed
and compare total result.elapsedMs for scheduling overshoot.

Cash readiness is null before the cash gate and allowed afterward regardless of
managedUrlVerified. Existing readiness now means points readiness. Enforce:

- Without cashQueryVerified, all native actions remain not-attempted.
- Submission attempted requires selection confirmed.
- Transition verified requires cashQueryVerified and selection attempted or
  confirmed; it does not require selection confirmed.
- Without verified transition, failureContext and points readiness are null.
- Points readiness requires verified transition.
- Outside cleanup, managedUrlVerified iff transition verified; it refers only to
  the points URL. At cancellation/cleanup failure, clear managedUrlVerified and
  failureContext but retain finite action/readiness history.
- Observed requires verified transition, verified managed URL, captured context
  and confirmed owned cleanup. No outcome accepts a normalized offer.

Use explicit cash gate, selection, confirmation, submission, transition and points
readiness stages. Additional finite controls-unverified, actuation-unverified,
transition-unverified and cash-query-unverified outcomes may identify the stop.
Export no raw URL, document ID, exception, account data or newly parsed rate fields.

## Implementation, review and acceptance

Change only developer flow/protocol/tests, host watchdog, and a new native actuator
with its tests. Reuse the separate worker/build unless a necessary reviewed type
adjustment is found. Preserve R1/R2 evidence and source snapshots in local scratch;
keep device paths, process handles, session IDs and raw outputs out of Git.

Run focused tests for actual serialized control matching/public context/no value
reads; duplicate, hidden and disabled targets; exactly-once dispatch including
lost acknowledgements; later confirmation and submit recheck; document/query drift;
no forced points navigation; phase/global deadlines and reserves; cancellation,
wire invariants and owned cleanup. Keep bundled-worker dispatch coverage. Run
repository and explicit developer typechecks and the separate bundle build. Root
and Claude review actual frozen source and verification before live use.

With no other provider operation active, preserve exact installed070 bytes and
protected hashes. Temporarily install073 and make ONE developer request. Restore
exact070 in finally, verify Marriott14/Hyatt12 without opening a provider page and
close only owned reload tabs. A refusal or empty context is diagnostic evidence,
not ordinary acceptance and not permission to retry automatically.

If verified points context provides a rate format, implement ordinary payment and
unit handling next. Require a fresh subagent using only the documented skill and
ordinary tool to retrieve real rates before claiming points support. The complete
four-provider goal also still requires IHG/Hilton recovery and remaining occupancy,
fee, payment and comparison coverage; neither this probe nor fixture tests finishes it.

## Decisions and recovery

Direct points navigation plus a longer wait yielded no usable content. Native
controls exercise a distinct, already-observed public workflow. Rejected inferring
props schema from Next.js markers, forced query rewriting after UI selection,
price acceptance based only on caller-supplied points URL, and unverified cash
fallback capture. Exact070 restoration is the rollback. Runtime refusal, stale
controls or missing rates remain unresolved possibilities, not established causes.

Codex and Claude explicitly aligned on this revision after resolving separate
selection confirmation, independent cash-readiness history and validator-enforced
action/transition claims with the cleanup exception. Source review must cover the
post-click expected-pin exception: route possible navigation to the one bounded
transition inspection instead of treating every post-click pin change as terminal.
Source and raw evidence from the preceding R2 remain preserved locally:22 focused
tests, both typechecks and separate build passed; both providers cleared freeze2.


## R3 implementation and observed result

The reviewed developer implementation passed39 focused tests, explicit strict
TypeScript, repository typecheck and the separate developer build. Claude's
blocking confirmation finding was fixed: a verified but still-unchecked checkbox
now reports actuation-unverified after the separate confirmation call. An actual
serialized-function test covers an ignored click. The suggested submit-result
mapping was withdrawn because an exception after a possible click must retain
transition inspection. Both reviewers cleared the final source for one live run.
Ordinary production source was unchanged.

The single073 invocation stopped at cash-query-unverified in18.212s. Cash hints
expired after13.026s with one committed sample, both false. No checkbox selection,
confirmation or submission was attempted; no points evidence was captured. Owned
cleanup succeeded, exact070 extension files were restored, and Marriott14/Hyatt12
were verified without another provider page. Protected device state was unchanged.
This establishes neither points-actuation success nor failure, and does not imply
absent awards or a site refusal. Ordinary Marriott points remains incomplete.

Source comparison found that R3's new10s hint prerequisite differs from the
successful ordinary cash reader, which uses an initial snapshot plus its existing
bounded readiness and final snapshot. A potential revision will reuse that reader
instead of repeating or extending the custom hint gate; it requires joint agreement
before implementation. There is no automatic073 retry.


## R4: reuse the ordinary cash reader

R4 corrects the demonstrated mismatch between the successful ordinary cash route
and R3's new mandatory hints gate. The ordinary reader snapshots first and uses
hints only to finish its wait early; it also takes the final snapshot after hint
expiry. R3 prevented this behavior. This revision reuses that implementation
unchanged instead of tuning the separate prerequisite. Both providers explicitly
aligned on this revision before implementation, including the budgets below.

Replace the custom cash hint loop and single8s snapshot with exactly one call to
HotelTabs.marriottPublicPrices, on the same owned cash tab and original cash pin,
label=query.destination, query unchanged, limit40, no observer. Set
cashEnd=min(globalDeadline, now+55000), pass it into the existing reader and wrap
the whole read with an absolute acceptance deadline at cashEnd. The55s bound
preserves the reader's40s capture window,32s initial snapshot, existing conditional
hint loop and reserved8s final snapshot plus pre/post guards. Do not change the
production reader, its parser or its diagnostics. Validate the returned page with
the existing strict page validator; require status ready, destinationProof verified
and ratesParsed true. Discard its prices. Any other status or error stops before
native selection. No additional cash-context capture or fallback navigation.

Global operation150s, owned cleanup10s, total elapsed cap160000ms, host watchdog180s.
Initialization6s, initial navigation8s, cash and points settling8s, native injection
2500ms, points hint window15s and the18/19s capture reserve stay unchanged. Every
await still checks its absolute acceptance deadline. A bounded stage or global
overrun returns its finite failure; completing all simultaneous worst-case stages
is not promised. The whole run still creates one inactive owned tab, sends one
initial cash navigation, selects points at most once, separately confirms selection,
submits Update Search at most once and requires the website's verified points URL
before exactly one existing public-context capture. No repeated possibly-issued
action, forced points URL, browser launch/focus, borrowed tab or broad cleanup.

Replace cashReadiness with cashStatus: null or one of ready, query-unverified,
pricing-unavailable, access-denied, challenge, rate-limited, site-changed. Set only
after a validated reader return; leave null on thrown, malformed, late or cancelled
reads. Enforce cashQueryVerified iff cashStatus is ready or pricing-unavailable:
the flag is the query proof (URL, destination field, rendered dates and guests,
parsed rates), which the reader gives only with those two statuses; zero cash
prices do not block the native points search. Before the cash gate,
cashStatus must be null. Preserve cashStatus and cashQueryVerified on later errors
and cleanup. All existing action/transition/points-readiness and cleanup invariants
continue unchanged. This is a developer protocol change, not an ordinary-tool
result change. Keep the26KiB outer cap; export no raw prices, account data, URLs,
document IDs, exceptions or new DOM fields.

Implementation touches only the developer flow/protocol/controller tests and host
watchdog; the reviewed native actuator remains unchanged. Verify exactly-one reuse
and arguments, ready versus each valid non-ready cash status, thrown and delayed
reads, native selection after a substantial valid cash read, new schema equivalence,
all retained native/transition/reserve/cancellation/cleanup tests and serialized
worker dispatch. Run the existing-reader regressions as appropriate, repository
and explicit developer typechecks, and the separate bundle. Both providers review
actual source before ONE temporary074 live invocation. Preserve exact installed070
and protected device hashes; restore and verify them in finally and close only
owned reload tabs. No automatic retry. The accepted ordinary cash/Hyatt behavior
remains unchanged. Points support still requires later parser/unit integration and
a fresh ordinary-tool consumer; the four-provider goal remains incomplete.


### R4 reviewed implementation and live result

The reuse change passed117 combined focused and ordinary-reader regression tests,
repository typecheck, explicit strict developer TypeScript and the separate build.
The new regression demonstrates that false early hints do not prevent a later
verified cash snapshot from reaching native selection. Actual-source review was
CLEAR from both providers. Production source and the reviewed native actuator
remained unchanged.

The single074 invocation returned cash-query-unverified/cash-gate in34.627s with
cashStatus query-unverified. Every native action remained not-attempted. No points
context was captured. Owned cleanup succeeded; exact070 was restored and its
Marriott14/Hyatt12 capabilities verified, protected device hashes matched, and
owned reload tabs were absent. This live result did not test points actuation.
Reusing the ordinary reader corrected the R3 gate mismatch but did not establish
reliable Marriott page loading or resolve the live failure. The earlier ordinary
cash acceptance remains one successful example, not a reliability guarantee.
Do not repeat this diagnostic automatically or claim Marriott points support.


### R4 transition evidence (developer contract)

A later live R4 run reached cash ready, confirmed the native selection,
attempted submission and stopped at transition with context-changed. Cached
public modules showed only the homepage `usePoints`/`rewardsRedemption` state and
no native points URL builder, which is not enough to relax the points matcher.
The result therefore adds `transitionEvidence` (null by default) describing only
the first failed points-transition read. It changes no outcome, URL acceptance,
retry, native action limit or authentication.

- `reason`: `cash-document-replaced`, `url-mismatch`, `document-unidentified` or
  `flow-error`. `cash-document-replaced` records an observed replacement of the
  cash document only; it does not prove that points state is kept outside the URL.
- `url`: only for `url-mismatch`, classifying the already-read pin URL against the
  expected cash URL: `{status:'unavailable'}` for malformed, oversized (>8192
  characters) or >200-key URLs, otherwise origin `same`/`other`; path `cash`
  (`/search/findHotels.mi`), `sign-in` (`/sign-in.mi`), `other-search` or `other`;
  `rewardsParam` `absent`/`true`/`false`/`other`/`repeated`; added, removed and
  changed key-count buckets `0`/`1`/`2-4`/`5+`; `knownChanged`, a sorted subset
  of the fixed managed key list; and `presentation`, `deviceType`
  `absent`/`desktop-web`/`other` and `view` `absent`/`list`/`other` (repeated keys
  are `other`). No URL, value, document ID or unknown key name.
- `flowReason`: only for `flow-error`, the existing closed Marriott pin diagnostic
  reason, otherwise `unknown`. Timeouts and cancellation are already the outcome
  and leave the evidence null.

The validator closes every object and requires stage `transition`, transition
`unverified`, no readiness or context, and outcome `context-changed` (or, for
`flow-error`, `network-error`/`permission-required`/`browser-required`).
Cancellation and failed cleanup clear it with the captured context. Results
without the field, or with free text, are refused. No live run is implied.

`cashSettleEvidence` (null by default) uses the same closed shape for the first
failed read while settling the initial cash document, classified against the
requested cash URL; `cash-document-replaced` is not allowed. It adds no read and
changes no guard or outcome. The validator requires stage `cash-settle`, no cash
status, query verification, native action, points query, readiness, context or
`transitionEvidence`, and the same outcome rule as above. Cancellation and failed
cleanup clear it.

### Combined native points evidence (developer contract)

The live transition evidence showed the website's points document on the same
origin and path with `useRewardsPoints=true`, rewritten `t-start`/`t-end` and five
or more added keys. To collect what a production parser would need, the
developer observation now also accepts that document semantically. It is still
not production support, never yields an accepted quote, and changes no
production matcher or authentication.

- **Semantic transition.** If the strict managed URL does not match, a pin is
  accepted as `transition:'semantic'` when it has the same origin and
  `/search/findHotels.mi` path, exactly one `useRewardsPoints=true`, and
  `destinationAddress.destination`, `roomCount`, `numAdultsPerRoom`,
  `childrenCount` and `lengthOfStay` exactly as in the cash URL, within the
  ordinary equivalence limits (no control characters, hash empty or `#/0/`, at
  most 128 entries). Every redundant date field must appear exactly once with
  the requested date: `fromDate`, `fromDateDefaultFormat` (check-in) and
  `toDate`, `toDateDefaultFormat`, `fromToDate_submit` (check-out) as
  `MM/DD/YYYY`, and `t-start`/`t-end` as `YYYY-MM-DD`, so no stale field can
  contradict another. `managedUrlVerified` stays false.
  The two-identical-pin settle, later hint pins and the capture keep using the
  rule that accepted the transition; the kind never switches. A captured semantic run ends
  `observed-semantic`; `observed` still requires the strict URL.
- **`pointsQuery`** (non-null exactly when the transition is accepted): for each
  of the 13 managed keys a class `absent`/`repeated`/`empty`/`date-like`/
  `integer`/`boolean`/`other`. A value is kept only inside its grammar: date-like
  `[0-9/.-]{6,10}`, integers 0–99, `true`/`false`. The four date keys also list
  which of `MM/DD/YYYY`, `M/D/YYYY`, `YYYY-MM-DD`, `DD/MM/YYYY` render the
  requested date. Added keys are named (sorted, at most 12, with their class) only
  if they are 1–40 characters of `[A-Za-z0-9._-]`, contain no run of 8+ digits and
  do not match token/secret/password/email/account/auth/session/nonce/signature;
  every other added key is only counted (`unnamed`, at most 200).
- **`pointsRendered`** (new `evidence` stage after readiness, before capture):
  one read-only ISOLATED injection on the pinned document, made only when
  18s capture reserve plus 2.5s remain, with the pin checked before and after.
  It reuses the ordinary reader's privacy, visibility, destination field, date
  header, guest summary, rate-anchor and name-pairing rules and returns
  destination/check-in/check-out/guests as `equal`/`not-equal`/`unavailable`,
  the candidate count, the number of labels without a number, and up to 10
  candidates with a public name (or null) and at most 24 label tokens: numbers,
  the fixed words `points pts point night nightly per avg from cash plus + USD $ /
  total stay`, and `W` for any other word. A context change or malformed read
  ends the run without capture.

The 26KiB result cap, budgets, one select/confirm/submit, exact pins and cleanup
are unchanged; if the captured context leaves too little room, rendered
candidates are dropped from the end and `truncated` is set. These are synthetic
regression fixtures; no live run is implied by this contract.

**Semantic pin continuity correction.** A live run stopped with `context-changed`
at `readiness` right after a semantic transition whose added keys included
`deviceType`. Settling had accepted the URL with exact equality, while the
readiness pins, the reused cash hints and the rendered page used the cash
presentation comparator, which refuses any `deviceType`/`view` other than
`desktop-web`/`list` even for an unchanged URL. No specific value is claimed.

- For a semantic transition, every later pin uses the exact default comparator
  and requires `current.href === pin.href` and the same document ID, besides the
  semantic acceptance rule. Cash and verified points pins are unchanged.
- `marriottPointsRenderedPage(href, query, mode)` checks the original document,
  ready state, `location.href === href` exactly, and the Marriott origin and
  results path. The copied cash comparator is gone.
- Semantic readiness is not skipped. It samples the new read-only `hints` mode,
  which returns only `{state:'sampled', destinationHint, rateHint}` or
  `{state:'context-changed'}` from the destination field shape and any public
  `/search/availabilityCalendar.mi` anchor, reading no value, label or name.
  The window (15s), samples (30), pause (1s) and capture reserve (18s) and readiness margin (>19s) are those of
  the verified hints, and each sample is followed by the exact pin. Verified
  readiness keeps the ordinary cash hints.
- **Readiness reacquisition.** A failed sample or pin check gets one
  credential-free follow-up read of the tab. It re-pins (two identical reads with
  a 250ms pause, each passing the accepted rule) only when the follow-up shows:
  - a changed href or document, or no document yet, after a pin check that failed
    with `url-changed`, `document-changed` or `document-not-ready`, or after a page
    `context-changed` or row-document mismatch;
  - another document after an injection failure.

  It stops on the unchanged pin (`unconfirmed-change`, or `script-failure` for an
  injection), a cash URL (`cash-reverted`), any URL failing the rule including
  sign-in and wrong dates (`acceptor-rejected`), any other provider-flow failure
  such as origin or account (`flow-error`), and a 4th re-pin (`restart-limit`).
  `readiness` records `reacquired` (0–3), `lastRestart`
  (`href-changed`/`document-replaced`/`document-absent`) and `stop`. Nothing is
  navigated, re-injected after failure or actuated again, and the window, sample
  cap and reserves are unchanged. Ready means one stable pin, both hints on it,
  then the same exact pin; `pointsQuery` is then recomputed for that pin only.
- **No ready observation, no evidence.** Readiness requires more than the 19s
  reserve (otherwise `insufficient-reserve`). If the window expires, the result
  keeps `readiness.state:'expired'` and ends at `readiness` with `timeout`;
  rendered evidence and capture run only after a ready observation.
- **Expired diagnostic.** `expiredDiagnostic` is set only beside that readiness
  timeout. It runs only when readiness expired without a stop, the last coherent
  sample showed the destination and no rate anchor, and that sample's pin is still
  current. On that exact pin (same document, exact href, full accepted target):
  - one rendered `evidence` read, within the 2.5s before the 18s capture reserve;
  - then the existing public context capture, with its own exact before/after pins.

  It never re-pins, acts or navigates, and never sets `pointsRendered`,
  `failureContext` or a success outcome. Statuses: `captured` (both),
  `omitted-size` (rendered only; the context is dropped first for the cap),
  `skipped-reserve`, `skipped-pin`, `pin-changed`, `read-failed`, `timeout` (neither,
  so nothing partial or mismatched is kept). Cancellation and cleanup failure clear
  it.
- **Layout evidence** (every rendered `evidence` read): only inside exactly one
  visible public `<main>`, excluding nav, header, footer, aside, form, dialog,
  search and account contexts.
  - `anchorFamilies`: same-origin anchor counts by fixed path family
    (`availabilityCalendar`, `property` for `/hotels/…`, `search`, `other`).
  - `unanchored`: count and up to 10 tokenized non-anchor labels with a number and
    a points or currency word.
  - `messages`: counts of explicit no-results and unavailable wording.
  
  With no single `<main>`, `region:'absent'` and all zeros: unverified, never
  "empty". No tokens is likewise unverified. Only an observed no-availability
  message supports "unavailable", and only for that query.
- The `evidence` mode is unchanged apart from exact continuity. Validators accept
  exact keys per mode and only booleans in hints.

The public-context capture was already exact. `managedUrlVerified`, native action
limits, budgets, sizing and cleanup are unchanged.

**Next live step.** One run with the existing runner, with no replay and no
automatic retry. If points rate anchors render, the evidence will include
candidate tokens. If readiness expires without a rate hint, that itself is
evidence that points rates aren't rendered on the results page; the next step
would be the property rate page, not another results probe.
