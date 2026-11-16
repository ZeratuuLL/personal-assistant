# Implementation coordination

Audience: the orchestrator, and specialists working on an assignment it issued.

This document owns the repository procedure for assignment, scope, and retries in
complex implementation. Role responsibilities and connections are owned by the
role sources ([orchestrator](../../agents/orchestrator.md),
[planner](../../agents/planner.md), [implementer](../../agents/implementer.md),
[reviewer](../../agents/reviewer.md)) and explained in the
[execution flow](execution-flow.md).

The orchestrator applies this whole document. A planner, implementer, or reviewer
works the assignment it was given and follows [scope reports](#scope-reports). It
reports to the orchestrator that assigned it; it does not start another
orchestrator, launch specialists of its own, or open a second plan.

## Assignment

The orchestrator owns the DAG, worktree and branch lifecycle, assignments, session
IDs and their reuse, model
and effort selection, retries, integration, review requests, the
[task event log](working-plans.md#task-event-log) with its registration of every
launch and resume turn except the boundaries of its own, which the main agent
registers, and final
validation. It does not implement, and it does not replace the planner's,
implementer's, or reviewer's judgment with its own. It delegates complex implementation nodes with a reviewed technical
approach, file scope, dependencies, and fixed acceptance test IDs. Parallelize only
independent work and keep each file under one writer at a time. Verify integrated
behavior and use a fresh end-to-end consumer rather than relying on worker reports
alone.

Break work down by claim rather than by size. Each node states one claim with an
observable exit check derived from the fixed acceptance tests, its inputs and
outputs, owned files, and known unknowns.
Node acceptance checks and exit checks are derived implementation checks: they
may evolve with the plan and gate their own node, but cannot change the fixed
acceptance baseline or add acceptance requirements.
When the size of a node depends on evidence nobody has examined, first assign a
read-only discovery node that enumerates the actual surface, then derive the
implementation nodes from that enumeration.

## Scope reports

Workers never expand their scope. Within an assignment, a worker proceeds on
detail inside its claim and reports when the same claim has more instances than
expected. Before taking on a new claim, another owner's files, or new authority,
data export or side effects, the worker stops that thread and reports to the
orchestrator with the evidence, the proposed node change and its dependency
impact; it continues only in-scope work meanwhile. Every assignment repeats this
rule.

The orchestrator maintains the same persistent plan throughout the effort, with
node status and open scope reports. Discoveries and replanning update that plan
instead of replacing it with a disconnected plan for the latest problem.
Scheduling that leaves claims, approach, contracts, and ownership unchanged, such
as reordering ready nodes, reassigning a node, or dividing the remaining
instances of one claim, is ordinary coordination: the orchestrator applies it and
tells the affected workers. A discovery beyond an assignment, and any change to
the approach, contracts, ownership or merged work, goes to the same mentors: the
planning mentor revises the plan against the unchanged acceptance tests, and the
review mentor checks that revision before the orchestrator updates the plan and
issues assignments. Changing those tests
requires human approval under [acceptance and review](acceptance-and-review.md#success-criteria-and-mentors). The same kind of scope report from
two nodes, or
an exit check that proves unreachable, means the decomposition is wrong. Judge
progress by completed parts of a claim, each committed and reported; a node that
completes nothing across several reports needs orchestrator review.

## Worker selection and retries

Select worker model and effort according to ambiguity, risk, and the result of
earlier attempts. Use Opus for Claude Code coordination and Fable at extra-high
effort for implementation. End-to-end execution is covered by
[acceptance and review](acceptance-and-review.md#fresh-e2e-task).
For persistent mentor roles and availability fallback, see
[acceptance and review](acceptance-and-review.md#success-criteria-and-mentors).
Each role source records that role's default model and effort for each client.
Select a different model or effort directly for a retry; do not add an agent
definition for model selection alone. Codex Astra at extra-high effort may also provide additional
worker capacity when more than three workers would otherwise run in parallel;
implementation workers are separate from the mentor sessions.
Return review findings and further work on a node to the implementer session that
owns it while that session can continue; when a retry moves the node to another
model, record the new session and the reason.
A failed attempt is evidence: diagnose it, sharpen
the assignment or DAG, and, when the task still appears feasible, retry along
this ladder: Claude at a stronger model or effort, then Codex Sol, then Codex
Astra at extra-high effort. After
repeated execution failures or evidence that the decomposition is wrong, pause
affected execution and return to the same mentors. The planning mentor revises
the approach to pass the unchanged acceptance tests; the review mentor checks
that approach before nodes are reassigned. Do not count fixed retry limits or
unexamined repeated attempts as progress.

## Claude Code sessions

The role sources set each role's Claude Code model and effort. Use the rolling
`opus` and `fable` aliases rather than pinning release names.
Normal alias resolution to the current model is expected, not an unexpected model
substitution.

Start the Claude Code session that hosts complex development with autonomous
background tasks disabled, so that the orchestrator controls scheduling and file
ownership while multiple agents share a checkout:

```bash
CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 claude
```

Follow the [complex-change workflow](workflow.md#choose-the-change-process): the
main agent supervises, the orchestrator delegates implementation to separate
workers, and it reuses the persistent mentors for planning and review. Run
assigned CLI sessions as background
commands. Mentors use Plan mode for planning and review. Do not launch a nested
`claude` process from a Claude Code session.

Record the hosting session's ID from `/status`, then locate only that session's worker
transcripts and inspect their response models:

```bash
claude_session_id=replace-with-recorded-session-id
claude_session_dir=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" \
  -type d -path "*/$claude_session_id" -print -quit)
test -n "$claude_session_dir" || { echo "Claude session not found" >&2; exit 1; }
for meta in "$claude_session_dir"/subagents/*.meta.json; do
  transcript=${meta%.meta.json}.jsonl
  jq -c 'select(.type == "assistant") | {model: .message.model}' "$transcript"
done
```

The transcript reports the model; do not claim an effort level that was not
observed or recorded. For hard work, treat substantive implementation performed by
the main agent or the orchestrator, or self-review by the implementer, as a
workflow failure: reassign the implementation node to a separate worker and
return review to the persistent review mentor.
