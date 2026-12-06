# Personal Assistant agent: local setup guide

Audience: people running the local assistant, and developers maintaining its
runtime integration.

A server with browser and terminal chat clients that runs on your Mac. Choose
Codex or Claude Code, a model and a reasoning effort, then start chatting. The
server saves your sessions so either client can reopen them later. A responsive
browser interface also works on your phone through private Tailscale access.

This package owns the runtimes, saved sessions, HTTP server and terminal client.
The [browser frontend and its browser tests](../app/README.md) live in
`packages/app`; this server serves that package's assets. This guide covers
running both components together.

What it is, in short:

- **Browser or terminal.** Open the server address in a browser, or use
  `bin/agent chat` in a terminal. Both clients share saved sessions.
- **Local server, optional private access.** The server listens on `127.0.0.1`.
  By default it accepts only local hostnames. Tailscale Serve can forward private
  HTTPS requests when you explicitly allow your Tailscale hostname.
- **No API keys.** The runtimes use the native logins you already have in the
  Codex and Claude Code CLIs. This app asks for and stores no key or password.
- **Shared task tools.** The app starts the selected runtime in assistant mode
  with this project's registered task tools and canonical skills. The tool
  backend owns service access and recovery. Native development sessions retain
  their coding tools separately.

## Prerequisites

You need, already installed and logged in (this guide does not cover installing
them or signing in):

- macOS
- [`uv`](https://docs.astral.sh/uv/)
- the Codex CLI (`codex`), logged in
- the Claude Code CLI (`claude`), logged in
- this repository checked out

Check that the commands are on your `PATH`:

```bash
uv --version
codex --version
claude --version
```

You need only the runtime you plan to chat with, but each runtime you use must be
installed and logged in. The login is checked by the runtime itself when you send
a message: a missing login ends that turn with an outcome line such as
`[turn 1: login required]`. Fix it in the runtime's own CLI, then send the message
again in the same chat.

The first `bin/agent` command may take a moment while `uv` sets up the
repository's Python environment (`.venv/`, ignored by Git) from the locked
dependencies.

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
The catalog comes from the installed runtime and loads automatically. If loading
fails, use Retry. A catalog failure blocks new model selections, but an
existing session can continue with its unchanged saved settings. A saved model
outside the current catalog remains visible; choose a listed model before
changing its effort.
Send a message to see the reply as it arrives. Use the session list to open saved
history or continue a conversation. A session's backend stays fixed. Between
turns, change its model and effort in the session controls; those choices apply
to the next turn, while earlier turns retain their original settings.
The conversation shows a settings label on its first turn and when model or
effort changes, rather than repeating it on consecutive turns with the same
settings. Every turn's original settings are still saved.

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

- **Runtime:** `codex-local` or `claude-code-local`. The chat lists them and marks
  one `(not installed)` if its command is not on the server's `PATH`.
- **Model:** choose one the installed runtime reports. The server checks new
  selections against that catalog and passes the selected ID to the CLI. Provider
  availability can still change; a later runtime refusal is reported as
  `model or effort rejected`.
- **Effort:** use a level supported by the selected model. The browser offers
  that model's levels, and the server checks the pair before accepting a new chat
  or settings change.

The runtime is fixed for that chat. You can change model and effort between turns
in the browser UI. A terminal continuation uses the session's current settings;
the terminal does not offer settings changes with `--resume`.

The chat opens with `New chat started.` and a `you> ` prompt. Type a message and
press Return. In an interactive terminal, a temporary `Agent is working...` cue
appears immediately, clears as each part of the reply arrives, and reappears
while the agent continues. It clears when the turn ends and `you> ` returns.
The server saves whose turn is next internally. If a turn fails, the chat shows
its reason, such as `[turn 1: login required]`, and waits for a new message from
you. Press Ctrl-D to leave; the printed `Resume with:` command includes the
saved chat ID when you need it.

### Runtime task integration (developers)

The app registers the project task server per turn using private configuration;
it does not require a project `.mcp.json` or rewrite global CLI registrations.
The [domain API](../domain_api/README.md) builds task bindings and the skill index
in memory from committed sources. It owns the
fixed `skill_text` reader for the ten canonical skills. That reader accepts skill
IDs, not arbitrary file paths. Read/write bindings retain their declared effects.

Claude assistant turns allow the project bindings by exact name, with native
shell/file-writing actions unavailable and account connectors disabled.
Skill/context reads remain available. Codex uses scoped per-invocation settings
and direct project-tool exposure with its code-mode host disabled. These settings
apply to the app's assistant turn; native development sessions keep their tools.
The app loads [assistant-mode text](assistant-mode.md) from one maintained source.

The turn stream carries `tool_progress`, `tool_readiness` and `tool_result`
events without periodic conversation/status reads. A keepalive every two seconds
detects a closed stream while a tool is silent. If the stream closes before the
turn settles, the server stops the turn and saves it as interrupted. The page
reports interruption; it does not rejoin, replay or resubmit the task. Outstanding
writes remain uncertain.

When a turn ends normally, the server waits up to five seconds for its tool
server to close. Results received within that wait are delivered before the
turn's final event. If the tool server has not closed, calls
still missing a result end on the stream as `lost` before the final event; later
events from those calls are dropped.
The drain covers connections queued before its acceptance marker; a tool server
making its first connection after that marker is outside this guarantee.

A cancellation accepted before the outcome is decided, including during that
wait, ends the turn as `turn_cancelled`, never completed. Its open calls end as
`cancelled`, without waiting for late events. Once the outcome is decided,
cancellation is refused with `not_running`.

A second loopback listener receives correlated task events using per-turn
credentials kept out of model parameters. The app's overall call backstop is
64,800 seconds; each operation and provider keeps its own shorter deadlines,
including the unchanged 600-second human-login window. A stopped turn marks its
remaining open calls cancelled; uncertain writes are not replayed.

## Where the transcript is saved

The server saves each conversation under its storage folder, shown in the
`storage:` part of the startup line. By default that is:

```
~/Library/Application Support/Personal Assistant/agent/
  server.lock
  conversations/
    chat-id/       one folder per chat, named by its id
      meta.json    runtime, current model/effort, native session id and dismissed turns
      turns.jsonl  one JSON record per line: your messages, each turn's outcome
                   launch settings and the reply of each completed turn
```

A reply is saved only when its turn completed. If a turn fails, is cancelled or is
interrupted, you keep your message and its outcome but no reply text, even if some
text was shown while it ran. The runtimes keep their own session data in their own
usual places; this app never touches it.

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

A reopened chat keeps its original runtime and current model and effort. Giving
`--runtime`, `--model` or `--effort` with terminal `--resume` is an error. To change
model or effort, open the session in the browser first.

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
| Reopen a chat | B | the `Resume with:` command printed when you left it |
| Stop the server | A | Ctrl-C |
