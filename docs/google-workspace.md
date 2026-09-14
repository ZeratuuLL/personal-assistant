# Gmail and Google Calendar with source/profile selection

Google uses the same source/profile alias concept as airlines and hotels:
`--source google --profile NAME`. An alias is bound to one verified primary Google
account. The same alias may be used for several sources, but each source needs its
own verified binding. Nothing defaults to whichever browser account is signed in.

Run `./bin/google` from the repository root. Python/uv provide the typed tool;
the pinned [Google Workspace CLI](https://github.com/googleworkspace/cli) 0.22.5
continues to own browser consent and encrypted OAuth credentials. The CLI is not
an officially supported Google product. The internal adapter uses the official
Gmail/Calendar APIs and conditional Calendar writes. No mail is modified by the
typed commands. No event deletion or typed creation is added by this feature.

## Profile setup

```bash
./bin/google profile list --source google
./bin/google profile adopt --source google --profile NAME --account primary@example.com
./bin/google profile setup --source google --profile NAME --account primary@example.com
./bin/google auth status --source google --profile NAME
./bin/google auth check --source google --profile NAME
./bin/google auth login --source google --profile NAME
```

Choose the user's alias and actual primary Google email. `adopt` explicitly reuses
the existing `~/.config/gws` connection in place after account and grant verification;
only one alias may own that legacy store. It never copies or moves its credentials.
If legacy consent is revoked, `setup` can reuse its Desktop OAuth client while
establishing separate consent for the specified profile.

`setup` reserves the expected account identity and reuses an established matching
generation for that alias or starts one bounded consent attempt. A pending setup
is not an authenticated account. New consent is verified in a candidate directory
before an atomic metadata update selects it. Wrong-account or failed consent
leaves the active generation intact. Reauthorizing an adopted profile promotes a
new isolated generation without replacing the original legacy connection.

`status`/`profile list` report saved setup without starting consent; `check` verifies
live account and required grants. Ordinary reads reuse consent and return a concise
login-required error when human action is needed. Access-token expiry alone does
not trigger login. Never delete credentials or change the keyring backend to fix
sandbox/Keychain/network errors.

For a new Desktop client configuration:

1. Open [Google Auth Platform clients](https://console.cloud.google.com/auth/clients)
   and select/create the intended Cloud project.
2. Enable Gmail API and Google Calendar API, configure OAuth Branding/Audience,
   and add the account as a test user if the app is in Testing.
3. Create a **Desktop app** OAuth client and download its JSON outside Git.
4. The agent runs `./bin/google profile setup --source google --profile NAME
   --account primary@example.com --client-json /absolute/path/client.json`.
   The user chooses the intended account and approves consent in the browser.

The requested grants are Gmail readonly, Calendar readonly, and Calendar events.
Adoption/setup verify actual grants (or documented broader equivalents), not just
an email match. Missing grants return `SCOPE_REQUIRED`. Gmail-disabled accounts,
disabled APIs and denied calendar access are reported explicitly.

Google can expire refresh tokens for external OAuth apps in Testing after seven
days for these scopes. For continued personal use, review the project's Audience
publishing status and Google's [testing/production guidance](https://support.google.com/cloud/answer/15549945).
Production permits accounts beyond the test-user list to authorize the client;
it does not publish mailbox data. Publishing is a deliberate Console decision,
not something this tool changes. After an authorized status change, reauthorize
the selected profile. See [verification exceptions](https://support.google.com/cloud/answer/13464323).

## Gmail

```bash
./bin/google gmail search --source google --profile NAME \
  --after 2026-09-01 --before 2026-09-15 --timezone America/Los_Angeles \
  --keyword 'reservation' --from sender@example.com --to recipient@example.com
./bin/google gmail search --source google --profile NAME --label INBOX --label UNREAD
./bin/google gmail read --source google --profile NAME --message MESSAGE_ID
./bin/google gmail thread --source google --profile NAME --thread THREAD_ID
```

Filters combine with AND. Keyword is a literal phrase; sender/recipient are full
email addresses. Labels are Gmail IDs (custom IDs can be discovered using raw
`gmail users labels list`). Date-only bounds require an IANA timezone. Timestamps
require explicit offsets. Start is inclusive and end is exclusive, so a complete
September 14 ends at September 15. Each boundary accounts for DST independently.

Search returns useful headers/snippets and IDs. Message/thread reads decode nested
MIME and charsets, prefer plain text and convert HTML. Attached messages/files are
listed, not downloaded. Output discloses missing or truncated text (40,000 body
characters per message; 160,000 across a thread). Threads are chronological and
may contain context outside the search filters. No read markers are changed.

Lists default to 20 results, maximum 100; up to 10 provider pages are followed per
call. Continue using returned `--page-token` with the identical account/profile and
filters. Coverage is explicit. `--json` provides the normalized result structure.
Gmail IDs are returned without guessing a browser-account URL.

## Calendar

```bash
./bin/google calendar calendars --source google --profile NAME
./bin/google calendar list --source google --profile NAME --calendar primary \
  --after 2026-09-14 --before 2026-09-21 --timezone America/Los_Angeles
./bin/google calendar get --source google --profile NAME --calendar CALENDAR_ID --event EVENT_ID
./bin/google calendar edit --source google --profile NAME --calendar CALENDAR_ID \
  --event EVENT_ID --etag '"RETURNED_ETAG"' --scope event --send-updates none \
  --title 'Updated title' --dry-run
```

Replace IDs/etag with returned values, preserving the etag's quotes. Calendar
selection is explicit, including `primary`. Lists select overlapping events,
expand recurring occurrences and expose continuation tokens. Whole-second bounds
are required; all-day end dates are exclusive. `--query` uses Calendar free text.

Edits support title, description, location, explicit clears, paired start/end,
and attendee add/remove. `--scope event|instance|series` and
`--send-updates all|externalOnly|none` are always deliberate. Retained attendee
objects/RSVPs and unspecified event fields are preserved. The organizer cannot be
removed. Only standard, non-cancelled writable events are editable; recurrence
rule changes, whole-series time changes and “this and following” are excluded.
Timed inputs require offsets and any supplied timezone must match. All-day changes
use paired dates; type conversions explicitly clear the superseded time fields.

A dry-run reads and validates a before/after preview without writing. Omit it only
for the user's authorized edit. The tool compares the current etag and sends one
PATCH with `If-Match`. A conflict is not retried. An uncertain write triggers at
most one read-only reconciliation without login or mutation retry; matching values
do not prove which request changed the event or whether notifications were sent.

## Existing raw commands and skills

The familiar raw launcher now also requires selection for account operations:

```bash
./bin/gws --source google --profile NAME gmail users labels list --params '{"userId":"me"}'
./bin/gws --source google --profile NAME calendar freebusy query --json '{"timeMin":"2026-09-14T09:00:00-07:00","timeMax":"2026-09-14T10:00:00-07:00","items":[{"id":"primary"}]}'
./bin/gws schema calendar.events.insert
./bin/gws schema calendar.events.insert --resolve-refs
./bin/gws schema --help
./bin/gws --version
```

The raw subprocess receives the exact already verified access token through its
private environment. Caller credential/config/keyring selectors are rejected.
Help/schema/version remain public. Raw auth export/logout are not exposed;
`bin/google-auth` delegates setup/adopt/status/check/login with source/profile.
This is an intentional migration from the old implicit shared-account interface.
Raw creation remains available to the meeting-scheduling skill; typed Calendar
editing supplies the stronger conditional-write contract. Raw commands retain
upstream response formats.

Canonical skills: [Gmail](../skills/gmail-reading/SKILL.md),
[Calendar](../skills/calendar-events/SKILL.md), and
[meeting scheduling](../skills/meeting-scheduling/SKILL.md).
`.agents/skills` and `.claude/skills` both link to `skills/`; restart a session if a
new skill is not visible. These skills own task guidance; utility internals stay
inside the tool layer.

## Storage, errors and verification

Profile metadata and isolated credential generations are under device-local
`Personal Assistant/google-workspace/`; adopted consent stays in `~/.config/gws`.
Metadata stores a salted identity digest. Owner-only files, atomic selection and
an OS-held Google lock protect saved state across worktrees. A Keychain encryption
key may be shared by gws under the OS user; profiles do not promise separate keys.
Their directory, identity binding and fixed verified token isolate account access.
Provider credentials pass through bounded private pipes and memory, never terminal,
command arguments or logs. No mailbox/event cache is kept by default.

`LOGIN_REQUIRED`, `SCOPE_REQUIRED`, account mismatch, Keychain access, disabled API,
network, conflict and uncertain-write errors have different recovery paths. Use
the emitted instruction; do not reset state to get past an error. For uv-cache or
Keychain sandbox restrictions, grant the necessary execution permissions.

Implementation spec and current test evidence:
[Google Workspace profile plan, GWP-4](plans/google-workspace-profiles.md).
Regressions are separate from live acceptance; mocked responses and dry-runs do
not prove Google retrieval or live Calendar editing.
