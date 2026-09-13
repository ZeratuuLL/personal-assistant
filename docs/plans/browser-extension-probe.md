# Ordinary Chrome background diagnostic

Revision G1-B — Codex and Claude explicitly aligned September 7, 2026; development diagnostic only. Supplements [K3-F](background-authentication.md). No production skill or authentication claims.

## Objective and evidence

Test whether ordinary Chrome's background network context can fetch the same Delta public resources that fail in the automated headless context. Existing Delta profile returned a 200 shell and 444 page-data requests; a disposable empty profile returned a 444 challenge. Neither exposed the form. The ordinary Chrome connection is not available through the installed computer-use plugin. The existing selected-tab bridge is unsuitable because it depends on a clicked tab and page scripts.

## Design and boundaries

Generate an isolated Manifest V3 extension and a temporary loopback result collector. Fixed source delta and explicit profile label lifeng_wei for this experiment; the label describes the selected ordinary Chrome profile, not proof of its account identity or of the separate harness profile's session. No access to the native helper, Keychain, harness browser files, existing bridge secrets or tab controls.

One run makes two fixed first-party GET requests: https://www.delta.com/skymiles/login and https://www.delta.com/content/dam/delta-applications/idp/idp-config.json. Both were observed on the public login page. The latter GET returned 444 and has no query or account/session identifiers. Requests include the browser's existing cookies, use manual redirects and do not read response bodies or headers. Output contains only fixed request labels, HTTP status, response type, redirect boolean, bounded duration and allowlisted error/result. A 200 or opaque redirect does not prove sign-in, sign-out or a working account operation. Always print authentication not established.

Manifest permits the single Delta origin and loopback only, with no tabs, scripting, activeTab, cookies or storage permissions. No arbitrary URL/script commands. An ephemeral random token protects a one-result local collector with exact loopback Host, Chrome extension Origin and bounded schema checks. CORS preflight is limited to the result POST; the token is supplied only to loopback. Reject invalid hosts/origins/tokens, extra result fields and oversized bodies. Private generated config/artifact and result files stay outside Git. The collector is bounded and has a clear cleanup/cancellation path. No scheduled retries or live provider retry loop.

## Implementation and verification

Use a small development-only generator/collector and pure fixed-request module in scripts/browser-probe. Do not expand the existing United selected-tab bridge. Test collector host/origin/token/schema, one result acceptance and fixed request status/redirect/timeout mapping with synthetic fixtures. Review the artifact before requesting the one-time Chrome installation action. The user's installation is required before a live ordinary-browser result can be claimed. Loading the extension or receiving 200 is not authentication acceptance.

## Acceptance and recovery

Report both resource outcomes and compare with the headless evidence without attributing cause to a single variable. Stop if ordinary Chrome also fails. Remove the diagnostic extension after the bounded experiment; it is not a permanent background service. No booking, account changes, password submission or security bypass. Account access still requires separately validated positive evidence and a fresh consumer test of a production tool.

## Joint review

Codex rejected authentication inference from redirects/200 shells and unrequested scheduled rechecks; Claude withdrew those suggestions and explicitly aligned G1-B. Both accepted an isolated diagnostic with two observed fixed public requests and no skill promotion. Codex confirmed the public idp-config GET after the review; no identifiers or query values were carried into the artifact. This diagnostic is a transport experiment, not a solution declared in advance.

## Verification status (September 7)

Implemented as a development utility in scripts/browser-probe; the public README
there describes preparation, one-time Chrome loading, outcomes and cancellation.
Five fixed-request/collector fixtures pass. Artifact modules pass syntax checks;
manifest permissions and private file modes were inspected. The reviewer found
oversized-body stream teardown and missing rejection diagnostics; the collector
now uses bounded data events and records only deduplicated rejection categories.
A malformed OPTIONS test request also needed its Content-Length corrected.
Progress badge updates between requests keep each worker stage observable.

A fresh consumer used only public instructions to prepare and cancel the utility
in 31 seconds, without human intervention or Chrome launch. Its first sandboxed
loopback bind was denied; ordinary escalation succeeded. Readiness/instructions
were concise and cancellation returned promptly. This passes preparation and
cancellation only. Live ordinary-Chrome transport remains pending installation;
authentication and production integration remain unverified.

Claude reviewed the corrected artifact and explicitly approved it for the one-time
installation request. All review findings are resolved; live transport remains
pending. Raw review and consumer records are private scratch artifacts.

## Live result (September 7)

The user loaded the diagnostic into ordinary Chrome. Both fixed requests completed:
login document HTTP 200, basic response, no redirect, 272 ms; public page-data
HTTP 200, basic response, no redirect, 104 ms. The collector received the exact
status-only schema and exited successfully with no rejected requests. The code
opened no tabs. This passes the narrow G1-B transport test. Bodies were not read,
so content correctness, authentication, profile account binding and flight data
remain unverified.

The user requires the eventual reusable extension and setup to ship as a repository
package, installable on another device. The current source is already in Git scope
under scripts/browser-probe, but generated temporary artifacts are only this
diagnostic. A durable package and repeatable device-local setup are the next
increment; connection secrets and sessions must remain outside the repository.
