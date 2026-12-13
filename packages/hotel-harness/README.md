# Hotel search

Task agents follow the [hotel skill](../../skills/hotel-search/SKILL.md).

Assistant calls use the registered [domain tools](../domain_api/README.md).
The hotel tool maps typed views to this private CLI; it exposes no job,
diagnostic or installation operation. Provider execution and the utility's result
contract remain in this component.
For lifecycle and provider integration work, read the
[operation framework](src/connector/README.md). For Expedia access and recovery,
read the [shared Expedia component](../expedia/README.md).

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

The CLI validates the request and selected profile. Chain sources run the
provider-specific logic locally and drive ordinary Chrome through the extension,
a pass-through. A fresh session proof
surrounds retrieval: any session signed in to the profile's Chrome state is usable, and no provider member
is named, remembered or compared. Every live chain-source call uses the same
policy: the current session first, then at
most one saved-password attempt on fresh positive signed-out evidence, then one bounded owned-tab human
fallback when needed. There is no separate sign-in or session-check command: agents never check
sign-in, and the human fallback reaches them only as the command's request that the user sign in in the
tab it opened.

The original request allows ten minutes for human sign-in. Keep the active
sign-in page in place during verification. A tab disappearing does not establish
that the user cancelled. Checking again or presenting another sign-in tab uses
the time left in the same window. Once the tool verifies access, it resumes
only the requested operation. Report `LOGIN_TIMEOUT` only when the window expires.
Keep caller aborts, lost connections, access denials, identity mismatches and
cleanup failures distinct. Never retry the whole command automatically.

The Hotels extension runs in the user's existing Chrome profile. It creates and
cleans up only tabs owned by the current operation. It does not launch a dedicated
browser profile or silently fall back to public prices. Session proof, login
completion and successful price retrieval are separate claims.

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
Connection installation lives in `connector-install.ts` and explicit browser
opening in `connector/wake.ts`; they do not prove a session.
`packages/hotel-state/src/` owns the codecs and atomic writes shared with the
credential worker: `bridge.ts` for the provider-neutral connection and
`auth-attempt.ts` for the common sign-in attempt record. `session.ts` supplies
provider and shared `hotels` profile paths and locks; `browser-connection.ts`
supplies `browser setup`, the unlocked connection read and harness error mapping.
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
live in `src/providers/marriott/`, and the extension is a pass-through that creates,
pins and closes only operation-owned tabs. The direct-results page is loaded once
more only for the recognized static-shell condition, and Marriott keeps its 4 s/8 s
gaps between page loads.

Ordinary commands do not collect exploratory DOM snapshots or write rate-page captures. Wire-version
negotiation rejects an outdated extension before the incompatible operation runs.
The flight manifest and protocol are independent. Building produces checkout-local
artifacts. `hotel browser setup --profile NAME` is a read-only installation
diagnostic that also records the neutral settings. Installing and
updating is the deliberate `npm run hotel-connector -- install|upgrade` command (flags,
including the signed credential worker, belong to the operator
[browser integration guide](../browser-extension/README.md));
`restore-backup` rolls back. There is one installation per device, and tool runs never pair.
Hilton, IHG and Marriott share the connection for their
[stored profile](../../docs/device-local-state.md#hotel-state-contract).
Changing its public name leaves the unpacked extension at the same absolute path.

On macOS the installer opens its reload and installation pages in Chrome when
possible; otherwise it prints the step to do by hand. Restoring a 1.0 backup
opens its reload page when possible, falls back to asking for a manual reload,
and then verifies the handshake.

Failures retain their stage as a value-free step of a closed grammar. No read retry
repeats a click or password submission.

## Debug logs

`--debug` writes JSONL call and page/path timing records, and a compact view on
stderr. Public search, results, room and rate calls retain params and results:
hotel names, prices, points rates, page text, DOM rows and attributes, public URL
query values, response bodies and HTTP status. Each JSONL record is at most 8 KB
including its newline; oversized records retain metadata and a sanitized JSON
`preview` marked `"truncated":"[truncated]"`.

Credentials, human waits, private/operation/network calls, and routes, endpoints
or SDK operations concerning guests, login, membership, sessions, identity,
accounts, consumers, payments or profiles retain only value-free shapes. Sensitive
DOM authorities/selectors and documents on private routes use the same treatment.
Every record also redacts secret and personal field names, path/value cells,
header and attribute name/value pairs, encoded JSON bodies, card-like numbers,
emails, bearer tokens, JWTs and long hex/base64 values. URLs lose userinfo and
sensitive query/fragment values; private handles use per-run anonymous labels.
Passwords, credential delivery, payment details, cookies, authorization/session
headers and personal account fields are excluded. Points rates remain public;
account points balances are redacted.

`--debug --debug-dir PATH` selects the output directory for `search`, `open`,
`rooms` or `points`. The
default is the existing sibling `pa-worktrees/run/debug` or `run/debug` directory
when available under the user's home, otherwise `runs/debug` beside the profile
root. Logs use 0600 files in a directory created with 0700 permissions; the default
never uses the OS temporary directory. Failures write timestamp-prefixed `*-diagnostic.json` files there and
print its location before the debug-log location. Without `--debug`, the JSONL
log stays off.

If a Hilton request fails and the page supplied an unsupported configuration,
the harness can save one private `hilton-*-configuration.json` file in the
default diagnostic directory even without `--debug`. It records validated
configuration facts and, when available, the failure code and step. It excludes
account data and page contents. This diagnostic does not change sign-in
decisions or the result returned to the assistant.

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

Run `npm run check`, `npm run build:hotel-browser-extension`, and
`npm run build:credential-worker`. Run the retained hotel, browser-extension,
credential-worker and shared flight regression suites. The unchanged native
accessor has its own component test script. Fixtures must not depend on a previously
built local extension or access real saved credentials.

Tests follow request validation, the layered dispatch, cache and names
(`test/fixtures/layers.ts` is a synthetic provider), provider account/state,
provider page reads, injected pages, owned tabs, host/protocol and packaging
boundaries. `test/fixtures/host.ts` supplies private temporary connections and deny-by-default
hosts on the neutral connection; `test/fixtures/connector-operation.ts` adds one
provider profile per source.
Extension page serialization lives in `../browser-extension/test/fixtures/hotel-page.ts`;
page tests remain separate from Node account/state tests. Preserve named auth,
uncertainty, cleanup, fee and price-arithmetic assertions when consolidating tests.

Real acceptance requires a fresh task agent to search, open hotels and read rooms
and rates through the ordinary interface for supported chain sources, and search
Expedia through the ordinary hotel interface. Separately verify saved-session
reuse and the credential recovery boundary. A disconnected extension, skipped live
test or successful anonymous price read is not authenticated acceptance.
