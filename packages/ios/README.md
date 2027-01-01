# Personal Assistant iPhone app

A native SwiftUI client for the [agent server](../agent/README.md): saved chats,
streaming replies, pictures, spoken messages, tool progress and sign-in notices, and model and effort
choices, plus a list of reminders that alert on the phone. It uses the same HTTP interface and rules as the
[browser app](../app/README.md). iOS 17.4 or later, iPhone and iPad.

## Build

```bash
packages/ios/build.sh [version]
```

It writes an unsigned `packages/ios/dist/PersonalAssistant.ipa` (ignored by Git) and
prints its version and build number, which Settings in the app also shows.
It needs Xcode's iOS SDK only. There is no Xcode project: the script compiles
`Sources/` directly, so a new source file needs no registration. The app declares
no entitlements, so a free Apple account can sign it. The tool that installs it
adds the signature.

`packages/ios/test.sh` checks event parsing, a live turn's state, decoding, addresses,
model search, Markdown, shrinking pictures, which alerts the reminders need, the location
fields of a message and what happens to a recording on the Mac. It does not run the app.

## Publish a release for Sidelight

A version is chosen when it is released, not in the change that adds a feature. On
`main`, build with a version above the latest release and publish the file under the tag
`ios-v<version>`, not as a draft or pre-release:

```bash
packages/ios/build.sh <version>
gh release create ios-v<version> packages/ios/dist/PersonalAssistant.ipa --title "iPhone app <version>" --notes "What changed"
```

Tag, version and build number always go up together; `build.sh` stamps the build number
from the UTC date and time. Without an argument it uses the default version in `Info.plist`.

A test build of the released app takes the version of the latest release. Its later build
number installs over that release, and the next release, with a higher version, installs
over the test build. The separate [test app](#test-app) never does.

Sidelight takes the newest release that holds an `.ipa` and installs it only when its
version, then its build number, is greater than what is on the phone. It ignores the
tag. It looks every 6 hours, or at once with Check Now, and never goes back a version.

## Test app

To try a change on a phone before it is merged, build it as a separate app:

```bash
packages/ios/build-test.sh [checkout] [version]
```

It builds the app of the given checkout, by default this one, without changing that
checkout, and writes `packages/ios/dist/AssistantTest.ipa`. The app is called
"Assistant Test", has an orange icon marked TEST and its own bundle ID, so it installs
beside the released app and never replaces it. The two apps keep separate settings,
including the server address.

Pass the version you plan to release the change as, so that the test app shows the same
number. Without one it shows the checkout's own. Every build has a higher build number
than the one before, so several test builds can share a version.

Give it a server of its own, from the same checkout, with its own port and storage:

```bash
PA_AGENT_HOME=/path/to/test-storage bin/agent serve --port <test port> --allow-host my-mac.example.ts.net
```

Without a separate `PA_AGENT_HOME` the test server would use your real chats, to-do list
and reminders. Separate storage separates only those: a request in the test app still acts
on your real accounts through the assistant's other tools, such as calendar events. The phone
needs an `https://` address for that port, set up like the [released one](#connect).

## Connect

Set up [private access through Tailscale](../agent/README.md#private-access-through-tailscale),
connect Tailscale on the phone, then enter the `https://` address, with its port,
on first launch. Settings (the gear above the chat list) changes or rechecks it.
The address stays on the device. iOS refuses plain `http://` addresses here.

## Behavior to know

- A reply keeps running on the Mac when the phone locks, the app closes or the
  connection drops. It ends when it finishes, when someone taps Stop or when the
  server stops, which the app shows as `Interrupted`.
- An open chat joins its running reply again by itself: at once when the app returns to
  the foreground, otherwise every 2 seconds. It shows the text so far, then the rest.
  The app never sends a message again by itself.
- The chat list marks running chats, whichever device started them. It refreshes every
  5 seconds while the app is in front, and an open chat joins a reply that another
  device started in it.
- A chat shows the title the agent server gives it, in the list and above the chat, and until then the
  start of its first message. Going back to the list, to another chat or out of the app tells the server,
  which renews the title if the chat has a new message.
- An older agent server stops a turn when its stream closes. The app notices such a
  server and keeps the screen on while a reply streams, but a long turn needs the app open.
- Swipe a chat left in the list and tap Delete. There is no confirmation: the chat
  leaves the list at once, and the server moves its files to its `trash` folder on
  the Mac. The app cannot restore it yet. If the server refuses, for example while
  the chat is replying, or does not confirm, the chat comes back with the reason.
- The picture button adds pictures from the library or the camera to the next message, up
  to the number the server allows (4). A message can be pictures alone.
- Pictures are sent as JPEG, at most 2000 pixels on the longer side and usually about half a
  megabyte (at most 1 MB): big enough for the model to read small print, small enough to send
  in a second or two. The original in Photos is not changed.
- A picture is turned upright before it is sent, and its location and camera details are left
  out. The app keeps no copy on the phone: a chat's pictures come from the Mac, and a photo
  taken in the app is not saved to Photos.
- An older agent server cannot take pictures, so there the picture button does not show.
- The backend is fixed per chat. Model and effort changes apply to the next message.
- Models are shown by [name](../agent/README.md#model-names), never by ID. An older agent server
  sends no names; then the app shows a plain name such as "Opus", else the label from the model
  list, else the ID.
- "Local models" run [on the Mac](../agent/README.md#local-models), one at a time. The first
  message loads the model, which takes several seconds. If another chat is replying with a
  different local model, the message comes back to the text box with that reason.
- A chat saved on a model that is no longer offered keeps working, and its effort can
  change while the backend still lists it. Switching to another model asks first,
  because there is no way back.

### Location

Each message carries the phone's position, when available, to your own Mac, unless you turn off
**Share my location** in Settings. The assistant sees it only when it calls its
[location tool](../agent/README.md#device-and-location-of-a-message).

- iOS asks the first time you tap a message box or [spoken text](#speak-a-message) arrives in it,
  and only for use while the app is open.
  After Don't Allow it does not ask again; Settings says so and links to iOS Settings.
  Allow Once ends some time after you leave the app, and iOS then asks again when you
  next write. The switch shows your choice, and Off stays off.
- The app looks for the position once you tap the message box, while you write and when spoken
  text arrives, and stops when you send, clear the text, leave the app or pause for a minute. The newest
  position is taken together with the text. Send never waits, and a position older than
  2 minutes is not sent.
- A message without a position says why: sharing is off, not allowed, not found yet, or
  the phone could not find it. The Location call then fails, and the reply gives the reason.
- A position is held in memory only and dropped after sending, or 2 minutes after the app
  stops looking. Only your choice is saved on the phone.

### Tool calls

A tool call shows where it happened in the reply: "Calling tool Weather…" while it runs,
then a small bubble with its outcome, which stays in the chat. Neighbouring calls of one
tool with the same outcome share a bubble with their number. A call that was cut off says
that its result is unknown. Loading a skill shows the same way, with the skill's name:
"Skill loaded: weather". An older agent server does not report calls, so none show.

### Thinking

What a model shares of its thinking appears where it happened in the reply, in
small grey cards labelled "Thinking". Some models share a summary or only headings, others nothing.

- A card shows the latest six lines while the model thinks and the first six afterwards.
  **Show all** opens a longer one.
- The light bulb above a chat hides or shows it, also while a reply runs. The phone remembers
  the choice for all chats. In a chat without thinking the bulb is gray and does nothing.
- Thinking is not part of the answer: Copy reply leaves it out, and it cannot be selected.

## Speak a message

Tap the microphone to the right of the message box, speak, tap the red Stop, read the text, tap Send.
The first time, iOS asks whether the app may use the microphone.

- The phone only records. After Stop it uploads the whole recording to the agent server, which
  [turns it into text](../agent/README.md#spoken-messages) on the Mac, whatever backend the chat uses.
- The text goes on a new line after what is in the message box. From there it is like typed text:
  nothing is sent before Send, and closing the app before Send loses it.
- The phone keeps one recording, in the app's private storage and outside device backups, and
  deletes it once its text is in the message box or when you tap Delete.
- If the text does not come, the notice says why and offers Try again and Delete. Nothing is
  tried again by itself.
- Once Stop was tapped, the recording survives closing the app. One cut off before Stop may be
  unreadable.
- Text goes only into the message box where Stop or Try again was tapped, and only while that box is
  on screen: come back to the same chat before the text arrives and it still goes there. Otherwise the
  text is dropped, the recording stays, and Try again in any chat puts the text there. That turns
  the same recording into text again.
- Text that arrives while the app is not in front waits until it is.
- From Record until the text or the notice arrives, Send is off in every chat and the screen stays
  on. Recording cannot start while a reply runs in that chat.
- While it records, a bar beside the time shows how loud the phone hears you, with the name of the
  microphone in use. The bar adjusts to background noise, so that it stays empty in a quiet room.
- Pictures can be added or removed at any time, also while recording. They stay in the message box when
  the text arrives or does not, and Send sends both together.

## Reminders

The Reminders tab lists the open to-dos with an exact time and the recently completed ones.
They can be added, edited, marked done and deleted there or in any chat.

- The list lives on the Mac, and the phone sets its own iOS notifications from it. An alert
  that is set needs no connection and stays at its moment when the phone changes time zone.
- The phone reads the list when the app comes to the front, every 5 seconds while it is in
  front, and when a tool call of a reply it follows ends. There is no push or background
  refresh: a change made elsewhere reaches the alerts when the app is next opened.
- Each open reminder says whether its alert is set on this iPhone. One whose time passed
  without an alert here is `Missed`. It never alerts late, and the tab counts such reminders until
  the list is opened.
- iOS keeps a limited number of notifications, so only the soonest 60 are set. The others
  follow at later reads.
- The app asks for permission when a reminder first needs an alert. If it was refused, the
  list says so and opens the setting.
- An unanswered new reminder is repeated only with the same request ID, so it is saved once.
  Any other unanswered change is settled by reading the list again.

Each message carries the phone's time zone, so that "at 5 pm" means the time where the phone is.

## Layout

- `Sources/API.swift`: requests, event stream parsing and error wording
- `Sources/Draft.swift`: the unsent text and pictures in a message box
- `Sources/LiveTurn.swift`: a turn shown live, across the streams that carry it
- `Sources/Location.swift`: the phone's position for a message, and its switch in Settings
- `Sources/Markdown.swift`: a reply as blocks, from Foundation's Markdown parser
- `Sources/PictureCoder.swift`: shrinks a picture for sending or showing
- `Sources/Pictures.swift`: picking, taking and showing pictures
- `Sources/Model.swift`: app and chat state, sending, joining and reading back
- `Sources/Voice.swift`: the recording, from Record until its text is in a message box
- `Sources/Recorder.swift`: the microphone
- `Sources/Reminder.swift`: a reminder, its requests, and the rule for which alerts to set
- `Sources/Reminders.swift`: reading the list, the iOS notifications, and changes
- the other sources: screens
- `Info.plist`, `Assets.xcassets`: bundle settings and icon
- `build-test.sh`, `test-icon.png`: the separate test app
