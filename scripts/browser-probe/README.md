# Ordinary Chrome diagnostic

Development experiment G1-B; this is not a flight-search source or login tool.

From this worktree, run `node scripts/browser-probe/start.mjs delta PROFILE`.
The agent runs the command and keeps its process alive. It prints the extension
folder and a plain-text instruction file. Generated files are private temporary
files; do not print or share config.mjs, which contains the local collector token.

The user selects the intended ordinary Chrome profile, opens chrome://extensions,
enables Developer mode, chooses Load unpacked, and selects the printed extension
folder. This one-time Chrome action starts two fixed Delta GETs in the background.
No tabs open. The source/profile arguments label the experiment; they do not bind
this ordinary Chrome session to a harness browser profile or verify its account.

The tool returns the document and page-data HTTP status, response type, redirect
flag and duration, followed by Authentication not established. No response body,
headers, passwords, cookie values or browser storage are read. A successful HTTP
response is not a login result. An opaque redirect is inconclusive. There is no
retry or arbitrary command interface. Chrome only grants Delta and loopback host
access; no tab, cookie, storage or scripting permission is requested.

The collector accepts one valid result and closes. Installation waiting expires
after 30 minutes; interrupting the process cancels and closes its listener. Remove
the diagnostic extension after the experiment. If its badge reads ERR and no
result reaches the agent, report the collector delivery failure; do not infer
anything about airline access. Generated artifacts remain in the printed temporary
directory for review and can be deleted after removing the extension.

Fixture verification: `node --test scripts/browser-probe/test.mjs`.
Live ordinary-Chrome acceptance requires the user's installation action; synthetic
collector/request fixtures cannot establish provider access or authentication.
