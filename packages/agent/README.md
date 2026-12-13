# Personal Assistant agent: local setup guide

A server with browser and terminal chat clients that runs on your Mac. Choose
an OpenAI API, Anthropic API, Codex or Claude Code runtime, model and effort. The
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

Enroll each API key at the terminal's hidden prompt, then check saved status:

```bash
bin/agent auth enroll openai
bin/agent auth enroll anthropic
bin/agent auth status
```

Enrollment requires an interactive terminal. Never put keys in chat, files,
arguments or environment variables. These secure-store records are separate from
native CLI logins. Status reports enrollment, not provider acceptance. A missing
key fails before HTTP with `API key required`; a refused key reports
`API key rejected`. After enrollment or replacement, retry the chat without
restarting the server. API catalogs are available without a key.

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

A settings change does not prove history compatibility. See
[native runtime boundaries](#native-runtime-boundaries) for continuation limits.

Settings cannot change while a turn is running. Invalid or busy requests save
nothing. The `/turns` request remains a message submission and rejects settings
fields; configure a change before submitting the next turn.

### Runtime task integration (developers)

The [domain API](../domain_api/README.md) owns validation, dispatch and
[visibility](../domain_api/README.md#tool-visibility-by-mode); the
[product boundary](../../docs/product.md) owns backend roles. The app loads
[assistant-mode instructions](assistant-mode.md). Owned API context preserves
complete history, typed outcomes and compatible private state; limits fail
without truncation or replay.

Usage includes token categories, attempted `requests` and `complete`.
Unknown native counts are absent, not zero; `cost_usd` is a decimal estimate or
null when usage/pricing is incomplete. API subtotals are not a mixed chat's bill.
Conversation GET exposes `turns[].usage` and aggregate `usage`; final events expose
`usage` and `conversation_usage`. Use the last cumulative snapshot per turn,
never sum intermediate snapshots or put accounting into model history.

#### Native runtime boundaries

Ordinary vendor CLIs receive app policy/model/effort and a private MCP connection
with all public tools. Generic coding tools are disabled and ambient API-key
variables removed for app invocations; standalone preferences remain untouched.
The app saves visible text/status and a session ID/cursor, not full native tool
history or delivery acknowledgements. Same-native resume uses that ID; it does
not require exhaustive app observations and never silently resets or replays.
Completed per-turn handoffs supply applicable history as inert records through
CLI input. Incomplete/ambiguous foreign history or incompatible API state refuses
with `session_unavailable`; a missing vendor session is not replaced.

Missing executables report `runtime_not_installed`; recognized login/model
refusals report `runtime_not_logged_in`/`model_or_effort_rejected`. Other launch,
transport or cleanup failures report `runtime_failed`. Local records do not prove
provider consumption or a complete vendor transcript.

#### Events and settlement

Task progress/sign-in readiness streams to the person, never model context;
the model receives final results or terminal errors. Lost streams interrupt.
Accepted Stop cancels with no saved reply or late revival; after settlement it
returns `not_running`. Owned API calls retain typed outcomes and uncertainty.
Native cleanup gives the ordinary MCP process up to 35 seconds only while owned
processes/output remain; clean stops finish promptly. It does not certify durable
native effects or late vendor delivery. Never replay an uncertain action.
Providers keep their own deadlines, including the 600-second human-login window.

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
      turns.jsonl  visible messages/status/settings; owned API calls/results/usage
  turns/           private per-turn launch configuration
```

Only completed turns save a reply. Failed/cancelled turns retain the message and
status; native partial text may be kept locally. Owned API records also retain
full skill results and typed outcomes. Missing replies never authorize replay.
Native full history stays with the vendor; legacy records are not automatically
eligible for foreign handoff.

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
