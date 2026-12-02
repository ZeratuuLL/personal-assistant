---
name: place-info
description: Retrieve Google Maps opening hours, aggregate ratings, attributed reviews, and website links for a precisely identified place.
---

Send the command inputs below to
[`run_cli`](../../packages/run_cli/README.md#assistant-use). On Codex or Claude
Code without a native `run_cli` tool, prefix each shown command with `bin/run_cli`
from the repository root. Use `bin/run_cli --describe` for the tool contract and
`bin/run_cli --list` for supported commands and parameters. The guide covers
JSON payloads, jobs, and diagnostics.

Use `bin/place-info get`; do not scrape Google Maps. This command shares the API key
enrolled by `bin/route-plan auth enroll`. Read [the integration guide](../../docs/place-info.md)
for setup, JSON fields, billing tiers, and attribution requirements.

Choose exactly one location input:

- `--place-id`: a known bare Google place ID.
- `--query`: a qualified named place such as `Space Needle, Seattle, WA`.

Select only information the user requested by repeating `--include` with `hours`,
`rating`, `reviews`, or `website`. These fields can trigger higher Places billing
tiers. Never add reviews speculatively. Review retrieval requires `--json` because
the terminal cannot render the author-avatar attribution required by current policy.

```text
bin/place-info get --query 'Space Needle, Seattle, WA' --include hours --include rating --json
bin/place-info get --place-id 'PLACE_ID' --include reviews --json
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

For `setup_required`, direct the user to the hidden interactive
`bin/route-plan auth enroll` prompt. Never request or transmit the API key in chat,
arguments, environment variables, or files.
