# Agent session execution

Audience: development agents launching and checking CLI sessions, or changing a development role.

Role definitions, and shared launch, resume, trace-registration, completion,
prompt-isolation, and authentication mechanics.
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

## Session traces

A client's own saved session is the only detailed record of what that session
did. These procedures keep no other copy. A launch pipes the client's output
stream through a filter that keeps identity and completion metadata and discards
everything else. Read a response from its native session and use it in memory.
Do not save output streams, responses, or tool calls to the run directory, the
working plan, or the task event log. Briefs you write stay in the ignored run
directory as launch inputs.

Define the two filters once per shell:

```bash
codex_meta='fromjson? | objects
  | select((.type | tostring | startswith("item.")) | not)
  | {type} + (if .thread_id then {thread_id} else {} end)'
claude_meta='fromjson? | objects
  | if .type == "system" and .subtype == "init" then
      {session_id, startup_model: .model, permission_mode: .permissionMode}
    elif .type == "result" then
      {is_error, terminal_reason, models: ((.modelUsage // {}) | keys),
       denied_tools: [.permission_denials[]?.tool_name]}
    else empty end'
```

The Codex filter keeps event types and the thread ID. The Claude filter keeps
the session ID, the startup model and permission mode, the final error state and
terminal reason, the model names, and the names of denied tools. Neither keeps
the client's final text, whether the run succeeded or ended in error. Lines that
are not JSON are ignored.

Locate a session's native trace by its exact ID, never by recency. These use the
run directory and ID files created under
[generic CLI sessions](#generic-cli-sessions):

```bash
claude_trace=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -type f \
  -name "$(cat "$dev_run_dir/claude.id").jsonl" -print -quit)
codex_trace=$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -type f \
  -name "*-$(cat "$dev_run_dir/codex.id").jsonl" -print -quit)
```

Never edit, move, or delete a client's session files; a missing or changed trace
is reported, not repaired by copying.

### Register each turn

In complex implementation the orchestrator registers every launch and every
resume turn in the
[execution index](working-plans.md#execution-index), including a launch that
fails. Its own launch or resume is the one exception: the main agent registers
those boundaries, as described under
[Orchestrator startup](#orchestrator-startup). The three records go around the
real client invocation:

1. **Dispatch** immediately before invoking the client. Use the orchestrator's
   own client and session ID in `--from`, and `CLIENT:new` in `--to` for a first
   launch.

   ```bash
   task=task-name
   npm run task:log -- "$task" dispatch --execution planner-1 \
     --from codex:"$orchestrator_session" --to claude:new --role planner \
     --summary 'Propose the acceptance tests'
   ```

2. **Launch or resume** with the templates below. Do not dispatch a second turn
   to a session whose current turn has not finished.

3. **Bind** once the session ID is known and the native input exists. The
   metadata file receives the session ID as soon as the client reports it, so
   this may be while the turn is still running; otherwise bind right after the
   completion marker. List the boundary candidates of that one session, then
   name the exact start record:

   ```bash
   npm run task:trace -- "$task" \
     --session claude:"$(cat "$dev_run_dir/claude.id")" --trace "$claude_trace"
   npm run task:log -- "$task" bind --execution planner-1 \
     --session claude:"$(cat "$dev_run_dir/claude.id")" --trace "$claude_trace" \
     --start uuid:replace-with-input-uuid
   ```

4. **Finish** after the completion marker exists and the terminal record has
   been identified:

   ```bash
   npm run task:log -- "$task" finish --execution planner-1 \
     --end uuid:replace-with-final-uuid --outcome completed \
     --exit-code "$(cat "$dev_run_dir/planner-1.exit")"
   ```

A resume dispatches to the existing session and names the finished executions
whose results it carries, for example
`--to claude:"$(cat "$dev_run_dir/claude.id")" --after reviewer-1`. Repeat
`--after` when the turn joins several results. For Codex, bind with
`--start turn:<turn_id>` and finish with `--end ordinal:<n>`, the completion
record of that same turn.

Choose boundaries by identity, never by taking the latest record:

- The start is the record of the prompt that was dispatched. It is not already
  bound to another execution, it was written after this execution's dispatch,
  and on a resume it follows that session's previously finished boundary. For
  Claude, the [prompt audit](#prompt-channel-and-stdin-isolation) reports the
  `uuid` of the record whose text equals the dispatched prompt.
- The end is the final record of the response that answers that prompt. A Claude
  response can hold several records marked as ending the turn, such as a
  thinking record before the text record; choose the last one, or the reference
  cuts the response short.
- If no candidate fits, or more than one does, do not bind or finish on a guess.
  Leave the execution open and record the gap.

The outcome describes the execution; the reference describes the trace. A turn
that failed or was cancelled after writing native records is finished at its
explicit last record and remains a partial trace. When a launch failed without
producing any native record, close it with
`finish --execution X --no-trace --outcome failed --summary TEXT`; that reports a
trace gap and does not claim the client never started. Never mark a turn that
did its work as failed in order to close its registration.

A natively delegated child is covered only by its own session and trace. When
the orchestrator itself performs the spawn or follow-up, it dispatches
immediately before, binds the child's actual session and trace, and finishes at
the child's terminal record; a parent session ID alone does not cover the
child. When a parent launched from the CLI performs the delegation, the
dispatched turn is the parent's: register that turn, and note the child's ID and
trace location when they are observed. The child's turn is then a recorded gap
in the index, not an indexed execution. Do not add a dispatch afterwards for a
handoff the orchestrator did not perform.

### Orchestrator startup

The main agent registers the two boundaries of the orchestrator's own launch or
resume, under the
[writer-transfer rule](working-plans.md#orchestrator-startup). Every later
resume of the orchestrator is a new execution registered the same way.

1. **Main agent, immediately before launching or resuming the orchestrator.**
   Use `CLIENT:new` for a first launch, or the exact existing session when
   reusing an established orchestrator:

   ```bash
   task=task-name
   npm run task:log -- "$task" dispatch --actor main --execution orchestrator-1 \
     --from codex:"$main_session" --to claude:new --role orchestrator \
     --summary 'Hand the goal and constraints to the orchestrator'
   ```

   Put the task ID and this execution ID in the assignment. Then write nothing
   more to the log until the orchestrator's invocation has stopped.

2. **Orchestrator, as its first execution record.** Bind the supplied execution
   to its own actual session, trace file, and the input record that carries the
   assignment, chosen from the candidates of that one session:

   ```bash
   npm run task:log -- "$task" bind --execution orchestrator-1 \
     --session claude:"$own_session" --trace "$own_trace" \
     --start uuid:replace-with-input-uuid
   ```

   The orchestrator then writes the notes and the specialists' records. It does
   not finish this execution. When its invocation ends, it returns the
   execution ID and the native references it observed: session ID, trace path,
   and input record ID, with no transcript content.

3. **Main agent, after the orchestrator's invocation has actually ended**, by
   completion notification or process termination. Resolve the terminal record,
   or the last record of a failed or cancelled turn, in that native session:

   ```bash
   npm run task:log -- "$task" finish --actor main --execution orchestrator-1 \
     --end uuid:replace-with-final-uuid --outcome completed
   ```

Until step 3 the execution is open and is reported as open. If the orchestrator
cannot establish its own session or input record, or the main agent cannot
resolve the end, the active writer records the gap in a note and leaves the
registration open rather than guessing. Use
`finish --actor main --execution X --no-trace --outcome failed --summary TEXT`
only when the launch failed without producing any native record.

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

- **Model and effort** come from the definition where it sets them. The planner
  and reviewer definitions do: launch the mentors on those settings, and never
  change an established mentor's model or effort. The implementer definition
  sets neither, because every implementer launch, the first as well as a retry,
  takes the model and effort that
  [worker selection and retries](coordination.md#worker-selection-and-retries)
  gives for the task's rating. Select them with a control the client supports
  while still loading the implementer definition, so the persona is retained:
  - from a shell or from Codex,
    `claude --agent implementer --model MODEL --effort EFFORT`;
  - from inside a Claude Code session, the model and effort named in the
    delegation, where the host's delegation tool accepts them;
  - for Codex, a parent session started with the rated `--model` and
    `model_reasoning_effort` that delegates to the `implementer` agent by name.
    Whether a delegated agent whose definition sets no model then runs on its
    parent's settings has not been established here.

  Record both the selected and the observed configuration. When the observed
  model or effort differs from the selection, the selection did not take
  effect: record that and correct the launch instead of reporting the rated
  tier. A launch that changes the model by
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
markers, ID extraction, and prompt checks as the generic templates, and is
registered as described under [Register each turn](#register-each-turn). For
Claude Code:

```bash
(
  (
    claude -p --agent planner --permission-mode plan \
      --output-format stream-json --verbose < "$dev_run_dir/brief.md"
    printf '%s\n' "$?" > "$dev_run_dir/planner-1.status"
  ) | jq -cR --unbuffered "$claude_meta" > "$dev_run_dir/planner-1.meta.jsonl"
  mv "$dev_run_dir/planner-1.status" "$dev_run_dir/planner-1.exit"
) 2> "$dev_run_dir/planner-1.stderr" &
```

For Codex, start a parent session and put the delegation in its prompt. For a
role whose definition sets a model, such as the reviewer here, the parent's
model flags do not apply to the role; the definition's settings do.
Begin `brief.md` with the request, followed by the brief itself:

```text
Delegate this review to the custom agent named reviewer. Do not review it
yourself. Return that agent's findings and verdict unchanged, and report the
agent's ID.
```

```bash
(
  (
    codex exec --sandbox read-only --json - < "$dev_run_dir/brief.md"
    printf '%s\n' "$?" > "$dev_run_dir/reviewer-1.status"
  ) | jq -cR --unbuffered "$codex_meta" > "$dev_run_dir/reviewer-1.meta.jsonl"
  mv "$dev_run_dir/reviewer-1.status" "$dev_run_dir/reviewer-1.exit"
) 2> "$dev_run_dir/reviewer-1.stderr" &
```

Before accepting the result, confirm from the native session that the named
agent actually ran. If the parent answered itself, the session is generic:
record it as such and relaunch.

When a mentor is unavailable, do not launch a new session for the missing role.
Under the
[availability fallback](acceptance-and-review.md#success-criteria-and-mentors),
the other established mentor performs both responsibilities in its existing
session and role.

## Generic CLI sessions

The templates in this section create generic sessions: the flags choose the
model, effort, and mode, and no role definition is loaded. They are the
reference for run directories, background wrappers, completion markers, session
IDs, resume, and model checks, which role launches share. They use the filters
from [Session traces](#session-traces). Use them directly for
[documentation-only review](acceptance-and-review.md#documentation-only-review)
and other sessions that need no role; for a planner or reviewer in complex
implementation, use [Launch a role](#launch-a-role).

### Planning and review sessions

Create one private mentor run directory per effort, replacing `task-name` below.
Keep its path, persistent mentor session IDs, workspace, roles,
permissions, requested/observed model and effort, and latest result in a local
session note. Briefs stay in the ignored run directory and responses stay in the
native sessions; unreported metadata is unknown.
Run these examples from the active development checkout's root. Keep credentials,
authenticated state, and private user data out of development records.
In complex implementation the orchestrator also
[registers each launch and resume turn](#register-each-turn).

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

Each background wrapper keeps only the filtered metadata of its CLI's output and
writes a numbered `.exit` file after the CLI and the filter have both finished,
preserving the CLI's actual exit status
even when the launching shell is no longer available. Use new numbered files for
each turn so an old completion marker cannot be mistaken for the current result.

```bash
(
  (
    codex exec --sandbox read-only --model gpt-6-astra \
      -c 'model_reasoning_effort="xhigh"' --json - < "$dev_run_dir/brief.md"
    printf '%s\n' "$?" > "$dev_run_dir/codex-1.status"
  ) | jq -cR --unbuffered "$codex_meta" > "$dev_run_dir/codex-1.meta.jsonl"
  mv "$dev_run_dir/codex-1.status" "$dev_run_dir/codex-1.exit"
) 2> "$dev_run_dir/codex-1.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/codex.pid"

(
  (
    claude -p --model fable --effort xhigh --permission-mode plan \
      --output-format stream-json --verbose < "$dev_run_dir/brief.md"
    printf '%s\n' "$?" > "$dev_run_dir/claude-1.status"
  ) | jq -cR --unbuffered "$claude_meta" > "$dev_run_dir/claude-1.meta.jsonl"
  mv "$dev_run_dir/claude-1.status" "$dev_run_dir/claude-1.exit"
) 2> "$dev_run_dir/claude-1.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/claude.pid"
```

Claude uses native Plan mode. `codex exec` has no Plan-mode flag: its fallback is
the read-only sandbox plus the planning-only brief. Assign implementation through the [coordination procedure](coordination.md),
using each node's separate worktree after the plan and DAG are current.

Before accepting a session's ID or result, or resuming it, require the completion
marker for every job started.
If a marker is absent or empty, the job has not reported completion: keep waiting
or investigate its status; do not run acceptance or resume commands. Reading the
session ID from the metadata file earlier, only to bind a running turn, does not
accept the session. These checks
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
jq -r 'select(.thread_id) | .thread_id' "$dev_run_dir/codex-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/codex.id"
jq -r 'select(.session_id) | .session_id' "$dev_run_dir/claude-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/claude.id"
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
  (
    codex exec --sandbox read-only --model gpt-6-astra \
      -c 'model_reasoning_effort="xhigh"' --json \
      resume "$(cat "$dev_run_dir/codex.id")" - < "$dev_run_dir/feedback.md"
    printf '%s\n' "$?" > "$dev_run_dir/codex-2.status"
  ) | jq -cR --unbuffered "$codex_meta" > "$dev_run_dir/codex-2.meta.jsonl"
  mv "$dev_run_dir/codex-2.status" "$dev_run_dir/codex-2.exit"
) 2> "$dev_run_dir/codex-2.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/codex.pid"

(
  (
    claude -p --resume "$(cat "$dev_run_dir/claude.id")" \
      --output-format stream-json --verbose < "$dev_run_dir/feedback.md"
    printf '%s\n' "$?" > "$dev_run_dir/claude-2.status"
  ) | jq -cR --unbuffered "$claude_meta" > "$dev_run_dir/claude-2.meta.jsonl"
  mv "$dev_run_dir/claude-2.status" "$dev_run_dir/claude-2.exit"
) 2> "$dev_run_dir/claude-2.stderr" &
printf '%s\n' "$!" > "$dev_run_dir/claude.pid"
```

Apply the same completion checks to the numbered `.exit` files for each follow-up.
Inspect each turn's session ID, startup model, startup permission mode, and final
state in its numbered metadata file, and confirm that a resume reported the same
session ID. Read the models that actually responded from the native trace,
located as described under [Session traces](#session-traces):

```bash
cat "$dev_run_dir/claude-1.meta.jsonl"
test -n "$claude_trace" || { echo "Claude trace not found" >&2; exit 1; }
jq -r 'select(.type == "assistant") | .message.model' "$claude_trace" | sort -u
```

Codex's response stream may omit model metadata. Inspect the turn context in its
native trace for the exact session ID:

```bash
test -n "$codex_trace" || { echo "Codex trace not found" >&2; exit 1; }
jq -c 'select(.type == "turn_context") | .payload | {model, effort}' \
  "$codex_trace"
```

Number subsequent prompts and metadata files separately. Keep session persistence on;
do not use `--last`, `--continue`, or fork a discussion to exchange feedback.
A new metadata file or review round does not mean a new mentor session. If an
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
[fresh E2E procedure](acceptance-and-review.md#fresh-e2e-task), which runs one
client per attempt and saves that session's ID as `e2e.id`; run only the audit
for the client that ran. For mentor sessions,
substitute the current brief and mentor ID. For Claude, locate the transcript by session ID and read the first
string-content user record:

```bash
claude_transcript=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -type f \
  -name "$(cat "$dev_run_dir/e2e.id").jsonl" -print -quit)
test -n "$claude_transcript" || { echo "Claude transcript not found" >&2; exit 1; }
jq --rawfile task "$dev_run_dir/task.md" -c \
  'select(.type == "user" and (.message.content | type) == "string")
   | .message.content as $m
   | {uuid, chars: ($m | length), equals_task: (($m | rtrimstr("\n")) == ($task | rtrimstr("\n")))}' \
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
run's brief and ID files; on a resumed turn, the record that equals the dispatched
prompt is that turn's input, and its `uuid` is the start selector for
[binding](#register-each-turn). Keep the audit file in the run directory and cite it, with
the session ID and the observed model, in the session note; it holds record IDs,
counts and verdicts, not the prompt text. Any appended content, such as launcher source, shell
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

Judge a run by its exit code and the final `is_error` and `terminal_reason`
values in its metadata file. To tell which failure occurred, read the final
result in the exact native session and use it in memory; do not copy it into the
metadata file or the run directory. When the launch wrote no native record, the
exit code, the process's error output, and the status check above are the
evidence.
In the client's stream, `subtype: "success"` only means a structured result was
emitted, and `apiKeySource: "none"` is normal for subscription authentication.
The final result distinguishes these cases:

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
