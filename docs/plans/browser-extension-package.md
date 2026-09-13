# Reusable browser extension package

Revision G2-B — agreed September 7, 2026. Implemented; live package connection/reuse acceptance passed. Codex and Claude
explicitly align on G2-B, including the three correctness revisions recorded below.
This increment follows the successful, narrow [G1-B diagnostic](browser-extension-probe.md).

## Objective and boundaries

Ship the extension and its local tool as a repository package, reproducibly
installable on another device. Routine commands use ordinary Chrome in the
background without loading a new temporary extension each time. The user installs
once per device/source/profile; extension code updates can require Chrome Reload.
The agent handles local commands. All generated secrets and browser state remain
outside Git. Preserve working Alaska and freeze other browser/Keychain experiments.

G1-B got HTTP 200 for the fixed Delta login and idp-config resources. It did not
read bodies or prove account access. G2-B provides reusable transport and bounded
content-shape checks only. It is not airline authentication, password recovery,
flight search or booking. A manually established session has no guaranteed lifetime.
Do not infer authentication from HTML login/logout strings or status 200. The need
for automatic recovery remains unresolved; an unknown HTML summary does not rule
out background account APIs. No new endpoint discovery, arbitrary fetch/eval,
user-tab access, credentials, sign-out, account changes or challenge bypass.

## Package and installation

Put source, manifest template, CLI, build instructions and tests in
packages/browser-extension. Expose root browser and build:browser-extension npm
scripts. Setup depends on the locked repository Node dependencies; no new Python
or native-messaging dependency. The old selected-tab United adapter remains frozen
and compatible. Refactor its WebSocket host into a shared typed implementation in
the new package, keeping the old wrapper and regression tests. No second daemon.

Generated state lives at the device-local Personal Assistant/browser-bridge/
SOURCE/PROFILE location. Source and profile are always explicit. Initially only
Delta resource checking is supported. The bridge alias binds this installation,
not an airline account or an existing Playwright profile; setup must not require
or modify a harness browser directory. Each device/source/profile receives a new
random token, fixed local port and RSA public key; discard the private key. A
manifest key keeps the extension ID stable across updates; pin its derived exact
Chrome extension Origin. Never copy device connection state between machines.

Create initial state and extension in a private staging directory and rename it
into an absent final directory; concurrent losers read the complete winner.
Validate existing state and fail instead of silently replacing it. Repeated setup
preserves token, key, port and final folder. Atomically update bundled source files,
manifest last, and report whether Chrome Reload is needed. Private directories
and files use 0700 and 0600 on POSIX and reject symlinks. Setup and command errors
stay concise and point to private, allowlisted diagnostic logs. A private custom
state directory may be used for isolated tests, never a browser-data export.

## Connection lifecycle and protocol

Each check binds the stored loopback port, waits up to 45 seconds for the matching
extension, runs one operation within 55 seconds and closes on completion, error or
interrupt. Fail clearly if the port is busy; never pick another port or open
Chrome automatically. Chrome must already be running with the extension loaded.

Use a versioned hello with token, source, alias and exact capability list. Pin the
Origin and Host; token auth remains required. Protocol/capability mismatch gives
EXTENSION_RELOAD_REQUIRED, binding mismatch a distinct error. Reject a second live
client rather than silently taking over. Expect 20-second keepalives and evict a
client silent for about 45 seconds so half-open sockets cannot occupy the slot
indefinitely. Bound handshake size/time, all frames/results, one pending command,
and local HTTP bodies. Cancel in-flight requests when the connection disappears.
No raw exceptions, URLs with secrets or received untrusted values enter logs.

The MV3 worker reconnects on startup/installation and a 30-second chrome.alarms
interval while offline; ensure the alarm exists on worker activation. Chrome 120+
is required. Exchange 20-second keepalives while connected. These contact only the
local server; airline requests occur only for an explicit command. No scheduled
airline checks and no permanent local host. Chrome can delay alarms, so a timeout
is an honest actionable error, not a promise of instantaneous wake.

Permissions: alarms, the exact Delta origin, and loopback host access. CSP allows
self and these network destinations. No tabs, activeTab, scripting, cookies,
storage, webRequest, offscreen or nativeMessaging permission.

## Fixed resource operation

Only these two GETs, with credentials included and manual redirects:
- https://www.delta.com/skymiles/login
- https://www.delta.com/content/dam/delta-applications/idp/idp-config.json

Each gets a 20-second deadline including body reading. Stream and cancel above
1 MiB for HTML or 256 KiB for JSON, even without Content-Length. Inspect only
Content-Type internally. Never return bodies, header values, config keys/values,
account text, cookie values or tokens. An opaque redirect has unavailable content.
Output includes fixed label, HTTP status/type/redirect, bounded duration and
allowlisted content outcome. For HTML report format and whether observed username
and password marker strings both exist, explicitly not a rendered/form-usability
claim. For config report whether it parses as a JSON object and a bounded top-level
key count, with no guessed expected count. Always print authentication unverified.
Host-side exact result validation rejects unexpected fields and invalid combinations.

## Acceptance and verification

1. Build from repository package resources. Repeat setup preserves connection
   identity; a separate private state root gets independent configuration. Confirm
   generated secrets are outside Git and absent from normal output.
2. Fixture tests cover origin/token/binding/version/capabilities, second-client
   rejection, stale peers, malformed/oversized frames/results, disconnect/cancel,
   fixed request/body limits/redirects, and compatibility with the old United host.
3. An isolated headless Chrome extension fixture should execute the normal command
   against intercepted public responses twice with separate local host processes
   and no extension reload. Record its actual scope; do not claim ordinary-Chrome
   or live-provider acceptance from that controlled fixture.
4. A fresh consumer uses only public package instructions to prepare/check the
   utility and records outcomes, timing and human help. The parent completes review
   and generates the stable artifact before requesting its one-time replacement of
   inert G1. Then a fresh consumer runs two live ordinary-Chrome checks, with the
   host closing between runs, no Reload or visible airline tab. Pending installation
   or provider failures leave live acceptance incomplete.

Commands: npm run build:browser-extension, npm run check, npm run build, focused
package tests and existing bridge tests; opt-in Chrome fixtures via the repository's
FLIGHT_BROWSER_TEST=1 convention. Use uv only if a separate existing helper needs it.

## Review decisions and next work

Claude proposed reusing the loopback host, fixed identities and alarm-based wake.
Codex accepted that and rejected claims of guaranteed once-only login, authentication
from HTML strings and background APIs being impossible when HTML is uninformative.
Both agreed to the two observed resources only and explicit incomplete account scope.
Claude's final three revisions are incorporated: stale-peer eviction; distinct
reload errors; streamed body caps, unavailable redirect content and 20-second
request deadlines. Codex accepts and aligns on this final G2-B revision.

A useful authenticated account or flight operation is the next separately scoped
provider increment. Existing native Keychain components and browser profiles are
unchanged. Native messaging and offscreen/tab execution are deferred. No destructive
migration or production switch is needed; disabling/removing this extension leaves
working Alaska intact. Raw reviews, session IDs and device paths stay in local notes.

Primary references: [WebSocket worker lifetime](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets),
[alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms),
[manifest identity](https://developer.chrome.com/docs/extensions/reference/manifest/key).

## Implementation evidence

Package build and TypeScript checks passed. Eleven focused unit/compatibility
tests passed, with one unrelated browser fixture skipped in that run. A separate
opt-in Chrome for Testing headless fixture passed two ordinary CLI processes
without extension Reload in about 66 seconds: exactly four intercepted Delta GETs
and no additional page targets. This proves the controlled background connection
and host restart path, not live ordinary-Chrome or account access.

A fresh consumer used only the public README to build, prepare and repeat setup
in a private test directory. Both successful setups returned the same stable
folder and explicit unverified-authentication scope, in 47 seconds total. Local
sandbox file-write/IPC restrictions required ordinary escalation. No user action,
Chrome operation or implementation inspection was needed. Independent code review and live stable-package installation were pending at
that checkpoint; their completed results follow below.

Final evidence: the ordinary regression run passed 57 tests with 21 opt-in fixtures
skipped (78 total then). Review found no installation blocker. Repository-location
and connected-operation-timeout errors were clarified; nine focused tests passed
with one expected skip. Claude approved the fixes and accepted deferring explicit
port rotation, documented in the package README. A later private-read symlink guard
passed three installation tests. The browser fixture uses matching Playwright
Chromium or documented FLIGHT_TEST_CHROME, and passed two processes without Reload
again in about 62 seconds. Final TypeScript check, build and diff checks passed.
Actual device setup and repeat setup succeeded with the same stable folder and
reported identity preserved. Live ordinary-Chrome G2 acceptance was still waiting at that checkpoint. The
subsequent result below completes connection/reuse acceptance. No account or
flight acceptance is inferred.


## Follow-up evidence and pending live boundary

The first real G2 check returned BROWSER_CONNECTION_REQUIRED after its connection
deadline. A read-only, narrowly filtered installation metadata check confirmed
only the earlier temporary G1 diagnostic in ordinary Chrome. At that checkpoint, stable G2 still needed
its one-time installation. This does not diagnose airline authentication. No
profile data was read, no Chrome preferences were edited, and no session was reset.

Anonymous reads of Delta's own public assets on September 7 established:

- The current login bundle references POST /login/login/getDashBrdData. Its
  empty JSON object request uses an Authorization header when configured. Current public
  auth flags enable token headers and the new persistent-login path. A single
  anonymous request returned 401; this is not an ordinary-Chrome session check.
- /flightsearch/book-a-flight loaded the 8.0.31 application. The older
  /flight-search/search-results redirects to /flightsearch/search-results, which
  returned 444 in the anonymous probe. The flight-search-2 routes returned an HTTP
  200 maintenance page, demonstrating why status alone cannot establish usability.
- The referenced public sfaf-config-v4.commonconfig.json names
  https://offer-api-prd.delta.com/prd/rm-offer-gql. The search client calls the
  read-only gqlSearchOffers query with OfferSearchCriteriaInput. Criteria include
  flight product groups, passengers, origin/destination dates, pricing, preferences
  and pagination. Member qualifiers depend on dashboard state and a valid token.
- The client obtains an access token for the Authorization header; it removes
  member qualifiers when that token is unavailable. Cookie inclusion by itself
  therefore does not establish equivalent account-aware behavior. No tokens were
  read or exposed, no downloaded code was executed, and no offer request was sent.

These are contract-discovery observations, not live search acceptance or an agreed
new implementation revision. First complete the two G2 checks in ordinary Chrome.
Then establish a scoped account-status operation using the observed request and
strictly reduced results; unknown/401 must not silently become an expired-session
or invalid-password claim. Any flight operation needs an observed request and
response contract and separate joint planning before implementation. Public fare
experiments cannot substitute for the user's requested account-aware operation.

The installed Keychain helper works in the managed Playwright profile. It does
not establish or renew the ordinary-Chrome extension session. That integration
remains owed. No universal conclusion about token renewal or iframe feasibility
follows from the evidence so far. Do not add more launcher variants or generic
fetch/eval operations to resolve this setup blocker.

Primary public assets: [login](https://www.delta.com/skymiles/login),
[booking app](https://www.delta.com/flightsearch/book-a-flight),
[flight configuration](https://www.delta.com/content/www/en_US/config/sfaf-config-v4.commonconfig.json).

Static token trace: the search application calls getAppTokenWithParams, checks
its in-memory token cache and the website service worker, then initiates a PKCE
Ping authorization flow. The public implementation includes an HTTP authorization
request and authorization-code exchange on signin.delta.com, so it is not proven
to require page-only token storage. Some remembered-device and risk-based branches
use website storage or browser device data; current public flags enable RBA and
learning. No attempt was made to skip those branches, submit device data, exchange
codes, or recover an actual token. These conditions need an observed, explicitly
scoped implementation; they do not establish a live background renewal pass.


## Live package acceptance completed

After the user installed the stable package, the parent normal check passed. A
fresh consumer then used only AGENTS.md and the public package README to run two
separate checks for delta/lifeng_wei. They exited 0 in 20.236 and 12.748 seconds.
Both document requests returned HTTP 200 HTML with static form markers absent;
both configuration requests returned HTTP 200 JSON objects with 44 top-level keys.
The consumer neither reloaded Chrome nor opened an airline tab, changed profiles,
submitted credentials or inspected implementation. No human intervention was
required after installation. An initial sandbox-only tsx IPC failure exited before
the utility ran; ordinary escalation resolved it. Private raw command transcripts
and the fresh consumer report are retained in local development notes.

This passes G2-B's live background connection and host-restart acceptance. Earlier
controlled fixtures separately verified no additional browser page targets. The
resource output explicitly leaves authentication unverified. Airline account
identity, session recovery and flight search have not passed this test. The skill
links to the reusable package and states its distinct session boundary.

The initial session-operation review failed at the provider API. A user-selected
older model successfully resumed the same review, leading to joint agreement on
[G3-A0-r1](browser-extension-session.md): a bounded first-hop authorization probe.
That spec tracks implementation and live acceptance separately from G2-B.
