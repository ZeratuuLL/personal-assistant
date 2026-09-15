# Calendar invitation management review

Reference spec: `docs/plans/google-calendar-invitations.md`, **GCI-1**.

- Base: `f7d1ee09bdd636a5c40531eab9893181c2084aac`.
- Reviewed head: `c43a76b7c8b313d87e3a374995c25633c26ae213`.
- Reviewer: Claude Code, independent of implementation, read-only Plan mode.
- Verdict: **No blocking findings** at the exact head and spec above.
- Local branch: `codex/google-calendar-invitations`. This records the pre-PR review;
  the user subsequently authorized PR publication and a post-PR review, not merge.
- Raw transcripts, session metadata and private live output are outside Git.

## Scope and findings

The reviewer inspected the actual diff, invitation module, Calendar actor checks,
CLI wiring, docs and tests against GCI-1. Verified primary-calendar identity before
trusting attendee self, self-specific RSVP/comment confirmation, conditional
mutation/no-replay handling, sparse cancellation results, guest permissions and
hidden roster checks, and the explicitly unsent proposal boundary.

One nonblocking observation concerned repeated normalization and retaining raw
objects alongside normalized output. No change made: raw attendee values are
needed to preserve full existing notes/metadata on writes, while normalization
validates types and produces bounded display data. The small repeated validation
is not a correctness issue. The baseline Keychain test change was confirmed to
be test-only and a valid single-interrupt simulation rather than weakened cleanup
assertions.

## Verification

- **129 Google tests passed**, including 20 new invitation tests through generated
  SDK requests and the bounded executor with synthetic HTTP. Duration: 6.520 s.
- `npm run check` passed. `git diff --check` passed.
- A fresh independent consumer used the documented skills and ordinary CLI at
  reviewed head for real Calendar list, attendee inspection, a new-time proposal,
  decline preview, organizer cancellation preview and readback. All needed calls
  succeeded without reauthorization or credential changes.
- Attendee inspection reported two accepted responses. The proposal explicitly
  reported NOT SENT; neither preview submitted a mutation. Subsequent get calls
  confirmed unchanged etags, event status, intervals and guest responses.
- The only list/get representation difference was a provider-returned link's
  optional display-timezone query parameter; event identity was identical. No
  link was reconstructed or replaced by an invented URL.
- Initial sandbox access to the shared uv cache failed; the identical normal
  command succeeded with execution permission. Two parallel readbacks encountered
  the documented device lock (BUSY); the identical sequential read succeeded.
  These were execution/locking responses, not authentication failures.

## Accepted verification limits

**The user accepted the live test flow for PR submission on 2026-09-14.**
Actual invitee-account RSVP writes, provider-side attendee-only merge behavior,
response note preservation/clearing and cancellation have not been exercised live.
Neither mocked HTTP nor dry-runs establish those behaviors on Google's service.
These remain disclosed limits, not claims of passing unexecuted tests; the user
has accepted the completed flow without requiring further live mutations.

The user rejected the proposed secondary-calendar/self-invite test and instead
authorized a clearly labelled test invitation on the profile's primary calendar
to one explicitly supplied recipient, asking that recipient to accept. The exact
account, recipient, title and time remain in the local authorization record. The
fresh consumer created exactly one invitation and verified it through ordinary
get/attendees reads. List, freebusy, create, get and attendees all exited 0. The
recipient initially has needsAction (awaiting reply); notifications were requested
with sendUpdates=all. Readback matched the requested test title, description,
interval and sole recipient. The event remained active for the recipient to respond.
This does not authorize editing the recipient's RSVP or replying to unrelated
invitations. The rejected secondary-calendar test must not be executed. Own-account
RSVP mutation and cancellation verification remain separate untested paths.

Native time-proposal sending/retrieval is absent from Google's documented API.
This increment provides an unsent draft and Calendar UI handoff. Browser fallback
is an optional, unanswered user preference, not an implemented capability.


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


The replacement recipient subsequently declined; an ordinary live attendee read
returned `declined` with complete coverage and no note. The user confirmed both
the first acceptance and the replacement decline were correct, considered the
test passed, and authorized filing a PR and requesting code review. The prior
request for additional live test authorization is no longer a PR readiness gate.
See `google-workspace-pr.md` for the separate review of the complete PR diff.
