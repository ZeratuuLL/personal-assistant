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

The same frontend serves ordinary native CLI delegation and app-owned API
runtimes. Follow [Product design and scope](../../docs/product.md) for their
required boundaries and the unimplemented future local-model direction.
Existing browser controls continue selecting a chat's model and
effort; per-turn backend changes use the agent's settings API. This package does
not add a backend-switching control to an existing chat.

History reconstruction and backend-specific continuation failures belong to the
server; the browser does not rebuild or replay a refused handoff. See the
[native runtime boundaries](../agent/README.md#native-runtime-boundaries). Saved
history is the app-visible copy; native continuation uses the saved vendor
session. Cross-backend reconstruction separately requires sufficient history
and effect evidence. Validated app-public sources from completed Claude or Codex
turns can supply history to an API runtime, while unsupported handoffs remain
explicit failures. This does not establish complete vendor transcript coverage.

## Run

From the repository root:

```bash
bin/agent serve
```

Open <http://127.0.0.1:8377/>. The UI needs no separate frontend server or build
step. See the [local setup guide](../agent/README.md) for backend login, saved
sessions and private phone access. Both packages use the existing checkout-based
execution model.

## Live task progress

The page follows the running turn's event stream. Task progress, sign-in
readiness and completion arrive without an extra assistant turn or periodic
conversation reads. A lost connection or reload before settlement stops the turn.
The page shows `Interrupted`; it does not rejoin, replay or repeat the task.
An outstanding write remains uncertain.

A tool's human-login sentence appears above the running indicator. It is
display-only: the person completes sign-in in the provider's browser page, and
the backend verifies and resumes the existing request. No finished button or
acknowledgement is required. Login timeouts are returned explicitly, with no
automatic retry.

The [agent integration guide](../agent/README.md#runtime-task-integration-developers)
owns event routes, private storage, tool registration and runtime settings.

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
