# Personal Assistant browser app

The browser frontend for the local Personal Assistant server. It provides chat
history, model and effort selection, streaming replies and Markdown rendering.
It works on a laptop or a phone through private Tailscale access.

## Package boundary

- `web/` owns the static HTML, CSS, JavaScript and bundled Markdown parser. The parser
  knows no tables; `addTables` in `app.js` adds them, with the rules of the iPhone app's parser.
- `__init__.py` exposes the module-relative `WEB_DIR` asset location without
  importing agent code.

[The agent package](../agent/README.md) owns runtime drivers, saved sessions, the
HTTP server and API, and the terminal client. The server serves this package's
assets, and the browser uses its HTTP API.

The [product boundary](../../docs/product.md) covers backend ownership.
Chats keep their backend/model family; supported model/effort changes use the
[settings API](../agent/README.md#per-turn-settings-api). Another backend needs a new chat.

## Run

From the repository root:

```bash
bin/agent serve
```

Open <http://127.0.0.1:8377/>. The UI needs no separate frontend server or build
step. See the [local setup guide](../agent/README.md) for backend login, saved
sessions and private phone access. Both packages use the existing checkout-based
execution model.

## Model names

The page shows a model by the [name the server sends](../agent/README.md#model-names) beside its
ID. IDs stay in requests, saved choices and `data-` attributes, and the model search still finds
them. With an older server that sends no names, the page shows a plain name such as "Opus", else the label from the model list,
else the ID.

## Models no longer offered

A chat saved on such a model keeps working, and its effort can change while the backend
still lists the model. Switching to an offered model asks first, because the server does
not allow switching back.

## Chat titles

A chat's row in the list shows the title the server made for it, or the start of its first message
while it has none. When you open another chat, New chat or the list, or close the page, the page tells
the server which chat was left, and the server decides whether that chat needs a new title. A title
that cannot be made shows no error.

## Deleting a chat

Delete, at the top of an open chat, asks first and then moves the chat's files to the
server's `trash` folder. It is hidden while a reply runs. The page cannot restore a chat.

## Pictures

A message's pictures, sent from the [iPhone app](../ios/README.md), show above its text: one
whole, several as squares. The page cannot send pictures.

## Live task progress

The server runs a reply whether or not a page is connected. Closing the tab, reloading or
losing the connection does not stop it; it ends when it finishes, when someone presses
Stop, or when the server stops.

The page follows the running reply's event stream. Task progress, sign-in readiness and
completion arrive without an extra assistant turn. Opening a chat whose reply is running
shows the text so far and then the rest, whichever device started it. After a lost
connection the page shows `Reconnecting`, reads the chat and follows the reply again, every
2 seconds until it knows the outcome. A chat that cannot be read is tried again the same
way. Rejoining only reads: no message is sent again. Only the open chat is followed.

Stop ends the reply shown and no later one. A server stop is shown as `Interrupted`, and an
outstanding write then remains uncertain. The chat list marks running replies. It is read
every 5 seconds while it, or an idle chat, is on screen, so a reply started on another
device appears in both.

The human-login sentence of each tool call waiting for a sign-in appears above the running
indicator, also after rejoining. It is
display-only: the person completes sign-in in the provider's browser page, and
the backend verifies and resumes the existing request. No finished button or
acknowledgement is required. Login timeouts are returned explicitly, with no
automatic retry.

## This device's location

`Share this device's location`, under the chat list, is off until turned on in each browser.
Every message names the kind of device the browser runs on. With the switch on it also carries
that device's own position, which the assistant sees only through its Location tool.

- The browser asks for permission only when the switch is clicked. While a message is written,
  the page looks up the position, at most every 30 seconds and only if the browser says it is
  already allowed. If the browser would have to ask again, or cannot say, the switch goes off. It also
  goes off, and the held position is dropped, as soon as the browser reports the permission lost.
- Send never waits. It takes the position in the same step as the text. Without one from the
  last 2 minutes the message says why: off, not allowed, not found yet, or failed.
- Positions stay in the page's memory for at most 2 minutes. Only the switch is stored.
- The page must be opened over HTTPS or on `127.0.0.1`. On a Mac, macOS must also allow the
  browser under Location Services.
- An iPad's browser calls itself a Mac and is told apart by its touch screen. An iPhone set to
  request desktop websites is therefore named as an iPad.

`web/location.js` owns this. The [agent package](../agent/README.md) owns the message fields.

## Speak a message

Record, the microphone beside Send, turns into a red Stop. After Stop the page uploads the whole
recording to the agent server, which [turns it into text](../agent/README.md#spoken-messages).

- The text goes on a new line after what is in the message box. From there it is like typed text:
  nothing is sent before Send.
- The page asks for the microphone chosen in the system's settings, which Chrome alone would not
  always take. While recording, it shows the microphone's name and how loud it is.
- The recording is AAC in MP4. The page asks for one channel at 16 kHz, about 0.25 MB a minute. A
  browser that cannot do that records the microphone as it is, and the page then shows no level.
- It ends by itself just before the server's limit of 16 MiB.
- The page keeps one recording, in its memory, until its text is in the message box or you press
  Delete. Closing or reloading the page loses it. The page asks the browser to warn you first.
- If the text does not come, the notice says why and offers Try again and Delete. Nothing is tried
  again by itself. Try again turns the same recording into text again.
- Text goes only into the message box where Stop or Try again was pressed, and only while that box
  is on screen. Opening another chat while recording ends the recording and keeps it. Try again then
  puts its text into the chat that is open.
- Text waits while the page is hidden or a word is being composed, as in typing Chinese.
- From Record until the text or the notice arrives, Send is off. Recording cannot start while a
  reply runs in that chat.
- The page must be opened over HTTPS, or as `localhost` or `127.0.0.1`. On a Mac, macOS must also
  allow the browser under Microphone.

Unlike the page, the [iPhone app](../ios/README.md#speak-a-message) stores the recording on the
phone, so there it survives closing the app.

`web/voice.js` owns this.

## Tool calls in a reply

A small line marks where each of the app's tools was called: `Calling tool Weather…` while it
runs, then `Tool Weather succeeded`, `failed`, `stopped`, or `interrupted, result unknown`
when the outcome was never confirmed. Neighbouring calls of one tool with the same outcome
share a line with their count. Loading a skill has a line too: `Loading skill: weather`, then
`Skill loaded: weather` and so on, without a name when it is not one of the app's skills.
The lines are saved with the chat, also for a reply that was cut off. They show no arguments
or results.

## Thinking in a reply

What the model was thinking, when its backend sends any, stands where it happened in the reply,
as a quieter card labelled `Thinking`. It arrives live and is saved with the chat, also for a
reply that was stopped. A card is about six lines high: the latest lines while it arrives, the first
ones afterwards, with `Show all` for the rest and `Show less` at both ends of an opened card.

`Hide thinking`, at the top of every chat, hides or shows it all, also while a reply runs. The
choice is kept in this browser for every chat. Tool calls that only thinking had kept apart then
share a line again. In a chat without thinking the button is gray and does nothing; its tooltip says
`No thinking in this chat`.

Thinking is left out of what is copied from the page, and of titles and previews.

The [agent integration guide](../agent/README.md#runtime-task-integration-developers)
owns event routes, private storage, tool registration and runtime settings.
