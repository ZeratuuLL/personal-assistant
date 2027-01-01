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
Monarch calls never ask for a sign-in: they end with an error, and the person
[signs in on the Mac](../monarch/README.md#if-the-sign-in-is-lost).

A flight search or any hotel view may leave the profile out. The utility then
settles it for each source, by the same rule on every call:

| Saved profiles | Airline or hotel chain | Expedia |
| --- | --- | --- |
| One | That profile is used, exactly as if it had been named | The same |
| None | Read as a visitor; a points balance is refused (`ACCOUNT_REQUIRED`) | `EXPEDIA_EMAIL_CHECK_REQUIRED` |
| Several | That source is refused (`PROFILE_CHOICE_REQUIRED`); other sources continue | `EXPEDIA_EMAIL_CHECK_REQUIRED` |

A hotel chain's profile counts only when it has a connection to the browser
installation in use. The profile value `@visitor`, which no alias can equal, asks
for visitor prices; Expedia and points balances refuse it. `connection_status`
needs a named profile. The rule lives in `flight-harness/src/default-profile.ts`,
applied by the flight `cli.ts` and the hotel `layers/dispatch.ts`.

A search whose sign-in ends without a proven sign-in (tab
closed, timed out, not accepted, not set up, another account) also continues
signed out. Each result names the profile it used, and its `pricing_session` and
`pricing_note` say when and why it is a visitor's; only a
sign-in proven for the requested profile is `signed_in`. Expedia results are
always `not_member_priced`. Site blocks, network failures, refusals and
cancellation stay errors.

On hotel and airline sites the person has two minutes to sign in, counted from
when the sign-in tab is actually shown, and at most three minutes from the
handoff; closing the tab ends the wait at once. Other human sign-in, such as
Google, Slack or Notion consent, has a 10-minute window from the first human prompt.
That prompt and
intermediate progress go to the app and person, never model context. When no app
sink exists (a standalone host registers the tool server without one), the
prompt's authored readiness sentence may go to the host as MCP progress on the
host's own progress token: out of band, never in tool results, and nothing else
is sent that way. How the host displays it is host-dependent and not guaranteed.
On timeout, `LOGIN_TIMEOUT` returns the tool's own line. For Google, Slack and
Notion consent, and any tool without a line of its own:

> Human login is still needed. This attempt timed out after 10 minutes. Make sure
> the person is available to sign in before calling this tool again.

For hotel and airline sites:

> Human login is still needed. The person did not sign in within the sign-in time
> (two minutes once the tab was shown). Make sure the person is available to sign
> in before calling this tool again.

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

Each definition is one tool that offers all its operations, by its exact name.
Read and write effects are declared by operation: the tool's description lists the
operations that make changes separately, for use only when the person authorized
the change, and an interrupted or unclassified write is reported as uncertain.
Hosts approve tools by name, so allowing a tool allows its writes too; a host
cannot allow lookups while asking before changes. Only a tool without write
operations declares `readOnlyHint`.

What the assistant must see to choose an operation belongs in the tool description,
within `DESCRIPTION_LIMIT` in [`generate.py`](generate.py). Hosts can drop field
descriptions: Codex removes all of them from an input schema over 5,000 bytes unless
`tool_input_schema_max_bytes` is raised for the server. The app raises it; a
standalone Codex connection uses its own configuration. Rules that matter without
field descriptions also belong in the skill.

## Hosts, events and private evidence

Native MCP and owned API loops share validation and dispatch; adapters translate
calls/results, not task implementations. The app loads
[assistant-mode instructions](../agent/assistant-mode.md). Follow
[one-time host setup](../../docs/setup.md#connect-your-assistant) for standalone
clients; the app's private per-turn connection is independent.

### Tool visibility by mode

Ordinary Claude Code and Codex expose all public task definitions at startup,
both standalone and app-delegated. Skills teach usage; standalone clients retain
their normal built-ins. The app denies generic command/code/file execution.
Only the owned OpenAI/Anthropic API and local-model runtimes initially expose direct tools
(currently `expand_skill_details` and `location`). Loading a skill adds its associated normal
definitions cumulatively, retaining earlier definitions through later turns and
restart. Unloaded skills expose no functional schemas or deferred inventories.

Visibility never gates execution: complete valid registered calls work before
loading, subject to operation and parameter validation.

### Skill loading and structured calls

`expand_skill_details` takes a canonical skill `name`, not a path, and returns
the full authored text as a correlated result without appended instructions.
The app bootstrap supplies skill names/descriptions. Provider adapters preserve
structured call/result correlation; private dispatcher helpers are not tools.

The vendor CLI owns native MCP correlation and full tool/session history.
The app keeps its own copy of each call's arguments and answer, except Maps answers,
not native execution acknowledgements. When the app launches the tool server, every tool declares
`anthropic/maxResultSizeChars`, so Claude Code passes on successful answers of up to 500,000
characters whole; other hosts keep their own limits. Owned API loops retain complete typed calls/results. See [continuation limits](../agent/README.md#native-runtime-boundaries).

The host owns model context, authorized tools and lifecycle delivery. Model
data cannot change trusted definitions or their private utility mappings. Export
normal schemas under the mode-specific visibility policy.

### Location of the current message

`location` takes no arguments and runs no command: the app supplies its result, which
belongs to the message being replied to. [`origin.py`](../agent/origin.py) defines it. Its
description carries all its guidance, because no skill covers it. The result is `ok`
only with a position. Without one it is an error such as `location_off`, whose message gives
the reason, where to change it and that a repeat would answer the same. Without an app, as
in a standalone host, the code is `location_unavailable`.

### Delivery and evidence

Readiness events carry a human-readable prompt while passwords and verification
codes remain in the provider's page. The app delivers progress and terminal
events through turn streams, which any client can join while the turn runs.
Closing a stream does not stop the turn: it runs until it ends by itself, someone
stops it or the server stops, and nothing is replayed or resubmitted. Outstanding
writes remain uncertain. Calls are not settled later by a helper process after
the tool server dies.

Private state, results, captures and traces belong in protected device storage
outside every checkout and system temporary directory. Trace records retain the
useful original error with secrets redacted, indexed by a trusted host call ID or an ID
assigned by the backend. For `weather`, `map` and `monarch` they leave out what the command
printed and keep only the codes, because it can hold where the person is or, for `monarch`, the
person's finances. A failed or stopped `monarch` call also returns none of what the command
printed. The assistant receives no trace lookup tool, path or debugging identifier. See [device
storage](../../docs/device-local-state.md) for integration-specific state.

Maintainers read the private `<call-id>.json` file in the trace directory using
the internal call ID. Trace retention is 24 hours. Each call also has a value-free
request trace under the same ID. `request-trace.ts` writes it from the Node
utilities, including the events the extension relays. `request_trace.py` writes
the dispatcher's records and prunes old files. Each accepts only its own closed
fields. Python takes those the dispatcher writes: `source`, `operation`, `stage`,
`step`, `phase`, `outcome`, `error`, `cause` and `dur`. TypeScript also takes
`coverage`, `counts`, `tier`, `lane`, `blocker`, `at` and `child`.
`traceChildTab` writes the one record shape for the browser
primitives' child-tab events, whatever tool receives them. The extension closes no
child tab and decides nothing about it. Maintainers read the JSON-lines files
directly; their location, retention and record fields are in
[device storage](../../docs/device-local-state.md).
`sign-in-evidence.ts` keeps readable evidence of a sign-in that did not succeed, in
`<call-id>.sign-in.jsonl` beside the request trace. Its `writeSignInEvidence` is the
only writer of that file and redacts everything it writes; utilities pass it page
facts and never write the file themselves.
None of these files has a registered lookup tool.

### Browser placement

The browser extension carries no provider knowledge. Its executors place a tab
exactly as asked. `tab-placement.ts` holds the one local choice of where each
source's primitive tabs open: an inactive tab in an existing window. Its
`hiddenSources` list picks the hotel sources read in
[hidden tabs](../hotel-harness/README.md#hidden-reading). Flight and hotel providers read it for
every primitive `tab.create`, so changing a placement needs no extension change.
