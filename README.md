# Personal Assistant

A personal assistant harness layer for Codex and Claude Code. Skills describe
capabilities, and supporting tools do the work. This README contains development
guidelines and principles; read it when changing the repository, not during
ordinary user assistance.

## Structure and skill discovery

- `skills/<skill-name>/SKILL.md`: canonical capability instructions.
- `packages/`: supporting tools and integrations, when needed.
- `.data/`: private local runtime state, excluded from Git.
- `AGENTS.md` and `CLAUDE.md`: minimal orientation and a conditional pointer here.

Both agents discover the shared skills through repository-managed relative links:

```text
.agents/skills -> ../skills
.claude/skills -> ../skills
```

Maintain skills in `skills/`; do not duplicate them in agent-specific directories.
Each worktree resolves these links to its own skills. Keep capability-specific
instructions in the relevant skill rather than expanding the root agent files.
`skills/.gitkeep` preserves the directory while main has no capability skills.

## Tooling and environments

Use `uv` for Python environments and dependencies:

```bash
uv sync
uv run python path/to/script.py
uv add package-name
uv add --dev development-package
```

Do not invoke system `python` or `python3` directly for repository helpers.
Commit `pyproject.toml`, `uv.lock`, and `.python-version`; ignore `.venv/`.
The current Python version selection is 3.12.

Choose the implementation language that fits the integration. TypeScript tools
can expose npm scripts; reusable logic should remain callable independently of
the CLI. Keep dependency manifests and lockfiles with the relevant tooling.

Keep integrations independent of the agent harness: shared tools must read private
settings and saved authentication from ignored repo-local storage such as
`.data/<integration>/`, without depending on agent-global configuration. Tools
should detect missing or expired setup, run or guide setup when needed, and reuse
valid authorization. A fresh clone connects the user's own account and workspace;
personal settings and credentials must never be committed.

## Browser automation and saved sessions

Prefer headless, nonvisual browser automation when practical. Use semantic page
controls and structured responses rather than screenshots or coordinate clicks.
The tooling layer should handle page noise, parsing, and cleanup, returning short,
readable plain-text results and useful operational errors to the calling agent.

For services requiring login, prefer a dedicated local browser profile. Let the
user sign in manually and complete MFA or other verification in a visible browser,
then reuse the saved session headlessly. Saved sessions primarily consist of cookies
and browser storage; the harness generally does not need to collect passwords.
Ask for manual sign-in again when the service requires it. Never bypass challenges.

Keep browser profiles separate by source and local identity. Select both explicitly
when the tool supports multiple sources or identities. Check session validity at
operation time rather than relying on a stored healthy/unhealthy flag.

Treat saved browser state as credentials: keep it under ignored local storage,
preserve browser security and OS credential protection, and never commit or share
it. Do not copy authenticated profiles between machines. Protect private repo-local
files with owner-only permissions and use OS credential protection where needed.

## Tool boundaries, caching, and errors

Separate source adapters from shared validation, local filtering, caching, and
rendering so new integrations do not require duplicating the whole tool. List
supported sources in the relevant skill; do not silently choose a default source.

Cache normalized results before local filtering when useful. Preserve source,
identity, query, capture time, and coverage so narrower requests can reuse results
without implying broader coverage. Provide forced refresh, disclose cached data,
and avoid silently falling back to stale results after a failed refresh.

On failure, return a concise operation/source/profile message and a temporary
log path when available. Keep stable error codes and useful operation steps in
private diagnostic logs. Exclude passwords, tokens, cookies, raw browser state,
and unfiltered exceptions that may contain sensitive data. If logging fails,
report that accurately while preserving the original failure status.

## Development workflow

Keep shared harness conventions on main and develop capabilities in separate
branches and worktrees. Keep local sessions, caches, dependencies, and build output
out of commits. Use focused tests for meaningful behavior, type checks where
applicable, and explicit opt-in tests for live services or authenticated accounts.

## Flight search

The flight harness and shared skill are in `packages/flight-harness/` and
`skills/flight-search/`. Alaska is the only implemented source. Specify the
source and profile explicitly; there is no default source.

```bash
npm ci
npm run flight -- sources
npm run flight -- profile add --source alaska --profile personal
npm run flight -- auth login --source alaska --profile personal
npm run flight -- search --source alaska --profile personal \
  --origin SEA --destination SFO --depart 2026-10-15 --return 2026-10-20 \
  --stops '=0' --cabin '>=Main' --limit 10
```

Login runs in the user's interactive terminal. Complete sign-in in the dedicated
browser, keep it open, then press Enter in the terminal. Later live requests reuse
the saved profile headlessly. Browser data remains local and Git-ignored.

Local filters support minute-inclusive and overnight time windows, stops, fare
product comparisons, price limits, duration, connections, airlines, sorting, and
result limits. Unfiltered results are cached for one week; `--refresh` forces a
live request. Failed operations return a short message and a private temporary
diagnostic-log path without raw browser or credential data.

The adapter returns initial outbound candidates. Add `--outbound-flight AS725`
and `--outbound-fare Main` to load actual return choices for that selected outbound.
This stops before selecting a return or adding to cart; it does not enumerate every
outbound/fare combination or verify checkout prices. Currency is not yet
verified; currency-specific price filters exclude these amounts. Points and
other passenger combinations need further live acceptance testing.

Validate with `npm test`, `npm run check`, and `npm run build`. The opt-in
`FLIGHT_BROWSER_TEST=1 npm test` checks browser persistence against intercepted
test pages without accessing a live account. See `PLAN.md` for remaining work.
