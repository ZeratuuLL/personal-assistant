# Hilton recovery in the ordinary Hotels extension

Revision: **3.7-Hilton-extension-recovery-r2**. Status: implemented and reviewed; live acceptance blocked at unconfirmed login response.
This file is the reference spec and implementation plan. Parent: [multi-hotel search](multi-hotel-search.md). Pricing contract: [Hilton native prices](hilton-native-prices.md), 3.6-Hilton-native-prices-r2.

## Objective and evidence

The normal Hilton price command now validates the bound ordinary Chrome account before collecting native prices. Live acceptance stopped at validated `native-session-missing`; the device has an enrolled Hilton Keychain credential. The remaining behavior is saved session first, one saved-credential recovery, then one fresh original search. Auth fallback alone does not establish live price acceptance. The overall goal still requires actual prices from IHG, Hilton, Marriott and Hyatt and a fresh consumer comparison.

Use the existing signed helper's private stdin channel and device profile connection. Personal state stays outside checkouts. Never request secrets in chat, expose them in command arguments, logs, diagnostics or result caches, or enroll/replace an account implicitly. Preserve the installed native helper identity and all Flights behavior.

## Relevant code and scope

- `packages/hotel-harness/src/hilton-native-search.ts`: normal Hilton service and profile lock.
- `packages/hotel-harness/src/browser-connection.ts`: profile-specific Hotels connection and bound account.
- `packages/hotel-harness/src/credentials.ts`, `packages/credential-client/src/client.ts`: native helper status/recovery calls.
- `packages/credential-worker/src/entry.ts`: replace Hilton managed dispatch only; preserve other providers.
- `packages/credential-worker/src/hilton-recovery.ts`: retain historical managed selector/test evidence; no normal fallback to it.
- `packages/browser-extension/src/hotel/{host,worker,tabs,protocol}.ts`: fixed authenticated connection, owned tabs and cleanup.
- `packages/browser-extension/src/hotel/{page,native-account,proof}.ts`: existing identity contract.

Add ordinary-extension Hilton credential recovery only. No arbitrary script, URL, query or API executor; no new credential namespace or helper binary rebuild. Do not route Hilton through Flights' global connection or source type. No other provider implementation, booking/cart writes, browser launch experiment, fingerprint change, refusal bypass or automatic logout/rebind is in this change.

## Fixed interface

Add `hotel-hilton-recovery-v1` capability, protocol 11, Hotels extension version 0.1.11. A separate `recovery-protocol.ts` exports:

- `HiltonRecoveryRequest`: exact keys `action:'recover'`, `source:'hilton'`, `profile`, `expected:AccountProof`, `credential:{username,password}`, `automaticTimeoutMs` (integer, 1,000–72,000 ms). Credential validation follows the existing worker constraints.
- `HiltonRecoveryResult`: `{status:'authenticated',proof:AccountProof}` or a fixed failure `{status,phase?,stage?}`. Phase is a finite recovery step; optional existing account stage is allowed only in account/verification phases. No arbitrary diagnostic strings. Failures cover existing Hotels failures plus `credential-rejected`, `unknown-page`, and `budget-insufficient`.
- Fixed progress `verification-ready`, at most once, for an observed genuine challenge only.
- Pure request validator, result validator and proof/scope matcher. Matcher needs only nonsecret request scope (`source`, `profile`, `expected`), not the credential after transmission.

`HotelHost.recover(request, signal, onVerification?)` sends the fixed request. Do not retain the credential in pending response state; scrub request credential references after transmission and all completion paths. No error serialization of requests or raw exceptions. The extension dispatches to `performHiltonRecovery(request, api, signal, notify)` returning `{result,cleanupComplete}`. Scope and fixed result envelopes use the existing authenticated transport and one-operation restriction. Host success requires cleanup acknowledgement and matching account proof.

## Recovery behavior

1. Signed worker reads and validates the existing device profile and its bound Hotels connection. It directly owns `createHotelHost`, receives the credential only through the helper's private pipe, and never launches Chrome/Playwright for Hilton.
2. Create one inactive owned tab. Recheck the account before filling. A matching existing session succeeds without submitting; a different account terminates without logout or rebinding. Only confirmed signed-out/native-session-missing permits form work. Unknown inspection, access refusal, transport failure and malformed state stop automatic recovery.
3. Pin the top-level document, exact HTTPS origin `www.hilton.com` and `/en/hilton-honors/login/`. Validate the ordinary form before every fill and submission: one visible form containing `input[name=username][type=text]`, one visible username and `input[name=password][type=password]`, no other visible password, one enabled submit button named Sign In, same-origin form/button action, absent or `_self` target, stable elements/document, no readonly/disabled targets. Fill in ISOLATED world with native setters and normal input/change events. Submit once through the site's form. No direct authentication HTTP request.
4. If observing the existing response, limit it to exact native POST `/en/auth2/api/guest/login/[^/]+/`, bounded body and finite accepted/challenge/explicit rejection/refusal classification. Never pass credential arguments to the MAIN-world observer or export raw responses. Unknown response after submit is terminal and never replayed.
5. Accepted login forces a fresh document and verifies a changed document ID before checking the bound account. The current `navigate('login')` intentionally preserves a loaded form and cannot serve as the fresh-document operation. Do not reuse a cached SDK guest promise as login proof.
6. Genuine challenge only: clear credential references, show the owned page once, emit exactly one `verification-ready`, then await human completion with bound-account proof and cancellation. No further autofill or recurring focus changes. Other failures must not invent human progress to extend deadlines.
7. Close only owned tabs and their opener descendants on every path. Cleanup failure overrides success. Clearing JS references is not a guarantee of secure memory erasure; retain no intentional secret references after use.

## Deadlines

The unchanged native helper has a 90-second automatic worker deadline, removed only after `verification-ready`. Signed worker uses an 80-second overall automatic budget from entry, caps reconnect wait at 20 seconds, and reserves at least 8 seconds for cleanup. Pass only remaining bounded automatic time to the extension. Immediately before any fill require enough remaining time for submit/observation, forced fresh-document navigation and final proof; otherwise return `budget-insufficient` without filling or submitting. Tests must establish this gate. Do not spend the only attempt when verification cannot fit.

A genuine challenge changes both host and extension to a bounded 15-minute human window plus cleanup, after secrets are cleared. Ordinary timeout never produces verification progress. Abort before the helper's hard deadline; acknowledge owned cleanup where possible. No generic automatic retry after an ambiguous password outcome.

## Service and auth routing

Hilton `auth setup`, `auth check` and `auth login` use the prepared ordinary Hotels connection. Explicit login remains a human action; setup can use the saved session and one enrolled credential. Enrollment/status do not depend on browser readiness. Missing old worker capability must give a distinct actionable update error before invoking it; extension protocol/update errors remain distinct.

Wrap recovery outside `Sessions.locked`, because the helper acquires that profile lock. At the validated missing-session branch create a private typed recovery context with the expected binding and full connection identity/token/port. Do not reconstruct the context from a message string or error code downstream. General `SIGNED_OUT` or `HOTEL_SESSION_UNAVAILABLE` errors elsewhere do not authorize credential work.

After releasing lock/closing host, invoke helper once. Reacquire the normal search lock and reread binding and connection; either changing yields `PROFILE_MISMATCH` before original request resumes. On authenticated recovery run the original full price request once with a fresh account check (not cached output). A second missing session is `RECOVERY_FAILED`. Non-missing failures never trigger recovery. Preserve the original filters and source/profile and useful diagnostics without exporting private context.

## Implementation sequence and verification

1. Commit this aligned spec; define fixed recovery protocol.
2. Implement serialized form/observer and extension finite flow in an isolated worker worktree.
3. Implement signed worker adapter, capability gate, service lock handoff and auth routing in a separate worktree.
4. Root integrates host/worker routing, protocol bump and transport tests, inspects actual diffs, runs `npm run check` and relevant Node tests.
5. Claude reviews actual integrated changes against this revision; address findings.
6. Coordinate with the Flights deployment owner; verify current shared worker/helper hashes and preserve their changes. Install worker only after that deployment window closes; never replace the signed helper binary. Use normal Hotels setup/update and verify bound state unchanged. Keep rollback artifacts device-local.
7. Run the ordinary Hilton search with enrolled credentials, record whether a real submission and account verification happened without revealing secrets. Then ask a fresh consumer subagent to use only the documented skill and normal tool for real dated cash/points/mixed prices. Login fallback, mock fixtures and missing rates are not a price pass. Continue all-provider goal.

Regression requirements: serialized function tests for origin/action/target/element replacement and no secret output; one-submit/rejection/refusal/unknown outcomes; fresh document identity; remaining-budget gate; challenge clears secrets before one progress/show; cancellation/cleanup; host rejects wrong scope/proof and ignores exact duplicate verification progress without renewing its deadline and keeps pending state nonsecret; worker never launches a managed browser; old capability blocks; service releases lock before helper, checks binding and connection continuity after it, performs at most one recovery/resume, and never recovers unknown/network/malformed failures. Mocked fixtures support regression only.

## Alternatives, risks, recovery and alignment

Managed Hilton recovery would use a different session from ordinary pricing and is rejected for normal dispatch. Generic flight bridge reuse would confuse profile/account boundaries and is rejected. New helper identity would risk Keychain access and other-provider operation and is unnecessary.

Site form/native contract changes must return actionable unknown-page or refusal results. Saved password acceptance in this Chrome profile remains unproven. Keep the managed evidence without claiming success. The reconnect cap and pre-fill budget gate may return a clean no-submission timeout; that is preferable to an ambiguous submission. Never restart Chrome broadly or remove other tasks' tabs. Worker deployment must be checked against current Flights state; raw hashes, session IDs and absolute paths stay in ignored local session notes.

Codex and Claude explicitly aligned on revision r2 after substantive exchange. Claude withdrew its erroneous interpretation that main had deleted unmerged feature modules. Both agreed to preserve feature additions during rebase, use Hotels-only recovery, private validated recovery context, fresh-document proof, one submit and cleanup acknowledgement. Deadline follow-up accepted the 80-second worker budget and 15-minute genuine challenge handoff; Claude proposed the 20-second reconnect cap and pre-fill remaining-budget gate, which Codex accepted. No unresolved design issue remains; live acceptance remains pending.

Transport review precision: finite failure phase/stage was added before any live credential attempt so a terminal failure can be diagnosed without repeating submission. Exact duplicate verification progress is ignored without notifying the helper again or renewing the human deadline; mismatched scope or unknown progress remains invalid. The dispatcher clears request credentials before forwarding human progress in addition to flow-level clearing before showing the page.

Integrated review: Claude reviewed the form, response observer, flow, transport, signed-worker adapter and normal service recovery against r2. The deadline handoff now notifies immediately after request credentials are cleared, before awaiting password-field cleanup and one visible handoff. A deferred-injection regression pins nonempty serialized arguments at invocation and cleared caller references immediately afterward. Root reviewed fixed document navigation and signal-independent owned-tab cleanup. Regression results and live evidence will be recorded separately; this review does not establish price acceptance.

Packaging acceptance: the signed worker must start from its installed device directory without a checkout. The first live attempt failed before recovery because the adapter imported the full browser setup/service module and triggered repository-root discovery during module load. Extract the unchanged read-only connection validators into a module without setup/session dependencies. Before installation, run both the official bundle and the composed device candidate from outside the repository with no arguments and closed stdin; each must emit only `failed\n` and exit 1 without opening a browser. The prior shared worker was restored while this correction was prepared. No password acceptance or price result is inferred from the failed attempt.

Live consumer result (2026-09-14): a fresh Claude consumer read the documented hotel skill and requested Miami, November 23–26, one adult, cash/points/native mixed, refreshed through the ordinary command. After the packaging correction, the saved-credential flow reached submission but returned LOGIN_UNCONFIRMED at hilton-recovery-response, with no prices. This does not establish password acceptance or rejection and must not be replayed automatically. The consumer started the documented manual fallback, but its background job was killed on agent exit; root restarted that normal fallback in a retained terminal and is awaiting human completion. Retest the same normal price request after verified login.

Verification after the packaging correction: 44 affected integration tests passed, including official bundled startup outside the checkout; the separately composed deployment candidate and actual installed app passed the same no-input startup check. Earlier integrated recovery coverage was 183 passing tests with one optional IHG browser fixture skipped. Claude reviewed the concrete extraction and found no blockers. These checks establish regression/packaging behavior only. All-provider goal remains open: IHG is the only provider with real dated-price acceptance; Marriott/Hyatt grants, binding and price adapters remain unresolved.

### Diagnostic correction r2.1 — recovery entry stage

Status: specified before implementation. A live search reached Keychain access
failure but its diagnostic omitted the validated account stage that initiated
recovery. Preserve that finite search phase/account stage when a typed recovery
error has no more-specific step. Keep an existing recovery step unchanged. Never
export the private connection/binding recovery context or arbitrary error text.
Authentication, retry, lock, cache and credential behavior remain unchanged.
Acceptance: a service regression retains `CREDENTIAL_ACCESS_DENIED` plus the
initial missing-session stage, makes only one recovery attempt, publishes no
cache, and excludes connection/account secrets. Existing typed recovery steps
remain intact; the next normal live request supplies empirical evidence separately.

r2.1 implementation checkpoint: 29 service regression tests and `npm run check`
passed. The existing recovery error code and any more-specific recovery step are
preserved; the fallback stage contains only validated finite phase/stage names.
The earlier live credential-access failure remains unresolved pending normal OS
authorization; these checks do not establish successful session renewal.

Claude reviewed the r2.1 implementation commit `782b97b` against this diagnostic contract and found no blockers. This is source review only.

### Authorization persistence correction r2.2

Status: jointly aligned by Codex and Claude before implementation. A successful
interactive Keychain read does not establish that the next background process can
read the item. An observed native helper upgrade changed its code identity; the
user's Always Allow choice was recorded, but a fresh noninteractive check still
failed and the item's stored partition did not include the current identity.
The exact reason the rule was not persisted remains unresolved. Do not infer a
missed user action, blame provider credentials, or claim re-enrollment repairs it.

After `hotel auth authorize` finishes successfully, the host must invoke one new
helper process with `status --verify-access`. Return `enrolled` only if this second
process succeeds. A denied verification returns
`CREDENTIAL_AUTHORIZATION_NOT_PERSISTED`, explaining that background authorization
is unresolved and offering ordinary manual provider login while access is
investigated. Do not automatically authorize again. Preserve distinct locked,
missing-item, busy, invalid-helper and malformed-response errors. A failed first
invocation must not start verification. Plain `auth status` remains an existence
check. The shared TypeScript client accepts `verifyAccess` only for `status` and
rejects invalid combinations before spawning.

Scope: host-side verification and truthful errors only. No native helper/worker
rebuild, credential read in the host, permission/partition changes, enrollment
replacement, browser changes or extra password attempts. Existing session-first
search behavior is unchanged. Apple source confirms the standard Always Allow
handler attempts to extend the partition; whether that update reaches storage
must not be inferred from the prompt alone.

Acceptance: regression tests exercise process-close sequencing, exact arguments,
authorize-success/verify-denied, both-success, early denial, lock/missing/busy and
invalid option combinations without accessing real credentials. Run targeted
tests and `npm run check`, then Claude review of the actual diff. Live acceptance
requires a fresh consumer using the documented command and a successful separate
background check. Until it happens, report this behavior as regression-tested
only; neither a fixture nor an existence-only status proves persistence.

Critique resolution: both providers agree on r2.2. Claude withdrew unsupported
claims that a second password prompt is required and that updating an existing
credential necessarily repairs its partition. Public source references:
[Apple securityd ACL implementation](https://github.com/apple-oss-distributions/Security/blob/main/securityd/src/acls.cpp)
and [Apple prompt handling](https://github.com/apple-oss-distributions/Security/blob/main/securityd/src/acl_keychain.cpp).

r2.2 regression checkpoint: implemented the host/client correction without
changing either installed native app. TypeScript checks and45 targeted
subprocess, routing and shared-helper tests passed, with no failures or skips.
These include distinct process IDs and delayed stdout closure before actual exit.
The previously recorded user approval still failed a separate live background
check; no further interactive authorization was launched merely to repeat that
failure. Native approval persistence, hotel recovery and the new authorization
command's live success remain unverified. No completed-feature claim is made.

Public-source follow-up locates the expected persistence path: the special ACL
return code is handled by `IPCKEY` in `OSX/libsecurityd/lib/sstransit.h`, which
calls `ClientSession::notifyAclChange`, then the registered
`SSCSPDLSession::didChangeKeyAcl` callback and `SSKey::didChangeAcl`. Persistent
keys are encoded and their database records modified. No retained client log
establishes which step failed in this incident. A nearby SecurityAgent XPC
connection-close message does not prove that failure and must not be presented
as its cause. Both the authorization and the failed verification were run with
required system access; the workspace filesystem sandbox is not established as
the cause.

Claude reviewed the exact r2.2 source diff and new subprocess tests: no blocking
findings. The code-type observation is resolved by the existing `keyof typeof
explanations` error-code type and passing TypeScript check. The verdict covers
the host/client implementation, not native permission repair or live acceptance.

Fresh ordinary-consumer rerun after the user approval still returned
`CREDENTIAL_ACCESS_DENIED`, without prices. It exposed a guidance gap: the generic
error still suggested repeating authorization even when Always Allow had already
been chosen. Extend r2.2 guidance only: authorize once if this installed helper has
not been approved; if already approved, explicitly stop repeating it and offer
manual provider login while access is investigated. No new state, prompt or
recovery behavior is added. Retest the ordinary command's response with the same
independent consumer; a correct error remains a failed price acceptance.

The generic guidance correction passed its targeted CLI subprocess regression
and TypeScript check. Claude reviewed the additive diff with no blocking findings.
Known pre-existing limitation: local helper ownership/symlink failures share the
access-denied code; no automatic repair is attempted for them. The new text
relies on whether this installed helper was already approved, rather than adding
a device approval marker in this diagnostic revision.

Fresh live guidance retest on the normal skill/tool search returned
`CREDENTIAL_ACCESS_DENIED` in approximately45seconds. Its response explicitly
said not to repeat authorization after Always Allow; the independent consumer
stopped without further setup, login or prompts. Guidance acceptance passed only.
No room prices, fees or refund terms returned, and native authorization
persistence remains unresolved. The full hotel goal is still incomplete.
