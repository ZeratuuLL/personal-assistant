# Development workflow

## Main agent or assigned role

The main agent talks to the human and chooses the process below. Code work and
substantive debugging go through the orchestrator, including bug reports,
investigations and follow-up changes after an initial delivery. Main gathers the
user's observations, scope and constraints, then hands them over rather than
investigating or editing code itself. Reuse the effort's existing orchestrator
and specialist sessions where available; delivery does not reset role ownership.
Documentation-only changes remain with main.

An assigned
specialist follows its role and assignment; it does not restart this setup or
launch another orchestrator. Read only the relevant plan section, applicable
local instructions and affected component guides. Shared procedure details are
loaded when the assignment needs them.

## Before editing

Read root instructions, [principles](principles.md), relevant
[lessons](lessons-learned.md) and existing working context. For retained files or
documentation changes, follow [ownership and retention](documentation.md). For
skills or utilities, also read [skill design](skill-design.md) and the affected
integration/storage guide. Read [role generation](agent-sessions.md#role-definitions)
when changing personas.

Local instructions may specialize repository rules only where permitted. Surface
contradictions. An explicit human task override, including a waived stage, takes
precedence: record it in existing working context and do not reinstate it under
another name. A task waiver does not change standing policy for later work.
Investigate failures through the ordinary flow before adding diagnostic tooling.
Apply the [development principle for combining compatible requests](principles.md)
when new requirements arrive during active work, before starting affected work.

## Choose the change process

- **Documentation only:** the agent talking to the human edits directly on a
  separate branch or existing feature checkout. This includes skills and persona
  instructions. Check diff, links and consistency; regenerate derived files when
  applicable. No plan, DAG, orchestrator, implementer, mentor review or separate
  worktree is required. Behavior-changing instructions follow
  [fresh E2E](acceptance-and-review.md#fresh-e2e-task). See
  [documentation checks](acceptance-and-review.md#documentation-checks).
- **Simple code changes or bounded debugging:** main hands the request to the
  [orchestrator](../../agents/orchestrator.md), which assigns a scoped implementer
  on an isolated branch/worktree and observes the result. Avoid formal planning
  or review ceremony; code changes still follow
  [fresh E2E](acceptance-and-review.md#fresh-e2e-task) before opening a PR.
- **Complex code changes:** main hands the goal and constraints to the
  [orchestrator](../../agents/orchestrator.md), which owns execution. Follow the
  [acceptance/planning stages](acceptance-and-review.md#success-criteria-and-mentors),
  [coordination](coordination.md) and one [working plan](working-plans.md).
  Main registers its handoff under [orchestrator startup](agent-sessions.md#orchestrator-startup).

Mixed code/documentation tasks use the appropriate code process. The
[execution flow](execution-flow.md) shows role connections and recovery loops.

## Component guides

For affected components, read the linked guides and follow their links to narrower
contracts. Include the relevant guide links in specialist assignments and review
briefs.

| Work | Read |
| --- | --- |
| Device installation and setup | [Initial setup](../setup.md), [device-local state](../device-local-state.md) |
| Task tools, schemas and skills | [Skill design](skill-design.md), [domain tools](../../packages/domain_api/README.md) |
| Saved connections and credentials | [Device-local state](../device-local-state.md), [credential accessor](../../packages/credential-accessor/README.md) |
| Airline accounts and browser access | [Flight accounts](../flight-accounts.md), [browser integration](../../packages/browser-extension/README.md) |
| Hotels and connector lifecycle | [Hotel component](../../packages/hotel-harness/README.md), [browser integration](../../packages/browser-extension/README.md#hotels) |
| Expedia hotel and flight source | [Expedia component](../../packages/expedia/README.md), [credential setup](../flight-accounts.md) |
| Gmail and Calendar | [Google Workspace](../google-workspace.md) |
| Notion | [Notion connection](../notion.md) |
| Slack | [Slack connection](../slack.md) |
| Routes and place information | [Route utility](../route-planning.md), [place utility](../place-info.md), [place component](../../packages/place_info/README.md) |
| Tasks and saved notes | [Todo component](../../packages/todo/README.md) |
| Weather | [Weather component](../../packages/weather/README.md) |
| Local assistant runtime and frontend | [Agent setup](../../packages/agent/README.md), [browser app](../../packages/app/README.md), [iPhone app](../../packages/ios/README.md) |

## Branch or worktree

Simple work may use `git switch -c topic-name`. For a separate checkout:

```bash
main_checkout=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
cd "$main_checkout"
integration_dir=".dev/worktrees/topic-name"
mkdir -p "$(dirname "$integration_dir")"
git worktree add -b topic-name "$integration_dir"
cd "$integration_dir"
```

Complex code work uses this integration worktree plus sibling worktrees per
implementation node, created after dependencies land. Keep all checkouts under
the main checkout's ignored `.dev/worktrees/`; other working folders follow
[principles](principles.md).

## Integrate and open the pull request

For complex code changes, integrate accepted nodes into the feature branch in
dependency order, remove completed subtask branches/worktrees, and require the
fixed acceptance tests, [independent review](acceptance-and-review.md#integrated-review)
and any required fresh E2E before publication. Recognized failure cancels
affected work; retain only what diagnosis needs and never merge failed work into
main.

For any change, complete its chosen checks and open one PR to main. Include the
[published acceptance context](acceptance-and-review.md#published-acceptance-context)
in its description. Leave merging to the human. Retire the feature checkout and
[working records](working-plans.md#retire-working-records)
after merge; preserve the task log and native sessions.
