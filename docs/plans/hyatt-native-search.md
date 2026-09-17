# Hyatt native public search investigation

Revision: r3. Status: implemented and frozen; actual-source review and live acceptance pending. The preceding r2 fresh live acceptance failed at settling timeout.

## Objective and evidence

Obtain the actual public Hyatt search navigation and rendered form contract needed
for ordinary dated pricing. The accepted existing-tab reader found `search-term`
(id/name, text input, combobox), date buttons with full English date labels, and
`Find Hotels` on a normally opened homepage that reached `/loyalty/en-US`.
The page uses open shadow roots, including `be-datepicker`. A combobox role does
not prove that a city catalog exists. No Hyatt rate or requested stay is verified.
See `docs/plans/hyatt-existing-entry.md` r1 for the live evidence.

## Scope and behavior

Add one fixed developer operation through the existing authenticated Hotels
transport, requiring Hyatt/profile, explicit installed transport/profile,
public destination text and an explicit existing tab ID. It acts only on the
operator-supplied Hyatt public entry document. The operator owns that test tab;
the operation does not create, query, activate, update or close browser tabs or
windows. The single native form submit may navigate that same supplied tab.
Host close is transport cleanup. There is no active-tab inference or fallback.

Use an isolated Hyatt page operation and the composed-tree traversal/context
rules from the existing Hyatt reader as references. Do not parameterize or alter
the Marriott kernel. Pin the initial full href and top-level document identity;
allow only the known public homepage paths `/` and `/loyalty/en-US` initially.
Read neither account state, credentials, hidden values, frame contents nor closed
shadow roots. Require one visible enabled public text input with id and name
`search-term`; fill the user's full destination once using ordinary input events.
Do not treat a preexisting input value as proof or inspect unrelated field values.

Observe visible public offered options within one bounded readiness period:

- One coherent catalog with exactly one normalized full-place match: select that
  actual option once, verify the accepted public field, then submit once.
- Offered options without exactly one match: return the safe offered labels and
  do not submit. Multiple catalogs, duplicate matching choices, unsafe or
  unresolved declared catalog relations fail; these are not an empty catalog.
- No options after the readiness period, with no visible/declarative evidence
  of a pending or malformed catalog: submit typed text. Immediately before submission, recheck that condition and
  the exact own-filled value. Never switch to this branch after a failed click.

The last branch is a legitimate noncommittal public search, consistent with the
observed semantic-travel placeholder. Output provenance is `offered-option` or
`typed-text`; unresolved is null. A typed-text submission never claims a resolved
destination. `Find Hotels` must be a unique enabled public button. Associate it at runtime
through the nearest common composed ancestor with the input (at most twelve
ancestor steps, excluding document/html/body roots). That ancestor must pass the
public-context rules and contain no other visible enabled public button with the
same normalized label. Ambiguity or no bounded association fails without click.
Record at most one submit acknowledgement. A lost acknowledgement permits bounded
navigation observation, never replay. No calendar, room, account or booking action.
Native current dates apply; requested dates are not accepted or inferred here.
Selection and submit use separate bounded injections with an exact document pin
between them. The selection injection allows up to eighteen seconds, capped by
remaining time, covering two-second input readiness, ten-second option readiness
and two-second accepted-value verification. The submit injection has at most a
two-second internal readiness budget and an eight-second host acknowledgement
bound, both capped by remaining time. Each click checks the deadline immediately
before acting; timing never licenses another fill or click.

## Result and bounds

Use a fixed new Hyatt-native capability, independent of discovery12, Marriott
public2, native5 and global hello11. Old bundles reject before touching a tab.
A 60-second flow deadline covers readiness, selection, submit and settling;
use bounded per-call reads, at most ten seconds for options, eight seconds for
submit acknowledgement and twelve seconds for post-submit settling, each capped
by remaining time. No automatic retry or deadline extension. Record finite stage/reason and
elapsed evidence on failures, with no raw exceptions or private page data.

After the one submit, settle only the supplied tab: two consecutive identical
ready href/document samples, bounded by the operation deadline. Same-origin HTTPS,
no userinfo and a conservative public-character path predicate are mandatory.
Reject account, authentication, reservation, checkout, payment and confirmation
paths; the observed public `/loyalty/en-US` landing path is explicitly permitted.
Do not invent a results path or API. Initial full-document pins remain strict
until native navigation is intentionally observed; never repin a failed selection.

Project the actual resulting public path and bounded query-parameter names.
Export only finite classified calendar-date/count values, and a destination value
only when it matches this operation's typed text or selected offered label.
Redact all other values, omit fragments, and omit unsafe or sensitive parameter
rows entirely while counting them in `rowsOmitted`; their names and values never
appear in the projection. A sensitive name does not discard other useful public
rows. Retained rows plus omitted rows remain bounded by256 total. This clarification
resolves the first actual-source review finding; it preserves the intended privacy
boundary without making unrelated names a whole-projection failure.
Never return the raw href, cookies, document/tab identity or arbitrary query text.

Read the existing unchanged Hyatt public evidence collector once on the settled
result document with before/after identity checks. Its safe controls/links provide
rendered date/guest/destination labels and possible results-surface evidence; do
not introduce broad body text or HTML export. No result proves accepted dates or
occupancy without both URL and rendered evidence. This investigation reports no
price quotes and no account identity, even if controls contain amounts.

## Implementation and verification

1. Persist this plan and obtain root Codex/Claude alignment before source changes.
2. Add source-specific protocol, page operation, flow, URL projection and a small
   documented developer CLI using the existing selected connection and lock.
   Keep browser ownership outside the exact-tab operation and credentials untouched.
3. Add meaningful serialized DOM tests (open shadow controls, own-field proof,
   actual offered option versus typed text, ambiguity/pending refusal, one submit,
   malformed/private contexts), flow tests (exact pins, navigation, no replay or
   other-tab actions, deadlines), protocol/host/worker and CLI tests.
4. Run affected suites, typecheck, Hotels-only build and diff check. Review actual
   changes with Claude. Root installs only the Hotels bundle with protected
   account/connection/shared-runtime hashes unchanged.
5. Fresh consumer uses the documented command once on one operator-owned normal
   test page. Return actual URL projection and public labels/provenance, or an
   actionable finite failure; blocked or empty evidence is not a contract pass.
   Root closes only its test tab and restores prior focus/tab where appropriate.

The next decision uses observed results: if native navigation provides explicit
stay parameters plus rendered proof, design the dated slice from that contract;
otherwise inspect the actual calendar/occupancy interaction next. Do not repeat
passive entry probes or guess selectors/URLs. Ordinary hotel pricing remains
unfinished until a fresh consumer retrieves real requested-date prices.

## Alternatives, risks and recovery

Rejected: Marriott-kernel reuse (light DOM and provider-specific scope), a full
travel sentence that might be ignored by separate date controls, guessed URL/API,
blind catalog requirements, speculative deadline increases, and foreground
fallback in ordinary search. Native website changes can still produce a finite
failure. Reverting this isolated developer capability leaves existing providers
and the accepted read-only Hyatt entry operation unchanged.

Alignment: root Codex and Claude explicitly align on r1, including runtime
composed-ancestor association, separate selection/submit injections and bounded
internal/host timing. The shared-kernel proposal and a release dependency on the
independent Marriott failure were rejected. A separate Marriott diagnostic does
not establish the cause of the ordinary Marriott failure. No unresolved user
preference or new approval is required for the already authorized public-page
engineering test.


## Implementation snapshot

The isolated Hyatt protocol, composed-tree page operation, exact-tab flow, public
URL projection, selected-connection wrapper and developer CLI are implemented.
The authenticated host/worker add only the independent Hyatt-native version1
probe and request branch; global hello11 and existing provider capabilities stay
unchanged. The host method is optional on the TypeScript injected-host interface
for compatibility with provider-only fixtures, always present in the real host;
the Hyatt wrapper rejects a missing method as update-required.

Two stable samples of the original document produce `retained-form`, with CLI
exit1, rather than `native-contract`; pending/loading samples reset settling.
Lost acknowledgement stays `unconfirmed` and never triggers another submit.
Calendar-shaped checkout date keys are eligible for classified date projection,
while checkout transaction/token keys and paths remain rejected. These key-shape
regressions do not assert that Hyatt actually uses those query names.

Initial serialized DOM, flow, protocol and projection tests passed20/20, and the
initial typecheck passed. Production is frozen for actual-source review before
final suites. No browser, provider network, device state, credentials, installation
or commit action was performed by this implementation worker. Live native contract
acceptance and ordinary requested-date prices remain pending.


## Actual-source review corrections

Claude found two blockers in the first frozen snapshot: whole-projection failure
on a redacted parameter name and a false choices-unmatched reason when the
pre-option-click deadline expired. Root and Claude's review directed row omission
with counted bounds and a finite deadline failure; both are corrected before
release. Success page payloads now require empty choices, and typed-text rechecks
distinguish invalid, pending and own-value failures. Post-option transient pending
state may settle only inside the existing two-second accepted-value budget, with
no reclick, refill or typed fallback. Catalog dismissal remains necessary because
filling the full matching place cannot itself acknowledge an offered-option click.
Sensitive native forms are hoisted once per scan rather than repeatedly searching
all elements at each ancestor. Valued-row prioritization and omission of the
entry projection from retained-form outcomes remain optional, deferred notes;
retained-form is explicitly a failure to observe navigation, with CLI exit1.


## Final verification and review

Claude reviewed the corrected frozen eight-file production snapshot against r1
and explicitly approved it with no blockers. Both first-review blockers are
resolved; root independently confirmed the source and hashes. Final serialized
DOM, flow, protocol, host/worker, wrapper and developer CLI tests, including
existing-provider regressions, passed 523/523 with no failures or skips.
`npm run check`, `npm run build:hotel-browser-extension` and `git diff --check`
all exited zero. All eight production hashes still match that reviewed snapshot.

The developer CLI's generic invalid-input message can mention calendar inputs
that this operation does not accept. This wording issue is deferred; it is not
ordinary hotel-tool success. Root-owned fresh live acceptance is still required
before claiming a native contract milestone. No requested-date prices, occupancy
or account identity have been accepted.


## r2 — observed destination in the results path

The fresh Hotels043 native consumer selected the exact offered `Miami, FL, USA`
and acknowledged one submission, then failed `settling/public-url`. A separate
owner metadata inspection of that same task-created tab found HTTPS
`www.hyatt.com`, no userinfo, and decoded public path
`/search/hotels/en-US/Miami, FL, USA`. The r1 path predicate excludes the commas
and percent-encoded spaces. This establishes a validator mismatch; it does not
establish a browser-mode or authentication defect. A subsequent unchanged
read-only existing-tab tool captured Destination Miami, the website-default
September16–17 dates, Rooms & Guests1 Room/1 Guest, Points and Filters controls,
View Rates links and public map hotel labels. Those labels include amounts but
are not parsed/verified requested-date quotes. The owner closed only that test tab.

Keep the original entry path predicate unchanged. Add a distinct result-path
predicate accepting the existing conservative paths plus only the actually
observed `/search/hotels/en-US/<destination>` shape. The destination is one bounded
path segment decoded exactly once, with malformed escapes, slash/backslash,
control characters and residual percent/double encoding rejected. Require safe
public text and a full normalized match to this operation's supplied or selected
destination. Preserve its actual encoded pathname in the projection. Use this
predicate only after intentional native submission, for settled-result guards
and projection validation; initial entry and pre-submit pins stay unchanged.
There is no guessed query shape, broader route relaxation, new read/click, retry,
timeout change or account action. Hyatt capability1 and the envelope remain
unchanged; Hotels0.1.44 ships the corrected implementation.

Root Codex and Claude align on r2. The distinct entry/result predicates resolve
Claude's concern about accidentally loosening entry validation. A generic escaped
segment rule was considered; the narrow observed route is chosen for this
investigation. Other locales remain unverified rather than inferred. Tests cover
the actual comma/space path, normalized own destination, malformed and encoded
separators, different destination/private routes, and unchanged entry restrictions.
Review the actual changed source and run relevant URL/flow/protocol/host/CLI
regressions, typecheck and Hotels build. A fresh consumer must repeat the same
documented native command on a new owned page; r1's failed call and later reader
do not replace this acceptance. Ordinary dated price acceptance remains required.


### r2 verification

The result predicate reserves the `/search/hotels/` subtree for the observed
own-destination route before applying the conservative public-path fallback;
unescaped mismatched destinations and unverified locales cannot bypass it.
Decoded Unicode control characters (category Cc) are rejected, including C1
controls that destination normalization could otherwise remove. The entry
predicate, native actions, timing, capability and result envelope are unchanged.

Claude approved the initial r2 source snapshot without blockers. A final one-line
Unicode control correction is frozen for supplemental review. The affected
Hyatt-native, authenticated host/worker and developer CLI suites passed 253/253
with no failures or skips before that correction; corrected positive and negative
path regressions passed 2/2 afterward. Final typecheck, Hotels0.1.44 build and
whitespace checks exited zero. All eight final production hashes match the frozen
snapshot. No further source edits or broad repeated testing are planned.
The fresh044 live consumer is still pending; ordinary requested-date pricing and
the previously deferred developer CLI wording issue remain unfinished.


### r2 actual review and live outcome

Claude approved the two-file result-path correction and subsequently approved the
final one-line Unicode control-character tightening; root reviewed the actual
source and agrees. The final affected regression run passed253/253; the subsequent
control-character-focused run passed2/2. Final typecheck, Hotels044 build and
whitespace checks passed. These are separate runs, not live price acceptance.

Hotels044 was installed with the shared runtime, account and connection hashes
unchanged. Its installed worker hash matched the reviewed source build; the
manifest matched apart from the preserved device extension identity key. A fresh
consumer repeated the same documented native command on a new owned page. One
actual provider invocation followed a pre-provider local-access retry. It selected
the exact offered Miami, FL, USA and acknowledged one submit, but returned
`timeout` at `settling/deadline` after29.772seconds. Contract and evidence were
null; no requested dates, occupancy, prices or account identity were verified.
A later owner-only path inspection found the expected public Miami results path;
that later state does not establish what prevented readiness during the bound.
Root closed only that test tab. Do not infer a hydration, network, mode or
credential cause, and do not treat later navigation as native acceptance.

Next investigation must distinguish the actual settling conditions before
claiming a readiness fix. The path correction remains based on the prior direct
observation; no deadline increase, submit replay or login follows this result.


## r3 — committed result document readiness

Root Codex and Claude explicitly align on this revision, including the transient disagreement handling and total observation mapping below. Source changes follow this tracked revision.

044 selected an offered destination and acknowledged submit, but timed out in settling. Later path inspection found the expected results URL. No observation establishes the state during the timeout or its cause; do not exclude SPA/document transitions merely from outer timeout because alternating stable sample candidates and bounded read timeouts can produce timeout too.

Correct a source-grounded contract mismatch: post-submit readiness should use an exact expected-href committed document that is interactive/complete, not require all browser tab loading activity to finish. Add a self-contained read-only result readiness injection taking expected href; verify HTTPS exactorigin and exactfullhref internally and return only ready/loading/untrusted with the normal executeScript document identity. No raw href export. Keep initial entry/pre-submit behavior byte-for-byte strict. The post-submit loop AND both result-evidence guards may allow tabs.status loading but must still reject pending navigation, wrong tab/origin/href/document and private/incorrect destination paths. Never repin a changed result guard. Pending navigation/document-loading reset consecutive samples; two identical ready href/doc samples required within unchanged12s and global60s bounds. Keep one unchangedcollector read, all action counts and no replay.

Retain finite last settling observation from existing reads in required nullable diagnostic.settlingState: pending-navigation, document-loading, awaiting-stability, tab-unavailable, read-timeout. Null if no state observed or diagnosticstage differs fromsettling. This is observation, never asserted cause. Keep diagnostic.reason asdeadline/etc so timeout is not mislabeled; CLI prints the validated optional state explicitly aslast settling observation. Successful/completed diagnostic remainsnull. No new DOM/resource/network reads merely for logging. Read-timeout supersedes a prior observation only if a boundedread actually timedout. Unknown/null never proves a branch byelimination. Closedvalidator/counterlimits unchanged, independentHyattcap1to2 for newrequiredfield, globalhello/nativeMarriott unchanged. Hotels045 coordinated byroot.

Acceptance fixtures: loadingtab+interactiveexactdocument succeeds with2samples/onecollector; pendingURL/documentloading nevercollects; exacthrefmismatchinsideinjection refuses; alternatingsamplescannotsettle; resultguardchangedidentityrejects; initial/pre-submit loadingstillreject; post-settleresultguardsallowloadingwithexactidentity; retainedform andsamebounds unchanged; timeoutstatesvalid/null/wrongphase rejected, staleHyattcap1rejectsbeforepage. Appropriate focusedhost/worker/CLI/regressions, typecheck/build and actualClaude source review, thenfreshsameusernativecommand ononeownedpage. Passingnativecontractstillnotordinarydatedpriceacceptance.

No speculativedeadlineincrease, browserrestart/modechange, credentials/authoperation, URLaliases, pricecollector or ordinarysearchchanges. Fixedscope correction+diagnostic should resolveorlocateexistingwaitfailure inoneintegratedrelease ratherthanseparatediagnostic-onlycycles.

During settling, a disagreement between the injected expected-full-href check and the surrounding tab snapshots resets stability and records `awaiting-stability`; it does not terminate a transient navigation. A changed identity after committing to the settled result is terminal in either evidence guard, and must never be repinned. Wrong origin or private/result-destination path remains terminal.

The last observation mapping is total over existing loop outcomes: pending replacement URL → `pending-navigation`; absent/wrong tab ID or non-string URL → `tab-unavailable`; exact committed document not interactive/complete → `document-loading`; first ready pin, changed consecutive candidate or transient same-origin href/document disagreement → `awaiting-stability`; an actually timed-out bounded read → `read-timeout` (only that event supersedes a previous observation). A successful second identical ready sample exits settling. No observed state is null; outside settling the exported field must be null. There are no additional reads solely to populate diagnostics.

Critique resolution: the 044 outer timeout cannot exclude SPA/document transitions or per-read timeout, so its cause remains unknown. Using committed-document readiness is a source-grounded correction, not a claim of diagnosis. The correction applies consistently to settling and both evidence guards while retaining strict initial/pre-submit behavior. This revision changes only the independent Hyatt developer capability, and does not establish ordinary hotel prices.


### r3 implementation and verification

The result-only serialized readiness injection checks exact HTTPS origin and full
expected href and reads only committed document readiness. Initial and pre-submit
readiness helpers are unchanged. Settling and both evidence guards use the new
result check; only the loop resets transient disagreements, while evidence guards
remain terminal on changed identity. The independent Hyatt capability is2; the
required nullable closed settling observation is validated across host/worker and
printed by the developer CLI. No shared source helper, collector, action or bound
is changed.

Initial focused flow tests passed23/23. The expanded serialized readiness,
flow/protocol and CLI run passed29/29; filtered host checks passed20 tests. The explicit bundled worker run
passed2/2. Typecheck found a strict payload string-narrowing error in the Hyatt
flow; that guard was corrected before freezing production. The frozen readiness
and r3 flow/protocol confirmation passed10/10. Final typecheck and whitespace
checks exited zero; all four production hashes match the frozen review snapshot.
The combined Hotels build is coordinated by root after the independent Marriott
writer freezes its source. Actual source review and root-owned fresh live
acceptance remain pending. No further Hyatt source edits or tests are planned
without a new finding.


The root review caught a diagnostic classification edge after Claude approved the
initial r3 snapshot: the existing bounded loop pause could expire and overwrite a
real last observation with `read-timeout`. The corrected frozen flow disables
that classification only for the pause. A deterministic timer/clock regression
shows pause expiry preserves `pending-navigation`; the companion actual bounded
API-read timeout still records `read-timeout`. Both passed2/2. The transient
awaiting-stability assignment also explicitly checks the settling phase.
The last observation may accompany a later public-path refusal; it remains a
prior observed condition, never an asserted refusal or timeout cause. No actions,
reads, retries or timing bounds were added. The corrected final typecheck and whitespace check exited zero; all four final
production hashes match the supplemental-review snapshot. Supplemental review,
coordinated Hotels build and fresh live acceptance remain root-owned and pending.

### r3 final actual-source review

Claude approved the frozen four-file implementation, then separately approved the
final three-line pause-classification and local phase-guard correction. Root
reviewed both actual diffs and agrees. No blocking findings remain for this
revision. The final typecheck and whitespace check passed, and all four final
production hashes matched their reviewed snapshot. The focused readiness/flow/CLI
suite passed29/29, host checks20/20, worker checks2/2, and corrected deterministic
API-read versus pause-timeout regressions2/2; these are separate regression runs.
The combined Hotels045 build and fresh live call remain required. This approval
does not establish a native navigation contract or ordinary dated prices.

Combined Hotels045 build and installation passed with reviewed production hashes,
matching installed worker/manifest and unchanged account/connection/shared-runtime
hashes. Fresh native and subsequent ordinary dated-price acceptance remain pending.

### r3 fresh live acceptance

A fresh subagent used the documented command once against Hyatt045 on one owned
normal Chrome page, after a pre-provider filesystem permission retry. It returned
`native-contract` at `completed`, exit0, after selecting the actual offered Miami,
FL, USA and acknowledging one submit. The tool observed the public results path
`/search/hotels/en-US/Miami%2C%20FL%2C%20USA` and query values checkinDate2026-09-16,
checkoutDate2026-09-17, rooms1, adults1. Other keys kids, rate and accessibilityCheck
were present but their values remain redacted/unverified. Rendered controls
independently showed the destination, full website-default dates and1Room/1Guest,
Currency, Points, Filters, map/list controls, hotel amount labels and View Rates
links. The owner closed only that test tab and restored the prior tab/focus where
applicable. No credentials, login, browser restart or provider retry was used.

This passes the developer native-contract example. It does not validate requested
November dates, currency/unit of map amounts, requested-date prices, points, fees,
account identity, quiet fresh entry or ordinary hotel search. Next work uses the
observed date/occupancy parameters and rendered controls to implement and test a
requested-stay public price slice with explicit unknowns.
