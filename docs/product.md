# Product design and scope

Personal Assistant uses one shared frontend with three backend types. This
document defines the required product boundaries; it does not claim that every
current implementation meets them. Backend choice changes who runs the agent
and model, while conversation continuity and task-tool behavior remain shared
product requirements. No separate frontend is required for each backend.

## Native delegation

Claude Code and Codex run through their ordinary vendor CLIs. The vendor client
owns its session and history, the agent and model loop, provider HTTP requests
and model-provider authentication. The app saves the vendor session identifier
to resume that session directly, and retains an app-visible copy of the
conversation and tool effects. It connects the shared task-tool interface
through supported CLI inputs and tools.

The app must not intercept or rebuild the vendor client's HTTP requests through
an app-owned gateway. Replacing the vendor CLI with an SDK runtime is not native
delegation. Continuing on the same native runtime must not require an exhaustive
app copy of native tool history. The vendor session owns that context. If the
vendor cannot resume it, the app must report the failure rather than silently
replace the session or replay its conversation and actions.

Moving to another backend is a separate operation. Any history supplied to a
new native session must use supported CLI inputs; its coverage and the handling
of private state and tool effects must be established independently of the
saved session identifier.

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

Same-runtime native continuation uses the vendor's history; the app-visible copy
does not replace it. App-managed reconstruction and cross-backend handoffs must
preserve the complete required public conversation and recorded tool outcomes.
Native private thinking remains vendor-owned, not an app-reconstructed history.
Incomplete cross-backend evidence must not become a blanket prerequisite for
resuming an existing native session.

All backends must preserve uncertainty and must not replay completed or uncertain
actions to rebuild context. A known app-side effect whose outcome has not reached
the vendor must not be silently omitted on resume. Missing required foreign
history or private state must produce an explicit handoff limitation, rather
than silent context loss, session replacement or repeated actions.

Ordinary Claude Code and Codex clients expose all public task definitions from
startup, both standalone and when delegated by the app. Skills teach usage;
loading a skill does not change native tool availability. Standalone clients
retain their normal built-in tools; the app's generic execution restrictions
still apply to app-delegated sessions.

Only the app-managed OpenAI and Anthropic API runtimes expose direct tools
initially and add skill-associated definitions after loading each skill. Those
definitions accumulate: loading a second skill retains the first skill's tools,
including across later turns and restart. The future, unimplemented local-model
backend follows this same app-managed policy.

Skill loading is not execution permission in any backend. Complete valid
calls to registered tools remain allowed before loading, subject to the ordinary
operation, parameter and read/write authorization rules. Task tools own service
authentication and recovery. Follow the shared
[tool visibility contract](../packages/domain_api/README.md#tool-visibility-by-mode)
and [task-tool contract](../packages/domain_api/README.md#assistant-use) for these
policies.
