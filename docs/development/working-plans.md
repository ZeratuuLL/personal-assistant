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

Exploratory drafts, alternatives, disagreements, model and effort
metadata, and session IDs remain in resumable provider sessions and ignored
`.dev/<task>/` run folders, outside Git. Raw transcripts remain only in the
clients' own session storage and are not copied into run folders. Keep private
user data outside checkouts.
Identify exact plan text during discussion by a digest of the private
plan; never add revision ledgers or debate chronology to the plan.

## Task event log

The plan says where an effort stands; the task event log says how it got there.
During complex implementation the orchestrator keeps it, so that a later
diagnosis does not depend on a worktree or plan that has since been removed. It
holds two kinds of record: short notes on coordination steps, and an
[execution index](#execution-index) that ties every launch and resume turn to
the native session that ran it. The log has one active writer at a time, which
appends one record at a time. The orchestrator writes the notes and the
specialists' execution records: other roles report concise context to it, and it
records the event. The main agent writes only the two boundary records of the
orchestrator's own launch or resume, before it starts and after it stops, as
described under [orchestrator startup](#orchestrator-startup).

The log is `.dev/tasks/<task-id>/events.jsonl` under the main checkout, even when
a command runs from a linked worktree. Each record is one JSON line with a UTC
timestamp taken when it is appended, and the order of the lines is the sequence.
Use one stable task ID for the whole effort, such as its plan folder's name. This
is the one working record kept in the main checkout; the plan itself stays in
the integration worktree.

### Notes

```bash
npm run task:log -- TASK EVENT --summary '...' \
  [--actor ROLE] [--session ID] [--node NODE] \
  [--model OBSERVED] [--effort OBSERVED] [--evidence REF]
```

`EVENT` is the kind of event. Record these as they happen:

- assignments;
- decisions, including a task-specific human instruction such as a waived stage;
- discoveries and replans;
- reviews and their verdicts;
- retries and failures;
- blockers, and trace gaps that no execution record expresses;
- verification, including final checks;
- completion.

Keep each summary short and factual. Refer to sessions, DAG nodes, evidence, and
commits by ID or path instead of copying their content. Give the model and effort
only as observed, and omit them when they are unknown.

### Execution index

An execution is one dispatched turn: a single launch of a new session, or a
single resume of an existing one, in which a prompt is actually sent. Opening,
inspecting, or reusing a session without sending it a prompt is not an
execution. A session ID names a conversation; an execution ID names one turn of
it. Register every launch and resume turn, including one that fails, with three
records:

```bash
npm run task:log -- TASK dispatch --execution X \
  --from CLIENT:SESSION --to CLIENT:SESSION|CLIENT:new --role ROLE \
  [--after X] --summary TEXT

npm run task:log -- TASK bind --execution X \
  --session CLIENT:SESSION --trace PATH --start turn:ID|uuid:ID

npm run task:log -- TASK finish --execution X \
  --end ordinal:N|uuid:ID --outcome completed|failed|cancelled [--exit-code N]
```

`X` is an execution ID you choose, unique within the task, such as `planner-2`.
`CLIENT` is `claude` or `codex`, and `CLIENT:new` stands for a first launch whose
session does not exist yet. Each of the three accepts `--actor ROLE`, which
defaults to `orchestrator`. It names the role that actually wrote the record and
confers no authority.

- **Dispatch** is appended immediately before the client is invoked. It records
  which session hands work to which, the destination's role, and, by its
  timestamp and position, when and in what order. It states intent.
- **Bind** is appended once the native input exists. It records the session that
  actually received the turn, that session's trace file, and the exact record at
  which the turn starts: `turn:` with a Codex turn ID, or `uuid:` with a Claude
  input record. A resume binds to the session it was dispatched to.
- **Finish** is appended after the terminal result is observed. It records the
  exact terminal record, `ordinal:` for the completion record of that Codex turn
  or `uuid:` for the final assistant record of the Claude response, and the
  outcome.
- **`--after`** names an earlier finished execution whose result this turn
  carries; repeat it when a turn joins several results. Order and causation come
  only from what was recorded: do not infer an edge from timestamps or from a
  session being reused.

Do not overlap two dispatched turns in one session. The step-by-step procedure
around a real launch, and how to choose exact boundaries, are in
[agent sessions](agent-sessions.md#register-each-turn).

The index is a set of references, not a trace:

- **Native sessions are the only detailed trace.** The index holds identifiers,
  boundaries, timestamps, outcomes, and short summaries. Never copy a transcript,
  prompt, response, tool argument, or tool output into the index, the plan, or a
  run folder, and do not build a second store or telemetry beside it. Never
  record raw private user prompts, secrets, credentials, authenticated state, or
  private results; the helper does not redact anything.
- **Boundaries are chosen by identity.** A missing boundary is never replaced
  with another turn or with whatever is latest.
- **Timestamps stay distinct.** A record's timestamp says when it was appended;
  times read from native records are observations of the trace.
- **Outcome and reference are separate facts.** A failed or cancelled turn that
  wrote native records is finished at its explicit last record and is a partial
  trace. When a launch failed without producing any native record, close the
  execution with
  `finish --execution X --no-trace --outcome failed --summary TEXT`: a reported
  trace gap, not a claim that nothing started. A turn that did its work but whose
  reference cannot be resolved stays open with a note about the gap; it is never
  closed as failed.
- **Native children need their own coverage.** A delegated child is indexed only
  through its own session and trace; a parent session ID alone does not cover
  it. A child trace that the client does not expose, or that was not observed,
  is recorded as an explicit gap.
- **Registration is explicit.** These are boundary records a role appends, not
  interception of what clients do. An absent record means only that none was
  appended and cannot prove that nothing happened.

### Orchestrator startup

The orchestrator cannot register its own dispatch before it exists, or its own
finish while it is still running, so the main agent writes those two records and
the log passes from one writer to the other:

1. Before launching or resuming the orchestrator, the main agent appends the
   dispatch with `--actor main`, from its own session to `CLIENT:new` or to the
   exact orchestrator session being reused, with `--role orchestrator`. It
   passes the task ID and that execution ID in the assignment, and writes
   nothing more to the log until the orchestrator's invocation has stopped.
2. The orchestrator's first execution record binds that execution to its own
   actual session, trace file, and input record. From then on it alone writes the
   notes and the specialists' execution records. It does not finish its own
   startup execution; when it stops, it returns the execution ID and the native
   references it observed, without transcript content.
3. After the orchestrator's invocation has actually ended, the main agent
   resolves the terminal record, or the last record of a failed or cancelled
   turn, and appends the finish with `--actor main`.

The startup execution stays open while the orchestrator is active, and
reconstruction reports it as open. That is its true state: the main agent does
not poll, wait for a readiness signal, or keep its own copy of the
orchestrator's state, and no lock or other mechanism is involved.

When a native reference cannot be established, the active writer records the gap
in a note and leaves the registration open. `--no-trace --outcome failed` is
only for a launch that failed without producing any native record; never mark
completed work as failed in order to close a registration. An orchestrator that
was started without a dispatched execution is unindexed history, and nobody adds
a dispatch for it afterwards. The commands are in
[agent sessions](agent-sessions.md#orchestrator-startup).

### Read the index

```bash
npm run task:trace -- TASK [--json]
npm run task:trace -- TASK --session CLIENT:SESSION --trace PATH
```

The first form reconstructs the ordered handoffs, bindings, outcomes, and joins,
and checks every reference against its native session. Its exit status reports
whether the registrations are valid, which is separate from how the executions
turned out:

- **0**: every indexed execution is finished and its registration is valid. A
  failed or cancelled execution, a partial trace closed at a last-record
  boundary, and a gap closed with `--no-trace` are all valid closed
  registrations.
- **1**: the index is missing, a record is malformed or conflicts with another,
  an execution is still unbound or unfinished, or a native file is missing,
  damaged, or no longer matches its reference.
- **2**: usage error.

The second form lists the boundary candidates
of one named session so that exact selectors can be chosen. Both read only
indexed or explicitly named session files and print metadata and diagnostics,
never content.

Records written before an effort used the index are legacy unindexed history.
They are kept unchanged and reported as such, without failing the check: their
dispatch times and causal edges are unknown unless evidence from that time
establishes them. Never add a
record afterwards with an invented timestamp, or claim a handoff retroactively.

A client may remove or reformat its sessions, which breaks references.
Reconstruction then reports the limitation; it is not repaired by copying or
recreating a transcript.

The log is chronological history, not a second state tracker. Read the plan for
current status, and do not copy the log into the plan or have the main agent
mirror it. The orchestrator's role instructions tell it to invoke the helper.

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
folder to keep them. The clients' own session storage is not a working record of
this repository: cleanup never deletes, moves, or edits it, and the index keeps
pointing into it.

Before the final merge, or before work completes without a merge or is abandoned,
merge enduring requirements and rationale into their owners, generalize reusable
lessons, and delete the working plan folder. Keep plan files untracked throughout
the effort and verify that none are staged or included in the final diff.
Active coordination that must survive another checkout or device belongs in the
pull request or another task-tracking system, not in a tracked development file.
Review findings and verdicts live in the pull request and identify the reviewed
commit.
