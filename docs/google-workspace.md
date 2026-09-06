# Gmail and meeting tools

The email capability uses two shared skills:

- `skills/gmail-reading`: search, read, summarize, and extract actions from Gmail.
- `skills/meeting-scheduling`: coordinate times and create requested Google
  Calendar invitations. Google Calendar is the initial assumed provider.

Connected agent tools can supply these operations. For a local integration
usable by both agents, use [Google Workspace CLI](https://github.com/googleworkspace/cli)
(`./bin/gws`). It covers Gmail and Calendar; the repository does not implement its
own OAuth client or mail transport. The CLI is published by googleworkspace
but is not an officially supported Google product.

## Local connection

For ordinary tasks, run the requested `./bin/gws` command directly. The launcher
installs missing CLI dependencies and checks saved credentials. It reuses valid
refresh credentials; access-token expiry alone does not trigger sign-in.
Missing consent starts one login attempt, then the requested command proceeds.

For `GOOGLE_CLIENT_REQUIRED`, guide the user through the Console setup below,
ask for the downloaded Desktop client JSON path, and run
`./bin/google-auth setup /path/to/client.json`. This imports it with owner-only
permissions and starts needed consent. Existing different clients are preserved.
Resume the original task after setup succeeds. The user should not need to know
these commands. Node.js and npm are prerequisites; guide installation if absent.

Keychain and network restrictions need execution permissions, not another login.
API-disabled errors require enabling the named API. Failed operations are never
automatically replayed; reconcile uncertain writes before retrying.

Run commands from the repository root. Install the pinned CLI with:

```bash
npm ci --prefix tools/google-workspace
./bin/gws --version
```

The `bin/gws` launcher uses this isolated installation. The CLI requires a
Google Cloud project and OAuth client. With `gcloud` available, `./bin/gws auth setup`
provides interactive setup; otherwise follow upstream manual OAuth setup to
create a Desktop app client and save it outside this repository.

With the OAuth client configured, request Gmail reading and Calendar reading
plus event creation:

```bash
./bin/google-auth login
```

The user completes Google consent in a browser. Gmail send/modify access is
unnecessary for reading or Calendar invitations; add send access only if email
replies become part of the requested workflow.

Keep OAuth credentials in the CLI's credential store, outside Git. Do not put
tokens, client secrets, or email exports into skill files or agent settings.

After consent, verify the account and calendar with read-only calls:

```bash
./bin/gws gmail users getProfile --params '{"userId":"me"}'
./bin/gws calendar calendarList list --params '{"maxResults":20}'
```

Skill files alone do not establish an authenticated connection. Live reading,
availability checks, and invitations must be verified after setup; a dry-run
does not verify remote access or create an event.

## Persistent authorization on this device

Browser consent is initial setup, not a step to repeat for each agent session.
Both agents use `./bin/gws` with the same OS user and CLI configuration. The CLI
stores encrypted OAuth credentials in `~/.config/gws/credentials.enc` and uses
the OS keyring to protect the encryption key. It reuses the refresh token to
renew short-lived access tokens. Reinstalling the repository's CLI dependencies
does not remove that user-level credential store.

Use these commands without starting a new login:

```bash
./bin/google-auth status
./bin/google-auth check
```

`status` should report `encryption_valid: true` and `has_refresh_token: true`.
`check` ensures setup, then performs read-only Gmail and Calendar calls. It does
not create an event or prove that a future refresh token will never expire.
`status` never starts consent; `check` starts it only if setup requires it.

The process needs network and macOS Keychain access. In a restricted agent
sandbox, `status` can report a decryption failure even on the correct device.
Retry with the required execution permissions before concluding that login is
lost. Do not delete credentials or switch keyring backends to fix that error.
Use the same credential configuration in both agents; environment overrides
for the CLI config directory, token, credentials file, or keyring backend can
select a different credential source.

### Avoid weekly consent

For an External OAuth app in **Testing**, Google expires authorizations and
refresh tokens after seven days when Gmail/Calendar scopes are requested.
For ongoing personal use:

1. In the project's Google Auth Platform **Audience** page, check Publishing
   status. If it is Testing, select **Publish app** to move to **In production**.
2. Review that change: Production allows Google accounts outside the test-user
   list to authorize this OAuth client. It does not give anyone access to your
   mailbox or publish this repository.
3. After switching, run `./bin/google-auth login` once to obtain authorization
   under the new status, then run `./bin/google-auth check`.

Personal-use apps can qualify for Google's verification exception; an
unverified-app notice may remain. See [publishing status and seven-day expiry](https://support.google.com/cloud/answer/15549945)
and [personal-use verification exceptions](https://support.google.com/cloud/answer/13464323).
The CLI cannot determine the Console publishing status from its saved token.

Reauthorization can still be needed after revocation, token expiration,
account security changes, or a requested scope change. Keep credentials local;
a new device requires its own setup. Never commit or copy the encrypted store
into the repo to make it portable.

## Skill discovery

Canonical instructions live in `skills/`. The entire `.agents/skills` directory
for Codex and `.claude/skills` directory for Claude Code are symlinks to
`../skills`. All current and future skills share the same files.
Restart an agent session if newly added skills do not appear.

Sources: [Codex skills](https://learn.chatgpt.com/docs/build-skills),
[Claude Code skills](https://code.claude.com/docs/en/skills),
[Calendar free/busy](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query),
[Calendar event creation](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert).
