# Instruction architecture

Audience: development agents implementing this active repository-wide work.

## Objective

Make every applicable instruction easy for a new agent to discover, correctly
scoped, and maintained in one authoritative place. Tracked documentation should
describe current rules, behavior, decisions, and active work rather than preserve
the chronology of how they were developed.

## Scope

- Establish the repository reading route, ownership model, and artifact lifecycle
  in [development practices](../development.md).
- Audit tracked entry files, documentation, skills, package guidance, tests,
  fixtures, experiments, and instruction-like source comments against that model.
- Consolidate duplicated rules, resolve contradictions with evidence, replace
  opaque historical labels, and remove completed-work narratives.
- Add lightweight structural checks for objective documentation invariants.
- Verify discovery and use through a fresh task, then obtain cross-provider review
  of the actual pull-request diff.

This work does not redesign capability behavior, authentication, provider support,
or credential storage except where a documentation claim must be corrected to
match an established current contract. It does not create a tracked discussion or
review archive.

## Chosen design

The authoritative principles, information owners, reading paths, conflict rule,
and plan lifecycle live in [development practices](../development.md). This plan
does not duplicate them. Root agent entry files route repository development to
that owner; task agents continue to enter through the relevant skill.

The audit uses an external private inventory so every tracked surface can receive
a disposition without turning the repository into a migration log. Durable
results are applied directly to their authoritative owners. Generalized lessons
go only to [lessons learned](../lessons-learned.md).

## Implementation sequence

1. Establish the foundational development guidance, active plan, CLI examples,
   reusable sandbox lesson, and ignored local draft location.
2. Audit and update current entry files, documentation, skills, package guidance,
   instruction-like source text, fixtures, and experiments in bounded batches.
3. Add dependency-free structural checks for objective failures such as broken
   local links, missing required entry parity, tracked private artifacts, and
   unclassified history-shaped blocks.
4. Run repository checks and a fresh documentation-discovery task, then request
   review from the other provider against the actual diff.
5. Incorporate enduring rules into their owners and delete this plan before the
   work is complete, unless explicitly justified active multi-PR work remains.

## Acceptance criteria

- A new task agent and a new development agent can discover the applicable route
  from the repository entry files without relying on conversation history.
- Each durable rule or fact has one scoped authoritative owner; necessary repeats
  are short reminders or links and do not conflict with that owner.
- Tracked documents contain no revision ledgers, comparison logs, completed review
  blocks, PR chronology, benchmark anecdotes, or completed implementation plans.
- `docs/lessons-learned.md` contains only reusable guidance, not a task log.
- Tracked fixtures, locks, and diagnostics identify a current consumer and purpose;
  runtime captures, transcripts, session records, generated results, and run
  reports remain outside Git.
- Objective documentation checks pass, and any history-shaped false positive is
  explained by current semantic content rather than an allowlist for old history.
- A fresh agent completes and verifies a bounded edit by following the documented
  route, without receiving implementation hints.
- Codex Astra/medium and Claude Code Fable/xhigh agree on material design changes;
  the other provider reviews the final diff and gives an explicit verdict.

## Verification

- Run repository tests and the documentation structural checker introduced by
  this work.
- Check local Markdown links and root/local agent-entry equivalence.
- Inspect the complete tracked-file inventory and resolve every outstanding audit
  disposition outside the repository.
- Run the fresh discovery task described in the acceptance criteria.
- Record review findings, their disposition, the reviewed commit, and the final
  verdict in the pull request.

## Unresolved decisions

The user will review each bounded batch before broader cleanup proceeds. Any newly
discovered rule conflict or functional contract ambiguity must be surfaced with
evidence and resolved before the affected documentation is rewritten.
