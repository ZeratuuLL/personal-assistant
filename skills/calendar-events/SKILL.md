---
name: calendar-events
description: Read and manage Google Calendar events and invitations with explicit profiles, including attendee replies, accept/tentative/decline, response notes, organizer cancellation, rescheduling, and time proposal drafts.
---

# Calendar events

Use `calendar` for reads and `calendar_write` for authorized mutations. Select
the action with `operation`. Resolve `profile` to the user's saved
Google profile or its account email; do not substitute another account.
Choose the intended calendar explicitly. `primary` selects this account's own
calendar. The backend owns authentication and identity verification.

## Tool arguments

Every operation except `list_profiles` requires `profile`. Calendar selection
uses `calendar`, default `primary`; `freebusy` instead takes `calendars`, a list
of calendar IDs. All IDs, dates and text fields are strings. Use only the fields
listed for the selected operation, in addition to `operation` and `profile`.

| Operation | Required additional fields | Optional fields |
| --- | --- | --- |
| `list_profiles` | None; omit `profile` too | None |
| `connection_status` | None | None |
| `calendars` | None | `limit`, `page_token` |
| `list` | `after`, `before` | `calendar`, `timezone`, `query`, `limit`, `page_token` |
| `get`, `attendees` | `event_id` | `calendar` |
| `freebusy` | `after`, `before` | `calendars`, `timezone` |
| `create` (write) | `title`, `start`, `end` | `calendar`, `timezone`, `description`, `location`, `attendees`, `event_id`, `send_updates`, `google_meet`, `preview` |
| `update` (write) | `event_id`, `etag`, at least one change below | `calendar`, `scope`, `send_updates`, `title`, `description`, `clear_description`, `location`, `clear_location`, `start`, `end`, `timezone`, `add_attendees`, `remove_attendees`, `preview` |
| `cancel` (write) | `event_id`, `etag` | `calendar`, `scope`, `send_updates`, `preview` |
| `respond` (write), `respond_preview` (read) | `event_id`, `etag`, `response` | `calendar`, `scope`, `send_updates`, `comment`, `clear_comment` |
| `propose_time` | `event_id`, `start`, `end`, `timezone` | `calendar`, `scope` (`event` or `instance`), `comment` |

`limit` is an integer; `attendees`, `add_attendees` and `remove_attendees` are
lists of email-address strings. `preview`, `google_meet` and all `clear_*` fields
are booleans. Creation uses the same start/end and notification meanings below;
use `meeting-scheduling` for meeting-specific decisions. Omit fields that are
not being changed; do not use null as a clearing operation.

## Read events and availability

Use `calendars` to find calendar IDs, `list` for an interval and `get` for a
returned `event_id`. Listing selects overlapping events and expands recurring
occurrences. `query` is Calendar free text. Read exact IDs, parent IDs, etags,
time zones, guests and links from results.

Date-only bounds require an IANA `timezone`; timestamps require offsets and
whole seconds. The end is exclusive, including all-day end dates. Lists default
to 20 results, at most 100. Continue with returned `page_token` and identical
filters when completeness matters, or disclose the limit.

Use `freebusy` with the actual `calendars` list when event details are
unnecessary. Missing/private details or per-calendar errors mean unknown
availability. For scheduling and creation, use
the `meeting-scheduling` skill.

## Invitations and replies

`attendees` reads visible response states, response notes and guest permissions
for a real event ID. Counts are visible entries, not headcount. Hidden or partial
rosters do not establish that everyone replied; a sent invitation is not an
acceptance.

For received invitations, inspect organizer and attendee identity: the organizer
is not this account and a participant is marked `self`. If the request identifies
the next invitation, find the next qualifying event, following pagination as
needed. Report an honest no-match result when none is available.

A request to inspect support or preview a reply does not authorize a real reply.
For an authorized reply, use `calendar_write` with `operation: "respond"`,
the current event ID/etag, intended recurrence scope and `response` of
`accepted`, `tentative` or `declined`. Replies target the selected account's
own primary-calendar participant. A shared calendar's `self` does not by itself
identify this account.

Use the read binding's `respond_preview` for a read-only before/after preview.
A preview does not change RSVP or send anything. Reply `comment` values are
visible to other invitees; include one only when requested. `clear_comment`
removes the prior note; omission preserves it. Large meetings may limit response
propagation. Do not change another participant or bypass identity checks.

## Proposing a different time

The read operation `propose_time` prepares an unsent draft and event link. It
does not change the meeting or RSVP. Use the actual requested start/end, time
zone and event/instance scope. It requires a received timed invitation on the
primary calendar. All-day events and meetings with more than 200 guests are
ineligible; hidden guest coverage leaves eligibility unknown.

Check availability separately before recommending a slot and say whose was
checked. Google's API does not expose native new-time proposal submission or
retrieval. Native submission requires the Calendar UI; a returned draft is
neither sent nor a reschedule. For an authorized organizer reschedule use
`calendar_write` with `update`.

## Editing and cancellation

A read request does not authorize an edit, reply or invitation. For a sufficiently
specified authorized action, resolve the exact calendar, event/occurrence and
change, then proceed. Use the current etag from `get`, preserving its quotes.
Resolve genuinely ambiguous targets before writing.

`update` changes title, description, location, paired start/end or guests.
Supply at least one of `title`, `description`, `clear_description`, `location`,
`clear_location`, `start`, `add_attendees` or `remove_attendees`.
Explicit clear fields remove description/location; omitted fields stay unchanged.
Do not combine `description` with `clear_description`, `location` with
`clear_location`, or reply `comment` with `clear_comment`.
Retained guests keep their RSVP state and the organizer cannot be removed.
Membership changes require a visible complete roster. Calendar write access does
not itself establish event-specific rights: guests need modify permission to
change details/remove guests, and invite or modify permission to add them.
Do not bypass missing rights with raw provider operations.

`cancel` is for a writable organizer copy. Declining a received invitation is a
reply, not cancellation of the organizer's meeting. A cancellation result confirms
only the event's cancellation; do not infer anything about its Meet link.

Use `preview: true` on update/cancel when a before/after proposal is requested.
It does not mutate. A fully specified authorized action may run directly.
For a nonrecurring event choose `scope: "event"`; for a returned recurring
occurrence choose `instance`, or `series` for its parent when requested.
Series detail/guest edits are supported; whole-series time shifts, recurrence
restructuring and “this and following” are not. Never replace an instance action
with a series action. Special/cancelled events or missing permissions fail clearly.

Time changes require both endpoints. Timed values use RFC3339 offsets and any
supplied time zone must agree. All-day changes use paired dates without a time
zone, with an exclusive end.

Set `send_updates` deliberately: `all` for authorized notifications to all
guests, `externalOnly` when requested, or `none` for no requested notifications.
These values request Google's behavior; they do not prove delivery or acceptance.

`CONFLICT` requires reading the event again and reassessing the change.
`WRITE_OUTCOME_UNKNOWN` means one mutation was attempted with at most one
read-only reconciliation. Preserve uncertainty: matching values do not establish
which attempt caused them or whether notifications were sent. Do not replay an
uncertain write or start a login/retry loop.

For connection errors follow the `gmail-reading` skill's connection guidance.
The backend owns eligible recovery within the task. Do not call separate login,
setup or diagnostic operations, inspect credentials, or reset them.
