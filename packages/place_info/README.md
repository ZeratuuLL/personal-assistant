# Place information component

`packages.place_info` owns the `place-info.v1` input, projection, status, and
rendering contracts. It deliberately reuses the route client's hardened fixed-host
HTTP transport and Keychain accessor through the public `search_places()` and
`place_details()` methods; place-specific candidate, attribution, hours, rating,
review, and website parsing remains here.

Maintenance invariants:

- Every paid data group is selected explicitly and maps to a fixed field allowlist.
- Ambiguous/coarse searches stop before Place Details.
- Nearby search is one request with a fixed field mask; it returns no coordinates, neither
  the caller's nor the places'.
- Reviews require JSON, preserve provider order, and carry complete author/source
  attribution metadata; terminal/chat review bodies remain withheld.
- Missing provider data is not synthesized as closed, unrated, or review-free.
- Returned URLs are inert metadata and are never fetched.
- No Places response cache or provider-payload logging is added.
- Route masks, schema, errors, budgets, and credential enrollment remain unchanged.

Verify changes with:

```bash
uv run --frozen python -m unittest discover -s packages/place_info/tests -v
uv run --frozen python -m unittest discover -s packages/route_planning/tests -v
```
