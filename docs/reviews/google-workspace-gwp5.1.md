# Google Workspace GWP-5.1 review and acceptance

Reference: [plan/spec GWP-5.1](../plans/google-workspace-profiles.md).
Local branch: `codex/google-workspace-profiles`. No PR, push or merge.

## Independent review

- Reviewer: Claude Code; review-only participant, no implementation authorship.
- Reviewed head: `3dc414a317934e48a62fecb5e08353cf1194ee1d`.
- Prior reviewed head: `4a9d5d9b2494722d26b0f8cab5bbc8a1c9065d23`.
- GWP-5.1 source commit: `563fcfae82ca2c3a415f87725de42b8c2581713a`.
- Verdict: **No blocking findings**, explicitly confirmed for the exact reviewed head and GWP-5.1 after inspecting the comment-only follow-up diff. Both reviewer turns exited successfully with no tool permission denials.
- Two non-blocking notes were resolved by clarifying the Python/native diagnostic boundary and the defensive deletion-confirmation guard. Native fd redirection remains an accepted optional follow-up; parent output is bounded and never echoed, and no live failure was observed.
- The commit saving this record changes documentation only; the verdict applies to the reviewed code/spec identified above.
- The earlier native Keychain deadline finding led to the jointly agreed bounded-helper correction. Cleanup now preserves old selection and uncertain candidates; cancellation starts no further native operation. Corrupt saved material retains auth-login recovery guidance.
- Raw outputs, provider session IDs, absolute workspace paths and process handles remain in local scratch outside Git.

## Verification

All 109 Google tests passed on the integrated tree, including real SDK construction with synthetic HTTP and 15 native-helper/cleanup regressions. `npm run check` and `git diff --check` passed. The earlier full repository suite passed 311 tests with 89 optional skips; no TypeScript source changed afterward. Three Google skills passed validation.

Human consent for the selected `lifeng_wei` profile completed through Chrome. Official scope/account verification, OS Keychain persistence and v2 promotion succeeded. A fresh consumer then used only the documented skills and normal interface on the final code, sequentially, with the saved login:

| Live operation | Result |
| --- | --- |
| Gmail literal search, September 1–13, 2026, Los Angeles time | Exit 0; zero matches; complete coverage |
| Primary Calendar, September 14–20, same timezone | Exit 0; 11 events; complete coverage |
| Newest message in the Gmail interval, limit 1 | Exit 0; one result; continuation disclosed |
| Read returned message | Exit 0; readable decoded body; no truncation or warnings |
| Read returned thread | Exit 0; one message; complete, readable body |
| Read an existing event and preview a title edit | Both exit 0; current etag accepted; exactly the title changed in the preview; dates, attendees and etag preserved |

No new consent or credential changes were needed after the helper update. Earlier live acceptance also passed combined date/keyword/from/to filters, label discovery (23), free/busy, and a concrete event-creation dry-run. Initial sandbox uv-cache restrictions required normal execution permissions; concurrent calls returned actionable BUSY and the sequential retry passed.

After goal resumption, the independent consumer also exercised the normal edit
preview against a real nonrecurring event. Calendar list, event read and
`edit --dry-run` all exited 0, using the returned ID/current quoted etag,
`scope=event` and `send-updates=none`. The preview appended a synthetic suffix to
the title and changed exactly one field; both states preserved start, end,
attendees and etag. The response explicitly reported `dryRun: true`. No real
mutation occurred, and private event details are omitted here. Code was unchanged
from the reviewed head; this adds read-only acceptance evidence, not write proof.

## Live create/edit acceptance

The user subsequently requested a real personal calendar entry, superseding the
proposed synthetic test event. The independent consumer used only the documented
skills and ordinary interface: duplicate/availability checks, creation of the
requested nonrecurring event, conditional editing of its requested location and
concise description, then a final read. Every command exited 0. Creation and
editing returned confirmed outcomes; the edit changed only description/location,
advanced the etag, and preserved the requested title, dates and timezone. The
final read matched the edited etag and every requested field. No attendees or
conference were added, notification mode was explicitly `none`, and there were
no uncertain outcomes or mutation retries. This is real provider create/edit
acceptance, in addition to the earlier read and preview checks. Private event
content, identifiers and email booking references are omitted from this record.

No code changed after the recorded Claude review. The final acceptance updates
only this evidence record and the spec's status.

## Remaining verification limits

A second real account has not been supplied. Windows native-store behavior and OS-dialog dismissal have not been live-tested. The spec explicitly retains uncertain candidate metadata, defers orphan cleanup and states the abrupt-parent-crash limitation. Private account content and provider identifiers are omitted from this record.
