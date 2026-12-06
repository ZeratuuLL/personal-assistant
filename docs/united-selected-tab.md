# United selected-tab connection (development)

Audience: developers maintaining the experimental selected-tab compatibility path.
This is not a personal-assistant task interface.

Use this when investigating United in the user's regular Chrome browser. It is a
direct United connection, not a Google Flights source. The current prototype
supports page inspection and opening United's login/search UI; flight extraction
is still under development.

Run these operator commands with native development tools from the worktree root:

```bash
npm run flight -- browser start --source united --profile NAME
npm run flight -- browser status --source united --profile NAME
npm run flight -- browser inspect --source united --profile NAME
npm run flight -- browser login --source united --profile NAME
npm run flight -- browser open --source united --profile NAME
```

Keep the start process alive and retain its session ID. It generates an unpacked
extension under the selected profile's private .bridge/extension directory.
The user loads this folder once at chrome://extensions (Developer mode, Load
unpacked), then clicks Personal Assistant — United on the United tab they want
to connect. The badge changes to ON. The user chooses the account in that tab;
the alias routes requests to it, and is not proof of account identity or validity.

Do not ask the user to run terminal commands. The browser requires the user's
extension-installation action; the agent can open the extension page and reveal
the generated folder. After the user confirms, run status and inspect to verify
the actual connection. Opening the page or generating files is not connection
success. Never infer authentication merely from an ON badge.

Only the clicked United tab is accessible through activeTab and scripting.
The bridge accepts a local per-profile secret, listens on loopback, and sends
fixed operations, not arbitrary JavaScript. No cookies, password values, account
text, screenshots, or unrelated tabs are returned. Login credentials stay in
the user's normal browser; they are not copied to this repository. The generated
config contains a local bridge secret, so preserve its private permissions and
never commit or print it.

The start process holds the harness profile lock; stop it before opening that
same alias through the standalone browser adapter. Browser profile data is
preserved on stop. If the tab closes or navigates away from United, reconnect
with the extension button. If the server restarts, click the button again; its
saved local port and token remain stable.

Validation covers the localhost handshake, source/origin restrictions, disconnects,
safe page-summary schema, and page functions against intercepted browser fixtures.
A real installed-extension workflow and live flight search remain to be verified.
