# Development workflow

Audience: development agents preparing, investigating, or changing this repository; task agents using an existing capability follow its skill instead.

## Main agent or assigned role

The **main agent** is the session working directly with the human. It reads this
document, chooses the change process below, and for complex implementation hands
execution to the orchestrator.

An agent launched in a development role (orchestrator, planner, implementer, or
reviewer), or given a scoped assignment, already has its process. It follows its
role instructions and assignment, applies [Before editing](#before-editing) to
the files it touches, and reports as the [execution flow](execution-flow.md)
describes. It does not choose a change process again. Only the main agent starts
an orchestrator; an agent in a role never starts another one, and a specialist
does not hand its assignment to other agents merely because this guidance
mentions delegation.

## Before editing

1. Locate the repository root and read its `AGENTS.md` or `CLAUDE.md` entry file.
2. Read this document, [development principles](principles.md), and
   [lessons learned](lessons-learned.md).
3. Read the authoritative documents for the files being changed, including any
   applicable local instructions and, when present, temporary plans in `.dev/`
   or the active pull request.
4. Surface contradictions instead of resolving them according to whichever file
   was read last. Repository guidance cannot override higher-priority instructions.

Repository-wide rules apply throughout the tree. Local guidance may specialize
them and may depart only where a broader rule explicitly permits an exception.
Add paired local `AGENTS.md` and `CLAUDE.md` routing files only for distinct local
rules or a demonstrated discovery failure; do not duplicate policy into them.

An explicit human instruction for one task, such as waiving a stage of the change
process, takes precedence for that task. Follow it, record it in the task's
[working records](working-plans.md), and leave tracked guidance unchanged; it
does not carry over to later tasks.

For investigations of any size, start with concrete attempts through the ordinary
flow before adding diagnostic tooling. State the failure, the question being
tested, and what the investigation established.

Read [retained-artifact rules](documentation.md#writing-and-retained-artifacts)
when creating or retaining files, fixtures, captures, or experimental code, including
code-only changes. For investigations and implementation, also read
[evidence and documentation ownership](documentation.md#information-ownership).
Read [documentation ownership](documentation.md#information-ownership)
when changing tracked documentation or deciding where information belongs. Read
[skill-design practices](skill-design.md) when changing skills or their utilities,
and the applicable integration/storage guides and component READMEs. Read
[role definitions](agent-sessions.md#role-definitions) when changing a
development role.

## Choose the change process

The main agent chooses by the kind of change. Documentation work stays with the
agent talking to the human; the heavier process applies to code changes.

- **Documentation only:** the agent talking to the human edits directly on a
  separate branch or in the existing feature checkout. This includes development
  guidance and instruction documents such as skills and role personas. Check the
  diff, links, and consistency; regenerate and check derived files when applicable.
  No formal plan, DAG, orchestrator, delegated worker, mentor discussion,
  independent review, separate worktree, or fresh end-to-end task is required.
  See [documentation checks](acceptance-and-review.md#documentation-checks).
  If the task also changes executable code, use the appropriate code process.
- **Simple, low-risk code changes:** work directly on a separate branch or
  worktree. Do not add a formal plan or separate review merely for ceremony.
  Before filing a PR, complete [fresh end-to-end validation](acceptance-and-review.md#fresh-e2e-task).
- **Complex code changes:** the main agent supervises. It hands the human's
  goal and constraints to the orchestrator and does not coordinate specialists,
  implement, or review; the [execution flow](execution-flow.md) explains the
  roles and how they communicate. Before implementation, the two sequential
  [acceptance and planning discussions](acceptance-and-review.md#success-criteria-and-mentors)
  complete, including the human's approval of the exact acceptance tests. The
  orchestrator maintains one [working plan](working-plans.md), then
  follows [coordination](coordination.md) for assignment, execution, and retries.

  Immediately before launching or resuming the orchestrator, the main agent
  registers that turn and passes the task ID and execution ID in the assignment:

  ```bash
  npm run task:log -- TASK dispatch --actor main --execution X \
    --from CLIENT:SESSION --to CLIENT:SESSION|CLIENT:new --role orchestrator \
    --summary TEXT
  ```

  It writes nothing else to the task event log while the orchestrator runs.
  After the orchestrator's invocation has actually ended, it appends the
  matching `finish --actor main` record. Follow
  [orchestrator startup](agent-sessions.md#orchestrator-startup) for the exact
  steps and for what to do when a native reference is unavailable.

## Branch or worktree

Simple, low-risk work may use a branch directly. Replace `topic-name` with a new
branch name:

```bash
git switch -c topic-name
```

```bash
main_checkout=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
cd "$main_checkout"
integration_dir=".dev/worktrees/topic-name"
mkdir -p "$(dirname "$integration_dir")"
git worktree add -b topic-name "$integration_dir"
cd "$integration_dir"
```

The second form resolves the main checkout even when run from a linked worktree.
Keep integration and subtask worktrees together under its ignored `.dev/worktrees/`
folder rather than nesting subtask checkouts inside an integration worktree.

For complex work, use the second form for the feature branch and integration
worktree. Record its path. Create each implementation node's separate branch and
worktree from the feature branch after its dependencies have landed. Give each
worker its exact checkout and scope. For other working folders, follow the
[development-folder rule](principles.md).

## Integrate and open the pull request

For complex code changes, after each implementation node passes its acceptance
checks, merge its subtask branch directly into the feature branch in dependency order; internal merges do
not require pull requests. Remove merged subtask branches and worktrees as their
nodes finish.

For those complex changes, after all nodes are integrated, require the fixed acceptance tests to pass,
[independent review](acceptance-and-review.md#integrated-review) to approve, and
[fresh end-to-end validation](acceptance-and-review.md#fresh-e2e-task) to complete.
For any change, complete the checks required by its chosen process before opening
a pull request from the feature branch to `main`. Leave it open for the human
to merge after required checks and approvals pass. Remove the feature worktree
and branch after merge. Follow [plan and evidence cleanup](working-plans.md#retire-working-records),
which keeps the task event log.

On recognized failure, cancel the task, stop workers, and remove or retain isolated
work only as needed for diagnosis; never merge a failed result into `main`.
