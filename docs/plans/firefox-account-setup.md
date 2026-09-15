# Firefox account setup — E2 revision 1

Status: experiment in progress. The user narrowed E2 after initial implementation:
use the existing isolated worktree for a bold Firefox-only login/reuse experiment.
Do not spend time preserving two browser builds, changing the skill/public tool
interface, or productizing installation before live login evidence. The original
joint design below records the investigated shape; installer/generalization tasks
are deferred. Implements the
user's request to set up accounts through a deterministic tool, opening a login
window only when automatic recovery cannot finish. E1 results remain in
`session-isolation-experiments.md` and `experiments/RESULTS-firefox.md`.

## User contract

Device setup installs the managed runtime if needed and persists each selected
source/profile's browser choice. Existing `flight auth setup/check/login` and
search commands remain unchanged and use that choice. SKILL.md is unchanged;
the user explicitly requested backend-only work.
Existing profiles default to Chrome; Alaska's implementation is preserved.

One device-local Firefox profile and one reusable extension serve all aliases.
Each `(source, profile)` resolves to its own persistent Firefox container. Account
setup reuses a positively verified session, then tries the existing Keychain
credential, then reveals the same container tab for human login/verification.
The tool resumes when the selected account is verified; closing the tab cancels.
No agent assembles login steps and no user runs terminal commands. Credentials
are enrolled through the existing secure native helper when missing.

Routine work uses a headed Firefox kept in the background with minimized owned
windows. Human fallback restores/focuses the live owned tab without restarting
Firefox or discarding session cookies. This is not true headless execution;
startup visibility and focus must be measured rather than assumed.

## Implementation

- Reuse the current account state machine, provider DOM functions and account
  protocol. Port browser mechanics through a Firefox TabsApi adapter, using
  `browser.scripting` with MAIN/ISOLATED worlds and documentId pinning. Never
  replace document pinning with tab-only credential injection.
- Install official Firefox and pinned web-ext into device-local state during
  explicit setup, not an ordinary search. Load the packaged temporary extension
  on managed launches; do not disable signature enforcement. A signed persistent
  add-on is a possible later installation option, not required for this step.
- Keep the managed browser alive across calls. Verify runtime process ownership,
  serialize launches, fail on conflicting ownership, and never stop a normal
  browser or steal an occupied bridge port.
- Firefox has its own connection/token/port/install identifier and an exact
  pinned moz-extension origin. Probe temporary-install UUID stability before
  credentials. If pinning does not work, redesign the authenticated bootstrap
  before using credentials; do not silently accept arbitrary origins.
- Persist the per-profile browser choice privately outside the checkout. The
  CLI and installed credential worker read the same validated choice. Missing
  selection means Chrome; malformed selection fails closed.
- Keep the native K2 Keychain helper and source/profile credential keys unchanged.
  Update only the separately signed JavaScript worker through existing setup.
- Keep Firefox session/account provenance separate from Chrome. An existing
  verified alias identity may anchor first Firefox login, but is not proof that
  Firefox is authenticated. Write Firefox provenance only after positive identity
  verification. Do not silently rebind an alias to a different airline account.
- A first-time alias without a verified identity requires the existing initial
  credential-login proof or a separately explicit fresh human-enrollment flow;
  never adopt an arbitrary preexisting signed-in session.
- Wire existing provider search flows to the selected runtime where compatible,
  but do not claim Firefox fare retrieval verified from public page access or
  account success alone. E2's required outcome is account setup/check/reuse.

## Independent work

Claude implements new runtime/installation modules and their tests in a separate
worktree. Codex implements extension adapter/build, transport routing, identity
binding, CLI/skill wiring, integration and acceptance. Peers review the actual
implementation and exchange focused findings; no concurrent writers to one file.
Runtime exports a validated Firefox connection compatible with the existing
Connection fields plus `origin`, install/start operations, a private profile
selection writer and shared reader. Source files and runtime assets are shipped
in the repository; generated private connection data and browser state are not.

## Verification and acceptance

Before credentials: real Firefox fixture validates MAIN world access, documentId
pinning and stale-document rejection, distinct container storage, stable extension
origin across relaunch, and background window behavior. Unit tests cover wrong
profile routing, malformed local selection, separate provenance, stale runtime
ownership, cancellation and error propagation where appropriate.

Then run ordinary setup for United and Delta with profile `lifeng_wei`, reusing
existing Keychain items. Relay only actual tool readiness messages for human help.
After completion, a separate ordinary auth check must verify the account and a
follow-up call must reuse its session. A fresh subagent reads the skill and calls
the documented tool with a realistic account-setup request; no implementation
hints, browser poking or simulated airline results. Test the current Chrome paths
for regression. Full Firefox search and actual two-account switching are separate
claims requiring their own live evidence; a second real account is unavailable.

## Evidence sources

Mozilla documents scripting support in Manifest V2 and V3, including separate
execution worlds: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/scripting/executeScript
Firefox 153 added documentId targeting: https://blog.mozilla.org/addons/2026/07/23/firefox-153-webextensions-api-updates/

Record outcomes below after implementation. Keep machine-specific session IDs,
absolute scratch/worktree paths and raw process output in the local session record.

## Live evidence and scoped recovery update

Both United and Delta setup completed after human login with account identity
verified on a separate page. A fresh skill-only consumer then reused United's
session in 10.245 seconds; Delta's 22.581-second check returned an unrecognized
page, not verified sign-out. Investigation observed a fully loaded Delta homepage
with an empty idp-login component, no passive dashboard response, and HTTP 401
from the cold dashboard probe. Selecting the tab while minimized did not help.
The existing standalone login route still rendered the expected form.

For this specific empty homepage component, after the existing bounded identity
observation fails, navigate once to the existing login route. Never do this after
positive identity or for a generic unknown page. The existing state machine then
checks identity/form state and, in a recovery operation, attempts the profile's
Keychain credential. No new skill instruction, protocol or public flag is added.
Acceptance requires an ordinary fresh consumer check/recovery after deployment;
this update does not itself prove session persistence or password acceptance.

Session restoration refinement: both Codex and Claude aligned on adding only
browser.startup.page=3 to the managed profile. Corrected synthetic tests with
source tabs closed and no forced kill showed persistent cookies/localStorage in
both variants; session-only cookies survived only with page=3. The retained-tab
variant was discarded because restoring its write URL could re-create cookies.
Allow state writes to settle before the controlled restart. This proves only the
synthetic case. A fresh consumer subsequently passed United auth check after a
clean managed-browser quit and normal tool relaunch in 10.64 seconds, without
human help. The running browser retained startup.page=3 after relaunch.

Live navigation correction: Firefox was observed returning the complete old document immediately after tabs.update without pendingUrl. Explicit AccountTab navigation now waits for a different document ID before initialization or reads; ordinary inspection and credential document pins remain unchanged. A regression first failed with the old ID, then passed with this correction.

Reconnect refinement (both providers aligned): a bridge-only authenticated
handshake took 50.275 seconds, exceeding the ordinary 35-second connection allowance.
Firefox's documented WebSocket failure backoff is a plausible cause, not proven
from that single sample. The persistent Firefox extension now checks only local
HTTP listener availability before opening its authenticated WebSocket, once per
second with one bounded probe in flight. The existing listener returns 404 to HTTP;
no endpoint, credential, account request or new permission is added. Origin/token/
protocol checks remain unchanged. All paths to a Firefox WebSocket use the probe.
The old alarm remains a watchdog; Chrome's existing connection path is unchanged.
Acceptance must measure delayed listener appearance and ordinary tool reconnect.

Readiness retry refinement: the next ordinary Delta recovery reached a login entry but failed on injection before any recorded password action. Read-only readiness now tolerates rejected/empty results during document replacement, as its initializer already did, within the existing deadline. Pinned form actions still fail without replay. Exact live failure location remains uncertain; regression tests cover both transient read forms.

Current evidence: after the reconnect change, a bridge-only check after idle
connected in 1.040 seconds. Claude reviewed the actual reconnect implementation
and found no blocking issue. The full suite passes 317 tests with 90 browser
fixtures skipped; the real Firefox API/navigation fixture also passed. Delta
ordinary recovery remains unverified: it reached the saved-credential path but
failed before a recorded password submission, and another run hit readiness.
No current evidence establishes automatic Delta password acceptance or durable
Delta reuse. Managed launch serialization and installation packaging remain
prototype limitations before promotion; live two-account switching and fare
retrieval are separate, unverified claims in this experiment.

Delta recovery entry refinement: ordinary recovery reached the recognized homepage login entry but its popup stayed unrecognized until the automatic deadline, without a recorded password attempt. For an explicit recovery operation only, a currently recognized login entry now navigates to the observed standalone form. Positive session checks remain first; this does not globally replace the homepage used to check saved sessions.

Latest ordinary consumer evidence: Delta login completed in 71.09 seconds, with a recorded password form action and an independent account check. It briefly displayed human fallback before completing; this is not proof of fully background recovery. A separate check failed in 14.44 seconds on a password page. United later also showed a password page, despite its earlier successful restart check; its ordinary recovery is waiting for human verification. Durable reuse remains unaccepted. Check-time Delta login navigation may itself affect session state, so the failed check does not establish provider session expiry.

Check navigation correction (Codex and Claude aligned): the empty-home fallback must receive the account action and skip standalone login navigation for check/diagnose. Only explicit recover/manual may use it. This supersedes the earlier unrestricted empty-home fallback: unavailable identity and an empty widget do not authorize a check to enter a route with separate guest cleanup. Tests must verify no login-route visit or password action during the failed observational check, while explicit recovery still works. After installation, ordinary login/check/check will measure reuse; a changed result is evidence, not by itself proof of the prior failure cause.

Connected recovery contract (Codex and Claude aligned): after the full bounded check observation leaves Delta identity unavailable and the page unknown, the same document-pinned empty-widget detector may return login-required / SESSION_UNCONFIRMED, with lastPageState unknown. This permits the ordinary login wrapper to attempt its single existing Keychain recovery. It does not navigate or send credentials during check; generic unknown pages and transport errors remain terminal. Late authenticated or explicit signed-out evidence wins. Residual risk: unavailable identity may mask a live session, so a recovery request can redundantly attempt login; this is not proof of expiry or of a durability fix.

Verification of the check/recovery correction: type checking and 49 focused tests
passed. The packaged isolated browser fixture also passed, including no login-route
navigation or password action on the empty-home check, precise recovery mapping,
explicit credential recovery, account switching and cancellation. This remains
synthetic evidence. Deployment to the managed Firefox is pending completion of
United's active human-verification request; live Delta login/check/check remains
outstanding.

Closed-window recovery: live inspection found the managed Firefox process running with zero browser windows. A normal tool call failed before navigation, so its human fallback could not appear. The Firefox adapter must recreate one minimized, unfocused blank normal window only when no normal window exists; then normal container-tab ownership and explicit human focusing apply. Reuse existing windows unchanged. Verify absent-window recovery and existing-window reuse in tests, then confirm the ordinary login tool opens and focuses its owned United tab.

Latest live follow-up: after the expired United request, a fresh ordinary manual
login initially failed because Firefox had no windows. The adapter fix restored
a window on the next call. Metadata confirmed the United tab active, complete,
and its normal window focused. The user completed login; the tool verified the
account and verified it again on a separate page. This establishes recovery from
zero windows and that login invocation, not longer session lifetime. The
Delta-specific check-navigation defect does not explain United's short reuse
period. A fresh ordinary consumer is now checking both sources again.

## Current objective: end-to-end search time (L1 measurement discussion)

The user confirmed the latest Delta recovery included another manual login.
Firefox has not demonstrated longer sessions; session longevity is no longer
this experiment's target. Focus on elapsed time from the ordinary search tool
call to useful verified results. Keep existing source/profile routing and
credential recovery; do not introduce another authentication design.

First measure fresh United and Delta one-way searches through the skill and normal
tool, using the same route, date, passenger count and nonstop/Main restrictions.
Exclude cache hits. Record wall time, output coverage, errors and human fallback;
a faster incomplete response or a login-only success is not a successful search.
Historical Chrome timings are context, not a controlled comparison. Discuss the
smallest matched Chrome baseline with Claude before new benchmark code or major
optimization. Preserve existing browser state and avoid concurrent account work.

L1 revision 2 — jointly aligned by Codex and Claude: first obtain valid ordinary
Firefox captures with bounded diagnostics. Then compare matched fresh queries
using the same code and logical profile, serially selecting the installed Chrome
control under the profile lock and restoring the exact prior transport selection.
Do not create an alias that lacks credentials/binding. Start with two pairs per
source, expand to five only if stable and promising. Report raw tool wall time,
explicit human wait separately, every failure and completeness limits; do not
claim statistical significance from a small sample or historical unmatched runs.

Initial L1 evidence: United failed in 27.56 seconds while results were loading;
Delta failed its account observation in 22.61 seconds. These are failure latencies,
not speed gains. A bounded United diagnostic reproduction confirmed correct URL
route/date/passenger fields, a temporary missing page heading, then sustained
results-loading. The reader retained the earlier mismatch after later waiting
states, masking a loading timeout. A longer read-only observation will determine
whether results finish beyond that cutoff before changing the loading allowance.

L1 bounded diagnostics found that a separate background United page completed
loading within 15 seconds; a normal tool retry then captured verified fares in
31.7 seconds of harness execution. Do not increase the loading deadline based on
this evidence. Delta's ordinary search reproduced the known empty homepage login
widget with unavailable identity; its two search drivers omit the existing
read-only recovery-entry detector used by the login command. Wire that detector
into both drivers so this exact case returns SESSION_UNCONFIRMED through the
existing outer recovery flow. Other unknown layouts remain terminal; no check
navigates to login, submits credentials or claims sign-out. Regressions must test
both entry points and known/unknown page shapes, then repeat the ordinary live
search. This is consistency with the existing account contract, not a new login
mechanism or session-duration claim.

The next Delta consumer reached verified account access after a visible
verification phase, resumed search, then failed in form injection. Total wall
171.67s; no fares. Human participation is not independently confirmed in this
sample, so record the visible fallback phase rather than asserting password-only
recovery. No login process remains pending. United's matched control can proceed
independently; Delta does not yet have a successful Firefox timing sample.

United's stale-error correction was implemented independently by Claude and
integrated while preserving the newer document-navigation regressions. Current
worktree typecheck and 25 focused United/Delta tests pass. The Chrome control
required a packaging version bump to activate changed code through its existing
update page; same-version activation intentionally does not reload. Both browser
bundles were built from the same source. The Chrome SEA–LAX November17 control
reached human verification and was cancelled at 99.6 seconds, with no fares. This
is a censored failed unattended sample, not comparable successful-search time.
The original Chrome extension code was reactivated and the exact Firefox profile
selection restored. Do not request more human login solely for benchmark samples.
A final repeat-consumer United November18 sample will record full command wall time.
Delta form injection remains unresolved. The experiment has not demonstrated a
speed advantage; no production adoption or completion claim is justified.

Final bounded sample: the repeat consumer's fresh United SEA–LAX November18
request failed in 28.69s, exit47 SEARCH_TIMEOUT, still at results-loading. No
human prompt occurred. Account check completed at4.998s and search navigation at
5.892s; 96 browser calls,14.955s polling. The corrected error now reports the
current loading timeout rather than the discarded query mismatch. This is not a
successful search or a speed gain. All benchmark processes have ended; no human
action is pending. L1 measurement remains inconclusive and Firefox remains
experimental. Next work, if pursued, is a bounded diagnosis of cold result loading
and Delta form injection; do not restart session-lifetime experiments or claim
that a larger timeout alone improves performance.

## Active repair follow-up (L1r3, within the existing design)

The user explicitly requested fixing the United loading timeout and Delta form
execution failure. A failed measurement is not a stopping point for these defects.
Keep the public tool, account checks, container routing and saved credentials.
Investigate United on one cold query beyond the current 20-second loading cutoff
without resubmitting, to distinguish a premature cutoff from a stalled page.
Exercise Delta's fixed search form in real Firefox and capture reduced failure
causes from an ordinary request. Repair demonstrated causes; retain origin,
document, account, query and complete-fare validation. Do not repeat uncertain
form/password actions. Add focused regressions and then require successful live
ordinary-tool searches from a skill consumer for both sources. No Chrome baseline
or additional login solely for benchmarking is needed to repair Firefox.

L1r3 United evidence: a single fresh December3 SEA–LAX page was observed without
resubmission under a diagnostic-only60-second initial read limit. Navigation
finished at5.506s; complete rows arrived at30.318s (24.812s later); complete
capture and final account check finished at38.015s. The production20-second
initial cutoff would abandon this usable page. Give only recognized initial
results-loading a35-second maximum from the start of that read; retain the
20-second allowance for unrecognized/mismatched pages, the existing expansion
confirmation budget,5-second ordinary reads/panels and120-second operation cap.
Do not restart the budget on each poll or resubmit the search. Preserve full
query, fare, count and account checks. Regression: loading that completes after
25seconds succeeds; endless loading still stops at the fixed deadline; permanent
query mismatch retains its prior bounded failure. This is a reliability fix, not
a claim that waiting longer makes the airline faster.

L1r3 United verification:22focused regressions and type checks pass. A fresh
skill consumer fetched December4 SEA–LAX Main/nonstop one-way options live in
38.79seconds, without a login prompt, after a sandbox authorization-context
rejection on its initial help command was resolved through normal approval.
UA2741,UA5645,UA4796 offered Economy Standard at USD209per person. This validates
the ordinary tool with the loading fix; it does not prove longer sessions.

Delta repeated the post-login form failure: recovered account and separate reopen
verified, then a form injection stayed pending until the6-second host deadline
closed the tab. Earlier form injections returned normally; no immediate document
rejection was observed. Peer testing now targets delayed content-page timers.

Inherited the Chrome PR U96 review fixes (fromf1d985b) in the shared host and
recovery text, preserving Firefox origin selection. The failed patch applicability
check made no changes; two targeted edits retain Firefox-specific transport code.
The loopback host regression accompanies those edits.

## Observation revision L1r4 (planning)

The user rejected choosing a35-second loading cutoff from one successful sample.
That L1r3 allowance is superseded for the Firefox experiment: measure search
completion before choosing deadlines. L1r3's result remains historical evidence,
not a latency distribution. The Chrome PR is separate and unchanged.

The Firefox build will select an internal search-observation policy for the
ordinary United and Delta DOM tools. Disable terminating search deadlines at all
layers: operation, loading/panels/form, owned-tab readiness/injection and the
host's pending-search timeout. Use explicit absence of a timer rather than a
large numeric duration. Keep cancellation, connection loss, permissions, origin,
document, account, query and complete-result checks. Do not repeat uncertain
clicks/submissions or accept partial results. Connection handshakes and account
recovery retain their existing policies; measure and label those separately.
This does not measure an uncensored authentication-time distribution.

Record actual nonnegative safe-integer phase durations without five-minute
clamping/rejection. Keep diagnostic payloads fixed in shape and byte-bounded.
Record partial milestones on explicit failure. Persist whole-tool outcomes and
elapsed times in local experiment results; interruption is unfinished/censored,
never success or a completed slow search. A small serial pilot with fresh dates
is descriptive only; do not infer percentiles or a browser speed advantage.

Delta's current two-second picker timer returns waiting rather than failing the
search. Keep it for the first observation to avoid combining latency measurement
with the proposed synchronous-picker optimization. Its content timer outlived a
six-second injection deadline live; controlled Firefox fixtures did not reproduce
the hang. Timer deferral remains a hypothesis.

Acceptance: delayed loading and panels can pass former deadlines; cancellation
still closes only owned tabs; wrong query/account remains refused; default Chrome
behavior stays bounded. Run focused regressions and fresh ordinary-tool searches
through a skill consumer. Preserve all outcomes, including login fallback and
failures. No skill/CLI redesign, installation packaging, account redesign or
production timeout choice in this revision. Codex proposes this revision; Claude
review/alignment is pending before source changes.

L1r4 alignment: Codex and Claude explicitly agree on the resolved revision.
The active host is `packages/credential-worker/src/extension-host.ts`; the legacy
bridge's55-second operation timer and45-second sweep are outside this path and
stay unchanged. Enable unbounded owned-tab search observation only after initial
account verification, and restore ordinary account handling before final account
verification. The current host's150-second search timer is disabled only for the
pinned Firefox connection and the two active search actions. Connection/hello
policies remain. Metrics must preserve actual durations, including existing
clamps as well as wire validation. Source implementation may now proceed.

L1r4 implemented in the Firefox build. No public timing flag or skill change.
Focused verification:56 driver/host tests,13 timing/Delta tests, and2 readiness
tests pass. The actual serialized page parser passes6 browser fixtures, including
a panel completing after6.2 seconds and observer cleanup on page closure.
The first browser-fixture attempt could not launch the absent test download;
using installed Chrome exposed a stale count-error assertion and a fixture
hitting its test-run budget. The assertion now checks the current complete
count diagnostic, and the controlled fixture has a separate60-second test
budget. All6 then passed. These are fixture limits, not live search limits.

First ordinary skill-consumer sample: United SEA–SFO December8, one adult,
nonstop/Main, normal cache miss, success in77.92seconds;6 options, first3 shown,
Economy Standard USD129 each. No human prompt. Browser milestones: account check
10.604s, navigation15.993s, outbound capture61.639s, final account check74.551s.
Thus capture after navigation was45.646s, not77.92s.69 page calls. Local validation
was also running during this first sample; record host load as a confounder.
Delta on the same date reached human verification; its request remains pending.
Do not count a pending authentication wait as completed search latency.
Additional dates are paused after that call for a requested rebase.

Chrome PR4 was squash-merged into main at2402657. Preserve this Firefox checkpoint
before rebasing only the Firefox commits after6999ee9 onto that new main. The
already inherited Chrome review fixes must not be duplicated or discarded.
Do not rebase or reload the extension during the active verification request.

Final L1r4 standard validation:342 passed,92 opt-in tests skipped,0 failures;
all6 separately invoked panel browser checks passed. Typecheck and diff checks
passed. The Delta verification request is still pending; this is an experimental
checkpoint, not completion of the Delta repair or proof of a latency distribution.

## L1r4 correction and status-message repair

The earlier pending-verification entries above were inaccurate: Delta had verified
its account, independently reopened it, and resumed search while the console still
showed the old verification prompt. The December8 call ended in `cancelled` after
684.28seconds, with no fares. Browser milestones were account-before1.277s,
navigation2.774s, and form-ready576.562s. Authenticated search ran584.660s after
recovery resumed. Human participation is not confirmed. Neither testing agent
intentionally cancelled; the cause of that browser cancellation is unresolved.
A results tab remaining afterward does not prove it was the owned search tab.

Small repair: after the adapter completes verified login during an ordinary
search, print a concise account-verified / continuing-search notice. This must
supersede a preceding human-verification prompt, and must never print when login
or its independent verification fails. It must not claim that a person completed
verification. Session reuse and ordinary cache hits remain quiet. Verify ordering
and failure behavior with the existing recovery tests, then run an ordinary
fresh-consumer Delta request to observe its actual outcome. This does not alter
search timing, credential handling, tab ownership, or the skill interface.

The Firefox checkpoint has been rebased onto the merged Chrome main. Runtime
source content is unchanged by that rebase. A separate synchronous airport-picker
experiment remains proposed and unapplied; peer alignment is pending. Continue
local diagnosis with finite, value-free tab lifecycle and injection timing data.

Recovery-status repair verification: typecheck and18 focused recovery/host tests
pass, including prompt supersession ordering and failed-verification silence.
A fresh ordinary Delta consumer is running; no retrieval pass is claimed yet.
The fresh December10 SEA–LAX Delta consumer observed the old readiness notice,
then the new verified / continuing-search notice after independent account reopen.
It correctly reported no current human action. That verifies the status repair
live, but the flight search remains unfinished. A bounded local trace records a
20.927-second form injection, followed by a pending one; a read-only probe found
a complete hidden document and a primed destination picker with no options and
no explicit loading/error/empty-result notice. This is evidence of a form wait,
not proof of its underlying cause or a login/session-lifetime measurement.
A later trace showed the pending calls did eventually return:56 completed form
steps, the slowest38.840seconds, followed by repeated waiting results at roughly
2.9seconds each. No search submission or tab removal had occurred by that sample.
Thus the current problem includes absent airport options; removing our timer
alone is not yet proven to resolve it.

Claude reviewed the actual recovery-status change and approved it with no blockers.
The fresh Delta request was deliberately interrupted after17m35s with no fares;
this is a censored experiment, not a timeout or a completed latency sample.
The next local diagnostic will distinguish airport-input priming from the source's
predictive lookup: a fresh owned search-form tab, continuous finite request/event
and option-count observations, no account contents and no flight submission.
An in-page two-second timer is not an upper bound on execution; page timer delay
and browser dispatch remain separate hypotheses until measured. Synchronous
polling remains unapplied because absent options may have another cause.
The targeted background diagnostic returned a matching destination airport with
the existing native value setter and plain input event. Continuous observation
recorded the predictive request, HTTP200, and matching option about0.3seconds
after input. A second fresh tab entered the code roughly250ms after picker open;
that also returned HTTP200 and a matching option about0.6seconds after input.
Neither trial focused the input, selected an airport, or submitted flights. Both
owned diagnostic tabs and all temporary observers were removed. These isolated
destination tests do not reproduce the full search's stalled second picker, so
neither a new focus event nor synchronous polling is justified by them yet. The
next diagnostic should follow the complete origin-to-destination preparation
sequence while suppressing the final flight submission. No production parser
change has been made on the basis of these observations.

## P1 — recover a missed Delta airport lookup

Objective: an ordinary search must recover when its first airport input event
produces no options. The complete origin-to-destination diagnostic reproduced
this: origin lookup returned HTTP200; the destination's first input started no
predictive request. Replaying that same input event once started a successful
lookup. A second diagnostic replayed immediately after the first empty form wait
and also completed preparation, without submitting a flight search. That wait
took31.630seconds despite its existing two-second page timer; timer/dispatch
latency remains unresolved and is not changed by P1.

Expected behavior: preserve initial priming, then allow one extra same-value input
event on a later form pass. Require the same validated query, origin/path, unique
active picker, label and value, an unpicked input and zero visible options of any
kind. Mark the replay consumed before dispatch. Bound extra replay per field and
owned search document, including when its input is remounted. A remounted input
still receives its normal initial priming. Existing unique exact-option selection,
form submission and credential behavior remain unchanged. No new public flags,
network observers, search deadlines, focus changes or keyboard simulation.
A slow in-flight lookup can receive one redundant same-code input; it is a
read-only airport lookup, and a production network observer is not justified.

Claude reviewed P1 as sound/minimal and recommended the document-level bound;
Codex accepted that recommendation and the stricter zero-any-options condition.
Both providers explicitly align on final P1 after the first-empty-wait result.
The change
is in the shared Delta parser on the Firefox experiment branch; the installed
Chrome extension is not updated. Validate missed first input recovery, no third
replay, remounted inputs, late options, unchanged/changed query guards, and no
repeated option clicks in serialized browser fixtures. Then use a fresh subagent
with just the skill and ordinary tool for a new live Delta search. Diagnostic
form readiness and fixture success are not flight-retrieval acceptance.

P1 implemented with an explicit ambiguous-input refusal. Typecheck passes;
8 focused form tests pass, including both serialized browser tests, and18 focused
form/recovery tests pass (6 overlap). Firefox was rebuilt and its managed add-on
reloaded. A fresh skill consumer is running December14 SEA–LAX, Delta, one adult,
nonstop/Main, normal cache behavior. Live retrieval remains pending. Claude is
reviewing the actual implementation and new regression test separately from its
plan alignment.

Claude reviewed the actual P1 implementation/test and approved with no blockers.
The fresh ordinary December14 consumer did not pass:111.32seconds, cache miss,
SESSION_UNCONFIRMED, no fares. Recovery recorded a password-form action and account
verification, but independent reopening returned login-required/unknown-page;
no human readiness message appeared. No search preparation began, so this run
cannot validate P1 live. Investigate the existing account diagnostic before any
further password attempt; the empty homepage component does not prove expiry.

The existing credential-free account diagnostic returned unknown after21.406s:
no passive dashboard response, while the cold direct dashboard request had an
HTTP error. A fresh owned hidden homepage observed without direct requests later
received Delta's own authenticated response at36.007s. Its login component was
still empty. This establishes that the empty component can coexist with a valid
account and that this observation took longer than the current check window; it
does not isolate direct-probe side effects from timing. A second diagnostic now
runs the ordinary initial identity routine, then observes that same tab longer
without more direct requests or passwords. A Firefox-only read-only verification
policy is under joint review; no P2 source change yet. Keep credential submission,
positive sign-out/challenge handling, exact identity proof and cancellation
separate from this observation. Chrome remains unchanged.

## P2r2 — Firefox Delta read-only account observation (aligned)

The second diagnostic followed the normal initial identity routine, including
its cold reads, then kept observing the same hidden homepage. The direct channel
remained HTTP-error/unavailable; the page's own authenticated dashboard response
arrived at24.997s. No credentials or login navigation occurred. Both samples
exceed the existing20s check window. Do not generalize them into a timing
distribution or an account-session lifetime.

Proposed scope: Firefox Delta checks only, including search entry, independently
reopened verification and final account check. An internal observation option
keeps passively waiting on an unknown/signed-in/bare-login-entry page with inconclusive identity,
without a terminating identity deadline. Retain the initial read routine; do not
repeat direct probes in that wait. A verified exact identity can proceed; an
explicit signed-out response, actual credential-input controls, verification/error,
cancellation or disconnect retains its existing terminal behavior. An empty
unknown widget alone does not authorize credential recovery in this mode.
A forever-unresolved page stays observable until cancellation, with no expiry
claim. This is an experimental limitation, not a completed unattended fetch.

Reuse existing owned-tab observation/cancellation and the host's null deadline
for standalone Firefox Delta check actions only. Initial tab bootstrap and
connection handshake remain bounded; credential submission and human handoff
budgets, Chrome, United and the inactive Delta response experiment stay unchanged.
Use a shared Delta check helper for initial/final active DOM-search checks and
performAccount check. Keep all account proof, origin/document and cleanup guards.
No public flags, new protocol messages or cancellation mechanism.

Acceptance: controlled late passive identity after the former20s window; exact
identity mismatch rejection; explicit sign-out, usable login, verification/error
handling; cancellation/cleanup with no credential retry; unchanged Chrome bounds;
then a fresh ordinary-tool Delta consumer returning actual fares. Current P2
status: Codex aligns on this proposal; final Claude alignment is pending before
source changes. The P1 parser/status fixes remain approved and regression-tested.

P2r2 critique resolution: a bare login button could also precede session restore,
so it cannot end Firefox observation. A guest page with no conclusive response
or credential inputs can remain unresolved until cancellation; record this
experimental limitation instead of claiming production-complete recovery. The
existing cancelled result maps to nonrecoverable LOGIN_CANCELLED; make its
diagnostic text neutral about cancellation, not expiry. The standalone host
default is75seconds, distinct from the150second Chrome search allowance.
Both are retained except the specific Firefox Delta check pending timer.

Codex and Claude explicitly align on final P2r2; implementation is authorized
within the existing experiment. All diagnostic owned tabs/hooks are cleaned up.

P2r2 is implemented. Typecheck and106 unique focused account/recovery/search
regressions pass. The first batch had one missing import in a new test; that
import was corrected and the entire affected13-test file passed. Tests explicitly
cover delayed proof at standalone/reopen and both initial/final resumed search
checks, canceled observations without login, and unchanged bounded Chrome checks.
Firefox was rebuilt/reloaded. A fresh skill consumer is running December15 SEA–LAX,
Delta, one adult, nonstop/Main, normal cache. Claude subsequently reviewed the
actual implementation and tests with no blocking findings; targeted confirmations
closed all review questions. No live P2 retrieval pass is claimed yet.

## Latest live outcome and review disposition

The December15 ordinary consumer passed account verification and form submission
and navigated to the results URL, but no fares were returned. Read-only inspection
found a completed HTTP200 document containing an Akamai protection container and
branding, no flight application, route controls or visible verification prompt.
The existing loading loop classified the absent controls as query-mismatch. The
investigator ended this single cache-miss request after875seconds; it returned
LOGIN_CANCELLED after SIGINT. This is a censored observation, not a search timeout,
a measured completion, an expiry finding or a request for human login.

P1 and P2r2 code reviews are complete with no open findings. Their focused checks
pass, but Delta retrieval and a Firefox speed advantage remain unverified.
A proposed P3r1 detector would map the observed replacement protection document to
ACCESS_CHALLENGE. Review identified that such a document may auto-clear; this run
does not prove it can never transition to results. Firefox has no normal loading
recognition deadline to reuse, and the user has explicitly rejected an arbitrary
cutoff for the experiment. The proposal therefore remains unimplemented and is
not jointly aligned. Before choosing a terminal response, distinguish explicit
provider rejection from a self-clearing protection state. Do not infer an expired
account or ready human verification from this hidden protection shell.

### P2r3 — expose an observed Delta login entry (aligned; implementation pending)

The P2r2 check can wait indefinitely when Delta displays its real in-page login
button but has not opened credential fields. A live diagnostic opened that exact
button once during each of two checks; actual password controls then appeared and
the ordinary recovery path started. An unavailable identity or empty widget still
does not establish sign-out.

For Firefox Delta checks only, recheck passive identity before acting. When it is
still unavailable and the exact page state is `login-entry`, open the existing
same-document control once per check through
`owned.run('ISOLATED', accountPage, 'delta', 'open-login')`. Never use
`AccountTab.openLogin()` here: that navigates to the standalone login URL. Require
`submitted` from the guarded click; otherwise return `contract-unobserved` without
retrying. Continue observing until exact matching identity, an explicit credential
form/verification/error state, or cancellation. No new observation deadline,
credential submission, sign-out, or account adoption is allowed during a check.
Unknown/empty widgets stay passive. Matching/wrong/unbound identity takes precedence
over opening the control. Initial, reopened, and final checks share this helper;
one click per check can mean up to three across the whole request. Chrome and
United behavior remain unchanged.

Codex and Claude Code explicitly align on P2r3. Claude required the same-document
DOM route and a regression asserting no standalone navigation; both are included.
Acceptance: focused tests cover one opening, actual credential transition, proof
precedence, guarded-click failure, passive unknown state, cancellation and the
shared call sites. Then a fresh subagent uses the skill and ordinary tool for a
live Delta search; fixtures alone cannot establish retrieval success.

A separate deployment defect was also found: the shared installed hotel worker
supported Chrome recovery but omitted Firefox transport selection. It reported
successful Chrome authentication while the caller checked Firefox. A temporary
combined build preserves the unchanged hotel entry/recovery modules and uses the
Firefox extension recovery path. The signed worker-only update leaves the native
helper unchanged. This fixes the installed combination for the experiment; general
cross-worktree worker capability negotiation is not implemented, and future setup
must preserve both sets of recovery modules. This finding invalidates interpreting
the affected recovery/reopen mismatch as evidence of Firefox session expiry.

P2r3 implementation is installed in the managed Firefox extension. TypeScript
checking passed, along with 42 observation/routing/recovery tests and 47 existing
account-flow tests. A fresh skill consumer is testing a new December 17 SEA–LAX
Delta Main/nonstop search with normal cache behavior. Code review and live result
are pending; this is not yet flight-retrieval acceptance.

Claude Code completed actual P2r3 code review with no blockers. The suggested
explicit DOM-path/no-standalone-navigation regression is present in
`packages/browser-extension/test/delta-session-routing.test.ts`; it checks the
`accountPage` invocation and rejects a login-route navigation. Live retrieval is
still pending.

The December 17 fresh consumer reached the intended fallback through its ordinary
search call: cache miss, actual password-form evidence after 36 seconds, then
credential recovery and human-login readiness after about 115 seconds total.
Read-only inspection confirmed the tool-owned Firefox tab was active, visible and
focused on Delta's login page, with real login controls and no protection shell.
The same request remains pending for human completion. No fares have returned;
this demonstrates the fallback transition, not successful retrieval or automatic
password acceptance.

The first December 17 consumer eventually exited `LOGIN_INCOMPLETE` after the
15-minute human fallback expired (1018 seconds total). On the user's return, an
explicit interactive login was opened. Its human-ready signal initially exposed
the homepage without opening its known login control; the investigator opened that
control once and activated Firefox. This is a remaining manual-login usability
defect, so that opening is not unassisted acceptance. After the human signed in,
the tool automatically verified the account and a reopened tab, then exited 0.
No terminal input or chat message was needed by the tool. The agent failed to relay
completion promptly because its turn had ended while the process was still running.
The original consumer is now repeating the same search with normal cache behavior;
the parent stays active to receive completion. This isolates a missing agent
follow-up from a missing tool-side login signal.

After the successful manual login, the consumer repeated the same search. It passed
authentication and form preparation, then again received the protection-only
results document. Aggregate read-only counters showed 11 resources and no resource
completion after the first second of a document older than five minutes. There
were no flight rows or login prompt. The investigator ended the observation with
one interrupt after 534 seconds: censored duration, not successful latency, a new
timeout, or another sign-in failure. The request and owned tab are no longer active.

A narrowly scoped manual-readiness repair (M1r1 proposal) has been discussed with
Claude: prepare the known in-page login form before announcing readiness for
Firefox Delta explicit manual login. No M1 source changes are made. Final design
must preserve wrong-account manual correction, share the existing manual lifetime
across preparation and interaction, and keep Chrome/United/recovery behavior
unchanged. This is separate from automatic login detection, which succeeded live,
and from the unresolved post-auth protection document.

## B1r2 — reversible hidden-page timer observation

Status: B1r2 explicitly aligned by Codex and Claude Code; device observation ready.
Objective: measure whether background timer scheduling contributes to Firefox
account/form latency. This does not claim that scheduling causes Delta's protection
document or that Firefox provides longer sessions.

The independent disposable Firefox fixture compared four configurations on an
inactive tab in a minimized, unfocused window. In a three-second sample after
35 seconds, default timers ran at approximately 1 callback/second, while the
combined settings ran at approximately 9.67 for a requested 100 ms interval.
All late animation samples contained zero callbacks. Those short samples do not
establish indefinite rates or complete animation suspension; rates used nominal
sleep durations. Mozilla's inactive refresh driver doubles its tick interval, so
sparse late animation callbacks are expected. The frame-rate preference controls
the starting interval, not a sustained hidden rate.

Chosen experiment: keep product source unchanged; cleanly stop only the idle
managed Firefox, back up its `user.js`, and record the original persisted lines
for three preferences, including absence. Append values of zero for
`dom.min_background_timeout_value`,
`dom.min_background_timeout_value_without_budget_throttling`, and
`dom.timeout.throttling_delay`. Restart using the existing launch-only
`ensureFirefox`; do not call `installFirefox`, which rewrites preferences.
Preserve the extension origin pin, all containers, cookies, and other preferences.
No hard termination, visibility spoofing, new access method, or search deadline.

Rollback cleanly stops this browser, restores the backed-up `user.js`, and changes
only those three entries in `prefs.js` back to their original lines. Previously
absent entries are removed, restoring default resolution. Retain every other
persisted preference and session update. Refuse to overwrite independently changed
`user.js`. Restart using the same launch-only routine. This avoids rolling back
other browser state with a whole-profile or whole-preferences snapshot.

Verification: a fresh subagent reads the skill and makes the ordinary Delta
SEA–LAX December 17 one-way, adult-one, nonstop Main top-three request with normal
cache behavior. The previously unsuccessful request has no fare cache. Measure
account/form/retrieval stages and check background window/tab metadata. A human
fallback remains valid if actually needed, but is not a successful fare result.
An investigator-interrupted dormant protection document is censored, never a
successful latency or an invented timeout. Record the actual response and human
intervention. One improved sample cannot establish a timing distribution or
causality. Restore settings if no useful gain is observed or CPU use is excessive.
Any permanent default change needs separate code review and live acceptance.

Alternatives: changing the initial throttled frame rate did not improve the late
sample; visible windows violate routine background expectations; the existing
response observer still depends on the same Delta search navigation. Defer these
alternatives rather than treating them as proven solutions.

Reference code: `packages/browser-extension/src/firefox-runtime.ts` launch and
preference writer; `delta-dom-search-flow.ts` stage timings. Local probe and
rollback scripts and raw fixture output remain ignored scratch. Primary evidence:
[Mozilla preference definitions](https://github.com/mozilla-firefox/firefox/blob/main/modules/libpref/init/StaticPrefList.yaml),
[timer activation](https://github.com/mozilla-firefox/firefox/blob/main/dom/base/TimeoutManager.cpp),
and [inactive refresh scheduling](https://github.com/mozilla-firefox/firefox/blob/main/layout/base/nsRefreshDriver.cpp).

Codex accepts B1r2. Claude accepted the experiment's scope and requested explicit
absent-preference rollback and graceful shutdown. This revision includes both and
corrects the distinction between launch-only `ensureFirefox` and `installFirefox`.


Claude confirmed B1r2 with no remaining blocker after reviewing exact absent-line
rollback, waiting for launcher and browser exit, and the launch-only restart path.

B1r2 live observation: a fresh skill consumer made the ordinary uncached request.
It reused the session with no human prompt and loaded the results document about
11.6 seconds after operation start, inferred from document age and observation
time. The preceding default-settings attempt reached that document at about
89.2 seconds by the same inference. This is a descriptive sequential comparison,
not a controlled speed estimate. Both received the empty protection document.
The new call was interrupted once by the investigator after180.947 seconds,
exit20; no fares. The host cancellation omitted detailed stage timings, so exact
account/form phase durations are unavailable. Hidden/inactive/minimized metadata
was confirmed. The three preferences were restored after this experiment; no
product default or credential change was made. The timing gain is worth further
investigation, while Delta Firefox retrieval remains unaccepted.

Rollback note: web-ext regenerated user.js with extra launcher preferences, so
the initial whole-file hash guard correctly refused replacement. Reconciliation
verified all original managed values, preserved generated additional entries, and
removed/restored only the three experiment keys in both files. The original
absence of all three entries was verified after restart. No session reset.

## C1r1 — native headless compatibility probe (exploratory)

The peer's disposable native-headless fixture showed approximately60 animation
callbacks/second and10 timer callbacks/second in an active, normal logical window,
including a sample after35 seconds. An inactive/minimized logical window remained
throttled. No desktop window existed and no visibility property was spoofed.

Next, the investigator temporarily restarts only the idle managed Firefox with
its native headless flag, preserving the same profile/extension. A temporary
addon-local wrapper makes only the selected Delta container's new tabs logically
active, and normalizes the virtual window. Product source remains unchanged.
Use the normal auth-check and search commands to investigate provider compatibility;
this investigator-assisted configuration is not fresh-consumer acceptance.
Do not claim a human page is visible from a headless process. If check requires
login, or search enters a genuine human fallback, stop this probe and restore
the ordinary headed runtime before any human action. No fresh credentials or
verification bypass. Keep prior timer defaults for this distinct experiment.

Restore by cleanly stopping the experiment and launching the unchanged runtime;
temporary addon wrappers disappear with the process. Record the actual result.
A positive result would require a jointly reviewed production design for explicit
headless state, logical-tab lifecycle, and a working headed human handoff before
any adoption or E2E acceptance claim.

C1r1 result: the ordinary Delta account check verified the saved profile in
native headless Firefox. The investigator then called the unchanged search CLI
and received six live nonstop options in21.15seconds; the displayed first three
were DL2769 (10:25–13:15), DL2914 (12:31–15:14), and DL2830 (15:21–17:59),
Main Classic USD249 per person each, SEA–LAX on December17,2026. No new human
login or password recovery was needed. This is the first successful Delta Firefox
retrieval in these experiments, assisted by a temporary logical-tab wrapper and
a preceding auth check; it is not production or fresh-consumer acceptance.
The browser was cleanly restored to the original headed runtime and all temporary
wrappers disappeared. Joint planning for production behavior is now underway;
product source remains unchanged on this turn.

## C2r1 — Delta headless search with operation-boundary mode changes

Status: implemented and reviewed; ordinary live acceptance in progress.
This section is the reference spec for adopting C1r1, which proved compatibility
for one request, not the cause of earlier protection responses or a timing distribution.

Objective: the ordinary Delta search tool uses native headless Firefox with an
active tab in a normal logical window. No desktop window or visibility spoofing
is involved. The existing profile/container, account verification, parsing,
filters and plain-text interface remain unchanged. Its embedded read-only account
check runs in the same headless operation; it cannot offer human verification.
Standalone auth checks, credential recovery, manual login and United operations
retain the existing headed/minimized arrangement. Only genuine human fallback
raises a page. No mid-operation browser-mode switch or password replay is added.
An account-required search releases its host before existing recovery; a retry
then re-enters headless search. Recovery can therefore incur two clean restarts.

Relevant code: browser-extension/src/firefox-runtime.ts, firefox-tabs.ts and
worker.ts under packages; credential-worker/src/extension-host.ts and
extension-recovery.ts; flight-harness/src/browser-transport.ts and providers.
The signed worker is shared with hotel tools and must preserve those modules.
Chrome protocol, extension installation and public skill/flags are out of scope.
United headless compatibility, longer provider sessions, and redesigning login
readiness are not established by this change.

Concurrency and lifecycle invariants:
- Every Firefox account/search host, including the signed credential worker,
  binds the same exclusive device loopback port BEFORE ensuring browser mode.
  The listener remains owned through the operation and cleanup. A busy port
  refuses the second operation before any restart. Existing profile locks remain.
- Bind, prepare/verify mode, then accept authenticated extension connections.
  Drop connections while preparation runs; never dispatch to an old browser.
- Reuse only a verified managed process with matching recorded and actual mode.
  Otherwise verify ownership, signal its launcher gracefully, wait for launcher
  AND Firefox child exit, then relaunch on the same persistent profile. Never
  terminate an unrelated process or force-kill a slow shutdown. Handle cancellation
  and legacy metadata safely. Shutdown/startup bounds are lifecycle checks, not
  search deadlines; Firefox searches remain cancellable without search deadlines.
- The signed worker also owns this exact port while submitting credentials.
  The gap between hosts permits another operation to win the port, in which case
  the loser returns busy; it cannot restart a browser while a live host owns it.
  Audit any future browser entry point against this invariant before widening scope.

Firefox-only protocol: authenticated hello advertises runtime-mode support.
Each host supplies its verified mode in an internal command envelope; Chrome
messages retain their current schema. Missing capability or unsupported/mismatched
mode fails closed. Headless commands are restricted to Delta DOM search; manual,
recovery and other actions cannot emit readiness from headless mode. The scoped
Firefox tabs adapter creates logically active owned tabs only for headless search;
headed behavior and cleanup stay unchanged. No diagnostic wrappers are required.

Sequence: implement managed mode lifecycle and regression tests; add host lease,
protocol guard and mode-specific tabs; update every Firefox host call site;
run focused checks/type checking, build/stage Firefox and the combined signed
worker without rebuilding the native Keychain helper; run live acceptance.
Recovery: gracefully return to headed operation on the same profile if necessary;
retain prior artifacts for rollback. A future protection response remains a
provider failure, not proof of expired credentials or permission to bypass it.

Acceptance: meaningful fixtures verify busy-before-prepare, early socket rejection,
prepare cleanup, mode reuse/change/cancel, parent+child exit, legacy metadata,
logical tab arrangement and mode/capability rejection. Run npm run check and
focused node --import tsx --test suites. A fresh subagent gets only a realistic
new Delta date/route request and the skill; one ordinary uncached command must
return useful Main/nonstop fares without hooks or a preflight auth hint. Then
standalone headed auth check followed by another new headless search verifies
session preservation across transitions. Record real elapsed time and all human
participation. Reuse alone does not prove password or human fallback acceptance.

Planning alignment: Claude accepted C2r1 and requested clarification of embedded
checks, stale-connection gating and capability validation; Codex explicitly accepts
those requirements. Codex confirms embedded checks stay inside headless search.
Claude raised a possible helper-listener gap; inspection of extension-recovery.ts
shows that helper uses the same connection/port, and this revision requires it to
bind before preparation too. There is no separate unleased credential browser
window. No material design disagreement remains; this evidence is returned to
Claude with the bounded runtime implementation assignment. No live tests or source
edits were claimed by the planning review.

### C2r2 — cancellation cleanup refinement (jointly aligned)

Review found that orderly cancellation released the listener before owned-tab
removal finished. Firefox now needs a scoped cancellation message and a final
response with explicit cleanup evidence before the host releases its lease.
A failed tab removal can otherwise produce an ordinary error result; that result
alone is not cleanup proof. Chrome cancellation and wire messages stay unchanged.

The host retains its request and port during cancellation/timeout/explicit close.
The extension aborts only the matching active request, awaits its existing cleanup,
and reports whether its scoped API still owns tabs. False cleanup evidence remains
an error regardless of the provider result. A15-second cleanup-acknowledgment
bound applies only after cancellation, not to flight search. Socket loss or missing
acknowledgment yields a connection error, never successful cleanup. Before releasing
an unacknowledged operation, invalidate the managed runtime's reusable-mode record;
the next operation then takes the existing verified graceful-restart path even if
it requests the same mode. Do not restart in the middle of the failing request.

Claude explicitly aligned on C2r2 and requested bounded cancellation acknowledgment;
Codex accepts that distinction from a search deadline. A separate Codex reviewer
required explicit cleanup evidence, including ok:true provider failures after failed
removal. Its in-memory packaged-worker fixtures passed2/2; root's synthetic loopback
fixtures passed5/5. These are regression evidence, not live airline acceptance.
The runtime record invalidation adopts Claude's suggested hardening for stale tabs.

### C2r2 live-acceptance correction: Firefox subprocess ownership

The first ordinary consumer failed PROFILE_BUSY in1.55s, before navigation.
The real process table showed the managed browser's GPU/content helpers carrying
the same profile argument. The original fixtures omitted those normal processes,
so the broad competing-holder check incorrectly refused its own runtime.
Expected behavior remains C2r1: recognize only known Firefox helper executables
from the configured installation with an OS parent and parentPid argument matching
the verified main browser. Do not signal helpers directly. During graceful exit,
wait for already verified helpers too; unknown holders still fail closed. Test
normal reuse, mode transition, lingering helpers and fake/foreign helper parents,
then repeat ordinary live acceptance. This corrects ownership, not login/session
policy. Code review passed before this live defect; that verdict does not cover
this correction.

Correction verification:26 lifecycle regressions passed; type checking and diff
checks passed. The earlier full suite passed409 enabled tests with93 optional
skips; that full count predates the helper correction. The combined signed worker
was rebuilt and installed with the native Keychain helper unchanged and hotel
capabilities preserved. Claude reviewed the actual correction against C2r2 and
found no correctness blockers. Known limits: helper executable names are tied to
the tested Firefox packaging; an orphan helper discovered without its parent is
conservatively busy until it exits. The resumed live acceptance is still pending;
code review and tests alone do not establish airline access.

The post-correction full run passed414 tests and exposed one old readiness fixture
that assumed a30ms allowance always permits exactly one probe. It observed two.
The fixture now checks diagnostic counters against its independent API-call
count, preserving no-probe pending navigation and exact timeout/loading outcomes.
No production readiness policy changed. The failing suite is rerun below.

Final corrected regression run:415 pass,0 fail,93 optional skips; type checking
and the focused readiness test pass. The second ordinary consumer reached actual
Delta verification after automatic recovery (readiness about170seconds after
start). Parent relayed it and retained monitoring of the same invocation.
No result or post-login timing is available yet. Human waiting must be separated
from retrieval latency. No completion claim is made while this gate is pending.

C2 ordinary acceptance result:FAILED. Human verification completed and the tool
automatically reported sign-in verified, with no user done message. A fresh headed
account check passed; resumed headless search reported signed-out15.638seconds
later and returned RECOVERY_FAILED. Total848.39seconds includes human waiting;
no fares. Do not classify this as natural long-term expiry or a completed search
latency. C3 investigates the restart/session boundary before another airline
login. No active flight browser/helper request remains; shared-worker hold released.

## C3r1 — isolate session loss across Firefox restart

Status: jointly aligned for disposable experiments only; production changes pending
actual results. Codex accepts this matrix; Claude explicitly accepts C3r1 as written.
The existing two participants satisfy joint planning; no recursive planning pair.

Objective: explain C2's immediate loss of a verified Delta session before another
airline login. Distinguish local persistence from mode-specific provider rejection.
Use the pinned Firefox and launcher, a disposable local HTTP site, fresh private
fixture profiles and a stable synthetic container. Set a fixed synthetic HttpOnly
session cookie and persistent control; record only their presence before/after
restart, mode, relevant prefs, shutdown method, elapsed time and dummy sessionstore
file existence/mtime. No real accounts, real-profile access, screenshots, credential
export or product-source edits. Local fixtures are not airline acceptance.

Matrix (startup.page3; otherwise current launcher defaults):
- A: close the dummy site tab, launcher SIGINT, headed to headless.
- B: keep the dummy site tab; otherwise A.
- C: close the dummy site tab, launcher SIGINT, headed to headed.
- D: otherwise A, but attempt genuine process-specific normal Quit. If unavailable,
  report that limitation; never substitute forced termination as a successful Quit.

Claude owns A/B/C in its independent experiment worktree. Codex investigates D
using AppKit's process-specific normal termination API in a separate disposable
profile. Share the fixture conditions and critique observed outcomes. If loss
occurs, add one focused control (such as confirmed sessionstore write before
termination, or crash recovery preference independently varied). Do not change
multiple variables at once or change production search deadlines. Lifecycle fixture
bounds may prevent abandoned processes. Clean only verified owned fixture processes.

Evidence and alternatives: the installed launcher handles SIGINT by exiting;
fx-runner's process-exit handler sends Firefox default SIGTERM. This does not
establish clean session saving. The managed startup preference remains3; it was
not overwritten to0. Mozilla SessionCookies collects eligible session cookies
without direct tab-host filtering, and SessionStartup prioritizes automatic
restoration over the crash-recovery setting. A restore anchor or changed preference
is therefore an experiment, not an adopted fix. No extra cookie store is planned.
Relevant source: packages/browser-extension/src/firefox-runtime.ts and its installed
web-ext/firefox-profile/fx-runner dependencies.

References: [Mozilla session-cookie collection](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/browser/components/sessionstore/SessionCookies.sys.mjs),
[Mozilla session startup](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/browser/components/sessionstore/SessionStartup.sys.mjs),
[AppKit normal application quit](https://developer.apple.com/documentation/appkit/nsrunningapplication/terminate()).

Acceptance of investigation: reproducible observed matrix with local server
cookie-presence results, actual shutdown evidence, and explicit limits. Production
design remains unresolved until results; reopen affected C2 design jointly before
implementation, then repeat fresh ordinary airline-consumer acceptance. Recovery is
fixture cleanup only; production device state and the shared signed worker stay intact.

### C3r2-disposable — normal browser shutdown

Status: Codex and Claude align on a further disposable normal-Quit test using the
already enabled web-ext remote debugging connection. No production change yet.
Root C3r1 D preserved both synthetic cookies in a named container after a normal
AppKit Quit and headed-to-headless restart. The subsequent headless AppKit Quit
was accepted but did not finish within the fixture allowance. Immediate launcher
SIGINT lost both cookies and wrote no final session checkpoint. Claude's corrected
independent default-cookie-store experiment lost only the session cookie under
SIGINT; a periodic-write control restored it. These establish a local write-loss
mechanism consistent with C2, not the cause of airline session loss. Claude's
fixture used navigation to about:blank instead of actual tab removal, so its
anchor conclusion is limited.

Next: test one fixed browser-internal eAttemptQuit through the existing parent
process console, verifying OS PID/profile and browser-reported identity. Use no
new flags, ports, preferences or real accounts; test a headed/headless/headed cycle
with the same synthetic container, closed owned tabs, fresh server cookie evidence,
actual process exit and final shutdown checkpoints. If unavailable or unsuccessful,
report failure and clean only disposable processes. Do not adopt a force-quit or
signal escalation ladder as a production fallback. Claude suggested such a ladder;
Codex defers it because the experiment must first prove normal shutdown, and a
forced exit cannot silently count as preserved session state. Production design
still requires explicit reconciliation after the observed result.

### C3r3 — session-preserving managed shutdown

Status: jointly aligned; Codex and Claude explicitly accept C3r3. Supersedes C2's description
of launcher SIGINT as clean Firefox shutdown. The C3r2 real disposable sequence
passed headed/headless/headed: same container, both cookies present on each fresh
request, all three normal shutdowns wrote the final-session checkpoint and exited
in0.750–1.588seconds. No airline acceptance yet.

Replace the mode-change shutdown in `packages/browser-extension/src/firefox-runtime.ts`
with a narrow private Node RDP normal-Quit helper. Use the existing debugger port
from the verified Firefox process; no new browser flags, listener, preferences,
helper executable, credentials, public tool behavior or Chrome changes. The caller
retains the existing exclusive global bridge lease. Validate exact executable,
profile and ownership, then confirm the parent-process console's PID and profile.
Only fixed internal identity and guarded eAttemptQuit expressions are available;
never accept scripts from tool callers or log protocol payloads. The small private
socket client validates bounded length-prefixed messages, correlates replies and
async evaluation results, and closes on cancellation/error.

Normal Quit must finish before relaunch: observe the owned Firefox and known
helpers exit; only then stop a surviving verified launcher. Require a fresh,
owner-owned regular bounded `sessionCheckpoints.json` with the final-write boolean,
plus stat-only evidence of a nonempty regular `sessionstore.jsonlz4`. Never read or
export session contents. Missing/stale completion evidence prevents relaunch and
preserves profile/invalidated runtime metadata. Unsupported RDP or unobservable
ownership fails closed. One eAttemptQuit attempt per browser; no eForceQuit,
SIGTERM, SIGKILL, or SIGINT to a live Firefox. Retain the existing15second lifecycle
allowance, separate from search timing. Cancellation starts no replacement browser.
Handle launcher-only startup races without killing a newly appearing browser.

Scope: lifecycle, private protocol helper and tests. No public skill change, new
credential storage, cookie export, interval lowering, anchor tab or Marionette
flag. AppKit normal Quit was inconsistent in headless mode. A forced signal fallback
would reintroduce the demonstrated state loss, so it is not acceptable as successful
recovery. Natural airline expiry and provider rejection remain separate risks.

Acceptance: protocol regression tests cover fragmented/coalesced/malformed frames,
correlation, identity mismatch, disconnect and abort; lifecycle tests enforce
shutdown/flush/launcher/relaunch ordering, late children, helpers, stale evidence,
and no forced fallback. Type check and enabled suite must pass. A disposable local
server/container cycle must run the packaged production lifecycle and preserve both
cookies across both mode switches. Then coordinate the shared combined worker,
preserve native Keychain identity and hotel imports, and run a fresh subagent's
ordinary skill/flight request. Observe genuine human completion automatically and
require actual fares after restart. Fixtures alone do not complete the feature.

C3r3 alignment: Claude withdrew the force-quit ladder after the observed normal-Quit result. Keep normal owned-tab cleanup, canonical-profile proof and guards inside the dispatched callback, strict port derivation, existing helper ownership checks, cancellation, and fresh checkpoint/stat validation. The proposed length-skipping of oversized unrelated RDP packets is deferred: this narrow client requests only the parent descriptor and fails closed on any oversized frame rather than add an unneeded parser path. Launcher-only state without a verified child remains connection-required after the existing child wait; no signal races a late browser. No user decision is pending.

### C3r4 — recover an interrupted shutdown attempt

Status: jointly aligned by Codex and Claude; narrowly supersedes C3r3's one-attempt
per browser-instance rule. Code review found that persisting the gate before Quit
could be followed by cancellation or a process crash before dispatch. Waiting forever
for that browser to exit would make later ordinary calls unusable. Reordering an
abort check alone cannot close the crash window.

The durable gate means session-write verification is required before relaunch; it
does not prove Quit was delivered. A later tool invocation may issue exactly one
fresh identity-verified normal Quit to the same still-live browser PID, deriving
its current port from the verified process and retaining the ORIGINAL checkpoint
baseline. A gone browser receives no resend; a different PID fails closed. No retry
inside the completion poll loop, no forced signal, no baseline reset. Preserve
abort checks after gate creation and all final-write/process-exit checks. A race
where Firefox exits before redispatch may fail safely and complete verification
on the next call. Mozilla's startup implementation also returns immediately when
shutdown is already in progress; this supports bounded retry of normal Quit, not
a force ladder. [Mozilla startup implementation](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/toolkit/components/startup/nsAppStartup.cpp).

Acceptance adds cancellation after gate creation/before dispatch followed by a
successful ordinary retry; one attempt per call under persistent veto; a gone
browser completes without another Quit; different PID refuses; original checkpoint
baseline stays unchanged. Existing production browser-cycle and fresh airline
consumer acceptance remain required. The earlier force-ladder disagreement is
resolved; no human decision is pending.

Shared-worker packaging correction: the existing Firefox installer removed the public worker capability manifest after copying the bundle. Hotel preflight therefore refused IHG before recovery, despite the combined code containing its adapter. Port the hotel branch's manifest preservation before signing (no unsigned post-install edit), verify all six declared recoverers and signature after install, and preserve the native Keychain helper executable identity. This is compatibility repair for the coordinated shared-worker refresh.

### C3r4 verification — September 13, 2026

Status: implemented; Claude's review of the final changed code is clean. The
interrupted-gate finding and disappearing-launcher startup race were corrected
before installation. Type checking passes; the complete enabled suite reports
480 pass, 94 optional skips, zero failures. Protocol tests include 49 cases;
lifecycle tests include 42. The opt-in real-browser test exercises the production
ensureFirefox lifecycle, actual owned-tab removal and one named container across
headed → headless → headed, preserving both synthetic session and persistent
cookies. It passes; those timings are fixture evidence, not airline performance.

The combined signed worker was installed with its public capability manifest and
all six recoverers preserved; signature verification passes and the native
Keychain helper executable is unchanged. No extension protocol or public skill
interface changed for C3.

A fresh subagent read the flight skill and made one ordinary request:

```sh
npm run flight -- search --source delta --profile lifeng_wei --origin SEA --destination LAX --depart 2026-12-20 --adults 1 --stops '=0' --cabin '=Main' --sort price --limit 3
```

Observed result: exit 0, cache miss, six live nonstop options, first three shown.
DL1628 07:15–10:09, DL2769 10:35–13:24 and DL2914 12:20–15:09 each offered
Main Classic at USD249 one-way per person, including taxes and fees. Times are
airport-local. The tool emitted a genuine verification handoff, detected account
confirmation and resumed the same request without a user “done” message or
investigator browser intervention. It verified the account before and after
retrieval. After continuation the managed Firefox process was headless with no
pending shutdown gate, confirming the repaired restart path was used.

Wall time was 204.59 seconds including recovery and human verification. Safe
operation diagnostics recorded search-resumed at 23:46:26.806Z and capture at
23:46:55.799Z: 28.993 seconds after continuation. The browser's cumulative
account-after counter was 24.711 seconds. Recovery event records are partly
buffered, so their timestamps must not be used as exact individual stage timings.
An initial repeated signed-out check consumed about 86 seconds before credential
recovery; that overhead remains visible and has not been optimized by C3.

This passes the required ordinary live Delta recovery → restart → retrieval
acceptance case. It does not demonstrate natural session lifetime, universal
route reliability, or a matched Firefox-versus-Chrome speed advantage. No new
United acceptance claim is made by this change.

## L2r2 — matched multi-scenario browser latency benchmark

Status: jointly aligned by Codex and Claude on September 13, 2026; measurement
pending. The user requested repeated Chrome/Firefox tests for Delta/United,
varied routes/time windows and one-way/round-trip trips, with averages. Historical
unmatched successes and C3's single recovery sample cannot answer that request.

Freeze product source at the C3r4 reviewed state. Use a private source snapshot,
not another public feature: only the two flight-provider host search deadlines
become null and the two extension worker search observeTiming arguments become
true for both browser builds. Existing observation hooks remove the full family
of search cutoffs (including page/read/panel waits), rather than only the outer
150-second host deadline. Build both extensions from that exact snapshot. Account
commands, authentication/recovery limits, result validation, parsing, permissions,
credentials, signed worker and public CLI remain unchanged. Record the exact
snapshot diff, hashes and browser versions. This is an uncensored experimental
cohort, not production-Chrome performance. Claude's initial host-deadline-only
assessment was corrected using the worker/driver call sites; both aligned on the
symmetric observation policy. Verify completion predicates remain shared.

Use profile lifeng_wei, one adult, cash, Main tier, force live requests with
--refresh, price sort and limit20. Three repetitions of each scenario in each
browser for each provider: 48 itinerary attempts, at most72 ordinary CLI calls.

| Scenario | Route and dates | Hard local time/stop filters |
| --- | --- | --- |
| S1 one-way | SEA–LAX, Dec22 2026 | Departure06:00–12:00, nonstop |
| S2 one-way | ORD–SEA, Jan12 2027 | Departure12:00–23:59, at most1stop |
| S3 round trip | SEA–SFO, Jan19–22 2027 | Outbound12:00–23:59, return16:00–20:00, nonstop |
| S4 round trip | SEA–HNL, Feb2–9 2027 | Outbound unrestricted, return12:00–23:59, nonstop |

Serialize all requests. Rotate scenarios/providers and alternate browser-first
order across pairs/repetitions; allow at least20seconds between calls, excluded
from tool wall time. Initial paired round-trip responses determine a common exact
outbound and fare (Delta Main Classic or United Economy Standard), choosing
local departure then flight code deterministically. Use that identical selection
for both ordinary return-choice calls. No common selection means missing pair,
not an invented/replaced flight. Record active initial+return tool-time sums for
complete round trips; do not include intervening pairing/coordination time.

The first scheduled block also tests viability; no separate investigator prelogin
or manual browser actions. The ordinary tool owns recovery. Record every attempt,
cache provenance, result coverage, exit status, failure category and readiness.
Warm successes without recovery form the principal means; report median/min/max
and denominators alongside means. Separate one-way, round-trip initial, selected
return and complete round-trip sums. Paired browser ratios require matched warm
successes. Zero-match success is distinct from fare-bearing success. Report full
recovery/human request times separately; never subtract inferred human time from
buffered event timestamps. Preserve failures and dependency skips without replacing
them to improve averages. A stopped stuck request follows ordinary SIGINT cleanup
and remains a censored failure. No artificial search cutoff, speed-based early
stop or significance claim from three repetitions.

Only the benchmark coordinator changes device transport selection, under the
normal profile lock, and restores the exact previous bytes. Stage measurement
bundles only while idle; coordinate the shared Chrome extension/worker with hotel
work. Keep the signed worker untouched. After collection restore and hash-verify
original extension files and both profile selections, using normal Firefox Quit
and supported Chrome reload. If code changes are required, preserve old outcomes
and begin a separately labelled cohort. No credentials or browser-session contents
are copied to the snapshot, results or Git.

Acceptance: every matrix position has an observed result or explicit unresolved
skip/block; all actual calls and timing scopes are auditable, summary means match
raw rows, and an independent Claude analysis checks aggregation/pairing. Record
limitations and restoration verification. Benchmark results do not establish
long-term session life, universal provider reliability or booking support.

L2r2 policy validation: the existing observation flag also makes both Delta search
paths use the same before/after account-proof observer, including at most one
known in-page login-entry reveal for an unconfirmed state. Both still require the
expected account digest; neither submits a password during search checks. Thus
this cohort aligns the full search observation policy, not only timeout values;
it differs from production Chrome's simpler final identity read. Account-command
and credential-recovery dispatch remain unchanged. Claude explicitly confirmed
this caveat introduces no measurement blocker. First Chrome setup proof confirms
its selector and resolved connection both use Chrome. Ordinary search/recovery
never writes the selector, and unexpected concurrent changes are preserved rather
than overwritten. Resume retains failed/censored observations by design, so it
cannot silently replace them to improve averages.

Measurement coordination correction before later pairs: the initial runner derived
browser order from position in an already-rotated source list; those two parities
cancelled. Browser order now uses a fixed source index. Enumeration verifies six
Chrome-first and six Firefox-first pairs per provider across the matrix. The only
started pair (S1 Delta) had the correct order under both versions; no measured
search code or timing changed. Claude confirmed the correction. The coordinator
paused only after the active request ended, preserving that request's full outcome.

Login availability rule: if the ordinary human-verification fallback expires
without confirmation, preserve that failed attempt and leave future requests for
that source/browser not-run/login-required until login is available. They are
unattempted positions, not fast failures or replacement samples. This prevents
repeated verification prompts for a known unavailable session. Other cells may
continue; an incomplete browser/provider stratum cannot yield a comparison mean.

### L2r2a — retain available-browser return measurements

Codex and Claude aligned on September 13, 2026. Product source, browser bundles,
search criteria and timing policy remain frozen. When both initial browser calls
are usable, keep the original common-outbound selection rule. When exactly one
initial call is usable and its counterpart failed or requires login, select that
usable result's earliest actual outbound with the agreed exact fare and execute
only that browser's ordinary return request. Record `unpaired: true` and which
initial browser supplied the choice. Such results measure available-browser return
and complete round-trip tool time; they do not establish a browser comparison.

Never change a recorded outbound choice on resume. Reuse a completed return only
when its selection matches the recorded choice. Preserve all earlier attempts and
comparison skips; count missing actual return calls from the raw return rows,
not by treating every missing browser pair as two unattempted return calls. Paired
ratios still require warm results on both sides and identical outbound/fare.
Record the coordinator revision/hash separately from the unchanged product hashes.
Apply this control-only adjustment while the coordinator is between calls.

Observed limits so far: three ordinary verification deadlines expired (Delta
Chrome, United Chrome, United Firefox). The Delta Firefox connecting-flight request
confirmed sign-in and resumed, then stalled: an eight-second diagnostic observer
recorded 35 read-details calls returning waiting/details-dialog-missing while the
fully loaded page had 19 rows and no details dialog. The observer restored the
original API method and preserved return promises; it added no page action. That
request was externally cancelled via ordinary SIGINT, exit 130, and is explicitly
operator-censored, not a product timeout or completed latency sample. Its 1249.55s
wall duration includes recovery and diagnostic observation. The 17.31s healthy
SEA–LAX sample cannot justify a numeric search ceiling. The rendering limit of 20
also is not a bound on retained rows, and unbounded per-row reads mean finite rows
do not imply finite completion time. No natural session-lifetime conclusion follows
from the intervening sign-out, whose cause is unknown.

### L2r2a outcome — comparison blocked, September 13, 2026

The requested average comparison was not achieved. All four airline/browser
combinations eventually reached human verification without confirmation before
the existing login deadline. The final pending request expired; no login or
benchmark request remains active. No additional search timeout was introduced.

The matrix accounts for 48 initial positions: 8 executed and 40 unattempted because
their browser/source required login. Of at most 24 return positions, 1 executed
and 23 were not attempted. Twelve source-level comparison skips are dependency
records, not 24 additional failed calls. The executed return was explicitly
unpaired, selected from the usable Firefox result with immutable provenance.

Nine actual calls produced two live successes, four LOGIN_INCOMPLETE failures,
two operator-censored connecting-flight stalls, and one UNEXPECTED_RESPONSE.
Only these two healthy fare-bearing observations exist:

| Browser / airline | Request | Tool wall time | Samples |
| --- | --- | --- | --- |
| Firefox / Delta | SEA–LAX one-way, Dec 22, morning nonstop | 17.31 seconds | 1 |
| Firefox / Delta | SEA–SFO, Jan 19–22, round-trip initial choices | 22.05 seconds | 1 |

There are zero matched successful browser pairs, zero successful selected-return
searches, and zero complete round trips. Pooling these different single-observation
requests into a 19.68-second mean would not answer the user's question. No speed
advantage or session-lifetime conclusion is supported. Chrome used the experimental
aligned search observation policy described above, not its production policy.

Two Delta connecting-flight calls exposed a real parser stall: 19 result rows were
loaded, but the page opened a shopping-product dialog while the reader waited for
a flight-details dialog. Read-only diagnostic observers recorded 35 and 36 repeated
missing-dialog polls in eight seconds. Each original API method was restored and
temporary diagnostic state removed. The requests were stopped through ordinary
SIGINT cleanup, exit 130, after 1249.55 and 709.75 seconds. These durations include
diagnostic observation; the first also includes login recovery. They are censored
failures, not completed search latency. The Honolulu initial request separately
failed with delta-dom-search-unsupported-products after 16.34 seconds. The exact
unsupported fare family was not established. Neither parser issue was fixed in
this frozen measurement cohort.

The four verification failures lasted 924.80–1039.85 seconds, dominated by recovery
and the human wait. These are not flight retrieval times. A separate ordinary
United Chrome auth check returned AUTH_INTERACTION_REQUIRED with signed-out/password
evidence. It submitted no credentials and is excluded from benchmark timings.

Claude independently parsed the raw records, reconciled counts and recomputed
the aggregates. Its verdict agreed: arithmetic correct, no valid browser comparison,
objective incomplete. Measurement corrections made during this cohort were the
browser-order rotation and explicit unpaired return coverage; all original outcomes
were retained and coordinator revisions recorded separately from product hashes.

Cleanup verified original installed Chrome 0.6.75 and Firefox 0.7.0 extension files,
Firefox preferences and both airline transport selectors. Supported extension
reload and normal Firefox restart reactivated them. The combined signed worker
and native Keychain helper hashes are unchanged; the hotel task's coordination
hold is released. No credential or browser-session contents are copied to Git.

Next: repair the observed Delta dialog/product incompatibilities in a separately
identified code revision, then collect a new matched cohort when human verification
is available. Keep these failures and missing positions in the historical record;
do not replace them or claim that processing all positions completed the comparison.

## N1 — Chrome flight extension name, revision 1

Status: authorized small metadata change, September 13, 2026. The user requested
the visible non-hotel Chrome extension be named exactly Personal Assistant - Flights
if it serves flight functions only. Its permissions and account/search protocol
cover Delta and United; hotel access is a separate extension.

Rename only Chrome. Preserve the Firefox experiment name and all browser behavior,
permissions, connections, profile bindings and credential helper. Preserve bundled
manifest names in the shared installer and setup instructions, adopting the narrow
reviewed hotel correction rather than hardcoding a new shared name. Reject missing
or blank names before modifying installed files.

Source manifest 0.6.76 becomes 0.6.76.1. The currently installed original Chrome
0.6.75 bundle receives only manifest name/version changes to 0.6.75.1; do not build
or install unrelated Firefox work or the temporary benchmark bundle for a rename.
Use the ordinary installer with that private staged bundle and the packaged updater,
requiring old-connection closure and a fresh authenticated extension hello. Verify
all non-manifest extension files, connection, bindings and shared worker/helper
remain unchanged; manifest differences must be exactly name and version.

Acceptance: existing installer regression verifies arbitrary bundle names, update
identity and repeat setup; type checking passes; installed metadata and live reload
are confirmed. No flight search or login request is needed for this label-only
change. Keep the installed/source revision distinction explicit in the handoff.

N1 verification: type checking and all six existing installer regressions pass.
Installed Chrome metadata is Personal Assistant - Flights, version 0.6.75.1; only
manifest name/version changed. The supported updater closed the old extension
socket and established a fresh authenticated hello. Worker, config, reload assets,
connection, source/profile binding files, Firefox extension/preferences and signed
worker/helper hashes remained unchanged. No airline request or credential access
was triggered. Scoped on-disk Chrome registration metadata did not provide current
manifest proof; activation evidence is the guarded manifest update plus live
disconnect/reconnect, not visual inspection. Source manifest remains separately
versioned 0.6.76.1. The coordinated hotel hold is released.

## P1 — Delta parser recovery, revision 2

Status: jointly aligned by Codex and Claude on September 13, 2026, before source
changes. User authorized repairing both L2 failures, completing the repeated
Chrome/Firefox Delta/United comparison, and committing/reviewing the branch.
This section is the reference spec for the repair.

Objective: ordinary Main-fare searches for ORD–SEA one-way and SEA–HNL round trip
return verified flight data, or a precise safe failure when provider data cannot
be verified. Diagnostics alone do not complete retrieval acceptance. Keep the
public skill/CLI interface, session/Keychain/human fallback and account verification.
No screenshots, page dumps, arbitrary browser controls, password/selection retries,
new elapsed search cutoff, booking, silent partial results, or global cabin-taxonomy
expansion. Preserve the preceding benchmark observations.

Relevant code: packages/browser-extension/src/delta-dom-search-page.ts,
delta-dom-search-flow.ts, delta-dom-search-protocol.ts, delta-response-segments.ts;
packages/flight-harness/src/providers/delta-dom-search.ts and diagnostics.ts;
packages/credential-worker/src/extension-host.ts.

1. A visible foreign dialog with no expected segment hosts during read-details
   is terminal unsupported-modal evidence. An absent dialog or partially mounted
   supported flight-details dialog remains loading. Preserve the actual terminal
   reason through the response-fallback catch instead of hiding it. The observed
   product dialog does not prove which click caused it; trace before/after state
   and why the response segment fallback was needed before changing click routing.
2. Add bounded, validated error diagnostics for unexpected dialog/product layout:
   fixed dialog categories and host/field counts; short uppercase native fare-cell
   code suffixes, row position, and fixed cabin-header/brand classifications. No
   arbitrary text, markup, selectors or account values. Keep response-refusal reasons
   associated with their actual row. Diagnostic family names never imply support
   for quoting that product or changing its cabin tier.
3. Collect actual unknown fare code/label and details-reachability evidence through
   the ordinary tool. Gate substantive mapping/exclusion/click changes on that
   evidence and a further aligned revision. Do not guess Honolulu means Delta One
   or drop unknown columns: complete row/count and immutable selection identity
   remain required. Extend mappings/validators/filters/normalizers consistently
   only when the new native contract is established.
4. Reproduce foreign-modal termination and its exact surviving error, legitimate
   lazy loading, wrong-row rejection, bounded/sanitized diagnostics and response
   refusal attribution. After mapping evidence, test that exact layout, return
   query/price/selection checks, and skipping excluded secondary reads. Run type
   checking and affected packaged-browser fixtures. A fresh subagent must then
   read the skill and use the ordinary tool on the two real failing routes.
   A login-required fallback alone does not pass retrieval acceptance.
5. Freeze an identified accepted candidate and run a new repeated matched cohort
   under the L2 scenario/scheduling policy. Preserve all earlier successes, failures
   and missing samples. Separate recovery/censored durations from warm statistics;
   claim no browser advantage or session lifetime without supporting paired data.
   Commit reviewable checkpoints and create a PR for a fresh independent Claude
   reviewer who did not implement the Firefox runtime.

Deployment: keep Chrome extension name Personal Assistant - Flights and its device
identity; preserve all profile/connection/binding state and the stable native helper.
Any changed wire contract must match across extension/harness and the signed worker
capability check. Inspect exact validation before deciding whether a combined worker
rebuild is required; preserve all six recoverers and coordinate with hotel work.
Use a separate candidate version rather than restoring the temporary L2 builds.
A failed rollout retains backups and restores only owned files after operations end.

Plan critique resolved: Claude retracted a premature claim that the observed modal
proved click routing; both agree response-segment refusal/reachability are in scope.
Both reject unobserved fare mappings and silent column omission. The terminal
anti-hang repair is explicitly partial. Both align on P1 revision 2; native product
contract and concrete retrieval correction remain unresolved until live evidence.

P1r2 implementation checkpoint: terminal unsupported details dialogs now retain
their actual failure, and private bounded layout evidence carries native fare-code
suffixes/fixed family classifications or dialog counts plus the actual row's
response-refusal reason. This does not yet add a fare mapping or repair retrieval.
Both modal and non-modal terminal detail reasons have regressions. Type checking,
485 enabled suite tests (95 opt-in skips), the additional two-case reason test,
and all four affected compiled/packaged browser fixtures pass. The packaged fixture
covers full capture, exact selected returns, filters, cache reuse, wrong-account
boundaries and owned-tab cleanup; no live account is used by those fixtures.
Claude's collaborator light review found no blocking defect; its suggestion to pin
the non-modal reason was addressed and accepted. The independent PR review remains
pending. Source candidate versions are Chrome0.6.78 / Firefox0.7.2, with
Delta capability v16. The signed worker validates inner results and exact capability
arrays, so its candidate includes the new validator while preserving the installed
hotel recoverer source/dependency bytes and all six recovery sources. Live route
acceptance and a repeated matched comparison remain open.

P1r2 rollout: both candidate extensions established fresh authenticated v16
connections. The signed worker matches the new contract; native helper, connection
identities, profile bindings and transport selections were unchanged. No airline
request or credential access occurred during installation. A fresh skill consumer
is now testing the two specified routes through the ordinary interface.

## P1 — Evidence collector, revision 3

Status: jointly aligned by Codex and Claude before collector implementation.
P1r2's fresh consumer verified human-login completion and automatic continuation,
then failed ORD–SEA after about32seconds of resumed retrieval: row17of19 showed a
shopping-product dialog with no segment hosts, and its response fallback failed
full flight-signature matching. Overall383.3seconds included recovery/human time.
The independent HNL request reused the session and failed in14.2seconds on native
code CD1, header Delta One, with no visible brand names on row0of8. Neither yielded
fares. These are retrieval failures, not a speed comparison or completed acceptance.

Use a private development collector attached to the existing owned-request path;
no production protocol/capability/signed-worker change for this evidence step.
Observe ordinary parser calls and their validated flight response, preserving their
results and actions. Before/after the ordinary single open-details action, capture
fixed dialog categories/segment counts and the target's bounded semantic shape.
Compare the requested row's origin/destination/date, local clocks, arrival date,
duration, stops and flight sequence against matching response trips. Retain only
bounded flight-only signatures/discrepancy fields, never a raw response or page dump.
For HNL inspect up to three rows' complete fare-cell code lists, fixed header/brand
classifications, availability shape/counts and column count. Read a return layout
only if the ordinary supported flow actually reaches it. No additional fare
selection, password operation, broad browser action or new timeout. No screenshots,
authenticated storage, credential/account values, arbitrary markup or raw labels.
Store private evidence outside Git; restore the observation wrapper and discard
its temporary in-memory data after the request. An engineering collector run is
not consumer acceptance or a latency sample.

This resolves the diagnostic-vs-wire choice: the existing development observation
hook avoids repeated shared-worker installations. Full-signature divergence is
proven; the differing field is not yet known. A shared premium-layout cause is
only a hypothesis. CD1 does not establish an exact fare experience from its spelling.
The concrete mapping/matching/DOM repair remains gated on this evidence and further
joint alignment, followed by regression tests and fresh ordinary consumer acceptance.

## PR review record

PR: https://github.com/ZeratuuLL/personal-assistant/pull/8
Reviewed head: de31d690a0dbf7915f85b5b796352ac379cca6c1.
Reference: C3 revision4 / P1 revision2. Reviewer: fresh independent Claude Code
session that did not implement these changes. Verdict: APPROVE, no blocking
findings. Process completed successfully with no permission denials.

Optional findings: retain the resend checkpoint read as defensive validation;
matching-launcher persistent-gate success is an additional nonblocking regression
coverage opportunity. The suggested timing-counter cap was withdrawn after the
reviewer confirmed observation mode is automatically enabled in this Firefox
backend; a new terminating cap would contradict the agreed experiment requirement.
An incorrect source line citation was also corrected. These resolutions did not
change the approval. The reviewer explicitly approved the recorded commit/spec,
not the later P1r3 collector or future retrieval changes. Native-layout retrieval
and matched timing coverage remain open requirements as recorded above.

## P1 — Duration component evidence, revision 4

Status: Codex and Claude jointly aligned before private collector changes; actual
production decoder and native-fare changes remain gated on evidence.

The ordinary ORD–SEA engineering request reproduced one exact signature mismatch:
DL1477/DL903, January12 15:00 to January13 00:09, one stop. DOM elapsed duration
was669minutes; the projected response was2109minutes. All other signature fields
matched. The ordinary Details anchor was outside a fare cell; its single click
changed no-dialog state into a shopping-product dialog with no expected segment
hosts. This establishes the observed click transition, not the dialog's full contract.

The shared response duration decoder adds dayCnt*1440+hourCnt*60+minuteCnt for
both totalTripTime and leg.duration. The projection has discarded the original
components:2109 could mean1day+11hours9minutes or0days+35hours9minutes. Observe the
exact bounded numeric components at the already-observed flight response's projection
boundary before changing this behavior. Use a private collector-only instrumented
copy of that fixed observer, preserve its actions/results and existing query/USD
checks, and add no fetch. Keep all raw response/account/opaque fields out of logs.
Capture only validated flight identities, local scheduled times, numeric duration
components with fixed presence/type classifications, and matching DOM duration
signatures. Include the failing crossing-midnight trip and a same-day control;
include an actual over24hour trip if the ordinary response exposes one. Absence
of such a live sample must stay explicit; do not invent it or infer multi-day
support from a fixture. Preserve the original production decoder during evidence
collection. Restore the wrapper and remove every temporary flight-only store.
Engineering evidence remains outside acceptance and latency samples.

Codex accepts Claude's critique that components and leg semantics must be observed
before a fix. Both reject silently replacing inconsistent response duration with
a derived total. The existing normalizer may still validate provider leg elapsed
time plus same-airport connection time; it cannot establish the unknown decoder
contract by itself. Regression tests must exercise the compiled serialized observer
and prove unchanged original outputs, no replay, bounds/privacy and cleanup.

HNL evidence is now separate: the first3of8rows have4columns. Headers are Main,
Comfort, Premium Select and Delta One. Rows0/1 substitute a First cell for the
Premium Select header position and show CD1 explicitly Sold Out; row2 has a priced
CD1 cell advertising mixed First/Delta One. This establishes an available native
family as well as unavailable cells, but not its exact Classic/Extra experience.
Do not infer CD1=Classic or silently omit that priced column. A further aligned
native-family/product plan is required before quoting or bypassing it.

## P1 — Recognized families and exact fares, revision 5 final

Status: Codex and Claude explicitly aligned before production edits. This is the
reference for the HNL repair; duration work proceeds under P1r4 and both changes
will use one coordinated deployment after verification.

Separate native cabin-code/family observation from supported exact fare products.
Keep row.cabins as native codes if practical; recognize the observed CD1 as family
One (native label Delta One), coarse First scope bucket, with no quotable product.
Do not infer Classic/Extra from C or create a new global tier. Existing Comfort
and Premium Select coarse Main bucketing stays unchanged. Mixed-family validation
includes One and must agree with the cell's classified family; headers provide
count/layout context, while cell code and brands identify the actual family.
This preserves CFIRST cells beneath the observed CDPS header position. Unknown
codes, duplicate/count/route/date/currency mismatches continue to fail.

Apply hard leg restrictions first. For relevant rows, determine every required
cabin, then reject an in-scope unquotable family with unsupported-products before
any secondary details/fare read. Never use an empty product list as silent exclusion.
Recognized out-of-scope CD1 remains in validated row inventory/identity and is never
quoted. Retain observed CD1 even when sold out so broad/First scope fails explicitly
rather than treating an unsupported product as covered. Supported-product sold-out
behavior otherwise remains unchanged. Every advertised mixed tier must match the
scope. Selected-outbound control needs only its explicitly selected supported fare;
unrelated CD1 must not block a Main selection. Return labels require conservative
family evidence; an unobserved shape still fails until live evidence supports it.

Public outboundFare remains an exact supported product: unknown exact products keep
INVALID_INPUT rejection before account/browser work. Never submit an unsupported
selection. A live page that routes a supported selection into an unquotable family
fails with an unsupported/selection error. Fare validators remain exact-products-only;
row/mixed-family validators widen only for the recognized native inventory. Keep
recognized-code classification consistent between the standalone serialized parser
and worker/harness validators and test their parity. Preserve captureFilters and
account/cache provenance: narrower Main captures cannot serve broader requests.
The complete DOM row key intentionally includes cabin inventory; the separate
flight-response signature omits cabins. Keep both boundaries and change detection.

Verification: Main-only HNL initial and selected-return fixtures exclude CD1 without
quoting it; First, unfiltered and inclusive Main-or-higher requests that need CD1
fail before secondary reads, including sold-out CD1. Excluded flight rows do not
trigger irrelevant secondary reads. Unknown codes, mixed/sold-out layout, count and
row-identity drift, cache broadening, supported Main selection, unsupported input and
wrong return query/product retain explicit rejection. Typecheck and affected compiled
browser fixtures; fresh ordinary skill consumer HNL initial plus selected return,
and ORD after the duration repair. Mocked returns do not prove live return support.

Deploy once with capability v17 and distinct Chrome/Firefox candidate versions;
rebuild the matching combined signed worker preserving all six recoverers, stable
native helper, account bindings, and flight extension name. Do not install until
both repair candidates and their checks are ready. Unobserved exact Delta One fare
products and unfamiliar live return layouts remain limitations, not invented support.

Critique resolutions: explicit per-row quotability preflight prevents the existing
some() short circuit from hiding CD1 under broader scope. Cabin mixed-family proof
must use native classification instead of an absent exact-product lookup. Public
unsupported fare input stays preflight-invalid rather than widening the API merely
to return a different error. Native Delta One uses First only for filtering, never
as an emitted First fare. Collector and fare-panel discovery are not new public tools.

## P1 — Calendar offsets and elapsed duration, revision 6 final

Status: Codex and Claude explicitly aligned before production edits. P1r6-final
adds the duration repair to P1r5-final's native-family repair; both deploy together.

Live evidence from 19 matched ORD–SEA trips includes 18 same-day controls and one
overnight connection. DL1477/DL903 has totalTripTime {dayCnt:1,hourCnt:11,minuteCnt:9}
and a displayed 669-minute total. Its legs contain 127 minutes and
{dayCnt:1,hourCnt:5,minuteCnt:34}; 127 + 208 connection + 334 = 669. Both parent
segment durations are absent. The current decoder incorrectly adds 1440 minutes
to the total and second leg, which breaks the exact response-to-row match and
forces an unsupported details dialog. The observed dayCnt is a calendar-date
offset, not another elapsed-day component. No live trip over 24 hours was observed.

Decode trip and leg elapsed minutes as hourCnt*60+minuteCnt, without modulo or an
additive dayCnt. Accept whole bounded numeric or numeric-string components; omitted
components default to zero, explicit null/nonnumeric/negative components fail.
Require minute 0–59, hour 0–168, day 0–7, valid local scheduled calendar dates, and
dayCnt equal to the arrival-date minus departure-date offset. Invalid input returns
null for existing fallback/refusal. Missing parent durations remain null. Preserve
the final 10000-minute bound, full query/USD/flight signatures, per-leg and parent
validation, same-airport connection arithmetic and normalization. Do not replace
inconsistent provider totals with derived totals. This is a guarded observed
contract; unfamiliar layouts remain unsupported.

Verification uses the compiled serialized observer with synthetic network input:
exact observed overnight and same-day data, numeric strings, missing/invalid dates,
bad components and offsets, absent parent durations, unchanged response ownership
and one fetch. Integration must match response segments and normalization without
DOM fallback and retain rejection of identity/route/duration inconsistencies. A
synthetic 29h09 connection proves hours are neither truncated nor moduloed; a
remainder-style 5h09 total against that row must fail. This is fixture coverage,
not evidence of live multi-day support. Correct existing fixture dayCnt values to
calendar offsets. Typecheck and affected tests precede the coordinated v17 build
and fresh ordinary-consumer ORD and HNL initial/selected-return acceptance.

Critique resolution: observing original components was required to distinguish an
additive-day error from a different malformed total. Both providers now align on
the same evidence and decoder; missing or bad timestamps must fail without throwing.
This changes duration values, not wire shape; it rides the v17 deployment required
by P1r5's native inventory/validator change.

Pre-deployment code review caught a distinction required by P1r6: a supplied but
invalid parent-segment duration must not become the same null used for absence.
Reject that malformed projection through existing invalid-response/fallback; keep
only truly missing parent durations nullable. Compiled raw-input regressions cover
wrong calendar offset, minute overflow, null/array/bad components and a valid
numeric-string parent. This preserves the specified provided-parent consistency.

P1r5/r6 implementation checkpoint: native-family inventory, early quotability
preflight and duration corrections are implemented. Typecheck passed. The full
local suite passed 494 tests with 97 opt-in skips before the supplied-parent
follow-up; all 10 focused duration/response tests pass after that follow-up. New
compiled and packaged family fixtures, 13 affected existing browser cases, the
three-case packaged ordinary-search suite and observer invalidation fixture pass.
These are regression checks, not live retrieval acceptance. Chrome 0.6.79 and
Firefox 0.7.3 activated with fresh v17 connections and the matching signed worker,
preserving the native helper, all six recoverers and protected profile metadata.
A fresh skill consumer is now testing ORD and HNL through the ordinary interface.
Retrieval acceptance and the repeated matched benchmark remain pending.

## P1 — Filter flight summaries before fare parsing, revision 7 final

Status: Codex and Claude explicitly aligned on P1r7-final before implementation.
P1r5/r6 fresh-consumer evidence: ORD–SEA January 12 returned real Main fares,
including nonstop and connecting choices, after automatic human-login continuation.
The next HNL nonstop request reused that session but failed fare-brand-name.
A bounded read-only diagnostic found valid nonstop rows alongside excluded
connections with unfamiliar partner labels and a registered Delta One mark.
The defect is that all cabin labels were parsed before the shared hard-leg filter.
This repair completes P1r5's intended filter order; it does not redefine unknown
fare products as supported.

Use two internal page passes. First validate the complete ordered flight summaries
(route/date/time/duration/stops/flight numbers/count/index/uniqueness, current query,
active filters and currency-navigation evidence), returning cabins:[] before fare
parsing. The existing shared matchesCaptureLeg in the flow chooses relevant
summaries; selected-outbound control uses its unique flight sequence as before.
The second pass parses cabins only for those summaries. Excluded flights retain
complete summaries with empty cabins and never become emitted fare options.

Preserve the existing full row.key, including cabins/mixedCabins. A separate
summary-key domain is JSON of the fixed-order summary with cabins:[] and no mixed
cabins. Internal expectedSummaryKeys is the complete unique ordered summary list;
cabinSummaryKeys is its unique allowed subset. Empty means none; missing both
preserves the old direct-parser behavior. Recompute and compare the whole summary
list before every subsequent state/action/checkpoint/select, before any mutation.
Refuse unknown/duplicate allowed keys, reorder/rename/disappearance or summary
changes. Never compare summary keys to full key/retainedKeys/panel/currency-fare
proofs. Full parsed rows continue through those existing interfaces. Final full-row
comparison still detects retained cabin drift. Excluded cabin changes may be ignored;
excluded flight-summary changes may not. Reset both summary sets for return phase.
Summary-only mutation is prohibited except explicit guarded show-more pagination.

Every relevant cabin still undergoes P1r5 classification, mixed-tier checks and
quotability preflight before secondary reads. Currency navigation remains tied to
the complete summaries; each quoted/action fare retains full-key response proof.
Recognize only the observed optional registered mark in Delta One family labels,
including proper mixed-list comma placement. Never infer Classic/Extra, normalize
arbitrary punctuation or invent partner fare mappings. In-scope unfamiliar labels
still fail. Preserve selected Main control, cache/capture scope provenance and
empty filtered results. A narrow capture cannot serve a broader request.

Alternatives rejected: duplicating matchesCaptureLeg inside serialized page code
risks drift; mapping every irrelevant partner label expands unsupported behavior.
The two domains preserve the earlier complete-key contract. DeltaDomPageInput is
extension-internal; validDeltaDomRow already permits empty cabins for state rows,
while emitted options require cabins/fares. No wire/capability or signed-worker
change is needed. Deploy distinct extension versions preserving helper, worker,
all six recoverers, bindings, preferences and stable extension identities.

Verification: compiled and packaged eight-row HNL shape; excluded partner/marked
labels with successful Main nonstops; precise time/duration/stops and zero matches;
relevant/unfiltered unknown refusal; selected return and scope reset; malformed
subset and both key domains; summary/count/query/currency drift at reads and
selection; retained cabin drift; existing P1r5 broad CD1 refusal and cache coverage.
Run typecheck and affected regressions, then a fresh skill-only consumer for HNL
initial plus actual selected return. Run the repeated matched L2 cohort only after
live retrieval acceptance. Fixture success is not live acceptance.

Session-frequency investigation remains unresolved: the previous deployment used
the normal session-preserving quit, but a restart and elapsed time were confounded.
Bracket the next required update with read-only account checks in the same runtime
mode, no credential recovery/human prompt. Only an authenticated pre-check makes
the restart observation interpretable. Record actual elapsed/results; one sample
cannot establish session lifetime. Other no-restart evidence comes from ordinary
searches rather than extra login loops.

P1r7 implementation checkpoint: shared summary filtering now precedes fare parsing;
full fare/action keys remain separate. Typecheck and whitespace checks pass.
The full suite passed 495 enabled tests (99 opt-in skips in that run); 19 focused
nonbrowser cases, nine compiled browser cases and three packaged ordinary-tool
cases pass separately. The new fixture initially rendered the registered mark
with the wrong encoding; specifying UTF-8 fixed the fixture without broadening
production parsing. These synthetic checks do not establish live acceptance.

Chrome 0.6.80 and Firefox 0.7.4 activated with fresh v17 connections, retaining the
shared worker, native helper, all six recoverers and protected profile metadata.
The private updater first refused the existing Firefox staging difference before
any installed writes; its guard was corrected narrowly against stageBundle.
A fresh skill-only consumer is testing HNL initial/selected returns and ORD.

The pre-update read-only Delta auth check reached a password page after about
48 seconds. The prior successful headless request was about 25 minutes earlier,
and auth check switched to headed mode. Because pre-check authentication was not
established, this observation cannot distinguish provider expiry from mode-change
or restart effects. No credentials were submitted by that check. Session lifetime
and the repeated matched latency comparison remain unresolved.

### L2 metadata guard repair 1 — mutable recovery report

Status: Codex and Claude explicitly aligned before applying the private control
repair. P1r7 fresh skill-only acceptance now passes: HNL initial candidates after
human recovery (145.167 seconds), actual selected Main returns with session reuse
(25.077 seconds), and constrained ORD one-way with reuse (26.355 seconds). HNL
Main Classic quotes were USD647 full round trip; ORD included USD249 nonstop and
USD285 connecting Main Classic options. The previous user-away login timeout is
retained separately, not reclassified as retrieval success.

The new repeated cohort completed a 17.277-second Firefox Delta request after its
required normal restart, then a 172.481-second Chrome request with automatic
credential recovery and no human prompt. The following United position stopped
before launch: the private guard incorrectly hashed the normal mutable
`.recovery-outcome.json` as immutable profile identity. It is the signed worker's
optional bounded method report, replaced after recovery under the profile lock.
This is a measurement-control defect, not a flight retrieval failure.

Confine the operational repair to the private `device-guards.mjs` layer. Treat
only `.recovery-outcome.json` at the two exact resolved source/profile paths as an
optional mutable report. Validate any present report with production validOutcome
and descriptor-based no-follow/nonblocking, owner-only regular-file and4096-byte
bounds. Never write, restore or delete reports. Exclude their hashes and names
symmetrically from both current and previously recorded immutable metadata sets;
validate the report instead. All bindings, selectors, connection identities,
preferences, shared helper/worker and every other metadata filename/hash remain
protected. Unknown or malformed changes still refuse operation.

Preserve the frozen product/measurement bundles, schedule, timing/selection rules,
runner/policy/lifecycle hashes and original backup records. Preserve both completed
observations and the unattempted United infrastructure record; resumption skips
that recorded position, leaving its explicit coverage gap. Record the guard's
before/after hashes and reconciliation separately. A change to runner, policy,
lifecycle or product behavior requires a separately identified cohort instead.

Verify valid report replacement/creation/absence, malformed/unsafe reports,
recorded-snapshot compatibility, and refusal of binding or unrelated metadata
changes using disposable fixtures. Re-run offline control checks, validate actual
protected state without exposing report contents, then resume ordinary collection.
Restoration must retain all existing bundle/backup checks under the amended guard.

Repair verification: all 35 offline report-guard checks passed, including the old
snapshot contract and unrelated metadata refusal. The existing schedule, manifest
and lifecycle checks also pass. Actual protected state, active bundles and optional
reports validated under both profile locks without profile writes or content
logging. The original observations and backups remain unchanged. Collection resumed
at the next United Firefox position; its ordinary tool reached human verification.
No new product code or public tool behavior is introduced by this control repair.

### L2 repeated-cohort outcome and recheck

Status: the P1r7 cohort processed all72maximum positions:22attempted,1unattempted
infrastructure gap,49not-run,0unresolved. All18Delta Chrome calls completed with
fares; two one-way calls required automatic credential recovery without a human
prompt. Delta Firefox completed one warm search, then its human window expired;
United's human windows expired in both browsers. No failed/absent call is counted
as a successful search or silently replaced.

| Delta Chrome category | Warm sample count | Mean seconds | Range seconds |
| --- | ---: | ---: | ---: |
| One-way, pooled S1/S2 | 4 of6attempts | 73.416 | 49.809–98.492 |
| Round-trip candidates, pooled S3/S4 | 6 of6 | 53.301 | 30.831–62.769 |
| Selected returns, pooled S3/S4 | 6 of6 | 46.812 | 45.814–47.681 |
| Initial plus selected return, active tool time | 6workflows | 100.113 | 76.645–109.828 |

The two recovery calls took162.236 and172.481seconds in full and are excluded
from warm means. All six return/workflow samples are conditional and unpaired
because their Firefox initial counterpart was unavailable. The lone Firefox warm
result is17.277seconds. There are zero matched warm pairs; no comparative average
or Firefox advantage is supported. Per-kind means pool two scenarios; the
one-way warm set contains repetitions2–3 only. Three repetitions and recorded
background hotel activity/uncertain device-lock intervals limit generalization.
The cohort aligned search deadlines and account observation for measurement, so
these are not production Chrome latency figures.

Claude independently recomputed the redacted timing table's arithmetic, coverage
and classifications and approved these bounded claims. Raw-log transmission was
rejected by automatic approval review for possible profile/travel disclosure;
this review therefore does not independently establish private-log provenance.
Root retained and checked the actual rows/cleanup/diagnostics locally. One review
sentence incorrectly implied the73.416-second mean included recovery; Claude
retracted it. That mean contains only warm calls; comparison fails because the
scenario/repetition coverage does not overlap, not because recovery is included.

Normal Chrome0.6.80 and Firefox0.7.4 bundles were restored with fresh connections
and unchanged protected metadata, selectors, shared worker and helper. Separate
morning ordinary Delta and United Firefox searches completed after renewed account
verification; they are outside this cohort. A new identified follow-up cohort may
repeat the same L2r2/L2r2a schedule and rules using the approved guard. Keep all
prior results and coverage gaps; do not rewrite the original cohort or combine
unmatched observations into a comparative mean. No product or policy change is
introduced by this recheck.

### P1r8 revision2 — confirm already-absent Firefox tabs during cleanup

Status: Codex and Claude explicitly aligned on revision2 before implementation.
Apply only after the frozen P1r7 measurement finishes and its normal bundles are
restored. P1r7 timings remain historical evidence, not measurements of this fix.

A pure in-memory reproduction using the actual United search producer and scoped
Firefox API returned a valid result with timings/cost but `cleanupComplete:false`.
Native removal rejected because the tab was already absent. `AccountTab.close()`
accepted a subsequent failed lookup as absence, while Firefox's ownership map kept
its entry. The unchanged worker/host cleanup gate then discarded the result.
This demonstrates a bookkeeping defect, not the cause of any particular live error.

On successful native removal, retain the existing path without another read. On
rejected removal only, call native `tabs.query({})` once. Require an array of
non-null, non-array objects with unique safe positive integer tab IDs. A successful
validated inventory that omits the owned ID establishes absence: delete only that
ownership entry and continue existing window cleanup. If the ID is present, the
inventory is malformed, or the query rejects, retain ownership and rethrow the
original removal error. Read only IDs; retain/log no returned tab metadata.
Use an unfiltered inventory so movement to another window/container cannot be
mistaken for absence. Add this method only to the native `FirefoxBrowser` interface.

No removal retry, shared `AccountTab` change, host acknowledgement/protocol change,
parser change, credential change or new timeout is in scope. Unknown absence is
still incomplete cleanup. Even if `AccountTab.close()` locally resolves after its
inherited lookup-error heuristic, it cannot clear the scoped map: the public
`cleanupComplete()` gate must continue to reject uncertainty. This explicit boundary
resolves Claude's dual-authority concern; preserving diagnostics when cleanup
cannot be established is deferred to a separate design.

Acceptance: normal removal makes one removal and zero inventory queries; confirmed
absence makes one of each and completes cleanup; present IDs (including moved tabs),
query rejection and malformed inventories preserve the original error and ownership.
Other owned tabs remain tracked. The composed producer reproduction must preserve
its valid result/timings/cost with true cleanup on confirmed absence, while the
remove/query/get-all-reject case retains false cleanup and host rejection.

Verify typechecking, focused Firefox tab/lifecycle/worker regressions and the pure
producer reproduction. Deploy a versioned Firefox bundle with shared signed helper,
worker, connection identity and profile bindings unchanged. A fresh subagent must
read the skill and call the ordinary tool for a realistic live search without
implementation hints; a login fallback alone does not pass retrieval. Record the
new head/spec revision in the independent Claude PR review. Recovery is to restore
the previous verified extension bundle through normal managed-browser shutdown;
never force-delete profile data or loosen cleanup/identity checks.

### L2r2a recheck — final September14 measurement

Status: collection complete on the frozen P1r7 source at a0b002a, before P1r8.
Same four scenarios, three repetitions, rotation, filters and aligned experimental
timing policy as L2r2/L2r2a. This is a separate cohort; do not pool the preceding
cohort's values into these statistics. All72maximum positions are accounted for:
63attempted,9conditional returns not run,0infrastructure gaps,0unresolved.

| Source/browser | Successful/attempted | Natural failures | Operator-censored | Return positions not run |
| --- | ---: | ---: | ---: | ---: |
| Delta Chrome | 18/18 | 0 | 0 | 0 |
| Delta Firefox | 9/15 | 6 | 0 | 3 |
| United Chrome | 15/15 | 0 | 0 | 3 |
| United Firefox | 12/15 | 2 | 1 | 3 |

There are54successful calls, including five United Hawaii queries with zero
matching nonstops (Chrome3,Firefox2). Returns were omitted after unavailable
Delta Firefox initial results or no common available United Hawaii outbound.
Three Delta Chrome selected returns are unpaired. No failure was replaced.

The following46samples are successful live fare retrievals with session reuse,
complete diagnostics and selector cleanup. Recovery, zero-match results, failures
and the censored call are excluded. All figures are seconds, descriptive only:
successful subsets differ between browsers and carry survivorship bias.

| Source/browser | Category | n | Mean | Median | Min–max |
| --- | --- | ---: | ---: | ---: | ---: |
| Delta Chrome | One-way | 4 | 108.356 | 98.683 | 79.966–156.091 |
| Delta Chrome | Round-trip initial | 6 | 86.629 | 79.484 | 41.740–157.098 |
| Delta Chrome | Selected return | 6 | 143.003 | 92.041 | 51.795–434.237 |
| Delta Firefox | One-way | 4 | 35.120 | 35.714 | 30.661–38.392 |
| Delta Firefox | Round-trip initial | 3 | 35.080 | 38.929 | 22.848–43.464 |
| Delta Firefox | Selected return | 2 | 30.136 | 30.136 | 28.905–31.366 |
| United Chrome | One-way | 5 | 92.511 | 106.165 | 58.631–117.676 |
| United Chrome | Round-trip initial | 3 | 73.442 | 56.151 | 52.464–111.710 |
| United Chrome | Selected return | 3 | 99.700 | 100.119 | 71.776–127.205 |
| United Firefox | One-way | 4 | 104.485 | 97.006 | 48.284–175.642 |
| United Firefox | Round-trip initial | 3 | 102.165 | 77.275 | 50.348–178.873 |
| United Firefox | Selected return | 3 | 114.959 | 81.942 | 57.286–205.650 |

Actual initial-plus-selected-return active tool time (excluding scheduled gaps):

| Source/browser | n | Mean | Median | Min–max |
| --- | ---: | ---: | ---: | ---: |
| Delta Chrome | 6 | 229.633 | 171.525 | 113.109–591.335 |
| Delta Firefox | 2 | 61.024 | 61.024 | 54.214–67.835 |
| United Chrome | 3 | 173.142 | 156.270 | 124.240–238.915 |
| United Firefox | 3 | 217.125 | 159.217 | 107.634–384.523 |

United fare-bearing round trips cover S3only; Delta pools S3/S4. Matched warm
Delta pairs are3one-way,3initial,2return,2complete workflows; United has3of each.
Every category remains below the preregistered6pair gate: no comparative mean,
speedup claim or universal browser winner. Three repeats, varying completed
subsets and uncontrolled background/device activity limit generalization. These
are aligned-observation experiments, not production Chrome latency estimates.

Recovery and failures remain in the accounting:

- Successful Delta Chrome recovery calls took169.712seconds with human readiness
  and183.092seconds with automatic recovery; United Chrome took81.161seconds
  with human readiness. Full wall time is retained; no estimated human time is
  subtracted. Three other recovery-involved calls did not complete successfully.
- Five Delta Firefox code12 injection failures took14.377–23.169seconds after
  account/form readiness. Coarse diagnostics span readiness, observer and page
  action; they do not establish which injection failed or that an action ran.
- United Firefox recovery failed after80.616seconds without human readiness.
  A later ordinary call succeeded, so this does not prove permanent expiry.
- One United Firefox call naturally failed after1132.972seconds with code12.
  Diagnostics stop at browser connection; its underlying cause remains unknown.
- Another United Firefox call detected human completion, then kept rejecting the
  page query. An8second observer counted50future state calls returning query
  mismatch, restored the original function, and made no page actions. The ordinary
  coordinator was then interrupted:694.341seconds,code130,operator-censored.
  That brief observation does not prove a permanent hang. Its partial running
  diagnostic is retained; selector cleanup completed. The unchanged coordinator
  resumed remaining positions without replacing this sample.
- The last Delta Firefox human recovery expired after1037.421seconds without
  verified completion. No call remains pending from this cohort.

Root audited the original records locally. Claude independently recomputed the
allowlisted redacted numeric rows, coverage, warm statistics and workflow sums;
arithmetic/classification approved. Two prose slips about Delta failure counts
and a still-pending call were explicitly withdrawn. Private-log provenance was
not sent to or independently audited by Claude. Both normal bundles were restored
with fresh connections and unchanged selectors, bindings, shared worker/helper.
Firefox remains experimental: the results do not justify replacing Chrome or
claiming longer sessions. P1r8 fixes the independently reproduced cleanup defect;
it does not retrospectively explain or remove these observed failures.

### P1r8 revision2 — implementation and validation

The native Firefox adapter now confirms absence using one validated unfiltered
tab inventory after failed removal. Unknown absence retains ownership and the
original error; no action is replayed. Firefox0.7.5 activated with a fresh connection;
Chrome0.6.80 and shared signed worker/helper, connection identities, profile
bindings and selectors are unchanged.

Typechecking and75focused tests passed across tab ownership, actual producer
composition, packaged worker mode/cancellation, lifecycle and host cleanup gates.
The original pure United producer reproduction now preserves its valid error
result, timings and cost with confirmed cleanup. The unknown-inventory case still
produces false cleanup, which the unchanged host rejects. This is synthetic
regression evidence, not live acceptance.

A fresh subagent then read the flight skill and used the ordinary search command
for a synthetic United SEA–DEN request,March9,2027,one adult,nonstop,noon or later,Main/Economy and
a USD500limit. It fetched live results in35.78seconds without human verification:
UA1411(12:46–16:30),UA531(15:51–19:35),UA1218(19:10–22:55),all Economy Standard
USD199per person one-way. Exit0; no active operation remains. This passes ordinary
consumer usability/retrieval acceptance; it does not prove a live already-absent
tab occurred or replace the controlled cleanup reproduction. P1r8 did not change
the shared parser or establish Delta failure recovery.

Independent Claude review of [PR8](https://github.com/ZeratuuLL/personal-assistant/pull/8),
head91550685ac296f44307a3444a9561f022c237da8 against P1r8 revision2 and the final
L2r2a recheck, returned APPROVE with no blocking findings. The reviewer inspected
the exact tracked diff and supplied full source/test context. A suggested nonempty
inventory requirement was declined: a successful empty native inventory is valid
when the final tab has closed, and requiring another tab would reintroduce that
failure. Additional safe cleanup diagnostics remain deferred; query failure still
preserves the original removal error. Live absence-path activation and the causes
of the recorded Delta/United failures remain unproven. Review of any record-only
successor is identified separately in the PR description.

### P1r9 — Delta stability and airline-owned routes

Status: implemented; live acceptance complete. The user chooses Alaska's existing
headless accessor, Firefox
as Delta's primary with Chrome fallback, and Chrome for United. This supersedes
the earlier experiment's recommendation to leave both airlines on Chrome. The
historical measurements remain unchanged; a Chrome rescue cannot count as Firefox
success or establish Firefox latency. This plan also serves as the reference spec.

#### A1 revision2 — localize Delta injection failures

Status: Codex and Claude explicitly aligned on A1 revision2 before implementation.
The pure actual-producer/native-adapter matrix reproduces the same coarse
`execution-open-filter-injection-failed` result from nine different failures.
Readiness, MAIN observer reads and ISOLATED page actions can all produce it.
Some variants dispatch no page action; another can lose a result after an action.
This demonstrates ambiguity, not the cause of the five live failures. Document
turnover after form submission is a hypothesis, not an established diagnosis.

Retain finite injection failure information at the native adapter/AccountTab
boundary: readiness/initializer/run point, native rejection versus error-result,
empty/multiple results, absent document/result, document mismatch, invalid readiness
and deadline. Classify native exceptions only into finite known categories such
as invalid-document, host-permission, script-reference, script-type, clone-error
and other. Never retain raw exception messages/stacks, page data, URLs or IDs.
The Delta producer records phase, action, ready/observer-read/page-action substep
and current invocation's action effect: not-attempted, confirmed or unknown.
Once a page-action injection starts, a lost result is unknown. Metadata cannot
authorize a retry. Keep execution targets, attempts, readiness, timeout, identity,
cleanup and parsing behavior unchanged in this diagnostic stage.

Add an optional exact-key, closed-enum `injection` diagnostic only when the
unchanged reason identifies an injection failure, and
validate it in the ordinary search host before the harness writes its private
diagnostic log. Normal tool output remains concise. The ordinary CLI imports the
host directly; the installed signed credential worker uses only its unchanged
recovery action/result. Therefore A1 updates the Firefox bundle and ordinary CLI
validator, preserving the handshake, capabilities, auth schema, shared worker,
native helper and installed Chrome bundle. Unknown diagnostic fields fail safely.
Deploy the updated CLI validator and Firefox bundle together: an old validator
would safely reject but lose the more precise failure information.

Verify the actual-producer matrix, exact diagnostic validation, absence of raw
exception material, unchanged action counts and cleanup, ordinary host acceptance,
diagnostic-file output and typechecking. Activate a versioned Firefox build through
normal managed shutdown with exact bundle backups; preserve device connections,
bindings, selectors and shared installation. Recovery restores only owned changed
extension files. No Chrome restart or shared worker deployment is needed for A1.

A1 live acceptance localizes a formerly observed failure using ordinary uncached
searches. Non-recurrence alone is recorded as unexplained, not fixed. A2 will apply
only an evidence-supported repair after the affected design is jointly aligned.
Read-only re-observation may be appropriate; replay of an uncertain page action
is prohibited. Final stability acceptance requires at least twelve consecutive
uncached retrievals across four varied one-way/round-trip scenarios, including
initial and selected-return capture, plus warm reuse and a normal runtime restart.
Use shipped settings, not an altered benchmark build or new short time limits.
Firefox currently ships with search observation enabled and unbounded search
waits. If read-only evidence demonstrates a stuck operation, interrupt it and
record operator censoring; that attempt never counts toward twelve successes.
Retain failures, empty results, recovery, cancellations and human time separately.
A fresh skill-only subagent must complete the ordinary consumer task; fixtures are
regression evidence, not live acceptance. Human-verification expiry is a separate
failure track and does not prove a parser defect or bad password.

#### B revision3 — routing contract

Status: Codex and Claude aligned at the interface level. Verify the described
seams against local code before integrating; material discrepancies reopen the
affected discussion. Offline interface/regression work may proceed while A2
awaits live evidence. Activation requires A2 evidence and a validated complete
deployment. Claude reviewed non-sensitive interface summaries for B, not the
authentication source. Independent review of the actual implementation remains
required before completion.

Keep one public flight tool. Providers own ordered access routes: Alaska headless,
Delta Firefox then Chrome, United Chrome. Session checks, credential recovery,
search and cache provenance must consistently use the actual route for the same
source/profile. Do not mutate a persistent browser selector between attempts or
compare independently salted browser identity digests. Preserve the account
anchor and verify the selected account on every route. A return attempt reopens
the search and selects exact flight/fare values, never browser-specific IDs.

Try supported automatic paths before one final human-login handoff. Preserve
cancellation, trust/identity errors and busy/locked profiles; do not retry a
rejected password on another browser. Empty results are valid results. A fallback
requires the previous operation to be closed with verified cleanup. Record each
route's outcome and duration, including Firefox failure followed by Chrome rescue;
cache writes belong to the verified route that actually served the result.
Alaska behavior and United's Chrome parsing stay
unchanged. Cross-route regression tests and fresh ordinary-tool live acceptance
must cover default selection, fallback, account isolation and final human recovery.

Place the route coordinator outside fixed-route cache/search attempts. Each route
has its own cache partition and unchanged before/after binding guard; no mutable
route change can occur inside that guard. Delta/United cannot invoke the existing
nested recovery loop before trying a usable secondary session. Keep typed failure
context until final rendering: browser, phase, reason, eligibility and positive
cleanup confirmation. A validated Firefox result has passed its cleanup gate;
host disconnect or invalid response has not. Missing browser/setup before an owned
command can permit fallback. Unknown exceptions remain terminal. Cache/result
metadata records the route actually used, including Firefox failure/Chrome rescue.

Credential recovery receives an explicit non-secret browser and human policy
through the native helper and worker. Add optional `--browser` and
`--human-policy allow|after-password` for supported airline routes, validated in
both components. Legacy calls without flags retain their existing behavior;
Alaska and hotel calls do not acquire route flags. United's ordinary route is
Chrome. Firefox's first credential attempt uses `after-password`: a failure before
any password dispatch returns for a safe Chrome attempt, while a submitted or
uncertain password permits only the existing same-tab human continuation. The
final Chrome candidate uses `allow`. Both reusable sessions are considered before
any Keychain access. Never submit another password after rejection or uncertainty.

The existing `passwordAttempted` boolean acknowledges a returned submission; it
does not prove absence of a submission after a lost reply. Add a separate
`passwordSubmission: false|true|unknown` state. Set unknown immediately before
either password-capable driver call and true only after a positive acknowledgment;
never infer false from missing events. Preserve this evidence across exceptions
and cleanup failures. Unknown plus no existing account proof cannot establish a
new account or authorize another password. Human readiness remains an actual
opened page, never a timer-extension signal.

An atomic, private, bounded version2 recovery outcome records the actual route,
submission state, cleanup confirmation and final disposition for the exact helper
PID/start/result. Only an explicitly validated false submission and confirmed
cleanup can authorize secondary credential recovery. Missing, stale or legacy
version1 reports cannot authorize replay; continue accepting version1 for existing
Alaska/hotel method reports. Keep attempts separate rather than merging their
capped event lists or selecting the first historical failure. Native90second and
caller110second automatic bounds are per helper invocation, not the whole ladder.
Only real human readiness clears the current candidate's automatic bound.

Identity anchoring must work in both browser directions. Verify the observed
account against the selected-route proof and any other-route alias anchor using
each proof's own salt; conflicting trusted bindings stop the operation. A browser
currently displaying another account requires the existing intended-profile
login flow. Missing route bindings require submitted-credential proof or a verified
other-route anchor, never unverified account adoption.

Route/human-policy protocol changes require matched CLI, Firefox and Chrome flight
bundles, composed worker and native helper. Version the helper/worker and browser
capability contracts so partial installations fail clearly. Preserve the composed
hotel recoverers and their extension protocol; verify legacy calls and worker
startup outside the repository before installation. Native helper upgrades use
the existing deliberate upgrade/OS authorization path, without re-enrolling
credentials. Preserve exact rollback artifacts and coordinate shared installation
with other work. Do not activate a fragmented protocol/trust set.

Regression acceptance covers flag/source legality and legacy calls, worker parity,
strict PID-bound outcomes, lost password reply without replay, both sessions before
Keychain, cache partition/provenance changes, unknown cleanup refusal, unchanged
filters and selected-return values, account conflicts and original Alaska/United
behavior. Live acceptance includes healthy Firefox, Chrome session rescue, Chrome
credential recovery when Firefox is unavailable, and one actual human handoff when
needed. Record these separately from the twelve-success Firefox stability gate.

#### A1 revision2 — implementation checkpoint

The Firefox0.7.6 diagnostic build and matching ordinary CLI validator are active.
Fifty-two focused regressions passed without skips, covering actual producer
failure variants, native tab lifecycle, result validation, the ordinary WebSocket
host and private diagnostic files. Typechecking and diff checks passed. A source
review caught string coercion accepting array-valued enums; actual-string checks
and array/nested-array negatives now pass. The follow-up review found no remaining
blocking issue in the affected diff. These tests preserve action counts and
cleanup; no retry or parser repair has been introduced.

Normal Firefox restart and fresh connection were verified. The installed Chrome
bundle, shared signed worker/native helper, connections, bindings and selectors
were unchanged. This preserves the separately composed hotel recovery support.

The first ordinary uncached live repro (SEA–LAX, December22,2026, Main, nonstop,
06:00–12:00 departure) observed a signed-out Firefox session. The tool's existing
recovery flow then reported a real verification-ready page. Retrieval has not
completed at this checkpoint; it is not a parser-stability pass and does not yet
localize the historic injection failures. A2 and airline routing remain unfinished.

The running request subsequently detected human completion without a chat signal,
verified the account again and returned two Main Classic nonstop options at
USD289. A fresh skill-only consumer then repeated SEA–LAX successfully in27.724s
and reproduced a failure on ORD–SEA in8.186s. The new diagnostic localizes it to
the outbound open-filter page-action injection: native rejection, host-permission
category, effect unknown. The only completed stages were account-before1074ms,
search-navigation1969ms and form-ready4697ms. No credential recovery was requested;
owned cleanup completed. This is a retrieval failure, not an empty result or
evidence of expired authentication. The consumer stopped without retry and did
not attempt the remaining round trips.

B contract scaffolding now includes matching pure Swift/TypeScript parsers for
the complete non-secret browser/human-policy flag pair; the production entry
points do not use it yet. Legacy invocations remain unchanged. Three TypeScript
contract tests and all308 native helper assertions pass, without skips, Keychain
access or browser use. Typechecking passed. A separate synthetic reproduction
confirmed that both password-capable driver paths can report the legacy false
boolean after a lost reply; cleanup can also overwrite evidence. The planned
explicit unknown state must survive both boundaries before fallback is enabled.

#### B revision4a — proof and routing refinements

Status: Codex and Claude explicitly aligned at interface level; local exact-code
verification and final independent review remain required. This refines B3 without
changing its activation gates or acceptance requirements.

Use each fixed-route search's own read-only account-before check as its session
probe; do not add redundant auth preflights. A validated account-required result
may advance to another route only after confirmed owned-tab cleanup. Route errors
remain typed until final rendering.

A route lacking its own binding may use the other route's validated account proof
for a read-only search without writing a new binding or accessing Keychain. Cache
provenance includes actual browser/connection identity, proof origin and binding
provenance, checked before and after retrieval. Later native binding establishment
or connection changes invalidate anchor-backed entries. Missing all proofs needs
recovery; a malformed trusted proof is terminal.

When both proofs exist, the browser verifies each against actual identity with its
own salt: both match permits results; exactly one match returns binding-conflict;
neither match requires intended-profile recovery. No independently salted digests
are compared. Search/check requests carry an optional secondary proof; recovery
already returns identity privately to the signed worker, which verifies both
proofs locally. No raw identity leaves that boundary. Route/submission contracts
still require the composed worker and helper upgrade described in B3.

Explicit recovery routing uses the complete --browser/--human-policy pair in either
order. Duplicate, partial, unsupported-source and invalid values fail before any
credential read. United explicit routing permits Chrome only. Absence preserves
legacy Alaska/hotel behavior. Submission unknown survives exceptions and cleanup;
only false plus positively confirmed cleanup permits a secondary credential call.

#### A2 revision2 — wait for the results document before filter actions

Status: Codex and Claude explicitly aligned before implementation. The observed
native host-permission rejection occurs in open-filter after form submission.
Navigation invalidating the script target is a hypothesis supported by source
ordering and Mozilla bug2047009, not a directly recorded live navigation event.

In the Firefox Delta observation path, insert a read-only results-document gate
after acknowledged Find Flights and after acknowledged outbound fare selection,
before the response observer and filter action. Reuse the parser's live-validated
www.delta.com paths: /flightsearch/search-results for outbound, and its /return
suffix for returns. Query strings are ignored. Accept same-document SPA changes;
do not require a new documentId. Existing query/date/passenger/currency checks
still authorize every result and action.

The tiny fixed predicate is targeted to the adopted documentId. Expected path is
ready; known preceding form/outbound path is waiting; recognized SFAF is a terminal
provider error; other allowed-origin complete paths are terminal unrecognized;
untrusted origins stop. Read-only invalid-document/host-permission re-observation
is allowed, with positive permission loss terminal. No credential, form or fare
action is replayed; an unknown open-filter effect remains terminal. Normal Chrome
behavior is unchanged. Preserve existing bounded allowances and unbounded Firefox
observation; do not invent a short experimental timeout. Demonstrated stuck runs
remain eligible for explicit operator censoring, never success.

Regressions cover the old interactive form before delayed document replacement,
native rejection during the read-only gate, same-document changes, exact outbound
and return paths, unknown/error/untrusted pages, cancellation and no duplicated
form/selection actions. Retain A1 diagnostics. Live acceptance still requires12
consecutive uncached retrievals across the four scenarios and a fresh skill-only
consumer. Recurrence after the gate reopens the navigation hypothesis; fallback
rescues and censored/expired runs never count as Firefox stability passes.

#### A2 revision2 — implementation checkpoint

Firefox0.7.7 is active with the results gate. Seventy-one focused and92 adjacent
account/search tests pass without skips; typechecking and diff checks pass. Review
found that the gate's preliminary readiness/initializer could bypass its revoked
permission check. A gate-specific readiness policy now covers all three read-only
boundaries; additional tests pass and the follow-up source review is clear.

Activation confirmed a fresh Firefox connection while preserving ordinary Chrome,
the composed shared worker/helper, browser connections, bindings and selectors.
A fresh skill-only live consumer is testing the four scenarios. No live stability
pass is claimed yet. The pure B route coordinator has separate regression coverage
but is not connected to production adapters; helper flags, submission evidence,
dual proofs, cache partitions and atomic compatible deployment remain unfinished.

The fresh skill-only consumer then completed12 consecutive uncached retrievals
across SEA–LAX and ORD–SEA one-way searches, and SEA–SFO and SEA–HNL initial and
selected-return searches. All12 passed without human help or consumer retries.
The mean was22.891s, range17.680–30.870s; total active tool time274.693s. The six
repeated responses matched apart from capture timestamps. Main Classic fares were
USD289 SEA–LAX one-way, USD191 ORD–SEA one-way, USD317 SEA–SFO round trip and
USD647 SEA–HNL round trip per adult. This satisfies the A2 retrieval acceptance
gate for these scenarios, without proving session longevity or Chrome fallback.
Restricted-shell help/recorder compatibility errors occurred before provider
access and are recorded separately from the retrieval denominator. B integration
and its independent review remain outstanding.

#### B revision5 — recovery proof and cleanup corrections

Status: Codex and Claude aligned before implementing these refinements. B4a's
remaining requirements continue unchanged. Review exposed three gaps:

- Routed recovery also receives the optional secondary account proof. When a
  current identity is observable, classify it against both proofs before any
  account mutation: both match permits reuse, exactly one match is terminal
  binding-conflict, neither match permits intended-profile recovery. A signed-out
  entry has no identity to classify; require the same dual check after login or
  human completion. The worker retains its final private dual verification.
- Choose the human policy after both session routes. Firefox uses after-password
  while a Chrome credential candidate remains. When Chrome is positively absent
  or unavailable during setup and Firefox is the only credential candidate, it
  uses allow as the final route. Do not infer Chrome credential ineligibility
  from an unknown or soft failure. No secondary password follows a true/unknown
  submission or any human handoff.
- Routed Chrome search/check, including ordinary United requests, must return
  positive owned-tab cleanup evidence. Tolerant close plus failed lookup is not
  absence proof. Track creation and acknowledged removal; rejected creation or
  ambiguous removal stays unknown. Require cleanupComplete in the matching
  routed envelope. Legacy envelopes retain their exact shape; Firefox keeps its
  existing positive native-absence check.

These are part of the matched route protocol deployment. Neither the new helper
nor a partial browser/worker combination is installed before compatibility tests
and preservation of the composed hotel recoverers. New regressions must cover
dual-proof conflicts before password dispatch, final-candidate human policy,
lost create/remove replies, and terminal/progress evidence consistency.

#### B revision5 — implementation checkpoint

The ordinary search and authentication entry points now select fixed provider
routes: Alaska retains its headless adapter, Delta uses Firefox then Chrome,
and United uses Chrome. Each route owns its cache partition and verifies both
available profile proofs. Empty search results require the same final account
verification as returned fares. Cancellation while acquiring a profile lock stops
before opening a browser. An explicit manual login performs a dual-proof precheck,
one human handoff, and a final dual-proof check; it never advances to another
browser after that handoff starts. Missing credentials return secure-setup guidance
instead of starting enrollment from an ordinary search.

Live recovery exposed an error-label regression: native credential access denial
was rendered as an invalid account binding. The harness preserves it as terminal
`credential-access-denied` / `KEYCHAIN_ACCESS_DENIED`, including helper validation
and explicit enrollment failures. Enrollment also preserves existing terminal
busy, locked, cancelled and credential-setup classifications. Enrollment diagnostics
begin only when enrollment is explicitly permitted. This changes guidance only;
unverified submission and cleanup remain unknown, and no fallback or password
replay is authorized.

The correction passed 31 new pure regressions and 119 focused checks, plus
typechecking and diff validation; installed browser/helper/worker bytes did not
change.

The helper/worker protocol2 and matching browser recovery contract are implemented.
The version2 outcome binds explicit route, password dispatch, human progress and
cleanup evidence to the exact invocation. Chrome owned-tab cleanup and Firefox
native-absence checks are required before eligible fallback. A composed worker
candidate preserves all existing hotel recovery inputs; activation and rollback
are coordinated with the separate hotel work and preserve its browser state.

The final integrated regression run passed 763 tests, with 100 optional browser
fixtures skipped and no failures or cancellations. Focused checks cover 22 routed-auth
cases, 38 actual browser search dual-proof cases, 6 setup cases, cancellation and
the signed-worker receipt contract; all passed. The native helper passed 325
assertions, and the matched browser bundles and signed native candidate build.
The ordinary `npm test` command now includes the worker protocol tests.
Matched activation, new ordinary-tool live route
acceptance and independent review remain pending. The earlier12/12 Firefox
retrieval cohort remains separate evidence and does not establish Chrome fallback
or automatic password recovery for this new routing contract.

#### B revision5 — activation, review and first routed live acceptance

The matched protocol2 helper/worker, Chrome 0.6.81 and Firefox 0.7.8 were activated
on September 14. Both browsers produced fresh authenticated extension hellos;
protected profile/binding/configuration metadata was unchanged. All six installed
recoverers and the existing hotel recovery inputs were preserved. Exact previous
apps and owned extension files remain available for guarded rollback. This was
installation verification, without a provider or credential operation.

A fresh skill-only subagent then ran one ordinary uncached search per source for
SEA–LAS on March 9, 2027, one adult, nonstop Main fares. Alaska passed in 21.6s
with eight matches (five displayed), each Main amount158.40 with currency still
unverified. Delta failed in 51.3s and United in 19.3s, both before human readiness.
Delta considered Firefox and Chrome sessions before credential recovery; United
used Chrome. Both reached native credential access denial, which was incorrectly
mapped to account-binding failure. The separate secure helper access check
confirmed `access-denied`; the existing `auth authorize` maintenance operation
was started. The consumer did not improvise authentication or retry. Multi-source
live acceptance failed and is not counted as a retrieval pass.

Independent Claude Code review of PR8 head23917239a404c7213efbf2e5d0d985945a9178d5
against P1r9 A2r2/B5 returned APPROVE with no blocking findings. The review inspected
the actual diff and ran focused checks, with no provider errors or permission
denials. Review suggestions: document the adapters' dependency on the host cleanup
gate (comments added); retain the common auth adapter's unused-by-routed-search
cache-provenance interface for compatibility; keep exact live-validated Delta
paths until evidence supports additional variants; retain the documented bounded
permission-retry categories. The subsequent access-denial correction and live
evidence require their own follow-up review. PR:
https://github.com/ZeratuuLL/personal-assistant/pull/8.

Next acceptance: finish normal macOS authorization without changing credentials,
repeat ordinary live searches, and test real Chrome retrieval under a separately
labelled, controlled Firefox handshake outage. The controlled pause is not a
search deadline or a natural Firefox failure; the process is resumed by an
independent watchdog and checked afterward. Chrome fallback and post-upgrade
password recovery remain unproven until those requests finish successfully.

#### B revision5 — verify reusable authorization

Status: scoped CLI correction; native binaries and browser protocols stay unchanged.
The first successful interactive authorization was followed by a fresh ordinary
consumer: Alaska passed in15.95s; Delta failed in33.66s and United in18.28s with
`KEYCHAIN_ACCESS_DENIED`. A separate noninteractive Delta access check also failed.
Interactive permission therefore did not prove access for the next process; the
user's exact first dialog choice is unknown. A second normal Delta authorization
and a fresh noninteractive helper access check then both passed.

`auth authorize` must verify reusable access itself: after interactive success,
start a separate helper `status --verify-access` invocation before printing success.
Only that second invocation's successful status establishes background access.
Preserve denied, locked, cancelled and other typed failures; do not retry, enroll,
submit provider credentials or edit Keychain ACLs. Allow the verify-access invocation
option only for status, validated before spawning. Explain that the OS's optional
Always Allow choice permits reuse, without assuming it was selected.

Acceptance covers authorization success followed by noninteractive denial,
both checks succeeding, first-step failure without a second invocation, invalid
option/operation combinations before launch, and unchanged recovery invocations.
Use focused subprocess fixtures for the CLI boundary and a live ordinary
authorization followed by the documented search. No new native-helper build is
needed, so installed helper/worker hashes and browser bundles remain unchanged.

Implementation verification:75 focused tests passed without skips, including34
new subprocess cases with isolated synthetic helper executables. The real CLI
must observe two different helper PIDs, reject interactive success followed by
background denial, preserve typed failures and keep recovery arguments unchanged.
Typechecking and whitespace checks passed. These are regression fixtures. A fresh
skill-only consumer then ran ordinary United `auth authorize` once: exit0 in1.920s,
with verified background access and no additional human action. No airline login
or password acceptance is implied by that maintenance result.

Independent Claude Code review of preceding head
6b655e85caacff83eee8c7fcf30bfdff941eb159 approved the access-denial classification
fix with no blocking findings, provider errors or permission denials. Its later
read-only diagnosis also agreed with the fresh-process authorization correction;
that discussion is not a review of the final implementation. Subsequent actual-diff
review of committed head6a9f3084890c49258d1c29bb7d7737f9aad3fd43 returned APPROVE
with no blocking findings, material suggestions, provider errors or permission
denials. This records the review of that implementation, not of later changes.

#### B revision5 — post-authorization live retrieval

The unchanged Delta SEA–SFO April13 request resumed after actual human verification
and returned five fresh nonstop options. Total tool time was694.397s including
human waiting. Diagnostics independently confirmed: Firefox session required,
Chrome session required, then Firefox recovery with validated-v2 evidence,
acknowledged password-form action, completed human verification and confirmed
cleanup. Firefox's subsequent live retrieval took35.669s. The successful recovery
does not establish unattended password acceptance or a normal latency sample.

A separate fresh skill-only consumer completed SEA–HNL March16–23 initial and
selected-return searches in23s and22s. Both used the ordinary public command with
forced refresh, returned through Firefox with confirmed cleanup, and needed no
retry or human help. DL351 outbound with DL673, DL359 or DL440 return each quoted
USD897 per adult for Main Classic, full round-trip price. These two current-routing
calls are separate from the earlier12-call A2 cohort; do not pool their averages.

At this checkpoint, United's unchanged ordinary SEA–SFO request had emitted genuine
human-verification readiness and was still pending. Three-source recommendation coverage, controlled
Chrome session rescue and Chrome credential rescue with Firefox unavailable are
still open. The prepared outage check must wait for current native operations to
finish; no fallback result has been claimed from the preparation or fixture tests.

#### B revision5 — completed routed retrieval and fallback acceptance

The prior United human-verification request ended with VERIFICATION_REQUIRED after
942.349s including its human wait; the page had already closed when the user returned.
A fresh documented manual login opened a new page and detected authentication
without requiring a chat completion signal. The same skill-only consumer then
repeated its ordinary SEA–SFO April 13, 2027 search once: exit 0 in 92.836s, nine live
nonstop Economy Standard options at USD 129, without another human request.

The consumer's five recommendations cover all three sources: United UA737
09:02–11:20, UA1129 11:44–13:53 and UA677 17:30–19:43 at USD 129; Alaska AS1463
15:44–17:56 Main amount 173.74 with currency unverified; Delta DL1412 09:50–12:12
Main Classic USD 197. Prices are per adult, one-way; times are airport-local.
Captures span 23:51 UTC September 14 to 03:09 UTC September 15. Every underlying call
fetched live; these are representative source-covering choices, not a simultaneous
or guaranteed global cheapest-five comparison. Basic/Saver products were excluded
from recommendations by their exact names, not by claiming that the coarse cabin
comparison is a strict no-Basic output filter.

Two separately labelled controlled Firefox handshake outages then exercised the
unmodified ordinary Delta tool with forced refresh: SEA–SFO April 20, 2027, one adult,
nonstop, Main, departures 18:00–23:59. An independently armed watchdog resumed only
the verified managed Firefox process after 50s. Both commands returned live DL2635,
SEA 21:25–SFO 23:41, Main Classic USD 197 per person one-way. Neither requested human
help. These outages are deliberate fallback tests, not natural Firefox failures,
Firefox stability passes or representative search-latency measurements.

| Controlled fallback case | Total command seconds | Actual route evidence |
| --- | ---: | --- |
| Chrome credential recovery | 151.389 | Firefox unavailable 35.167s; Chrome session required 22.184s; Chrome recovery 38.676s with validated-v2 acknowledged password submission, no human action and verified account; live Chrome retrieval 54.070s. |
| Chrome session reuse | 121.586 | Firefox unavailable, then live Chrome session retrieval 84.704s; no recovery or password call. |

Both tests confirmed owned-command exit, a fresh Firefox hello afterward, unchanged
protected profile/binding/configuration metadata and positive route cleanup.
Thus current live gates now cover healthy Firefox, Chrome session rescue, Chrome
saved-credential rescue with Firefox unavailable, and actual human continuation.
The 12/12 A2 stability cohort and the two newer routed round-trip calls remain
separate. The latest source code is unchanged from 6a9f308; this checkpoint updates
evidence only. PR8 records the final commit-specific independent review verdict.

Remaining limits: longer Delta/United session lifetime was not demonstrated; a
provider can require human verification again. Multiple real accounts were not
available for live switching tests; account conflict/isolation remains regression
coverage. Alaska currency is unverified. Firefox installation packaging remains
deferred; Delta/United retain their documented one-adult cash and supported-fare
constraints. These limits are not converted into successful live claims.

#### P1r9 — integration with Google workspace PR9

Main update 4483406 adds Google account, Gmail and Calendar utilities; merging it
also brings the earlier device-state/setup changes from PR7. Preserve both README
additions and both test entry points. No flight/provider/recovery behavior changes
are intended. Acceptance: production flight, browser, worker and native-helper
source matches reviewed parent 3015ef0; Google, device-state, setup and private
capture utilities match main; typechecking and the existing Node, Google,
device-state and Slack suites pass. Existing live flight acceptance remains
applicable because the manual conflict resolution changes documentation only.
Independent review of the merge result is required before pushing the resolved PR.

Integration verification: typechecking passed; Node tests passed840 with100 optional
browser fixtures skipped and no failures; Google129, device-state15 and Slack44
checks passed through the frozen uv environment. Production flight/authentication
source is unchanged, and imported Google/device-state/setup/capture files match
main exactly. This is merge regression validation, not a new live-provider test.
