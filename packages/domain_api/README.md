# Domain task tools

## Assistant use

Use registered domain tools with typed parameters. The
[canonical skills](../../docs/capabilities.md) explain task selection, authorization and result interpretation. Each domain has its own
parameter set. The shared definitions supply validation and the normal tool
schemas exposed under the [mode-specific visibility contract](#tool-visibility-by-mode).
Private utility mappings are never model input.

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

Human sign-in has a 10-minute window from the first human prompt. That prompt and
intermediate progress go to the app and person, never model context. On timeout,
`LOGIN_TIMEOUT` returns:

> Human login is still needed. This attempt timed out after 10 minutes. Make sure
> the person is available to sign in before calling this tool again.

Do not retry automatically. Wait for renewed human availability. The model
receives only final task data or a terminal error; it does not obtain a job
identifier, poll, relay prompts or coordinate sign-in. Resumed model context has
the same boundary.

Known failures have short summaries supported by the backend's evidence. An
unclassified failure returns an unknown-error summary. The assistant does not
receive a diagnostic path or a debugging task. Backend maintainers investigate
the private trace separately.

## Definitions and private execution

`definitions/<domain>.json` is the maintained source for each tool's fields,
operations, defaults, composition rules, effects, error summaries, readiness
markers and private utility mappings. Schemas and the skill index are built in
memory from committed sources; no generated JSON file is required on disk.
Regenerate the parameter reference with
`uv run --frozen python -m packages.domain_api.generate`; add `--check` to check
it without writing. This [maintainer reference](generated/parameters.md) does not
replace the instructions in canonical skills or become model input. Keep skills
shared across hosts.

Validation rejects unsupported names and invalid control fields before provider
or credential access. Declared open task-data maps, such as Notion properties,
are structurally validated first and checked against the selected resource's
current schema before mutation. Provider discovery cannot add callable tools.

`failure_paths` declares failure-code fields in a utility's structured result;
arrays are traversed in order. Hotel uses `sections.failure.code`. At those
positions, classified failures use curated messages and any maintained
`public_code` alias; unlisted codes and catch-alls become `unknown_error`.
Original codes remain private for classification, failure selection, uncertainty
and trace evidence. Public projection does not rewrite ordinary task data.
The operator `step` is removed, while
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

Claude, Codex and owned API loops share the invocation registry and dispatcher.
Adapters translate structured calls/results, not task implementations. Incomplete
arguments do not execute. The app alone loads
[assistant-mode instructions](../agent/assistant-mode.md).

Normal [setup](../../docs/setup.md#connect-your-assistant) registers `bin/pa-tools`
with installed standalone clients. Other MCP hosts register it as a local stdio
server through their supported configuration. Keep host call limits long enough
for the registered operations and human-login window.

### Tool visibility by mode

Ordinary Claude Code and Codex expose all public task definitions at startup,
both standalone and app-delegated. Skills teach usage; standalone clients retain
their normal built-ins. The app denies generic command/code/file execution.
Only the owned OpenAI/Anthropic API runtimes initially expose direct tools
(currently `expand_skill_details`). Loading a skill adds its associated normal
definitions cumulatively, retaining earlier definitions through later turns and
restart. Unloaded skills expose no functional schemas or deferred inventories.
The future local runtime follows the owned policy but is unimplemented.

Visibility never gates execution: complete valid registered calls work before
loading, subject to operation, parameter and read/write authorization.

### Skill loading and structured calls

`expand_skill_details` takes a canonical skill `name`, not a path, and returns
the full authored text as a correlated result without appended instructions.
The app bootstrap supplies skill names/descriptions. Provider adapters preserve
structured call/result correlation; private dispatcher helpers are not tools.

App-native MCP calls use a private invocation channel. Supplied vendor call IDs
are retained; otherwise the app allocates a local request ID. Never infer identity
from arguments. These IDs support duplicate detection, cancellation and durable
local effects, not proof of model consumption or vendor history. See
[native runtime boundaries](../agent/README.md#native-runtime-boundaries) for
continuation limits and [product scope](../../docs/product.md) for ownership.

### Legacy completed-text decoder

The optional legacy decoder accepts completed tagged JSON, for example:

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
The app-owned API runtimes use provider-native structured calls rather than this
text decoder; it is not a fallback for an unsupported provider contract.
Keep the record's private call ID and trace correlation in host records; do not
feed the whole record to the assistant. A call starts with its opening tag
outside a Markdown fence, followed by `{`. Calls in surrounding prose or inline
single-backtick text are decoded; fenced examples are never dispatched or answered.
Unsupported emitted calls and invalid emitted input receive concise rejections,
without being executed. No string is evaluated as Python, JavaScript or shell.

The host owns model context, authorized bindings and lifecycle delivery. Model
data cannot change trusted definitions or their private utility mappings. Export
normal schemas under the mode-specific visibility policy and preserve the
read/write boundary when authorizing execution.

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
