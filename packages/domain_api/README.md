# Domain task tools

## Assistant use

Use registered domain tools with typed parameters. The
[canonical skills](../../docs/capabilities.md) contain their tool arguments,
task selection, authorization and result interpretation. Each domain has its own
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

Claude, Codex and self-managed loops share the private invocation registry and
dispatcher. Host adapters translate call/result frames, not task implementations.
The repository app loads
[assistant-mode instructions](../agent/assistant-mode.md) only for its assistant
runtime. Native development sessions retain their coding tools.

`bin/pa-tools` provides a stdio MCP wrapper over the same backend. MCP registration
connects ordinary native clients to these tools; it does not move their model
loops into the repository app. Actual model requests and calls establish whether
an app adapter applies its visibility policy correctly.

### Tool visibility by mode

- **Standalone Claude Code or Codex:** the connected task server publishes every
  task tool's normal name and parameter schema from the start. Skills teach use;
  they do not unlock registration. The native client keeps its normal built-in
  tools, environment and authentication.
- **Repository app with a native backend:** the vendor's client owns its loop and
  login. All public task definitions are available from startup, just as in
  standalone clients. Skills teach usage; app-specific generic execution
  restrictions still apply.
- **Repository app with its own API loop:** the app owns model requests and
  context. OpenAI and Anthropic API runtimes expose direct tools initially and
  add definitions associated with loaded skills. The future local-model runtime
  would use this same managed loop; it is unimplemented and out of scope.

For app-owned API runtimes, the initial direct tool is the skill loader. Skill-associated definitions
accumulate for the conversation, including after later turns and restart; loading
two skills retains both sets. Unloaded skills do not expose their tool names,
schemas or deferred inventories. This policy changes model visibility, not the
registry's callable set: complete valid registered calls can execute before
expansion, subject to ordinary operation, parameter and read/write authorization.

Ordinary native app launches use `bin/pa-tools --require-invocation-channel`.
The MCP server publishes all public task definitions from startup, independently
of skill loading. Local calls and results preserve a supplied vendor call ID.
When the vendor supplies none, the app allocates an MCP request ID for its local
execution records. Private records distinguish `native` and `app_mcp` origins;
older records without an origin retain their native interpretation. IDs are not
inferred by matching tool arguments. Scope, call binding and execution identity
remain stable for begin/result records, duplicate detection and cancellation.
Those records are drained before settlement and preserve app-side effects and
loader results. App-owned IDs do not prove model consumption, native history or
cross-backend coverage. The vendor CLI still owns its normal protocol correlation,
session history, authentication and provider requests. A vendor call ID is not a
prerequisite for ordinary MCP execution or same-vendor session resume.
Same-runtime resume uses the saved vendor session independently of exhaustive
native tool-history coverage. Known undelivered app outcomes and foreign-history
handoffs have separate checks. A native client's actual model-context contents
and live task behavior require separate verification. See
[native runtime boundaries](../agent/README.md#native-runtime-boundaries) for
resume and cross-backend coverage limits, and [Product design and scope](../../docs/product.md)
for the authoritative backend boundaries.

### Skill loading and structured calls

App bootstrap contains canonical skill names/descriptions and the direct loader
`expand_skill_details`, whose arguments are `{"name":"weather"}` for that
skill. The name is canonical, not a file path or opaque ID. Its result is the
complete authored skill text with nothing appended. In app-owned API runtimes,
associated normal tool definitions then join the model's tool list; definitions
associated only with unexpanded skills remain absent. Ordinary native CLIs
already have all public task definitions, and loading a skill only supplies its
usage instructions.

Provider adapters assemble complete structured calls, validate their arguments
through the shared registry and return the public result using the provider's
call correlation. Incomplete arguments do not execute. Registry execution never
checks skill-loading state: valid named calls work before and after expansion,
subject to the existing operation, parameter and read/write boundaries. Private
dispatcher helpers are not model tools.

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
