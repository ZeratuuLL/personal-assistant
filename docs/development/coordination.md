# Implementation coordination

## Assignment

The orchestrator owns scheduling, integration, worktree/branch lifecycle, session
reuse and final checks. It delegates substantive work to the
[roles](../../agents/) rather than replacing their judgment.

Divide work by claim. Each assignment names its claim, accepted approach, inputs,
outputs, dependencies, owned files, checkout/branch, observable exit checks mapped
to the acceptance tests, shared-plan location, and user waivers. Include the scope
rule below. Derived node checks may evolve but cannot redefine acceptance.
Link the applicable [component guides](workflow.md#component-guides) in each
assignment and instruct the implementer to read them for the assigned work.

Route accompanying documentation findings to the user-facing agent, which owns
the affected guides together under [documentation changes](documentation.md#documentation-changes).

Schedule ready independent nodes concurrently, one writer per file. A node is ready
when prerequisites pass and required implementation dependencies have landed. Use
read-only discovery first when the actual surface has not been examined. Each
implementation node gets a separate worktree based on the feature branch; integrate
completed nodes in dependency order and clean up their worktrees/branches.

## Scope reports

Continue extra instances of the assigned claim and report them. Before taking on
a new claim, another owner's files, new authority/export/side effects, or a changed
approach, stop that part. Send evidence, the proposed change and dependency impact
to the orchestrator; continue unaffected work.

Scheduling within accepted claims, approach, contracts and ownership is ordinary
coordination. Changes to those, or to accepted work, return to the same planner
and reviewer before reassignment. Keep the same [plan](working-plans.md) current.
Changes to success criteria require
[human approval](acceptance-and-review.md#success-criteria-and-mentors).
Repeated scope discoveries or unreachable exit checks call for replanning, not
repeated assignments that complete nothing.

## Worker selection and retries

Use Opus for Claude Code coordination. Rate each implementation or fresh E2E task
low, medium or high from ambiguity, risk and previous attempts:

| Task rating | Claude (primary) | Codex (only when Claude is unavailable) |
| --- | --- | --- |
| Low | Sonnet (`sonnet`), high effort | Sol (`gpt-5.6-sol`), high effort |
| Medium | Opus (`opus`), high effort | Astra (`gpt-6-astra`), medium effort |
| High | Fable (`fable`), high effort | Astra (`gpt-6-astra`), high effort |

Use supported installed model versions. The rating governs initial assignments
and retries; the implementer persona sets no model/effort. Select settings while
loading that same role, following [role launch](agent-sessions.md#launch-a-role).
Mentor settings and availability follow [acceptance and review](acceptance-and-review.md#success-criteria-and-mentors).

Stay on Claude unless unavailable; return later assignments to Claude when it
returns, at their current tier. Return findings to the owning implementer session
while it can continue; record any new session/model and the reason.

After failure, diagnose and sharpen the assignment, then retry one tier higher on
the active provider ladder if feasible. After top-tier failure or evidence of bad
decomposition, return to the same planner and reviewer against unchanged success
criteria. Unexamined retries are not progress.

## Claude Code sessions

Use rolling `sonnet`, `opus` and `fable` aliases. Keep native background tasks
available so independent assignments can run concurrently. Scheduling and file
ownership remain the orchestrator's responsibility. Follow
[orchestrator startup](agent-sessions.md#orchestrator-startup) for invocation-scoped
lifetime and realtime human-input handling.

Do not launch a nested Claude CLI from Claude Code; use native delegation. Obtain
the hosting ID from `/status`; inspect that session's native worker traces to
verify response models. Do not report effort or permissions without evidence.
Launch/resume and authentication mechanics belong to [agent sessions](agent-sessions.md).
