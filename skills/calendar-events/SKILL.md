---
name: calendar-events
description: Read, search and edit existing Google Calendar events using explicit source/profile aliases, including rescheduling and attendee changes. For new invitations and meeting coordination use meeting-scheduling.
---

# Calendar events

Run `./bin/google` from the repository root with `--source google --profile NAME`.
Use the same profile alias concept as airline/hotel tools. Resolve the intended
profile from the user or established context; an alias is bound to one verified
Google account. Every request owns authentication and account verification.

```bash
./bin/google calendar calendars --source google --profile NAME
./bin/google calendar list --source google --profile NAME --calendar primary \
  --after 2026-09-14 --before 2026-09-21 --timezone America/Los_Angeles --limit 20
./bin/google calendar get --source google --profile NAME --calendar CALENDAR_ID --event EVENT_ID
```

The calendar must be explicit; `primary` deliberately selects this profile's
primary calendar. Use `--query 'text'` to filter events. Date-only list bounds
require an IANA timezone; timestamps require an explicit offset and whole seconds.
Intervals select overlapping events and have an exclusive end. Lists expand
recurring occurrences and return exact IDs, parent IDs, etags, dates/timezones,
attendees and links. All-day end dates are exclusive.

Follow `nextPageToken` with the identical filters using `--page-token` when
completeness matters, or disclose the limit (20 default, 100 maximum per call).
`--json` provides structured results. Unavailable/private event details or attendee
calendars do not establish free time. Use `./bin/google calendar freebusy --source google --profile NAME
--calendar ID --after START --before END [--timezone ZONE]` when only availability
is needed; repeat `--calendar` for additional calendars. Per-calendar errors mean
unknown availability. See the scheduling skill for proposals and creation.

## Editing an existing event

A request to read a calendar does not authorize an edit or invitations. When the
user has already requested a sufficiently specified edit, proceed within that
authorization. Resolve the calendar, exact event/occurrence and intended change
before writing. Use a returned event ID and the current etag from `calendar get`.
Do not choose among ambiguous similarly named events without resolving the target.

```bash
./bin/google calendar edit --source google --profile NAME --calendar CALENDAR_ID \
  --event EVENT_ID --etag '"RETURNED_ETAG"' --scope event --send-updates none \
  --title 'Updated title' --dry-run
```

Replace the IDs and etag with actual returned values, including the etag's double
quotes. `--dry-run` reads and validates a before/after preview without changing the
event. Use it to make an uncertain proposal concrete; a fully specified authorized
edit may be executed directly. Omit `--dry-run` to perform the edit.

Supported changes are `--title`, `--description`, `--location`,
`--clear-description`, `--clear-location`, paired `--start` and `--end`, and
repeatable `--add-attendee EMAIL` / `--remove-attendee EMAIL`. Attendee changes
preserve retained attendees' RSVP state; the organizer cannot be removed.
Unspecified fields remain unchanged. Do not use raw PUT to edit an event.

Time changes require both endpoints. Timed values use RFC3339 offsets, for example
`2026-09-14T09:00:00-07:00`; use `--timezone America/Los_Angeles` when selecting a
zone. The tool checks offset/zone consistency. All-day edits use paired
`YYYY-MM-DD` values without `--timezone`; the end date is exclusive.

Always choose `--scope event` for a non-recurring event, `instance` for an exact
recurring occurrence, or `series` for its parent. Series title/detail/attendee
edits are supported; whole-series time shifts, recurrence-rule changes and “this
and following” are not. Never substitute a series edit for an occurrence edit.
Special event types, cancelled events and missing write access fail clearly.

Set `--send-updates all`, `externalOnly`, or `none` deliberately to match the
user's instruction. Use `all` for an authorized update notifying all guests.
Private changes with no requested notifications use `none`. These values request
Google's notification behavior; they do not establish delivery or acceptance.

`CONFLICT` means the event changed: read it again and reassess the intended edit.
`WRITE_OUTCOME_UNKNOWN` means one edit was attempted and the tool performed at
most one reconciliation read. Report the observed outcome and uncertainty;
matching values do not prove this attempt caused them or sent notifications.
Never blindly replay an uncertain edit or start a login/retry loop.

For profile setup or login, follow [Gmail setup guidance](../gmail-reading/SKILL.md#setup-and-failures)
and [Google setup](../../docs/google-workspace.md). Execution/Keychain/network
restrictions require permissions or network repair, not credential resets.
For creation and meeting coordination, use
[meeting-scheduling](../meeting-scheduling/SKILL.md).
