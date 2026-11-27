# Development CLI reference

Commands for the [development principles](development.md#principles).
Run from the intended checkout. Recheck `codex exec --help`,
`codex exec resume --help`, and `claude --help` after upgrades.

## Branch or worktree

Simple, low-risk work may use a branch directly. Replace `topic-name` with a new
branch name:

```bash
git switch -c topic-name
```

```bash
main_checkout=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
cd "$main_checkout"
integration_dir=".dev/worktrees/topic-name"
mkdir -p "$(dirname "$integration_dir")"
git worktree add -b topic-name "$integration_dir"
cd "$integration_dir"
```

The second form resolves the main checkout even when run from a linked worktree.
Keep integration and subtask worktrees together under its ignored `.dev/worktrees/`
folder rather than nesting subtask checkouts inside an integration worktree.

For hard work, the orchestrator uses the second form to create the feature branch
and its disposable integration worktree. Record that path. For each DAG node,
create a subtask branch and worktree from the feature branch after its dependencies
have landed, then give the assigned worker that exact path and scope. After the
node passes its acceptance checks, merge the subtask branch directly into the
feature branch without a pull request and remove the subtask worktree and branch.
After every node is integrated, require the fixed acceptance tests to pass and
the mentor review to approve,
then open one pull request from the feature branch to `main`. Leave it open for
the human to merge after required checks and approvals pass, then remove the
feature worktree and branch.
If the task is abandoned, cancel it, stop workers, and remove the isolated work
without merging it into `main`.

## Claude Code orchestrator session

Start a Claude Code session that coordinates this repository on Opus/medium:

```bash
CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 \
  claude --model opus --effort medium
```

Use the rolling `sonnet`, `opus` and `fable` aliases rather than pinning release names.
Normal alias resolution to the current model is expected, not an unexpected model
substitution. Follow the [development policy](development.md#principles): the main
session orchestrates hard work, delegates implementation to separate workers,
and reuses the persistent mentors for planning and review. Disable autonomous
background tasks when multiple agents share a checkout so that the orchestrator
controls scheduling and file ownership; run assigned CLI sessions as background
commands. Mentors use Plan mode for planning and review. Do not launch a nested
`claude` process from a Claude Code session.

Record the main session ID from `/status`, then locate only that session's worker
transcripts and inspect their response models:

```bash
claude_session_id=replace-with-recorded-session-id
claude_session_dir=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" \
  -type d -path "*/$claude_session_id" -print -quit)
test -n "$claude_session_dir" || { echo "Claude session not found" >&2; exit 1; }
for meta in "$claude_session_dir"/subagents/*.meta.json; do
  transcript=${meta%.meta.json}.jsonl
  jq -c 'select(.type == "assistant") | {model: .message.model}' "$transcript"
done
```

The transcript reports the model; do not claim an effort level that was not
observed or recorded. For hard work, treat substantive implementation performed by
the orchestrator or self-review by the implementer as a workflow failure and
reassign the implementation node to a separate worker and return review to the
persistent review mentor.

## Planning and review sessions

Create one private mentor run directory per effort, replacing `task-name` below.
Keep its path, persistent mentor session IDs, workspace, roles,
permissions, requested/observed model and effort, and latest result in a local
session note. Raw prompts and outputs stay outside Git; unreported metadata is unknown.
Run these examples from the active development checkout's root. Keep credentials,
authenticated state, and private user data out of development records.

```bash
umask 077
dev_run_dir=".dev/task-name/mentors"
mkdir -p "$(dirname "$dev_run_dir")"
mkdir "$dev_run_dir"
```

Write `brief.md` in that directory before running a session:

- **Success-test discussion:** give Fable the requested outcome and explicit
  constraints. Ask it to propose only the acceptance tests, without feature/function
  design or task breakdown. Give that proposal to Astra to review coverage and
  unambiguous pass conditions, then return its findings to Fable. Discuss revisions
  in the same sessions until the mentors confirm the tests. Present the tests,
  their rationale, full pass/fail criteria, and exclusions to the human; resolve
  feedback with the same mentors and obtain explicit human approval. Then record
  and freeze the approved baseline in ignored `.dev/`, identified by its content
  digest. Follow the human-review and re-presentation rules in
  [success criteria](development.md#1-discuss-obtain-human-approval-and-freeze-the-success-tests).
  Do not start task breakdown before this discussion is complete.
- **Task-breakdown discussion:** resume Fable with the frozen tests. Ask it to
  derive the necessary features/functions and then the numbered plan, DAG and
  tasks. Resume Astra to review that separate proposal against the fixed tests,
  then return findings to Fable and discuss revisions in the same sessions until
  the breakdown review is complete. Keep this evolving plan in ignored `.dev/`.
  Assign implementation nodes only after this second discussion concludes.
  Changing the frozen tests still requires human approval.
- **Review and replanning:** resume the same mentors with the fixed acceptance
  test IDs, current plan, actual diff and base/head, observed results, and open
  failures. Ask how to pass the tests. Findings must identify the failed test or
  concrete planning gap and its evidence; request an explicit verdict. Assign
  implementation fixes to workers without changing the baseline.
- **Documentation-only changes:** edit directly, then ask both existing mentors
  to review the requested changes and consistency, concurrently when available.
  Initialize a mentor only if this effort has no accepted session for that model.
  Reuse those same sessions to review fixes; no formal plan or end-to-end agent is needed.

Initialize each mentor once. Use Fable for planning and Astra for review when
available; if either is unavailable, record why and use the other for both roles.
For later rounds and the transition between the two discussion stages, resume
the recorded IDs rather than creating new sessions. Apply the availability
fallback to either stage without waiting for an unavailable model. The
standalone Claude commands in this section are for Codex or a human shell. From a
Claude Code orchestrator session, use and resume a persistent Fable mentor at
extra-high effort instead of starting a nested Claude process.
Every mentor brief requests planning or review only, without implementation.
The examples below are launch/resume templates for each mentor. Supply the brief
for the current stage and launch in the order described above; they do not combine
the two discussions or start task breakdown while tests are unresolved.
Documentation-only reviews may run concurrently after the edits. When only one
mentor is available, run and validate only that mentor's commands.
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
the read-only sandbox plus the planning-only brief. Implementation is assigned to
workers in the integration worktree after the plan and DAG are current.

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
described in the [mentor policy](development.md#success-criteria-and-mentors).

Choose these mode flags at initialization. Mentors retain their planning/review
configuration on resume; authorized test execution uses a separate worker:

| Purpose | Codex | Claude Code |
| --- | --- | --- |
| Planning or review | `--sandbox read-only` | `--permission-mode plan` |
| Authorized test execution | `--approve-for-me` | `--permission-mode acceptEdits` |

Claude `acceptEdits` permits file edits; shell commands for tests or builds may
also need narrowly scoped `--allowedTools` permissions.

### Prompt channel and stdin isolation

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
newline. For Claude, locate the transcript by session ID and read the first
string-content user record:

```bash
claude_transcript=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -type f \
  -name "$(cat "$dev_run_dir/e2e.id").jsonl" -print -quit)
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
What the pull request records is the audit verdict and the launcher correction, not a
new history document.

### Claude authentication from Codex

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

## Fresh E2E task

From the active development checkout's root, create a new private run directory,
even in the same shell:

```bash
umask 077
dev_run_dir=".dev/task-name/e2e-1"
mkdir -p "$(dirname "$dev_run_dir")"
mkdir "$dev_run_dir"
```

Write `task.md` there containing only the realistic user request: no implementation
context, plan, steps, commands, tool names, or skill hints.

Run exactly one fresh session, without resume or fork, chosen from the two
alternatives below; do not run both. Rate the task low, medium or high as described
in the [development policy](development.md#principles) and use that tier's model
and effort. Alternative A is the default. Use alternative B only when Claude is
unavailable.

### Alternative A: Claude worker (primary)

Choose the model by rating: low `sonnet`, medium `opus`, high `fable`, each at high
effort. Add only the narrowly scoped `--allowedTools` required by the realistic
task. When launching below the repository root, add the root explicitly so Claude
can complete repository-wide edits. Keep prompts, reviewer packets, session notes,
and raw outputs in the ignored development run directory. If the task must invoke a
reviewer, allow the commands needed to create a restricted subdirectory there and
start that reviewer. The standalone command is preferred. From an Opus orchestrator
session, pass the unchanged realistic request to a fresh, non-fork worker at the
rated model and high effort and apply the same acceptance checks; do not add
implementation hints to make it delegate successfully.

```bash
repo_root=$(git rev-parse --show-toplevel)
claude_model=sonnet  # sonnet (low), opus (medium) or fable (high)
claude -p --model "$claude_model" --effort high --permission-mode acceptEdits \
  --add-dir "$repo_root" --add-dir "$dev_run_dir" \
  --output-format stream-json --verbose \
  < "$dev_run_dir/task.md" > "$dev_run_dir/e2e-1.jsonl"

jq -r 'select(.type == "system" and .subtype == "init") | .session_id' \
  "$dev_run_dir/e2e-1.jsonl" > "$dev_run_dir/e2e.id"
```

After the non-interactive process finishes, a human can continue the saved
conversation from its recorded workspace:

```bash
claude --resume "$(cat "$dev_run_dir/e2e.id")"
```

### Alternative B: Codex worker (only when Claude is unavailable)

Choose the model and effort by rating: low `gpt-5.6-sol` at high effort, medium
`gpt-6-astra` at medium effort, high `gpt-6-astra` at high effort. Use a model
version the installed Codex CLI and account support.

```bash
codex_model=gpt-5.6-sol  # gpt-5.6-sol (low) or gpt-6-astra (medium, high)
codex_effort=high        # medium only for the medium rating
codex exec --approve-for-me --model "$codex_model" \
  -c "model_reasoning_effort=\"$codex_effort\"" --json - \
  < "$dev_run_dir/task.md" > "$dev_run_dir/e2e-1.jsonl"

jq -r 'select(.type == "thread.started") | .thread_id' \
  "$dev_run_dir/e2e-1.jsonl" > "$dev_run_dir/e2e.id"
```

After the non-interactive process finishes, a human can continue the saved
conversation from its recorded workspace:

```bash
codex resume "$(cat "$dev_run_dir/e2e.id")"
```

### Accepting the run

`--approve-for-me` in alternative B retains automatic approval review with a
workspace-write sandbox. For either alternative, arrange required account access
and execution permissions; never bypass approvals to obtain a passing test. Resolve
sandbox or network restrictions before judging the feature. Before reading the
answer, run the first-message comparison from
[Prompt channel and stdin isolation](#prompt-channel-and-stdin-isolation) for the
session. Record the observed result; a blocked task is not a pass, and neither is a
session whose first message is not the task alone. After a failed run, diagnose it,
fix the guide if needed, and repeat with a fresh worker at the next tier of the
chosen provider ladder. After the top tier fails, return to diagnosis and mentor
replanning.

## Credentials

Keychain is the current macOS choice for saved passwords and supported API/OAuth
credentials; browser sessions use protected device storage. A single credential
manager across all integrations is a development principle, not yet implemented
universally. Current enrollment instructions:
[airline](../skills/flight-search/references/keychain.md), [Google](google-workspace.md),
[Notion](notion.md), and [Slack](../skills/slack/references/setup.md).
Browser calls own the session → automated login → manual login fallback;
provider-specific availability is documented in those guides.

CLI references: [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
and [Claude Code CLI](https://code.claude.com/docs/en/cli-usage).
