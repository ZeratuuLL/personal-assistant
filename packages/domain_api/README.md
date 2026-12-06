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
markers and private utility mappings. Schemas and the skill index are built in
memory from committed sources; no generated JSON file is required on disk.
Regenerate the parameter reference with
`uv run --frozen python -m packages.domain_api.generate`; add `--check` to check
it without writing. Keep canonical skills shared across hosts.

Validation rejects unsupported names and invalid control fields before provider
or credential access. Declared open task-data maps, such as Notion properties,
are structurally validated first and checked against the selected resource's
current schema before mutation. Provider discovery cannot add callable tools.

`failure_paths` declares failure-code fields in a utility's structured result;
arrays are traversed in order. Hotel uses `sections.failure.code`. At those
positions, classified codes keep their names and curated messages; unlisted codes
and catch-alls become `unknown_error`. The operator `step` is removed, while
choices and structured hotel, room and rate-name subjects remain.

An exit-zero result can contain both successful and failed provider sections. A
failed call uses the first classified section code after top-level precedence
and keeps all sections in `partial`. Unclassified section codes, messages and
steps are recorded privately even when the overall call succeeds. Shaping applies
only to declared failure positions in the utility's maintained output format;
it does not search or filter task content. See [result shaping](errors.py) for
the full contract.

The dispatcher builds fixed argument vectors from the validated definition;
there is no separate command catalog. The executor awaits the child process
without a shell. Model data cannot select a program, evaluate code or forward an
arbitrary provider operation.

Read and write effects are declared by operation. Host bindings preserve those
boundaries; an approved read binding cannot invoke a write operation. Aliases are
registered explicitly, without arbitrary namespace-prefix stripping.

## Hosts, events and private evidence

Audience: backend and integration developers.

Claude, Codex and a self-managed decoder use the same dispatcher and generated
definitions. The repository app loads
[assistant-mode instructions](../agent/assistant-mode.md) only for its assistant
runtime. Native development sessions retain their coding tools.

The repository app registers the project server per turn. For another MCP host,
launch `bin/pa-tools` as a local stdio server and register its generated bindings
in that host's supported configuration. Set the host's call limit to cover the
registered operations, including their human-login windows. No global client
registration is performed automatically.

### A self-managed loop

Load the trusted generated tool schemas and canonical skill text in your host.
The model supplies a registered binding name and typed arguments, for example:

```text
<tool_call>{"name":"weather","arguments":{"operation":"search","query":"Cambridge","country":"US"}}</tool_call>
```

`packages.domain_api.decoder.decode` accepts completed model text and dispatches
recognized calls in order. Your host supplies the event sink and the code that
returns public tool results to the model:

```python
from packages.domain_api.decoder import decode

for record in decode(model_output, sink=host_event_sink):
    reply_to_model(record["result"])
```

`model_output`, `host_event_sink` and `reply_to_model` belong to your loop.
Keep the record's private call ID and trace correlation in host records; do not
feed the whole record to the assistant. A call starts with its opening tag
outside a Markdown fence, followed by `{`. Calls in surrounding prose or inline
single-backtick text are decoded; fenced examples are never dispatched or answered.
Unsupported emitted calls and invalid emitted input receive concise rejections,
without being executed. No string is evaluated as Python, JavaScript or shell.

The host owns model context, authorized bindings and lifecycle delivery. Trusted
definitions are local configuration, never model parameters. Preserve
the read/write boundary when selecting the bindings to expose and execute.

### Delivery and evidence

Readiness events carry a human-readable prompt while passwords and verification
codes remain in the provider's page. The app delivers progress and terminal
events through its turn stream without periodic conversation or task-status reads.
Closing the stream before settlement stops the turn and saves it as interrupted;
the page shows interruption and does not replay or resubmit the task. Outstanding
writes remain uncertain. Calls are not settled later by a helper process after
the tool server dies.

Private state, results, captures and traces belong in protected device storage
outside every checkout and system temporary directory. Trace records retain the
useful original error with secrets redacted, indexed by a trusted host call ID
or an ID assigned by the backend. The assistant receives no trace lookup tool,
path or debugging identifier. See [device storage](../../docs/device-local-state.md)
for integration-specific state.

Maintainers read the private `<call-id>.json` file in the trace directory using
the internal call ID. Trace retention is 24 hours. There is no registered trace
lookup tool or separate operator command.
