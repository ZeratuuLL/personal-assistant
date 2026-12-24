# Acceptance and review

## Success criteria and mentors

Complex code work has two sequential discussions: Fable/xhigh plans and
Astra/xhigh reviews each proposal. The orchestrator routes exchanges; mentors
do not implement. Reuse the same accepted sessions for all stages, fixes and
follow-ups; never fork, reset or replace one for a new round.

If one model is unavailable, record why and let the other existing mentor cover
both roles, disclosing self-review and never claiming the absent model's verdict.
Resume the established session when it returns. If it cannot resume, use the other
mentor; if neither can continue, report the blocker and retain work. This fallback
does not grant human approval. Explicit task waivers take precedence over stages.

### 1. Discuss, obtain human approval, and freeze the success tests

Before solution design, the planner proposes only user-facing, real-world
end-to-end tests derived from the user's requested outcomes. Exercise the normal
assistant flow against the actual services and data, including tool-owned login
fallback when needed. Each test has a stable ID, realistic setup/inputs, user
action, expected observable result, pass/fail conditions and evidence.

Verify variable provider results against the execution trace instead of inventing
expected offers, prices or responses. Synthetic identities, fixtures, mocks and
simulated services cannot establish acceptance or a real-world pass. Unit and
regression checks may support implementation and agent review; they do not belong
in the human approval table or replace real-world E2E execution.

Keep all other requirements and constraints in a separate list in the planning
document and carry that list into the PR description for the review agent.
Architecture, dependencies, credential storage, data handling and other internal
requirements are checked through planning and code review, not added as standalone
human acceptance tests. A user-visible effect of a requirement may still be
covered by a real-world E2E test.

The reviewer checks user-outcome coverage, real-world execution, ambiguity and
unnecessary acceptance tests. Resolve
findings in the same sessions, then main presents the exact success-test table
using the [human review format](#human-review-file). The human approves that table;
silence, project approval or a mentor verdict is insufficient. Revised text must
be presented again. Record approved text, its digest, human approval and mentor
outcome in the working plan before task breakdown or implementation.

Adding/removing/changing any required test, inputs, expectations, thresholds or
pass/fail meaning requires renewed human approval, even when a test seems wrong
or infeasible. Keep the baseline unchanged meanwhile. Additional implementation
checks may diagnose work but cannot create new acceptance gates.

#### Human review file

Give the human a Markdown file containing exactly one table, with these three
columns in this order:

| What to test | Why test it | Expected behavior / how to verify success |
| --- | --- | --- |
| Stable test ID, concrete inputs or setup, and action | The user outcome or requirement this verifies | Observable result and the evidence or comparison that establishes pass or fail |

The review file contains only this table: no heading, frontmatter,
surrounding prose, appendix or additional table. Put necessary boundaries,
thresholds, missing-data behavior and coverage exclusions in the relevant cells.
Keep rows concise and split independent user-facing behaviors into separate rows.
Every row must describe a real-world E2E test. Include the inputs and pass meaning
the human needs in the table itself; do not ask them to find those details in a
longer proposal or implementation document. Keep the separate requirements list
out of this table.

Human approval concerns this final success-test baseline. Scope matters here when
it changes required coverage or excludes a requested outcome. Architecture,
file ownership, assignments and the execution DAG stay in separate
agent-owned documents and follow mentor review; they are not separate human
approval gates. A supporting design document is not the human approval artifact.

### 2. Discuss the backward task breakdown

From the frozen tests, derive features/functions, approach, numbered tasks and an
acyclic dependency DAG. Map tests to work and nodes to test IDs; identify files,
owners, inputs/outputs, known unknowns and observable node checks. The reviewer
checks coverage and dependencies before assignments begin. Keep the separate
requirements list in the plan and map it to the affected work and review checks.
Changes to the plan follow [scope reports](coordination.md#scope-reports);
baseline changes return to the human rather than being hidden in node checks.

## Decision recommendations

The planner resolves routine choices and writes a concrete recommendation with
rationale into the proposal; the reviewer checks it. Do not send unselected
options to the human. If human input or further discovery is needed, recommend
the next step and explain why. Required human approvals remain unchanged.

## Run the mentor discussions

Keep a private numbered brief per turn in the existing run folder. For stage 1,
supply outcome/constraints and ask only for tests; for stage 2, supply the frozen
baseline and ask for the backward plan. For replanning/review, supply relevant
test IDs, current plan, actual base/head/diff, observed results and open failures.
Request an explicit verdict; identify exact proposed text by digest.
Link the applicable [component guides](workflow.md#component-guides) in the brief
and instruct the reviewer or planner to read them for the assigned work.

Use [role launches and session checks](agent-sessions.md#planning-and-review-sessions).
Briefs stay ignored, responses stay native, and subsequent rounds reuse mentor IDs.

## Documentation checks

The agent talking to the human checks its own documentation diff, affected links
and consistency. Regenerate/check native definitions when personas change.
No mentor or delegated work beyond any [fresh E2E task](#fresh-e2e-task) is
required; follow [workflow](workflow.md#choose-the-change-process).

## Integrated review

The persistent reviewer examines the actual integrated head against approved
scope, the user-facing acceptance baseline, the separate requirements list and
waivers. The reviewer owns verification of those other requirements through code
inspection and appropriate implementation checks; their absence from the human
test table does not waive them. Blocking findings identify the test or requirement,
expected behavior, actual defect and reproducible evidence. Suggestions and
out-of-scope concerns are separate proposals, not new gates.

The orchestrator returns fixes to their original implementer and obtains review
of affected later changes in the same reviewer session. A verdict covers only its
identified head. Record findings, disposition and verdict in the PR. The
orchestrator directly observes final acceptance results; worker claims alone do
not establish completion.

## Published acceptance context

When a human-approved baseline applies, publish the approved success-test table
in the PR description, with its existing approval reference and digest. Include
any human-approved amendments, waivers or accepted blocked outcomes. This is the
handoff to the GitHub reviewer; ignored `.dev/` files are not available there.
Update the published baseline only after the required human approval.

Include a separate requirements list in the PR description, carried forward from
the planning document, so the review agent can assess every requirement outside
the human acceptance table. Keep these requirements distinct from the live E2E
criteria and their observed results.

Keep results separate from the criteria. For each test ID, give the observed
outcome, tested commit and evidence reference. Identify evidence the remote
reviewer cannot access; keep private inputs and raw provider results out of the PR.
Documentation-only work states that a human test baseline is not applicable and
reports its documentation checks instead; this creates no new approval gate.

The GitHub reviewer reads this context and passes it to review agents. Assess the
implementation and reported results against the published criteria and approved
exceptions, alongside functional, design and problem-list review. If an expected
baseline is missing, report that acceptance cannot be assessed. Missing evidence
remains unverified; do not invent criteria or claim to have run tests from a pass
claim alone. A published approval reference records the reported human decision;
the reviewer must not claim to have independently verified a private conversation.

## Fresh E2E task

Before a PR changing code or agent behavior instructions, use judgment to
identify the core user tasks the change could materially affect, limited to the
affected workflows. After required acceptance/review, give each task to one fresh
general-purpose worker with no inherited conversation,
implementation context, plan, commands, tools or skill hints. Use exactly one
provider per attempt under [worker selection](coordination.md#worker-selection-and-retries).
Ordinary documentation work uses the checks above.

Create a new private run folder for each attempt and write only the request to
`task.md`. Define the metadata filters from [session traces](agent-sessions.md#session-traces)
and register complex-work turns under [turn registration](agent-sessions.md#register-each-turn).

```bash
umask 077
dev_run_dir=".dev/task-name/e2e-1"
mkdir -p "$(dirname "$dev_run_dir")"
mkdir "$dev_run_dir"
```

### Alternative A: Codex worker (primary)

Set `codex_model=gpt-6.2-sol` and `codex_effort=medium` under
[worker selection](coordination.md#worker-selection-and-retries):

```bash
(
  codex exec --approve-for-me --model "$codex_model" \
    -c "model_reasoning_effort=\"$codex_effort\"" --json - < "$dev_run_dir/task.md"
  printf '%s\n' "$?" > "$dev_run_dir/e2e-1.status"
) | jq -cR --unbuffered "$codex_meta" > "$dev_run_dir/e2e-1.meta.jsonl"
mv "$dev_run_dir/e2e-1.status" "$dev_run_dir/e2e-1.exit"
jq -r 'select(.thread_id) | .thread_id' "$dev_run_dir/e2e-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/e2e.id"
```

### Alternative B: Claude worker (only when Codex is unavailable)

Set `claude_model=opus` and `claude_effort=high` under
[worker selection](coordination.md#worker-selection-and-retries). Add only task-required
`--allowedTools`; `acceptEdits` alone does not grant shell commands. From Claude
Code, delegate natively to a fresh, non-fork worker with the unchanged task rather
than launching a nested CLI.

```bash
repo_root=$(git rev-parse --show-toplevel)
(
  claude -p --model "$claude_model" --effort "$claude_effort" \
    --permission-mode acceptEdits --add-dir "$repo_root" --add-dir "$dev_run_dir" \
    --output-format stream-json --verbose < "$dev_run_dir/task.md"
  printf '%s\n' "$?" > "$dev_run_dir/e2e-1.status"
) | jq -cR --unbuffered "$claude_meta" > "$dev_run_dir/e2e-1.meta.jsonl"
mv "$dev_run_dir/e2e-1.status" "$dev_run_dir/e2e-1.exit"
jq -r 'select(.session_id) | .session_id' "$dev_run_dir/e2e-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/e2e.id"
```

### Accepting the run

Require the completion marker, actual exit status, native final result and
[first-message audit](agent-sessions.md#prompt-channel-and-stdin-isolation).
Record observed models/effort and what the worker actually accomplished. Mocked,
blocked, skipped or unfinished work is not a pass; login-required is a boundary
result, not task completion. Arrange access through normal approvals, never bypass
them to pass. Diagnose failures, fix code or guidance, and follow the
[worker retry rules](coordination.md#worker-selection-and-retries) with a fresh
worker for each run.

After the run ends, a human may continue it from the recorded workspace using
`claude --resume "$(cat "$dev_run_dir/e2e.id")"` or
`codex resume "$(cat "$dev_run_dir/e2e.id")"`, for the client that ran.
