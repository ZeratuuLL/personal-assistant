# Marriott native search contract

Revision: **3.15-marriott-native-search-r4**. Status: jointly aligned, implemented and reviewed; 311 focused checks passed. Fresh live failure-context capture passed, but native search still failed before selection. Ordinary dated prices remain incomplete. Supplements `docs/plans/multi-hotel-search.md` and `docs/plans/marriott-visible-choices.md` revision3.14-r2.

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
