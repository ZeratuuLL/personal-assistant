# Shared assistant execution

Audience: assistants using repository skills, and developers integrating or maintaining their execution path.

`run_cli` recognizes a maintained command, checks its declared interface, and runs
its existing implementation. The catalog selects specific repository launchers
and npm scripts. Python and TypeScript utilities keep their provider logic,
credentials, recovery, and results.

## Assistant use

The canonical workflows are `skills/<name>/SKILL.md` and their linked references
under [`skills/`](../../skills/). Claude Code and Codex discover those same files
through `.claude/skills` and `.agents/skills`. A self-managed loop loads these
canonical files as its model instructions.

Each skill shows command inputs. Send one as the `command` string to a tool named
`run_cli`. A JSON document shown after the command is its optional `payload`.
For coding hosts, prefix the command with `bin/run_cli` from the repository root:

```bash
bin/run_cli bin/weather search 'Cambridge' --country US
bin/run_cli bin/weather get --latitude 42.3751 --longitude -71.1056 \
  --timezone America/New_York --date tomorrow --units imperial --country US
```

On coding hosts, use `bin/run_cli --describe` for the tool contract and
`bin/run_cli --list` for supported commands and parameters. Correct rejected
inputs using the owning skill and catalog, then submit the corrected input to
`run_cli` again. The command blocks in skills are inputs to this interface.

The launcher uses `uv run --frozen` and the repository's locked Python environment.
Normal repository setup installs the required dependencies. Its allowlist is the
command catalog, not the `uv` executable or a general interpreter prefix.

Read the returned `status` first:

- `completed`: execution ended. Inspect `exit_code`, `output`, and any `stderr`.
  A completed execution can contain a utility failure or a partial result.
- `running`: keep the opaque `job` identifier and follow that job. The description
  reports the wait limit; the default is 20 seconds. Relay human-action messages
  while the same job continues.
- `cancelled`: cancellation was requested; read any output already produced and
  preserve any uncertainty the utility reports.
- `rejected`: the command did not execute. Correct the supported command or the
  named parameter using the owning skill and the catalog.

Request modes print one JSON result and exit zero when that result was returned.
The utility's exit code is inside the result. `output` is parsed JSON when stdout
is one JSON document, and text otherwise. Interpret it using the utility's own
contract, including useful output returned with a nonzero exit code.

```bash
bin/run_cli --job JOB_ID
bin/run_cli --job JOB_ID --cancel
bin/run_cli --diagnostic '/path/printed/by/the/tool'
```

Status checks do not launch another operation. Cancel the existing job to stop
it. A diagnostic read is available for a path a kept job printed with its
declared diagnostic marker; another path is rejected without being read.

Follow each skill's account selection, authorization, refusal, freshness, and
retry rules. A draft does not authorize a write. Keep `--intent`, `--confirm`,
`--dry-run`, profile, and workspace choices explicit where the skill requires
them. These are assistant workflows; repository development retains the native
coding tools and direct CLI interfaces.

## JSON payloads

For `--arguments-file` and `--request-file`, use `-` and provide a JSON object as
`payload`. The maintained interface delivers it to the utility; the calling
assistant creates no argument file. In a coding host, the object goes on stdin:

```bash
bin/run_cli ./bin/notion call --source notion --profile NAME notion-fetch \
  --workspace default --intent read --arguments-file - <<'JSON'
{"id":"notion://docs/enhanced-markdown-spec"}
JSON
```

The same request can be supplied as one JSON object:

```bash
bin/run_cli --request <<'JSON'
{"command":"./bin/notion call --source notion --profile NAME notion-fetch --workspace default --intent read --arguments-file -","payload":{"id":"notion://docs/enhanced-markdown-spec"}}
JSON
```

Replace `NAME` with the user's selected profile. Existing direct clients can
still use the utilities' file inputs. Assistant calls use the managed payload
path above.

## Callable and tool contract

`packages.run_cli.backend.handle(request)` returns the same result as the CLI.
It accepts these request shapes:

| Input | Operation |
| --- | --- |
| `{"command":"..."}` | Execute one supported command |
| `{"command":"...","payload":{}}` | Execute with a JSON payload |
| `{"job":"..."}` | Read job status |
| `{"job":"...","cancel":true}` | Cancel that job |
| `{"diagnostic":"..."}` | Read a reported diagnostic |

For integrations that already hold an argument vector, `handle_words(words,
payload)` skips text splitting and uses the same classification and execution.
The command-text contract performs no variable expansion, substitution, pipeline,
redirection, or shell execution:

- Unquoted spaces separate words. Single-quoted text is literal and has no line
  break. Double-quoted text excludes `$`, backticks, backslashes and line breaks.
- Outside quotes, use letters, digits and `- _ . / : , = + @ %`. Quote values
  containing spaces, Unicode or other punctuation.
- Quoted and unquoted segments can adjoin. The `'\''` form preserves an
  apostrophe. Outside quotes, a backslash followed by a line break joins lines;
  other backslashes are invalid except a backslash escaping a single quote.

Coding hosts still use their shell to invoke the executable. Use literal shell
quoting or the JSON request mode for data containing shell syntax.

Rejections have exactly these shapes and messages:

```json
{"status":"rejected","error":"unsupported_command","message":"This command is not supported. Check the skill instructions for the right command."}
```

```json
{"status":"rejected","error":"invalid_parameter","parameter":"--units","message":"Invalid parameter: --units."}
```

```json
{"status":"rejected","error":"invalid_parameter","parameter":null,"message":"Invalid parameter."}
```

Unsupported commands and invalid command-text forms take precedence over
parameter faults. Parameter errors name an option or positional when possible,
never its value. Validation reads the maintained declarations and starts no
process, network request, credential access, or provider-schema discovery.

The gateway checks required and unknown parameters, surplus positionals, numeric
types, enumerations, and payload delivery. Utility-owned value checks and dynamic
Slack/Notion schemas remain with the utilities. Their failures are completed
executions with the original output and exit code, not rewritten rejections.

## Description and command catalog

```bash
bin/run_cli --describe
bin/run_cli --list
bin/run_cli --check
```

`--describe` prints the `run_cli` name, description, input schema, and wait limit
as JSON. `--list` prints supported commands, IDs, entry points, classes, tags,
providers, and parameter declarations. These are administrative outputs, not
execution-result envelopes.

`--check` reports interface drift in plain text. It exits 0 when consistent,
1 on divergence, and 2 when the check could not run. The library entry is
`uv run --frozen python -m packages.run_cli.check`.
The check needs Node and the dependencies installed by `npm ci`.

[`catalog/`](catalog/) contains one JSON declaration per launcher. Declarations
cover aliases, command words, parameters, payloads, conditional requirements,
diagnostic markers, and deliberate exclusions. Classes describe local information
(`N`), provider reads (`R`), writes (`W`), sign-in/consent (`A`), and local state or
installation changes (`L`). Authorization remains with the skill and caller.

The check compares declarations with the Python parsers and exported TypeScript
tables. It reports conditional requirements and launchers it cannot compare
instead of claiming full parser equality for them. For example, Slack's `call`
requires `TOOL` and a payload even though its flat parser leaves them optional
and the utility enforces them later.

To add a maintained operation:

1. Implement it behind a specific repository entry point and declare its allowed
   interface in the launcher catalog. Update the curated acceptance inventory
   and representative probes for the intended new surface.
2. Run `bin/run_cli --check` and resolve reported differences.
3. Update the owning skill's command example and verify the examples audit.
4. Run the package's automated suite.

## Self-managed decoder

The reference call encoding is a JSON object inside a `tool_call` block:

```text
<tool_call>{"name":"run_cli","arguments":{"command":"bin/weather search 'Cambridge' --country US"}}</tool_call>
```

`packages.run_cli.encoding.extract_calls(text)` extracts these calls in order.
A controller forwards `arguments` unchanged to `handle` only when `name` is
`run_cli`; prose and fenced shell examples are not execution requests. No
command-specific parsing, quoting, validation, or retry logic belongs in the
decoder. The backend owns those decisions. The repository provides a reference
encoding and stand-in decoder tests; model prompting, authentication, billing,
and a complete agent loop belong to the caller.

## Jobs, storage, and limits

The supervisor runs the selected launcher once, using an argument vector and the
repository root. For npm it suppresses npm's own banner while preserving utility
output. It records job progress in the private device store:

```text
~/Library/Application Support/Personal Assistant/run-cli/
```

Finished jobs are retained for 24 hours and pruned on a later submission. Status
requests return the kept result without repeating the command. `PA_RUN_CLI_HOME`
can select isolated state for tests; use checkout-local folders only for synthetic,
non-sensitive fixtures. Live account state and results stay outside checkouts.

Cancellation starts with an interrupt. The supervisor allows cleanup and can
escalate to termination if the process does not exit.

The catalog controls which maintained operation is dispatched. Approved utilities
keep their ordinary file, network, browser, and child-process access. This adds
no OS sandbox or network/filesystem policy. Claude Code and Codex keep their
native tools and can edit the code. A self-managed caller gets an execution
boundary when it exposes this interface as its only execution path.

## Verification

```bash
uv run --frozen python -m unittest discover -s packages/run_cli/tests -t .
bin/run_cli --check
uv run --frozen python -m packages.run_cli.acceptance.skills_examples
uv run --frozen python -m packages.run_cli.acceptance.run_fixture_tests --only T02
```

Recording probes verify dispatch and literal arguments. Offline utility checks,
native-host sessions, and live provider reads are separate evidence; successful
delivery to a recording stub does not establish provider access or completion.

The fixture runner reports groups and rows that were not run; inspect these
alongside its exit code. For live verification, `live_matrix --list-env` prints
the profile-selection environment variables, and `live_matrix --dry-run` checks
planned inputs without calling providers. Invoke both as Python modules under
`packages.run_cli.acceptance`, as above. A dry run exits 1 and never counts as
passed. Exit 0 from a selected subset establishes only that subset's result.
