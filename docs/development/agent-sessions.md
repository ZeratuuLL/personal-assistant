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
[tracked runtime inputs](documentation.md#writing-and-retained-artifacts).

## Launch a role

A session holds a role only when its client loaded that role's generated
definition. Passing `--model` and an effort to a CLI selects a model, not a
role: such a session is a [generic CLI session](#generic-cli-sessions) with no
persona. Telling a generic session to read a role file does not make it that
role either. Record which kind each session is, and never report a generic
session as a role session.

The supported routes differ by client. Recheck them after upgrades against
`claude --help`, `codex --help`, `codex exec --help`, and the clients' subagent
documentation: [Claude Code](https://code.claude.com/docs/en/sub-agents) and
[Codex](https://learn.chatgpt.com/docs/agent-configuration/subagents).

| Route | How the role is selected | Session to record and reuse |
| --- | --- | --- |
| Claude Code, from a shell or from Codex | `claude --agent <role>` starts a session as that role | That session's ID, resumed with `claude --resume` |
| Claude Code, from inside a Claude Code session | The hosting session delegates to the subagent named `<role>` | The subagent's ID, continued from the same hosting session |
| Codex | A parent Codex session is asked, by name, to delegate to the `<role>` agent | The parent session's ID, resumed with `codex exec resume`, plus the role agent's ID when the parent reports one |

Codex has no command-line selector for a custom agent: `codex --help` and
`codex exec --help` list no `--agent` option, and the Codex documentation selects
a custom agent by naming it in a delegation request. Where the host exposes a
native spawn tool with an agent-type field, the parent passes the role name
there. Creating the parent CLI session and selecting the role are therefore two
separate steps, and only the second loads the persona.

Boundaries that hold on every route:

- **Model and effort** default to the definition's settings for that client.
  Launch planner and reviewer mentors on those defaults, and never change an
  established mentor's model or effort. An implementer retry may select a
  different model or effort under
  [worker selection and retries](coordination.md#worker-selection-and-retries):
  apply it with a control the client supports while still loading the
  implementer definition, so the persona is retained, and record both the
  selected and the observed configuration. A launch that changes the model by
  dropping the definition is a generic session, not the role. Verify the model
  the session actually reported, as described under
  [generic CLI sessions](#generic-cli-sessions); an unobserved value is unknown.
- **Permissions** are not part of a definition. A role session works within what
  its launch or its parent allows: the `--permission-mode` given to
  `claude --agent`, or the parent session's sandbox and approvals for a
  delegated subagent. Launch planner and reviewer sessions for planning and
  review only, with the planning-or-review modes listed under
  [generic CLI sessions](#generic-cli-sessions).
- **Persistence** belongs to the recorded session. Keep one planner and one
  reviewer for the effort and return every later round to the same IDs. For a
  delegated Codex role, resume the same parent and ask it to continue the same
  named agent. Whether a client restores a delegated subagent's own context
  after its parent is resumed has not been established here, so do not assume
  continuity. Supplying more context to the same real session is fine. If the
  original delegated mentor cannot actually be resumed, record that and follow
  the other-mentor or blockage
  [fallback](acceptance-and-review.md#success-criteria-and-mentors); do not
  silently recreate it, and do not treat re-supplied plan text as a substitute
  for the same session. A resumed session keeps its
  identity, not necessarily its launch permissions: check the mode it reports
  and the available permission evidence, as described under
  [generic CLI sessions](#generic-cli-sessions).
- **Nesting.** Do not launch a nested `claude` process from a Claude Code
  session; delegate to the named subagent instead.

A role launch from a shell uses the same run directory, wrappers, completion
markers, ID extraction, and prompt checks as the generic templates. For Claude
Code:

```bash
(
  role_exit=0
  claude -p --agent planner --permission-mode plan \
    --output-format stream-json --verbose \
    < "$dev_run_dir/brief.md" > "$dev_run_dir/planner-1.jsonl" || role_exit=$?
  printf '%s\n' "$role_exit" > "$dev_run_dir/planner-1.exit"
) 2> "$dev_run_dir/planner-1.stderr" &
```

For Codex, start a parent session and put the delegation in its prompt. The
parent's model flags do not apply to the role; the definition's settings do.
Begin `brief.md` with the request, followed by the brief itself:

```text
Delegate this review to the custom agent named reviewer. Do not review it
yourself. Return that agent's findings and verdict unchanged, and report the
agent's ID.
```

```bash
(
  role_exit=0
  codex exec --sandbox read-only --json - \
    < "$dev_run_dir/brief.md" > "$dev_run_dir/reviewer-1.jsonl" || role_exit=$?
  printf '%s\n' "$role_exit" > "$dev_run_dir/reviewer-1.exit"
) 2> "$dev_run_dir/reviewer-1.stderr" &
```

Before accepting the result, confirm from the output or saved transcript that
the named agent actually ran. If the parent answered itself, the session is
generic: record it as such and relaunch.

When a mentor is unavailable, do not launch a new session for the missing role.
Under the
[availability fallback](acceptance-and-review.md#success-criteria-and-mentors),
the other established mentor performs both responsibilities in its existing
session and role.

## Generic CLI sessions

The templates in this section create generic sessions: the flags choose the
model, effort, and mode, and no role definition is loaded. They are the
reference for run directories, background wrappers, completion markers, session
IDs, resume, and model checks, which role launches share. Use them directly for
[documentation-only review](acceptance-and-review.md#documentation-only-review)
and other sessions that need no role; for a planner or reviewer in complex
implementation, use [Launch a role](#launch-a-role).

### Planning and review sessions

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
ID and do not fork. Do not choose a different Claude model, effort, or permission
mode on a resume. Restoring the session's original launch configuration is not an
override; see the note after the mode table below. The examples show the bare
resume:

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

Choose these mode flags at initialization; authorized test execution uses a
separate worker. Do not assume that a launch's permission mode or its
`--allowedTools` grants persist into a resumed turn; a resume may start in the
client's default mode without them. After each resume, inspect the startup mode
the session reported and whatever permission evidence is available, such as
reported denials. Grants the client does not report are unknown. Never claim
that a resumed session kept Plan mode because it was launched in it.

When the client did not keep them, resume again repeating the same flags the
session was originally authorized with: the same permission mode and the same
narrowly scoped `--allowedTools`. That restores the unchanged original
configuration. It is different from choosing new overrides: do not change the
model, effort, or mode, and never silently broaden the grants beyond the
original launch. When a tool is refused, report it; do not route the refused
action through another tool.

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
