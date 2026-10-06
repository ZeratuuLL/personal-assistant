# Hilton session reuse before credential recovery

Revision: human-fallback-core-r1. Status: implemented with passing targeted
regressions, independent Codex source review, and fresh Hilton cash-price E2E after
human login. Claude aligned on the design; its source review remains pending under
the existing source-export restriction. Full everyday-Chrome and four-provider
acceptance remains incomplete. This file is the reference spec for the bounded
session-first and human-fallback repair; it extends the existing Hilton recovery
and native-price plans.

## Account-route recognition correction r1.1

Status: implemented locally with focused regressions and typecheck passing; live
acceptance pending. A human successfully signed into Hilton in the connected
everyday Chrome profile, but both a normal account check and a fresh search still
reported `native-session-missing`. The check was opening Hilton's login app and
then relying on client-readable `webGuestMetadata`, which was absent. Account
checks now open the fixed same-origin authenticated account application at
`/en/hilton-honors/guest/my-account/`. Explicit human login and saved-credential
recovery continue to use `/en/hilton-honors/login/`.

The existing strict SDK/native account readers, document pinning, bound identity
digest, one-request limit, inactive owned-tab behavior and owned cleanup remain
unchanged. A signed-out same-origin redirect from the account route to the login
route, including an opaque query string, remains a valid missing/signed-out path;
the query is never exported. Other origins remain terminal. The account page may
render personal data, so the reader remains structural and bounded and does not
read broad DOM text or inspect unrelated user tabs.

Acceptance is one normal account check returning the bound authenticated identity
without opening a human tab, with connection and binding unchanged and the owned
tab closed, followed by one fresh real search. If the account route still reports
missing or unknown, stop and inspect only its finite structural stage; do not add
another URL, cookie heuristic or fallback. Claude session
`e73c9b9c-f595-4ae3-8526-6e0e56ccdb25` approved this smallest revision after the
same-origin redirect and independent-route-allowlist checks were added.

Deployment uses Hotels `0.1.93`. The first post-build check was stopped after it
entered the old missing-session fallback because disk code had changed while the
running manifest remained `0.1.92`; this was not a test of r1.1. The version bump
is required so the existing scoped self-closing reload page activates the new
worker before the single r1.1 acceptance check.

Live r1.1 result: the correctly activated `0.1.93` worker still reached
`native-session-missing`. Source audit established that this means only that the
current SDK reader was unavailable and the JavaScript-readable
`webGuestMetadata` cookie was absent; it is not positive sign-out evidence. The
host had incorrectly promoted that absence into permission for Keychain and a
human-login tab.

Correction r1.2 is implemented as Hotels `0.1.94`: an unattempted native read with
absent metadata preserves the original finite SDK stage, and
`native-session-missing` is no longer recovery-eligible in account preflight,
account setup/check, or price search. Only positive `signed-out` evidence enters
the saved-credential and human tiers. Focused results: 33 extension tests, 7
account-routing tests and 6 search-recovery tests passed; typecheck and diff check
passed. Claude and the source-aware Codex audit agreed on this classification.
The saved login is still not recognized; the next step is the separately bounded,
one-run structural diagnostic on the same account route.

Live r1.2 acceptance: Hotels `0.1.94` was installed and activated through
self-owned background reload tabs in every existing Chrome window. One normal
account check exited `SESSION_UNKNOWN` at the finite stage
`sdk-missing-login-app`. It made no Keychain attempt and opened no human-login
tab, confirming the disruptive fallback is fixed. The account route resolved to
Hilton's login application with its app shell/sign-in evidence, so the saved
session is not currently visible in the exact everyday-Chrome context connected
to Hotels. This does not establish why the human login was not retained and does
not authorize another automatic login attempt.

The first ordinary operation already checks the saved session. However, native
credential recovery reads the credential store before its worker can perform one
remaining session-only check. A denial prevents that opportunity. Give the same
bound account one fresh-document session check before accessing credentials. This
fixes ordering; it does not establish the cause of a live credential denial or
promise that a second check will find a session the first check missed.

Scope: ordinary Hilton native searches and bound auth setup/check. IHG, unbound
attachment, manual login, native helper, credential storage, browser configuration,
page APIs and wire protocols are unchanged. No refresh/logout endpoint is added.
Use the existing fixed check operation in the selected browser profile.

A shared internal helper receives the already-held host, explicit profile,
original complete connection/binding, signal, and continuity check. It sends one
HotelAccountRequest check with the bound salt/digest. Check cancellation and exact
bound context before and after it; validate the complete request-scoped result.
The host must acknowledge owned cleanup. Matching authentication means reused;
signed-out or site-changed/native-session-missing means still missing. Other
statuses, malformed responses, context changes, identity mismatch, access refusal,
network errors, cancellation, timeout and cleanup failure are terminal. A timeout
is terminal even if its stage says native-session-missing.

Trigger only after the first validated eligible missing result: price search's
existing signed-out or site-changed/timeout with native-session-missing, or bound
auth setup/check's existing signed-out or site-changed/native-session-missing.
Move eligibility handling inside the existing host try/finally so the check uses
the same host and profile lock. A single unconditional finally closes that host
on every branch, including search/check/validation/continuity/cancellation throws.
The worker's pre-submit recheck remains a race safeguard.

For prices, carry only private continuation context and a recoveryRequired flag
out of the locked call. After host and lock cleanup, reused skips the credential
helper; still-missing invokes the existing helper exactly once. Both paths then
run the original search once more with identical query, binding/connection
continuity and cache bypass. No second preflight or recovery loop is allowed.
If the reused session disappears before continuation, report
HOTEL_SESSION_UNAVAILABLE with step hilton-session-reuse-lost; do not imply a
credential attempt or failed credential recovery. Existing RECOVERY_FAILED applies
only after actual recovery. Keep private context out of exceptions, results,
diagnostics and caches.

For auth setup/check, an authenticated preflight completes the requested check;
there is no third check or credential call. A still-missing preflight follows the
existing one-recovery/one-connect continuation. Attach/manual behavior and binding
creation are untouched. Both services share a third module independent of
browser-connection/recovery imports, avoiding a new circular dependency.

Acceptance: synthetic service fixtures first return missing and then matching
preflight authentication, with a helper spy that would deny if called. Prices must
return the original fresh query with zero helper/password calls and unchanged
binding; auth must complete with zero helper calls. Assert same-host operation,
cleanup before results/helper, close on every failure path, and cache bypass on
continuation. Still-missing invokes one helper; failed continuation never loops.
Terminal statuses, malformed results, changed connection/binding and cancellation
must yield no helper or prices. Existing attach/manual tests remain valid.
Run affected service suites and strict typecheck; review the actual diff with
Claude. A fresh skill-only consumer must then call ordinary Hilton cash search.
Report real fallback without resetting credentials or repeating prompts; a
credential denial is not a completed live price test.

Tradeoff: eligible failures gain one bounded owned-tab check and therefore latency.
Alternative rejected: invoking the helper first retains the credential dependency;
recursive high-level auth can reenter recovery; moving this into generic
withHotelRecovery cannot handle Hilton's private validated context. This is a fresh
document in the same profile, not another cookie store. The existing credential
error still conflates client preflight failure and native access denial. IHG's
unbound identity/provenance boundary requires separate work; it is not relaxed.
Recovery from an implementation defect is reverting this service-only delta;
installed extension and credential helper remain unchanged.

Alignment: Claude's critique identified both independent recovery call sites, the
need to retain unconditional close while moving classification, accurate reused-
then-lost errors, and explicit cache-bypass verification. Codex accepts all of
these conditions in this revision. Both providers align on the resulting design.
Session IDs, absolute paths and raw discussion are retained only in local scratch.

Verification checkpoint: both affected service suites passed138/138 tests and
strict typecheck passed. Codex and Claude reviewed the five-file delta; Claude
returned CLEAR. The suggested non-Hilton guard was withdrawn after resolving the
existing assertion at the exported entry point, so no redundant code change was
made. Fresh ordinary Hilton price acceptance remains pending; fixtures establish
the ordering and cleanup contract only. Frozen hashes and raw reviews are local.

Live checkpoint: the collected ordinary skill-only Hilton cash request for Miami,
November23–26,2026, two adults/one room completed in69.05s with
CREDENTIAL_ACCESS_DENIED and no prices. The session-only preflight therefore did
not remove credential recovery for this example. No new authorization, credential
change, human-login flow or provider retry followed that result. A prior test
runner exited with an uncollected asynchronous execution; its outcome is unknown
and is not acceptance evidence. The collected rerun was performed after checking
that no search remained and the profile lock was available. Source ordering and
cleanup regressions pass; current unattended live recovery remains unresolved.


## Integrated human fallback — human-fallback-core-r1

The existing session-first code stops after unavailable saved credentials. Repair
that missing tier inside ordinary Hilton search and bound auth setup/check. These
commands are interactive: session reuse, one supported credential attempt, then
human login if a trusted helper proves that credentials were unavailable. Explicit
attach/manual behavior and other providers are unchanged.

Only actual parsed helper recover results `not-enrolled`, `vault-locked`, and
`access-denied` create a private typed unavailable error in the credential module.
The worker cannot emit those statuses; they precede password submission. Preserve
existing public error codes. Generic HotelError or client trust/setup/access
failures cannot create the marker. Consume it before generic error rewrapping.
Malformed output, stale worker, unsafe helper, unknown page, provider refusal,
credential rejection, network error and cancellation remain terminal. Never
repeat authorization, enrollment or password submission.

Only the existing validated missing-session continuation may consume this marker.
First complete the session-only preflight and release host/profile lock. Wait for
the helper process to exit, then reacquire the normal nonwaiting profile lock.
Compare the exact original connection and binding and check cancellation before
creating a host. Send one fixed manual account request with the original expected
identity; do not call recursive high-level auth or create/rebind an account.
Recheck context before/after the operation and after host cleanup. A context
mismatch in this typed branch reports that no saved password was submitted; this
must not claim that a human has not entered a password.

Manual account work first checks the current session, shows an owned everyday-
Chrome login tab only if necessary, and independently verifies the original
account. Emit a distinct finite missing/locked/denied explanation only on the
actual login-required event. Human secrets remain in the browser. Auth setup/check
complete directly after verified manual success. Search then makes exactly one
fresh cache-bypassed attempt using its original cloned query and filters. A second
missing session is terminal; there is no helper or manual retry loop.

A small helper beside `hotelSessionPreflight` receives an already locked original
context and caller-owned host. It cannot acquire locks, invoke credentials or call
high-level auth. Both callers own unconditional host cleanup. The current bounded
Hilton manual timeout closes its owned tab; report closure only after confirmed
cleanup. A cleanup failure must not claim closure.

This increment preserves existing identity/connection checks. It does not claim
installation UUID continuity: durable installation/cache provenance, original
context transfer across native-helper lock release, and retained incomplete Hilton
human tabs remain required and unfinished under `hotel-everyday-chrome.md` revision
`everyday-hotels-r3`. Do not redefine full feature acceptance around this slice.
For the durable-binding continuation, use discovery followed by a pinned account
host, verification and cleanup, then one atomic binding commit; avoid temporary
write-and-rollback. A worker must receive the original context expectation as well
as read the current pinned binding. Native helper protocol/signing changes require
further joint design. Stale worker remains terminal.

Acceptance: real credential-client parsing with a synthetic helper in isolated
home storage must distinguish all three native unavailable results from a
symlink/unsafe helper producing the same public access-denied code. Test malformed
output, stale capability, generic exceptions, cancellation, profile busy, changed
binding/connection before and during manual work, wrong proof, cleanup failures,
manual timeout, no implicit attach, no helper loop, direct auth completion, and
fresh unchanged search despite cache publication during recovery. No real Keychain,
provider or device profile is used in regressions. Run strict typecheck and the
affected harness/credential suites. Request independent source review, then give a
fresh consumer only a realistic Hilton price request. Record the live outcome and
keep the process alive for actual human input; a login prompt is not a price pass.
Full goal acceptance still requires all four providers and comparison.

Alignment: Codex Astra/medium independently inspected source and agreed on
human-fallback-core-r1; Claude Fable/xhigh in the existing planning conversation
explicitly agreed on the same revision from source-free architecture context.
Both accepted this direct bugfix as an increment, not completion or a replacement
for outstanding browser-continuity/ownership requirements. Codex accepted Claude's
finite no-saved-password reporting addition for changed context. Raw output,
provider session identifiers and machine paths remain in local scratch.


Verification checkpoint (2026-09-19): the combined affected suite ran 251 tests,
with 249 passing, one skipped, and one failure in a pre-existing synthetic helper
fixture missing the required worker capability manifest. Added that manifest only
to the affected fixture; its isolated retest passed. All 60 new human-fallback
cases passed, including real credential-client result parsing, three entry points,
terminal-error discrimination, original-context continuity, timeout/cleanup, and
fresh-query continuation. Strict TypeScript check and whitespace validation passed
after the fixture correction. No real credentials or provider requests were used
by these regressions.

Independent Codex source review identified a host-thrown manual timeout that could
report preserved state despite owned-tab closure. The scoped timeout mapping and
all-three-entrypoint regression cases resolved it; the re-review was CLEAR for
this bounded delta. Claude's Fable design alignment is not a source review.

Fresh E2E: an agent with no inherited context received only a realistic Hilton
cash-price task. The ordinary command reported denied credential access, opened
the owned everyday-Chrome login tab, detected the user's completed sign-in, then
resumed and exited successfully with current dated prices. It scanned three of
20 catalog hotels and priced two, returning both refundable and nonrefundable
options plus disclosed tax/service-charge components. Final-total completeness
was explicitly unverified; limited inventory does not prove the cheapest available
stay. This establishes the integrated human tier and search continuation, not
unattended Keychain recovery or the full four-provider comparison. Device-specific
commands, result details, process metadata and raw artifacts stay in local scratch.


A second fresh agent then received only an ordinary Hilton points-price request.
Its successful new process returned current points quotes for three hotels with
no credential-access or login-required message. The subsequent request needed no
additional human login; the consumer did not independently instrument whether any
silent credential recovery occurred. Both commands exited successfully without
cleanup errors; tab closure was not independently observed. Mandatory-fee and
inventory completeness remain explicitly limited in the returned results.

## Stable Hilton login application — `hilton-stable-login-r1`

**Status:** aligned for implementation on 2026-09-20.

An owned Hilton account tab can resolve to the exact `/en/hilton-honors/login/`
application before `window.authClient` exists. The previous reader left that
state pending until the account deadline, which misclassified an ordinary
missing session as a network timeout and prevented the existing session,
credential, and human fallback ladder from running.

Treat this page as signed out only after two closed, value-free samples. The
first sample is at least three seconds after the document was pinned and the
second is at least 1.5 seconds later. Both require a complete document, the
exact login path, a visible password input inside a form, the login-application
classification, the same full tab URL with no pending navigation, and the same
isolated document ID. Refusal and OTP/captcha/challenge evidence takes priority
and is terminal verification-required evidence. Any changed fact restarts via
the existing outer inspection loop; the existing 20-second deadline is not
extended. No input value, arbitrary title, URL query, or page text crosses the
MAIN-world boundary.

The resulting `sdk-missing-stable-login-form` stage must be reproducible by the
initial price check, the independent session preflight, and explicit manual
account work. It authorizes only the existing one-attempt recovery ladder; all
identity proofs, continuity checks, rejection suppression, cleanup, and retry
limits remain unchanged. Add the stage to every closed validator that embeds
account stages and bump exact protocol/capability negotiation so stale builds
fail as update-required.

Acceptance covers stable signed-out evidence, SDK recovery during either wait,
URL/document/navigation changes, challenge priority, timing/readiness, account
check/manual behavior, protocol skew, and serialization canaries. After build,
reinstall while preserving device connection, binding, installation identity,
and the normal Chrome profile. Run exactly one fresh combined cash-and-points
Hilton search. A later revision may map unresolved pending account timeouts to
`SESSION_UNKNOWN`; that diagnostic cleanup is outside this change.

Alignment: Claude Code reviewed the live `sdk-missing-login-app` evidence and
explicitly aligned on `hilton-stable-login-r1` after strengthening the timing,
same-document, challenge-priority, and capability-bump requirements. Codex
accepted those amendments. Raw discussion and session metadata remain in local
scratch.

## Recovery settling follow-up — `hilton-recovery-settling-r1`

**Status:** aligned for implementation on 2026-09-20.

The first live protocol-12 acceptance reached the stable signed-out result and
entered the saved-credential tier, but the recovery flow stopped when its own
fresh login document produced one transitional `sdk-missing-login-app` sample.
Credential enrollment was verified, the signed worker was updated through the
canonical device setup, and no password was submitted in the failed attempt.

Retry only `pending/sdk-missing-login-app` inside recovery's existing bounded
initial-account loop. This state does not itself authorize credential use. The
flow may pin, inspect, fill, and submit only after `HotelTabs.inspect` returns
the existing stable `signed-out/sdk-missing-stable-login-form` result, or after
the existing attempted native-session evidence. Do not retry the distinct
login-page, app-shell, unsupported-native, refusal, challenge, or unknown
states. Repeated stable-login reads on a document with no session metadata do
not issue a native account request; the stable-login classifier remains the
only path from this transitional SDK state to signed-out.

Acceptance requires a transition from pending to stable signed-out before one
submission, perpetual pending that exhausts the phase without any fill or
submission, and closed-list regression coverage for the excluded stages. No
protocol or capability change is needed because the wire schema is unchanged.
Build Hotels 0.1.96, reinstall it while preserving connection, binding and
installation identity, reload the existing Chrome installation, and run one
account check followed by one combined cash-and-points search only after the
account check succeeds.

Alignment: Claude Code resumed the existing Fable review session and returned
`CLEAR` for `hilton-recovery-settling-r1`. It confirmed that the retry only
extends observation and does not authorize credential access, and required the
bounded transition, perpetual-pending, closed-list and no-duplicate-submission
regressions. Codex accepts that revision. Raw output remains in local scratch.

## Staged Hilton login observation — `hilton-staged-login-r1.1`

**Status:** jointly aligned; observation gate authorized for implementation on
2026-09-20. Staged credential automation remains blocked on its result.

Live Hotels 0.1.96 evidence shows that the exact Hilton login application stays
on `sdk-missing-login-app` without the visible password field required by the
existing combined-form contract. Retrying inside the bounded initial-account
window correctly performed no fill or submission, but ended at the same stage.
Treat this as an identifier-first candidate, not as a reason to extend timeouts
or relax the combined-form contract.

Add one serialized, value-free Hilton login-shape classifier. It returns only a
closed shape (`identifier-only`, `combined`, `password-only`, `challenge`,
`access-denied`, `ambiguous`, or `none`), a closed submit-control class, and a
settled bit. It enforces the exact Hilton login origin/path, visible form and
input counts, closed names/types/autocomplete values, same-origin actions,
same-context targets, enabled controls, hidden-password ambiguity, and refusal
and challenge priority. It never returns field values, arbitrary page text,
titles, selectors, URLs, document IDs, or account data.

Two stable samples may classify an exact identifier-only or password-only form
as signed out with distinct finite account stages. These stages permit an
explicit manual action to show its owned tab. Until staged automation is built,
the harness must map either stage to credential-recovery-unavailable before it
invokes the Keychain Accessor or worker. The recovery flow also refuses them
defensively. A saved secret must not leave the store for a structurally
unsupported attempt.

During a Hilton manual operation, record at most twelve changed observations.
Each row contains only a monotonic document epoch, transition kind (`initial`,
`same-document`, or `replacement`), closed shape, submit class, settled bit and
coarse gap bucket. Collapse consecutive duplicates and set `truncated` if the
cap is reached. Carry this trace on every Hilton manual result, including
failure; attach, check and IHG results cannot carry it. Recording must never
alter manual flow control. Exact result validation and hello negotiation reject
stale or malformed builds.

The developer observation command uses the existing bound manual operation,
requires `HOTEL_DEV_OBSERVATION=1`, writes one new mode-0600 artifact with
exclusive creation, and never prints the trace. The user completes one visible
login. Authentication still requires the original bound account proof and tab
cleanup. A nontruncated, settled `identifier-only` to `password-only` trace with
its transition kind permits resuming joint design for staged submission. Other
outcomes leave human login as the Hilton credential rung.

The fixed login-response observer is deliberately deferred. Polling cannot
guarantee installation before a fast human click on a replacement document;
persistent document-start instrumentation would widen this observation gate.
Staged automation must install the tested fixed observer before its controlled
password click. A click with neither an observer match nor authenticated final
account is `password-effect-unknown` and suppresses further automatic password
use until successful human login or explicit reauthorization.

This observation build bumps exact shared protocol negotiation, the account
capability, the price capability that embeds account stages, and the Hotels
manifest to 0.1.97. Recovery remains wire v2 for this gate; exact hello equality
still pins both sides to the same closed enums. The signed credential worker is
rebuilt only for that new host negotiation and retains its public
`ordinary-extension-v2` recovery marker.

Acceptance covers every classifier shape and ambiguity guard, two-sample
stability, same-document and replacement trace rows, collapse/truncation/gap
buckets, manual success and failure traces, rejection of traces on other
actions/sources, credential-accessor suppression for identifier/password-only
stages, protocol skew, serialization canaries, cleanup and context continuity.
Run the ordinary affected suites, strict typecheck and build; request Claude
source review; then install/reload and run exactly one manual observation.

Alignment: Claude Code and Codex explicitly align on
`hilton-staged-login-r1.1`. Claude required accessor suppression, trace presence
on failed manual outcomes, explicit truncation, settled/timing buckets, and the
unknown-password-effect suppression rule for the later state machine. Codex
accepted these amendments. Raw planning output and provider session metadata
remain in local scratch.

### Revision: `hilton-post-submit-proof-r1` (aligned)

Live recovery proved that the Keychain Accessor released the saved Hilton
credential, the exact combined form was filled, and its Sign In control was
clicked once. Recovery nevertheless ended at `hilton-recovery-response`
because Hilton's current private response did not match the fixed response
observer. An unfamiliar private API response must not become either a false
success or a reason to resend the password.

Keep one automatic password submission. A fixed observer result of
`credential-rejected`, `challenge`, or `access-denied` remains authoritative.
Both `accepted` and an unmatched response continue through the same independent
session proof. The extension forces the same owned tab to the fixed HTTPS
Hilton login URL, witnesses a different committed top-level document ID on the
Hilton origin, and runs the existing account inspector. Authentication requires
the resulting identity, hashed with the existing 256-bit binding salt, to equal
the stored identity digest. The observer alone never claims success. The forced
navigation means in-place site authentication and Hilton-initiated redirects do
not need separate assumptions; an authenticated redirect may finish on any
Hilton path, while the post-navigation account proof remains exact.

The existing reserved bounds remain explicit: response observation is at most
12 seconds, forced navigation at most 8 seconds, final account proof at most 18
seconds, and cleanup at most 8 seconds. Results and diagnostics use closed
statuses only. They never export URLs, queries, headers, bodies, page text,
field values, account identities, or credentials.

If the click cannot be followed by the exact final proof, write a device-local
mode-0600 suppression marker under the profile's private hotel browser bridge.
Its scope is the immutable Hilton source/profile binding, extension ID, and a
fingerprint of the existing salted identity proof. A subsequent command checks
the marker before calling the Keychain Accessor, so it cannot retrieve or
resubmit the saved password. Successful visible manual login for the same bound
account clears the marker. An explicit local reauthorization action may also
clear only the matching marker; there is no time expiry. A malformed marker
fails closed.

Acceptance covers accepted-plus-proof, unmatched-plus-proof, unmatched without
a fresh document, a fresh document without final proof, authoritative terminal
observer outcomes, final wrong-account proof, marker validation, ownership and
scope, accessor suppression, clearing after exact manual success, explicit
reauthorization, malformed-marker refusal, one-click enforcement, closed
diagnostics, cleanup, protocol compatibility, typecheck and build.

Release identity is Hotels `0.1.103`, exact hotel protocol `15`, recovery
capability `hotel-hilton-recovery-v4`, and signed-worker marker
`ordinary-extension-v4`. The increment from the first `0.1.98` build is
required because Chrome's scoped reload page intentionally does not reload a
same-version on-disk update.

Alignment: Codex and Claude Code explicitly align on
`hilton-post-submit-proof-r1`. Claude first blocked on the definition and click
scope of account proof, same-document authentication, timing, and durable
suppression. The revision resolved those points with forced fresh-document
navigation, the existing salted account binding, fixed budgets, and a
device-local pre-accessor suppression marker. Claude's final verdict was
`ALIGN`. The earlier recorded Claude session stalled despite authenticated
network connections; the completed response-only review used Claude Code
session `e731f8d5-1678-4823-a2fb-f76b6c8034fb` with Haiku after a successful
CLI health check. Raw outputs remain in local scratch.
