# Personal Assistant agent: local setup guide

A server with browser and terminal chat clients that runs on your Mac. Choose
an OpenAI API, Anthropic API, Codex, Claude Code or local model runtime, model and effort. The
server saves your sessions so either client can reopen them later. A responsive
browser interface also works on your phone through private Tailscale access.

This package owns the runtimes, saved sessions, HTTP server and terminal client.
The [browser frontend](../app/README.md) lives in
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
- for [spoken messages](#spoken-messages) from the iPhone app, the speech service running on the Mac
- for `local-api`, Splash (`splash`) and the [model files](#local-models)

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
browse, or type part of a name or ID to see the closest matches. The website and the
iPhone app show [names](#model-names), never IDs. Select a result to use that model; typing a search alone does not select an arbitrary
model. Effort choices follow the selected model's supported levels.
Native catalogs come from their installed CLIs; API catalogs list the supported
public API models independently of key enrollment. Claude and GPT models are offered
only from Claude 5 and GPT 6.2 on. Catalogs load automatically. If loading
fails, use Retry. A catalog failure blocks new model selections, but an
existing session can continue with its unchanged saved settings. A saved model
older than the offered versions remains visible and can still change its effort.
Send a message to see the reply as it arrives. Use the session list to open saved
history or continue a conversation. Between
turns, change its model and effort in the session controls; those choices apply
to the next turn, while earlier turns retain their original settings.
The conversation shows a settings label on its first turn and when model or
effort changes, rather than repeating it on consecutive turns with the same
settings. Every turn's original settings are still saved.

The backend and model family stay fixed. Supported model/effort changes use the
[settings API](#per-turn-settings-api); another backend or family needs a new chat.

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
Hotel and airline sites wait two minutes for sign-in once the tab is shown, and at
most three from the handoff. Other sign-in, such as Google, Slack or Notion, has a
10-minute window. After a login timeout, make sure the person is available before
starting another attempt; the app does not retry it.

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

Sign-in prompts appear in the chat while a task is running.

## 3. Choose runtime, model and effort

A new chat needs three choices. If you ran `bin/agent chat` in step 2, answer
its prompts. Otherwise, give the choices as options. Run one line per chat, one
for each runtime you want to try:

```bash
bin/agent chat --runtime claude-code-local --model sonnet --effort high
bin/agent chat --runtime codex-local --model gpt-6.3-astra --effort high
```

Claude Code takes a plain name such as `sonnet` or `opus`. Codex needs a full
model ID such as `gpt-6.3-astra`.
Substitute a model your own CLI supports if these names are not available to you.

- **Runtime:** `codex-local`, `claude-code-local`, `openai-api`, `anthropic-api` or
  `local-api`. The chat lists them; native entries and `local-api` are marked unavailable
  if their command is not on the server's `PATH`. The two hosted API entries need no command.
- **Model:** choose one the selected runtime lists. The server checks new
  selections against that catalog and sends the selected ID to that runtime. Provider
  availability can still change; a later runtime refusal is reported as
  `model or effort rejected`.
- **Effort:** use a level supported by the selected model. The browser offers
  that model's levels, and the server checks the pair before accepting a new chat
  or settings change.

Use `bin/agent chat` and its catalog prompts to choose a runtime/model/effort.
Between turns, browser or HTTP settings can change model/effort within the known
family. Terminal `--resume` uses saved settings and rejects all three selection flags.

The chat opens with `New chat started.` and a `you> ` prompt. Type a message and
press Return. In an interactive terminal, a temporary `Agent is working...` cue
appears immediately, clears as each part of the reply arrives, and reappears
while the agent continues. It clears when the turn ends and `you> ` returns.
The server saves whose turn is next internally. If a turn fails, the chat shows
its reason, such as `[turn 1: login required]`, and waits for a new message from
you. Press Ctrl-D to leave; the printed `Resume with:` command includes the
saved chat ID when you need it.

Press Ctrl-C while a reply runs to stop it. The chat shows `[turn 1: cancelled]` and
returns to `you> `. If the stop cannot be confirmed, for example because you pressed
Ctrl-C before the server answered, the chat says so, tells you how to check, and
neither stops nor sends anything else. At the prompt, Ctrl-C leaves like Ctrl-D. Closing the terminal does not
stop a reply: the server finishes it, and the `Resume with:` command shows it later.
Resuming a chat whose reply is still running says so; it does not show the reply live.

### Per-turn settings API

Send `POST /v1/conversations/{id}/settings` with `model` and `effort` from the
runtime's catalog. Any `runtime` field is refused. Changes apply to the next
turn without rewriting history; busy/invalid requests save nothing. A different
model requires the same family, which is read from the canonical model ID, such as
`gpt-6.4-example` or `claude-opus-5-6`. A chat saved without its family gets it
from its saved canonical ID at the next settings change. A chat that never
recorded what its model name stood for keeps that model.
Creation resolves canonical aliases; known-family native launches pin that
identity on fresh and resumed turns rather than using a vendor default.
A plain name such as `sonnet` is resolved again to what Claude Code currently means
by it whenever settings are saved, including an effort-only change; between changes
the chat stays on the version it was saved with. When the name has moved on, the pickers list
the newer version as another choice, and choosing it saves it. A chat that never recorded a
version already runs the current one.
`/turns` rejects settings fields.

A saved chat on a model older than the offered versions still opens and continues
with its saved model and effort. It can change its effort while keeping that model,
or change to an offered model of the same family. It cannot change to a different
older model, and after leaving its older model it cannot return to it. If the
backend itself no longer lists the model, an effort change is refused with
`model_not_in_catalog`.

An API chat can change to any other model its backend lists. The new model gets
the full history. Reasoning saved from an earlier model is sent back unchanged,
and the provider ignores what the new model cannot read. Claude also loses its
earlier reasoning, but no messages or tool results, when an update changes a tool
that the chat already uses.

### API models

`openai-api` offers `gpt-6.3-astra`, `gpt-6.2-astra` and `gpt-6.2-sol`.
`anthropic-api` offers `claude-fable-5-2`, `claude-opus-5-6`, `claude-sonnet-5-6`,
`claude-haiku-5-5` and the earlier `claude-sonnet-5-5`.
[`api/models.py`](api/models.py) holds each model's efforts, preselected effort,
output limit and prices, with the official source pages and the date they were
checked. To add a model, add its entry there from those pages. Keep the entry of a
model that is no longer offered: saved chats use it. Costs include the higher prices some models charge for long prompts: above 272,000
input tokens for the OpenAI models and above 100,000 for Claude Haiku 5.5.

### Local models

`local-api` answers with a model that [Splash](https://github.com/incoai/splash) runs on this
Mac. It uses the same loop, tools, saved history and settings rules as the API runtimes. It
needs no key, and its cost shows as unknown. It offers:

| Model | ID | Efforts (default in bold) |
| --- | --- | --- |
| Muse Glimmer 1.5 30B INT4 | `muse-glimmer-1.5-30b-int4` | low, **medium**, high, xhigh |
| Qwen4 35B-A3B UD-Q4 | `qwen4-35b-a3b-ud-q4` | none, low, **high**, xhigh |
| Qwen4 35B-A3B Q8 | `qwen4-35b-a3b-q8` | none, low, **high**, xhigh |

**Setup.** Put `splash` (tested with 1.9.3) on the server's `PATH`. Name the folder that holds the
model files in `~/Library/Application Support/Personal Assistant/local-models.json`:

```json
{"models_dir": "/path/to/models"}
```

[`api/splash.py`](api/splash.py) lists each model's files below that folder and the options Splash
starts with. Each model's draft must already be in the Hugging Face cache, because Splash starts
with `--offline` and downloads nothing. The file is read for every message, so a correction needs
no restart.

**One model at a time.** The first message starts Splash and loads the model. Chats on the same
model share it. A message for another model replaces it, unless a turn is still using it: then the
message is refused and not saved. After a load, Splash reads the chat again from the start, so the
first reply in a long chat takes longer. After 10 idle minutes Splash frees the model's memory and
keeps a small process, which the next message wakes.

**Process.** The server starts Splash on `127.0.0.1:18391` and stops it before it exits. If the
server was killed, its next start ends the Splash it left behind. A model request goes only to the
process the server started: a Splash started by hand, or by another agent server on this Mac, is
neither used nor stopped, and the turn fails while it holds the port. Splash's log, temporary cache
and process record are in `splash/` in the [storage folder](#where-the-transcript-is-saved).

| Message | What to do |
| --- | --- |
| "Splash is not installed on the Mac." | Put `splash` on the server's `PATH` |
| "Local model files were not found…" | Correct `local-models.json` or restore the files |
| "Another chat is replying with a different local model…" | Send again when that reply has finished |
| "Splash could not load the model…" | Read `splash/splash.log`; free memory, or stop the other program on port 18391 |

Chats are limited to 128K tokens.

### Oldest offered version

`MINIMUM_VERSIONS` in [`model_catalog.py`](model_catalog.py) sets the oldest Claude and GPT
version for every backend. A newer model that Codex or Claude Code lists appears without an
edit. A plain name such as `opus` counts as the model it currently resolves to. An entry whose
ID states no version is not offered, except the local models. The catalog answer
(`GET /v1/runtimes/{name}/models`) gives the offered entries as `models` and the backend's
other entries, in the same shape, as `older`. If no listed model is new enough, the list is
empty and new chats cannot start on that backend.

### Model names

The server sends the name to show beside each model ID: `model_name` for a chat, in the list
and in settings answers, and for each turn. It comes from the saved chat alone, so it does not
wait for the backend's model list, and models no longer listed have one too.

- `claude-haiku-4-5-20251001` is "Haiku 4.5", or "Claude Haiku 4.5" on `anthropic-api`, and
  `gpt-6.3-astra` is "GPT-6.3-Astra". Local models have the names in the table above.
- A plain name such as `opus` is "Opus 5.5" when the chat or turn recorded that version, else
  "Opus". A turn records it as `model_identity`. For an earlier turn it is the model that the
  saved command line launched, if that names one.
- An ID of any other form is shown as it is.

A catalog `label` follows the same rules, but for an ID of another form it is the backend's own label.

### Conversation list, live events and delete API

`GET /v1/conversations` gives each chat a `preview` of its first message. When
the message is longer than the preview, the preview ends at a word boundary with
an ellipsis; a single word longer than half the preview is cut, also with an
ellipsis. `running` says whether the chat has a turn in progress now, and
`follow: true` beside the list says that this server has the `events` request below, and
`picture_limits` that it takes [pictures](#pictures-with-a-message).

A turn runs on the server until it ends by itself, someone stops it or the server
stops, whether or not a client is connected. `GET /v1/conversations/{id}/events`
joins the turn in progress, and any number of clients can follow it at once. The
stream starts with `turn_started`, one `text` event with the whole reply so far
if there is any text yet, every `call_started` and `call_ended` so far, and each open
tool call's `tool_progress` and latest `tool_readiness`; the live events follow, in the same form as the stream that answers `/turns`. Joining only reads. When
no turn is in progress the answer is 409 `not_running`, and the saved chat has the
outcome. A server stop ends the stream without a final event.

`POST /v1/conversations/{id}/cancel` takes `{}` or `{"turn": N}`. With a turn number
it stops only that turn, and answers 409 `not_running` when another turn, or none, is
in progress.

`POST /v1/conversations/{id}/delete` with the JSON body `{}` returns 200
`{id, deleted: true}`. While a turn is running it is refused with 409
`turn_in_progress`. Deleting moves the chat's folder to `trash/<id>` in the same
storage folder: the chat leaves the list but stays on disk, and nothing removes it
from the trash automatically. Session data the native CLI or its vendor keeps for
that chat is not touched.

### Chat titles

A chat gets a short title from its first message, without waiting for the reply, and a new one
when a client leaves the chat after a turn that the title does not cover yet. `title` is in each
chat of the list and in a chat read, or null; then clients show the `preview`.

`POST /v1/conversations/{id}/left` with `{}` says that a client has left the chat. It answers 200
`{id, title}`: at once when there is nothing new, otherwise when the title is made, for which it
waits up to 15 seconds. The title is saved also when the client has gone.

A small model on this Mac makes the titles, whatever backend the chat uses: Qwen3.5 4B in
`llama-server`, after the examples of chats and titles in a private file. It costs nothing, and chat
text goes only to that model on `127.0.0.1:18393`. It reads the person's messages and the replies
of completed turns; of a long chat, the start and the newest messages. The title is in Chinese when
the person writes mostly Chinese; every other chat, in whatever language, gets an English one (or
sometimes a Chinese one for Japanese). Nothing else in a chat changes: not
its place in the list, its dates, or what a reply's model reads.

**Setup.** Titles are off until `local-models.json` (see [Local models](#local-models)) also has
`titles`. `models_dir` must hold `small4/Qwen3.5-4B-Q4_K_M.gguf`, and `server` is `llama-server`
of llama.cpp (tested with 1.3.0). `examples` can be any path to a JSON list of
`{"chat": "...", "title": "..."}`. The examples come from private chats, so keep that file out of Git.

```json
{"models_dir": "/path/to/models",
 "titles": {"server": "/path/to/llama-server", "examples": "/path/to/examples16.json"}}
```

The file is read for every title, so adding `titles` or changing `examples` needs no restart. Another
`models_dir` or `server` takes effect only when the title model that runs now has ended, which is when
the agent server that started it stops; until then a changed `models_dir` makes titles fail.

**Process.** The first title starts `llama-server`, and the server stops it before it exits. After
10 idle minutes it frees the model's memory; the next title takes about two seconds instead of
0.1 to 0.5. Agent servers on the same Mac share the process that one of them started, and another
one starts it again when that server has stopped. Before every title the server checks that the
port serves this model file. A chat whose title fails keeps the one it had, and the server prints one line
with the reason, without chat text.

**Chats without a title.** This makes one for every chat that has none, newest first, and answers
when all are done with the counts `chats`, `titled`, `already`, `empty` (no text from the person)
and `failed`. Running it again tries only what is still without one.

```bash
curl -sS -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8377/v1/titles
```

**Undo.** A title is only the file `title.json` in the chat's folder. To remove all titles,
take `titles` out of `local-models.json` first, so that no new ones are made. Then wait until the
request above and any title still being made have ended, at most a few minutes. Then delete the files:

```bash
find "$HOME/Library/Application Support/Personal Assistant/agent/conversations" -mindepth 2 -maxdepth 2 -name title.json -delete
```

### Reminders API

`/v1/reminders` lists, adds and changes the to-do list's tasks that have an exact time, for
the iPhone app. The [server](server.py) module text has the requests and fields, and the
[to-do guide](../todo/README.md#reminders) says what counts as a reminder. The server
sends no alert: the app sets it on the phone when it reads the list.

A turn request can carry `timezone`, the IANA zone name of the device it came from. The
browser page and the terminal chat send theirs, and the assistant then sees the local time
there beside the UTC time. Without it, the assistant asks for the zone before it saves a
clock time. Codex is told not to add this Mac's own time zone, which would stand in for it.

### Device and location of a message

`POST /v1/conversations/{id}/turns` takes `text` and, optionally, the device that sends
the message and that device's location:

```json
{"text": "...",
 "device": {"kind": "iphone", "client": "app"},
 "location": {"latitude": 47.6205, "longitude": -122.3493, "accuracy_m": 35,
              "at": "2026-12-29T08:15:02Z", "time_zone": "America/Los_Angeles"}}
```

A client without a position sends `"location": {"unavailable": REASON}` with `off`,
`not_allowed`, `not_ready` or `failed`. [`origin.py`](origin.py) has the accepted values. A
field that is not in this form counts as absent: the message is still accepted. Clients send
only a reading at most two minutes old, and never wait for one before sending. The
terminal chat names its device and has no location.

The assistant sees none of this unless it calls the `location` tool. The tool answers for
the message being replied to, never from another device, an earlier message or the
network address, and says why when there is no location. It gives its times in the device's
own time zone, with the offset, or in UTC when no known zone came with the reading. An unused reading stays in the
server's memory until that reply ends and is not saved or logged. Once the tool is
called, its answer is saved in the chat like any tool answer and goes to the model's
provider. The Codex and Claude Code tool server asks for it over the turn's private
loopback address; an API or local chat reads it in the server.

### Pictures with a message

`POST /v1/conversations/{id}/turns` takes `{"text": "...", "pictures": ["..."]}`.
`pictures` is optional: up to four strings, each the base64 of one JPEG file of at most
1 MiB (1,048,576 bytes). `text` may be empty only beside pictures. Anything else is refused
with 400 `invalid_request`, and nothing is saved or sent. `picture_limits` in the
conversation list gives both limits; send pictures only to a server that answers with it.

A saved user message lists its pictures by name, such as `"pictures": ["1-1.jpg"]`, and
`GET /v1/conversations/{id}/pictures/{name}` returns the file. A chat that starts with
pictures and no text is called "Picture" or "2 pictures" in the list. Deleting a chat moves
its pictures to the trash with it. Copies that the native CLI or its vendor keeps are not touched.

Every backend takes pictures. An API or local chat sends every earlier picture again with each message.
A new backend must send the pictures or fail the turn, never leave them out silently.
[`runtimes/base.py`](runtimes/base.py) describes how a backend receives them.

### Spoken messages

`POST /v1/transcriptions` takes one finished recording as `audio/mp4`, up to 16 MiB, and answers
`{"text": "..."}`. It starts no turn: the [iPhone app](../ios/README.md#speak-a-message) puts the
text in the message box, and Send sends it like typed text, on every backend.

The recording goes to a speech model on the Mac, Qwen3-ASR 1.7B, whatever backend the chat uses. It
costs nothing and does not leave the Mac. The server keeps neither the recording nor the text, and
never asks twice by itself. Chinese and English are expected, also mixed in one sentence.

The model runs in a separate service on `127.0.0.1:18392`, from the `model_experiments` checkout on
the same Mac. Its `pipeline/README.md` explains the setup and the list of your own words. Once set
up, this starts it now and at every login:

```bash
pipeline/service.sh install
```

The agent server does not start it. While it is not running, spoken messages fail and say so; no
recording goes to OpenAI instead. Recordings can be up to 20 minutes long.

Without words the answer is an error with a sentence for the person: `speech_service_unavailable`
(503), `transcription_failed` (502), `transcription_timeout` (504), `no_speech` (422) or
`audio_too_large` (413).

[`transcribe.py`](transcribe.py) is the only speech step. It also has the step for OpenAI's
`gpt-transcribe`, which needs the [enrolled](#api-key-enrollment) key and adds the errors
`api_key_required`, `api_key_rejected` and `transcription_limit`. To use it or another service, make
that function the default in `server.Server`.

### Runtime task integration (developers)

The [domain API](../domain_api/README.md) owns validation, dispatch and
[visibility](../domain_api/README.md#tool-visibility-by-mode); [product boundaries](../../docs/product.md) define backend roles.
Fresh chats load [assistant-mode instructions](assistant-mode.md). API upgrades
accept only exact or explicitly recognized bootstraps, retaining the validated
original bootstrap, complete history, typed outcomes and compatible private state.
Unknown changes or limits fail explicitly, without truncation or replay.

Per-turn cost is reported in final-event `usage` and saved `turns[].usage`.
Use the latest durable snapshot, with token categories, attempted `requests` and
`complete`. Whole-turn `cost_usd` is known only when every attempt is complete and
priced; otherwise it is null, never zero. Native usage stays unknown. Reopening
uses stored costs without repricing. The terminal shows cost/request/completeness;
there is no conversation rollup. Accounting never becomes model history.

#### Native runtime boundaries

Ordinary vendor CLIs receive app policy/model/effort and a private MCP connection
with all public tools. Generic coding tools are disabled and ambient API-key
variables removed for app invocations; standalone preferences remain untouched.
The app saves visible text/status, one session ID and each tool call's name,
arguments, answer and outcome, not delivery acknowledgements. Maps answers are left
out ([place policy](../../docs/place-info.md#cost-attribution-and-retention)).
Resume sends only the current question using that ID; no history import, backend handoff, silent reset or replay occurs.
A missing vendor session reports `session_unavailable` rather than being replaced.

Missing executables report `runtime_not_installed`; recognized login/model
refusals report `runtime_not_logged_in`/`model_or_effort_rejected`. Other launch,
transport or cleanup failures report `runtime_failed`. Local records do not prove
provider consumption or a complete vendor transcript.

#### Events and settlement

Task progress/sign-in readiness streams to the person, never model context;
the model receives final results or terminal errors. A closed or lost stream
leaves the turn running.
Accepted Stop cancels with no saved reply or late revival; after settlement it
returns `not_running`. Owned API calls retain typed outcomes and uncertainty.
Native cleanup gives the ordinary MCP process up to 35 seconds only while owned
processes/output remain; clean stops finish promptly. It does not certify durable
native effects or late vendor delivery. Never replay an uncertain action.
Providers keep their own deadlines, including the [sign-in waits](../domain_api/README.md):
hotel and airline sites have shorter ones than the 600 seconds of other human logins.

#### Tool calls in a chat

Every backend's calls are saved in `turns.jsonl` in place among the reply text, and
the website and the iPhone app show them as bubbles. A chat read gives them as
`turns[].calls`; a stream gives `call_started` and `call_ended`. The
[server](server.py) module text has the fields.
Arguments and answers stay in the file: no chat read or stream carries them, except the name of
a loaded skill.

Loading a skill is a call like the others, shown as "Skill" with the skill's name. On Codex and Claude
Code its record is only for showing: it is marked `shown_only`, holds the outcome without the skill's
text, and is left out of the history that an API backend gets. Chats of these two from before loads were
reported show none.

For Codex and Claude Code they are read from the CLI's own output, where an odd tool
record never fails the reply. The start of a call in an unknown shape is skipped, so that
call has no bubble. An unreadable result of a recognized call leaves its bubble with an
unknown outcome: only a result our tool server confirmed as `ok` counts as a success. After Stop, calls
and tool answers the CLI still prints are saved but not streamed; a call without an answer is saved
with `result: null` as `uncertain`, never with the CLI's own notice.

The saved answer is null as well when the CLI cut it: on Claude Code a successful answer over
500,000 characters or an error over about 10,000, on Codex an answer over 1 MiB. The app asks
Claude Code for whole answers up to that limit, so a long answer also takes that much of the
model's context; Codex shortens long answers for its model by itself.

#### Thinking in a chat

What a provider shows of the model's thinking is streamed as `thinking` events, saved in
`turns.jsonl` as `thinking` records and given in a chat read as `turns[].thinking`, each block
with its place among the text and the calls. In replies saved before skill loads were shown, that place
is worked out from the order of the records; between a load and the next call of one model response it
can be off by that load. Thinking is for the person only: it is never part of the
reply, of the history sent to a model, or of the server's log, and it never fails a reply.
How much there is differs:

| Backend | What it shows |
| --- | --- |
| Claude Code, Claude API | A summary, as it is written. The app asks for it; short thinking may have none. |
| Codex | A summary, if Codex sends one. The app asks for it, but none came back with `codex-cli` 0.175.0 and the GPT-6.2 and 6.3 models tried. Codex keeps the setting a chat was started with. |
| OpenAI API | A summary. OpenAI refuses it to organizations that are not verified; the request is then sent once more without it, and that reply's cost is shown as incomplete. |
| Local models | All of it. Replies from before thinking was recorded show it too, read from the saved provider state. |

## Where the transcript is saved

The server saves each conversation under its storage folder, shown in the
`storage:` part of the startup line. By default that is:

```
~/Library/Application Support/Personal Assistant/agent/
  server.lock
  conversations/
    chat-id/       one folder per chat, named by its id
      meta.json    fixed runtime/family, current model/effort, native SID, dismissed turns
      turns.jsonl  visible messages/status/settings; thinking; tool calls and answers; API usage
      title.json   the chat's title and the last turn it covers
      pictures/    pictures sent with messages, named by turn and order
  trash/           deleted chats, one folder each, kept until you remove them
  turns/           private per-turn launch configuration
  todo/            a test server's own to-do list, only in another folder than this one
  splash/          Splash's log, temporary cache and process record (local models)
  title-model.json process record of the title model this server started last
```

Only completed turns save a reply. Failed/cancelled turns retain the message and
status; native partial text and tool calls with their answers may be kept locally. Owned API records also retain
full skill results and typed outcomes. Missing replies never authorize replay.
Native full history stays with the vendor; chats never import another backend's history.

The folder and files are readable only by you. Chat text, pictures and tool answers are stored there in plain
form, so treat it as private. The app stores its own transcripts locally and adds
no remote logging or storage. Messages still go to the selected backend service, which controls its
own retention, independently of this app. [Recordings](#spoken-messages) stay on the Mac.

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
transcripts and the to-do list with its reminders are separate. The assistant's other
tools still act on your real accounts. Setting `PA_AGENT_HOME` to the usual folder above
is the same as not setting it: your own to-do list is used.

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
`server stopped` and is not run again. Chats saved by earlier versions show
`turn interrupted`, which could also mean that the client's connection had closed.

A reopened chat keeps its backend/family and saved settings. Terminal `--resume`
rejects `--runtime`, `--model` and `--effort`; use the settings API for supported
within-family changes before continuing.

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
| New Codex chat | B | `bin/agent chat --runtime codex-local --model gpt-6.3-astra --effort high` |
| Choose a new API chat | B | `bin/agent chat`, then select `openai-api`, `anthropic-api` or `local-api` |
| Enroll an API key privately | Interactive terminal | `bin/agent auth enroll openai` (or `anthropic`) |
| Check API enrollment | Interactive terminal | `bin/agent auth status` |
| Reopen a chat | B | the `Resume with:` command printed when you left it |
| Stop the server | A | Ctrl-C |
