# Domain task tools

Audience: assistants using the registered task tools, and developers maintaining
their backend and host integrations.

## Assistant use

Use the registered domain tools with their declared parameters. The
[canonical skills](../../docs/capabilities.md) explain task selection,
authorization and result interpretation. Each domain has its own parameter set;
required fields and compatibility rules come from its generated schema.
The [parameter reference](generated/parameters.md) is generated from the same
definitions.

An unsupported tool or operation returns `unsupported_operation`. Missing,
unknown, mistyped or incompatible parameters return `invalid_parameter`, naming
the parameter without repeating its value. Correct the request using the declared
interface. Do not construct a command line or switch to another execution path.

Tools return task facts, coverage, partial results and concise errors. Preserve
units, freshness, account selection and uncertainty. Reading permission does not
authorize writing. Drafts and previews do not send messages or change service
content.

Authentication belongs to the backend. An ordinary task reuses the selected
saved connection and supported credentials, then requests human sign-in only
when needed. The same call resumes after verified sign-in. There is no separate
assistant login or enrollment operation, and an unregistered account does not
silently use another account. A read-only connection check must not start login.

Human sign-in has a 10-minute window from the first human prompt. On timeout,
`LOGIN_TIMEOUT` returns:

> Human login is still needed. This attempt timed out after 10 minutes. Make sure
> the person is available to sign in before calling this tool again.

Do not retry automatically. Wait for renewed human availability. Progress,
sign-in readiness and completion are pushed during the call; the assistant does
not obtain a job identifier or poll for the result.

Known failures have short summaries supported by the backend's evidence. An
unclassified failure returns an unknown-error summary. The assistant does not
receive a diagnostic path or a debugging task. Backend maintainers investigate
the private trace separately.

## Definitions and private execution

Audience: backend and integration developers.

`definitions/<domain>.json` is the maintained source for each tool's fields,
operations, defaults, composition rules, effects, error summaries, readiness
markers and private utility mappings. Generate schemas, registered bindings and
parameter references from these definitions. Keep canonical skills shared across
hosts; do not maintain separate command catalogs in skill text.

Validation rejects unsupported names and invalid control fields before provider
or credential access. Declared open task-data maps, such as Notion properties,
are structurally validated first and checked against the selected resource's
current schema before mutation. Provider discovery cannot add callable tools.

The dispatcher builds fixed argument vectors from a validated definition and
checks them against the private utility catalog. The executor awaits the child
process without a shell. Model data cannot select a program, evaluate code or
forward an arbitrary provider operation. The retained `packages/run_cli` code is
a private execution dependency, not an assistant-facing CLI.

Read and write effects are declared by operation. Host bindings preserve those
boundaries; an approved read binding cannot invoke a write operation. Aliases are
registered explicitly, without arbitrary namespace-prefix stripping.

## Hosts, events and private evidence

Audience: backend and integration developers.

Claude, Codex and a self-managed decoder use the same dispatcher and generated
definitions. The repository app loads
[assistant-mode instructions](../agent/assistant-mode.md) only for its assistant
runtime. Native development sessions retain their coding tools.

Readiness events carry a human-readable prompt while passwords and verification
codes remain in the provider's page. The app delivers progress and terminal
events through its turn stream, including after a page reconnect, without
periodic conversation or task-status reads. Reconnecting a page does not repeat
the task. Loss of the actual tool caller follows the backend's stop-and-settle
rules, preserving uncertain writes.

Private state, results, captures and traces belong in protected device storage
outside every checkout and system temporary directory. Trace records retain the
useful original error with secrets redacted, indexed by a trusted host call ID
or an ID assigned by the backend. The assistant receives no trace lookup tool,
path or debugging identifier. See [device storage](../../docs/device-local-state.md)
for integration-specific state.

Maintainers can use `bin/pa-trace` with the internal call ID to retrieve a
redacted record; it does not accept a file path. Trace retention is 24 hours
after settlement. This operator utility is not registered as an assistant tool.
