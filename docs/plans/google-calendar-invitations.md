# Google Calendar invitation management

Revision: GCI-1. Status: implemented; user accepted the live invitation test flow and authorized a PR on 2026-09-14. Verification limits below remain explicit.

## Objective and context

Extend GWP-5.1's profile-aware official Google SDK tools to inspect invitation
responses, reply as the selected account, cancel organizer events, and prepare
alternative-time proposals. A profile remains the same source-scoped alias used
for airline/hotel accounts. No new authentication scopes or dependencies.

Relevant code: `packages/google_workspace/calendar_events.py`, `cli.py`,
`operations.py`, `transport.py`; documented interfaces in
`skills/calendar-events/SKILL.md`, `skills/meeting-scheduling/SKILL.md`, and
`docs/google-workspace.md`. Existing list/get return attendee responseStatus and
existing edit supports preserving RSVP when changing membership/time/details.

## Expected behavior and scope

- `calendar attendees --calendar ID --event ID` returns organizer, visible guests,
  accepted/tentative/declined/needsAction/unknown counts, available response notes,
  optional/resource/additional-guest attributes and raw asyncOperation when present,
  verified account's own response,
  guest permissions and explicit guest-list coverage. Counts describe returned
  attendee entries, not headcount or guaranteed attendance. Hidden/omitted guests
  must not be reported as no guests or a complete roster.
- `calendar respond --calendar ID --event ID --etag ETAG --scope event|instance|series
  --response accepted|tentative|declined --send-updates all|externalOnly|none`
  updates only the selected account's own RSVP. Optional `--comment TEXT` or
  `--clear-comment`; unspecified comment preserved. `--dry-run` returns a concrete
  before/after preview without mutation. Notes are visible to other invitees;
  they are not private messages to the organizer.
- RSVP requires confirmed write access, the verified account's primary calendar
  copy (calendar metadata primary=true and id matching verified account), exactly one
  self=true attendee with valid email, and a non-organizer invitation. That
  attendee may use an alias: authoritative self on the proven primary copy, not
  a guessed alias/email equivalence, selects the reply identity. Reject resource
  self entries, duplicate attendee emails and multiple self entries. Calendar
  `self` refers to the calendar copy, so neither a shared calendar nor an alias
  guess can authorize a reply for another person. Mismatches fail actionably.
- `calendar cancel` takes the same target/etag/scope/send-updates/dry-run flags.
  It cancels only an ordinary, active organizer copy on a writable calendar.
  An attendee declines instead. `instance` cancels one occurrence; `series`
  targets the exact parent, never implicitly substituted. No deletion of unrelated
  calendars or events, and no implicit restoration.
- Existing event editing remains the organizer reschedule/member-management path.
  Confirm event actor permissions in addition to calendar write access. Guests
  may edit shared details only when explicitly allowed by guestsCanModify; guest
  additions require invite permission or modify permission, guest removals require
  modify permission. The organizer cannot be removed and a full visible roster is
  required for membership changes. Retained guests keep RSVP/comments/metadata.
- `calendar propose-time --calendar ID --event ID --scope event|instance --start
  RFC3339 --end RFC3339 --timezone IANA [--comment TEXT]` is read-only. It returns
  original and proposed times, organizer, an editable plain-text proposal and the
  actual event link, with `sent=false` and `nativeProposalSupported=false`.
  It accepts only a participant's non-organizer timed invitation and exact scope.
  Native Google proposals do not support all-day events or >200 guests; hidden
  roster means native eligibility is unknown. No automatic availability claim.
  Use existing freebusy before recommending a new slot.

## API design and alternatives

Use existing generated `events.get`/`calendarList.get` and conditional
`events.patch`, preserving the shared deadline, profile isolation, native secure
store, bounded transport, no redirects and no write retries.

RSVP body contains `attendeesOmitted: true` and one attendee with email,
responseStatus and optional comment. It does not replace the other guest entries.
This special provider mechanism is necessary because ordinary PATCH arrays replace
arrays. Preview overlays only the selected attendee. Response confirmation matches
that exact person's response and requested note, not merely attendee membership.
A dedicated comparator requires matching preflight self email and self=true,
responseStatus, and any explicitly requested comment/clear; no email-only fallback
is used if Google cannot confirm that identity. Attendee Profile IDs are omitted
as unneeded implementation data.

Cancellation uses the documented writable `status: cancelled` PATCH field; this
fits the existing conditional mutation transport and can confirm a returned
cancelled event. DELETE would require separate empty-response handling without
adding needed behavior. Confirmation of cancellation may accept a sparse cancelled
resource with matching ID/status; full details are not guaranteed after cancellation. Existing _event_time(None)
already returns None; normalize_event accepts absent times. Use that behavior and
add explicit sparse cancelled response/reconciliation tests, without a second
normalizer or inventing missing fields. Refuse an already-cancelled preflight.

One mutation attempt with If-Match. A preflight stale etag or provider 412 returns
CONFLICT without replay. An incomplete/ambiguous response triggers at most one
reconciliation GET and remains WRITE_OUTCOME_UNKNOWN even when intended values are
observed. Delivery and other guests' receipt/acceptance are never claimed from a
successful write. A privateCopy cannot establish invite propagation and is refused
for reply/cancel/proposal operations.

The pinned Calendar discovery Event schema and method list expose no native
proposed-time field or method. Google documents that feature in its UI. Therefore
the proposal operation explicitly prepares text and a manual submission link; it
never patches event times, changes RSVP, disguises a note as a native proposal, or
sends Gmail. Browser automation/native proposal submission and Gmail sending are
outside this API-only increment. Gmail remains read-only.

References checked 2026-09-14:
- [Event resource, attendee response/omission/status and permissions](https://developers.google.com/workspace/calendar/api/v3/reference/events)
- [Conditional partial updates and notification values](https://developers.google.com/workspace/calendar/api/v3/reference/events/patch)
- [Google's native proposal and reply-note UI](https://support.google.com/calendar/answer/37135?hl=en)

## Non-goals and constraints

No batch auto-decline, changing someone else's RSVP, guessed addresses, delegated
RSVP, ownership transfer, event import, attachment edits, recurrence rule edits,
whole-series time shifts or this-and-following. No email invitations/notes sent to
others during development unless specifically authorized for a concrete test.
Do not change unrelated real meetings for acceptance. Missing inputs are not a
reason to weaken validation or claim live writes passed.

## Implementation and verification

1. Persist jointly aligned plan/spec before source changes.
2. Add normalized invitation data, typed invitation operations and actor checks;
   wire CLI validation/dispatch/rendering. Reuse bounded infrastructure.
3. Add meaningful generated-SDK regression cases for self identity, exact body,
   unchanged guests/comments, omission/hidden roster, duplicate/missing self,
   primary/shared calendars, organizer restrictions, scope, etag, notifications,
   sparse cancellation, proposal non-mutation and uncertainty/reconciliation.
4. Update skills/user docs and run `uv run --frozen python -m unittest discover
   -s packages/google_workspace -p 'test_*.py'` and `npm run check`.
5. Fresh independent consumer uses only documented skill/ordinary CLI for a
   realistic live attendee read/proposal/RSVP preview against an available invitation.
   Live mutation acceptance requires a sufficiently specified authorized event;
   record reads/previews separately from actual RSVP/cancellation writes.
6. Claude Code reviews actual final diff against this revision and actual evidence.
   Resolve findings; save reviewed commit, verdict and gaps in a tracked record.
   The user authorized publishing a PR after accepting the live invitation test
   flow. Request independent Claude Code review of its exact base/head and both
   specs. No merge is authorized.

## Acceptance and risks

Every command uses explicit source/profile/calendar. Reads have useful concise
text and consistent JSON; inputs fail before authentication where possible. No
ambiguous participant, hidden guest list, stale event or changed provider response
can cause an unrelated reply or mutation replay. Notes disclose audience. Proposal
output cannot be mistaken for submission. Existing Gmail/Calendar behavior remains
covered. Recorded evidence must distinguish deterministic, preview and live writes.

Recovery: inspect current event on CONFLICT/WRITE_OUTCOME_UNKNOWN; never blindly
replay. Changes stay on an isolated local branch. Existing credentials and profile
metadata are untouched. Platform/second-account limitations from GWP-5.1 remain.

## Joint discussion and evidence

Root Codex proposed the initial design and verified the official schema has no
native proposal operation. Claude independently verified the pinned schema and
endorsed the API boundaries and cancellation PATCH choice. Claude requested an
explicit symmetric actor rule, RSVP-specific response verification, and sparse
cancellation handling. Codex accepted these requirements and corrected one factual
point: existing `_event_time(None)` already permits missing cancellation times.
Regression cases will prove that path rather than add a duplicate normalizer.
On alias handling, both checks are needed: verified primary calendar identity,
then provider self on that copy (which may name an alias). `self` on an arbitrary
shared calendar is insufficient. Raw asyncOperation is included without guessing
its meaning; attendee Profile IDs are excluded. Root Codex aligns with GCI-1 as
written. Claude explicitly aligned with this exact GCI-1 revision after inspecting the
corrections; no remaining planning blockers. Both providers align before source changes.
Raw sessions/absolute workspaces/private data remain in local scratch outside Git.

## Implementation evidence

The four typed operations, richer attendee output, and existing-edit guest
permission checks are implemented. Reply writes explicitly carry an existing
note and verify it as well as the requested RSVP, so omitted `--comment` preserves
it without relying on ambiguous nested merge behavior.

The first baseline run exposed a pre-existing race in a Keychain cancellation
test: mocking the shared `time.sleep` to raise repeatedly could interrupt
subprocess reaping too. The test now injects one interrupt, like the adjacent
cancellation test, and verifies the child is reaped and state retained. Runtime
credential handling was not changed.

Validation: 129 Google tests passed, including 20 new invitation cases through
the actual generated SDK and bounded HTTP executor (synthetic HTTP). Typecheck
passed. Source formatting check passed. A fresh consumer's live reads/proposals/
reply and cancellation previews and independent Claude review are in progress.
Own-account RSVP and cancellation writes have not been tested live; deterministic
fixtures and previews do not establish those writes. They are retained as
verification limits under the user-accepted PR readiness decision below.

## Final review and current acceptance status

Claude Code reviewed implementation head
`c43a76b7c8b313d87e3a374995c25633c26ae213` against GCI-1 and found no blockers.
The fresh consumer verified real attendee reads and proposal/reply/cancellation
previews, then unchanged event data/etags. Normal execution permission and one
sequential retry after BUSY were needed; no credential reset occurred.
[Review and evidence](../reviews/google-calendar-invitations-gci1.md).

Implementation and the pre-PR independent code review are complete. The user
accepted the completed invitation/response flow for PR submission, without claiming
that every mutation path was exercised live. Native Google time-proposal submission
is outside this API-only increment; the tool prepares an explicitly unsent draft.


## Authorized invitation send acceptance

The user replaced the proposed secondary-calendar test with an explicitly
authorized, clearly labelled test invitation on the selected primary calendar to
one supplied recipient. A fresh consumer completed ordinary list/freebusy/create/
get/attendees calls, all exit 0. Creation and readback matched; the recipient
response is initially needsAction. Notifications requested with sendUpdates=all.
The rejected secondary-calendar test was not performed, and no guest RSVP was
edited. The invitation remained active for the recipient response. This establishes live
invitation creation and attendee-status reads, not the still-separate own-account
RSVP/cancellation write paths. See the review record for the evidence boundary.


Follow-up live response verification: after the recipient replied, an ordinary
`calendar attendees` call exited 0 and observed `accepted`, changed from the
initial `needsAction`, with complete attendee coverage. This verifies that the
organizer can read an actual recipient response. No RSVP was fabricated or
changed by the assistant, and the test event remains active.


A subsequent user-authorized live guest replacement removed the accepted test
recipient and added the newly specified recipient. Ordinary get/conditional edit/
attendees calls all exited 0. The edit changed only attendee membership, requested
notifications, and advanced the etag. Readback confirmed exactly the new guest
with needsAction and complete coverage. No unrelated event was changed.


## User acceptance and PR submission

A final ordinary attendee read observed the replacement recipient's `declined`
response, with complete coverage and no response note. Together with the first
recipient's observed `accepted` response, this verifies both real reply states
after live invitation creation and guest replacement. The user confirmed both
observations were correct, explicitly considered the test passed, and authorized
a PR and code review on 2026-09-14. This acceptance replaces the earlier pending
request for additional test authorization; no further live mutation is required
for this PR's acceptance gate.

Verification limits remain factual: the assistant has not performed a real
invitee-account RSVP write, note change/clear, or cancellation in this increment.
Those paths have generated-SDK regression coverage and live previews where
available. Native new-time submission is not exposed by the API and remains an
explicitly unsent proposal/Calendar UI handoff. The active test event is left in
place; submitting the PR does not authorize cancellation.

The PR includes the underlying GWP-5.1 Google SDK/profile implementation and this
GCI-1 invitation increment. Post-PR review must cover the full diff against main,
not only the invitation increment. Review status and exact base/head will be
recorded in `docs/reviews/google-workspace-pr.md`.
