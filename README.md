# Personal Assistant

A personal assistant for Codex and Claude Code, with a website and an iPhone app
for chatting with it. It runs on your own Mac: your sign-ins, chats and saved
data stay there, and your other devices connect to it.

- [Set up a device](docs/setup.md)
- [Capabilities](docs/capabilities.md)
- [Development practices](docs/development/workflow.md)

## Ways to use it

| | What it is | Guide |
| --- | --- | --- |
| Codex or Claude Code | The skills load in your usual coding agent | [Set up a device](docs/setup.md) |
| Website | Chats in a browser, on the Mac or another device | [Browser app](packages/app/README.md) |
| iPhone app | A native app for iPhone and iPad, iOS 17.4 or later | [iPhone app](packages/ios/README.md) |

The website and the iPhone app talk to the same
[agent server](packages/agent/README.md) on the Mac and show the same chats.
Outside the Mac, both reach it privately through
[Tailscale](packages/agent/README.md#private-access-through-tailscale). The Mac
must be awake with the server running.

## Install and update the iPhone app

The app is not in the App Store. [Sidelight](https://github.com/second-light/Sidelight),
a free Mac app from another developer, signs it with your own Apple account and
installs it. A free Apple account is enough, but Apple then lets the app open for
only 7 days at a time, so Sidelight renews it in the background.

1. Set up [private access through Tailscale](packages/agent/README.md#private-access-through-tailscale)
   and connect Tailscale on the iPhone.
2. Install Sidelight on the Mac and connect the iPhone with a cable.
3. In Sidelight, choose **Paste a link** and paste
   `https://github.com/ZeratuuLL/personal-assistant`. Keep **Auto Refresh** and
   **Updates from GitHub** on, then choose **Install**. Sidelight asks you to sign
   in to an Apple account; a separate one keeps your main account out of it.
4. On the iPhone, turn on Developer Mode (Settings → Privacy & Security) and trust
   the account (Settings → General → VPN & Device Management).
5. In Sidelight's Settings, turn on **Refresh from anywhere** and follow its steps.
   After that the cable is no longer needed.
6. Open the app and enter your Mac's `https://` Tailscale address, with its port.

New versions are published on the
[Releases page](https://github.com/ZeratuuLL/personal-assistant/releases). Sidelight
checks it shortly after it starts and every 6 hours, then installs a new version
over the old one. Renewals and updates need the Mac on with Sidelight running, and
the iPhone plugged in, on the Mac's Wi-Fi, or on any other Wi-Fi with Tailscale on.
Mobile data is enough to use the app, but not to renew or update it.

Sidelight relies on Apple sign-in methods that Apple can change, so a renewal can
fail until Sidelight is updated. The website keeps working either way.
