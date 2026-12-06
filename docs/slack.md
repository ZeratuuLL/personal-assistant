# Connecting Slack

Audience: operators setting up or maintaining the saved Slack connection.
Personal-assistant tasks use the registered [domain tools](../packages/domain_api/README.md);
the commands below are for operator setup and maintenance.

The shared CLI uses Slack's official hosted MCP server. Its endpoint and scopes
are declared in `packages/slack/dependency.json`; Python dependencies are locked
in `uv.lock`. All harnesses and checkouts use the same device-local connection.

## Setup

1. Run `./bin/slack ensure`. If app settings are missing, help the user select
   an existing approved Slack app or create an internal app at
   https://api.slack.com/apps using **Create New App → From a manifest**.
   Generate its manifest with `./bin/slack manifest`.
2. Find **Client ID** under the app's **Basic Information**, then run
   `./bin/slack configure --client-id CLIENT_ID`. A client secret is not needed
   for this PKCE flow. The user's app identity stays in private device storage.
   For an existing app, open **App Manifest**, set `settings.is_mcp_enabled` to
   `true`, and save while preserving other settings. Successful OAuth alone does
   not enable MCP access; a disabled app can return HTTP 400 after sign-in.
3. In **OAuth & Permissions**, enable PKCE and save the exact Redirect URL printed
   by configure. The default is `http://127.0.0.1:3119/callback/slack`.
   For an existing registered callback, pass `--redirect-uri URL` to configure.
   The callback remains fixed across login attempts and harnesses.
4. Run `./bin/slack ensure`. Have the user follow the printed sign-in link and
   choose the intended workspace. Do not open the callback URL directly. A
   redirect mismatch means the app's saved URL must match exactly, including
   port and path. Obtain workspace admin approval when Slack requires it.
5. The helper verifies MCP tool discovery. Verify specific content access during
   the user's task; discovery alone does not prove access to a private thread or
   canvas. Setup never sends test messages or edits canvases.

Slack supports internal and Marketplace-published apps for MCP; an arbitrary
unlisted distributed app is not eligible. A different user connects their own
eligible app and workspace. Setup cannot automate provider consent or approval.

## Saved connection

The owner-only `identity.json` beside `tokens.json` binds the saved Slack user
and workspace. An established binding is verified before task content is read
or written, including after refresh. Recovery stages replacement tokens and
checks that identity before promotion. A mismatch does not authorize switching
accounts. The identity file is written once and is not imported or archived by
legacy-token migration. A migration pause also blocks recovery consent.

Ordinary task calls own eligible recovery. For an operator's no-login live check,
use `./bin/slack tools --no-login`; local `status` alone does not verify access.

On macOS the default directory is
`~/Library/Application Support/Personal Assistant/slack/`. Its `config.json`
contains the client ID and callback; `tokens.json` contains tokens and their
absolute expiry. These retain the existing unencrypted JSON format, with
owner-only files (0600) and directories (0700), outside every Git checkout.
Linux uses the XDG data directory; Windows uses LocalAppData. No agent-global
OAuth configuration or new Keychain item is needed. Never commit, log, or put
tokens in chat. All clones/worktrees on this OS account reuse the device store;
a different device/user completes its own setup and consent.

Normal commands and repository setup automatically promote an old connection
from this checkout or its main checkout. Verified originals and private argument
files are retained in an external archive before removing checkout-local copies.
The old lock file remains in place. Use the updated tool after migration; an old
checkout's code does not understand the new storage path. Conflicting saved
connections stop explicitly, including different tokens for the same app. Do not
copy whichever token looks newest or trigger new consent to bypass the conflict.
For an unrelated old clone, run
`./bin/device-state migrate-slack --from /absolute/old/checkout`.

`status` reports local setup without network calls or token output. `ensure`
verifies access and starts consent only when necessary. `login` explicitly requests
fresh consent. Tokens are refreshed when supported; provider expiry or revocation
can still require consent. A shared device lock prevents concurrent token refreshes;
retry a busy connection after the other operation finishes.

Human consent has a 10-minute window from the first prompt. For `LOGIN_TIMEOUT`,
follow the [Slack skill](../skills/slack/SKILL.md#connection-and-tools); do not start another
attempt automatically.

## Operator calls and legacy bridge

The canonical skill uses the registered task tools. For deliberate maintenance,
the direct CLI can inspect provider schemas and accept JSON on standard input;
replace `TOOL` and the example fields with the current provider schema:

```text
./bin/slack status
./bin/slack ensure
./bin/slack tools
./bin/slack call TOOL --arguments-file -
```

```json
{"FIELD":"VALUE"}
```

For deliberate compatibility setup in an MCP-capable harness, configure a
**local stdio** server whose command is the
absolute path to this checkout's `bin/slack` and whose arguments are `["serve"]`.
The launcher resolves its own repository, so its working directory is irrelevant.
The adapter contains no app ID or token and does not perform OAuth itself. Run
`ensure` before starting the legacy bridge when consent is needed.
Do not configure the hosted Slack URL directly in an agent.

The old `bin/slack-setup` name forwards to `bin/slack`; agent-specific flags have
been removed. Existing native agent registrations are not consumed or overwritten
by this tool. Remove an obsolete registration separately after checking its identity.

Update app user scopes from `./bin/slack manifest` and run `login` when expanding
permissions. Writes require an actual user-requested operation. On a timeout,
check the destination before retrying; the client does not replay content operations.

Maintainer checks:

```bash
uv run python -m unittest discover -s packages/slack -p 'test_*.py'
```

Sources: [Slack MCP](https://docs.slack.dev/ai/slack-mcp-server/),
[Slack PKCE](https://docs.slack.dev/authentication/using-pkce/),
[manifest fields](https://docs.slack.dev/reference/app-manifest/).
