# Set up a device

Start here on a new Mac. Repository setup installs the tools; each service's
connection and credentials belong to this device.

## Install prerequisites

- [Node.js](https://nodejs.org/en/download), version 22 or later, with npm.
- [uv](https://docs.astral.sh/uv/getting-started/installation/), available in your
  terminal. The repository uses a locked Python 3.12 environment.
- Google Chrome for airline flight sources or IHG, Hilton and Marriott hotels.

On another device, start with a fresh checkout. Install dependencies there instead
of copying an old `.venv` or `node_modules` directory.

## Run setup

From the repository root, run:

```bash
npm run setup
```

This installs dependencies, builds the browser tools, prepares saved Slack state,
and checks Maps access on macOS. If an existing Maps key needs authorization for
this device's runtime, setup requests normal macOS consent and verifies access
again in a fresh process. Choose **Always Allow** when offered; enter your Mac
password only in the macOS dialog.

Setup distinguishes a connection that is ready from one that is not configured or
still needs attention. Follow the printed guidance before using that service.
If no Maps key exists, continue with [Maps](#maps) below. No special setup flag is
needed for the normal device check.

## Connect the services you use

Follow the service guide for initial enrollment and the intended account or
workspace. Credentials stay in the service's secure prompt or device storage.

| Service | Initial connection | Guide |
| --- | --- | --- |
| Maps routes and place information | Google Maps API key | [Maps setup](route-planning.md#setup) |
| Gmail and Google Calendar | Google client configuration and account consent | [Google profiles](google-workspace.md#profile-setup-and-migration) |
| Notion | Account consent and workspace selection | [Notion connection](notion.md#connect-an-account-and-its-workspaces) |
| Slack | Approved Slack app and workspace consent | [Slack setup](slack.md#setup) |
| Airline flight sources | Native credential support, Chrome extension and selected airline/profile | [Flight setup](flight-accounts.md) |
| Hotel chain sources | Native credential support, Hotels extension and selected provider/profile | [Hotel setup](../packages/hotel-harness/README.md#owner-credential-setup) |
| Expedia hotel and flight searches | Shared profile and private contact setup; email verification during a search | [Expedia setup](flight-accounts.md#expedia-profiles) |
| Weather | No key or sign-in | [Weather](../packages/weather/README.md) |

### Maps

If setup reports that Maps is not configured, follow [Maps setup](route-planning.md#setup)
to prepare the Google Cloud project and API key. Then enroll the key in a local
terminal and rerun normal setup:

```bash
bin/route-plan auth enroll
npm run setup
```

Enter the key only at enrollment's hidden prompt. Setup handles any further local
authorization and checks background access. A route or place request subsequently
verifies Google API access and configuration.

## Connect your assistant

`npm run setup` installs/prepares the repository; it does not register vendor
clients. The [app guide](../packages/agent/README.md) covers native login and
[API key enrollment](../packages/agent/README.md#api-key-enrollment). The app
configures its private MCP connection per turn, independently of standalone setup.

For an unconfigured standalone client, connect once from this repository's folder
using its normal vendor command; replace the absolute checkout path:

```bash
claude mcp add --scope local --transport stdio pa -- /absolute/checkout/bin/pa-tools
codex mcp add pa -- /absolute/checkout/bin/pa-tools
```

[Claude local scope](https://code.claude.com/docs/en/mcp#local-scope) is private to
this project; [Codex's default](https://learn.chatgpt.com/docs/extend/mcp) is user
scope, not an equivalent project registration. Leave existing connections,
accounts and settings untouched; do not remove/re-add or migrate them.
This covers coding clients, not the consumer Claude Chat tab. Native tools are
available from startup; see [visibility](../packages/domain_api/README.md#tool-visibility-by-mode).

## Verify and maintain the device

Ask the assistant for weather, then make a read-only request for a service you
connected. Local credential readiness and successful provider access are separate
checks.

Rerun `npm run setup` after replacing Python or moving to another Mac. Device paths
and signing permissions are resolved locally. Keep authenticated browser profiles
on their original device; configure the new device through the service guides.
See [saved device state](device-local-state.md) for storage and recovery details.
