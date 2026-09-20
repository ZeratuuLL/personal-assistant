# Development CLI reference

Commands for the four [development principles](development.md#principles).
Run from the intended checkout. Live-tested on 2026-09-19 with Codex 0.153.4 and Claude Code 2.1.270;
recheck `codex exec --help`, `codex exec resume --help`, and `claude --help` after upgrades.

## Branch or worktree

Choose one, replacing `topic-name` with a new branch name:

```bash
git switch -c topic-name
```

```bash
git worktree add -b topic-name ../assistant-topic
cd ../assistant-topic
```

## Planning and review sessions

Create a private run directory. Keep its path, session IDs, workspace, role,
permissions, requested/observed model and effort, and latest result in a local
session note. Raw prompts and outputs stay outside Git; unreported metadata is unknown.

```bash
umask 077
dev_run_dir=$(mktemp -d "${TMPDIR:-/tmp}/assistant-dev.XXXXXX")
```

Write `brief.md` in that directory before running a session:

- **Complex planning/investigation:** state the objective, constraints, and
  relevant code; request planning only, with no implementation. The main session
  saves the plan under `docs/plans/` and passes its revision and the other agent's
  critique in `feedback.md`. Repeat the discussion until both align.
- **Review before submission:** identify the actual diff, base/head, reference
  spec or plan when applicable, and verification results. Request findings and
  an explicit verdict, without implementation. Use the other provider in a
  session that did not implement the changes; resolve findings in the main session.

Start both for complex planning, or just the other provider for review. Give each
new review its own run directory; reuse that review's session for follow-ups.

```bash
codex exec --sandbox read-only --model gpt-6-astra \
  -c 'model_reasoning_effort="medium"' --json - \
  < "$dev_run_dir/brief.md" > "$dev_run_dir/codex-1.jsonl"

claude -p --model fable --effort xhigh --permission-mode plan \
  --output-format stream-json --verbose \
  < "$dev_run_dir/brief.md" > "$dev_run_dir/claude-1.jsonl"
```

Claude uses native Plan mode. `codex exec` has no Plan-mode flag: its fallback is
the read-only sandbox plus the planning-only brief. Execution stays in the main session.

Save the returned IDs, including after a failed run:

```bash
jq -r 'select(.type == "thread.started") | .thread_id' \
  "$dev_run_dir/codex-1.jsonl" > "$dev_run_dir/codex.id"
jq -r 'select(.type == "system" and .subtype == "init") | .session_id' \
  "$dev_run_dir/claude-1.jsonl" > "$dev_run_dir/claude.id"
```

Check process exit status, errors, actual response model, and final result before
continuing. An ID alone is not success. Diagnose missing IDs or model substitutions;
do not silently replace the requested model. Resume only after that session finishes:

```bash
codex exec --sandbox read-only --model gpt-6-astra \
  -c 'model_reasoning_effort="medium"' --json \
  resume "$(cat "$dev_run_dir/codex.id")" - \
  < "$dev_run_dir/feedback.md" > "$dev_run_dir/codex-2.jsonl"

claude -p --resume "$(cat "$dev_run_dir/claude.id")" \
  --model fable --effort xhigh --permission-mode plan \
  --output-format stream-json --verbose \
  < "$dev_run_dir/feedback.md" > "$dev_run_dir/claude-2.jsonl"
```

Number subsequent prompts and outputs separately. Keep session persistence on;
do not use `--last`, `--continue`, or fork a discussion to exchange feedback.

The same start/resume syntax supports these mode flags:

| Purpose | Codex | Claude Code |
| --- | --- | --- |
| Planning or review | `--sandbox read-only` | `--permission-mode plan` |
| Authorized test execution | `--approve-for-me` | `--permission-mode acceptEdits` |

Claude `acceptEdits` permits file edits; shell commands for tests or builds may
also need narrowly scoped `--allowedTools` permissions.

Disposable tests also verified switching an existing session to Codex
`--sandbox workspace-write` or Claude `--permission-mode acceptEdits` while
retaining its conversation. Keep repository implementation in the main session.
All ten live turns passed; see the [verification record](plans/documentation-structure.md#live-cli-verification).
Codex reported Astra/medium; Claude reported Fable 5.1, but did not expose applied
effort separately from the requested `xhigh`.

## Fresh E2E task

Create a new private run directory, even in the same shell:

```bash
umask 077
dev_run_dir=$(mktemp -d "${TMPDIR:-/tmp}/assistant-e2e.XXXXXX")
```

Write `task.md` there containing only the realistic user request: no implementation
context, plan, steps, commands, tool names, or skill hints. Start a new session,
without resume or fork:

```bash
codex exec --approve-for-me --model gpt-6-astra \
  -c 'model_reasoning_effort="medium"' --json - \
  < "$dev_run_dir/task.md" > "$dev_run_dir/e2e-1.jsonl"
```

```bash
jq -r 'select(.type == "thread.started") | .thread_id' \
  "$dev_run_dir/e2e-1.jsonl" > "$dev_run_dir/e2e.id"
```

`--approve-for-me` retains automatic approval review with a workspace-write sandbox.
Arrange required account access and execution permissions; never bypass approvals
to obtain a passing test. Resolve sandbox or network restrictions before judging
the feature. Record the observed result; a blocked task is not a pass. After fixes,
repeat with another fresh session.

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
