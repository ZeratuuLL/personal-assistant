# Personal Assistant agent: local setup guide

A server with browser and terminal chat clients that runs on your Mac. Choose
an OpenAI API, Anthropic API, Codex or Claude Code runtime, a model and a reasoning
effort, then start chatting. The
server saves your sessions so either client can reopen them later. A responsive
browser interface also works on your phone through private Tailscale access.

This package owns the runtimes, saved sessions, HTTP server and terminal client.
The [browser frontend and its browser tests](../app/README.md) live in
`packages/app`; this server serves that package's assets. This guide covers
running both components together. On a new device, complete
[initial device setup](../../docs/setup.md) before starting the server. Read
[Product design and scope](../../docs/product.md) for the required backend
boundaries; this guide describes the current implementation and its limits.

- **Browser or terminal.** Open the server address in a browser, or use
  `bin/agent chat` in a terminal. Both clients share saved sessions.
- **Local server, optional private access.** The server listens on `127.0.0.1`.
  By default it accepts only local hostnames. Tailscale Serve can forward private
  HTTPS requests when you explicitly allow your Tailscale hostname.
- **Two execution paths.** API runtimes use separately enrolled provider keys;
  the app owns their prompts, tool loop and usage accounting. Codex and Claude
  Code use their existing native logins and own their model loops.
- **Shared task tools.** The app starts the selected runtime in assistant mode
  with this project's registered task tools and canonical skills. The tool
  backend owns service access and recovery. Native development sessions retain
  their coding tools separately.

## Prerequisites

You need:

- macOS
- [`uv`](https://docs.astral.sh/uv/)
- this repository checked out
- for `codex-local`, the Codex CLI (`codex`), installed and logged in
- for `claude-code-local`, the Claude Code CLI (`claude`), installed and logged in
  with support for `--system-prompt-snapshot off` (available since 2.1.257)
- for an API runtime, that provider's key [enrolled below](#api-key-enrollment)

Check that the commands are on your `PATH`:

```bash
uv --version
codex --version
claude --version
```

You need only the runtimes you plan to use. Native CLI login is checked by the
runtime itself when you send
a message: a missing login ends that turn with an outcome line such as
`[turn 1: login required]`. Fix it in the runtime's own CLI, then send the message
again in the same chat.

The first `bin/agent` command may take a moment while `uv` sets up the
repository's Python environment (`.venv/`, ignored by Git) from the locked
dependencies.

### API key enrollment

Use an interactive terminal to enroll a provider key privately:

```bash
bin/agent auth enroll openai
```

The prompt hides the key. To enroll Anthropic instead, replace `openai` with
`anthropic`. The command requires an interactive terminal and does not fall back
to an echoed prompt. Do not pass a key as an argument or put it in chat, a file
or an environment variable. API runtimes use their own secure-store records;
native Codex and Claude Code logins are not read or changed.

After enrollment, check saved status without revealing the key:

```bash
bin/agent auth status
```

Status reports enrollment, not provider acceptance or a successful live request.
An API turn without an enrolled key ends with `API key required` before sending
anything to the provider. An API authentication refusal ends with
`API key rejected`; other provider errors retain their own failure meaning.
Enroll or replace the key, then send a new message in the same chat; the server
does not need a restart. API catalogs remain available without a key. Saved
status, catalog entries and local tests do not establish that a provider accepts
the key or that a task works end to end; verify these with a live request.

## 1. Start the server (shell A)

Open a terminal at the root of this repository. This is **shell A**; the server
runs in it and keeps it busy until you stop it.

Choose one server command. For a trial that leaves your saved chats untouched,
use the command under
[Using a fresh folder for testing](#using-a-fresh-folder-for-testing) instead of
the default command below.

```bash
bin/agent serve
```

It prints one line on standard error and then waits:

```
Agent server listening on http://127.0.0.1:8377 (storage: /Users/you/Library/Application Support/Personal Assistant/agent)
```

Leave shell A running.

## 2. Open the browser UI

Open <http://127.0.0.1:8377/> on your Mac. The server serves the UI directly;
there is no separate frontend process to start.

Create a chat by choosing its backend, model and effort. Open the model picker to
browse, or type part of a name or ID to see the closest matches. Select a result
to use its exact model ID; typing a search alone does not select an arbitrary
model. Effort choices follow the selected model's supported levels.
Native catalogs come from their installed CLIs; API catalogs list the supported
public API models independently of key enrollment. Catalogs load automatically. If loading
fails, use Retry. A catalog failure blocks new model selections, but an
existing session can continue with its unchanged saved settings. A saved model
outside the current catalog remains visible; choose a listed model before
changing its effort.
Send a message to see the reply as it arrives. Use the session list to open saved
history or continue a conversation. Between
turns, change its model and effort in the session controls; those choices apply
to the next turn, while earlier turns retain their original settings.
The conversation shows a settings label on its first turn and when model or
effort changes, rather than repeating it on consecutive turns with the same
settings. Every turn's original settings are still saved.

The backend also accepts a runtime change for the next turn through the
[settings API](#per-turn-settings-api). Browser controls are unchanged by this
backend work; they do not add a backend-switching control to an existing chat.

Assistant replies display Markdown formatting and tappable links as they stream
and when you reopen a saved chat. Saved transcripts retain the original reply
text.

Selecting a model or effort saves it automatically for the next turn. Typing in
the model search does not change the saved selection. Settings cannot change
while that session has a running turn. Stop cancels the running turn. On desktop,
Enter sends and Shift+Enter adds a newline; on touch devices, Enter adds a newline.
Ctrl/Cmd+Enter also sends.

Failed and cancelled turns have a dismissible notice. Dismissing hides that
exchange from the browser conversation, while the backend keeps its saved record.
Sending another message starts a new attempt; failed turns are never resent
automatically.

Task progress and human sign-in prompts appear while the tool is running.
Complete sign-in in the provider's browser page; the existing request verifies
it and resumes automatically. There is no extra finished acknowledgement.
Human sign-in has a 10-minute window. After a login timeout, make sure the person
is available before starting another attempt; the app does not retry it.

For phone access, follow [Private access through Tailscale](#private-access-through-tailscale).

### Terminal alternative (shell B)

Open a **second** terminal window or tab at the root of this repository. This is
**shell B**; it runs the chat client, which talks to the server in shell A.
Run this command if you want the chat to ask for your choices. To give the
choices as options instead, use one command from step 3; do not run both.

```bash
bin/agent chat
```

If no server is listening, the chat says so and prints the command to start one.

## 3. Choose runtime, model and effort

A new chat needs three choices. If you ran `bin/agent chat` in step 2, answer
its prompts. Otherwise, give the choices as options. Run one line per chat, one
for each runtime you want to try:

```bash
bin/agent chat --runtime claude-code-local --model sonnet --effort high
bin/agent chat --runtime codex-local --model gpt-5.6-sol --effort high
```

Substitute a model your own CLI supports if these names are not available to you.

- **Runtime:** `codex-local`, `claude-code-local`, `openai-api` or `anthropic-api`.
  The chat lists them; native entries are marked unavailable if their command is
  not on the server's `PATH`. API entries do not require a native CLI.
- **Model:** choose one the selected runtime lists. The server checks new
  selections against that catalog and sends the selected ID to that runtime. Provider
  availability can still change; a later runtime refusal is reported as
  `model or effort rejected`.
- **Effort:** use a level supported by the selected model. The browser offers
  that model's levels, and the server checks the pair before accepting a new chat
  or settings change.

Use `bin/agent chat` and its catalog prompts to choose an API runtime, model and
effort. You can change model and effort between turns in the browser UI, and
runtime/model/effort through the settings API. A terminal continuation uses the
session's current settings;
the terminal does not offer settings changes with `--resume`.

The chat opens with `New chat started.` and a `you> ` prompt. Type a message and
press Return. In an interactive terminal, a temporary `Agent is working...` cue
appears immediately, clears as each part of the reply arrives, and reappears
while the agent continues. It clears when the turn ends and `you> ` returns.
The server saves whose turn is next internally. If a turn fails, the chat shows
its reason, such as `[turn 1: login required]`, and waits for a new message from
you. Press Ctrl-D to leave; the printed `Resume with:` command includes the
saved chat ID when you need it.

### Per-turn settings API

Send `POST /v1/conversations/{id}/settings` with a JSON body containing `model`
and `effort`, and optionally `runtime`. Use a canonical runtime ID from the list
above and a model/effort pair listed for that runtime; `backend` is not an alias.
Omitting `runtime` keeps the current runtime. A successful change applies to the
next turn; earlier turns retain their own settings and conversation history.

Changing the selected backend does not establish that it can consume the saved
history. Continuing on the same native runtime uses its saved vendor session;
cross-backend reconstruction separately checks the available public history,
private state and tool outcomes. Validated app-public sources from completed
Claude or Codex turns can supply history to an API runtime. Missing required
evidence still refuses the handoff. See
[native runtime boundaries](#native-runtime-boundaries); the app
does not replace a failed vendor session or replay actions to rebuild context.

Settings cannot change while a turn is running. Invalid or busy requests save
nothing. The `/turns` request remains a message submission and rejects settings
fields; configure a change before submitting the next turn.

### Runtime task integration (developers)

The [domain API](../domain_api/README.md) owns one private registry, validator,
dispatcher and set of task implementations. API adapters consume structured
provider calls; native connectors translate their host's calls to the same
invocation boundary. Account access, authorization and recovery stay in the task
backend. Native development sessions retain their coding tools separately.

Bootstrap context contains the canonical skill names/descriptions and
`expand_skill_details(name)`. The loader accepts a canonical name and returns
that skill's exact complete authored instructions as its correlated tool result.
Ordinary native CLIs receive all public task definitions from startup, whether
standalone or delegated by the app; skills teach usage. In the app-owned API
runtimes, only direct tools are visible initially; at present that is the loader.
After a skill expands, its associated normal tool definitions join the API
model's tool list and remain for that conversation, including after restart.
Further expansions add definitions without removing earlier ones. Unexpanded
skills expose no functional names, schemas or deferred inventories to these API
runtimes. A valid complete registered
call can execute before expansion; disclosure is not an execution permission.
Read/write bindings still retain their declared effects. Generic runners,
commands, code/file tools and machine details do not belong in product-model
context. The app loads [assistant-mode text](assistant-mode.md) from one source.
These app limits do not apply to standalone native clients, where the connected
task server publishes all task definitions by default and skills teach usage.
See the [shared visibility contract](../domain_api/README.md#tool-visibility-by-mode).

The app owns API context construction and the model/tool loop, sending fresh
requests directly to the official OpenAI or Anthropic HTTP API with enrolled
keys. It does not rewrite vendor CLI requests. API requests use
the complete app-owned shared history and current exchanges, without compaction,
summaries, truncation or silently dropped content. A context-limit failure keeps
history and execution evidence and does not replay tools. Provider-private
continuation items remain separate from the cross-provider conversation.

API usage records normalize uncached input, cache reads/writes, output, reasoning
and request counts. `requests` counts attempted provider requests; `complete`
indicates whether full usage is known. Unknown token counts are absent rather
than invented as zero. Cost is an estimate from maintained model prices:
`cost_usd` is a decimal string, or null when pricing or full usage is unknown.
An interrupted request can lack final provider usage; known request
subtotals do not establish the turn's full usage or bill. Unreported tokens and
their cost remain unknown. The terminal reports usage with the turn's outcome,
distinguishing unknown, incomplete and unpriced amounts.

Conversation GET responses expose `turns[].usage` and conversation-level `usage`;
final turn events expose `usage` and `conversation_usage`. Each turn uses its
last cumulative snapshot, not a sum of its intermediate snapshots. Usage is
client metadata, not an instruction or addition to model history.

#### Native runtime boundaries

The registered `claude-code-local` and `codex-local` runtimes delegate to the
ordinary installed vendor CLIs. Those clients own their model loops, provider
HTTP requests, logins and session stores. The active paths do not create an app
plugin, authentication proxy or model gateway, redirect the provider base URL,
or substitute an SDK runtime. Obsolete HTTP gateway, plugin, controller and proxy
implementations have been removed. Legacy capture, journal and protocol
compatibility helpers and older runner descriptor/service branches remain; they
are not an active vendor HTTP path.

The app supplies assistant policy, the selected model and effort, and its sole
MCP task server through per-invocation CLI options. Claude Code uses a custom
system prompt with `--system-prompt-snapshot off`, strict MCP configuration and
built-in tools disabled. Codex receives the assistant policy and disables its
coding tools and other tool sources for this invocation. These settings do not
change standalone clients' normal tools or saved preferences. `OPENAI_API_KEY`
and `ANTHROPIC_API_KEY` are removed from native child environments; clients use their
installed login, while enrolled API keys belong only to the app-owned API loops.

The native MCP server lists all public task definitions from startup; skill
loading does not gate that list. The private invocation authority records
validated calls and terminal results in the app's local ledger, preserving a
vendor call ID when supplied or using an app-owned MCP request ID when absent.
These local execution identities do not prove native history or model consumption;
see the [tool identity contract](../domain_api/README.md#hosts-events-and-private-evidence).
Loader results remain part of the app's saved task history. Neither MCP
registration nor local execution records prove the complete contents of a native
model's context or a successful live task.

The vendor owns native session history. The app saves Claude's session ID or
Codex's thread ID and uses it to resume directly with the new user message.
Same-runtime resume does not require exhaustive native tool observations or a
complete app reconstruction of the vendor's context. Failed or cancelled turns
do not by themselves require a replacement session. The app keeps its visible
conversation and local tool-effect records separately from vendor history.

Resume still preserves known app-side effects. A missing result, a late or
uncertain outcome, or an interrupted write outcome not shown to have reached
the vendor can refuse continuation with `session_unavailable`. Recorded outcomes remain
intact and actions are not replayed. A missing vendor session is reported as
unavailable; the app does not silently start a replacement.

Cross-backend history has a separate coverage check. A saved vendor ID does not
prove that the session received later turns from another backend. Such a foreign
suffix is refused unless its input handoff is established. A separately
validated Claude bootstrap can establish that a foreign prefix was accepted;
the subsequent generation need not succeed for that acceptance to remain valid.
Codex can receive validated ordered public history as inert input alongside the
current question, through ordinary `exec` for a new thread or `resume` for a
foreign suffix. Past tool actions and outcomes are records to preserve, not
instructions to execute again.

Codex handoff progress is recorded only after the app's exact prepared input has
been fully written, a valid actual thread is reported (matching the saved thread
on resume), the turn completes successfully, and local execution drain and
settlement validate. This is app transport evidence, not a native echo, a vendor
input receipt, proof of
provider consumption or a copy of the vendor transcript. Claude's actual input
echo is a separate contract. Ordinary same-native resume continues to use its
saved session independently of exhaustive public-history coverage.

For API reconstruction, completed Claude and Codex turns can provide validated
app-public sources: observed text, recorded tool calls/results and their original
app clock. Source references and digests bind the ordered history and clock;
missing clocks are not filled in later. Each source discharges only its own
incomplete-capture issue, without making the whole snapshot complete or relaxing
checks on API continuation state. Older Codex turns without this evidence,
partial or failed turns, uncertain outcomes and unknown sources cannot establish
foreign-handoff coverage; their public records and effects remain saved.
Rejected native tool attempts remain inert history, separate from actual app
executions, and are not retried during reconstruction.
Native private thinking remains vendor-owned and unknown to the app. Public
coverage is not proof of complete provider HTTP or private-state capture;
missing required foreign evidence or private continuation state still refuses
the handoff.

Older source-capture readers remain for saved-state compatibility. The active
ordinary CLI paths do not produce native HTTP captures or use them to reconstruct
vendor requests. Complete history and no-replay requirements remain as defined
in the [product boundary](../../docs/product.md#shared-conversation-and-tool-behavior).
Native billing and token usage remain unknown when the client does not provide
usable accounting; local tool evidence cannot establish a complete provider bill.

Missing executables report `runtime_not_installed`. Required history or local
invocation services that cannot be established report `session_unavailable`;
other launch, transport or cleanup failures report `runtime_failed`. Native
login and model refusals retain `runtime_not_logged_in` and
`model_or_effort_rejected` where the CLI reports a recognized refusal.

#### Events and settlement

The turn stream carries `tool_progress`, `tool_readiness` and `tool_result`
events without periodic conversation/status reads. A keepalive every two seconds
detects a closed stream while a tool is silent. If the stream closes before the
turn settles, the server stops the turn and saves it as interrupted. The page
reports interruption; it does not rejoin, replay or resubmit the task. Outstanding
writes remain uncertain.

Progress and sign-in readiness are for the client and person. The model receives
only final task data or a terminal failure, including when a chat is resumed;
it never receives intermediate sign-in prompts or waiting instructions.

When a turn ends normally, the server waits up to five seconds for its tool
server to close. Results received within that wait are delivered before the
turn's final event. If the tool server has not closed, calls
still missing a result end on the stream as `lost` before the final event; later
events do not change that settled client stream. Acknowledged execution facts
remain in the private ledger; unresolved writes remain uncertain.
The drain covers connections queued before its acceptance marker; a tool server
making its first connection after that marker is outside this guarantee.

A cancellation accepted before the outcome is decided, including during that
wait, ends the turn as `turn_cancelled`, never completed. Its open calls end as
`cancelled`. Stopping a turn may briefly wait for owned work to settle. Late
results cannot revive it; recorded execution outcomes and uncertainty remain in
its evidence. Once the outcome is decided, cancellation is refused with
`not_running`.

Private loopback listeners receive correlated task events and calls using per-turn
credentials kept out of model parameters. The configured native MCP call and idle
limits are 64,800 seconds; this is not a deadline for the whole agent turn. Each
operation and provider keeps its own shorter deadlines,
including the unchanged 600-second human-login window. A stopped turn marks its
remaining open calls cancelled; uncertain writes are not replayed.

Ordinary native cleanup signals the owned process group and drains its output
pipes before reaping the leader, including on parse errors and Stop. Local
invocation admission and result delivery are drained before settlement. Cleanup
failure prevents a completed outcome; an accepted Stop remains cancelled with
no saved reply. These cleanup bounds do not impose a universal timeout on a
running model request or tool call.

## Where the transcript is saved

The server saves each conversation under its storage folder, shown in the
`storage:` part of the startup line. By default that is:

```
~/Library/Application Support/Personal Assistant/agent/
  server.lock
  conversations/
    chat-id/       one folder per chat, named by its id
      meta.json    current runtime/model/effort, per-backend native state/cursors,
                   and dismissed turns
      turns.jsonl  messages, per-turn settings/outcomes, calls/results, usage,
                   public history and local execution evidence
  turns/           private per-turn launch configuration
  turns/native-captures/  retained older source captures, when present
```

A reply is saved only when its turn completed. If a turn fails, is cancelled or is
interrupted, you keep your message, outcome and execution evidence but no reply
text, even if some text was shown while it ran. An attempted or uncertain action
is not made safe to repeat by the absence of a saved reply. App-owned API records
retain complete skill expansions and ordered call/result exchanges. Ordinary
native turns retain observed text, vendor session identifiers, Registry calls/results
and local settlement evidence. Completed Claude or Codex turns may additionally
have validated app-public sources for cross-backend reconstruction. This local
copy is distinct from the vendor-owned session used for native resume. Retained
older source captures may include partial output from failed or cancelled turns;
compatibility readers do not make them new ordinary CLI captures. These records
are not full native client transcripts. Native clients manage their own session
stores separately; the app does not copy their credential stores.

The folder and files are readable only by you. Chat text is stored there in plain
form, so treat it as private. The app stores its own transcripts locally and adds
no remote logging or storage. Messages still go to the selected backend service;
that service controls its own retention, independently of this app.

### Using a fresh folder for testing

To try the app without touching your saved chats, start the server with
`PA_AGENT_HOME` set to a new, empty folder, in **shell A** only (the chat client
does not read it):

```bash
PA_AGENT_HOME="$HOME/Library/Application Support/Personal Assistant/agent-test" bin/agent serve
```

Use an absolute path (or one starting with `~`). The server creates the folder if
it is missing. Keep real chat data outside every checkout and system temporary
directory. Synthetic developer fixtures may use isolated working folders.
Shell B needs no change: run
`bin/agent chat` as before.

A test-only folder still uses your normal Codex and Claude Code logins, and the
runtimes may add new sessions to their own stores. Only this app's saved
transcripts are separate.

## Restart the server and reopen a chat

1. In shell B, leave the chat with Ctrl-D. It prints a line starting
   `Resume with:` that holds your chat's actual ID. Copy that printed command.
2. In shell A, stop the server with Ctrl-C (a stop request, SIGTERM, works too).
3. In shell A, from the repository root, start the server again with the same
   storage folder as before.

   If you started it with the default storage folder:

   ```bash
   bin/agent serve
   ```

   If you started it with the test-only folder, use the exact same command again
   so the storage path does not change:

   ```bash
   PA_AGENT_HOME="$HOME/Library/Application Support/Personal Assistant/agent-test" bin/agent serve
   ```

4. In shell B, paste the `Resume with:` command exactly as printed. The chat shows
   the saved messages in order, then you can continue.

Saved chats are read from the storage folder when needed, so they survive the
restart. A turn that was still running when the server stopped is closed as
`turn interrupted` and is not run again.

A reopened chat keeps its current runtime, model and effort. Giving
`--runtime`, `--model` or `--effort` with terminal `--resume` is an error. To change
model or effort, open the session in the browser first; use the settings API to
change the backend.

## Private access through Tailscale

Install and sign in to Tailscale on your Mac and phone. Use your Mac's full
Tailscale DNS name in place of `your-mac.your-tailnet.ts.net` below; find it in
Tailscale's device details. Keep the Mac awake and the agent server running while
using the phone.

Start the server with that hostname allowed:

```bash
bin/agent serve --allow-host your-mac.your-tailnet.ts.net
```

In another terminal, inspect the existing Serve configuration before adding the
agent. The separate HTTPS port below preserves a service already using port 443.
If 8443 is already in use, choose an unused supported HTTPS port instead.

```bash
tailscale serve status
tailscale serve --bg --https=8443 http://127.0.0.1:8377
tailscale serve status
```

If Tailscale asks you to enable Serve or HTTPS, complete its normal setup first.
With Tailscale connected on your phone, open:

```text
https://your-mac.your-tailnet.ts.net:8443/
```

Bookmark this address. Restarting the agent server keeps the same phone address
when you use the same hostname, server port and Serve mapping. Restart with the
same `--allow-host` value; the forwarding rule does not need to be recreated for
an ordinary agent server restart.

The phone sees the same sessions as the laptop. This access uses your tailnet;
any tailnet access rules also apply. The app adds no separate login. Use private
Serve, not public Funnel. The underlying agent server remains on loopback and
accepts only local hostnames and the explicitly configured Tailscale name.

To remove just this forwarding rule, keeping other Serve services intact:

```bash
tailscale serve --https=8443 off
```

## Another port

The default port is `8377`. If it is taken, the server says it cannot listen. Use
`--port` for the server, and the same value for every chat:

```bash
# shell A
bin/agent serve --port 8400

# shell B
bin/agent chat --port 8400
```

To reopen a chat on that port, copy the `Resume with:` command the chat printed;
it already includes your ID and `--port 8400`.

Only one server can use a storage folder at a time; a second server on the same
folder says so and exits.

## Quick reference

| Task | Shell | Command |
| --- | --- | --- |
| Start the server | A | `bin/agent serve` |
| Open browser chat | Browser | `http://127.0.0.1:8377/` |
| Allow private Tailscale access | A | `bin/agent serve --allow-host your-mac.your-tailnet.ts.net` |
| Start it on another port | A | `bin/agent serve --port 8400` |
| Start it with a separate private folder | A | `PA_AGENT_HOME="$HOME/Library/Application Support/Personal Assistant/agent-test" bin/agent serve` |
| New Claude Code chat | B | `bin/agent chat --runtime claude-code-local --model sonnet --effort high` |
| New Codex chat | B | `bin/agent chat --runtime codex-local --model gpt-5.6-sol --effort high` |
| Choose a new API chat | B | `bin/agent chat`, then select `openai-api` or `anthropic-api` |
| Enroll an API key privately | Interactive terminal | `bin/agent auth enroll openai` (or `anthropic`) |
| Check API enrollment | Interactive terminal | `bin/agent auth status` |
| Reopen a chat | B | the `Resume with:` command printed when you left it |
| Stop the server | A | Ctrl-C |
