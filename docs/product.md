# Product design and scope

Personal Assistant uses one shared frontend with three backend types. This
document defines the required product boundaries; it does not claim that every
current implementation meets them. Backend choice changes who runs the agent
and model, while conversation continuity and task-tool behavior remain shared
product requirements. No separate frontend is required for each backend.

## Native delegation

Claude Code and Codex run through their ordinary vendor CLIs. The vendor client
owns the agent and model loop, provider HTTP requests and model-provider
authentication. The app owns local conversation persistence and reconstruction,
and connects the shared task-tool interface through supported CLI inputs and
tools.

The app must not intercept or rebuild the vendor client's HTTP requests through
an app-owned gateway. Replacing the vendor CLI with an SDK runtime is not native
delegation. Conversation reconstruction must use the client's supported inputs,
without taking over its provider requests or authentication.

## App-managed runtime

The app owns prompt construction, context, conversation reconstruction, tool
calls and the agent loop. It calls Anthropic or OpenAI directly with separately
enrolled API keys. This backend does not intercept vendor CLI requests or depend
on a vendor CLI to run its loop.

## Future local model

A fully local LLM engine would reuse the same app-managed runtime, targeting a
local model instead of Anthropic or OpenAI. It is unimplemented and outside the
scope of the current backend work.

## Shared conversation and tool behavior

The app must preserve complete conversation history and recorded tool outcomes
when reopening or reconstructing a conversation. It must preserve uncertainty
and must not replay completed or uncertain actions to rebuild context. If the
selected backend cannot continue with the required history, it must report that
limitation rather than silently omit context or repeat actions.

Standalone native clients retain all registered task tools from the start, along
with their normal built-in tools. Inside the app, both native delegation and the
app-managed runtime expose direct tools initially and add skill-associated
definitions after loading each skill. Those definitions accumulate: loading a
second skill retains the first skill's tools, including across later turns and
restart.

Skill loading controls disclosure, not execution permission. Complete valid
calls to registered tools remain allowed before loading, subject to the ordinary
operation, parameter and read/write authorization rules. Task tools own service
authentication and recovery. Follow the shared
[tool visibility contract](../packages/domain_api/README.md#tool-visibility-by-mode)
and [task-tool contract](../packages/domain_api/README.md#assistant-use) for these
policies.
