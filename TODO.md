# TODO

Future work that is agreed but not scheduled.

## Development workflow

- **Launch every development role as an independent session.** The
  orchestrator, planner, reviewer, implementers and fresh E2E worker should
  each run as their own top-level session that can be resumed by its own ID,
  on both Claude and Codex, with no parent-child nesting. Today Codex has no
  `--agent` selector, so a role is loaded by asking a parent session to
  delegate to it, and Claude subagents can only be continued through their
  hosting session. During unified-chrome, the Codex Astra reviewer could not be
  resumed by a new Claude orchestrator, because Codex resumes a sub-agent only
  through its whole parent chain. Update the launch, resume and registration
  procedures in [agent sessions](docs/development/agent-sessions.md), and check
  them against the real CLIs.
