# Set up a device

Start here on a new Mac. Repository setup installs the tools; each service's
connection and credentials belong to this device.

## The Personal Assistant extension

Airline and hotel chain searches read their pages through one Chrome extension,
**Personal Assistant Joint** (the Personal Assistant extension). A second one, the
[password extension](#add-the-password-extension), can take over entering saved
passwords; searches work without it. `npm run setup` builds it into
`dist/joint-browser-extension`; building installs nothing. Install it once per Mac
as [Install the Personal Assistant extension](#install-the-personal-assistant-extension)
describes. Signed recovery and first association are separate steps
([hotel guide](../packages/hotel-harness/README.md)). The installation is recorded
on this Mac in `browser-bridge-joint/`.

The tool server (`bin/pa-tools`, which Claude Code and Codex register without flags)
and `bin/agent serve` read that record when they start; restart them after
installing. The direct command-line utilities (`npm run hotel`, `npm run flight`)
use the same recorded installation. Task arguments cannot select an installation.

Without a record, the servers still start, and every call that needs no browser
runs as usual (metadata, Expedia and the other services). A browser call refuses
and points to this guide until the extension is set up. A record that is
incomplete or unreadable, or an installation that changed, refuses browser calls
the same way until it is finished or repaired. No other extension can read
the pages instead.

The older flight and hotel extensions have been removed from this repository and
are no longer used. Nothing uninstalls their Chrome entries or deletes their saved
data; see [saved device state](device-local-state.md).

For an already completed joint installation, use the
[joint upgrade command](../packages/hotel-harness/README.md#update-the-joint-installation).
It automatically reloads the same extension ID and verifies the authenticated
target build before completing. A partial update remains unavailable to tasks until
the same command is repeated or
[turned back](../packages/hotel-harness/README.md#go-back-or-recover-an-unfinished-update).
This command does not deploy the shared signed helper or copy an existing
installation's state.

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

## Install the Personal Assistant extension

Airline and hotel chain sources need this once per Mac. Run the steps in this
order from the repository root: the extension's install checks the signed worker
that credentials setup installs, so it cannot run first.

1. Install Keychain support and the signed worker:

   ```bash
   npm run setup:credentials
   ```

   This does everything `npm run setup` does, including building the extension
   into `dist/joint-browser-extension`. It then installs the Keychain helper and
   its signed worker, `PersonalAssistantWorker.app`, in
   `~/Library/Application Support/Personal Assistant/`. The first run may ask for
   macOS approval for "Personal Assistant Local Code Signing"; enter your Mac
   password only in the macOS dialog. To see the build digest, the `--build`
   value below, run `npm run build:browser-extension`. It rebuilds the same
   release from the same source and prints
   `Personal Assistant extension built (build DIGEST).`. Setup writes the same
   line to the log named by its final `Setup log:` line.

2. Get the worker's pin, the SHA-256 of its `entry.js`. The first field of the
   output is the `--worker-sha256` value:

   ```bash
   WORKER="$HOME/Library/Application Support/Personal Assistant/PersonalAssistantWorker.app"
   shasum -a 256 "$WORKER/Contents/Resources/worker/entry.js"
   ```

3. Install the extension for one profile name. `--root` must be the fixed
   profiles root shown here. The Hilton, IHG and Marriott profiles with that name
   share the installation.

   ```bash
   npm run hotel-connector -- install \
     --root "$HOME/Library/Application Support/Personal Assistant/browser-profiles" \
     --profile PROFILE --build BUILD \
     --worker "$WORKER" --worker-sha256 WORKER_SHA256 \
     --release-dir "$PWD/dist/joint-browser-extension"
   ```

   The command asks you to load the extension folder in Chrome once and press
   Enter. It then opens a page in Chrome to pair with the worker and verifies the
   loaded build. `npm run hotel-connector -- --help` lists every option.

If the install stops with `worker-invalid`, check that step 1 finished. On a new
Mac this usually means credentials setup has not run, so there is no installed
worker or Keychain helper to check against. After any later
`npm run setup:credentials`, repeat step 2: a reinstalled worker can have a
different pin.

To update a completed installation, use the
[joint upgrade command](../packages/hotel-harness/README.md#update-the-joint-installation)
instead; it takes no worker options.

## Add the password extension

Optional, once per Mac, for saved airline and hotel passwords. The
[password extension guide](../packages/password-extension/README.md) says what it is,
what each command does and what to do when it does not answer. Until a site is
switched on in step 4, every sign-in works as before.

1. Update the Personal Assistant extension to 1.0.5 or later with the
   [joint upgrade command](../packages/hotel-harness/README.md#update-the-joint-installation).
   Restart the tool server and `bin/agent serve`, so that they run the current code.

2. Update the signed worker. If `bin/password-extension status` already says
   `Signed worker supports it: yes`, go on with step 3; there is then no saved worker
   and nothing to put back.

   Let running searches finish and start none until this step is done. Stop at the
   first check that fails.

   1. The installer keeps no copy of the worker it replaces. Save one, complete with
      its bundled Node:

      ```bash
      WORKER="$HOME/Library/Application Support/Personal Assistant/PersonalAssistantWorker.app"
      SAVED="$HOME/Library/Application Support/Personal Assistant/PersonalAssistantWorker.saved.app"
      [ ! -e "$SAVED" ] && ditto "$WORKER" "$SAVED" && diff -r "$WORKER" "$SAVED" &&
        codesign --verify --strict --deep "$SAVED" && echo saved
      ```

      Go on only when it prints `saved`. It also stops when there is a saved copy already.

   2. Install the new worker with `npm run setup:credentials`. With the Keychain helper
      already installed it replaces only the worker. Then check it:

      ```bash
      codesign --verify --strict --deep "$WORKER" && bin/password-extension status
      ```

      Go on only when it says `Signed worker supports it: yes`.

   3. Try the way back once, before anything depends on it: put the saved worker back
      as below, check that `status` says `Signed worker supports it: no`, then repeat
      the install and its check.

   If macOS asks for an approval, pause and find out what asks for what. The only one
   to give is signing with "Personal Assistant Local Code Signing". A request to read a
   saved login is not expected here or in any later step: do not approve it, and do not
   go on until its cause is known.

   **Way back**, only with the copy saved above: switch every site off, let running
   searches finish, and put the saved worker back. The copy is checked before the
   working one is removed:

   ```bash
   WORKER="$HOME/Library/Application Support/Personal Assistant/PersonalAssistantWorker.app"
   SAVED="$HOME/Library/Application Support/Personal Assistant/PersonalAssistantWorker.saved.app"
   codesign --verify --strict --deep "$SAVED" && rm -rf "$WORKER" &&
     ditto "$SAVED" "$WORKER" && diff -r "$SAVED" "$WORKER" &&
     codesign --verify --strict --deep "$WORKER" && echo restored
   ```

   It is back only when this prints `restored`. Otherwise the saved copy is still
   there: find the cause and run it again. Keep the copy until the sites you want are
   on and have signed in.

3. Load the extension and pair it:

   ```bash
   bin/password-extension install
   bin/password-extension pair
   ```

   The first command names a folder. In `chrome://extensions`, turn on **Developer
   mode** and leave it on, choose **Load unpacked** and select that folder. In the
   file window, Command-Shift-G accepts the folder's path. `pair` waits for this and
   needs nothing else in Chrome.

   **Way back:** switch every site off, then remove **Personal Assistant Passwords**
   in `chrome://extensions`.

4. Switch the sites on, one at a time, Hilton and Alaska first, and let each sign in
   once before the next. Search a site that is on only from code that has the password
   extension: an older checkout does not know the switch and would still use the other
   way. It stays usable for sites that are off.

   ```bash
   bin/password-extension on hilton
   ```

   **Way back:** `bin/password-extension off hilton`. The next sign-in runs as before.

A later update of the Personal Assistant extension needs none of these steps.

## Connect the services you use

Follow the service guide for initial enrollment and the intended account or
workspace. Credentials stay in the service's secure prompt or device storage.

| Service | Initial connection | Guide |
| --- | --- | --- |
| Maps routes and place information | Google Maps API key | [Maps setup](route-planning.md#setup) |
| Gmail and Google Calendar | Google client configuration and account consent | [Google profiles](google-workspace.md#profile-setup-and-migration) |
| Notion | Account consent and workspace selection | [Notion connection](notion.md#connect-an-account-and-its-workspaces) |
| Slack | Approved Slack app and workspace consent | [Slack setup](slack.md#setup) |
| Airline flight sources | Native credential support, shared Chrome extension and selected airline/profile | [Flight setup](flight-accounts.md) |
| Hotel chain sources | Native credential support, shared Chrome extension and selected provider/profile | [Hotel setup](../packages/hotel-harness/README.md#owner-credential-setup) |
| Expedia hotel and flight searches | Shared profile and private contact setup; a Google connection for the contact's email, from which a search reads its verification code | [Expedia setup](flight-accounts.md#expedia-profiles) |
| Weather | No key or sign-in | [Weather](../packages/weather/README.md) |

Airlines and hotel chains are read through one [Personal Assistant extension](#the-personal-assistant-extension).
Expedia connects directly.
Airline and hotel searches add inactive tabs to an existing ordinary,
non-incognito Chrome window. When
no ordinary window exists, the extension creates one, except for hidden reads (below).
A sign-in that needs the
person brings its tab forward and waits two minutes for the sign-in. If the person
closes the tab or the time runs out, the search continues without signing in and
says so in its result. IHG and Marriott read in
[hidden tabs](../packages/hotel-harness/README.md#hidden-reading): Chrome shows a
"started debugging this browser" bar meanwhile, and pressing Cancel on it stops the
pages open at that moment from drawing. The search goes on, and parts of its result
may be marked not read. They need an ordinary window to be open. Owned provider tabs
close when proof and the original request no longer need them; existing user tabs stay open.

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
