# Saved state on this device

Personal assistants use registered [domain tools](../packages/domain_api/README.md);
the maintenance commands below are not task tools.
For a new device, start with [initial setup](setup.md).

Redacted call traces live under the application directory's `traces/`, in
`<call-id>.json` files keyed by a trusted internal call ID and retained for 24 hours. Browser
and flight run logs use `runs/browser-extension/` and `runs/flight/`. These are
private maintainer evidence, never assistant diagnostic/file-reader endpoints.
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

The agent's OpenAI and Anthropic API keys use separate secure-store records,
independent of native Codex/Claude Code logins and conversation folders. Follow
[API key enrollment](../packages/agent/README.md#api-key-enrollment) to enroll or
check saved status. No API key, native credential store or authenticated browser
profile is copied into a worktree or between devices.

The agent's own storage retains the app-visible conversation, vendor session IDs,
API provider-private continuation state and local tool-effect evidence. Ordinary
native CLIs own their session history and model-provider authentication; the app
uses the saved ID to resume directly, without requiring an exhaustive local
copy of native tool history. Cross-backend reconstruction has separate coverage
checks, including validated app-public sources from completed Claude or Codex
turns and their original clocks. Codex input-transport records describe the app's
completed write and settled thread; they are not vendor receipts or transcripts.
The app does not intercept native HTTP or create native response captures. Older
`agent/turns/native-captures/` files may remain for saved-state compatibility.
Treat them as private conversation data: they can contain instructions, service
results and partial model output. They exclude transport authentication headers
and native credential stores. Local tool records do not establish complete
native model history. See the
[agent storage layout](../packages/agent/README.md#where-the-transcript-is-saved)
and [continuation limits](../packages/agent/README.md#native-runtime-boundaries).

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
under `browser-profiles/.locks/expedia/`. These are shared profile metadata and
locks; Expedia does not use a Chrome session. Google source/profile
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

Hilton, IHG and Marriott share one Hotels extension connection per profile name:
`browser-profiles/hotels/<profile>/.hotel-browser-bridge`. Each provider profile of
that name uses it directly; there are no routes between profiles. Searches verify
the selected provider's own session before and after retrieval. Do not copy browser
or account data between profiles. See the [hotel guide](../packages/hotel-harness/README.md).

## Hotel state contract

The hotel
[component guide](../packages/hotel-harness/README.md) owns execution architecture.
`packages/hotel-state/src/bridge.ts` owns the provider-neutral connection codec,
`auth-attempt.ts` the one provider-neutral sign-in attempt record, and
`private-file.ts` atomic private writes. This is source shared by harness and
credential worker, not a separately installed service. It reuses the browser
install private-file reader and protocol validators; it imports neither harness nor
credential worker.

The harness `src/session.ts` and `src/browser-connection.ts` supply paths, the
neutral setup and public error mappings; credential recovery uses the same codec
with worker errors. Callers own locks; the codecs acquire none.

`browser-profiles/hotels/<profile>/` holds `.harness-profile.json`
(`{version: 1, source: "hotels", profile}`) and `.hotel-browser-bridge/` with
`connection.json` and `hotel.json` (`{version: 2, source: "hotels", profile}`). The
installer creates the connection; `hotel browser setup --profile <profile>` writes
`hotel.json` and the profile marker. Every read checks, without creating or
repairing anything, that the profiles root, `hotels` and `hotels/<profile>` are real
owned directories, the marker names `hotels/<profile>`, and the bridge directory and
its files are private, owned and not symlinks. Provider accounts, sessions, attempt
records and settings stay under `browser-profiles/<source>/<profile>/`. A profile
selects saved credentials and a Chrome state, not a provider account: no account
binding is read or written.

Locks: a hotel transaction takes only its own `.locks/<source>/<profile>.lock`. The
installer and setup take `.locks/hotels/<profile>.lock`; native recovery takes the
target lock, then that shared lock, for the worker's lifetime.

Nothing detects, reads, migrates or moves the earlier Hilton-owned connection
location. Relocating an existing installation is a manual, one-time move of its
`.hotel-browser-bridge` directory into `browser-profiles/hotels/<profile>/`,
followed by one ordinary `browser setup --profile <profile>`, which rewrites the
moved `hotel.json` and creates the neutral profile marker. The connection and its
installation identity are unchanged. Until that setup, the moved metadata is
refused; run it before any connector upgrade, which also validates `hotel.json`.
Chrome records the absolute folder of an unpacked extension. In the same Chrome
profile, keep the existing "Personal Assistant — Hotels" entry installed and use
"Load unpacked" in chrome://extensions on the moved
`.hotel-browser-bridge/extension` folder. Its fixed manifest key must yield the
same extension ID; Chrome updates that existing entry. Removing the extension
clears its local storage. Verify the extension ID, `hotelInstallationIdV1`, pins,
existing connection and settings against their values before the move before
treating relocation as complete. A fresh connector installation is a separate
setup workflow.

Each provider profile directory holds at most one `.hotel-auth-attempt.json`
(`{version: 1, source, profile, attemptId, attemptedAt}`): the time of the last
saved-password attempt, written atomically and flushed before any dispatch. It names
the exact ticket the signed worker may deliver; its timestamp is evidence only and
imposes no hold. A later independently requested call may replace it immediately.
Nothing clears it: not success, a cache hit, `--refresh`, setup, enrollment or a
worker reinstall. A corrupt record is a state error, never treated as absent. The
signed worker only reads it and requires its `attemptId` to equal the dispatched
ticket.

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
