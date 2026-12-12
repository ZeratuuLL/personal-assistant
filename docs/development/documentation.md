# Documentation ownership and writing

## Documentation changes

This section covers maintained repository documentation. Task-local plans,
proposals, DAGs and briefs stay with their creating agent; the orchestrator owns
the integrated plan under [working plans](working-plans.md).

One agent owns the affected document set end to end: the agent talking to the
user. Before writing, locate existing owners below and read related instructions.
Update those owners, remove stale duplicates, and check the combined reading path.
Other agents contribute findings or proposals through that owner rather than
independently adding overlapping guidance. Keep role personas actionable; shared
procedures belong in their designated guides and are read only when needed.

## Information ownership

Each rule, public contract, durable decision, and current fact has one authoritative
owner. Other files link to it or give one short necessary reminder. Put rationale
at the narrowest surface that governs the choice; do not create a separate decision
history.

| Information | Authoritative owner |
| --- | --- |
| Agent bootstrap and reading routes | Equivalent root `AGENTS.md` and `CLAUDE.md`; paired local routing only when justified |
| Human introduction | Root `README.md`, retaining its concise three-link role |
| Product design, scope and backend boundaries | `docs/product.md` |
| Initial device installation and connection setup entry point | `docs/setup.md`; integration guides own their detailed credential procedures |
| Change process, overrides, branches, integration, and PR lifecycle | `docs/development/workflow.md` |
| Development principles | `docs/development/principles.md` |
| Development role responsibilities and connections | `agents/<role>.md`, one source per role |
| Main-agent supervision and how the roles fit together | `docs/development/execution-flow.md` |
| Acceptance, mentor discussions, review, and E2E procedures | `docs/development/acceptance-and-review.md` |
| Problems to catch in implementation and review | `docs/development/review-problems.md` |
| Implementation assignment, scope, and retries | `docs/development/coordination.md` |
| Role-source format and generation, shared agent session commands, and execution checks | `docs/development/agent-sessions.md` |
| Native role configurations in `.claude/agents/` and `.codex/agents/` | Generated from `agents/`; changed only by regenerating |
| Working-plan structure, task event log, and evidence lifecycle | `docs/development/working-plans.md` |
| Documentation ownership, writing, and retained artifacts | This document |
| Procedure-specific commands | The document owning that procedure |
| Cross-integration design principles | `docs/development/skill-design.md` |
| Task execution, authorization, preferences, and task-time limits | `skills/<capability>/SKILL.md` and its references |
| Shared assistant tool contract, host and decoder integration, events and errors | `packages/domain_api/README.md` |
| Supported task tools, parameters, effects and private adapter mappings | `packages/domain_api/definitions/*.json`; schemas and the skill index are built in memory, and the parameter reference is generated from these definitions |
| Repository-app assistant-mode instructions | `packages/agent/assistant-mode.md`, loaded only for personal-assistant sessions |
| Concise capability and provider overview | `docs/capabilities.md` |
| Detailed setup, storage, recovery, and public utility contracts | One designated integration or storage guide |
| Component architecture, interfaces, maintenance invariants, build, and verification | Component README; implementation-local rationale beside code |
| Executable expectations and curated regression input | Tests and fixtures beside their consumers |
| Temporary plans, handoffs, and work inventories | Ignored `.dev/` or private storage outside the checkout |
| Chronological task event history and execution index, metadata only | `.dev/tasks/<task-id>/events.jsonl` in the main checkout, written by the orchestrator and, for the orchestrator's own startup boundary, by the main agent; retained until the human removes it |
| Detailed session traces | The clients' own session storage; referenced by the index, never copied or modified |
| Generalized historical learning | `docs/development/lessons-learned.md` only |
| Exploration, cross-agent discussion, and raw review evidence | Provider sessions; briefs and session metadata in ignored `.dev/<task>/` run folders; private user data stays outside checkouts |
| Review findings, disposition, reviewed commit, and final verdict | Pull request |

Do not add target-audience labels to documentation or docstrings.
Link each guide from the role prompt, skill,
startup instructions or workflow that requires it, with an explicit instruction
to read or follow it when applicable. Keep the
[component index](workflow.md#component-guides) current, link narrower guides from
their component guide, and include relevant links in assignments and review briefs.
When adding or moving a guide, check the reading route from its entry instructions.
Human success-test approval files use the
[table-only review format](acceptance-and-review.md#human-review-file).

Code, tests, documentation, fixtures, and observed
execution provide different evidence; disagreement is a defect to investigate, not an automatic
precedence rule. Normative intent comes from its authorized owner, while current
behavior descriptions must be checked against implementation and relevant
observation.

## Writing and retained artifacts

Tracked documents describe current behavior, current requirements, and the
rationale needed to maintain them. Git and pull requests retain change and review
chronology. Do not append revision histories, comparison logs, completed review
blocks, PR chronology, benchmark anecdotes, changelogs, or temporary development
plans. Remove implementation narratives once their durable content is incorporated.
`lessons-learned.md` is the only historical learning document, and it expresses
reusable guidance rather than task logs. The
[task event log](working-plans.md#task-event-log) is untracked working history,
not documentation.

Track source, dependency locks, and deliberately curated regression fixtures with
identified consumers, suitable provenance, and minimized data. Do not track build
outputs, live captures, raw transcripts, or run reports. The native role
configurations in `.claude/agents/` and `.codex/agents/` are tracked on purpose:
the clients load them at run time, so they are generated runtime inputs rather
than build or run outputs. Keep them exactly as
[generation](agent-sessions.md#role-definitions) produces them from `agents/`.
When an investigation
ends, experimental code either graduates into a maintained diagnostic or
regression component with a named purpose, invocation, limitations, and tests, or
is deleted; its result archive does not graduate with it.

Keep README to an introduction and three links; keep agent entry files brief.
Describe each generic capability in about 20 plain-language words, then list
supported providers. Update descriptions when behavior changes.

Describe the user's outcome, not adapter internals or tool sequences.

For capability implementation advice, see [skill-design practices](skill-design.md).
