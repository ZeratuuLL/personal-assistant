# Working plans and evidence

## Working plan

Keep one ignored plan under the active integration checkout's `.dev/<task>/`, not
in main or subtask worktrees. The orchestrator owns it; main holds user intent and
decisions without mirroring execution state. Small direct changes need no plan.
Transfer the authoritative plan explicitly if moving checkouts; ignored files
are not carried into other clones/worktrees.

The entry document identifies objective, scope, approved acceptance text and its
digest/human approval (or explicit waiver), mentor IDs, approach, test-to-work
mapping, current DAG/status, open issues, evidence and next work. Each node states
its claim, owner/session, files, inputs/outputs, dependencies and observable checks.
Keep requirements outside the user-facing acceptance tests in a separate list,
carried into the PR description for
[agent review](acceptance-and-review.md#integrated-review).

Update the same plan on assignments, discoveries, decisions and completion, before
handoff/resumption and before declaring success. Recompute readiness after changes;
all dependencies must pass, and implementation dependencies must have landed.
Numbered sections organize context; only explicit DAG edges establish execution
order. Keep it acyclic and apply [scope rules](coordination.md#scope-reports).

Split or combine plan sections as useful, without fixed size/depth quotas or a
second plan. Repair links when reorganizing and check parent objectives before
closing a subsection. Keep approved criteria distinct from evolving node checks.
Store briefs and metadata privately in `.dev/`; detailed responses remain in native
sessions. Keep secrets, authenticated state and private user data outside checkouts.

## Task event log

The plan owns current state; `.dev/tasks/<task-id>/events.jsonl` in the **main
checkout** owns chronological notes and execution references, surviving worktree
cleanup. Use one stable task ID, one active writer and one append at a time.
The orchestrator writes while active; specialists report to it. Main writes only
its orchestrator's dispatch and finish, following [startup](#orchestrator-startup).

### Notes

```bash
npm run task:log -- TASK EVENT --summary TEXT \
  [--actor ROLE] [--session ID] [--node NODE] \
  [--model OBSERVED] [--effort OBSERVED] [--evidence REF]
```

Record assignments, decisions/waivers, discoveries/replans, review verdicts,
retries/failures, blockers/gaps, verification and completion as they occur.
Summaries are short facts with IDs/paths, never copied prompts, responses, tool
arguments/output, credentials or private results. The helper does not redact.
Model/effort are observed values; omit unknowns.

### Execution index

One execution is one prompt-bearing launch or resume, with a task-unique ID; a
session may contain many executions. Opening/inspecting it alone is not one.

```bash
npm run task:log -- TASK dispatch --execution X \
  --from CLIENT:SESSION --to CLIENT:SESSION|CLIENT:new --role ROLE \
  [--after X] --summary TEXT
npm run task:log -- TASK bind --execution X \
  --session CLIENT:SESSION --trace PATH --start turn:ID|uuid:ID
npm run task:log -- TASK finish --execution X \
  --end ordinal:N|uuid:ID --outcome completed|failed|cancelled [--exit-code N]
```

`CLIENT` is `claude` or `codex`; `CLIENT:new` means first launch. Optional `--actor`
defaults to `orchestrator` and records the writer, not authority. Dispatch occurs
before invocation, bind when the actual native input exists, finish after its
terminal result. Repeat `--after` for finished predecessors whose results are
handed over; timestamps/session reuse alone do not establish causation.

- Each append has its actual UTC time; line order establishes event sequence.
  Native timestamps remain separate observations. Never fabricate retroactive
  dispatches/times; earlier history remains explicitly unindexed.
- Native sessions are the only detailed trace. Choose exact boundaries by
  identity; never use a latest-record guess. Do not overlap turns in a session.
  [Session mechanics](agent-sessions.md#register-each-turn) owns selector choice.
- A failed/cancelled turn with native records ends at its last record **within
  that execution**, and is partial. Later resumes must not change that boundary.
  A launch without native records uses `finish --execution X --no-trace
  --outcome failed --summary TEXT`, an explicit coverage gap.
- Completed work with unresolved references stays open with a gap note; never
  mark it failed merely to close registration. Delegated children need their own
  references; a parent ID alone cannot cover them. Unobserved child traces are gaps.
- Registration is explicit, not interception. Missing entries do not prove that
  nothing happened. Do not copy or reconstruct native files to repair references.

### Orchestrator startup

Main dispatches with `--actor main` immediately before launch/resume and passes
the task/execution IDs. Its writer ownership then stops. The orchestrator's first
execution record binds its actual input; it alone writes while active. It returns
its execution ID and native references without finishing itself. After it stops,
main resolves the actual terminal record and finishes with `--actor main`.

The registration correctly stays open during orchestration. No polling, readiness
handshake or duplicate state is required. Unresolved boundaries stay open with a
note; missing dispatches are unindexed history, never added afterwards. Commands
follow the ordinary lifecycle above; [startup mechanics](agent-sessions.md#orchestrator-startup)
explains how to apply it at the handoff.

### Read the index

```bash
npm run task:trace -- TASK [--json]
npm run task:trace -- TASK --session CLIENT:SESSION --trace PATH
```

The first reconstructs ordered handoffs/joins and validates native references;
the second lists boundary candidates for one exact session. Both emit metadata
and diagnostics, not transcript content. Exit status:

| Code | Meaning |
| --- | --- |
| 0 | Every indexed registration is valid and closed; valid partial cancellations, failures and declared no-trace gaps may still exist. |
| 1 | Missing/malformed/conflicting index, open registration, or missing/damaged/mismatched native references. |
| 2 | Usage error. |

Coverage and execution outcomes are separate from validity. Unchanged legacy
rows are reported unindexed without failing validation. Removed/reformatted
native sessions are reference faults; do not copy transcripts into the log.

## Retire working records

Before completion, move durable requirements to their owners, review findings and
exact-head verdicts to the PR, and general learning to lessons learned. Delete
disposable plans/review packets/run evidence when the effort merges, completes
without merging or is abandoned and no longer needed for diagnosis; never commit
or archive them. Retire the feature checkout/branch after merge. Coordination that
must survive devices belongs in the PR or task tracker.

The task event log stays in main until the human removes it. Never use its folder
to retain other working records. Cleanup never edits, moves or deletes native
provider sessions; the index continues pointing to their original locations.
