# Personal Assistant

This repository provides personal-assistant skills for Codex and Claude Code.
Skills load automatically; use the relevant skill for the user's task.

For personal-assistant tasks, use the registered task tools with typed
parameters. The tools own provider access, authentication and recovery. Correct
unsupported operations or invalid parameters using the tool's declared schema;
do not construct a command line or work around a rejection with another execution
interface. The repository app's personal-assistant mode declines commands, code
execution and local-file changes. Repository development retains its native
coding tools and direct utility commands.

See [capabilities](docs/capabilities.md) for supported functionality.
For repository development or design investigations, the main agent reads the
[development workflow](docs/development/workflow.md). An agent assigned a
development role follows that role's instructions and assignment instead, and
does not start another orchestrator.
