# Gmail and Google Calendar with source/profile selection

Audience: assistants and developers using the repository's Google profiles and
typed Gmail/Calendar commands. Assistant operations submit the command inputs
below through [`run_cli`](../packages/run_cli/README.md#assistant-use).

Google uses the same source/profile alias concept as airlines and hotels:
`--source google --profile NAME`. An alias is bound to one verified primary Google
account. The same alias may be used for several sources, but each source needs its
own verified binding. Nothing defaults to whichever browser account is signed in.

The command inputs use `./bin/google` from the repository root. Locked Python/uv dependencies use
Google's official auth and API client libraries: google-api-python-client 2.200.0,
google-auth 2.58.0 and google-auth-oauthlib 1.4.1. Ordinary Gmail/Calendar requests
need no browser or Node runtime. All schemas come from the pinned SDK locally.
Gmail is read-only; Calendar supports reads, conditional edits and ordinary event
creation. Event deletion and recurrence restructuring are outside the typed tool.

## Profile setup and migration

```bash
bin/run_cli ./bin/google profile list --source google
bin/run_cli ./bin/google profile setup --source google --profile NAME --account primary@example.com
bin/run_cli ./bin/google auth status --source google --profile NAME
bin/run_cli ./bin/google auth check --source google --profile NAME
bin/run_cli ./bin/google auth login --source google --profile NAME
```

Choose the user's alias and actual primary Google email. Setup reserves that
identity; a pending profile is not authenticated. `profile list` and `auth status`
read metadata only. `saved_reference` means a credential generation is referenced,
not that its secret exists or works. They report `live_status=not_checked` and
`live_verified=null`. `auth check` refreshes and verifies the selected account and
actual grants, without starting consent.

Existing v1 profiles need explicit `auth login`; `profile adopt` is retired.
Migration preserves the alias's account binding and may reuse the validated
Desktop client JSON. It never imports, decrypts, or deletes legacy gws tokens.
Failed consent or a wrong account leaves the previous selected generation intact.
Do not remove old metadata or reset a profile to bypass an identity mismatch.

For new Desktop client configuration:

1. Open [Google Auth Platform clients](https://console.cloud.google.com/auth/clients)
   and select/create the intended Cloud project.
2. Enable Gmail API and Google Calendar API, configure OAuth Branding/Audience,
   and add the intended account as a test user if required by the project.
3. Create a **Desktop app** OAuth client and download its JSON outside Git.
4. Run `bin/run_cli ./bin/google profile setup --source google --profile NAME
   --account primary@example.com --client-json /absolute/path/client.json`.

Explicit setup/login prints the consent URL and expiry and opens external Google
Chrome on macOS when available, otherwise the default browser. The user chooses
the bound account and approves consent. No extension or embedded browser is
required. The localhost callback has a 10-minute consent window; after callback,
verification has its own bounded allowance. The browser's callback message means
verification is pending, not that credentials have already been saved.
For `LOGIN_TIMEOUT`, follow the [Gmail setup and failures workflow](../skills/gmail-reading/SKILL.md#setup-and-failures).

Requested grants are Gmail readonly, Calendar readonly and Calendar events.
The tool verifies actual grants (or supported broader equivalents) and the primary
Gmail identity before every data operation. Frozen access tokens cannot refresh or
change accounts during dispatch. Ordinary requests return actionable errors rather
than starting login. After consent succeeds, repeat the original command.

## Gmail

```bash
bin/run_cli ./bin/google gmail search --source google --profile NAME \
  --after 2026-09-01 --before 2026-09-15 --timezone America/Los_Angeles \
  --keyword 'reservation' --from sender@example.com --to recipient@example.com
bin/run_cli ./bin/google gmail search --source google --profile NAME --label INBOX --label UNREAD
bin/run_cli ./bin/google gmail read --source google --profile NAME --message MESSAGE_ID
bin/run_cli ./bin/google gmail thread --source google --profile NAME --thread THREAD_ID
bin/run_cli ./bin/google gmail labels --source google --profile NAME
```

Filters combine with AND. Keyword is a literal phrase; sender/recipient are full
email addresses. Labels are Gmail IDs; discover custom IDs with `gmail labels`.
Date-only bounds require an IANA timezone. Timestamps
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
bin/run_cli ./bin/google calendar calendars --source google --profile NAME
bin/run_cli ./bin/google calendar list --source google --profile NAME --calendar primary \
  --after 2026-09-14 --before 2026-09-21 --timezone America/Los_Angeles
bin/run_cli ./bin/google calendar get --source google --profile NAME --calendar CALENDAR_ID --event EVENT_ID
bin/run_cli ./bin/google calendar edit --source google --profile NAME --calendar CALENDAR_ID \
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

## Availability and creation

```bash
bin/run_cli ./bin/google calendar freebusy --source google --profile NAME \
  --calendar primary --calendar teammate@example.com \
  --after 2026-09-14T09:00:00-07:00 --before 2026-09-14T17:00:00-07:00 \
  --timezone America/Los_Angeles
bin/run_cli ./bin/google calendar create --source google --profile NAME --calendar primary \
  --title 'Project discussion' --start 2026-09-14T10:00:00-07:00 \
  --end 2026-09-14T10:30:00-07:00 --timezone America/Los_Angeles \
  --attendee teammate@example.com --send-updates all --google-meet --dry-run
```

Free/busy accepts up to 50 explicit calendars and a bounded date interval. Each
calendar has its busy intervals, errors and coverage. An inaccessible, omitted or
failed calendar has unknown availability; it is never treated as free. Group
expansion is outside this interface.

Creation supports ordinary nonrecurring events with a title, paired start/end,
optional description/location and up to 100 attendees. Timed values require
offsets consistent with any IANA timezone. All-day values are paired dates without
timezone and an exclusive end. `--send-updates all|externalOnly|none` is required.
Use `all` for authorized attendee invitations; `none` deliberately requests no
updates. A request to find availability alone does not authorize invitations.

A dry-run checks calendar write access and returns the concrete event payload,
stable event ID and Meet request ID without inserting. Retain the event ID with
`--event-id ID` when submitting that reviewed event. `--google-meet` requests a
Meet conference; only report the returned link when available. Meet generation may
be pending or fail independently of a successfully created event.

Creation attempts one INSERT. On `WRITE_OUTCOME_UNKNOWN`, the tool performs at
most one read using the stable event ID and includes its observation in the error.
Inspect that ID before deciding what to do next; never blindly submit another
invitation. Observed matching values cannot prove which request created them or
whether notifications were sent. A confirmed event does not prove delivery or
attendee acceptance.

## Local schemas and compatibility

```bash
bin/run_cli ./bin/google schema calendar.events.insert --resolve-refs
bin/run_cli ./bin/google schema calendar.EventDateTime
```

The legacy compatibility examples below are for developer maintenance with native
coding tools. Assistants use the typed Google commands above through `run_cli`.

```bash
./bin/gws schema calendar.events.list
./bin/gws schema --help
./bin/gws --version
./bin/gws --source google --profile NAME gmail users labels list --params '{"userId":"me"}'
```

`schema` reads any Gmail v1 or Calendar v3 method/schema in the pinned SDK without
network or authentication. Reference expansion is bounded and preserves recursive
references instead of looping. Both launchers expose help and version locally.

`bin/gws` is a Python-backed compatibility shim for only `gmail users labels list`,
`calendar freebusy query`, and `calendar events insert`; prefer the typed commands.
Legacy `--params` and `--json` accept literal bounded JSON objects and successful
responses preserve Google's raw JSON shape. Insert requires explicit `calendarId`
and `sendUpdates` in params. Its allowlisted body supports normal title/details,
times, attendees, recurrence, visibility/transparency and a Google Meet
`conferenceData.createRequest`. Only `email`, `displayName` and `optional` are
accepted for new attendees. Meet accepts `requestId` and a `hangoutsMeet`
`conferenceSolutionKey`; the tool generates missing stable IDs. No arbitrary
payload, special event type, existing conference copy or generic API dispatch is
exposed. Compatibility uses the same account verification, validation and single
write/reconciliation behavior as typed operations.

Legacy auth delegates only `status`, `check`, and `login`; export/logout are
rejected. Other legacy calls fail before authentication with `GWS_REPLACED` and
typed replacement guidance. `bin/google-auth` delegates setup/status/check/login;
its retired adopt action returns migration guidance.

Canonical skills: [Gmail](../skills/gmail-reading/SKILL.md),
[Calendar](../skills/calendar-events/SKILL.md), and
[meeting scheduling](../skills/meeting-scheduling/SKILL.md).
`.agents/skills` and `.claude/skills` both link to `skills/`; restart a session if a
new skill is not visible. These skills own task guidance; utility internals stay
inside the tool layer.

## Storage, errors and verification

Profile metadata and private Desktop client JSON remain in the device-local
`Personal Assistant/google-workspace/` directory outside Git. Metadata stores a
salted account binding and selects a credential generation atomically. Authorized
refresh material is held by the explicit secure OS backend: macOS Keychain,
Windows Credential Locker, or Linux Secret Service. No plaintext/fallback keyring,
ADC, default account, or ambient token override is accepted. Access tokens stay in
memory. Previous generations and legacy files are preserved; no broad cleanup is
performed. An OS-held lock coordinates branches and worktrees.

Native storage uses pinned `keyring` 25.7.0 in a private Python helper. Each access
has at most 30 seconds within the command's shared 120-second budget; it adds no
browser, extension or external credential CLI dependency. Unlock the OS store and
retry a timed-out read. An unconfirmed credential save never replaces the selected
login; its candidate reference is retained when cleanup cannot be confirmed.
Cancelling returns after helper cleanup without starting another Keychain request.

`LOGIN_REQUIRED`, `REAUTHORIZATION_REQUIRED`, `SCOPE_REQUIRED`, account mismatch,
secure-store access, disabled API, network, conflict and uncertain-write errors
have distinct recovery instructions. Follow the emitted instruction. Sandbox,
uv-cache, secure-store or network restrictions require the relevant permissions
or repair; they do not justify changing accounts or deleting credentials.

Regressions use the real SDK with injected transports; they are separate from live
acceptance. Mocked responses and dry-runs do not prove authenticated retrieval or
live Calendar editing/creation.

## Invitation management

Use the same explicit source/profile and existing consent. No new dependency or
scope is required. See [Calendar skill](../skills/calendar-events/SKILL.md) for
complete commands, exact recurrence scopes, and conflict/uncertainty handling.

| Need | Ordinary command | Effect |
| --- | --- | --- |
| Attendee replies and notes | `calendar attendees --calendar ID --event ID` | Reads visible RSVP counts, your response, notes and guest permissions; hidden/omitted guests are disclosed. |
| Yes / maybe / no | `calendar respond ... --response accepted|tentative|declined` | Changes only your participant on your verified primary calendar. |
| Reply with a note | `calendar respond ... --comment TEXT` | Note is visible to invitees. Omit to preserve it; `--clear-comment` clears it. |
| Add/remove guests, reschedule | `calendar edit` | Uses organizer/guest permissions and preserves retained attendees' responses. |
| Cancel your event | `calendar cancel` | Cancels the organizer's event or explicitly selected occurrence/series. A guest should decline instead. |
| Suggest a different time | `calendar propose-time` | Prepares an unsent draft and event link. No RSVP or time change is made. |

Every command requires `--source google --profile NAME`. Mutations also require
actual event/calendar IDs, a current quoted `--etag`, explicit `--scope`, and
`--send-updates all|externalOnly|none`. Use `--dry-run` for a concrete read-only
preview; omit it for the action already authorized by the user. A development or
read request alone does not authorize replying to unrelated invitations.

For example, after reading the actual invitation ID and etag:

```bash
bin/run_cli ./bin/google calendar respond --source google --profile NAME --calendar primary \
  --event EVENT_ID --etag '"RETURNED_ETAG"' --scope event \
  --response tentative --send-updates all --dry-run
```

Google's documented Calendar API exposes RSVP status and writable response notes,
but no native proposed-time fields or submit/retrieve methods. `propose-time`
returns `sent=false`, `nativeProposalSupported=false`, proposed dates/timezone,
the current event, a draft, and a Calendar link/manual action. Native submission
uses the event's **Propose a new time** action in Google Calendar. Native proposals
cannot target all-day meetings or meetings with over 200 guests. Hidden guest
lists leave eligibility unknown. Check attendee availability separately with
`calendar freebusy`; unavailable calendars mean unknown availability.

[Event/response API](https://developers.google.com/workspace/calendar/api/v3/reference/events)
· [Native time proposal and reply-note help](https://support.google.com/calendar/answer/37135?hl=en).
