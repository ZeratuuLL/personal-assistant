# Working plans and evidence

Audience: development agents maintaining complex efforts and their working records.

Complex work uses one persistent plan in `.dev/<task>/` inside the active
feature branch's integration worktree. For work performed directly on an isolated
development branch, use `.dev/<task>/` in that branch's checkout. Do not put the
plan in the `main` checkout or create separate authoritative plans in subtask
worktrees. Give workers access to the shared plan and identify its location in
each assignment. Private storage outside the checkout remains an option when
required for sensitive content or shared coordination; identify that single
location explicitly.

In complex implementation the orchestrator maintains the plan, and it is the
authoritative current state of the effort. The main agent keeps the human's
intent and decisions; it does not keep a second copy of the plan or mirror its
status, and asks the orchestrator when it needs progress.

The plan belongs to the development effort but remains ignored and untracked;
it is not committed to the development branch. Ignored files are local to a
checkout, remain there across branch switches, and are not carried into clones or
new worktrees. Before switching that checkout away from the development effort,
transfer or remove its plan. When moving work, explicitly transfer the current
plan to the new active development checkout,
update its location in assignments, and retire the old copy as an authoritative
source. Small changes update an existing owner and do not create a plan for ceremony. The plan is the shared
working source for the whole effort, including investigations, implementation,
review fixes, and verification; conversation memory is not its substitute.

Start with the overall objective, scope and non-goals. Follow the two sequential [mentor discussions](acceptance-and-review.md#success-criteria-and-mentors):
first complete the success-test discussion, obtain human approval, and freeze its
acceptance baseline; then complete the separate task-breakdown discussion. Do not
combine these into one proposal and review. Record the baseline's exact text, the
human's approval tied to its content digest, and the mentor review outcome.
Record a task-specific human instruction, such as a waived stage, in the entry
document as well; it applies to that effort only.
Refine the same plan as evidence reveals more work, using numbered sections and
subsections such as `1`, `1.1`, and `1.1.1`. Each section states the specific
problem it solves and how it contributes to its parent and the overall objective.
It includes the task breakdown, current status, dependencies, fixed acceptance
test IDs, and derived node checks. Keep the acceptance baseline distinct from
the evolving implementation plan. Record the chosen approach, relevant rationale,
unresolved questions, and verification evidence where they apply. For assigned
work, include its owner and session ID, inputs, outputs, file scope, and enough
current context
and next steps for another worker to resume without reconstructing the conversation.
Parent sections may summarize and link to that detail in their children.

Keep an entry document with the overall objective, fixed acceptance baseline and
its recorded human approval,
test-to-feature-to-task mapping, mentor session IDs, section navigation, progress,
and remaining work. The model decides whether the plan needs one file or several,
when to extract subsections into documents or nested folders, and when to combine
or reorganize them. There are no fixed file-count, length, or depth thresholds.
Use relative paths for links within the plan; when restructuring, repair affected
incoming and outgoing links and navigation.

The persistent plan includes an explicit execution DAG as its authoritative task
and dependency structure. Numbered sections organize problems and context; their
nesting or document order does not establish execution dependencies. Link each
executable task to its section and record its dependency edges and status in the
plan. Keep the DAG current when adding, splitting, or reorganizing tasks, and
check that dependency changes preserve acyclicity. The entry document shows or
links to the current DAG and identifies ready, running, blocked, and completed
nodes so workers can find available work without reading every section.

A node is ready when all prerequisites have passed their acceptance checks and
required outputs are available; implementation nodes also require their
dependencies to have landed in the feature branch. Schedule ready independent
nodes concurrently wherever worker capacity, file ownership, and integration
constraints permit. After completion or a dependency change, recompute which
nodes are ready. A shared parent section does not require sequential execution,
and tasks in different sections may still depend on one another.

The initial sections and DAG are provisional, not a fixed set of containers or
nodes. Add a subsection only when its problem logically serves that parent's
purpose. Newly discovered work with a distinct or cross-cutting purpose may
create a new first-level section and new DAG nodes, even when it fits none of the
existing sections. Missing nodes may require substantial changes to the DAG;
this is allowed, not limited to expanding existing nodes. Reorder, renumber,
regroup, split, or combine sections as needed, and update affected links,
dependencies, assignments, and readiness together. Keep the overall objective
and remaining work visible through the restructuring. Apply the [scope and replanning rules](coordination.md) before authorizing expanded work. Before switching tasks, after
resolving a discovered problem, at handoff or resumption, and before declaring
completion, update and consult the relevant section and its parent context,
including the entry document. Record what passed, what remains, and the next
work to take up. Completing a subsection does not complete its parent; check the
parent's mapped acceptance tests and remaining tasks before closing it.

Exploratory drafts, alternatives, disagreements, raw transcripts, model and effort
metadata, and session IDs remain in resumable provider sessions and ignored
`.dev/<task>/` run folders, outside Git. Keep private user data outside checkouts.
Identify exact plan text during discussion by a digest of the private
plan; never add revision ledgers or debate chronology to the plan.

## Task event log

The plan says where an effort stands; the task event log says how it got there.
During complex implementation the orchestrator appends one short event for each
coordination step, so that a later diagnosis does not depend on a worktree or plan
that has since been removed. The orchestrator is the only writer: other roles
report concise context to it, and it records the event. Run the helper from any
checkout of this repository:

```bash
npm run task:log -- TASK EVENT --summary '...' \
  [--actor ROLE] [--session ID] [--node NODE] \
  [--model OBSERVED] [--effort OBSERVED] [--evidence REF]
```

`TASK` is the effort's task ID and `EVENT` is the kind of event. Use one stable
task ID for the whole effort, such as its plan folder's name. Each run appends
one JSON line with a UTC timestamp to
`.dev/tasks/<task-id>/events.jsonl` under the main checkout, even when run from a
linked worktree. This is the one working record kept in the main checkout; the
plan itself stays in the integration worktree.

Record these events as they happen:

- assignments and handoffs;
- session starts and resumes;
- decisions, including a task-specific human instruction such as a waived stage;
- discoveries and replans;
- reviews and their verdicts;
- retries and failures;
- blockers;
- verification, including final checks;
- completion.

Keep each summary short and factual. Refer to sessions, DAG nodes, evidence, and
commits by ID or path instead of copying their content. Give the model and effort
only as observed, and omit them when they are unknown. Never record raw private
user prompts, secrets, credentials, authenticated state, or private results; the
helper does not redact anything.

The log is chronological history, not a second state tracker. Read the plan for
current status, and do not copy the log into the plan or have the main agent
mirror it. It is also not native tracing: nothing records events automatically.
The orchestrator's role instructions tell it to invoke the helper, so a missing
event means only that none was recorded.

## Retire working records

Plans, reviews, handoffs, and run evidence are development records, not
documentation. Before the pull request merges, move anything durable to its
owner: review findings, disposition, and verdict to the pull request, and
generalized learning to `docs/development/lessons-learned.md`. When the change merges, or is
abandoned and no longer needed for diagnosis, delete these records together with
its worktree and branch; do not archive them.

The [task event log](#task-event-log) is the one exception. It lives in the main
checkout so that it survives removal of the worktrees, branches, and working plan,
and it stays there until the human removes it. Do not delete it during cleanup,
and do not copy plans, reviews, transcripts, or other working records into its
folder to keep them.

Before the final merge, or before work completes without a merge or is abandoned,
merge enduring requirements and rationale into their owners, generalize reusable
lessons, and delete the working plan folder. Keep plan files untracked throughout
the effort and verify that none are staged or included in the final diff.
Active coordination that must survive another checkout or device belongs in the
pull request or another task-tracking system, not in a tracked development file.
Review findings and verdicts live in the pull request and identify the reviewed
commit.
