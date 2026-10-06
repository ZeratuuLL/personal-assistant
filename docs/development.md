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
   user records, caches, captures, generated results, and raw agent-session records
   belong in protected device or cloud storage, not a branch or worktree. Tests use
   isolated temporary state. Ignored `.dev/` may contain disposable non-sensitive
   drafts; it is not secure storage.

3. **Isolate changes and preserve uncertainty.** Work on a separate branch or
   worktree. Never silently substitute identities, select conflicting state by
   timestamp, replay an uncertain write or credential submission, infer success
   from incomplete evidence, or erase an established user preference merely to
   simplify implementation. Storage, authentication, retrieval, delivery, and
   acceptance are separate claims.

4. **Plan, execute, and review according to risk.** Complex features,
   architectural changes, migrations, and substantial debugging require Codex
   Astra/medium and Claude Code Fable/xhigh to align on one current plan before
   implementation. Alignment requires explicit agreement on the identified plan;
   an unavailable provider or a discussion round limit does not count as agreement.
   When Claude Code is the main working session, run Opus/medium as the coordinator
   with background tasks disabled and delegate the Claude work required here and
   in principle 5 to the tracked Fable/xhigh task handler. Enter Plan mode before
   delegating planning or review. Accept the result only when the saved subagent
   transcript shows that Fable performed the delegated work; otherwise ask the
   supervising Codex process or human to repeat it with the standalone Fable
   command. Implementation stays in the main working session: one task handler may
   edit the shared checkout while its Opus parent coordinates and reviews the diff,
   but parallel editing handlers are not allowed. Material design changes reopen
   the affected agreement. Before submission, a reviewer session from the other
   provider inspects the actual diff and returns an explicit verdict. The verdict
   covers only the recorded head; re-review affected fixes and later changes.
   Automated review supplements rather than silently replacing this requirement.

5. **Use a fresh end-to-end task before a PR.** Give a fresh agent with no inherited
   conversation only a realistic user task: no implementation context or tool
   hints. It must discover the applicable instructions and complete the task
   against real behavior. For documentation architecture, the task must discover
   the correct reading path and make and verify a bounded edit. Mocked, blocked,
   skipped, or unfinished work does not pass. Fix failures and repeat the task with
   another fresh agent before filing the PR. A clear login-required result validates
   the fallback boundary but is not task completion; after human login, repeat the
   same fresh task.

## Execution and investigation

Start with simple Codex/Claude brainstorming and several concrete attempts through
the ordinary flow before deeper investigation or new diagnostic tooling. State
the failure, the question being tested, and what the investigation established.

The coordinator owns planning, review requests, implementation assignments,
integration and independent validation. Implement simple changes directly. For
complex features, delegate implementation with an agreed technical approach, file
scope, dependencies and acceptance criteria. Parallelize independent work and
reviews while keeping shared files under one writer; verify the combined result
and use a fresh end-to-end consumer rather than relying on worker reports alone.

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
| Exploration, cross-agent discussion, session metadata, and raw review evidence | Provider sessions and private storage outside Git |
| Review findings, disposition, reviewed commit, and final verdict | Pull request |

Every document declares its audience. A document serving more than one audience
uses headed sections that identify each reader so a linked reader knows where to
stop. Code, tests, documentation, fixtures, and observed execution provide
different evidence; disagreement is a defect to investigate, not an automatic
precedence rule. Normative intent comes from its authorized owner, while current
behavior descriptions must be checked against implementation and relevant
observation.

## Active work and evidence

Complex work may use an ignored `.dev/` document as both plan and temporary spec.
It captures the current objective, scope and non-goals, chosen design and rationale,
acceptance criteria, verification, unresolved decisions, and other coordination
required by the applicable collaboration policy. Small changes update an existing
owner and do not create a plan for ceremony.

Exploratory drafts, alternatives, disagreements, raw transcripts, model and effort
metadata, and session IDs remain in resumable provider sessions and private storage
outside Git. Identify exact plan text during discussion by a digest of the private
plan; never add revision ledgers or debate chronology to the plan.

Before work completes or is abandoned, merge enduring requirements and rationale
into their owners, generalize reusable lessons, and delete the temporary plan.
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
