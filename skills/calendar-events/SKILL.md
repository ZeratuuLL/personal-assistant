---
name: calendar-events
description: Read and manage Google Calendar events and invitations with explicit profiles, including attendee replies, accept/tentative/decline, response notes, organizer cancellation, rescheduling, and time proposal drafts.
---

# Calendar events

Every command below is the complete line to run from the repository root. It
starts with `bin/run_cli`; run it as written, with your own values, and never
run the part after `bin/run_cli` by itself. When a JSON document follows a
command, it is that command's input: in a shell, pass it on standard input
with a here-document. `bin/run_cli --list` shows the supported commands and
parameters. [The guide](../../packages/run_cli/README.md#assistant-use)
explains results, long-running jobs and diagnostics.
Read returned results directly; keep private output out of temporary files and
checkouts.

Use `bin/run_cli ./bin/google …` with `--source google --profile NAME`.
Use the same profile alias concept as airline/hotel tools. Resolve the intended
profile from the user or established context; an alias is bound to one verified
Google account. Every request owns authentication and account verification.

```text
bin/run_cli ./bin/google calendar calendars --source google --profile NAME
bin/run_cli ./bin/google calendar list --source google --profile NAME --calendar primary \
  --after 2026-09-14 --before 2026-09-21 --timezone America/Los_Angeles --limit 20
bin/run_cli ./bin/google calendar get --source google --profile NAME --calendar CALENDAR_ID --event EVENT_ID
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
calendars do not establish free time. Use `bin/run_cli ./bin/google calendar freebusy --source google --profile NAME
--calendar ID --after START --before END` when only availability is needed.
`--timezone ZONE` is optional; repeat `--calendar` for additional calendars. Per-calendar errors mean
unknown availability. See the scheduling skill for proposals and creation.

## Attendee replies and invitation details

```text
bin/run_cli ./bin/google calendar attendees --source google --profile NAME \
  --calendar primary --event EVENT_ID
```

Use a real ID from `calendar list` or `get`. This read shows available responses
(`accepted`, `tentative`, `declined`, `needsAction`, or unknown), visible response
counts, your identified participant, response notes, optional/resource guests,
additional guests and guest permissions. Counts are visible attendee entries,
not headcount. Partial/hidden rosters cannot prove everyone replied. A successful
invitation send is not an acceptance; native time proposals are not exposed by
the API. Preserve raw provider operation values without guessing their meaning.

## Accepting, tentatively accepting, or declining

An instruction to build or inspect invitation support does not authorize replying
to unrelated real invitations. When the user requests a particular reply, use its
exact current event ID/etag on the selected profile's primary calendar. A shared
calendar's `self` flag identifies that calendar, not necessarily this account.
The tool checks primary identity and the participant; do not work around failures
with raw API calls or by changing another attendee's status.

```text
bin/run_cli ./bin/google calendar respond --source google --profile NAME --calendar primary \
  --event EVENT_ID --etag '"RETURNED_ETAG"' --scope event \
  --response declined --send-updates all --dry-run
```

Choose `accepted` for yes, `tentative` for maybe, or `declined` for no. Optional
`--comment 'Reason for reply'` adds/replaces a response note; `--clear-comment`
removes it. Omission preserves the prior note. **Notes are visible to other
invitees**, not private email to the organizer. Only include a note when requested.
`all` requests notifications for the authorized reply; delivery is not verified.
Use other send-updates values only deliberately, as described below.

`--dry-run` is a read-only before/after preview. Omit it when the user has authorized
the sufficiently specified reply. A reply changes only your participant response;
it does not delete the organizer's meeting or change other guests' RSVPs. Large
meetings may restrict response propagation. Follow the exact recurrence scopes
below; a reply on a parent targets that parent, not an invented occurrence.

## Cancelling an organizer event

```text
bin/run_cli ./bin/google calendar cancel --source google --profile NAME --calendar CALENDAR_ID \
  --event EVENT_ID --etag '"RETURNED_ETAG"' --scope event \
  --send-updates all --dry-run
```

Resolve the event and intended scope from the user's cancellation instruction.
The tool permits cancellation only on its writable organizer copy. Use `respond
--response declined` for a received invitation. Choose `instance` for one exact
occurrence or `series` for the entire parent series only when that scope was
requested. A preview does not cancel. Omit `--dry-run` for the authorized action.
Cancelled events may return little detail; report confirmed cancellation without
inventing missing fields. Already-cancelled events are refused, not replayed.

A cancellation result confirms only that the event is cancelled. It says
nothing about a conference link, so do not state that a Meet link stopped
working, was removed or still works.

## Proposing a different time

```text
bin/run_cli ./bin/google calendar propose-time --source google --profile NAME --calendar primary \
  --event EVENT_ID --scope event --start 2026-10-02T10:00:00-07:00 \
  --end 2026-10-02T10:30:00-07:00 --timezone America/Los_Angeles \
  --comment 'Would this time work?'
```

Replace dates with the actual requested interval. Use `instance` for an exact
occurrence. This command always prepares an **unsent** draft and the real event
link; it changes no event or RSVP. Google's documented API cannot submit or read
native new-time proposals. For native submission, open the returned Calendar
event and choose **Propose a new time** beside Maybe, enter the times/message, and
send when authorized. Do not describe a prepared draft as sent or rescheduled.
The command requires a received timed invitation on your primary calendar. Native
proposals are unavailable for all-day events or more than 200 guests; a hidden
roster leaves that eligibility unknown. Check availability separately with
`calendar freebusy` before recommending a slot, and disclose whose was checked.
For an organizer's actual reschedule, use `calendar edit` below.

## Editing an existing event

A request to read a calendar does not authorize an edit or invitations. When the
user has already requested a sufficiently specified edit, proceed within that
authorization. Resolve the calendar, exact event/occurrence and intended change
before writing. Use a returned event ID and the current etag from `calendar get`.
Do not choose among ambiguous similarly named events without resolving the target.

```text
bin/run_cli ./bin/google calendar edit --source google --profile NAME --calendar CALENDAR_ID \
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

Calendar write access alone does not grant organizer rights. Guests need the
event's modify permission to reschedule/edit details or remove guests, and invite
or modify permission to add guests. Membership changes require a visible complete
roster. If permission is absent, reply or prepare a time proposal instead.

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
