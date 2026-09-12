# Personal Assistant

This repository is a personal assistant harness layer. Skills load automatically.

Read [README.md](README.md) for development guidelines and principles only when
making changes to this repository. Do not read it just to help the user with a task.

Before calling any new feature or materially changed utility complete, require an
end-to-end test by a fresh subagent given a realistic synthetic user task. It must
use the documented skill and normal tool interface without implementation hints
or improvised workarounds. Record observed results, fix usability failures, and
retest; blocked or untested behavior is not a pass. The acceptance task should be
as simple as directly calling the ordinary tool and reading its response. A synthetic
user task means an example request, not simulated provider data. Mocked browser
fixtures are regression tests, not live E2E acceptance. A clear login-required
response is valid fallback behavior; after human login, repeat the same tool call.
See README for the test process.

Utilities must be straightforward to use: explicit inputs, useful defaults where
appropriate, concise results with a consistent structure, and actionable errors.
Put provider complexity, parsing, recovery and diagnostics inside the tool layer.
