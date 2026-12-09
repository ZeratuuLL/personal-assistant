---
name: place-info
description: Retrieve Google Maps opening hours, aggregate ratings, attributed reviews, and website links for a precisely identified place.
---

# Place information

Use the registered `map` tool with `operation: "place"`; do not scrape Google
Maps. The backend owns provider access and credentials.

Choose exactly one location input:

- `place_id`: a known bare Google place ID.
- `query`: a qualified named place such as `Space Needle, Seattle, WA`.

Set `include` to only the requested facts: `hours`, `rating`, `reviews`, or
`website`. These fields can trigger higher Places billing tiers. Never add reviews
speculatively.

`include` is a list of those strings and is required. Optional `language_code`
is a language code such as `en` or `fr`. Use only these fields, `operation`, and
the one selected location input for this operation.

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

Relay setup and access failures as returned. Do not enroll credentials, request an
API key, inspect local state or initiate a separate authentication call.
