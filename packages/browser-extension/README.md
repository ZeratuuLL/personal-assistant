# Personal Assistant Chrome extension

The commands in this guide are operator commands. Personal-assistant tasks use
the registered domain tools, which own browser access and recovery; they expose no browser
installation, probe or login operation.

One extension connects airline and hotel tools to ordinary Chrome. A shared
layer handles Chrome API calls and dispatches browser events. Each service
keeps its own protocol, local connection and account checks. Expedia uses its
own service directly.

### The joint installation

The joint release, named **Personal Assistant Joint**, is the only Personal
Assistant extension. It has its own device identity under `browser-bridge-joint`.
The older flight and hotel extensions and their setup, attach and restore
commands have been removed; nothing uninstalls their Chrome entries or deletes
their saved data. The bootstrap never adopts, migrates or backs up an older tree.
A retained completion record, exact protected inventory and the selected
extension ID are required before ordinary calls can use it.

The build (`build.mjs` or `build-hotel.mjs`, with or without `--installation
joint`) produces `dist/joint-browser-extension` and includes the distinct name in
its authenticated digest. Building does not install anything. Installation and
signed recovery remain separately reviewed rollout steps.

The tool server (`bin/pa-tools`) and `bin/agent serve` select it without flags
when this Mac has one recorded, reading only the public extension ID from
`browser-bridge-joint/connection.json`;
`--browser-installation joint --browser-extension-id ID` selects one explicitly.
A record that cannot be used lets the server start and refuses only its browser
calls. The direct hotel and flight utilities take `--installation joint
--extension-id ID` instead.
The target travels privately through that server's native MCP or API path after
task validation. Tool schemas, metadata and Expedia-only calls are unchanged.
Flight preflight additionally requires an association for that exact extension
ID. A search whose association is missing may create it once, as described in
[flight accounts](../../docs/flight-accounts.md). Preflight never enrolls or repairs
other state, and a failed joint check never routes to another extension.

Alaska, Delta and United open inactive owned tabs in an existing normal,
non-incognito Chrome window: the focused one, else the first Chrome lists. A
window another source lane owns is never chosen. When no such window exists, the
tab opens in the lane's own unfocused window (`src/chrome/browsing-window.ts`,
`src/chrome/tab-scope.ts`). Opening a tab never focuses a window. Only `tab.present`
selects the owned tab and focuses its window (`src/primitives/executor.ts`). The
harness calls it when a person must act and, briefly, for some automatic steps, as
listed under [front-tab turns](../../docs/device-local-state.md#front-tab-turns).
An installation without
flight lanes runs the incumbent build, which selects that tab without focusing its
window (`src/chrome/temporary-tab.ts` at the pinned incumbent revision). Private Keychain recovery
and verified profile bindings remain required. Airline account and search
support remain experimental; the flight CLI's source registry describes each
provider's current scope. A working bridge
connection does not establish successful provider login or flight retrieval.

## How a flight request runs

The assistant makes a single flight request. The local flight harness
([airline providers](../flight-harness/src/providers/)) chooses the airline
workflow, reads pages, interprets observations, verifies the selected account and
decides when to continue or stop. The signed credential worker handles saved
credentials. On a site switched to the [password extension](../password-extension/README.md),
that extension enters them; what this guide says about credential fills holds for the other sites.

The extension passes information, actions and events only. It connects one lane
per airline (`flight-lanes.json`, [lane protocol](../flight-transport/src/lane-wire.ts))
and runs the generic [browser primitives](src/primitives/) under each lane's
verified policy: tabs it creates, bounded reads, guarded actions, network
observation and credential fill. The harness also chooses an attribute to set on an
element, the events a credential fill fires, and when the fields it prepared are cleared.
The extension refuses HTML's script and address attributes and any attribute on a credential
field; its list does not cover SVG presentation attributes that can hold a `url(...)`. Setting
`data-pa-private` on an element withholds the inputs on or under it from reads and refuses typing
into them, like a password field; submit, button, reset, image, checkbox and radio inputs stay
readable. It does not cover shadow trees, frames, text areas, selects, editable elements or page
text that repeats a value, a new document has no mark, and a CSS selector can still test an
input's HTML `value` attribute, as with a password field. The extension reports
how the browser would send a prepared form and holds the page to it until the click; the
harness decides whether that method will do. Selectors, page
rules and parsers live in the harness, so a provider page change needs no extension
change. If a page changes while a submission or fare selection is in progress, the outcome can be uncertain.
Do not repeat the action to resolve that uncertainty.

An installation without flight lanes is a legacy installation. The harness keeps
its [version 4 transport](../flight-transport/src/wire.ts) for that installed
extension only; this source tree no longer builds its page operations.

See [flight accounts](../../docs/flight-accounts.md) for recovery and verification.

## Set up on a device

Run repository setup (`npm run setup`), which installs the locked Node/uv
dependencies and builds this extension from its source. Existing developer
checkouts can run `npm run build:browser-extension` directly. Chrome 120+ and
Node 22+ are required.

Install the joint extension with `npm run hotel-connector -- install`, after
`npm run setup:credentials` has installed the signed worker it checks. The
[first-install steps](../../docs/setup.md#install-the-personal-assistant-extension)
give the order and where each argument comes from. It prepares the device
extension folder and prints the Chrome installation steps. Setup does not open
Chrome or collect credentials. One installation serves all requested account
aliases; source and profile are selected by each operation. A routed alias does
not verify which account Chrome holds. Chrome must remain running for background
commands.

The stable native Keychain helper passes credentials privately to its signed
worker. The worker delivers them, sealed, to this extension, or on a switched site to
the [password extension](../password-extension/README.md). Install the matching
worker and extension before using the account commands. Stored credentials alone
do not establish a successful provider sign-in. Routine work does not rebuild the
native helper.

## Use and update

Update a completed installation with `npm run hotel-connector -- upgrade`. Its
folder, connection token, port and extension ID remain stable. The command reloads
the same extension and verifies the authenticated target build before completing;
if it stops, see
[recover an unfinished update](../hotel-harness/README.md#go-back-or-recover-an-unfinished-update).
Ordinary repeated commands need no Reload. The next
connection verifies its capability handshake. Do not delete connection state to
repair an error or create a different profile silently.

The package includes its own update page:
`chrome-extension://EXTENSION_ID/reload.html?build=BUILD_DIGEST`, using that
installation's public extension ID and the digest of the updated build, as the
upgrade command does. The page reloads only when the files on disk carry that
digest, and Chrome tears down only its own tab. Each explicit activation restarts the worker because an update
can replace code without changing the semantic version.

## Another device and private storage

Clone the repository, run repository setup, and repeat the installation there.
The source, manifest and build code are in this package. Each device creates a
fresh private connection identity; browser sessions and Keychain credentials are
never copied.

Connection state is Personal Assistant/browser-bridge-joint/connection.json under
macOS Application Support, with the extension files in its extension
subdirectory. State is outside the checkout. Directories and files use private
permissions. Never print, share or commit `connection.json` or the generated
`config.js` token. The manifest public key identifies the extension but is not an
account credential. There is no default source or profile for operations.

Delta and United use the saved Chrome binding for the selected profile.

Alaska profiles keep their former managed-browser account proof and session
folder as read-only identity evidence. The new Chrome binding must match that
proof. The tool does not open the old browser, copy its cookies or profile, or
migrate its cached results.

## Development and verification

The extension requests alarms, scripting, storage and offscreen access.
Host permissions cover the supported airline and hotel sites and loopback.
It does not request cookie or native-messaging permissions. The `debugger`
permission has one use: [hidden hotel reading](#hidden-hotel-reading). Tab
placement and presentation follow the rules at the top of this guide. A human
sign-in or verification step presents its owned tab once, selecting it and
focusing its window. Later human waits leave selection to the user
(`flight-harness/src/account/flow.ts`, `account/primitive-tab.ts`). On the
incumbent build without flight lanes, the human step selects the tab once without
focusing its window. That build also lets Alaska temporarily select its search
tab while entering the form and submitting the search. It restores the previous tab
only while the selection lease remains valid and the user has not switched tabs.
Owned tabs close when their proof or result is captured and no pending operation
needs them, including on failure or cancellation.

Alaska preserves an already committed requested airport only when its exact
selection and closed popup are verified before entry; it then rechecks that proof
without typing or selecting again. Other prior states use the ordinary entry path.
The recognized one-way Date control receives one claimed value entry and input/change
events. A later poll checks the same unique control, exact date, valid state and
actual field focus departure; collapsed geometry alone is not a failure. The
helper never synthesizes blur/focusout or Tab, and never repeats uncertain entry.
The existing ten-second date budget covers entry and settlement. A terminal
one-way value mismatch may report one closed category identifying the Auro or
legacy branch and whether the already-read text is empty, an explicitly equivalent
full date, another valid full date, incomplete numeric text or unsupported/invalid.
It carries no date text and never changes acceptance; only the exact requested
value succeeds. The category is emitted after cleanup, never on pending or late results.
Alaska airport refusals may include one closed guard label naming the first
predicate that refused that page step, including whether it occurred before
selection, during dispatch, or while observing its result. The local terminal
report emits it only after cleanup; pending observations and timeouts do not
claim a refusal cause. It contains no airport values or page content and grants
no action authority. Worker code
is bundled locally; there is no remote code or arbitrary URL/command execution.

Run `npm run check`, `npm run build`, and `npm test`. Package tests also run with
`node --import tsx --test packages/browser-extension/test/*.test.ts`. Most call one
parser, validator or URL builder each with a known input and its expected output;
the policy cases check source-policy acceptance with the packaged policies. The
extension in Chrome, sign-in and page flows have no end-to-end automated test;
real end-to-end runs cover them, using the user's installation and a fresh
consumer agent.

### Hidden hotel reading

Chrome does not draw a tab that is behind another one, and some hotel pages load
their results only while drawn. For those reads the extension opens an inactive
tab, attaches Chrome's debugger and turns on focus emulation, so the page draws in
the background. It sends no other debugger command
(`src/primitives/executor.ts`). The debugger is attached only to tabs the
extension opened, and it detaches when a tab leaves the source's own pages. A
redirect to a sign-in page at the source's own address does not detach it.
The harness chooses the sources; see the
[hotel guide](../hotel-harness/README.md#hidden-reading).

- Chrome shows a "started debugging this browser" bar in every window during a
  hidden read and for about five seconds after. Cancel ends the emulation of the
  tabs attached at that moment, so those pages stop drawing. It does not stop the
  search, and tabs opened later are emulated again.
- A hidden tab opens only in an existing normal window. With none open, the
  request is refused and no window is created.
- Under emulation the page reports itself visible and focused, so page state
  cannot show that a tab stayed hidden. `src/primitives/hidden-life.ts` records
  Chrome's own tab events instead, and `grant.close` returns their summary.
- An extension older than 1.0.5 refuses these tabs. Before going back to one, switch
  every site off the password extension and empty `hiddenSources` in
  `packages/domain_api/tab-placement.ts`, both as described under
  [Go back](../hotel-harness/README.md#go-back-or-recover-an-unfinished-update).

### Account checks and troubleshooting

The operator command `npm run flight -- auth check --source SOURCE --profile NAME`
is read-only. It never submits a password, reads Keychain or prompts the person.
For login and enrollment use the [account guide](../../docs/flight-accounts.md).
A form click confirms an action only. Establish a binding only after the
provider confirms the account identity.

Diagnose the earliest incomplete step. A local listener can start without a
peer connecting. An incoming connection still needs a compatible handshake
before any airline operation. If no peer connects, the request has not
reached account validation. Do not infer sign-out or submit credentials.
Keep troubleshooting details private. Record stage, elapsed time and failure
category without credentials, raw account identifiers or page contents.

### Verification

Use the [fresh worker check](../../docs/development/README.md#checking-a-change)
to check a live flight search. Confirm that the running extension supports
the expected operations. A manifest on disk cannot identify the active worker.
Verify the returned fares against the live result for the requested route,
dates, passengers and payment type.

## Hotels

For connector changes, read the affected guides:
[credential channel](src/hotel/connector/credentials/README.md) and
[transport](src/hotel/connector/transport/README.md).

The shared extension serves authenticated IHG, Hilton and Marriott
searches in ordinary Chrome. See the [hotel component guide](../hotel-harness/README.md)
for supported requests, setup, account recovery and maintenance boundaries.

For hotels, as for flights, the extension is a channel only. The hotel connector
authenticates the harness's loopback listeners, keeps each operation's
`operation.*` lifecycle and site lease, and serves the `primitive` method. Each
ordinary listener is one source lane with its own verified policy and its own
[primitive executor](src/primitives/executor.ts), which holds no hotel knowledge
(`src/hotel/connector/runtime/primitive-service.ts`). Provider selectors, page
rules, parsers, session proof and sign-in decisions live in the hotel harness.
On a site not switched to the password extension, prepared credential fills reach only the lane that holds the grant, through the
[credential channel](src/hotel/connector/credentials/README.md). This source tree
no longer builds the Hotels 1.0 page methods. The harness keeps its own copy of
that contract for installations that still run the incumbent build.

Rebuild and repeat setup for account-flow changes to reach the installed Chrome
flight extension. Activate changed code as described under
[Use and update](#use-and-update). Installed code keeps its previous behavior until
activation.
