---
name: meeting-scheduling
description: Coordinate meetings from Gmail and Google Calendar, check availability, manage invitations and attendee reply status, accept or decline, prepare time proposals, and create or reschedule meetings.
---

# Meeting scheduling

Every command below is the complete line to run from the repository root. It
starts with `bin/run_cli`; run it as written, with your own values, and never
run the part after `bin/run_cli` by itself. When a JSON document follows a
command, it is that command's input: in a shell, pass it on standard input
with a here-document. `bin/run_cli --list` shows the supported commands and
parameters. [The guide](../../packages/run_cli/README.md#assistant-use)
explains results, long-running jobs and diagnostics.
Read returned results directly; keep private output out of temporary files and
checkouts.

Use the Google commands below from the repository root.

Use explicit `--source google --profile NAME` on all Google requests, following
the same source/profile alias concept as airlines/hotels. Resolve the intended
profile from the user or established context. The tools verify the account within
each request. For saved profile setup/consent errors, follow
[gmail-reading](../gmail-reading/SKILL.md#connection-failures) and
[Google setup](../../docs/google-workspace.md); never use implicit global auth.
Use [calendar-events](../calendar-events/SKILL.md) for typed Calendar reads and
existing-event edits, attendee response inspection, own-account replies, organizer
cancellation, and unsent alternative-time proposals. Use typed `calendar freebusy`
and `calendar create` below.
If Calendar access fails, prepare a proposal and state that availability/creation is unverified.

For email context, read the latest relevant thread using
[gmail-reading](../gmail-reading/SKILL.md). Resolve the organizer account,
attendees' email addresses, target calendar, duration, date range, timezone,
and location or conferencing needs from the user and thread. Ask only for
missing details that affect scheduling. Do not infer a participant's email
address from their name alone.

Use an explicit IANA timezone and dates when presenting times. Resolve
ambiguous relative dates and daylight-saving transitions before creating an
event. Use the calendar timezone as a disclosed fallback when appropriate.

## Availability and proposals

Check the relevant calendars over the requested interval. Prefer free/busy
queries when event details are unnecessary. Respect working hours and buffers
the user provided; do not silently treat preferences as established facts.
Calendar access errors or missing attendee calendars mean unknown availability,
not free time. Say whose availability was checked. The tool reports each calendar's
busy intervals and errors with explicit coverage.

```text
bin/run_cli ./bin/google calendar freebusy --source google --profile NAME \
  --calendar primary --calendar attendee@example.com \
  --after 2026-09-14T09:00:00-07:00 --before 2026-09-14T17:00:00-07:00 \
  --timezone America/Los_Angeles
```

Use the requested dates and actual calendar IDs. Repeat `--calendar` up to 50 times;
group expansion is not supported. Date-only bounds need `--timezone`.

Offer a small set of suitable slots with dates, start/end times, timezone, and
any unresolved attendee availability. Draft an email proposal in the response
when requested; sending it requires authorization from the user.

## Creating an invitation

A request to find times or review email does not authorize sending invitations.
When the user has already instructed you to book a sufficiently specified
meeting, proceed within that authorization. Otherwise prepare the complete
proposed event before asking to send it.

Recheck availability just before creation. Check for an existing event for the
same meeting to avoid duplicates. Specify calendar, title, start/end, timezone,
attendees, location, and whether invitations will be sent. Include only relevant
email context in the description, not private thread history.

```text
bin/run_cli ./bin/google calendar create --source google --profile NAME --calendar primary \
  --title 'Project discussion' --start 2026-09-14T10:00:00-07:00 \
  --end 2026-09-14T10:30:00-07:00 --timezone America/Los_Angeles \
  --attendee attendee@example.com --send-updates all --google-meet --dry-run
```

Use the agreed title, dates and actual attendees. Optional `--description` and
`--location` carry the relevant meeting details. Repeat `--attendee` up to 100 times.
The typed creation command supports ordinary nonrecurring events. All-day events
use paired dates without timezone and an exclusive end. Set `--send-updates`
deliberately: `all` for authorized invitations, `externalOnly` when requested, or
`none` for an authorized hold without updates. Only request `--google-meet` when
the user wants conferencing; report its returned link if available and disclose
pending/failed Meet creation separately from the event result.
If the event is later cancelled, report the cancellation the tool confirmed
and nothing about the state of its link.

`--dry-run` reads calendar access and returns the exact proposed event without
writing. Keep its `eventId` with `--event-id ID` when submitting the reviewed event.
Omit `--dry-run` for the authorized creation. A sufficiently specified authorized
meeting may be created directly. `bin/run_cli ./bin/google schema calendar.events.insert
--resolve-refs` is available locally for schema inspection, without authentication.

The tool attempts one INSERT and never replays it. `WRITE_OUTCOME_UNKNOWN` includes
a stable event ID and at most one read-only reconciliation. Inspect that ID before
considering a retry; matching observations cannot prove this attempt created the
event or sent invitations. Do not blindly submit another invitation or start a
login/retry loop.

After success, return the event link, date/time and timezone, attendees, and
notification status supported by the tool response. An invitation sent does
not mean attendees have accepted. Rescheduling, cancelling, or replying to an
existing invitation requires the user's instruction for that action. For supported
existing-event edits, use the typed Calendar skill and its conditional etag checks;
raw Calendar update/patch is not the ordinary edit path.

For received invitations, `calendar attendees` shows visible RSVP status and
response notes. `calendar respond` accepts `accepted`, `tentative`, or `declined`
for the selected profile's own primary-calendar participant. Reply comments are
visible to other invitees. `calendar cancel` is for the organizer copy; declining
an invitation is a reply, not cancellation of the whole meeting. These operations
require current etags and an explicit event/instance/series scope.

`calendar propose-time` prepares an unsent proposal with the event link. Google's
API does not expose native time-proposal submission or retrieval. Native sending
requires the Calendar UI, and a proposal draft is not a reschedule. Follow the
exact commands and uncertainty guidance in the Calendar skill.
