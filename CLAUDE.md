# Personal Assistant

This repository provides personal-assistant skills for Codex and Claude Code.
Skills load automatically; use the relevant skill for the user's task.

For an assistant task, run every utility command through `run_cli`. Skills write
each command as the complete line to run from the repository root, beginning
with `bin/run_cli`. Run that line as written, with your own values. Do not run
the utility that follows `bin/run_cli` by itself, even though it would start:
`bin/weather …`, `./bin/google …` and `npm run hotel -- …` are not assistant
commands. `run_cli` checks the command against the supported list, keeps long
jobs running and returns one result format; a direct run skips all three.
Commands shown in a README or guide are written for developers, so put
`bin/run_cli` in front of those too. After a rejection, correct the command
from the skill and `bin/run_cli --list`, then run it through `bin/run_cli`
again. A rejection is never a reason to run the utility directly.

Run a utility directly only for repository development, or when the user
explicitly asks you to run it directly. See
[assistant execution](packages/run_cli/README.md#assistant-use) for JSON
payloads, jobs and results.

See [capabilities](docs/capabilities.md) for supported functionality.
For repository development or design investigations, the main agent reads the
[development workflow](docs/development/workflow.md). An agent assigned a
development role follows that role's instructions and assignment instead, and
does not start another orchestrator.
