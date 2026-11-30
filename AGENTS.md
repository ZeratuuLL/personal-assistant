# Personal Assistant

This repository provides personal-assistant skills for Codex and Claude Code.
Skills load automatically; use the relevant skill for the user's task.

For repository assistant task commands, use `run_cli` by default. Codex and Claude
Code can also use native tools for development and explicit user requests to run a
utility directly. If no native tool has the name `run_cli`, invoke `bin/run_cli`
followed by the command from the repository root. See
[assistant execution](packages/run_cli/README.md#assistant-use) for JSON payloads,
jobs and results.

See [capabilities](docs/capabilities.md) for supported functionality.
For repository development or design investigations, the main agent reads the
[development workflow](docs/development/workflow.md). An agent assigned a
development role follows that role's instructions and assignment instead, and
does not start another orchestrator.
