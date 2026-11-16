# Execution flow

Audience: the main agent and agents holding a development role in complex implementation.

This guide explains how complex implementation moves between the human, the main
agent, and the four development roles. Simple and documentation-only changes use
the lighter processes in the [change workflow](workflow.md#choose-the-change-process),
where the main agent works directly.

Each role's responsibilities and connections are owned by its role source:
[orchestrator](../../agents/orchestrator.md), [planner](../../agents/planner.md),
[implementer](../../agents/implementer.md), and [reviewer](../../agents/reviewer.md).
The main agent has no role source; this document owns its part in development and
explains how the roles fit together. Repository procedures stay with their owners:
[acceptance and review](acceptance-and-review.md), [coordination](coordination.md),
[working plans](working-plans.md), and [agent sessions](agent-sessions.md).

## Roles

The main agent is the personal assistant working directly with the human, and it
supervises development. The four roles are developer roles; they do not replace
the personal-assistant skills.

| Role | Responsible for | Leaves to others |
| --- | --- | --- |
| Main agent | The human's intent, preferences, and decisions; all conversation with the human; handing the goal and constraints to the orchestrator, and registering the start and end of that handoff; resolving the decisions it raises | Execution: it does not coordinate specialists, implement, review, or keep its own copy of task state |
| Orchestrator | Coordination: every specialist handoff, assignments and dependencies, session IDs and session reuse, the single working plan, integration, the task event log, and final validation | Implementation, and the planner's, implementer's, and reviewer's substantive judgment, which it does not replace with its own |
| Planner | The exact acceptance tests, proposed first; once they are frozen, the backward technical approach, tasks, and dependencies; replanning against the unchanged tests | Implementation, the final review of its own proposals, and any change to the acceptance baseline without human approval |
| Implementer | Its assigned claim and files, with verification evidence; ordinary detail inside the assignment; reporting what lies beyond it | The verdict on its own work, scope expansion, and direct contact with the planner or the human |
| Reviewer | Independent assessment of the tests, the plan, and the integrated result, with concrete findings, evidence, and an explicit verdict against the approved scope | Fixing what it reviews, and acceptance gates beyond the approved baseline |

There is no custom researcher or validator role. Built-in research and
general-purpose agents remain available for lookups, and the orchestrator gives
end-to-end validation to a fresh general-purpose agent.

## Communication

```mermaid
flowchart LR
    human(["Human"]) <--> main["Main agent"]
    main <--> orch["Orchestrator"]
    orch <--> planner["Planner"]
    orch <--> implementer["Implementers"]
    orch <--> reviewer["Reviewer"]
    orch --> fresh["Fresh general-purpose agent"]
```

The human talks only with the main agent. Specialists communicate through the
orchestrator, not with each other, the main agent, or the human.

| Edge | Toward execution | Back |
| --- | --- | --- |
| Human and main agent | Intent, preferences, decisions, and explicit approvals | Questions only the human can settle, exact text awaiting approval, and results |
| Main agent and orchestrator | Goal, constraints, decisions, and requests for progress | Decision requests, material blockers, and completion with evidence; progress and detail when asked |
| Orchestrator and planner | The request and constraints, the frozen baseline, review findings, and discoveries | Acceptance-test proposals, the backward plan, and revisions |
| Orchestrator and implementer | The assignment: claim, files, checkout, dependencies, acceptance test IDs, and plan location | Completed work with verification evidence, scope reports, and failures |
| Orchestrator and reviewer | The proposal, plan, or integrated diff with its recorded head, and the baseline | Findings with evidence and an explicit verdict |
| Orchestrator and fresh agent | Only the realistic user task | The observed result |

- **Pushed without being asked.** The orchestrator sends the main agent decision
  requests, material blockers, and completion with its evidence.
- **Pulled on demand.** The main agent asks for progress or technical detail when
  the human wants it or a decision needs it, and the orchestrator answers from
  the working plan. The main agent does not poll or mirror execution state, and
  the orchestrator does not send routine status reports.
- **No authority checkpoint.** The human's request and standing instructions
  already cover routine coordination and technical detail. Roles proceed on
  them; nobody requests or grants authority for a task as a separate step.
- **Decisions.** A question the roles cannot settle goes from the orchestrator to
  the main agent, which decides from the human's request, preferences, and
  earlier decisions. The main agent asks the human only when those do not settle
  the question or an explicit approval gate applies. The exact acceptance tests
  and every change to the frozen baseline are such gates: the main agent relays
  the human's approval and cannot give it.

## Lifecycle

Solid arrows are the expected path; dotted arrows are recovery paths. The chart
omits two hops that always apply: every exchange between specialists passes
through the orchestrator, and the human's approval travels through the main agent.

```mermaid
flowchart TD
    goal(["Human gives the main agent a goal"])
    handoff["Main agent hands the goal and constraints to the orchestrator"]

    subgraph criteria["Stage 1: acceptance tests"]
        propose["Planner proposes the exact acceptance tests, or a change to them"]
        critique{"Reviewer confirms the tests?"}
        approve{"Human approves the exact text?"}
        freeze["Orchestrator freezes the baseline in the working plan"]
    end

    subgraph planning["Stage 2: backward plan"]
        plan["Planner derives or revises the approach, tasks, and DAG from the frozen tests"]
        planReview{"Reviewer approves the plan?"}
    end

    subgraph execution["Stage 3: implementation"]
        assign["Orchestrator assigns ready nodes to implementers"]
        work{"Implementer completes the node inside its assignment?"}
        integrate["Orchestrator integrates the node"]
        remaining{"Nodes remaining?"}
    end

    subgraph validation["Stage 4: review and final checks"]
        review{"Reviewer approves the integrated result?"}
        checks{"Orchestrator final checks pass?"}
    end

    finish(["Orchestrator reports completion and evidence to the main agent"])

    goal --> handoff
    handoff --> propose
    propose --> critique
    critique -->|"yes"| approve
    approve -->|"yes"| freeze
    freeze --> plan
    plan --> planReview
    planReview -->|"yes"| assign
    assign --> work
    work -->|"yes, with evidence"| integrate
    integrate --> remaining
    remaining -->|"yes"| assign
    remaining -->|"no"| review
    review -->|"yes"| checks
    checks -->|"yes"| finish

    critique -.->|"findings to the same planner session"| propose
    approve -.->|"corrections"| propose
    planReview -.->|"findings to the same planner session"| plan
    work -.->|"failed attempt: diagnose and retry"| assign
    work -.->|"discovery beyond the assignment"| plan
    review -.->|"findings to the same implementer session"| assign
    checks -.->|"failure: fix in the owning session"| assign
    assign -.->|"repeated failures or wrong decomposition"| plan
    plan -.->|"the tests themselves must change"| propose
```

1. **Handoff.** The main agent registers the orchestrator's dispatch in the
   [task event log](working-plans.md#task-event-log), then gives the
   orchestrator the human's goal, constraints, any task-specific instructions,
   and the task and execution IDs. The orchestrator binds that execution to its
   own session as its first record, opens the [working plan](working-plans.md),
   and from then on is the log's only writer until it stops; see
   [orchestrator startup](working-plans.md#orchestrator-startup).
2. **Acceptance tests.** The planner proposes only the exact tests that establish
   success. The reviewer checks that they cover the request and that pass and
   fail are unambiguous.
3. **Human approval and freeze.** The orchestrator sends the confirmed tests to
   the main agent, which presents them to the human. Only the human's explicit
   approval of the exact text lets the orchestrator freeze the baseline, under
   [stage 1 of acceptance and review](acceptance-and-review.md#1-discuss-obtain-human-approval-and-freeze-the-success-tests).
4. **Backward plan.** From the frozen tests the planner derives the approach,
   tasks, dependencies, and DAG. The reviewer checks that plan against the fixed
   tests in the same sessions.
5. **Implementation.** The orchestrator assigns each ready node to an implementer
   with its own checkout and scope, and integrates the node once its checks pass,
   following [coordination](coordination.md).
6. **Integrated review.** The reviewer assesses the integrated result at a
   recorded head and gives an explicit verdict.
7. **Final checks.** The orchestrator confirms that the fixed acceptance tests
   pass and, when one is required, runs the
   [fresh end-to-end task](acceptance-and-review.md#fresh-e2e-task) through a
   fresh general-purpose agent. It then reports completion with its evidence to
   the main agent; the pull request follows the
   [change workflow](workflow.md#integrate-and-open-the-pull-request). Once the
   orchestrator's invocation has ended, the main agent appends the finish record
   for the execution it dispatched.

## Recovery paths

Each recovery path returns to a session that already holds the context, by way of
the orchestrator, which records the change in the working plan.

- **Review findings.** Findings on the tests or the plan return to the same
  planner session, and findings on the integrated result return to the
  implementer session that owns the affected node. The reviewer re-reviews in its
  own session. A disagreement the specialists cannot resolve becomes a decision
  request to the main agent.
- **Discovery beyond an assignment.** An implementer that meets a new claim,
  another owner's files, or a problem its approach cannot solve stops that thread
  and reports the evidence, the proposed change, and its dependency impact to
  the orchestrator, continuing only in-scope work. The orchestrator takes the
  discovery to the planner, the reviewer checks the revised plan, and only then
  does the orchestrator issue updated assignments. The implementer does not
  expand its own scope or approach the planner.
- **Acceptance baseline change.** When a frozen test appears wrong or infeasible,
  or success needs a different definition, the planner proposes the change and
  its reason, the reviewer reviews it, and the main agent presents it to the
  human. The baseline stays unchanged until the human explicitly approves the
  exact new text; the planner then replans against it.
- **Failed attempts.** A failed attempt is evidence. The orchestrator diagnoses
  it, sharpens the assignment, and retries along the
  [retry ladder](coordination.md#worker-selection-and-retries). After repeated
  failures, or evidence that the decomposition is wrong, it pauses the affected
  work and returns to the planner and reviewer.
- **Blockers.** A material blocker the roles cannot clear goes to the main agent
  at once, with the evidence and what is needed. Unaffected nodes continue.

## Task-specific human instructions

An explicit human instruction for one task, such as waiving a stage of this flow,
is honored for that task under the
[change workflow](workflow.md#before-editing). The main agent passes it on with
the goal; the orchestrator records it in the working plan and follows the
adjusted flow. Roles neither reopen it nor substitute another approval step for
the one waived.

## Current state and history

The working plan is the authoritative current state of an effort and lives in its
active integration worktree. The task event log is the orchestrator's
chronological history of the same effort; it is kept in the main checkout and
outlives the worktrees and the plan. Its
[execution index](working-plans.md#execution-index) registers every launch and
resume turn and points into the clients' own saved sessions, which remain the
only detailed trace. The main agent writes only the dispatch and finish records
of the orchestrator's own launch or resume; that is a boundary of the handoff,
not a copy of execution state. Neither the plan nor the log is mirrored by the
main agent. See [working plans](working-plans.md).
