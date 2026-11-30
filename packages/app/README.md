# Personal Assistant browser app

The browser frontend for the local Personal Assistant server. It provides chat
history, model and effort selection, streaming replies and Markdown rendering.
It works on a laptop or a phone through private Tailscale access.

## Package boundary

- `web/` owns the static HTML, CSS, JavaScript and bundled Markdown parser.
- `__init__.py` exposes the module-relative `WEB_DIR` asset location without
  importing agent code.
- `tests/e2e/ui.e2e.mjs` owns browser acceptance checks; other tests here check
  application resources and paths.

[The agent package](../agent/README.md) owns runtime drivers, saved sessions, the
HTTP server and API, the terminal client and synthetic backend fixtures. The
server serves this package's assets, and the browser uses its HTTP API.

## Run

From the repository root:

```bash
bin/agent serve
```

Open <http://127.0.0.1:8377/>. The UI needs no separate frontend server or build
step. See the [local setup guide](../agent/README.md) for backend login, saved
sessions and private phone access. Both packages use the existing checkout-based
execution model.

## Checks

From the repository root:

```bash
uv run --frozen python -m unittest discover -s packages/app/tests
npm run test:app-ui
```

The browser command starts and stops its own synthetic seed server. Its existing
`--manifest` and `--url` options remain available for an already running fixture.
`npm run test:agent-ui` remains an alias for compatibility. Backend API, runtime
and terminal checks remain in the agent package.
