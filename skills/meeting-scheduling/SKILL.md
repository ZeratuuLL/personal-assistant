---
name: meeting-scheduling
description: Coordinate meetings from Gmail threads, check Google Calendar availability, propose times, and create requested calendar invitations.
---

# Meeting scheduling

Run local commands from the repository root.

Use explicit `--source google --profile NAME` on all Google requests, following
the same source/profile alias concept as airlines/hotels. Resolve the intended
profile from the user or established context. The tools verify the account within
each request. For saved profile setup/consent errors, follow
[gmail-reading](../gmail-reading/SKILL.md#setup-and-failures) and
[Google setup](../../docs/google-workspace.md); never use implicit global auth.
Use [calendar-events](../calendar-events/SKILL.md) for typed Calendar reads and
existing-event edits. The profile-aware raw `./bin/gws --source google --profile
NAME ...` remains available for free/busy and event creation. If Calendar access
fails, prepare a proposal and state that availability/creation is unverified.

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
not free time. Say whose availability was checked.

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

Use profileless `./bin/gws schema METHOD` to inspect schemas for `calendar.freebusy.query`,
`calendar.events.list`, and `calendar.events.insert`. Execute API calls with
`./bin/gws --source google --profile NAME calendar ...`. Use explicit event fields
instead of natural-language quick-add. Set `sendUpdates` deliberately: `all`
for an authorized invitation to attendees. A private hold without invitations
is a different outcome and must match the user's request. If Google Meet was
requested, inspect the conference-data fields; report the returned link only
after its creation succeeds.

On an uncertain create result, reconcile against the calendar before retrying;
do not blindly submit another invitation. Use a stable client-supplied event ID
when supported, retaining it for retries of that same creation attempt.

After success, return the event link, date/time and timezone, attendees, and
notification status supported by the tool response. An invitation sent does
not mean attendees have accepted. Rescheduling, cancelling, or replying to an
existing invitation requires the user's instruction for that action. For supported
existing-event edits, use the typed Calendar skill and its conditional etag checks;
raw Calendar update/patch is not the ordinary edit path.
