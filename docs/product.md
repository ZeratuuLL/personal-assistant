# Product design and scope

One frontend supports three backend types. These are product boundaries,
not a claim that every live outcome has been verified.

## Native delegation

Ordinary Claude Code/Codex CLIs own context, full tool/session history, the model
loop, authentication and provider HTTP. The app keeps the vendor session ID,
handoff cursor and visible user/assistant/partial/status copy; it does not own
a typed native-effect ledger or prove late result delivery. Use supported CLI
inputs, never HTTP interception or an SDK substitute. Same-native resume uses
the saved session without exhaustive local history, replacement or replay.

## App-managed runtime

OpenAI/Anthropic API runtimes own prompts, the agent/tool loop, complete typed
history and compatible private continuation state, using enrolled API keys.
They preserve outcomes without silent compaction, truncation or action replay.

## Future local model

A local LLM engine will reuse the owned runtime. It is unimplemented and out of scope.

## Shared conversation and tool behavior

Completed per-turn backend handoffs preserve the applicable visible history;
incomplete or ambiguous foreign state fails explicitly, without blocking ordinary
same-native resume. Follow [tool visibility](../packages/domain_api/README.md#tool-visibility-by-mode)
for startup/discovery and [runtime limits](../packages/agent/README.md#native-runtime-boundaries)
for continuation and Stop. Tools own authentication/recovery; skill loading is
never execution permission. App sessions deny generic command/code/file effects;
standalone coding clients retain their normal built-ins.
