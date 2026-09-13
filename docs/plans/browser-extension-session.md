# Delta background authorization feasibility

Revision: G3-A0-r1. Status: jointly aligned; implemented and fixture-tested;
live first-hop observed (IDENTIFIER_REQUIRED), account authentication unverified.
This is the reference specification for the next extension increment. It extends
[G2-B](browser-extension-package.md), whose live resource/reconnect acceptance passed.

## Objective and scope

Determine whether ordinary Chrome's current provider state can complete Delta's
first application authorization hop without a tab, visual inspection or user input.
The public `browser probe-session --source delta --profile NAME` command performs
an **active authorization feasibility probe**, not a passive account check.

The ultimate objective remains automatic, account-aware airline search and recovery.
This increment does not implement token exchange, account validation, Keychain
integration with ordinary Chrome, flight search or booking. The existing resource
check and working Alaska adapter remain available. Guest search is not a substitute
for the account requirement. A profile alias identifies an extension installation;
it does not establish airline account identity.

## Evidence and critique resolution

Public assets observed September 7, 2026:

- [Booking app](https://www.delta.com/flightsearch/book-a-flight): inline configuration
  sets APP to `shopping-slice` and common authentication configuration to
  `/content/dam/delta-applications/login/auth-config.json`.
- [Common authentication configuration](https://www.delta.com/content/dam/delta-applications/login/auth-config.json)
  enables RBA and RBA learning, with shopping-slice included in RBA_APPS.
- [Flight configuration](https://www.delta.com/content/www/en_US/config/sfaf-config-v4.commonconfig.json)
  supplies the shopping client's public identifier and openid scope.
- The booking app's shared public `chunk-S76T4KX4.js` traces
  getAppTokenWithParams → initiateTokenFlow → INITIATE_LOGIN_RBA → loginAuthorization.
  Common configuration is retained with the shopping client/scope substituted.
  The fourth wrapper argument prevents writing the website worker; it does not
  request a login prompt. RBA learning selects `v=4L`, without `prompt=login` or
  `redirect_uri`. Initiation uses no website localStorage in this branch.
  Later device states need browser SDK/storage data and are outside this increment.

Claude's full-flow review correctly distinguished active authorization from a
passive check and proposed testing the first hop before implementing token exchange.
Codex accepts that reduction. Two claims require narrower interpretation:

- [Chrome documents](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)
  same-site treatment for extension requests with host permission, subject to
  cookie settings. Lax/Strict alone does not establish that cookies are withheld.
  This probe neither inspects cookies nor changes settings.
- A noncompleted authorization does not identify the cause or prove all background
  mechanisms impossible. COMPLETED proves only this request completed authorization,
  not which cookies were transmitted or which account is active.

[PingFederate documents](https://docs.pingidentity.com/solution-guides/single_sign-on_use_cases/htg_pf_authn_api_devops_env.html)
the pi.flow JSON response mode. A live redirect is a reported outcome, never followed.
An initiating GET can create server flow records/cookies; no claim of zero server
side effects is made. No follow-up device registration or trust-change request runs.
It may also create device-risk records. Avoid repeated probes without a specific
diagnostic need. Both providers explicitly aligned on G3-A0-r1 after the cookie,
RBA selection and result-interpretation corrections above. Claude's six acceptance
conditions (active wording, bounded completion claim, parameter uncertainty,
per-command deadlines, typed config gates and durable source trace) are included.

## Fixed operation and protocol

Relevant code: `packages/browser-extension/src/{protocol,operations,worker,cli}.ts`,
the shared host, installer, manifest, build and tests.

Add only `delta-session-probe`. Protocol version becomes 2 with exact capabilities
`delta-resources` and `delta-session-probe`; manifest becomes 0.3.0. Add only
`https://signin.delta.com/*` to host permissions and its HTTPS origin to CSP.
No tabs, scripting, cookies, storage, offscreen or native-messaging permissions.
No arbitrary URLs, scripts, headers or credentials are accepted from the caller.

The existing connection-state schema/identity stays unchanged. Rebuilding and
repeating setup updates the stable folder; the old worker reports Reload required.
Prepare and test the complete artifact before asking for Chrome Reload.

## Execution contract

1. Fetch the fixed common configuration (256 KiB) and flight configuration (1 MiB).
   Validate required fields against the observed constants and types; additional
   fields are ignored. Require enabled RBA/learning and shopping-slice membership.
   If the contract changed, stop before authorization. Never construct endpoints
   from remotely supplied URLs.
2. Generate a cryptographically random PKCE verifier and SHA256/base64url challenge
   in operation memory. GET `https://signin.delta.com/as/authorization.oauth2` with
   exactly these query parameters:

   | Parameter | Value |
   | --- | --- |
   | client_id | xz3hnwb67dvpC42ysjma8ulR (public shopping client) |
   | response_type | code |
   | scope | openid |
   | response_mode | pi.flow |
   | code_challenge_method | S256 |
   | code_challenge | generated challenge |
   | v | 4L |

   The common client's `deltacom` value is not the shopping client. Pin query-name
   constants, PING_DOMAIN, OAUTH2 path and version selection from the public config.
   No prompt/redirect URI is added. Headers are only Content-Type
   `application/vnd.pingidentity.initiateOAuthAuthorization+json` and
   `X-XSRF-Header: PingFederate`. Keep normal TLS verification.
3. Read at most 64 KiB of JSON and reduce it immediately to the allowed result.
   Do not exchange the returned authorization code, follow flow links, or submit
   a password, OTP, fingerprint or device data. Do not read website storage, modify
   sessions, enroll devices, retry, logout, clear state or open a fallback page.

All fetches use credentials include, redirect manual and cache no-store. Each
request and body shares a 20-second deadline; the operation has a 65-second cap.
The bridge allows 75 seconds for the probe and retains 55 seconds for resources.
Disconnect aborts the operation. Timed-out connected operations remain distinct
from an extension that never connected.

## Reduced result and errors

Exact result keys: authentication (`unverified`), outcome, stage (common-config,
flight-config, authorization), status (HTTP integer), providerState (allowlisted or
null), durationMs. No raw status strings, errors, headers, body, flow IDs, codes,
tokens, credentials or account values leave the worker or enter logs/storage.

| Provider state | Outcome |
| --- | --- |
| COMPLETED with a bounded nonempty authorizeResponse.code | authorization-completed |
| IDENTIFIER_REQUIRED, USERNAME_PASSWORD_REQUIRED | credentials-requested |
| DEVICE_PROFILE_REQUIRED, REMEMBERED_DEVICE_DETAILS | device-step-required |
| AUTHENTICATION_REQUIRED, ONE_TIME_DEVICE_OTP_INPUT_REQUIRED, ONE_TIME_DEVICE_OTP_METHOD_TYPE_INPUT_REQUIRED | verification-required |
| FAILED | authorization-unavailable |
| Missing/malformed/unrecognized | provider-changed; raw value omitted |

COMPLETED means a code was issued now and immediately discarded. It proves direct
authorization was reachable only for this invocation, not cookie transmission,
account identity or future availability at search time. Redirects are redirect-required;
HTTP failures are http-error; wrong content type is unexpected-content. Configuration
drift, oversized body, timeout and network errors have distinct reduced outcomes.
None establishes global sign-out, invalid credentials or the need for manual login.

The CLI prints concise plain text with observed state and scope. Exit 0 means the
probe received a recognized provider state, never that an account is authenticated.
Transport/configuration/schema failures exit nonzero with a private sanitized log.
Never automatically ask for login from a feasibility result.

## Sequence and acceptance

After joint alignment, implement protocol/operation/dispatch and docs, then:

- Unit tests cover exact requests, configuration drift stopping before auth, every
  state, malformed JSON, redirects, failures, stream caps, deadlines/cancellation
  and sensitive sentinel omission. Host validation must reject wrong-operation
  result shapes and protocol versions. Installer tests preserve update identity.
- Controlled Chrome fixtures use only mock fixed responses and disposable state.
  Separate public CLI processes must work with no added page targets, no token,
  credential or device submissions, and no Reload between invocations.
- Run type/build/package tests, relevant shared-host regressions and skill validation.
- Update the stable device artifact, then request the necessary Chrome Reload.
  A fresh consumer subagent gets the realistic task and public instructions only.
  Record the first live outcome and duration; run a second invocation only when
  the first completes and reuse confirmation is useful.

Commands: `npm run check`, `npm run build:browser-extension`, `npm test`, and
opt-in `FLIGHT_BROWSER_TEST=1` package fixtures with Chrome for Testing. The fresh
consumer uses `npm run browser -- probe-session --source delta --profile lifeng_wei`.

Acceptance here is a usable tested tool plus the actual live first-hop result.
A completed fixture is not live acceptance; a provider/device barrier is recorded
as such, not a working login. A live COMPLETED result permits planning token exchange
and positive account validation next. Other outcomes guide the next bounded design.

## Risks, recovery and unresolved work

Provider settings, browser cookie policy and expiring state can prevent completion.
An authorization-stage failure may also reflect a request-parameter contract
mismatch; it does not establish that no reusable session exists.
Preserve all saved state on failure. Do not weaken RBA, spoof device data, change
cookie policy or add launchers. The existing native helper authenticates a separate
managed profile and cannot yet recover the ordinary Chrome session. Positive
account identity, actual automatic login and account-aware search remain unresolved.
Joint planning reopens for material changes beyond this first hop.

## Implementation evidence

September 7: Type checks passed; repository tests passed with 67 passes and 21
optional skips. All eight isolated probe tests passed. The controlled headless
Chrome fixture passed in 91.956 seconds: four independent CLI processes completed
two resource checks and two authorization probes, with ten fixed mock requests,
no additional page targets and no code exchange or device/credential submission.
The probe fixtures covered DEVICE_PROFILE_REQUIRED and COMPLETED; no secrets
appeared in the reduced results. This is synthetic evidence, not live login.

Installer tests also passed for the 0.2.0 → 0.3.0 manifest update while preserving
connection token, extension ID and folder. The skill validated. Build and normal
setup updated the user's stable device folder and reported Chrome Reload required.
The native helper and browser profiles were not changed. A fresh consumer used the
public instructions and command. After normal execution-permission handling it
received EXTENSION_RELOAD_REQUIRED, exit 1. Delta authorization was not reached;
this is a blocked test, not a pass. Reload the updated extension once, then run
one live public probe with a fresh consumer before further implementation.
Claude's read-only implementation review completed with no blocking findings
against G3-A0-r1, including all six planning conditions. No revision was needed.
The review's previously pending controlled-fixture condition is satisfied by the
passed run above.

After the user confirmed Reload, the fresh consumer invoked the documented probe
once. It completed with exit 0, authorization HTTP 200, IDENTIFIER_REQUIRED, and
669 ms for the operation. Observed total time was 22.763 seconds including approval
and polling; exact utility runtime was not measured. The tool reached the real
provider's authorization flow entirely in the background and returned a useful
reduced result without implementation hints. No setup change, retry, credentials,
device data, code exchange or additional browser tab was used by the consumer.

This completes the first-hop feasibility observation, not login acceptance.
The direct COMPLETED branch was not observed. IDENTIFIER_REQUIRED describes this
new flow and does not establish global sign-out or a need for manual login. The
next design must handle account/session selection and supported recovery before
account-aware fetching; do not repeatedly probe unchanged state.

## D1a — One device connection, runtime source/profile selection

Status: jointly aligned D1a with B1/B2 resolved below; implementation in progress. This replaces the
prototype's installation/account coupling. Full Delta/United authenticated search
and verified account switching remain required and unfinished.

The device installs one generic extension. Every information request explicitly
selects source/profile; the installed artifact and its connection identity do not.
Resource/probe results remain authentication-unverified. Changing aliases in these
operations proves routing only, never account selection or password recovery.

Implementation: `packages/browser-extension/src/{install,protocol,worker,host,cli}.ts`
and their tests. Connection schema 2 lives at the device root `connection.json`:
version, token, port, publicKey, extensionId, extensionDirectory. Only `extension`
or a validated legacy `delta/ALIAS/extension` relative path is allowed. All managed
paths/files retain owner-only permissions, ownership and no-symlink validation.
State stays outside Git. Generated BRIDGE contains only its URL/token.

Setup without source/profile creates or updates the device installation. If there
is exactly one existing valid legacy installation, migrate its identity and path
without deleting it. Multiple installations require selecting the existing one
with the old setup source/profile flags; never silently choose or overwrite one.
Corrupt legacy state fails closed. Runtime prefers the device connection. Before
cutover only, an absent device record permits the exact requested legacy source/
profile record; never borrow another alias. That record selects the pinned v2
hello and legacy envelope. A device record selects v3 only; no negotiation or
downgrade on a malformed/old peer. Missing selected state reports setup required. Concurrent setup must publish a single
complete connection identity; retries preserve that identity after partial work.

Protocol 3 hello carries token/version/capabilities, with no alias. Each command
and result carries its explicit source/profile and request ID. Validate source and
operation compatibility and exact envelopes; reject wrong result context, unknown
operations and extra fields. One active command serializes aliases on the same
connection. No arbitrary URL, script, header or credential command is added.
The frozen United prototype retains its separate legacy host contract; it must not
weaken protocol-3 validation or accept protocol-3 commands in legacy mode.

Build order: update the installer and protocol; route the existing CLI operations;
update public package instructions; run controlled tests; prepare the artifact.
Do not update the currently installed extension or request Reload until the actual
account-login operation is ready, to avoid repeated device setup interruptions.
No Keychain/native helper changes or new enrollment interface belong to D1a.

Acceptance: fresh/repeat setup shares one identity across aliases, separate devices
get separate identities, legacy migration preserves ID/token/port/path, ambiguous
or unsafe state is refused, concurrent setup agrees, stale peers and malformed or
wrong-profile replies fail closed. A controlled real-Chrome fixture invokes public
CLI operations across aliases A/B/A without Reload or extra pages. A fresh consumer
uses documented public commands against that fixture with no implementation hints.
This is transport acceptance, separate from live account/login/search acceptance.
Verification: `npm run check`, `npm run build:browser-extension`, `npm test`, and
`FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/browser.test.ts`.

Risk/recovery: old installation files remain local for compatibility; an incomplete
setup is retried against the already-published device identity. Device-v2 clients refuse
old protocols with Reload-required, before any airline request. Legacy state keeps
its pinned protocol-2 runtime until deliberate setup/cutover. Port repair stays
separate. No existing browser or credential data is erased.

Delta login evidence correction: the RBA identifier service Ns sends both
`identifier` and `captchaResponse`; the latter comes from the real browser SDK in
postWithCredAndDevice even after IDENTIFIER_REQUIRED. A different plain-identifier
service is not evidence that the selected RBA branch can omit its SDK. Do not fake
signals or skip that branch. Full login remains a separate unresolved flow; an
inactive ordinary Chrome tab is a candidate background DOM, not a proven invisible
tab. Neither speculative token parsing nor a probe is a login implementation.

Joint review: Codex accepts Claude’s B1 baseline-compatibility correction through
state-selected pinned protocols (never an unauthenticated downgrade), and B2
explicitly limits migration to browser-bridge, validates both permitted path shapes
and every managed path component. Claude aligned on D1a with these conditions;
Codex aligns on this revision before source edits. The existing installed artifact
remains untouched until the final login-ready update.

D1a verification: typecheck/build passed; repository tests 88 pass/23 optional skip.
Controlled real-Chrome fixture passed four public calls across aliases, ten mock
requests and no extra pages in 91.946 seconds. Fresh consumer used documented
checks for A/B/A and rechecked corrected wording; all passed, authentication
unverified. Initial sandbox IPC denial was handled by documented normal approval.
Claude implementation review found no blocking defect. Live installation cutover
is pending; current ordinary-Chrome artifact remains protocol 2.
