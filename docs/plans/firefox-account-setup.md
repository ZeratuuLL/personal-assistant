# Firefox account setup — E2 revision 1

Status: joint Codex/Claude plan aligned before implementation. Implements the
user's request to set up accounts through a deterministic tool, opening a login
window only when automatic recovery cannot finish. E1 results remain in
`session-isolation-experiments.md` and `experiments/RESULTS-firefox.md`.

## User contract

`flight auth setup --source united|delta --profile NAME --browser firefox`
installs the managed runtime if needed and persists that source/profile's choice.
Subsequent ordinary auth/search commands use the choice without another flag.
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
