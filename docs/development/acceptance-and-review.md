# Acceptance and review

Audience: development agents establishing success, planning complex work, or validating changes.

## Success criteria and mentors

Implementation work requiring a plan has two separate, sequential mentor
discussions. Fable proposes and Astra reviews in each stage when both are
available. Return review findings to Fable for revision and discussion in the
same sessions. Mentor confirmation is required at both stages, and explicit human
approval is also required for the success tests before stage 1 is complete. The
availability fallback below applies to both mentor roles.

The planning mentor holds the [planner](../../agents/planner.md) role and the
review mentor the [reviewer](../../agents/reviewer.md) role. The orchestrator
routes every exchange between them, and the main agent carries the human's
approval; see [execution flow](execution-flow.md).

### 1. Discuss, obtain human approval, and freeze the success tests

Fable first proposes only the tests that establish success, derived from the
human's requested outcome and explicit constraints. Astra reviews their coverage
of that request and whether their pass/fail meaning is unambiguous. Discuss and
revise those tests before starting feature/function design or task breakdown.
Give each required acceptance test a stable ID. State its setup and inputs,
action, expected observable result, pass/fail conditions, and evidence to retain.
Specify relevant units, boundaries, tolerances, deadlines, missing-data behavior,
and real-service requirements rather than leaving them to the implementer's
interpretation. A precise manual procedure or end-to-end scenario is acceptable
when an automated test is not yet available. Resolve competing interpretations
before implementation; words such as "robust" or "safe" alone are not tests.

After mentor review, present the proposed tests to the human before freezing them:
the orchestrator sends them to the main agent as a decision request, and the main
agent presents them.
Explain in plain language what each test proves, why it is needed for the requested
outcome, and what is deliberately outside the baseline. Link or include the full
pass/fail criteria so the human can review the actual requirements, not only a
summary. Invite corrections and resolve them with the same mentors. Do not infer
approval from silence, from the human's approval of the broad project, or from a
mentor verdict. The human approves the exact text to be frozen; the main agent
relays that approval and cannot give it. If a test's inputs,
expected results, thresholds, or pass/fail meaning change after presentation,
present the revised text again before freezing.

Only after explicit human approval, freeze the agreed acceptance baseline and
record its exact text, human approval, and mentor review outcome in the persistent
plan, tying the approval to the baseline's content digest. Do not begin the task
breakdown or implementation until this stage is complete. Adding, deleting,
replacing, or changing a required test, its inputs,
expected results, thresholds, or pass/fail meaning requires explicit human
approval, including when an existing test appears wrong or infeasible.
Present the proposed change and its reason; keep the baseline unchanged until
approval arrives. Mentor agreement and passing implementation tests do not
authorize a change. Additional implementation tests may help diagnose and verify
the work, but cannot redefine the baseline or introduce new acceptance gates.

### 2. Discuss the backward task breakdown

Only after the tests are settled and frozen, Fable proposes the features and
functions needed to pass them, then the numbered plan, DAG, and task list. Astra
reviews this separate proposal against the fixed tests: coverage, how each task
helps pass them, dependencies, and observable node checks. Return findings to
Fable and discuss revisions until this breakdown review is complete. Do not
assign implementation nodes before that discussion concludes.

Plan backward: fixed acceptance tests → features and functions needed to pass them →
implementation tasks and dependencies → the complete numbered plan, DAG, and
task list. Map each acceptance test to the work that will satisfy it and each node
to the test IDs it serves. The approach, functions, task breakdown, ownership, and
schedule may evolve while the required tests remain fixed. Discoveries that
require a different definition of success go to the human for approval.

Use Fable at extra-high effort as the planning mentor and Astra at extra-high
effort as the review mentor when available. The planning mentor drafts the
acceptance tests in the first discussion and the backward plan in the second;
the review mentor reviews each proposal in its respective stage. Keep one
accepted session per mentor throughout the effort, reusing its recorded session ID for criteria,
planning, execution questions, integrated review, fixes, and follow-ups. Do not
start a new mentor session, fork one, or reset its history for a new round.
Implementation workers and fresh task-only consumers remain separate roles.

If either model is unavailable, record the observed reason and let the other
mentor perform both planning and review; do not wait for two-model alignment or
claim a review by the unavailable model. This fallback does not replace the
human's approval of the success tests. Resume an established mentor's same
session when it returns. If that session cannot be resumed, use the other mentor
rather than replacing its session. If neither can continue, report the blockage
and retain the sessions and current work for resumption or human direction.
Mentors do not implement the changes they review.

During the success-test discussion, findings identify the requested outcome or
constraint and the missing or ambiguous pass condition. After the baseline is
frozen, planning and review ask how the work will pass those fixed tests. A blocking finding
identifies the test ID, expected result, observed failure or concrete gap in the
proposed approach, and evidence or a reproducible check. A subjective concern
alone is not a blocking finding. A concern outside the baseline is a proposed
change for the human, not an extra acceptance gate. Review fixes and later
changes in the same mentor sessions against the same baseline and record the
exact reviewed head and verdict. For documentation-only work, use
[documentation-only review](#documentation-only-review).

## Run the mentor discussions

The orchestrator uses the
[agent session commands](agent-sessions.md#planning-and-review-sessions) to
create the run directory, and launches or resumes each mentor in its role through
[Launch a role](agent-sessions.md#launch-a-role). Write the current stage's
brief there before each turn:

1. For success tests, supply the requested outcome and explicit constraints;
   request acceptance tests only. Pass the proposal to the review mentor, then
   return findings to the planning mentor until the mentors confirm the tests.
   Present the tests, their rationale, full pass/fail criteria, and exclusions to
   the human through the main agent; resolve feedback with the same mentors and
   obtain explicit human approval. Then record and freeze the approved baseline
   in the working plan, identified by its content digest. Follow the human-review
   and re-presentation rules in
   [stage 1](#1-discuss-obtain-human-approval-and-freeze-the-success-tests).
   Do not start task breakdown before this stage is complete.
2. For task breakdown, supply the frozen baseline and request features/functions,
   the numbered plan, DAG, and task list. Exchange review and revisions in the
   same sessions until the second stage is confirmed.
3. For review or replanning, supply the fixed test IDs, current plan, actual diff,
   base/head, observed results, and open failures. Request an explicit verdict
   against those tests. Assign implementation fixes to workers without changing
   the baseline.

Identify exact plan text by its content digest; keep briefs outside Git, and
leave responses in the native sessions as the
[session guide](agent-sessions.md#session-traces) describes.
Follow the session guide's completion, model, and prompt-audit checks before
accepting a session or continuing. A new round uses the existing mentor IDs.

## Documentation-only review

Edit directly, then request review of the human's requested changes and the
consistency of affected guidance from both mentors when available, or the
available mentor otherwise. Reviews may run concurrently. Initialize a mentor
only when the effort has no accepted session for that model; reuse those same
sessions for fixes and follow-ups. The
[documentation-only workflow](workflow.md#choose-the-change-process) defines the exemptions.
Use the [session commands and checks](agent-sessions.md#planning-and-review-sessions).

## Integrated review

The persistent review mentor reviews the integrated diff and must not implement
it. The orchestrator may triage findings and perform quick between-node checks,
but cannot substitute its own review for that independent verdict. It returns
each finding to the implementer session that owns the affected node, then
requests re-review in the same mentor session. A verdict
covers only the recorded head; re-review affected fixes and later changes. Follow
[review-record ownership](documentation.md#information-ownership).

## Fresh E2E task

Before opening a PR for any change other than documentation-only, complete this
validation. Fix failures and repeat with a fresh agent before filing the PR.
In complex implementation it is part of the orchestrator's final checks, after
the fixed acceptance tests pass and the integrated review approves; the
orchestrator gives the task to a fresh general-purpose agent, not to a dedicated
validator role.

Give a fresh agent with no inherited conversation only a realistic user task.
It must discover the applicable instructions and complete the task against real
behavior. Mocked, blocked, skipped, or unfinished work does not pass. A clear
login-required result validates the fallback boundary but is not task completion;
after human login, repeat the same fresh task. Documentation-only changes use
[documentation review](#documentation-only-review) instead.

Run exactly one fresh worker per attempt. Rate the task and take the provider,
model, and effort from
[worker selection and retries](coordination.md#worker-selection-and-retries):
Claude is the default, and Codex is used only when Claude is unavailable. Do not
run both.

From the active development checkout's root, create a new private run directory
for each attempt, even in the same shell:

```bash
umask 077
dev_run_dir=".dev/task-name/e2e-1"
mkdir -p "$(dirname "$dev_run_dir")"
mkdir "$dev_run_dir"
```

Write `task.md` there containing only the realistic user request: no implementation
context, plan, steps, commands, tool names, or skill hints. The launches below
keep only filtered metadata of the client's output, using the `codex_meta` and
`claude_meta` filters that the session guide defines and owns under
[session traces](agent-sessions.md#session-traces); in complex implementation
the orchestrator also
[registers the turn](agent-sessions.md#register-each-turn). Start one new
session, without resume or fork, from one of the two alternatives below. Both
write the same file names, because only one of them runs in an attempt.

### Alternative A: Claude worker (primary)

Set `claude_model` and `claude_effort` to the rated tier's values. Add only the
narrowly scoped `--allowedTools` required by the realistic task. When launching
below the repository root, add the root explicitly so Claude can complete
repository-wide edits. Keep prompts, reviewer packets, session notes, and
metadata files in the ignored development run directory; the response stays in
the native session. If the task must invoke a reviewer, allow the commands
needed to create a restricted subdirectory there and start that reviewer. The
standalone command is preferred. From a Claude Code orchestrator, pass the
unchanged realistic request to a fresh, non-fork worker at the rated model and
effort and apply the same acceptance checks; do not add implementation hints to
make it delegate successfully.

```bash
repo_root=$(git rev-parse --show-toplevel)
claude_model=replace-with-rated-model
claude_effort=replace-with-rated-effort
(
  claude -p --model "$claude_model" --effort "$claude_effort" \
    --permission-mode acceptEdits \
    --add-dir "$repo_root" --add-dir "$dev_run_dir" \
    --output-format stream-json --verbose < "$dev_run_dir/task.md"
  printf '%s\n' "$?" > "$dev_run_dir/e2e-1.status"
) | jq -cR --unbuffered "$claude_meta" > "$dev_run_dir/e2e-1.meta.jsonl"
mv "$dev_run_dir/e2e-1.status" "$dev_run_dir/e2e-1.exit"

jq -r 'select(.session_id) | .session_id' "$dev_run_dir/e2e-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/e2e.id"
```

After the non-interactive process finishes, a human can continue the saved
conversation from its recorded workspace:

```bash
claude --resume "$(cat "$dev_run_dir/e2e.id")"
```

### Alternative B: Codex worker (only when Claude is unavailable)

Set `codex_model` and `codex_effort` to the rated tier's values on the Codex
ladder.

```bash
codex_model=replace-with-rated-model
codex_effort=replace-with-rated-effort
(
  codex exec --approve-for-me --model "$codex_model" \
    -c "model_reasoning_effort=\"$codex_effort\"" --json - < "$dev_run_dir/task.md"
  printf '%s\n' "$?" > "$dev_run_dir/e2e-1.status"
) | jq -cR --unbuffered "$codex_meta" > "$dev_run_dir/e2e-1.meta.jsonl"
mv "$dev_run_dir/e2e-1.status" "$dev_run_dir/e2e-1.exit"

jq -r 'select(.thread_id) | .thread_id' "$dev_run_dir/e2e-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/e2e.id"
```

After the non-interactive process finishes, a human can continue the saved
conversation from its recorded workspace:

```bash
codex resume "$(cat "$dev_run_dir/e2e.id")"
```

### Accepting the run

`--approve-for-me` in alternative B retains automatic approval review with a
workspace-write sandbox. For either alternative, arrange required account access
and execution permissions; never bypass approvals to obtain a passing test.
Resolve sandbox or network restrictions before judging the feature. Require the
completion marker, and read the exit status and the metadata file, before
accepting the session. Before reading the answer in the native session, run the
first-message comparison from
[prompt channel and stdin isolation](agent-sessions.md#prompt-channel-and-stdin-isolation)
for the session, using the audit that matches the client that ran. Record the
observed result with the selected and the observed model and effort; a blocked
task is not a pass, and neither is a session whose first message is not the task
alone. After a failed run, diagnose it, fix the change or its guidance as
needed, and repeat with a fresh worker one tier higher on the ladder in use.
After the top tier fails, return to diagnosis and the same mentors, as
[worker selection and retries](coordination.md#worker-selection-and-retries)
describes.
