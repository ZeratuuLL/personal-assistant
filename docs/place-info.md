# Google place information

Personal assistants use the registered map task tool. The commands below describe
the underlying operator interface and its result contract.

`bin/place-info` retrieves explicitly requested Google Places information for one
precisely resolved establishment. It supports current/regular opening hours,
aggregate rating and rating count, up to five attributed reviews, and the place's
website. It does not scrape Google Maps, search a full review archive, recommend or
rank places, cache provider content, or change Google data.

## Setup and ordinary use

The command shares the API key and device authorization described in
[Maps setup](route-planning.md#setup). The Google Cloud project and key must allow
**Places API (New)** with billing enabled. No separate credential or review API is
required.

```bash
bin/place-info get --query 'Space Needle, Seattle, WA' --include hours --include rating
bin/place-info get --place-id 'PLACE_ID' --include website --json
bin/place-info get --place-id 'PLACE_ID' --include reviews --json
```

Use a qualified query. A query returns at most three candidates and never paginates.
When Google returns multiple candidates, a coarse geographic result, or indicates
more results, the command returns `needs_clarification` without making a Place
Details request. Repeat with the selected bare place ID. Exact IDs bypass search and
Geocoding.

At least one `--include` is required; repeats must be unique. `--language-code` is
an optional BCP-47-style localization hint. Review requests require `--json` and
are rejected before credential access otherwise.

## Results and interpretation

JSON schema `place-info.v1` contains the normalized request, resolved place,
all four group states, timestamps, source attribution, warnings, and HTTP attempt
accounting. Unselected groups are `not_requested`. Requested data can be
`available`, `unavailable`, `partial`, or `error`.

An omitted schedule is unavailable, not closed. An omitted rating or review list is
not a zero value. Current opening status is Google's observation at lookup time;
regular hours are not proof that a place will be open on a future date. Review
results preserve provider relevance order and are capped at five, so they are not a
complete or newest-first archive.

Successful ordinary absence remains `ok`. Malformed requested data with usable
sibling information gives `partial`; malformed requested data with no usable facts
gives `no_usable_result`. Resolution, setup, provider, quota and transport failures
remain distinct. Exit code 0 means `ok` or `partial`; other outcomes return 2.

## Cost, attribution, and retention

Query resolution uses Text Search Pro. Opening hours, ratings, and website fields
use Place Details Enterprise; reviews use Place Details Enterprise + Atmosphere.
One Details request is billed at the highest tier represented by its field mask.
Counters are inferred request categories, not observed billing. Check current
[Google pricing](https://developers.google.com/maps/billing-and-pricing/pricing)
and Cloud billing metrics.

Google Maps and returned third-party attribution must remain associated with the
facts. Current review policy requires available author avatar, name, profile link,
individual review source link, relevance-order disclosure, and visit month/year for
applicable French reviews. Consequently, JSON includes this metadata but plain text
does not display review bodies. A downstream consumer must meet those requirements
before surfacing the text; JSON output alone is not proof of compliant display.

Do not persistently cache or store returned Places content. Place IDs are the main
documented caching exception. Applications may also have Terms of Use, Privacy
Policy, and region-specific obligations, including different EEA terms. Consult
[Google's Places policies](https://developers.google.com/maps/documentation/places/web-service/policies).

The app leaves Maps answers, for places and for routes, out of the saved history of Claude Code
and Codex chats; the request and the outcome stay. Chats on the OpenAI and Anthropic API still
keep them, because the saved history is what the model knows in later questions. The assistant's
own reply text is saved in every chat, and the vendor CLIs keep their own session files, which
the app does not control.

## Verification

```bash
uv run --frozen python -m unittest discover -s packages/place_info/tests -v
uv run --frozen python -m unittest discover -s packages/route_planning/tests -v
bin/place-info --help
```
