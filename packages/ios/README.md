# Personal Assistant iPhone app

A native SwiftUI client for the [agent server](../agent/README.md): saved chats,
streaming replies, tool progress and sign-in notices, model and effort
choices, and spoken messages. It uses the same HTTP interface and rules as the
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
model search, Markdown and what happens to a recording. It does not run the app.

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
packages/ios/build-test.sh [checkout]
```

It builds the app of the given checkout, by default this one, without changing that
checkout, and writes `packages/ios/dist/AssistantTest.ipa`. The app is called
"Assistant Test", has an orange icon marked TEST and its own bundle ID, so it installs
beside the released app and never replaces it. Every build has a higher build number
than the one before. The two apps keep separate settings, including the server address.

Give it a server of its own, from the same checkout, with its own port and storage:

```bash
PA_AGENT_HOME=/path/to/test-storage bin/agent serve --port <test port> --allow-host my-mac.example.ts.net
```

Without a separate `PA_AGENT_HOME` the test server would use your real chats. Separate
storage separates only the chats: a request in the test app still acts on your real data
through the assistant's tools, such as to-dos or calendar events. The phone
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
- An older agent server stops a turn when its stream closes. The app notices such a
  server and keeps the screen on while a reply streams, but a long turn needs the app open.
- Swipe a chat left in the list and tap Delete. There is no confirmation: the chat
  leaves the list at once, and the server moves its files to its `trash` folder on
  the Mac. The app cannot restore it yet. If the server refuses, for example while
  the chat is replying, or does not confirm, the chat comes back with the reason.
- The backend is fixed per chat. Model and effort changes apply to the next message.
- A chat saved on a model that is no longer offered keeps working, and its effort can
  change while the backend still lists it. Switching to another model asks first,
  because there is no way back.

A tool call shows where it happened in the reply: "Calling tool Weather…" while it runs,
then a small bubble with its outcome, which stays in the chat. Neighbouring calls of one
tool with the same outcome share a bubble with their number. A call that was cut off says
that its result is unknown. An older agent server does not report calls, so none show.

## Speak a message

Tap the microphone beside the message box, speak, tap the red Stop, read the text, tap Send.
The first time, iOS asks whether the app may use the microphone.

- The phone only records. After Stop it uploads the whole recording to the agent server, which
  [turns it into text](../agent/README.md#spoken-messages) with OpenAI, whatever backend the chat uses.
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
  text is dropped, the recording stays, and Try again in any chat puts the text there. That turns the same recording into text again, at the same cost.
- Text that arrives while the app is not in front waits until it is.
- The screen stays on from Record until the text or the notice arrives. Recording cannot start while a reply runs in that chat, and
  Send is off while recording.

## Layout

- `Sources/API.swift`: requests, event stream parsing and error wording
- `Sources/Draft.swift`: the unsent text in a message box
- `Sources/LiveTurn.swift`: a turn shown live, across the streams that carry it
- `Sources/Markdown.swift`: a reply as blocks, from Foundation's Markdown parser
- `Sources/Model.swift`: app and chat state, sending, joining and reading back
- `Sources/Voice.swift`: the recording, from Record until its text is in a message box
- `Sources/Recorder.swift`: the microphone
- the other sources: screens
- `Info.plist`, `Assets.xcassets`: bundle settings and icon
- `build-test.sh`, `test-icon.png`: the separate test app
