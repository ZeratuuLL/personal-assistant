# Agent session execution

Audience: development agents launching and checking CLI sessions, or changing a development role.

Role definitions, and shared launch, resume, completion, prompt-isolation, and
authentication mechanics.
For stage order and briefs, follow [acceptance and review](acceptance-and-review.md).
Run from the intended checkout. Recheck `codex exec --help`,
`codex exec resume --help`, and `claude --help` after upgrades.

## Role definitions

Each development role is written once in `agents/<role>.md`, and both clients'
native configurations are generated from it. The sources are
[orchestrator](../../agents/orchestrator.md), [planner](../../agents/planner.md),
[implementer](../../agents/implementer.md), and
[reviewer](../../agents/reviewer.md); the [execution flow](execution-flow.md)
explains how the roles work together. A source is YAML frontmatter followed by
the role's full persona:

| Field | Meaning |
| --- | --- |
| `name` | The role's name, matching the file name |
| `description` | A short description of the role |
| `claude` | Optional Claude Code settings; supported keys are `model` and `effort` |
| `codex` | Optional Codex settings; supported keys are `model` and `model_reasoning_effort` |
| Body | The complete persona, shared by both clients |

Generation diagnoses any other field instead of dropping it silently. Each
client's settings are chosen separately: neither the tooling nor this guidance
claims that two clients' models, efforts, or permissions are equivalent.

```bash
npm run agents:generate
npm run agents:check
```

- `agents:generate` discovers every source in `agents/`, with no separate role
  list, and writes `.claude/agents/<name>.md` and `.codex/agents/<name>.toml`.
  Each output embeds the complete persona with that client's settings, so a
  session never depends on reading the source. It never deletes: a file in a
  native folder that no source produces is reported and left in place for a
  person to remove.
- `agents:check` renders the expected outputs in memory and compares the complete
  file sets and contents with the native folders, without writing anything. It
  reports missing, stale, and extra files. A repository with no sources and no
  generated files is consistent.

To change a role, edit its source, run `agents:generate`, confirm with
`agents:check`, and commit the source together with both generated files. Never
edit a generated file by hand; these are
[tracked runtime inputs](documentation.md#writing-and-retained-artifacts). A
session takes a role by loading its generated definition through the client's
own agent mechanism.

## Planning and review sessions

Create one private mentor run directory per effort, replacing `task-name` below.
Keep its path, persistent mentor session IDs, workspace, roles,
permissions, requested/observed model and effort, and latest result in a local
session note. Raw prompts and outputs stay outside Git; unreported metadata is unknown.
Run these examples from the active development checkout's root. Keep credentials,
authenticated state, and private user data out of development records.
In complex implementation the orchestrator also records each session start and
resume in the [task event log](working-plans.md#task-event-log).

```bash
umask 077
dev_run_dir=".dev/task-name/mentors"
mkdir -p "$(dirname "$dev_run_dir")"
mkdir "$dev_run_dir"
```

Write `brief.md` using the current stage's
[mentor-discussion instructions](acceptance-and-review.md#run-the-mentor-discussions)
or [documentation-only review instructions](acceptance-and-review.md#documentation-only-review).
Every brief requests planning or review only, without implementation.
Use the role, model, effort, persistence, and availability requirements in
[acceptance and review](acceptance-and-review.md#success-criteria-and-mentors).
Launch the mentors in the order that stage requires; documentation-only reviews
may run concurrently. When only one mentor is available, run and validate only
that mentor's commands. These standalone Claude commands are for Codex or a human
shell; from a Claude Code orchestrator, use and resume a persistent Fable mentor
rather than launching a nested Claude process.

Each background wrapper writes a
numbered `.exit` file after its CLI finishes, preserving the actual exit status
even when the launching shell is no longer available. Use new numbered files for
each turn so an old completion marker cannot be mistaken for the current result.

```bash
(
  mentor_exit=0
  codex exec --sandbox read-only --model gpt-6-astra \
    -c 'model_reasoning_effort="xhigh"' --json - \
    < "$dev_run_dir/brief.md" > "$dev_run_dir/codex-1.jsonl" || mentor_exit=$?
  printf '%s\n' "$mentor_exit" > "$dev_run_dir/codex-1.exit"
) 2> "$dev_run_dir/codex-1.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/codex.pid"

(
  mentor_exit=0
  claude -p --model fable --effort xhigh --permission-mode plan \
    --output-format stream-json --verbose \
    < "$dev_run_dir/brief.md" > "$dev_run_dir/claude-1.jsonl" || mentor_exit=$?
  printf '%s\n' "$mentor_exit" > "$dev_run_dir/claude-1.exit"
) 2> "$dev_run_dir/claude-1.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/claude.pid"
```

Claude uses native Plan mode. `codex exec` has no Plan-mode flag: its fallback is
the read-only sandbox plus the planning-only brief. Assign implementation through the [coordination procedure](coordination.md),
using each node's separate worktree after the plan and DAG are current.

Before extracting IDs, require the completion marker for every job started.
If a marker is absent or empty, the job has not reported completion: keep waiting
or investigate its status; do not run extraction or resume commands. These checks
may be repeated from any shell with `dev_run_dir` set. Do not infer successful
completion from a PID, background-launch status, or an absent process alone.

```bash
test -s "$dev_run_dir/codex-1.exit" || { echo "Codex has not reported completion" >&2; exit 1; }
test -s "$dev_run_dir/claude-1.exit" || { echo "Claude has not reported completion" >&2; exit 1; }
cat "$dev_run_dir/codex-1.exit" "$dev_run_dir/claude-1.exit"
```

Save the returned IDs, including after a failed run when one was emitted, then
validate that each ID is nonempty before accepting or resuming that mentor:

```bash
jq -r 'select(.type == "thread.started") | .thread_id' \
  "$dev_run_dir/codex-1.jsonl" > "$dev_run_dir/codex.id"
jq -r 'select(.type == "system" and .subtype == "init") | .session_id' \
  "$dev_run_dir/claude-1.jsonl" > "$dev_run_dir/claude.id"
test -s "$dev_run_dir/codex.id" || { echo "Codex returned no session ID" >&2; exit 1; }
test -s "$dev_run_dir/claude.id" || { echo "Claude returned no session ID" >&2; exit 1; }
```

Check process exit status, errors, actual response model, and final result before
continuing. An ID alone is not success, and neither is a correct command line: the
session's actual first message is checked as described in
[Prompt channel and stdin isolation](#prompt-channel-and-stdin-isolation). Diagnose
missing IDs or model substitutions; do not silently replace the requested model.
Resume only after that session's current turn finishes. Keep the same full session
ID and startup configuration; do not fork or add Claude model, effort, or permission
overrides to a resume:

```bash
(
  mentor_exit=0
  codex exec --sandbox read-only --model gpt-6-astra \
    -c 'model_reasoning_effort="xhigh"' --json \
    resume "$(cat "$dev_run_dir/codex.id")" - \
    < "$dev_run_dir/feedback.md" > "$dev_run_dir/codex-2.jsonl" || mentor_exit=$?
  printf '%s\n' "$mentor_exit" > "$dev_run_dir/codex-2.exit"
) 2> "$dev_run_dir/codex-2.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/codex.pid"

(
  mentor_exit=0
  claude -p --resume "$(cat "$dev_run_dir/claude.id")" \
    --output-format stream-json --verbose \
    < "$dev_run_dir/feedback.md" > "$dev_run_dir/claude-2.jsonl" || mentor_exit=$?
  printf '%s\n' "$mentor_exit" > "$dev_run_dir/claude-2.exit"
) 2> "$dev_run_dir/claude-2.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/claude.pid"
```

Apply the same completion checks to the numbered `.exit` files for each follow-up.
Inspect each numbered stream's session ID, startup and response models; this
example shows the initial Claude stream:

```bash
jq -c 'if .type == "system" and .subtype == "init" then
  {startup_model: .model, session_id}
elif .type == "assistant" then {response_model: .message.model}
elif .type == "result" then {is_error, modelUsage, permission_denials}
else empty end' "$dev_run_dir/claude-1.jsonl"
```

Codex's response stream may omit model metadata. Locate the saved transcript for
the exact session ID under the configured Codex home, then inspect its turn context:

```bash
codex_session_id=$(cat "$dev_run_dir/codex.id")
codex_transcript=$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -type f \
  -name "*-${codex_session_id}.jsonl" -print -quit)
test -n "$codex_transcript" || { echo "Codex transcript not found" >&2; exit 1; }
jq -c 'select(.type == "turn_context") | .payload | {model, effort}' \
  "$codex_transcript"
```

Number subsequent prompts and outputs separately. Keep session persistence on;
do not use `--last`, `--continue`, or fork a discussion to exchange feedback.
A new output file or review round does not mean a new mentor session. If an
established session cannot resume, retain its ID and use the other mentor as
described in the [mentor policy](acceptance-and-review.md#success-criteria-and-mentors).

Choose these mode flags at initialization. Mentors retain their planning/review
configuration on resume; authorized test execution uses a separate worker:

| Purpose | Codex | Claude Code |
| --- | --- | --- |
| Planning or review | `--sandbox read-only` | `--permission-mode plan` |
| Authorized test execution | `--approve-for-me` | `--permission-mode acceptEdits` |

Claude `acceptEdits` permits file edits; shell commands for tests or builds may
also need narrowly scoped `--allowedTools` permissions.

## Prompt channel and stdin isolation

Each launch delivers its prompt through exactly one channel, and the child's stdin
is set explicitly every time:

- A prompt passed as an argument or through a native launch mechanism (`claude -p
  'text'`, `claude --bg -- 'text'`, a resume with an argument, an orchestrator's
  worker launch) gets a closed stdin: `< /dev/null` in a shell,
  `stdin=subprocess.DEVNULL` from Python. `claude` treats text on its stdin as part
  of the prompt even when a prompt argument is given (piping a file into
  `claude -p 'question'` is a supported pattern), so a launcher that inherits its
  own input stream, such as a script piped into `python -` or `bash -s`, a
  heredoc-fed shell or an interactive terminal, hands the remainder of that stream
  to the session as appended prompt text.
- A CLI that takes its prompt on stdin (`codex exec ... -`, and the
  `claude -p ... < "$dev_run_dir/brief.md"` form above) gets only the dedicated
  prompt file, redirected explicitly as in the examples; closing its stdin would
  remove the prompt. Nothing else may share that stream.
- A child never inherits the launcher's stdin, whichever channel it uses.

A fresh session is accepted only after the actual first task message in the saved
transcript has been compared with the intended request. A new session ID, the
expected argv or the task file's digest alone is insufficient: they show what was
sent, not what the session received. Compare the texts, allowing only a final
newline. The examples below use the task and ID files created by the
[fresh E2E procedure](acceptance-and-review.md#fresh-e2e-task); for mentor sessions,
substitute the current brief and mentor ID. For Claude, locate the transcript by session ID and read the first
string-content user record:

```bash
claude_transcript=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -type f \
  -name "$(cat "$dev_run_dir/claude-e2e.id").jsonl" -print -quit)
test -n "$claude_transcript" || { echo "Claude transcript not found" >&2; exit 1; }
jq --rawfile task "$dev_run_dir/task.md" -c \
  'select(.type == "user" and (.message.content | type) == "string")
   | .message.content as $m
   | {chars: ($m | length), equals_task: (($m | rtrimstr("\n")) == ($task | rtrimstr("\n")))}' \
  "$claude_transcript" > "$dev_run_dir/claude-prompt-audit.jsonl"
```

For Codex, read every user-role message; the CLI injects its instruction files as
earlier user-role messages, so the task appears as its own message:

```bash
codex_transcript=$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -type f \
  -name "*-$(cat "$dev_run_dir/e2e.id").jsonl" -print -quit)
test -n "$codex_transcript" || { echo "Codex transcript not found" >&2; exit 1; }
jq --rawfile task "$dev_run_dir/task.md" -c \
  'select(.type == "response_item" and .payload.type == "message" and .payload.role == "user")
   | ([.payload.content[] | select(.type == "input_text") | .text] | join("")) as $m
   | {chars: ($m | length), equals_task: (($m | rtrimstr("\n")) == ($task | rtrimstr("\n")))}' \
  "$codex_transcript" > "$dev_run_dir/codex-prompt-audit.jsonl"
```

The first line of the Claude audit must report `equals_task: true`; in the Codex
audit exactly one line must, with the task's character count, and no line may carry
the task with anything appended. For a planning or review session, substitute that
run's brief and ID files. Keep the audit file in the run directory and cite it, with
the session ID and the observed model, in the session note; it holds counts and
verdicts, not the prompt text. Any appended content, such as launcher source, shell
text or an inherited conversation, invalidates the run: correct the launcher, then
start another fresh session rather than resuming or reusing the contaminated one.
An initial session whose task was contaminated is not an accepted mentor session;
correct initialization before assigning that role. Do not replace an established
mentor to clear a later bad prompt; report it and use the other mentor if needed.
Record the audit verdict and any launcher correction in the pull request.

## Claude authentication from Codex

Claude's saved `claude.ai` login may be readable on the host but unavailable to a
restricted Codex subprocess. A sandbox result of `loggedIn: false` describes that
process's access; it does not prove that the host login or a saved session is
invalid. Claude documents Keychain as its macOS credential store, but do not claim
which resource is inaccessible without separate evidence.

Before each Claude start or resume from Codex, run the check with the same outer
execution access intended for the Claude command:

```bash
claude auth status > "$dev_run_dir/claude-auth.json"
auth_exit=$?
jq '{loggedIn, authMethod, configDirectory}' "$dev_run_dir/claude-auth.json"
printf 'exit=%s\n' "$auth_exit"
```

Keep that raw file private and outside Git: successful output can include account
and organization metadata. If a restricted check exits 1 with `loggedIn: false`,
request the same read-only check through Codex's approval flow for host execution.
If it then reports the expected login and the same `configDirectory`, run the
intended Claude command through the same approval flow. A different
`configDirectory` indicates a separate environment/configuration issue.

Judge a run by its exit code and final `is_error`, `terminal_reason`, and `result`.
`subtype: "success"` only means a structured result was emitted, and
`apiKeySource: "none"` is normal for subscription authentication.

- `Not logged in · Please run /login`: the process could not use the saved login.
  Retry a failed resume with the exact session ID and prompt through approved host
  execution. After a failed start, start again with host access and save the new ID.
- `Login expired · Please run /login`, or a host-access status that is also logged
  out: the human logs in interactively on the host. `/login` is unavailable under
  `claude -p`.
- Usage-limit or rate-limit messages, including `Request rejected (429)`: wait for
  the stated reset or retry period before retrying that model. The other available
  mentor may cover its role meanwhile. Do not escalate access or re-authenticate.

Claude's `--permission-mode` governs Claude's own tools; it cannot lift the outer
Codex sandbox. Do not work around this boundary by introducing
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or `CLAUDE_CODE_OAUTH_TOKEN`; running
`claude setup-token`, login, or logout from the subprocess; copying credentials or
configuration; using `--bare`, which skips the saved subscription login; or using
`--dangerously-bypass-approvals-and-sandbox`. Any authentication-method change is
a user decision, not an automatic recovery step.

CLI references: [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
and [Claude Code CLI](https://code.claude.com/docs/en/cli-usage).
