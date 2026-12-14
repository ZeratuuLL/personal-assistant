# Agent session execution

Specialists doing ordinary assigned work need only their persona and affected
component guides.
Read the section needed for the current operation, not this whole reference at
every handoff. Recheck installed CLI help after upgrades.

## Role definitions

Write complete personas once in `agents/<name>.md`: YAML frontmatter plus body.
This is the role's main instruction file; list its required reading here.
Supported fields are `name` (matching filename), `description`, optional `claude`
settings (`model`, `effort`) and optional `codex` settings (`model`,
`model_reasoning_effort`). Unknown fields are errors; client settings are separate,
without claiming model/effort equivalence.

```bash
npm run agents:generate
npm run agents:check
```

Generation discovers sources and embeds full personas in `.claude/agents/*.md`
and `.codex/agents/*.toml`. It never deletes extras. The read-only check compares
complete sets and contents, rejecting missing/stale/extra files; all-empty is
consistent. Commit sources and generated runtime inputs together. Never hand-edit
outputs. Roles retain their full duties; shared procedure details live in the
guide owning that procedure.

## Launch a role

A model flag selects a model, not a persona. Record whether the client actually
loaded the named generated role; asking a generic session to read a file is not
native role loading.

| Client route | Select and continue |
| --- | --- |
| Claude shell/from Codex | `claude --agent ROLE`; reuse its explicit session ID with `--resume`. |
| Inside Claude Code | Delegate to the named role and continue that child through its hosting session; no nested Claude CLI. |
| Codex | Ask a parent session to delegate to the custom role by name, or use the host's native agent-type field. Save parent and child IDs. |

Codex has no CLI `--agent` selector. For example, begin a review brief with:
"Delegate this review to the custom agent named reviewer; return its unchanged
findings/verdict and agent ID." Confirm the child actually ran; a parent answering
itself is a generic session and must not be reported as the role.

Mentor and orchestrator settings come from their definitions and stay fixed.
Codex mentors use Astra: the definitions set only effort, so resolve the newest
Astra under [worker selection](coordination.md#worker-selection-and-retries) when
launching and pass it to the parent and the delegated child. The
implementer definition sets Opus at `high` effort for Claude; for a Codex fallback,
choose the tier under
[worker selection](coordination.md#worker-selection-and-retries), retaining the
persona. Claude shell launches use `--agent implementer --model opus --effort
high`; native delegation uses supported model/effort controls. For Codex, select
the parent's tier and delegate to implementer, but verify the child's settings:
inheritance/flag precedence have not been established here. A mismatch needs
correction; an unobserved setting is unknown.

Permissions belong to the launch/parent, not the role. Reuse established mentor
sessions under [mentor policy](acceptance-and-review.md#success-criteria-and-mentors).
For delegated Codex roles, continue the same parent and child; restored child
context after parent resume is unverified. If the original child cannot resume,
use the mentor fallback rather than silently recreating it.

## Session traces

Native saved sessions are the detailed trace. Keep only identity/completion
metadata from stdout; briefs remain private ignored inputs and responses are read
in memory from native sessions. Never copy transcripts, response text, tool
arguments/output or raw private prompts into logs/plans. Never modify native files.

Define filters once in the launching shell:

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

Locate only the exact saved ID; never choose a session by recency:

```bash
claude_trace=$(find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -type f \
  -name "$(cat "$dev_run_dir/claude.id").jsonl" -print -quit)
codex_trace=$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -type f \
  -name "*-$(cat "$dev_run_dir/codex.id").jsonl" -print -quit)
```

### Register each turn

Use the [execution-index commands](working-plans.md#execution-index) around every
complex-work launch/resume, including failures:

1. Dispatch immediately before invoking the client, from the orchestrator to the
   existing destination session or `CLIENT:new`. Supply `--after` for each
   finished execution whose result is carried; do not overlap turns in a session.
2. Bind once the native input exists, even if still running. List candidates with
   `npm run task:trace -- TASK --session CLIENT:SESSION --trace PATH`. Select the
   dispatched prompt's record: Claude `uuid:ID`, Codex `turn:ID`. It must be new
   after dispatch and after the prior bound execution's end on resume.
3. After actual termination, finish at that same response's final record: Claude
   `uuid:ID` (last record of the end-turn response, not an earlier thinking block),
   Codex `ordinal:N` (the native record's ordinal, not its file line number).

Choose by identity and prompt audit, never the latest record. Ambiguous/missing
references remain open with a gap note. Failed/cancelled execution boundaries,
no-native launches, legacy history and validity/coverage are defined once in the
linked record contract.

Children require their own references. A directly performed spawn/follow-up is
registered before invocation. If a launched parent delegates internally, register
the parent's turn and note observed child IDs/traces as a coverage gap; do not
fabricate a retrospective child dispatch.

### Orchestrator startup

Apply ordinary registration with this writer transfer:

1. Main dispatches with `--actor main --role orchestrator` immediately before
   launch/resume, passes task/execution IDs, then stops writing.
2. The orchestrator's first execution record binds its actual input; it alone
   writes notes/specialist records while active. It returns its execution ID and
   native session/trace/input references, without finishing itself.
3. After it stops, main identifies the terminal record and writes `finish --actor
   main`. Until then startup is correctly open. Missing references stay open with
   a gap; only a launch with no native records may close as failed/no-trace.

No polling/readiness handshake or mirrored state is needed. See the
[writer contract](working-plans.md#orchestrator-startup) for unindexed history.

For a Claude print-mode orchestrator with long background work, set
`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` for that invocation and unset
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`. The print client can otherwise stop its
children after ten minutes without another parent turn. Keep waits bounded in
the supervising agent so human prompts can still be relayed promptly. A parent
exit of zero does not prove its children finished: check the native completion
records and stderr, and recover interrupted work in the same sessions.

When main must relay human input while children run, use Claude's
`--input-format stream-json` realtime input with a dedicated, writable stdin
channel. Redirecting one fixed text file is a one-shot prompt, so changing that
file cannot deliver a later reply. Audit and register actual incoming messages;
do not substitute a stale handoff file for time-sensitive human input.

## Generic CLI sessions

Flags without native role loading create generic sessions. These mechanics apply
to both kinds; use the appropriate role-selection arguments when a persona is
required. The following examples launch only the mentor(s) required for the stage.

### Planning and review sessions

Create one private run folder per effort; number brief/metadata/exit files per
turn. Keep mentor IDs, workspace, requested/observed settings, grants and outcome
in the existing plan/session note. No separate status document is required.

```bash
umask 077
dev_run_dir=".dev/task-name/mentors"
mkdir -p "$(dirname "$dev_run_dir")"
mkdir "$dev_run_dir"
```

Write `brief.md` for the current [stage](acceptance-and-review.md#run-the-mentor-discussions).
For a named Claude planner, or a Codex parent brief delegating to reviewer:

```bash
(
  (
    claude -p --agent planner --permission-mode plan \
      --output-format stream-json --verbose < "$dev_run_dir/brief.md"
    printf '%s\n' "$?" > "$dev_run_dir/claude-1.status"
  ) | jq -cR --unbuffered "$claude_meta" > "$dev_run_dir/claude-1.meta.jsonl"
  mv "$dev_run_dir/claude-1.status" "$dev_run_dir/claude-1.exit"
) 2> "$dev_run_dir/claude-1.stderr" &

(
  (
    codex exec --sandbox read-only --model "$codex_model" --json - < "$dev_run_dir/brief.md"
    printf '%s\n' "$?" > "$dev_run_dir/codex-1.status"
  ) | jq -cR --unbuffered "$codex_meta" > "$dev_run_dir/codex-1.meta.jsonl"
  mv "$dev_run_dir/codex-1.status" "$dev_run_dir/codex-1.exit"
) 2> "$dev_run_dir/codex-1.stderr" &
```

The wrapper preserves the client's exit status and creates `.exit` only after the
filter finishes. Require a nonempty current-turn marker before accepting results
or resuming; a PID/launch result/absent process alone is not completion. IDs may
be read earlier solely to bind a running turn:

```bash
jq -r 'select(.session_id) | .session_id' "$dev_run_dir/claude-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/claude.id"
jq -r 'select(.thread_id) | .thread_id' "$dev_run_dir/codex-1.meta.jsonl" \
  | head -n 1 > "$dev_run_dir/codex.id"
```

Reject missing IDs. Check actual exit, native final result, model, permission
evidence and prompt audit; an ID or command line alone is not success. For a
resume, use a new numbered wrapper with its command replaced by the applicable
one below and input redirected only from `feedback.md`:

```bash
claude -p --resume "$(cat "$dev_run_dir/claude.id")" \
  --permission-mode plan --output-format stream-json --verbose < "$dev_run_dir/feedback.md"
codex exec --sandbox read-only --json resume "$(cat "$dev_run_dir/codex.id")" - \
  < "$dev_run_dir/feedback.md"
```

Keep the same explicit IDs; no `--last`, `--continue` or fork. Generic existing
mentors retain their original model/effort flags; named mentors retain their role.
Inspect response models in Claude assistant `.message.model` and Codex
`turn_context.payload.{model,effort}`. Do not infer settings from requested flags.

| Purpose | Codex | Claude |
| --- | --- | --- |
| Planning/review | Read-only sandbox plus planning-only brief | Plan mode |
| Authorized execution | `--approve-for-me` | `acceptEdits` plus narrowly scoped tools as needed |

After each resume verify the reported mode and permission evidence. Grants may
not persist: restore only the same original mode/allowedTools when missing; never
silently broaden them or change established mentor settings. Report refused tools;
do not reroute denied actions through another tool. Claude's mode cannot lift an
outer Codex sandbox.

## Prompt channel and stdin isolation

Deliver each prompt through one channel. Argument/native-launch prompts get closed
stdin (`< /dev/null` or `subprocess.DEVNULL`); stdin-based prompts get only their
dedicated file. Children never inherit launcher stdin: Claude can append it to
argument prompts, contaminating the request with shell/source text.

Audit the actual first task message against the intended text, allowing only a
final newline. For fresh E2E use its `task.md` and `e2e.id`; for mentors substitute
the current brief/ID. Locate the exact native trace as above, using `e2e.id` for
the E2E client. Run only that client's audit:

```bash
jq --rawfile task "$dev_run_dir/task.md" -c \
  'select(.type == "user" and (.message.content | type) == "string")
   | .message.content as $m
   | {uuid, chars: ($m | length), equals_task: (($m | rtrimstr("\n")) == ($task | rtrimstr("\n")))}' \
  "$claude_trace" > "$dev_run_dir/claude-prompt-audit.jsonl"

jq --rawfile task "$dev_run_dir/task.md" -c \
  'select(.type == "response_item" and .payload.type == "message" and .payload.role == "user")
   | ([.payload.content[] | select(.type == "input_text") | .text] | join("")) as $m
   | {chars: ($m | length), equals_task: (($m | rtrimstr("\n")) == ($task | rtrimstr("\n")))}' \
  "$codex_trace" > "$dev_run_dir/codex-prompt-audit.jsonl"
```

Claude's first audit row must match. Codex includes instruction messages: exactly
one user message must match the task and its character count, with nothing
appended. On resume select the actual current input; Claude's audit UUID can bind
the turn. Keep only IDs/counts/verdicts, never text, in audit metadata. A
contaminated fresh run is invalid: fix the launcher and initialize afresh. Do not
replace an accepted mentor to erase a later bad prompt; report it and use the
documented fallback. Record audit outcomes/corrections in the PR.

## Claude authentication from Codex

Before starting/resuming Claude, check authentication under the same outer access:

```bash
claude auth status > "$dev_run_dir/claude-auth.json"
auth_exit=$?
jq '{loggedIn, authMethod, configDirectory}' "$dev_run_dir/claude-auth.json"
printf 'exit=%s\n' "$auth_exit"
```

Keep the raw result private; it may contain account metadata. Sandbox logged-out
does not prove host logout. If restricted access fails, request the same read-only
host check via approval; when login and config directory match, launch through
that approved access. Different configuration needs diagnosis. Native final
`is_error`/`terminal_reason` and actual exit decide outcome; `subtype: success`
alone does not. Subscription `apiKeySource: none` is normal.

- Unreadable saved login: retry the exact resume under approved host access; a
  failed first start may need a new ID.
- Expired/host-logged-out: human interactive login; `/login` is unavailable in `-p`.
- Usage/rate limits: respect reset timing; use the available mentor meanwhile,
  not stronger permissions or reauthentication.

Do not copy credentials/configuration, inject API/OAuth tokens, run subprocess
login/logout/setup-token, use `--bare` to skip saved login, or bypass sandbox and
approvals. Authentication-method changes require a user decision.

CLI references: [Codex](https://learn.chatgpt.com/docs/non-interactive-mode),
[Claude Code](https://code.claude.com/docs/en/cli-usage).
