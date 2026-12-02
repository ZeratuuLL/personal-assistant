---
name: route-planning
description: Compare driving and public transit routes, straight-line and route distances, traffic travel time, arrival estimates, deadline feasibility, and a recommended departure for an arrive-by time. Use for ground travel planning between known places, including rail-only requests. Not for flights, bookings, live navigation or scheduling agent wakeups.
---

Send the command inputs below to
[`run_cli`](../../packages/run_cli/README.md#assistant-use). On Codex or Claude
Code without a native `run_cli` tool, prefix each shown command with `bin/run_cli`
from the repository root. Use `bin/run_cli --describe` for the tool contract and
`bin/run_cli --list` for supported commands and parameters. The guide covers
JSON payloads, jobs, and diagnostics.

The `bin/route-plan plan` command handles Google API calls, place resolution,
traffic options, timing, retries, and partial results. Do not scrape a maps website or reproduce the
routing calculations yourself. Read [the tool guide](../../docs/route-planning.md)
for JSON inputs, setup and less common options. For structured inputs, use
`bin/route-plan plan --request-file - --json` with a JSON `payload`; do not create
a request file.

Resolve the user's relative date and local timezone before calling. Use an ISO
date/time with UTC offset, or add `--time-zone` with an IANA zone. Never guess the
host's timezone. A repeated daylight-saving time needs an explicit offset.

Choose a precise endpoint input:
- `--origin` / `--destination`: full street addresses.
- `--origin-query` / `--destination-query`: named places qualified by city/region.
- `--origin-place-id` / `--destination-place-id`: known Google place IDs.
- `--origin-coordinates` / `--destination-coordinates`: latitude,longitude.
Use the corresponding input independently for each endpoint. If several candidates
are returned, clarify the endpoint and repeat with its place ID; do not guess.

Examples (replace future dates with the user's actual date):

```text
bin/route-plan plan --origin-query 'Space Needle, Seattle, WA' --destination-query 'Seattle-Tacoma International Airport, SeaTac, WA' --mode drive --mode transit --depart-at '2026-10-05T08:00:00-07:00' --arrival-deadline '2026-10-05T09:15:00-07:00' --buffer-minutes 10 --time-zone America/Los_Angeles

bin/route-plan plan --origin '400 Broad St, Seattle, WA 98109' --destination '17801 International Blvd, SeaTac, WA 98158' --mode drive --arrive-by '2026-10-05T09:00:00-07:00' --buffer-minutes 15 --time-zone America/Los_Angeles
```

Departure defaults to now. `--depart-at` and `--arrive-by` are exclusive.
`--arrival-deadline` evaluates a known departure. Buffer defaults to zero and is
subtracted from the deadline. `--transit-preference rail` is a preference;
`--rail-only` strictly checks returned vehicles. Repeat `--mode` to compare modes.
Use `--json` when another agent needs structured facts or checked-search samples.
A single request may use several Google calls; request counts are returned.

Present resolved endpoints, mode, route and approximate straight-line distances,
departure/arrival, timezone, buffer and deadline result. Retain Google Maps and any
additional attribution. Explain initial waiting separately from transit journey
time. Driving arrive-by returns a verified estimate among limited samples, never
a proven latest possible departure. `search_incomplete`, missing timing, coverage
failure and `no_suitable_departure` are not proof that travel is impossible.

For `setup_required`, guide the user to the tool guide and the hidden interactive
`bin/route-plan auth enroll` prompt. Never request the key in chat, a command
argument, an environment variable or a file. After setup, repeat the same ordinary
route command. Keychain permission failure is separate from missing enrollment;
use normal execution approvals without resetting credentials. Review links open
Maps for human inspection but do not preserve the selected planning time. This
tool does not create reminders or select when an agent runs.
