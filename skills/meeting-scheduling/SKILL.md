---
name: meeting-scheduling
description: Coordinate meetings from Gmail and Google Calendar, check availability, manage invitations and attendee reply status, accept or decline, prepare time proposals, and create or reschedule meetings.
---

# Meeting scheduling

Compose the registered `gmail` and `calendar` read tools with
`calendar_write` for authorized event changes. Use the `gmail-reading` and `calendar-events`
skills for message interpretation, invitations, recurrence and conditional edits.
Do not construct command lines or use raw provider operations.

Resolve the intended saved Google profile or account email and calendar from the
user or established context. Each request verifies its selected account and owns
eligible authentication recovery. Do not call separate login/setup tools,
substitute another account or inspect credentials. After a login timeout, wait
for renewed human availability before another attempt.

## Context and availability

Read the latest relevant full email thread before relying on its commitments.
Resolve the organizer account, actual participant emails, duration, date range,
time zone and location/conferencing needs. Ask only for missing details that
affect the task; do not infer an email address from a person's name.

Use explicit dates and an IANA time zone when presenting times. Resolve ambiguous
relative dates and daylight-saving transitions before writing. A calendar time
zone can be a disclosed fallback when appropriate.

Prefer `calendar` with `operation: "freebusy"` when event details are
unnecessary. Supply the relevant `calendars` list, at most 50; group expansion
is unsupported. Date-only bounds require `timezone`; timestamp bounds use
offsets and whole seconds. The end is exclusive.

Respect requested working hours and buffers without inventing preferences.
Per-calendar errors or inaccessible calendars mean unknown availability, not
free time. State whose calendars were checked. Offer a small set of suitable
slots with start/end, dates, time zone and unresolved availability.

An email proposal can be drafted in the response. The Gmail tool is read-only;
do not claim the draft was sent or use another transport to send it.

## Creation and reviewed drafts

Finding times or reviewing email does not authorize creating invitations.
When the user has requested a sufficiently specified meeting, proceed within
that authorization. Otherwise make the proposed event concrete before asking
only for the remaining approval or information.

Recheck availability just before creation and look for an existing event for
the same meeting. Resolve calendar, title, start/end, time zone, guests, location
and notification intent. Include only relevant context in the description,
not private thread history.

Use `calendar_write` with `operation: "create"`. Ordinary nonrecurring
events are supported. All-day events use paired dates without a time zone and
an exclusive end. Leave description and attendees omitted for an empty event
with no guests. Include attendees only when requested; at most 100 are supported.

Required arguments are `profile`, `title`, `start` and `end`, all strings.
Set `calendar` to the intended calendar ID (`primary` is the account's own).
Timed `start`/`end` are RFC3339 strings with UTC offsets; an optional `timezone`
is an IANA zone agreeing with those offsets. Optional `description` and
`location` are strings; `attendees` is a list of email-address strings.
Other optional creation fields are `send_updates`, boolean `google_meet`,
boolean `preview`, and a previously previewed `event_id`. Do not include fields
for another operation. Use `calendar-events` for complete read/update/reply
arguments, and `gmail-reading` for mail arguments.

Set `send_updates` deliberately: `all` for authorized invitations,
`externalOnly` when requested, or `none` for a hold with no notifications.
Request `google_meet: true` only when conferencing is wanted. Report a
pending/failed Meet link separately from the event's creation; do not invent it.

When a creation preview is wanted, set `preview: true`. It reads access and
returns the exact proposed event without writing. Keep its returned `eventId`.
After authorization to submit that reviewed draft, use the same values with
`event_id` set to that ID and `preview: false`. Preserve the stable ID;
do not create a different event as an implicit retry. A fully specified,
authorized meeting may be created directly without an extra preview.

The backend attempts one INSERT and does not replay it. For
`WRITE_OUTCOME_UNKNOWN`, keep the stable event ID and read that event before
considering a retry. Matching observations do not prove this attempt created
it or sent notifications. Do not blindly submit another invitation or start
a login/retry loop.

After confirmation, return the event link, date/time and time zone, guests,
notification intent and supported conference status. Sending an invitation
does not establish acceptance.

## Existing invitations and changes

Use the `calendar-events` skill for current-etag edits, organizer cancellation,
attendee responses and recurrence scope. A read request does not authorize a
reply or mutation. Guest response notes are visible to other invitees.
Declining an invitation is a response; it does not cancel the organizer's event.

`propose_time` prepares an unsent draft and event link. Native time-proposal
submission/retrieval is unavailable through Google's API. A draft is not sent
or rescheduled; native submission requires the Calendar UI.

When cancelling an event, report only the cancellation the tool confirmed.
Do not infer that its Meet link stopped working, was removed or still works.
If access fails, preserve the failure and label availability or creation
unverified; do not invent a successful booking.
