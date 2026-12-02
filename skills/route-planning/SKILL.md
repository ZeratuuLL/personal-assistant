---
name: route-planning
description: Compare driving and public transit routes, straight-line and route distances, traffic travel time, arrival estimates, deadline feasibility, and a recommended departure for an arrive-by time. Use for ground travel planning between known places, including rail-only requests. Not for flights, bookings, live navigation or scheduling agent wakeups.
---

Every command below is the complete line to run from the repository root. It
starts with `bin/run_cli`; run it as written, with your own values, and never
run the part after `bin/run_cli` by itself. When a JSON document follows a
command, it is that command's input: in a shell, pass it on standard input
with a here-document. `bin/run_cli --list` shows the supported commands and
parameters. [The guide](../../packages/run_cli/README.md#assistant-use)
explains results, long-running jobs and diagnostics.
Read returned results directly; keep private output out of temporary files and
checkouts.

The `bin/route-plan plan` command handles Google API calls, place resolution,
traffic options, timing, retries, and partial results. Do not scrape a maps website or reproduce the
routing calculations yourself. Read [the tool guide](../../docs/route-planning.md)
for JSON inputs, setup and less common options. For structured inputs, use
`bin/run_cli bin/route-plan plan --request-file - --json` with the JSON document
on standard input; do not create a request file.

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
bin/run_cli bin/route-plan plan --origin-query 'Space Needle, Seattle, WA' --destination-query 'Seattle-Tacoma International Airport, SeaTac, WA' --mode drive --mode transit --depart-at '2026-10-05T08:00:00-07:00' --arrival-deadline '2026-10-05T09:15:00-07:00' --buffer-minutes 10 --time-zone America/Los_Angeles

bin/run_cli bin/route-plan plan --origin '400 Broad St, Seattle, WA 98109' --destination '17801 International Blvd, SeaTac, WA 98158' --mode drive --arrive-by '2026-10-05T09:00:00-07:00' --buffer-minutes 15 --time-zone America/Los_Angeles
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

State each mode's departure exactly as the result gives it. Do not move it
earlier, round it or add a margin of your own: a time that is not in the
result is not the tool's recommendation. If the timing is tight, say so and
state the buffer in that result. To recommend an earlier departure, run the
command again with a buffer (`--buffer-minutes N`, or `buffer_minutes` in a
JSON request) and report that result together with its buffer.

Keep every time and duration at the precision the result gives, each time you
state it, including in a closing recommendation: `08:14:38` does not become
`8:14`. `Walking N min` is the walking in the whole route. Do not attach it to
one part, such as the walk to the first stop. Walking by part
(`access_walk_seconds`, `transfer_walk_seconds`, `egress_walk_seconds`) is only
in the `--json` result. Say that something is left out of the plan only where
the result says so.

For each mode, the `Depart: …; estimated arrival: …` line is the whole route,
from the resolved origin to the resolved destination. For transit it includes
the walk to the first stop and from the last one. Each indented transit line is
one vehicle, from its departure stop to its arrival stop. Name every time by
the line it comes from: the route's arrival is the arrival at the destination,
and a vehicle's arrival is the arrival at that stop. Do not describe one as the
other.

For `setup_required`, guide the user to the tool guide and the hidden interactive
`bin/route-plan auth enroll` prompt. Never request the key in chat, a command
argument, an environment variable or a file. After setup, repeat the same ordinary
route command. Keychain permission failure is separate from missing enrollment;
use normal execution approvals without resetting credentials. Review links open
Maps for human inspection but do not preserve the selected planning time. This
tool does not create reminders or select when an agent runs.
