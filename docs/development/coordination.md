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

The orchestrator and every Claude implementation worker use Opus (`opus`) at
`high` effort. Do not assign Sonnet or Fable to a worker, including on retries.

The fresh E2E worker uses Sol at `medium` effort. When Codex is
unavailable, use Opus at `high` effort instead.

Rate each task low, medium or high based on ambiguity, risk and previous attempts.
The rating selects the Codex implementation fallback only when Claude is unavailable.

| Task rating | Codex fallback |
| --- | --- |
| Low | Sol, high effort |
| Medium | Astra, medium effort |
| High | Astra, high effort |

Name models without version numbers. Claude takes the rolling aliases directly.
Codex has no unversioned aliases, so resolve a Codex name at each launch to the
newest listed model of that name and pass it with `--model`; record the resolved ID:

```bash
codex_name=sol   # or astra
codex_model=$(jq -r --arg n "$codex_name" '[.models[]
  | select(.visibility == "list" and (.slug | test("^gpt-[0-9.]+-" + $n + "$")))]
  | max_by(.slug | capture("^gpt-(?<v>[0-9.]+)-").v | split(".") | map(tonumber))
  | .slug' "${CODEX_HOME:-$HOME/.codex}/models_cache.json")
```

Use supported installed model versions. The implementer persona sets the Claude
model and effort; select Codex fallback settings when loading that role under
[role launch](agent-sessions.md#launch-a-role).
Mentor settings and availability follow [acceptance and review](acceptance-and-review.md#success-criteria-and-mentors).

Keep implementation on Claude unless it is unavailable; return later assignments
to Claude when it returns. Return findings to the owning implementer session
while it can continue; record any new session/model and the reason.

After failure, diagnose and sharpen the assignment, then retry with Opus at
`high` effort. For Codex retries, raise the task rating one level. If Opus fails, the highest Codex tier fails, or the task breakdown
proves faulty, return to the same planner and reviewer with unchanged success
criteria.

## Claude Code sessions

Use rolling `opus` and `fable` aliases. Keep native background tasks
available so independent assignments can run concurrently. Scheduling and file
ownership remain the orchestrator's responsibility. Follow
[orchestrator startup](agent-sessions.md#orchestrator-startup) for invocation-scoped
lifetime and realtime human-input handling.

Do not launch a nested Claude CLI from Claude Code; use native delegation. Obtain
the hosting ID from `/status`; inspect that session's native worker traces to
verify response models. Do not report effort or permissions without evidence.
Launch/resume and authentication mechanics belong to [agent sessions](agent-sessions.md).
