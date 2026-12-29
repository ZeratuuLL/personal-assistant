---
name: route-planning
description: Compare driving and public transit routes, straight-line and route distances, traffic travel time, arrival estimates, deadline feasibility, and a recommended departure for an arrive-by time. Use for ground travel planning between known places, including rail-only requests. Not for flights, bookings, live navigation or scheduling agent wakeups.
---

# Route planning

Use the registered `map` tool with `operation: "route"`. The backend owns provider calls, place
resolution, traffic, timing, retries and partial results. Do not scrape maps or
reproduce routing calculations yourself.

Resolve the user's relative date and local timezone before calling. Use an ISO
date/time with UTC offset, or supply `time_zone` with an IANA zone. Clarify an
unresolved timezone. A repeated daylight-saving time needs an explicit offset.

Choose a precise endpoint input:
- `origin_address` / `destination_address`: full street addresses.
- `origin_query` / `destination_query`: named places qualified by city/region.
- `origin_place_id` / `destination_place_id`: known Google place IDs.
- `origin_coordinates` / `destination_coordinates`: latitude,longitude.
Use the corresponding input independently for each endpoint. If several candidates
are returned, clarify the endpoint and repeat with its place ID; do not guess.

For "here", "from my location" or an unnamed start that means where the user is now,
call the `location` tool and pass its `coordinates` as `origin_coordinates` (or
`destination_coordinates`), and its `time_zone` when the request names none. Use only
an answer given for the current message; call it again for a later message, because
the person may have moved or changed device. If it has no location, say why and ask
for a place; do not use an earlier answer.

```json
{"operation":"route","origin_query":"Space Needle, Seattle, WA","destination_query":"Seattle-Tacoma International Airport, SeaTac, WA","modes":["drive","transit"],"depart_at":"now","time_zone":"America/Los_Angeles"}
```

Departure defaults to now. `depart_at` and `arrive_by` are exclusive.
`arrival_deadline` evaluates a known departure and cannot accompany `arrive_by`.
`earliest_departure` is supported only for driving with `arrive_by`.
`buffer_minutes` is a number, defaults to zero, and is subtracted from the
deadline. `transit_preference: "rail"` is a preference;
`rail_only: true` strictly checks returned vehicles. Include both entries in
`modes` to compare driving and transit.
A single request may use several Google calls; request counts are returned.

Present resolved endpoints, mode, route and approximate straight-line distances,
departure/arrival, timezone, buffer and deadline result. Retain Google Maps and any
additional attribution. Preserve returned warnings about endpoint precision,
including building centers. Explain initial waiting separately from transit journey
time. Driving arrive-by returns a verified estimate among limited samples, never
a proven latest possible departure. `search_incomplete`, missing timing, coverage
failure and `no_suitable_departure` are not proof that travel is impossible.

State each mode's departure exactly as the result gives it. Do not move it
earlier, round it or add a margin of your own: a time that is not in the
result is not the tool's recommendation. If the timing is tight, say so and
state the buffer in that result. To recommend an earlier departure, run the
tool again with `buffer_minutes` and report that result together with its buffer.

Keep every time and duration at the precision the result gives, each time you
state it, including in a closing recommendation: `08:14:38` does not become
`8:14`. `Walking N min` is the walking in the whole route. Do not attach it to
one part, such as the walk to the first stop. Walking by part
(`access_walk_seconds`, `transfer_walk_seconds`, `egress_walk_seconds`) is only
in the structured result. Say that something is left out of the plan only where
the result says so.

For each mode, the `Depart: …; estimated arrival: …` line is the whole route,
from the resolved origin to the resolved destination. For transit it includes
the walk to the first stop and from the last one. Each indented transit line is
one vehicle, from its departure stop to its arrival stop. Name every time by
the line it comes from: the route's arrival is the arrival at the destination,
and a vehicle's arrival is the arrival at that stop. Do not describe one as the
other.

Relay setup and access failures as returned. Do not enroll credentials, request
an API key, inspect local state or initiate a separate authentication call.
Credential access failure is separate from missing enrollment. Review links open
Maps for human inspection but do not preserve the selected planning time. This
tool does not create reminders or select when an agent runs.
