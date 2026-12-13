# Product design and scope

Personal Assistant uses one frontend with three backend types. These are required
product boundaries, not a claim that every live outcome has been verified.

## Native delegation

Ordinary Claude Code and Codex CLIs own their model loop, authentication,
provider HTTP requests, context and session history. The app resumes the saved
vendor session ID and retains its visible conversation and tool-effect copy.
It supplies policy and shared task tools through supported CLI interfaces;
it must not intercept vendor HTTP or substitute an SDK runtime.

Same-native resume must not require exhaustive app-observed native history.
A missing vendor session is an explicit failure, never a silent replacement or
replay. A known app effect whose outcome did not reach the vendor must not be
silently omitted. Cross-backend handoff separately requires sufficient public
history, private continuation state and effect accounting; native private
thinking remains vendor-owned.

## App-managed runtime

The app builds prompts and complete applicable history, runs the tool/agent loop
and calls OpenAI or Anthropic directly with separately enrolled API keys. It
preserves messages and outcomes without silent compaction, truncation or replay;
missing required context fails explicitly while retaining the records.

## Future local model

A fully local LLM engine will reuse the same app-managed runtime with a local
model. It is unimplemented and outside this PR's scope.

## Shared conversation and tool behavior

All paths preserve completed and uncertain effects without replay. Follow the
[tool visibility contract](../packages/domain_api/README.md#tool-visibility-by-mode):
native clients expose all public definitions at startup; only owned runtimes use
cumulative skill-driven discovery. Skills teach usage, never grant execution
permission. Task tools own service authentication and recovery. App-delegated
sessions deny general command, code and file operations; standalone coding
clients retain their normal built-ins. See the [runtime guide](../packages/agent/README.md)
for setup, continuation limits and cancellation behavior.
