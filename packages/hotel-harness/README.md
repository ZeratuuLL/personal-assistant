# Hotel search

Task agents follow the [hotel skill](../../skills/hotel-search/SKILL.md).

Assistant calls use the registered [domain tools](../domain_api/README.md).
The hotel tool maps typed views to this private CLI; it exposes no job,
diagnostic or installation operation. Provider execution and the utility's result
contract remain in this component.
For lifecycle and provider integration work, read the
[operation framework](src/connector/README.md). For Expedia access and recovery,
read the [shared Expedia component](../expedia/README.md).

## Explicit joint installation selection

The registered hotel command and commands without installation flags retain their
existing installation. An operator-selected app instance may pass the internal
pair `--installation joint --extension-id ID` to browser-dependent hotel calls.
Both flags are required, the ID must exactly match the independent joint device,
and neither flag is part of the public task schema. Metadata and Expedia-only
calls do not read joint state. In a mixed request, a joint-state refusal remains
in the affected chain section; Expedia keeps its normal service path.

Before a joint chain call uses a cache or browser, the adapter checks the completed
device and hotel transactions, exact connection, signed discovery and the matching
public worker pin. It reads no worker private key. The immutable selection is
rechecked through the operation and cannot fall back, pair, enroll or repair state.
Provider session proof is still required for a live read. Joint caches live under
`.hotel-cache/joint/<extension-id>/requests.json`; aliases, profile storage keys
and attempt records retain their existing meaning.

The deliberate first install is `hotel-connector install`, with the build, worker,
root and profile arguments (`--installation joint` is accepted but not needed).
Run `npm run setup:credentials` before it: the install checks the signed worker
that credentials setup installs. The
[first-install steps](../../docs/setup.md#install-the-personal-assistant-extension)
give the full order and where each argument comes from. It
requires the fixed device profiles root and writes the joint device and hotel
staging directory. It has no device-root override, attach, backup or restore
mode. First loading the distinct extension remains an operator
step. Completion requires pairing, authenticated loaded-build verification and
protected durable state; a matching completed retry does not pair, mirror or
reload. Installation and signed-helper deployment remain separate from ordinary
task calls. Existing extensions and their stored data are retained.

Joint setup requires an explicit `--release-dir` pointing to the separately built
`dist/joint-browser-extension` artifact whose manifest name is `Personal Assistant
Joint`. Any other artifact is refused. Joint recovery additionally
requires the additive signed helper/worker contract: the invoking adapter and
signed worker independently validate the completed exact installation and public
pin before delivery, and retain those snapshots across asynchronous boundaries.
The selector does not authorize pairing, credential enrollment or pin repair.
These source changes alone do not upgrade an installed helper or extension.

### Update the joint installation

Use the existing profile and a complete, reviewed **Personal Assistant Joint**
release. `PROFILES_ROOT` must be the fixed device profiles root, `PROFILE` its
existing profile name, `RELEASE_DIR` the absolute built-release directory, and
`BUILD` that release's lowercase SHA-256 digest. Run from the repository root
after browser operations have settled:

```sh
npm run hotel-connector -- upgrade --installation joint \
  --root "$PROFILES_ROOT" --profile "$PROFILE" \
  --build "$BUILD" --release-dir "$RELEASE_DIR"
```

The command preserves the extension ID, connection records, ports and pairing
pins. It publishes the new configuration, opens the extension's reload page
automatically, authenticates the exact target release/build, then protects and
completes both installation records. An opened reload page alone is not success.
No manual reload or pairing step is required; an opener failure or mismatched
hello stops the update without a manual fallback. Joint upgrade rejects
`--worker` and `--worker-sha256`.

### Go back, or recover an unfinished update

Run both directions from the newer checkout: `upgrade` with the older build's
`BUILD` and `RELEASE_DIR` goes back to it. Before going to a build older than 1.0.5,
empty `hiddenSources` in `packages/domain_api/tab-placement.ts` in every checkout
that searches; IHG and Marriott reads fail on the older extension while it is filled,
and 1.0.5 also works with it empty.

An older build also ignores the mark that keeps a username private on a site switched to the
[password extension](../password-extension/README.md). So before going below 1.0.5, let
running searches finish, run `bin/password-extension off SITE` for every site that is on, and
go on only when `bin/password-extension status` shows `Sites on: none`. Switch sites on again
only after 1.0.5 or later is back; `on` checks the version.

Hotel searches are refused while an update is unfinished, and flight searches from its
first file write. The error names the stage it stopped at and the next command:

- To finish, run the same command again. If it stops at the same stage, run the command
  for the last build that was complete, then for the wanted build. An update started
  from the wrong checkout has published settings that repeating cannot replace.
- To go back, run the command for the last build that was complete. No other build is
  accepted before the update is finished.
- If going back answers `state-invalid` because only the last step is missing, repeat
  the upgrade first, then go back.
- If Chrome turned the extension off, neither direction can finish. Open
  `chrome://extensions`, turn on **Developer mode** at the top right and the switch on
  **Personal Assistant Joint**, then run the same command again.

Do not reset the installation or edit its records to get past an unfinished update.
Repeating a finished update only verifies the loaded build: it writes nothing and
does not pair or reload.

This updates only the joint extension and its hotel staging files. It does not
copy or replace either incumbent installation, deploy the shared signed helper,
or establish credential access. Signed recovery remains a separate deployment
and authorization step; see the [credential helper guide](../credential-accessor/README.md#deliberate-native-upgrade).

## Scope

IHG, Hilton, Marriott and Expedia; one room and one to three adults. For chain
sources, browse a provider's
site in three levels as a person does (`search` the area, `open` chosen hotels,
`rooms` of chosen hotel + room pairs, with `verify` for the site's deeper rate
read) and read `points` balances, several providers in parallel in one command.
Expedia supports cash hotel searches and supplied booking links through its
service; `open`, `rooms`, `verify` and `points` are unsupported for that source.
There is no booking operation. Hyatt, children and multiroom searches are outside
scope.

## Execution

The CLI validates the request, then settles each source's account the same way for
every command (`settled` in `src/layers/dispatch.ts`): the named profile, else the
one saved profile, else a visitor. Several saved profiles refuse that source and
list them. A chain profile counts as saved only when its Hotels connection exists
(`Sessions.connectedProfiles`). `--profile @visitor` asks for a visitor's read.
Signed-in results and visitor results are saved in separate files, so neither
answers for the other. `open` and `rooms` may take hotel and room names from
either; prices are always read again in the current state. Chain sources run all
provider-specific logic locally: selectors, page rules, parsers, session proof and
sign-in decisions. The extension is only a channel to ordinary Chrome. On an
installation that advertises `browser-primitives.v1`, each provider works through
the generic [browser primitives](../browser-extension/src/primitives/) under its
source lane's grant. An installation without that capability is the incumbent
Hotels 1.0 build. Its providers keep that build's hotel methods, which the harness
reaches through its own copy of the 1.0 contract (`src/connector/compat/`). One
installation never uses both. A fresh session proof
surrounds retrieval: any session signed in to the profile's Chrome state is usable, and no provider member
is named, remembered or compared. Every live chain-source call uses the same
policy: the current session first, then at
most one saved-password attempt on fresh positive signed-out evidence (none after a
[refused login](#after-a-refused-saved-login)), then one bounded owned-tab human
fallback when needed. There is no separate sign-in or session-check command: agents never check
sign-in, and the human fallback reaches them only as the command's request that the user sign in in the
tab it opened.

The original request allows ten minutes for human sign-in. Keep the active
sign-in page in place during verification. If the user closes the sign-in tab
they were shown, that site's sign-in ends at once as a failure: no new sign-in
tab opens, no other login is attempted, and the window is not waited out. The
outcome is `closed-by-person` (`LOGIN_CANCELLED` for now). Tabs the tool closes
itself, and popups or other tabs the site opens and closes, do not count. A
sign-in tab removed before it was ever shown is replaced within the same window.
Once the tool verifies access, it resumes
only the requested operation. Report `LOGIN_TIMEOUT` only when the window expires.
Keep caller aborts, lost connections, access denials, identity mismatches and
cleanup failures distinct. Never retry the whole command automatically.

The shared Personal Assistant extension runs in the user's existing Chrome profile.
On a browser-primitives installation the harness chooses each source's tab
placement (`packages/domain_api/tab-placement.ts`). IHG, Hilton and Marriott
open an inactive tab in an existing normal window. When no normal window
exists, an inactive-tab request also opens in the lane's own window, except a
[hidden read](#hidden-reading). Opening a
tab never focuses a window or selects a user tab. Human sign-in presents the owned
tab once per tab with `tab.present`, which selects that tab and focuses its
window. The wait then follows the tab without taking selection back. An operation keeps a tab
only while proof or pending work needs it. Closing the grant closes the tabs it
owns and reports whether cleanup was confirmed, including on failure or
cancellation. The incumbent installation keeps its own window, selection and IHG
anchor behaviour. The extension cleans up only tabs owned by the current
operation. It does not launch a dedicated
browser profile. A read that ends up signed out says so. Session proof, login
completion and successful price retrieval are separate claims.

### Hidden reading

IHG and Marriott read their pages in tabs that draw while they stay behind the
user's tab ([how the extension does it](../browser-extension/README.md#hidden-hotel-reading)).
`hiddenSources` in `packages/domain_api/tab-placement.ts` lists these sources.
Hilton is not on the list: its ordinary reads already use inactive tabs.

- The first account check and any sign-in use ordinary tabs, and a sign-in that
  needs the person is still shown. The read then opens fresh hidden tabs, takes no
  front turn and never shows a tab. IHG's final account check runs in its hidden tab.
- A site can redirect a hidden tab to a sign-in page at its own address, with the
  debugger still attached. Saved sign-in runs before the read, in an ordinary tab, and
  the extension refuses its own saved-password entry in a hidden tab. Chrome's own
  password manager is outside that and can still fill the page.
- A hidden read needs an open normal Chrome window. It does not open its own.
- If the person presses Cancel on Chrome's debugging bar, the hidden tabs attached
  at that moment stop drawing. The search goes on, and tabs opened later draw again.
  IHG points and Marriott room and hotel pages whose visibility check then finds the
  tab hidden are reported as not read. IHG's room list has no such check: no Cancel
  has been seen to cut it short.
- Each hidden operation writes a `hidden-tabs` step to its request trace. The tabs
  stayed hidden only when `complete` and `cleanup-confirmed` are 1, `requested`,
  `created` and `removed` are equal and above 0, and `front`, `presented`,
  `detached`, `replaced` and `child-front` are 0. `requested: 0` means no hidden tab
  creation succeeded, for example in a sign-in step; a failed one can still have
  opened a tab. A missing step proves nothing.
- To return a source to visible reading, remove it from `hiddenSources`. Do this
  for every source before [going back](#go-back-or-recover-an-unfinished-update) to an
  extension older than 1.0.5.

The [shared accessor](../credential-accessor/README.md) owns Keychain access and
passes credentials to the worker over a private pipe. Keep its signed identity
stable across normal worker updates. Never print credentials, cookies, raw account
identifiers or page captures in ordinary results.

## Harness provider and command boundaries

`src/providers/provider.ts` defines the provider contract: its `LayerReader`
(`src/layers/reader.ts`: `search`, `open`, `rooms`, `points`), each read signing in by itself
through `runWork` (`src/providers/connector-run.ts`);
`providers/index.ts` resolves IHG, Hilton and Marriott. Each provider owns its
session proof, page reads and what each level shows (`providers/<source>/layers.ts`).
There is one path. `providers/index.ts` wires each chain's primitive readers, and
every run opens its operation on the `primitive` method alone
(`providers/connector-run.ts`), so the operation carries its lane's grant
(`operation.primitive`, `operation.primitives()`); an installation without
`browser-primitives.v1` is refused as update-required. Hilton runs
`providers/hilton/primitive-*.ts` and IHG runs `providers/ihg/primitive/`.
Marriott's readers keep their call shapes, and `providers/marriott/primitive-operation.ts`
answers those calls from primitive commands, applying the Marriott page knowledge
locally. The human sign-in wait is
`src/connector/primitive-human.ts`. Each chain's account adapter decides from its own
`dom.read` evidence, and missing or ambiguous evidence keeps the wait pending.
Connection installation lives in `connector-install.ts` and explicit browser
opening in `connector/wake.ts`; they do not prove a session.
`packages/hotel-state/src/` owns the codecs and atomic writes shared with the
credential worker: `bridge.ts` for the provider-neutral connection and
`auth-attempt.ts` for the common sign-in attempt record. `session.ts` supplies
provider and shared `hotels` profile paths and locks; `browser-connection.ts`
supplies the harness error mapping.
See [saved state](../../docs/device-local-state.md#hotel-state-contract).

The common seam lives in `src/layers/`:

- `request.ts` validates a command's flags into one concrete query per stay (the
  query JSON `search` prints and `open`/`rooms` take back), the provider pairing
  (`comparisonTargets` in `src/request.ts`) and the entry lists, and builds every
  printed command line (`commandLine`).
- `dispatch.ts` resolves every name against saved results before any page loads
  (`names.ts`: exact after NFKC and whitespace collapse, case-insensitive; a
  page-given qualifier tells identical names apart), runs one live provider run per
  provider, all providers in parallel and each provider's calls in order, and keeps
  a provider's failure in its own section. A `verify` pair hands the provider the
  saved `rooms` listing of that pair; the provider performs only the deeper read.
- `cache.ts` is the one cache: one private file per provider/profile
  (`.hotel-cache/requests.json`), keyed by the complete normalized request; a saved
  result answers exactly that request for 60 minutes from its oldest observation,
  is written only for complete results after the run's final proof, and is never
  renewed on read. From a partly read `open` or `rooms` list only the complete items
  are saved, keyed by a request naming just them: the original list is then a miss,
  and `Retry:` names only the items not read.
- `render.ts` prints each level for an agent reader, with `Next:` and `Retry:`
  command lines; ordinary JSON omits providers' private records (`ref`).
- `hotel-info.ts` is the internal hotel-information reader that `open` runs on each
  read hotel page's text through the locally signed-in Claude Code CLI, as a
  text-only prompt with no tools, MCP servers or customizations. It is not a command.

Amounts are printed exactly as the page shows them, each with one label
(`complete total verified`, `stay amount verified; additional fees unverified`,
`cash taxes/fees unverified`, `as listed`). `failure-steps.ts` decides which
failure steps leave the process (command output, stderr, diagnostic JSON) and how
they print: only complete steps of their closed grammars.

## Marriott and the extension

Marriott runs locally like the other providers: its results, room and account reads
live in `src/providers/marriott/`, and the extension creates, reads and closes only
the tabs its operation owns. The direct-results page is loaded once
more only for the recognized static-shell condition, and Marriott keeps its 4 s/8 s
gaps between page loads.

Ordinary commands do not collect exploratory DOM snapshots or write rate-page captures. Wire-version
negotiation rejects an outdated extension before the incompatible operation runs.
Flights and hotels share a manifest and background worker. Each uses its own connection and protocol. Building produces checkout-local
artifacts. Follow the
[shared installation guide](../browser-extension/README.md#set-up-on-a-device)
for installation and updates. Use `npm run hotel-connector -- install|upgrade`
to apply the joint package; the
[joint upgrade command](#update-the-joint-installation) keeps the installation's
identity. Hotel commands use the recorded joint installation. Tool runs
never pair the extension. Hilton, IHG and Marriott share the connection for their
[stored profile](../../docs/device-local-state.md#hotel-state-contract).
Renaming the profile leaves the extension in the same directory.

On macOS the first install opens its installation page in Chrome when possible;
otherwise it prints the page to open by hand. Joint upgrade requires automatic
reload and exact loaded-build verification.

Failures retain their stage as a value-free step of a closed grammar. No read retry
repeats a click or password submission.

## Diagnostic files

A failed `search`, `open`, `rooms` or `points` writes a timestamp-prefixed
`*-diagnostic.json` file and prints its location. The directory is the existing
sibling `pa-worktrees/run/debug` or `run/debug` directory when available under the
user's home, otherwise `runs/debug` beside the profile root, created with 0700
permissions; it never uses the OS temporary directory.

## Device state and setup

Saved state belongs in protected device storage; see
[device-local state](../../docs/device-local-state.md). A profile selects saved
credentials and a Chrome state for chain sources, not a provider account. Every
chain state read validates
the neutral connection read-only. Provider transactions lock only their own
profile; native recovery holds the target lock and then the shared `hotels` profile
lock, and no provider is privileged.

For a name change, use `Sessions.renameAlias(source, currentName, newName)`
on each affected chain profile and the shared `hotels` profile. Each call
updates one existing marker under lock. It refuses a missing profile or a
name already in use by another profile. Profile lists and follow-up requests
use the new name. Expedia manages its profile separately.

Nothing detects or moves an installation from an earlier location; a one-time
manual relocation is described in [device-local state](../../docs/device-local-state.md).
Never silently rewrite or choose between conflicting connections.

Each provider owns its session proof. Saved sessions are tried first, one saved
credential attempt second, and bounded human interaction third on every live call.

Hilton hotel searches check membership on the page for the requested stay.
If the session appears anonymous or its metadata is missing, the tool can check
the home or login page once before deciding whether to start sign-in. Points,
hotel details and rates start with the home page.

When a fully loaded Hilton account page lacks the expected SDK and configuration,
the harness can check member identity once per proof in a separate, operation-owned
Hilton search tab without stay details. Only a verified member identity counts.
An inconclusive check cannot trigger a password attempt. Sign-in prompts,
challenges and refusals take precedence. Points still come from the account header.

## Owner credential setup

Only the device owner runs these setup commands; agents do not run them.
They are not in the agent `--help` text or the skill. Each takes
`--source ihg|hilton|marriott --profile NAME` and goes through the
[shared accessor](../credential-accessor/README.md):

- `npm run hotel -- auth status` reports whether a credential is enrolled for that
  source/profile (`--verify-access` also checks that the accessor may read it);
- `npm run hotel -- auth enroll` enrolls or replaces it;
- `npm run hotel -- auth migrate` moves a record still under the previous Keychain
  name and finishes an incomplete migration.

`npm run setup:credentials` installs the shared Keychain support and signed worker
first. None of these signs in; the next command does that by itself.

### After a refused saved login

When the site says the saved login is wrong or the account is locked, the command
writes `.saved-login-hold.json` in the provider's profile directory. No later command sends that password: the
person is asked instead, and without them the read continues signed out. Every live
result says so in `pricing_note`, also after the person signed in, and names the
command that lifts the hold:

```text
npm run hotel -- auth enroll --source <hotel> --profile <name>
```

Nothing else lifts it, not even a sign-in by the person. An unclear answer, a site
error or a site block such as "Access Denied" writes no hold. The file is shared with
[flights](../../docs/flight-accounts.md#after-a-refused-or-unanswered-saved-login).

## Maintained boundaries

- Reject unsupported source, occupancy, currency and payment requests before
  opening tabs or reading credentials.
- Match operation ownership, installation identity and connection at every trust
  boundary; a page displaying an account-like label is not a session proof.
- Never retry a password submission whose effect is unknown. The attempt record
  is written before dispatch and survives every outcome; nothing clears it.
- Respect cancellation and deadlines, including cleanup. A lost browser connection
  does not prove an owned tab closed.
- Never navigate or close unrelated tabs, including stale IDs from an old browser
  session. Visible interaction belongs only to the common policy's bounded human sign-in.
- Preserve source price units and fee inclusion. Unknown mandatory fees cannot
  satisfy a hard final-total budget. List/nightly amounts are not stay totals.
- Preserve actual cancellation text/deadlines; rate names do not establish
  refundability. Each level's coverage line says what was read; "not read" is
  never "no price shown" or unavailable.
- `--max-distance` filters on each provider's own displayed distance. Marriott
  validates its provider distance sort and pagination and defaults to a
  48.28032 km (30 mi) boundary; IHG and Marriott read only the result cards their
  pages render first.

## Validation

Run `npm run check`, `npm run build:browser-extension`, and
`npm run build:credential-worker`. Run the retained hotel, browser-extension,
credential-worker and shared flight regression suites. The unchanged native
accessor has its own component test script. Fixtures must not depend on a previously
built local extension or access real saved credentials.

### Test coverage

The tests in `test/` call one component each with a known input and its expected
output: request and profile-name validation, URL and request building, result, room
and rate parsing on rows captured from or shaped like the live sites, error-step
display, and the sign-in attempt record. Real end-to-end runs exercise the
dispatch, cache, sign-in and page flows.

Real acceptance requires a fresh task agent to search, open hotels and read rooms
and rates through the ordinary interface for supported chain sources, and search
Expedia through the ordinary hotel interface. Separately verify saved-session
reuse and the credential recovery boundary. A disconnected extension, skipped live
test or successful anonymous price read is not authenticated acceptance.
