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
