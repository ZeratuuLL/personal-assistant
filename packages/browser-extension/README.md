# Background browser extension

The commands in this guide are operator commands. Personal-assistant tasks use
the registered domain tools, which own browser access and recovery; they expose no browser
installation, probe or login operation.

This package connects the assistant to ordinary Chrome. Alaska, Delta and United account
operations use inactive owned tabs, private Keychain recovery and verified profile
bindings. Airline account and search support remain experimental; the flight
CLI's source registry describes each provider's current scope. A working bridge
connection does not establish successful provider login or flight retrieval.

## Set up on a device

Run repository setup (`npm run setup`), which installs the locked
Node/uv dependencies and builds this extension from its source. Existing developer
checkouts can run `npm run build:browser-extension` directly. Chrome 120+ and
Node 22+ are required. Then run:

```bash
npm run browser -- setup
```

Setup prints a stable extension folder and installation instructions. The user
opens `chrome://extensions` in the intended ordinary Chrome profile, enables
Developer mode, chooses Load unpacked and selects that folder. On macOS, use
Command+Shift+G in the picker to paste the printed path. Remove the earlier
**Delta Background Diagnostic** extension after installing this package.
The user does not need to enter terminal commands.

Setup does not open Chrome or collect credentials. One device installation serves
all requested account aliases; source/profile are selected by each operation.
A routed alias does not verify which airline account Chrome holds.
Chrome must remain running for background commands. No airline tab is required.

Setup automatically migrates a single legacy installation, preserving its folder,
connection identity and extension ID. If several old installations exist, select
the one to retain with `browser setup --source delta --profile NAME`. That is a
migration selector, not a new account-specific installation. Existing legacy files
are preserved. New installations require no source/profile flags.

The stable native Keychain helper passes credentials privately to its signed
worker. The worker connects directly to this extension for all three airlines.
Install the matching worker and extension
before using the new account commands. Stored credentials alone do not establish
successful airline login. Routine work does not rebuild the native helper.

## Use and update

```bash
npm run browser -- check --source delta --profile NAME
```

Each command starts its local listener, waits for Chrome to connect, executes the
fixed requests, and closes. The extension reconnects across separate commands
without Reload. Connection can take up to 45 seconds; Chrome may delay its wake
alarm. A closed browser, disabled extension, port conflict or old protocol gets
an actionable error and a private diagnostic path under
`~/Library/Application Support/Personal Assistant/runs/browser-extension/`.
With `--state-dir`, logs use `runs/browser-extension` beside that state directory.
They are not written to the system temporary directory. A permanently occupied local
port currently requires its owner to release it; explicit port-rotation maintenance
is not implemented, and normal setup will not silently change the port. These
private logs are for maintainer investigation. Ordinary flight task tools own
any final human login or verification and return their result directly.

If the development environment denies local IPC/listener access before the
utility starts (for example, EPERM), use the normal tool approval mechanism for the
same command. This is an environment failure, not an airline result or a repeated
provider request. Record both attempts; do not change security settings or ask the
user to run a terminal command or sign in to resolve it.

Output reports the two HTTP statuses and content shapes. “Static form markers”
means strings were found in returned HTML, not a rendered or usable login form.
A JSON object and its key count do not establish a valid provider contract. Every
result says **Authentication unverified**; never treat it as an account or search
pass. Request/response bodies, header values and account data are not returned.

To test whether Delta's current authorization flow can proceed in the background:

```bash
npm run browser -- probe-session --source delta --profile NAME
```

This is an **active authorization probe**. It checks the known application
configuration, then sends at most one real authorization request using the current
RBA learning branch. It may create server flow or device-risk records. Avoid
repeated probes without a diagnostic need; run once first. It does not submit
credentials/device data or exchange authorization codes, and needs no airline tab.
The Keychain helper is not called by this command.

The result gives the HTTP status, allowlisted provider state, elapsed time and a
short explanation. `COMPLETED` means an authorization code was issued in that
invocation and immediately discarded. It establishes neither account identity,
cookie transmission nor future search access. Credentials/device/verification
states stop at that step; they do not prove that Chrome is signed out or that a
manual login is needed. Failure can also reflect a provider parameter mismatch.
Every result remains **Authentication unverified**.

Exit 0 means the probe received a recognized provider state, including a request
for further steps; it does not mean login succeeded. Configuration drift, unknown
responses, redirects and transport failures exit nonzero and give a private log
path. The log contains only reduced statuses, never response contents. Request/body
deadlines are 20 seconds each, with a 65-second operation cap and no automatic
retry. The local host permits 75 seconds after connection for this operation.

After updating the repository, rebuild and repeat device setup. Its folder,
connection token, port and extension ID remain stable. Setup
reports whether extension code changed and updates the Chrome extension only.
Activate changed Chrome code using the Flights update page below or Reload in
`chrome://extensions`. Ordinary repeated commands need no Reload. Existing Firefox
applications, profiles and former managed-browser data are preserved; no Firefox
installation or update is run.

The Flights package includes its own update page:
`chrome-extension://EXTENSION_ID/reload.html?version=TARGET_VERSION`, using that
installation's public extension ID and the version in its updated disk manifest.
The page reloads only when the requested disk version matches and Chrome tears down
only its own tab. Each explicit activation restarts the worker because setup can
replace code without changing the semantic version.
Hotel installation and updates use `npm run hotel-connector -- install`
or `npm run hotel-connector -- upgrade`; if
Chrome did not load the update, reload the matching extension in `chrome://extensions`. The next connection verifies its
capability handshake. Do not delete connection state to repair an error or create
a different profile silently.

## Another device and private storage

Clone the repository, run repository setup, and repeat device setup and Chrome
installation there. The source, manifest and build/setup code are
in this package. Each device creates a fresh private connection identity; browser
sessions and Keychain credentials are never copied by setup.

Default connection state is Personal Assistant/browser-bridge/connection.json
under macOS Application Support, Windows Local AppData, or Linux XDG data storage.
New extension files are in its extension subdirectory. A migrated installation
retains its old directory so Chrome keeps the same loaded extension. State is
outside the checkout. Directories/files use private permissions on POSIX. Never
print, share or commit `connection.json` or the generated `config.js` token.
The manifest public key identifies the extension but is not an account credential.

For isolated tests or a custom private location, all commands accept
`--state-dir /absolute/private/directory`. The directory must be outside Git.
This setting never changes Chrome session storage. There is no default source or
profile for operations; resource checks and authorization probes currently
support Delta only. Device setup is source-independent.

A profile previously bound through Firefox still needs its saved identity proof.
Flight account checks read that binding and the connection identity in the former
`firefox-browser` folder to detect conflicting accounts. These checks do not
launch Firefox or write the legacy data. Keep that folder when a profile still
references it; removing it causes the identity check to refuse the operation.

Alaska profiles keep their former managed-browser account proof and session
folder as read-only identity evidence. The new Chrome binding must match that
proof. The tool does not open the old browser, copy its cookies or profile, or
migrate its cached results.

## Development and verification

The extension requests alarms, scripting and narrowly scoped Alaska/Delta/United/loopback
host permissions. It has no tabs, cookie, debugger, storage or native-messaging
permission. The account operation uses an existing normal window and creates an
inactive owned tab, then closes it. A final human login step activates
that same tab and focuses its existing window for human completion. These tabs can
appear in the tab strip. Resource/probe operations still create no tabs. Worker code
is bundled locally; there is no remote code or arbitrary URL/command execution.
The local host is shared with the frozen United selected-tab compatibility wrapper.
The two modes retain distinct identities and result contracts.

Run `npm run check`, `npm run build`, and `npm test`. Package tests also run with
`node --import tsx --test packages/browser-extension/test/*.test.ts`. Source browser
regressions run with `npm run test:united-search` and `npm run test:delta-search`.
Other opt-in headless Chrome fixtures use `FLIGHT_BROWSER_TEST=1` with matching Playwright
Chromium installed, or `FLIGHT_TEST_CHROME` pointing to Chrome for Testing; the
fixture never uses a real profile. Live ordinary Chrome
acceptance additionally needs the user's installation and a fresh consumer agent.
Fixture success is never a substitute for live account/search acceptance.

The revision labels below identify historical implementation changes.

D4-R1 account operations are packaged in extension version 0.6.0. They use usable
committed documents rather than waiting for every page resource, and pin each
form action to its inspected document. A new capability rejects older account
code before commands. The signed worker can be replaced independently of the
native Keychain helper; Chrome Reload is needed to activate changed extension code.
The previous 0.5.0 connection worked live. Login itself remains unverified.

The internal credential-free account diagnosis returns only fixed page/readiness/
failure categories. It never fills credentials and is not an authentication check.
Password-form-action evidence means a validated click, not network transmission.
A new account binding still needs that action followed by positive server identity.

The public account interface is two separate commands.
`npm run flight -- auth check --source SOURCE --profile NAME` is
read-only: it reads the selected account in a background tab and reports the
result. It never signs in, reads Keychain, submits a password or shows a prompt.
`npm run flight -- auth login --source SOURCE --profile NAME` verifies
the selected account, performs at most one Keychain password login if needed, and
checks again. Account checks return only a verification result; account
identifiers stay in the extension/signed worker and
only salted bindings reach disk. Unrecognized account pages remain terminal. Delta’s recognized homepage login entry permits one recovery attempt without claiming sign-out. Recognized verification, login errors and stalled forms can continue on that same
page. An explicitly requested manual login uses `--interactive` with existing
account proof; see the [flight workflow](../../skills/flight-search/SKILL.md#profiles-and-session-checks).
It does not read Keychain. A locked Keychain otherwise ends automatic recovery.
Only source/profile and its
private proof enter that request; no credential or caller-supplied URL is accepted.
One readiness message follows tab activation and focus; the tool permits
error/account correction and verifies the selected account within the 10-minute
window from the first human prompt, then resumes.
Close cancels. Other-origin human navigation receives no injection. Missing setup,
unknown pages, permission and connection failures remain explicit errors. A manual
website login preserves its session but never stores the typed password. Live
provider completion remains unverified. United and Delta ordinary searches are
experimental; live authenticated search acceptance remains unfinished.

Running device setup is the actual migration/cutover: it updates the stable loaded
folder and publishes the new connection format. Existing Chrome needs Reload after
that command. Until cutover, ordinary checks use their exact legacy installation.

Delta homepage recovery (D11-R2a) uses the observed same-page login dialog when the
account session cannot be verified, tries saved credentials once, and independently
checks the result. It distinguishes an unconfirmed session from sign-out. Unknown
forms and transport errors remain terminal. For a controlled consumer task covering
session reuse, dialog recovery, a failed early observer, and ordinary-session form errors with safe diagnostic output, build the extension and run:

```bash
FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/delta-session-browser.test.ts
```

Set `FLIGHT_TEST_CHROME` to a local Chrome for Testing binary if needed. This uses
the normal session utility with a packaged extension and fully intercepted synthetic
website; native Keychain delivery is replaced at the fixture boundary. It does not
prove installed CLI, real credential acceptance or live airline support.

D12-R1 introduced an internal Delta response-capture prototype. Its live price and
return joins were never verified, so it remains dormant; D16's observed DOM adapter
now handles public searches. The historical controlled prototype fixture uses the
packaged extension and internal capture utility:

```bash
npm run build:browser-extension
FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/delta-search-browser.test.ts
```

As above, `FLIGHT_TEST_CHROME` can select a local Chrome for Testing binary. The
fixture substitutes airline responses and creates a synthetic account binding;
it does not access Keychain or the user's Chrome profile. It covers request and
response mismatches, account refusal, bounded data and inactive-tab cleanup.

Connection correction in D12: earlier account capability declarations were not
used by the actual handshake, which still advertised an obsolete list. D12 uses
the shared declared capabilities and refuses the older handshake before commands.
Earlier live login results stand; those earlier results did not prove capability
version enforcement.

D12-R1a verifies Delta identity on its homepage before search and after capture,
using the same inactive owned tab. The controlled test also prints account-change
refusal after capture and one synthetic recovery callback before resuming the
original query. It verifies orchestration, not actual Keychain password delivery.
Search and session utilities now share the same source-specific recovery allowlist.

D13-R1a controlled consumer task: search synthetic United SEA–SFO November 9–11,
2026, one adult, and finish the final human step when automatic login cannot finish.
Run the documented task fixture through the normal session/search utility and the
packaged extension; it prints each observed result:

```bash
npm run build:browser-extension
FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/human-login-browser.test.ts
```

Set `FLIGHT_TEST_CHROME` as described above if needed. No real credentials, airline
requests or personal Chrome profiles are used. The fixture simulates human actions
and native credential delivery; it does not prove live password or MFA acceptance.

D14-R1a controlled cache task: “Search the fixture profile's SEA–SFO round trip
with Delta and United, repeat it from cache, then confirm a changed account cannot
reuse the old account's results.” Run:

```bash
node --import tsx --test packages/flight-harness/test/source-cache.test.ts
```

This uses the normal CLI parser, source-owned account validation, shared service,
cache and renderer with isolated on-disk device/account bindings. Only provider
flight retrieval is substituted. It prints synthetic results and verifies account
changes, invalid state and failed-refresh refusals. No browser, personal profile,
Keychain access or live airline request is involved; passing it does not enable
or prove public Delta/United flight search.

United search (D15-R1a, extension 0.6.10) uses the same account connection and
background owned tab. It supports one-adult cash round trips, precise native fare
products, named-outbound returns, local filters and account-bound cache reuse. See
[the flight skill](../../skills/flight-search/SKILL.md) for the ordinary interface and
[development practices](../../docs/development/acceptance-and-review.md#fresh-e2e-task) for E2E acceptance requirements.
Packaged tests and anonymous DOM contracts passed; live authenticated acceptance
is pending. No new login or extension installation is required per account alias.

Delta search (D16-R1a, extension 0.6.11) shares that account connection, owned tab,
recovery and cache. It supports one-adult cash round trips, nine exact Main/Comfort/
First experience products and named-outbound returns. Initial prices are starting
round-trip USD totals per person; return prices are full trip totals. Delta's
trip-wide experience warning is mandatory. Public scope rejects unsupported queries
before authentication. See the flight skill for inputs and
[development practices](../../docs/development/acceptance-and-review.md#fresh-e2e-task)
for E2E acceptance requirements. Packaged tests, anonymous DOM reads and fresh
consumer acceptance passed; live bound-account acceptance is still pending.


## Hotels

For connector changes, read the affected guides:
[primitives](src/hotel/connector/README.md),
[credential channel](src/hotel/connector/credentials/README.md) and
[transport](src/hotel/connector/transport/README.md).

The separately named Hotels extension serves authenticated IHG, Hilton and Marriott
searches in ordinary Chrome. See the [hotel component guide](../hotel-harness/README.md)
for supported requests, setup, account recovery and maintenance boundaries.

### Hotels 1.0 tab lifecycle (connector integration)

`src/hotel/tab-lifecycle.ts` and `src/hotel/owned-tab-ledger.ts` implement
the N0 tab ownership contracts. The transport constructs one lifecycle per worker,
passes its persistent installation ID, awaits `ledger.ready`, and registers each
admitted owner using `ledger.epoch`. Bind `runtime.onStartup` to `ledger.startup()`;
`onInstalled` never establishes continuity. End logical operations through `end`,
after their leases end, rather than on socket disconnect. The admission layer must
reject reuse of ended operation IDs: fully settled ledger records are compacted.
N3 resolves opaque tab handles through this lifecycle and owns document/node
identity, navigation actions and permitted reacquisition. N5 uses the persisted
end returned by `presentSignIn` for the entire human wait. These modules are the
1.0 integration surface; the existing 0.3 worker is not rewired here.

Each creation persists its intent before opening an extension staging page, then
records its handle and numeric ID before provider navigation. Hilton pages open
inactive in an existing window; each Marriott and IHG page (the retained IHG anchor
included) is the initial, active tab of its own unfocused window, which closes with
the tab, because their lazy content renders only in an active tab. An IHG anchor
created before this rule stays where it is until it is closed. No page
marker is required. Only a matching `storage.session` epoch proves continuity
across worker suspension. Missing session evidence quarantines old records without
probing or deleting their tabs, regardless of startup-event timing. Recovery of an
unfinished operation preserves read/cleanup authority but stops further creation:
a worker may have died before an admitted close could be checkpointed. Quarantine
reclamation and migration of old ownership records require separate designs.

Cleanup passes one absolute deadline through queues, storage, tab reads/removals,
popup settlement and polling. A failed close stops further operation creation,
including subsequent Marriott property enrichment. Chrome calls already dispatched
cannot be cancelled; a late mutation cannot trigger additional calls, and an
uncertain storage write disables that worker's lifecycle. IHG has one retained
anchor slot per installation. Within a proven epoch, adoption requires a fully
ended prior lease and issues a new operation-owned handle; unresolved, quarantined
or legacy anchors in the current epoch prohibit a replacement, except that the next
IHG creation forgets an ended anchor whose root Chrome reports closed.

Across a ledger epoch change (every extension self-reload or upgrade, and a browser
restart) the IHG anchor follows one agreed rule. At retention the lifecycle records
the owned tab's top-level document ID with the packaged ISOLATED pin probe (Ruling 7:
the same frozen injections object the executor uses, frame 0, pinned to the validated
URL), between two ownership/URL reads that see the same URL. The epoch invalidation marks
the anchor recoverable only if it was cleanly retained (lease and operation ended,
root open, every other intent closed). The next adoption of that reference then
runs the same pin probe at only that exact document (`documentIds`, never the tab ID
alone, args `['']`); Chrome runs it nowhere else, so the proof is exactly one result
from the recorded document. On proof and live-tab validation the root moves to the current
operation with a fresh handle and the same resource, and the expired owner is
retired (its old handles and other intents are never revived). Otherwise the next
IHG `tab.create` durably retires every expired IHG operation, intent and the anchor,
without reading, injecting, navigating or closing the old tab, and creates one fresh
anchor. Three outcomes stay distinct: provenance recovery reuses the tab; abandonment
only forgets metadata (an unproven old tab may remain beside the new anchor, and
nothing cleans it up); confirmed closure is the only path that marks a tab closed.
Records without document evidence, including those stranded by the earlier rule,
are abandoned, never recovered. Price pages cannot be presented through
the sign-in path; its persisted 10-minute maximum is never renewed by reconnect.
Rebuild and repeat setup for account-flow changes to reach the installed Chrome
flight extension. Activate changed code as described under
[Use and update](#use-and-update). Installed code keeps its previous behavior until
activation.

Run these synthetic lifecycle and property-cleanup tests from the root:

```bash
node --import tsx --test packages/browser-extension/test/hotel-connector-tab-lifecycle.test.ts packages/browser-extension/test/hotel-owned-tabs.test.ts packages/browser-extension/test/marriott-property-tab-close.test.ts
```

Packaged MV3 and
live upgrade validation belong to the integrated connector acceptance gates.
