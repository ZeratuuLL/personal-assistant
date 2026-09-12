# Shared session-isolation fixture (E1)

Dependency-free. **Both** the Firefox-containers track and the Electron-partitions
track run this VERBATIM so results are directly comparable. Built-ins only; no
`npm install`, no external deps. All output finite plain text; no secrets, no real
accounts, no screenshots.

## Run

```
node server.mjs [port]      # prints  FIXTURE_PORT=<n>  on stdout (ephemeral if 0/absent)
node ws-selftest.mjs <n>    # optional: guards the /echo frame codec (expects WS_ROUNDTRIP=pass)
```

## What it exercises (the surfaces a real airline session uses)

One origin `http://127.0.0.1:<port>`. An opaque per-context **marker** (e.g. `A`/`B`)
is written into, then read back from:

| surface        | how set                              | field name       |
|----------------|--------------------------------------|------------------|
| cookie (persist) | server `Set-Cookie … Max-Age=86400`| `cookiePersist`  |
| cookie (session) | server `Set-Cookie` (no Max-Age)   | `cookieSession`  |
| localStorage   | page JS                              | `localStorage`   |
| IndexedDB      | page JS (`iso` db, `kv` store)       | `indexedDB`      |
| Cache Storage  | page JS (`caches.open('iso')`)       | `cacheStorage`   |
| SW registration| page JS `serviceWorker.register`     | `swRegistered`   |

`localhost`/`127.0.0.1` is a secure context, so SW + Cache Storage are available
without TLS. Values are the marker string, `none`, `unavailable`, or `error:*`.

## Endpoints

- `GET /app?op=set&marker=M` — writes all state, self-reports.
- `GET /app?op=check` — reads all state, self-reports. Optional `&phase=<label>`.
- `POST /report` — the page posts its JSON result (server collects, capped).
- `GET /results` — finite plain-text dump of collected results.
- `GET /reset` — clears server-side collection.
- `WS /echo` — text-frame echo; proves the "extension connects out to
  `ws://127.0.0.1`" transport model works inside the runtime under test.

The page publishes its result three ways so any driver reads it uniformly:
`window.__ISO_RESULT` (object), `<pre id="result">` textContent (JSON), and
`document.title` becomes `iso:done` when finished.

## Result schema (each driver emits these lines)

```
container=<A|B> op=<set|check> phase=<label> cookiePersist=<v> cookieSession=<v> \
  localStorage=<v> indexedDB=<v> cacheStorage=<v> swRegistered=<v> [error=<name>]
```

## Canonical A/B/A + restart protocol (marker A written only in container A)

| phase        | context       | action                    | expected (per surface)                                   |
|--------------|---------------|---------------------------|----------------------------------------------------------|
| `write`      | A             | `/app?op=set&marker=A`    | all = `A` (readback); `swRegistered=yes` if SW supported  |
| `readSame`   | A (same run)  | `/app?op=check`           | all = `A`                                                 |
| `readOther`  | B             | `/app?op=check`           | **all = `none`** (isolation)                              |
| `readRestart`| A (after full browser restart) | `/app?op=check` | persistent surfaces = `A`; `cookieSession=none` (session cookie cleared on full restart unless the runtime restores sessions) |

Isolation is proven by `readOther=none` across every surface. Persistence is proven
by `readRestart` retaining the persistent surfaces. Report the session-cookie result
honestly: `cookieSession=none` after restart is expected, not a failure.

## Driver responsibilities (track-specific, not in this fixture)

- Firefox: create two `contextualIdentities`, open `/app` in `tabs.create({cookieStoreId, active:false})`, run a content/`scripting` read of `window.__ISO_RESULT`.
- Electron: two `session.fromPartition('persist:A'|'persist:B')` `BrowserWindow`s (`show:false`), `webContents.executeJavaScript('window.__ISO_RESULT')`.
- Each driver stamps `container` + `phase`, compares to the matrix, prints pass/fail. Keep private runtime dirs out of Git.

## Notes / honesty (per E1 corrections)

- A **missing results grid on an airline page is NOT proof of bot detection.** Classify the actual signal: transport error, HTTP status/challenge page, CAPTCHA/interstitial, form/JS-gate, or slow load. Report which.
- Use each runtime's **truthful default User-Agent**. No Chrome-spoofed UA, no stealth flags.
- Fresh contexts do **not** by themselves force a human login — in production, Keychain automation runs first; human/MFA only if the site requires it. These synthetic A/B tests prove **isolation only**; account-switch acceptance stays **unverified** (no second real airline account exists).
