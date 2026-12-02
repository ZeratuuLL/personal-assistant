# Notion

Audience: assistants and developers connecting and using saved Notion profiles.
For assistant operations, submit these command inputs through
[`run_cli`](../packages/run_cli/README.md#assistant-use), with tool arguments as a
JSON `payload`.

Notion is a skill plus an on-demand command, not a persistent MCP registration.
Only the skill's name/description participates in normal skill discovery. Its CLI
connects to Notion's official hosted MCP for the current request and closes after
it finishes. `tools` gives a compact list; `tools --tool NAME` gives just one
schema. Nothing changes global Codex/Claude MCP settings or the existing app plugin.

## Connect an account and its workspaces

The repository dependencies include the locked Python MCP SDK and secure-store
support. Run the normal repository setup if dependencies are missing. From the
repository root:

```bash
bin/run_cli ./bin/notion profile list --source notion
bin/run_cli ./bin/notion profile status --source notion --profile NAME
bin/run_cli ./bin/notion auth login --source notion --profile NAME \
  --workspace personal --email YOUR_NOTION_EMAIL --workspace-id YOUR_WORKSPACE_UUID
bin/run_cli ./bin/notion workspace list --source notion --profile NAME
bin/run_cli ./bin/notion auth check --source notion --profile NAME --workspace personal
```

Login opens an official Notion consent page. Choose the expected account and
workspace and authorize Personal Assistant Notion. The email and workspace ID
must match the provider's verified self response. A workspace ID is the workspace's
UUID, **not a page ID**; an existing trusted Notion connection's self response can
provide it. Ask for the missing identity if it isn't established; don't guess.
Consent waits last 10 minutes from the first prompt. If opening a browser fails,
open the printed sign-in link while the command is running. Never paste tokens into chat.

The profile identifies an account. To add another workspace for the same account:

```bash
bin/run_cli ./bin/notion auth login --source notion --profile NAME \
  --workspace work --email YOUR_NOTION_EMAIL --workspace-id OTHER_WORKSPACE_UUID
bin/run_cli ./bin/notion tools --source notion --profile NAME --workspace work
```

Each workspace alias binds to one workspace UUID and its verified human identity;
re-login must match. Account email must match across the profile's connections.
Use another profile for another account. Workspace aliases use 1–32 lowercase
letters, digits, underscores or hyphens. Duplicate UUID aliases are rejected.

`workspace list` shows **saved connections**, not every workspace membership.
Notion's documented MCP tools expose the connected workspace through `fetch self`;
they do not provide account-wide workspace discovery. Each additional workspace
needs separate initial consent. Teamspaces returned by `get-teams` are subdivisions
within a workspace, not additional workspaces.

Network commands accept `--workspace ALIAS`. Omission selects the sole saved
connection; multiple connections return `WORKSPACE_REQUIRED` with aliases before
reading credentials or connecting. An unknown alias returns `WORKSPACE_NOT_FOUND`;
it cannot silently choose another workspace. There is no global active workspace.
New-profile login without an alias creates `default`; old single-workspace profiles
also appear as `default`. Existing commands that omit the selector still work while
there is only one connection. Saved names are labels; identity is checked live.

Ordinary operations reuse saved
credentials and refresh silently when possible. If an established profile's
credentials are missing, rejected or expired and refresh cannot renew them, the
same tool call opens browser consent once. After you authorize the same account
and workspace, it verifies identity and continues the requested operation.

A first-ever unbound profile still needs the initial setup above so the tool knows
which identity to verify. `--no-login` on `tools`, `call` or `auth check` disables
interactive recovery when running unattended; it returns `LOGIN_REQUIRED` instead.
Local profile list/status and workspace list never open a browser, contact Notion or read Keychain,
and does not prove live access. Ordinary permission/network/rate-limit failures do
not trigger a fresh login. For `LOGIN_TIMEOUT`, follow the
[Notion connection workflow](../skills/notion/SKILL.md#connection-problems).

## Use the tools

```text
bin/run_cli ./bin/notion tools --source notion --profile NAME --workspace default
bin/run_cli ./bin/notion tools --source notion --profile NAME --workspace default --tool notion-search
bin/run_cli ./bin/notion call --source notion --profile NAME notion-search \
  --workspace default --intent read --arguments-file -
```

```json
{"query":"project notes"}
```

Inspect the current schema before constructing arguments; names and supported
fields come from Notion. Replace `default` with an alias returned by workspace list.
`--intent` must match the tool's discovered classification.
Use `--intent write` for an authorized edit/create/comment. Assistant calls supply
the object as `payload`; no argument file is created by the assistant. Existing
direct CLI clients can also use `--arguments-file PATH` with an owned regular
file and 0600 permissions. `--json` is available on every leaf command. Provider
errors have a nonzero utility `exit_code` and retain their returned content;
failures are not empty results.

Available scope: search/fetch pages and databases/data sources, create/update pages,
comments and replies, database/data-source creation/update/query, views, user/team
reads. No uploads, admin/sharing operations, deletion, move/duplicate, custom agents,
or Notion Skill execution. Workspace plans and permissions can further restrict
tools. The [skill](../skills/notion/SKILL.md) covers editing and comment workflows.

## Storage and recovery

Nonsecret binding metadata lives in the device Personal Assistant `notion/`
directory, independent of checkouts; on macOS that is under
`~/Library/Application Support/Personal Assistant/`. OAuth credentials use native
secure OS storage with per-profile generations and no plaintext fallback. The
profile stores salted account-email and per-workspace identity digests, workspace
UUIDs/names and separate selected/pending credential references. No app-global
OAuth store is imported.

Legacy single-workspace metadata upgrades atomically after a successful identity
check, preserving credentials and any refreshed token. Local listing alone does
not perform migration and reports its name/UUID as unknown until verified. Adding
a workspace to legacy metadata internally verifies/upgrades the existing connection
first. An expired legacy connection may need its own consent before the new workspace
consent. Both share the command's non-renewing human-login window. If enrollment
then fails, the valid upgrade and existing connection remain. A completed upgrade
is reused when the user is available to repeat a timed-out login command.
Older v1-only clients reject upgraded state;
do not manually downgrade or delete it.

Concurrent calls for the same profile return `BUSY`; different profiles can run
independently. Unlock the OS credential store if access is denied or times out.
Pending refreshed credentials are retained across a later identity-read failure
and must be reverified before any content operation. Unselected generations are
retained for recovery; this version does not provide destructive credential cleanup.

`ACCOUNT_MISMATCH` means reauthorize the correct account/workspace, not reset the
binding. `IDENTITY_UNAVAILABLE` means the provider did not supply the required human
identity contract. Neither permits bot fallback or content access. `RATE_LIMITED`
means wait; `ACCESS_DENIED` can mean workspace/admin restrictions, not expired login.
`WRITE_OUTCOME_UNKNOWN` means inspect the destination before retrying: a timeout
may happen after a write succeeded. Automatic login happens only during preflight,
before requested content dispatch. No automatic content-tool retries are made, even
if authentication fails during that operation or cleanup.

The SDK may buffer a response before the client checks its 8 MiB result limit;
this limit is a post-parse limit, not a streaming memory guarantee. Requests have
bounded discovery and arguments. The command deadline is 420 seconds (120 with
`--no-login`); the first consent prompt adds one 600-second allowance. All consent
prompts in that command share the 10-minute window from the first prompt. The
consent connection's read timeout allows that window in full. Provider async work
may continue after the command ends; consult its returned task ID/status without
resubmitting.
