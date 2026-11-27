# Development practices

Audience: development agents changing this repository. Task agents using an
existing capability follow its skill instead.

Copyable commands: [development CLI reference](development-cli.md).

## Before editing

1. Locate the repository root and read its `AGENTS.md` or `CLAUDE.md` entry file.
2. Read this document and [lessons learned](lessons-learned.md).
3. Read the authoritative documents for the files being changed, including any
   applicable local instructions and, when present, temporary plans in `.dev/`
   or the active pull request.
4. Surface contradictions instead of resolving them according to whichever file
   was read last. Repository guidance cannot override higher-priority instructions.

Repository-wide rules apply throughout the tree. Local guidance may specialize
them and may depart only where a broader rule explicitly permits an exception.
Add paired local `AGENTS.md` and `CLAUDE.md` routing files only for distinct local
rules or a demonstrated discovery failure; do not duplicate policy into them.

## Principles

1. **Centralized credentials and tool-owned fallback.** Use shared, replaceable
   credential management. For browser access, prefer a logged-in session, then
   saved credentials with automated login, then manual login. The tool owns that
   fallback; the calling agent does not build a competing recovery loop. Keychain
   is the current macOS choice. Keep passwords, verification codes, tokens, and
   other secrets out of chat, logs, and Git. Authenticated state is set up per
   device and never copied between devices. See [saved state](device-local-state.md).

2. **Private state stays outside checkouts.** Credentials, authenticated sessions,
   user records, caches, captures, and generated user results
   belong in protected device or cloud storage, not a branch or worktree. Tests use
   isolated state in working folders. Ignored `.dev/` may contain disposable non-sensitive
   drafts and development session records; it is not secure storage. Keep
   credentials, authenticated state, and private user data out of those records.

3. **Isolate changes and preserve uncertainty.** Work on a separate branch or
   worktree. Never silently substitute identities, select conflicting state by
   timestamp, replay an uncertain write or credential submission, infer success
   from incomplete evidence, or erase an established user preference merely to
   simplify implementation. Storage, authentication, retrieval, delivery, and
   acceptance are separate claims.

4. **Match orchestration to task complexity.** Execute simple, low-risk implementation tasks
   directly; do not add a formal plan or separate review merely for ceremony.
   Documentation-only changes revise explanatory or development guidance without
   changing executable behavior or task-execution instructions such as skills.
   For these changes, edit directly and request automatic review
   from both mentors when available, or the available mentor otherwise. Reuse
   their sessions to review fixes and follow-ups. A formal plan, DAG, delegated
   implementation, separate worktrees, and fresh end-to-end agent are not required
   for documentation-only changes. Keep changes on a separate branch and check
   the diff, links, and consistency of the affected guidance.

   For harder implementation work, the main agent is an orchestrator, task
   assigner, and quick integration gate rather than an implementer or its own
   final reviewer. Before implementation, complete the two sequential
   [mentor discussions](#success-criteria-and-mentors): first draft and review
   the success tests with mentors, present them and their rationale to the human,
   and freeze them only after the human approves; then derive and review the task
   breakdown needed to pass them. Keep the persistent plan described in
   [Active work and evidence](#active-work-and-evidence).
   Express execution dependencies as an explicit directed acyclic graph (DAG)
   whose nodes identify dependencies, assigned worker, inputs, outputs, file scope,
   and acceptance checks. Create a feature branch in a disposable integration
   worktree. Create a separate subtask branch and worktree for each implementation
   node, based on the feature branch after its dependencies have landed, and give
   every worker its exact checkout and assignment. Independent nodes may run
   concurrently. After a node passes its acceptance checks, merge its subtask
   branch directly into the feature branch in dependency order; these internal
   merges do not require pull requests.

   Use Opus for Claude Code coordination. The orchestrator subjectively rates each
   implementation or fresh end-to-end worker task as low, medium or high from its
   ambiguity, risk, and the result of earlier attempts, then assigns that tier's
   model and effort. The persistent mentor roles and availability fallback are
   defined below. Select the model directly; a separate agent definition is
   unnecessary for model selection alone. Implementation workers are separate from
   the mentor sessions.

   | Task rating | Claude (primary) | Codex (only when Claude is unavailable) |
   | --- | --- | --- |
   | Low | Sonnet, high effort | Sol, high effort |
   | Medium | Opus, high effort | Astra, medium effort |
   | High | Fable, high effort | Astra, high effort |

   Stay on the Claude ladder unless Claude is unavailable; then use the Codex ladder
   for the same ratings. When Claude becomes available again, later assignments
   return to the Claude ladder at their current tier. A failed attempt is evidence:
   diagnose it, sharpen the assignment, and, when the task still appears feasible,
   retry it one tier higher on the ladder in use. After the top tier fails, or on
   evidence that the decomposition is wrong, pause affected execution for diagnosis
   and return to the same mentors. The planning mentor revises the approach to pass
   the unchanged acceptance tests; the review mentor checks that approach before nodes are
   reassigned. Do not count fixed retry limits or unexamined repeated attempts as
   progress.

   Assign review of the integrated diff to the persistent review mentor, which
   must not implement the change. The orchestrator may triage
   findings and perform quick between-node checks, but it does not substitute its
   own review for that independent verdict. A verdict covers only the recorded
   head; re-review affected fixes and later changes. After all nodes are integrated,
   require the fixed acceptance tests to pass and the mentor review to approve,
   then open a pull request from
   the feature branch to `main`. Leave it open for the human to merge after its
   required checks and approvals pass. Remove merged subtask branches and
   worktrees as their nodes finish; remove the feature worktree and branch after
   the pull request merges,
   and discard the effort's plans and reviews with them (see
   [Active work and evidence](#active-work-and-evidence)). On
   recognized failure, cancel the task, stop workers, and remove or retain the
   isolated work only as needed for diagnosis; never merge a failed result into
   `main`.

5. **Use a fresh end-to-end task before a PR.** Give a fresh agent with no inherited
   conversation only a realistic user task: no implementation context or tool
   hints. It must discover the applicable instructions and complete the task
   against real behavior. Documentation-only changes follow the simpler review
   path in principle 4. Mocked, blocked,
   skipped, or unfinished work does not pass. Fix failures and repeat the task with
   another fresh agent before filing the PR. A clear login-required result validates
   the fallback boundary but is not task completion; after human login, repeat the
   same fresh task.

6. **Never create or use temporary folders.** Use ordinary working folders for
   development, testing, and debugging under the repository's ignored `.dev/`
   folder. Put integration and subtask worktrees in `.dev/worktrees/<branch>/`
   under the main checkout. These folders remain untracked and uncommitted;
   do not use system temporary directories or temporary-directory APIs.
   Private state still follows principle 2.

## Success criteria and mentors

Implementation work requiring a plan has two separate, sequential mentor
discussions. Fable proposes and Astra reviews in each stage when both are
available. Return review findings to Fable for revision and discussion in the
same sessions. Mentor confirmation is required at both stages, and explicit human
approval is also required for the success tests before stage 1 is complete. The
availability fallback below applies to both mentor roles.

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

After mentor review, present the proposed tests to the human before freezing them.
Explain in plain language what each test proves, why it is needed for the requested
outcome, and what is deliberately outside the baseline. Link or include the full
pass/fail criteria so the human can review the actual requirements, not only a
summary. Invite corrections and resolve them with the same mentors. Do not infer
approval from silence, from the human's approval of the broad project, or from a
mentor verdict. The human approves the exact text to be frozen. If a test's inputs,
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
exact reviewed head and verdict. For documentation-only work, review against the
human's requested changes and the consistency of the affected guidance; no
separate acceptance-plan ceremony is needed.

## Execution and investigation

Start simple investigations with concrete attempts through the ordinary flow
before adding diagnostic tooling. State the failure, the question being tested,
and what the investigation established.

The orchestrator owns the DAG, worktree and branch lifecycle, assignments, model
and effort selection, retries, integration, review requests, and independent
validation. It delegates complex implementation nodes with a reviewed technical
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

Workers never expand their scope. Within an assignment, a worker proceeds on
detail inside its claim and reports when the same claim has more instances than
expected. Before taking on a new claim, another owner's files, or new authority,
data export or side effects, the worker stops that thread and reports to the
orchestrator with the evidence, the proposed node change and its dependency
impact; it continues only in-scope work meanwhile. Every assignment repeats this
rule.

The orchestrator maintains the same persistent plan throughout the effort, with
node status and open scope reports. Discoveries and replanning update that plan
instead of replacing it with a disconnected plan for the latest problem. It
applies local changes, such as adding, splitting or reordering nodes, and tells
the affected workers. Changes to contracts, ownership or merged work go through
the same mentors, using the unchanged acceptance tests. Changing those tests
requires human approval as described above. The same kind of scope report from
two nodes, or
an exit check that proves unreachable, means the decomposition is wrong. Judge
progress by completed parts of a claim, each committed and reported; a node that
completes nothing across several reports needs orchestrator review.

## Information ownership

Each rule, public contract, durable decision, and current fact has one authoritative
owner. Other files link to it or give one short necessary reminder. Put rationale
at the narrowest surface that governs the choice; do not create a separate decision
history.

| Information | Authoritative owner |
| --- | --- |
| Agent bootstrap and reading routes | Equivalent root `AGENTS.md` and `CLAUDE.md`; paired local routing only when justified |
| Human introduction | Root `README.md`, retaining its concise three-link role |
| Repository workflow, documentation rules, overrides, and artifact lifecycle | This document |
| Copyable development commands | `docs/development-cli.md` |
| Cross-integration design principles | `docs/skill-design.md` |
| Task execution, authorization, preferences, and task-time limits | `skills/<capability>/SKILL.md` and its references |
| Concise capability and provider overview | `docs/capabilities.md` |
| Detailed setup, storage, recovery, and public utility contracts | One designated integration or storage guide |
| Component architecture, interfaces, maintenance invariants, build, and verification | Component README; implementation-local rationale beside code |
| Executable expectations and curated regression input | Tests and fixtures beside their consumers |
| Temporary plans, handoffs, and work inventories | Ignored `.dev/` or private storage outside the checkout |
| Generalized historical learning | `docs/lessons-learned.md` only |
| Exploration, cross-agent discussion, session metadata, and raw review evidence | Provider sessions and ignored `.dev/<task>/` run folders; private user data stays outside checkouts |
| Review findings, disposition, reviewed commit, and final verdict | Pull request |

Every document declares its audience. A document serving more than one audience
uses headed sections that identify each reader so a linked reader knows where to
stop. Code, tests, documentation, fixtures, and observed execution provide
different evidence; disagreement is a defect to investigate, not an automatic
precedence rule. Normative intent comes from its authorized owner, while current
behavior descriptions must be checked against implementation and relevant
observation.

## Active work and evidence

Complex work uses one persistent plan in `.dev/<task>/` inside the active
feature branch's integration worktree. For work performed directly on an isolated
development branch, use `.dev/<task>/` in that branch's checkout. Do not put the
plan in the `main` checkout or create separate authoritative plans in subtask
worktrees. Give workers access to the shared plan and identify its location in
each assignment. Private storage outside the checkout remains an option when
required for sensitive content or shared coordination; identify that single
location explicitly.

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

Plans, reviews, handoffs, and run evidence are development records, not
documentation. Before the pull request merges, move anything durable to its
owner: review findings, disposition, and verdict to the pull request, and
generalized learning to `docs/lessons-learned.md`. When the change merges, or is
abandoned and no longer needed for diagnosis, delete these records together with
its worktree and branch; do not archive them.

Start with the overall objective, scope and non-goals. First complete the mentors'
success-test discussion, obtain human approval, and freeze its acceptance baseline.
Then complete their
separate task-breakdown discussion: derive the required features and functions
from those fixed tests and organize the implementation work into first-level
sections and the DAG. Do not combine these into one proposal and review.
Refine the same plan as evidence reveals more work, using numbered sections and
subsections such as `1`, `1.1`, and `1.1.1`. Each section states the specific
problem it solves and how it contributes to its parent and the overall objective.
It includes the task breakdown, current status, dependencies, fixed acceptance
test IDs, and derived node checks. Keep the acceptance baseline distinct from
the evolving implementation plan. Record the chosen approach, relevant rationale,
unresolved questions, and verification evidence where they apply. For assigned
work, include its owner, inputs, outputs, file scope, and enough current context
and next steps for another worker to resume without reconstructing the conversation.
Parent sections may summarize and link to that detail in their children.

Keep an entry document with the overall objective, fixed acceptance baseline,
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
and remaining work visible through the restructuring. Apply the scope and
replanning rules above before authorizing expanded work. Before switching tasks, after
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

Before the final merge, or before work completes without a merge or is abandoned,
merge enduring requirements and rationale into their owners, generalize reusable
lessons, and delete the working plan folder. Keep plan files untracked throughout
the effort and verify that none are staged or included in the final diff.
Active coordination that must survive another checkout or device belongs in the
pull request or another task-tracking system, not in a tracked development file.
Review findings and verdicts live in the pull request and identify the reviewed
commit.

## Writing and retained artifacts

Tracked documents describe current behavior, current requirements, and the
rationale needed to maintain them. Git and pull requests retain change and review
chronology. Do not append revision histories, comparison logs, completed review
blocks, PR chronology, benchmark anecdotes, changelogs, or temporary development
plans. Remove implementation narratives once their durable content is incorporated.
`lessons-learned.md` is the only historical learning document, and it expresses
reusable guidance rather than task logs.

Track source, dependency locks, and deliberately curated regression fixtures with
identified consumers, suitable provenance, and minimized data. Do not track build
outputs, live captures, raw transcripts, or run reports. When an investigation
ends, experimental code either graduates into a maintained diagnostic or
regression component with a named purpose, invocation, limitations, and tests, or
is deleted; its result archive does not graduate with it.

Keep README to an introduction and three links; keep agent entry files brief.
Describe each generic capability in about 20 plain-language words, then list
supported providers. Update descriptions when behavior changes.

**Good — Flight search**

> Search and compare flight information across airline providers, including schedules,
> fares, connections, and options matching your travel dates and preferences.
>
> Supported airlines:
>
> - Alaska Airlines
> - Delta Air Lines
> - United Airlines

**Bad — Delta browser adapter**

> Use the flight-search tool to launch Firefox, verify account bindings, parse
> fare panels, apply local filters, and reuse cached results.

For capability implementation advice, see [skill-design practices](skill-design.md).
