# Personal Assistant agent: local setup guide

A small server and a terminal chat that run on your Mac. You pick Codex or
Claude Code, a model and a reasoning effort, then talk to that runtime from a
terminal. The server saves a transcript of each chat so you can reopen it later.

What it is, in short:

- **Terminal-local.** There is no web page or app. You use `bin/agent chat` in a terminal.
- **Loopback only.** The server listens on `127.0.0.1` and answers only requests
  addressed to `127.0.0.1` or `localhost`. Nothing outside this Mac can reach it.
- **No API keys.** The runtimes use the native logins you already have in the
  Codex and Claude Code CLIs. This app asks for and stores no key or password.
- **The runtimes do the work.** Codex and Claude Code find and run this
  repository's skills and use their own tools. This app does not load skills,
  run tools or add an allow list. It starts the runtime in this checkout and
  records what it says.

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

## 2. Open the chat (shell B)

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
- **Model:** a model name your installed CLI accepts. It is passed to the CLI
  unchanged, so use a name you already use there. A name the CLI refuses ends the turn with
  `[turn 1: model or effort rejected]`.
- **Effort:** Codex takes `none`, `minimal`, `low`, `medium`, `high`, `xhigh`,
  `max` or `ultra`; Claude Code takes `low`, `medium`, `high`, `xhigh` or `max`.
  Anything else is refused when the chat is created. Whether the chosen model
  takes a listed value is up to the runtime; Codex reports one it does not take
  on the first turn as `model or effort rejected`.

The three choices are fixed for that chat. To use another runtime, model or
effort, leave this chat and start a new one.

The chat opens with `New chat started.` and a `you> ` prompt. Type a message and
press Return. In an interactive terminal, a temporary `Agent is working...` cue
appears immediately, clears as each part of the reply arrives, and reappears
while the agent continues. It clears when the turn ends and `you> ` returns.
The server saves whose turn is next internally. If a turn fails, the chat shows
its reason, such as `[turn 1: login required]`, and waits for a new message from
you. Press Ctrl-D to leave; the printed `Resume with:` command includes the
saved chat ID when you need it.

### How the runtimes are started

The server starts the runtime in this repository's checkout, so the runtime
discovers the repository's skills on its own.

- **Codex** runs with `--approve-for-me`, Codex's own automatic approval mode:
  commands run in Codex's workspace-write sandbox, and a command that needs more
  goes through Codex's automatic approval review.
- **Claude Code** runs in its own native auto permission mode, with prompts turned
  off: an action Claude Code's auto mode would have asked about is denied and the
  turn carries on. Account connector (`mcp__*`) tools are disabled for these chats.

The server adds no permissions of its own. A turn the runtime denies or fails is
reported as it ended.

## Where the transcript is saved

The server saves each conversation under its storage folder, shown in the
`storage:` part of the startup line. By default that is:

```
~/Library/Application Support/Personal Assistant/agent/
  server.lock
  conversations/
    chat-id/       one folder per chat, named by its id
      meta.json    runtime, model, effort and the runtime's own session id
      turns.jsonl  one JSON record per line: your messages, each turn's outcome
                   and the reply of each completed turn
```

A reply is saved only when its turn completed. If a turn fails, is cancelled or is
interrupted, you keep your message and its outcome but no reply text, even if some
text was shown while it ran. The runtimes keep their own session data in their own
usual places; this app never touches it.

The folder and files are readable only by you. Chat text is stored there in plain
form, so treat it as private.

### Using a fresh folder for testing

To try the app without touching your saved chats, start the server with
`PA_AGENT_HOME` set to a new, empty folder, in **shell A** only (the chat client
does not read it):

```bash
PA_AGENT_HOME="$PWD/.dev/agent-test-home" bin/agent serve
```

Use an absolute path (or one starting with `~`). The server creates the folder if
it is missing. `.dev/` is ignored by Git. Shell B needs no change: run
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
   PA_AGENT_HOME="$PWD/.dev/agent-test-home" bin/agent serve
   ```

4. In shell B, paste the `Resume with:` command exactly as printed. The chat shows
   the saved messages in order, then you can continue.

Saved chats are read from the storage folder when needed, so they survive the
restart. A turn that was still running when the server stopped is closed as
`turn interrupted` and is not run again.

A reopened chat keeps its original runtime, model and effort; giving
`--runtime`, `--model` or `--effort` with `--resume` is an error.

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
| Start it on another port | A | `bin/agent serve --port 8400` |
| Start it with a test-only folder | A | `PA_AGENT_HOME="$PWD/.dev/agent-test-home" bin/agent serve` |
| New Claude Code chat | B | `bin/agent chat --runtime claude-code-local --model sonnet --effort high` |
| New Codex chat | B | `bin/agent chat --runtime codex-local --model gpt-5.6-sol --effort high` |
| Reopen a chat | B | the `Resume with:` command printed when you left it |
| Stop the server | A | Ctrl-C |
