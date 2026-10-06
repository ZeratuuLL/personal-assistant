# Saved state on this device

Saved connections belong to the OS user, independently of this repository's
branches and worktrees. Ordinary tools use device storage by default. Repository
setup installs dependencies and builds the tools before preparing/migrating the
Slack connection; it does not start new consent. A busy connection leaves
installation complete with the connection check deferred and a retry instruction.
A real connection conflict still makes setup fail, with the connection unresolved.

Old inactive browser profiles may remain in a worktree. What matters is that
current tools use the device store and do not silently fall back to those copies.
Archiving retained originals is optional maintenance, separate from verifying
which saved connection a tool actually uses.

On macOS, the application directory is
`~/Library/Application Support/Personal Assistant/`. Slack uses its `slack/`
directory, browser profiles use `browser-profiles/`, and preserved originals use
`archives/`. Passwords and the Maps API key remain in Keychain. Google source/profile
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

The agent can inspect locations without reading secrets:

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
for consent (up to five minutes); let that operation finish before retrying.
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
credential backend. Private command argument files belong in the device directory
or a private OS temporary directory. Build outputs and dependencies remain
rebuildable checkout-local files.

Use updated code after promotion. Old code will no longer find its checkout-local
Slack settings. Do not create a second login there. Archives preserve original
bytes but cannot make an old refresh token valid after provider rotation.

Marriott public-price aliases keep an owner-only `.marriott-public-route.json` under
`browser-profiles/marriott/PROFILE`. Normal `hotel browser setup --source marriott
--profile PROFILE --transport-source hilton --transport-profile INSTALLED_PROFILE`
selects an existing installation. The version1 route contains only validated
source/profile aliases, not credentials or an account binding. Searches validate
transport settings/connection directly and hold the transport profile lock, so
multiple aliases serialize. Public Marriott searches read no Hilton account binding,
copy no account data, perform no credential recovery and create no price cache.
