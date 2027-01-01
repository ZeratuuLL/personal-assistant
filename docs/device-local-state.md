# Saved state on this device

Personal assistants use registered [domain tools](../packages/domain_api/README.md);
the maintenance commands below are not task tools.
For a new device, start with [initial setup](setup.md).

Redacted call traces live under the application directory's `traces/`, in
`<call-id>.json` files keyed by a trusted internal call ID and retained for 24 hours.
The value-free request trace uses `runs/trace/<call-id>.jsonl`, with one file per tool
call under the same call ID. Its records name only where the call was
(admission, sign-in, search, read, cleanup, result) in closed fields, slugs and
counts. Records the extension reports, such as lane grants, waits and tab
placements, appear as its own tier. Each record is at most 512 bytes and each call
at most 2,000 records. The folder is 0700 and its files 0600. The dispatcher
removes call files older than seven days whenever it starts a tool call. Maintainers read
the files directly: one JSON record per line, in the order written
(`packages/domain_api/request-trace.ts`, `request_trace.py`).

The trace also records child-tab ancestry. A child tab is one that an open owned tab
of a live grant opened directly. The browser primitives report it without closing
it or deciding anything about it. Each report becomes one `admission/child-tab`
point of the extension tier. The point holds the lane, a random 32-hex per-run
`child` token and a `cause`: `child-created`, `child-removed`, `open-at-grant-end`,
or `open-at-grant-end.handoff` when the opener had been presented to the person.
No Chrome tab ID, URL, opener handle or page content is recorded. Hotel operations
record these reports for the whole grant (`packages/hotel-harness/src/connector/operation.ts`),
and so does every grant a flight lane client opens, under the lane's source
(`packages/credential-worker/src/extension-host.ts`).
A created child is resolved by a record with the same source and token for its
removal or a handoff.

Browser and flight run logs use `runs/browser-extension/` and `runs/flight/`. Hotel
diagnostic files choose their directory as the [hotel guide](../packages/hotel-harness/README.md#diagnostic-files)
describes. While a flight operation waits for a person,
the process that holds its browser port writes `runs/flight-lease/<port>.json`.
The note holds the source, the `human-wait` phase, its start time and the holder's
process ID; the folder is 0700 and the file 0600. Binding the port is the lease
itself: on a lane installation each airline has its own port. Another caller for
the same port retries every second for up to 90 seconds, then fails with
`PROFILE_BUSY`. It fails at once while a live holder's note is present. A note is ignored when its
process has exited or it is older than the three-minute sign-in handoff cap plus two
minutes. The holder removes its own note when the wait ends or the host closes
(`packages/credential-worker/src/extension-host.ts`). The installed signed worker
keeps its earlier build until it is rebuilt: it refuses a held port at once and
writes no note.

A flight or hotel sign-in that did not succeed also writes
[sign-in evidence](#sign-in-evidence).

These are private maintainer evidence, never assistant diagnostic/file-reader endpoints.
Runtime state and logs stay outside checkouts and system temporary directories.
Expedia's protected `runs/expedia/` records contain request metadata, closed
authentication stages and source-to-normalized fidelity counts. Its source data
is compared in memory; see the [Expedia component](../packages/expedia/README.md).

Saved connections belong to the OS user, independently of this repository's
branches and worktrees. Ordinary tools use device storage by default. Repository
setup installs dependencies and builds the tools before preparing/migrating the
Slack connection; that preparation does not start new Slack consent. A busy connection leaves
installation complete with the connection check deferred and a retry instruction.
A real connection conflict still makes setup fail, with the connection unresolved.
On macOS, normal setup also checks an enrolled Maps key and may request native
consent for the current runtime; [Maps setup](route-planning.md#setup) owns that flow.

Agent API keys use separate secure-store records; see
[enrollment](../packages/agent/README.md#api-key-enrollment). Native credentials
and full session/tool history remain vendor-owned. The app privately stores
native visible text/status/SID and owned API typed history/continuation;
see [storage](../packages/agent/README.md#where-the-transcript-is-saved).
No keys or authenticated profiles are copied into worktrees or between devices.

`local-models.json` in the application directory names this Mac's folder of model files for the
[local models](../packages/agent/README.md#local-models) and, for
[chat titles](../packages/agent/README.md#chat-titles), the title model's program and its examples.
The examples hold private chats and are never committed either. Every agent server on the Mac reads
this file, whatever its own storage folder. It belongs to the device and is never committed.

Old inactive browser profiles may remain in a worktree. What matters is that
current tools use the device store and do not silently fall back to those copies.
Archiving retained originals is optional maintenance, separate from verifying
which saved connection a tool actually uses.

On macOS, the application directory is
`~/Library/Application Support/Personal Assistant/`. Slack uses its `slack/`
directory for `config.json`, `tokens.json` and the owner-only `identity.json`
user/workspace binding. The identity binding is written once and is not migrated
or archived with legacy tokens; recovery preserves it. See [Slack setup](slack.md)
for verification and recovery behavior. Browser profiles use `browser-profiles/`, and preserved originals use
`archives/`. Passwords and the Maps API key remain in Keychain. Expedia's configured
contact, verified identity and bearer access use per-profile Keychain records
under `personal-assistant.expedia`, shared by flight and hotel searches. There is
no plaintext credential fallback; see the
[Expedia component](../packages/expedia/README.md). Its alias marker is
`browser-profiles/expedia/<alias>/.harness-profile.json`, with transaction locks
and each profile's last verification-attempt record (`<alias>.attempt`: times
and an outcome only; an attempt's window is four minutes) under `browser-profiles/.locks/expedia/`. These are shared
profile metadata and locks; Expedia does not use a Chrome session. Google source/profile
metadata and private Desktop client configuration use `google-workspace/`;
Google refresh credentials use the OS Keychain under separate profile/generation
entries. The official Google libraries keep access tokens in memory. Earlier
gws files remain untouched and require explicit reauthorization before the new
tools can use that profile; see [Google profiles](google-workspace.md). Notion uses a
`notion/` device directory for salted account/workspace bindings and saved workspace
names/UUIDs, with separate OS secure-store generations for each connection. See
[Notion setup](notion.md); no app-global MCP connection is registered. No
credentials need to be copied into a new worktree. Set up each device separately;
do not copy authenticated browser profiles between devices. Linux/Windows Slack storage
uses XDG/LocalAppData.
Tasks and saved notes use `todo/`: the current `todos.json`, the previous snapshot
`todos.json.bak` and a lock. A test server whose `PA_AGENT_HOME` names another folder
than the usual `agent/` keeps a separate list there. See [todo recovery](../packages/todo/README.md#storage-and-recovery).
Device stores beneath the user's home are allowed when home itself manages
dotfiles with Git; storage inside a nested project checkout is still rejected,
including paths that resolve there through a symlink.

Operators can inspect locations without reading secrets:

```bash
./bin/device-state status
./bin/slack status
```

`device-state status` is read-only. Ordinary Slack commands prepare their store
before use: if only an old checkout-local login exists, they migrate it under
shared locks. `slack status` can therefore perform that one-time migration but
does not contact Slack or print credentials. Saved setup is distinct from live
access; `./bin/slack ensure` verifies the provider connection.

Both status commands report `legacy_discovery`. If Git is missing or its metadata
cannot identify the primary checkout, discovery is incomplete. Existing device
connections, configuration and status still work, with a warning. Automatic new
consent is withheld while discovery remains incomplete. Use `migrate-slack --from`
to check known old state, repair Git discovery, or deliberately use `slack login`
when a new sign-in is intended.
A linked worktree whose separate Git metadata never recorded its primary location
is one such case; no arbitrary device directories are searched.

For an unrelated old clone or deliberate maintenance:

```bash
./bin/device-state migrate-slack --from /absolute/old/checkout
./bin/device-state archive-legacy
```

The first command reuses existing Slack consent and keeps verified original files
in a private external archive. A shared device lock prevents simultaneous token
refreshes. Busy calls return immediately, including while another operation waits
for consent (up to 10 minutes); let that operation finish before retrying. A
`LOGIN_TIMEOUT` follows the [Slack recovery workflow](../skills/slack/SKILL.md#connection-and-tools).
Different saved connections cause an explicit conflict, including two
different tokens for the same app. Preserve both and resolve the intended account;
never choose by timestamp or reset authentication to get past the error.

The first migration also archives legacy argument/request files. Such old extras
may have ordinary file permissions, but their archived copies are owner-only.
After migration, ordinary Slack calls leave new or changed extras alone; explicit
`migrate-slack` archives them in additional private directories while preserving
the original credential archive and receipt. Changed credential files still
require resolving the reported conflict. Files changed during extra-file archival
are preserved and reported for retry.

The second command relocates stopped old browser profiles, preserved profile
backups, cleanup backups and old raw flight captures from this checkout and its
main checkout. It never imports them over live device profiles. `--from` can select
an additional old checkout explicitly. If implicit discovery is incomplete,
archival requires `--from` to establish its bounded scope. Busy/unresolved browser locks stop the
operation; let the owning browser/tool finish and retry. Rebuildable Playwright
downloads retained inside an old cleanup backup stay in place; they contain the
browser installation, not its saved profiles. Stable old lock files
and nonsecret migration notices can remain in the repository; authenticated state
and private archives do not. A failed run may have completed earlier items; retry
is safe, and each external archive contains a movement manifest. A resumed run
can create another archive for the remaining items.

Directories/files holding Slack state and archives are owner-only. Slack retains
its existing JSON token format; this location change does not introduce a new
credential backend. Private command argument files used by direct clients belong
in the device directory. Registered task calls use typed arguments instead of model-created argument
files.
Build outputs and dependencies remain
rebuildable checkout-local files.

Use updated code after promotion. Old code will no longer find its checkout-local
Slack settings. Do not create a second login there. Archives preserve original
bytes but cannot make an old refresh token valid after provider rotation.

The Personal Assistant extension (the joint installation) records this Mac's
installation in `browser-bridge-joint/`. Hilton, IHG and Marriott profiles with
the same storage key share one hotel connection at
`browser-profiles/hotels/<storage-key>/.hotel-browser-bridge-joint/`. Renaming the
profile leaves the connection in place. Searches verify
the selected provider's own session before and after retrieval. Do not copy browser
or account data between profiles. See the [hotel guide](../packages/hotel-harness/README.md).

The public pairing pin is namespaced under
`hotel-credential-worker/joint/<installation-id>/`. The hosts (`bin/pa-tools`,
`bin/agent serve`) read `browser-bridge-joint/connection.json` when they start,
keeping only its public extension ID (`packages/domain_api/browser_installation.py`),
and pass it privately to the tools they run. It is never an environment override
or a task-supplied field. With no record, a host starts and refuses only its
browser calls, pointing to [device setup](setup.md). An unreadable record, one
without a valid ID, or a `joint-bootstrap.json` without a connection also lets the
host start but refuses its browser calls; changed joint state refuses the call
too. Hotel account aliases, credential keys and sign-in attempt records keep
their original source/profile keys. Result caches live under an extension-ID
namespace (`.flight-cache/joint/<id>/`, `.hotel-cache/joint/<id>/`). No browser
sessions or credentials are copied.

The older flight and hotel extensions have been removed from the repository.
Their saved state stays on disk, unused, and nothing deletes, moves or migrates
it: old extension directories, device journals, backups, attachment snapshots and
restoration records; `browser-bridge/` contents other than `connection.json`; old
`.hotel-browser-bridge/` folders; old flight and hotel cache namespaces; old
worker pairing and hotel connector settings; `.data/browser-profiles`. Their
Chrome entries stay installed until the person removes them. The joint
installation still reads a few of these, read-only: `browser-bridge/connection.json`
and a profile's `.extension-account-binding.json` to seed an account
association, old hotel connection folders so that their ports are not reused,
the `hotel-credential-worker/` parent folder, and Alaska's managed-browser
identity.

## Password extension

The [password extension](../packages/password-extension/README.md) keeps its files in
`password-extension/` under the application directory. The folder is 0700 and its
files 0600. Only `bin/password-extension` writes them.

- `installation.json`: the token both sides prove they know, one port per site, the
  extension's public key and ID, and which pairing is in use. It holds no private key
  and no password.
- `sites.json`: the sites that are on. No file means none, so deleting it turns every
  site off. While it cannot be read, every site counts as on: at worst a person signs
  in by hand, and no password goes the other way unnoticed.
- `extension/`: the folder Chrome loads. `install` rewrites it. During pairing it also
  holds `pairing.json`, by which the loaded extension proves itself to the installer.
  Its values are good for that one pairing, and it is deleted afterwards.

The signed worker keeps its half of the pairing in
`hotel-credential-worker/password/<installation-id>/`, apart from the Personal
Assistant extension's. The password extension keeps its half in Chrome's storage for
that extension; removing the extension in Chrome deletes it.

## Sign-in evidence

A flight or hotel sign-in that did not succeed writes
`runs/trace/<call-id>.sign-in.jsonl`, under the call ID of its request trace.
Unlike the trace, it holds page text, so a person can read why the sign-in failed.
Each line is one page: the time, source, step and reason, the page's alerts,
headings and button labels, its address, the HTTP status when known, facts about
a form the tool could not read, and the sign-in steps since the line before. A
sign-in that succeeded in the end can leave lines too.

- Limits: 16 KB per line and 60 lines per process. A longer line first loses its
  oldest steps, then buttons, form facts and headings; the first alert goes last.
  The file is 0600.
- Retention: seven days, removed together with the trace.
- Never collected: field values, cookies, headers or a whole page's text.
- Redacted: email addresses, masked values, `name=value` pairs, long tokens,
  mixed-case words except the ordinary words inside them, names after a greeting or
  a label such as "account holder:", values after a label such as "code is", and
  capitalized words that are not ordinary sign-in words. Every number goes, except
  one that explains a limit ("15 minutes") and a short error code.
- The address keeps only the path parts and query names that are ordinary sign-in
  address words. Query values and the fragment go.
- Can remain: a name, or a code of letters only, written in lower case outside a
  greeting or label, and a name that is itself an ordinary word. Treat the file as
  private and never paste it into a chat.

`packages/domain_api/sign-in-evidence.ts` is its only writer and states the exact
rules.

## Front-tab turns

Chrome draws only the selected tab of a window, and all sources share one window.
A source that must show its tab takes a turn: Delta's results page (only when fare
cells the search asked for stay empty), Delta's sign-in page while the saved
password is submitted, any sign-in that needs the person, and a hotel source
switched back to visible reading. IHG and Marriott read in
[hidden tabs](../packages/hotel-harness/README.md#hidden-reading) and take no
reading turn. All other work stays parallel. The rules and timings live in
`packages/domain_api/front-turn.ts`:

- An ordinary turn waits up to 18 seconds and holds the front for up to 20 seconds.
  Without a turn, the source reads its hidden tab and reports partial coverage.
- A sign-in gets the next turn and keeps the front for up to 60 seconds. After
  that, other sources may briefly cover it while the person finishes. The person
  has two minutes from when the tab is shown, and at most three minutes from the
  handoff. Closing the tab ends the wait, and the search continues signed out.
- A source already waiting gets the front before one that asks later, including
  a source that gives the front back and asks again at once. A sign-in still goes
  first. With three or more sources, only the first waiter keeps its place.
- The locks are four permanent files in `runs/.locks/chrome/`. They hold no account
  or page data and are released when their process exits.

## Hotel state contract

The hotel
[component guide](../packages/hotel-harness/README.md) owns execution architecture.
`packages/hotel-state/src/bridge.ts` owns the provider-neutral connection codec,
`auth-attempt.ts` the one provider-neutral sign-in attempt record, and
`private-file.ts` atomic private writes. This is source shared by harness and
credential worker, not a separately installed service. It reuses the browser
install private-file reader and protocol validators; it imports neither harness nor
credential worker.

The harness `src/session.ts` and `src/browser-connection.ts` supply paths and
public error mappings; credential recovery uses the same codec
with worker errors. Callers own locks; the codecs acquire none.

The `profile` field in each chain and shared Hotels marker is the stable storage
key used in paths, locks, cache keys and credential lookups. The optional
`canonicalAlias` field gives the name used to select and display the profile.
Without it, the profile name is the storage key. The original key still selects
the same profile after a rename, so existing directories, saved sessions and
Keychain items remain usable. Within a source, an alias and a storage key must
never resolve the same name to different profiles.

`browser-profiles/hotels/<profile>/` holds `.harness-profile.json`
(`{version: 1, source: "hotels", profile}` with an optional `canonicalAlias`)
and `.hotel-browser-bridge-joint/` with
`connection.json` and `hotel.json` (`{version: 2, source: "hotels", profile}`). The
joint installer creates the connection and writes `hotel.json`. Every read checks, without creating or
repairing anything, that the profiles root, `hotels` and `hotels/<profile>` are real
owned directories, the marker names `hotels/<profile>`, and the bridge directory and
its files are private, owned and not symlinks. Provider accounts, sessions, attempt
records and settings stay under `browser-profiles/<source>/<profile>/`. A profile
selects saved credentials and a Chrome state, not a provider account: no account
binding is read or written.

Locks: a hotel transaction takes only its own `.locks/<source>/<profile>.lock`. The
installer takes `.locks/hotels/<profile>.lock`; native recovery takes the
target lock, then that shared lock, for the worker's lifetime.

The extension loads from the device browser installation folder.
The hotel bridge retains its private connection record and staging files.
Never load its staging directory as a second Chrome extension. Each transport
keeps its own port and token. Chrome stores pairing data by extension ID, so
switching IDs requires a new pairing.

Each provider profile directory holds at most one `.hotel-auth-attempt.json`
(`{version: 1, source, profile, attemptId, attemptedAt}`): the time of the last
saved-password attempt, written atomically and flushed before any dispatch. It names
the exact ticket the signed worker may deliver; its timestamp is evidence only and
imposes no hold. A later independently requested call may replace it immediately.
Nothing clears it: not success, a cache hit, `--refresh`, setup, enrollment or a
worker reinstall. A corrupt record is a state error, never treated as absent. The
signed worker only reads it and requires its `attemptId` to equal the dispatched
ticket.

An airline or hotel profile directory may hold `.saved-login-hold.json`
(`{version: 1, state, at}`, 0600). While it is there, the saved password is not
sent. `state` is `rejected` when the site refused the login or said the account is
locked; airlines also use `unclear` when the answer is unknown. It holds no login, account or page text. The
[flight account guide](flight-accounts.md#after-a-refused-or-unanswered-saved-login)
says what clears each state.

Each provider profile directory may hold `.hotel-cache/requests.json` (0600, written
by temp file and rename): the `search`, `open` and `rooms` results of the last 60
minutes, keyed by the complete request, including the providers' private records
(property codes, page links) that the next level uses. Entries older than 60 minutes
are dropped on the next write; `points` is never saved.

Retired files are left in place and inert: Hilton `.hotel-cache/hilton-native/`,
Hilton `account.json` and
`recovery-suppression.json`, IHG `.ihg-ordinary-account.json` and
`.ihg-recovery-suppression.json`, Marriott `.marriott-account-binding.json`,
`.marriott-recovery-suppression.json` and `.marriott-bootstrap-suppression.json`
(including a binding set aside elsewhere). Current commands never read, import or
rewrite those retired files, and no binding is restored. Routine code builds neither rebuild nor re-sign the
native credential accessor.
