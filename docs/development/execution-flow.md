# Execution flow

Audience: the main assistant and development roles coordinating code work and debugging.

Documentation stays with main. All code work and substantive debugging, including
post-delivery follow-ups, use main → orchestrator → specialists. Simple work uses
the lighter [workflow](workflow.md#choose-the-change-process); the full planning
and review flow below applies to complex changes.

```mermaid
flowchart LR
    user([Human]) <--> main[Main assistant]
    main <--> orch[Orchestrator]
    orch <--> planner[Planner]
    orch <--> worker[Implementers]
    orch <--> reviewer[Reviewer]
```

The main assistant owns the user's intent, conversation and decisions. It delegates
execution without mirroring the orchestrator's plan or polling for progress. The
orchestrator pushes decision requests, material blockers and completion; details
are available on demand. Existing user instructions authorize routine coordination.

The full role definitions are in [agents/](../../agents/). Specialists communicate
through the orchestrator and reuse their sessions. There is no custom researcher
or validator; built-in agents cover research and fresh E2E work.

```mermaid
flowchart TD
    goal[Main hands over goal and constraints] --> tests[Planner proposes success tests]
    tests --> testreview[Reviewer checks tests]
    testreview -->|Revise| tests
    testreview --> human[Human approves exact baseline through main]
    human --> plan[Planner derives approach and DAG]
    plan --> planreview[Reviewer checks plan]
    planreview -->|Revise| plan
    planreview --> work[Implementers execute ready nodes]
    work -->|New problem beyond assignment| discovery[Orchestrator routes evidence to planner]
    discovery --> plan
    work --> integrated[Reviewer checks integrated head]
    integrated -->|Fix findings through orchestrator| work
    integrated --> final[Orchestrator observes acceptance checks and fresh E2E]
    final -->|Failure needing code fix| work
    final -->|Approach fails| discovery
    final --> done[Report completion to main]
```

Baseline changes return to human approval; unresolved specialist disagreements and
material blockers go to main. User waivers modify the applicable steps without
introducing replacement gates.

Detailed rules have one owner:

| Need | Read |
| --- | --- |
| Success tests, approval, review and E2E | [Acceptance and review](acceptance-and-review.md) |
| Assignments, discoveries, worker selection and retries | [Coordination](coordination.md) |
| Launch, resume and handoff registration | [Agent sessions](agent-sessions.md) |
| Current plan, chronological log and cleanup | [Working plans](working-plans.md) |

Main registers the orchestrator's dispatch before launch and finish after it
stops. The orchestrator binds its own input, then owns specialist registration and
logging. This boundary bookkeeping does not duplicate execution state.
