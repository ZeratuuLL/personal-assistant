# Saved state on this device

Saved connections belong to the OS user, independently of this repository's
branches and worktrees. Ordinary tools use device storage by default. Repository
setup also prepares/migrates the Slack connection; it does not start new consent.
An unresolved connection conflict stops setup explicitly. It never reports the
saved connection ready while silently selecting another login.

Old inactive browser profiles may remain in a worktree. What matters is that
current tools use the device store and do not silently fall back to those copies.
Archiving retained originals is optional maintenance, separate from verifying
which saved connection a tool actually uses.

On macOS, the application directory is
`~/Library/Application Support/Personal Assistant/`. Slack uses its `slack/`
directory, browser profiles use `browser-profiles/`, and preserved originals use
`archives/`. Passwords and the Maps API key remain in Keychain. Google Workspace
keeps its existing provider-managed `~/.config/gws` store. No credentials need to
be copied into a new worktree. Linux/Windows Slack storage uses XDG/LocalAppData.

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

For an unrelated old clone or deliberate maintenance:

```bash
./bin/device-state migrate-slack --from /absolute/old/checkout
./bin/device-state archive-legacy
```

The first command reuses existing Slack consent and keeps verified original files
in a private external archive. A shared device lock prevents simultaneous token
refreshes. Different saved connections cause an explicit conflict, including two
different tokens for the same app. Preserve both and resolve the intended account;
never choose by timestamp or reset authentication to get past the error.

The second command relocates stopped old browser profiles, preserved profile
backups, cleanup backups and old raw flight captures from this checkout and its
main checkout. It never imports them over live device profiles. `--from` can select
an additional old checkout explicitly. Busy/unresolved browser locks stop the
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

Implementation and acceptance contract: [D2 plan/spec](plans/device-local-state.md).
