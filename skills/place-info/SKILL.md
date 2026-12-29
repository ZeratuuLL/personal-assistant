---
name: place-info
description: Retrieve Google Maps opening hours, aggregate ratings, attributed reviews, and website links for a precisely identified place, and find places such as cafes or pharmacies near the user or near a given point.
---

# Place information

Use the registered `map` tool: `operation: "place"` for facts about one place,
`operation: "nearby"` to find places around a point. Do not scrape Google Maps.
The backend owns provider access and credentials.

## Facts about one place

Choose exactly one location input:

- `place_id`: a known bare Google place ID.
- `query`: a qualified named place such as `Space Needle, Seattle, WA`.

Set `include` to only the requested facts: `hours`, `rating`, `reviews`, or
`website`. These fields can trigger higher Places billing tiers. Never add reviews
speculatively.

```json
{"operation":"place","query":"Space Needle, Seattle, WA","include":["hours","rating"]}
```

If multiple/coarse candidates are returned, ask the user to choose one and repeat
with its place ID. Never choose silently. Missing hours do not mean closed; missing
ratings or reviews do not mean zero. Reviews are at most five provider-selected
items ordered by relevance, never a complete archive.

When presenting reviews, do not reproduce review text in chat until the active
consumer can show the returned author avatar, name, profile link, individual review
link, applicable visit date, Google Maps attribution, and ordering notice. Provide
the place's Google Maps link instead. Do not cache place content or fetch returned
links. Place IDs may be retained subject to Google's policies.

## Places near a point

`nearby` takes `near_coordinates` (`latitude,longitude`) and `search`, a few words
for what to find. Do not put a place name in `search`; it can move the search away
from the point. Each call is one billed search, so do not repeat it with small
variations.

```json
{"operation":"nearby","near_coordinates":"47.6205,-122.3493","search":"coffee"}
```

For "near me" or "here", call the `location` tool first and pass its `coordinates`
as `near_coordinates`. Use only an answer given for the current message; call it
again for a later message, because the person may have moved or changed device. If
it has no location, say why and ask for a place; do not use an earlier answer.

The result has up to five of Google's best matches, nearest first. Say "among the
results" rather than "the closest": a closer place can be missing. Distances are
straight lines, not walking distances, and a match can lie well outside the area.
An empty list means Google returned no match, not that none exists. Hours and
ratings are not included: get them with `place` and the chosen `place_id`, only
when asked for or needed to answer. For travel time, use the place ID as the
destination of a route. Give each place's Google Maps link and any additional
attribution.

## Access

Relay setup and access failures as returned. Do not enroll credentials, request an
API key, inspect local state or initiate a separate authentication call.
