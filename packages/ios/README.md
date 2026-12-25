# Personal Assistant iPhone app

A native SwiftUI client for the [agent server](../agent/README.md): saved chats,
streaming replies, tool progress and sign-in notices, and model and effort
choices. It uses the same HTTP interface and rules as the
[browser app](../app/README.md). iOS 17.4 or later, iPhone and iPad.

## Build

```bash
packages/ios/build.sh
```

It writes an unsigned `packages/ios/dist/PersonalAssistant.ipa` (ignored by Git).
It needs Xcode's iOS SDK only. There is no Xcode project: the script compiles
`Sources/` directly, so a new source file needs no registration. The app declares
no entitlements, so a free Apple account can sign it. The tool that installs it
adds the signature.

`packages/ios/test.sh` checks event parsing, decoding, addresses, model search and
Markdown on the Mac. It does not run the app.

## Test app

To try a change on a phone before it is merged, build it as a separate app:

```bash
packages/ios/build-test.sh [checkout] [version]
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

Without a separate `PA_AGENT_HOME` the test server would use your real chats. The phone
needs an `https://` address for that port, set up like the [released one](#connect).

## Connect

Set up [private access through Tailscale](../agent/README.md#private-access-through-tailscale),
connect Tailscale on the phone, then enter the `https://` address, with its port,
on first launch. Settings (the gear above the chat list) changes or rechecks it.
The address stays on the device. iOS refuses plain `http://` addresses here.

## Behavior to know

- The server stops a turn when its stream closes, and iOS suspends an app soon
  after it leaves the screen. While a reply streams, the app keeps the screen on
  and asks iOS for a short grace period, but a long turn needs the app open.
- After a lost connection the app reads the chat back and shows what the server
  saved, usually `Interrupted`. It never sends a message again by itself.
- Swipe a chat left in the list and tap Delete. There is no confirmation: the chat
  leaves the list at once, and the server moves its files to its `trash` folder on
  the Mac. The app cannot restore it yet. If the server refuses, for example while
  the chat is replying, or does not confirm, the chat comes back with the reason.
- The backend is fixed per chat. Model and effort changes apply to the next message.
- A chat saved on a model that is no longer offered keeps working, and its effort can
  change while the backend still lists it. Switching to another model asks first,
  because there is no way back.

## Layout

- `Sources/API.swift`: requests, event stream parsing and error wording
- `Sources/Markdown.swift`: a reply as blocks, from Foundation's Markdown parser
- `Sources/Model.swift`: app and chat state, sending and reading back
- the other sources: screens
- `Info.plist`, `Assets.xcassets`: bundle settings and icon
- `build-test.sh`, `test-icon.png`: the separate test app
