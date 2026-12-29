# Product design and scope

One frontend supports three backend types. Each chat fixes its backend and model
family, including on resume; another backend or family requires a new chat.

## Native delegation

Ordinary Claude Code/Codex CLIs own context, full tool/session history, the model
loop, authentication and provider HTTP. The app keeps the vendor session ID and
visible user/assistant/partial/status copy, with each tool call's arguments and answer,
sending only the current question. Maps answers are left out of that copy.
It does not own a typed native-effect ledger, import history, intercept HTTP or
substitute an SDK runtime. Resume uses the saved session without replacement or replay.

## App-managed runtime

OpenAI/Anthropic API runtimes own prompts, the agent/tool loop, complete typed
history and compatible private continuation state, using enrolled API keys.
They preserve outcomes without silent compaction, truncation or action replay.

## Local models

The same owned runtime also runs models on this Mac, served by Splash. The agent server
starts and stops Splash itself, and a chat's model requests go only to that process. There
is no key, hosted model or fallback to one; task tools still reach their own services. See
[local models](../packages/agent/README.md#local-models).

## Shared conversation and tool behavior

Supported model/effort changes stay within the chat's known family; unknown
transitions refuse without changing it. Follow [settings and runtime limits](../packages/agent/README.md#per-turn-settings-api)
and [tool visibility](../packages/domain_api/README.md#tool-visibility-by-mode).
Tools own authentication/recovery; skill loading never grants execution permission.
App sessions deny generic command/code/file effects; standalone clients keep their built-ins.
