# IHG authenticated request-contract investigation

Status: offline implementation, tests, and source review complete; the live run
remains pending. Revision: `ihg-request-contract-r5`, 2026-09-24.

## Purpose

IHG authentication and saved-credential recovery work silently in an inactive
extension-owned tab in the user's existing everyday Chrome window. Moving that
authenticated tab to another Chrome window makes account proof remain pending,
and an inactive direct-results page does not issue the catalog requests needed
for prices. Production must therefore keep its owned tab in the existing window
and must not activate, focus, or create a window.

One developer-only investigation may briefly activate the authenticated owned
tab solely to observe the two requests produced by the fixed IHG form. The
investigation must restore the previously active tab and close every tab it owns.
It is excluded from the ordinary Hotels build and does not authorize a visual
production search path.

The temporary host accepts an explicit `observe` or `form-only` mode. The
form-only mode proves that temporary script registration is available by
registering and immediately unregistering it, then prepares the fixed form and
one-shot marker with no registered document-start observer remaining. It closes
the owned inactive tab without activation or submission. A successful run is
reported as `prepared`, never as request evidence.

The initial account proof may perform one credential-free session-restoration
attempt when the pinned IHG home document gives positive signed-out evidence. It
invokes IHG's already-observed login control in the same inactive owned tab,
without showing the tab or reading credentials. If IHG restores the session on
that route, the adapter navigates home once and requires the expected bound
identity again before form preparation. A stable signed-out login form ends as
signed out, identity drift blocks the run, and no second attempt is allowed. The
final account proof does not use this bootstrap.

## Closed observation boundary

The operation starts through the existing bound IHG account route and proves the
expected account in an inactive owned tab. It records the unique prior active tab
in the same window, activates only its owned IHG tab without focusing Chrome,
drives the existing fixed destination/date/guest form once, observes at most one
request for each exact path below, restores the prior tab when the user has not
selected another tab, re-proves the account, and performs authoritative owned-tab
cleanup.

- `/graphql/v1/hotels`
- `/availability/v3/hotels/offers`

The observer accepts only HTTPS origins whose host is `ihg.com` or a subdomain of
`ihg.com`, with no user info or non-default port. It records an origin class and
the browser request's credentials mode because the API calls are expected to be
same-site cross-origin requests from `www.ihg.com`, not same-origin requests.

No artifact or transport message may contain a URL, query value, header value,
cookie, credential, token, raw body, response body, page text, form value, account
identifier, or exception text. The observer returns only finite names, counts,
classes, and a mechanical verdict.

Both modes include a closed preparation record: registration and document-settle
states, the last finite form action, a finite failure class, and the latest
sanitized form status/reason/readiness/calendar-advance counts plus a Boolean
indicating whether a resolved destination exists. The resolved destination
itself is never included. A `prepared` result requires successful probe removal,
settling, final `verify`, a fully ready form, confirmed cleanup, no activation,
and no snapshot. Form-only failures can never validate as `prepared`.

## Request taxonomy

Every query/body field is classified before the live run as one of:

- `query-derived`: mechanically equal to one validated destination, date,
  occupancy, currency, locale, or payment input;
- `constant-enum`: an explicitly allowlisted constant with a strict pattern,
  such as currency, language, Boolean, or a small bounded integer;
- `catalog-code`: a five-character code that is admitted for the offers request
  only when it belongs to a bounded set projected in-page from a successful,
  independently admitted hotel-info response;
- `opaque`: present but neither safely constant nor derivable;
- `absent`.

GraphQL `operationName` and either a persisted-query hash or query document may be
classified as `constant-enum` only under a fixed byte cap and after rejecting any
user value. All other strings remain value-free. Any `opaque` or unknown field
makes `queryDerivable=false`.

Headers are classified as:

- `standard`: browser-managed ordinary HTTP headers;
- `page-constant`: a static public client key/configuration value used in place
  inside the MAIN world and never exported;
- `session-token`: authorization, bearer, session, or account-bound material;
- `unknown`.

`session-token` or `unknown` blocks the production native-request path. A
`page-constant` may be accepted only if the later production request reads and
uses it in place in the pinned MAIN-world document, without exporting it.

Each endpoint receives closed `queryDerivable`, `authClass`, `originClass`,
method, credentials-mode, response-status class, catalog-chain class, and unexpected-field/header
counts. The response-status class is one of `pending`, `2xx`, `3xx`, `4xx`,
`5xx`, or `failed`; only `2xx` can be admitted. The artifact may include only
names selected from fixed expected IHG field/header allowlists, up to 32
non-canary field names matching the strict safe identifier grammar, plus an
`other` count for every non-allowlisted occurrence and any name not exported.
Unknown header names may use the same 32-name cap with the stricter lowercase
hyphenated-header grammar; their values never leave the page and the unknown
classification still blocks admission. Page constants are resolved
in place when the request is observed so configuration added after document
start is handled without exporting its value. Missing, duplicate,
oversized, malformed, replayed, redirected, or additional matching requests stop
closed.

Query-derived equality includes the validated query, a length/charset-validated
resolved destination selected by the existing form adapter, and mechanical date parts
(day, month, year, `MMYYYY`, and stay length). Bounded small-integer strings may
be constant enums. Clean `URLSearchParams` bodies use the same closed field
classifier. User-value canaries are limited to destination strings and full ISO
dates, avoiding false matches on short date parts, occupancy, or currency. The
resolved destination remains inside the page boundary and need not be a literal
prefix of the user's input. The one-shot landing marker accepts the same exact base parameters
and at most two extra landing parameters as the worker's route comparator.

## Production gate

Production remains disabled unless both endpoint verdicts prove:

- one fixed observed method and same-site IHG API origin class;
- every required request input is query-derived or an accepted constant;
- authentication uses browser cookies and/or an accepted in-place page constant;
- no session token, unknown header, opaque field, or unknown credentials mode;
- every offers catalog code is chained to the capped in-page hotel-info
  projection, without exporting a code or response body;
- exact account, document, query and installation proof before the request;
- bounded validated response projection with no raw response export.

If admitted, production may issue at most one request per endpoint from the pinned
authenticated inactive document, using the observed credentials mode, with no
retry. Non-200, 403, challenge, document replacement, identity drift, or cleanup
failure returns a closed error. Session failure first closes the search operation,
then the host may run the existing Keychain recovery once and retry the whole
search once. Pending or timeout evidence never triggers credential recovery.

## Verification

Offline tests must cover request selection, origin and credentials classes,
query/body/header taxonomies, constant patterns and size limits, duplicate and
unexpected requests, user-value canaries, tab activation/restoration races,
document replacement, account proof, cancellation, and cleanup precedence. The
observer read continues until both endpoints and any catalog chain are terminal.
A non-aborted diagnostic read deadline retains the last valid partial snapshot;
the flow stops that observer and reports `incomplete`. An actual operation abort
retains cancellation semantics. The
temporary worker requires a separate build, exact installed-worker restoration,
protected-state hashes, and an ordinary post-restore IHG account check.

Claude Code reviewed the direction and required the authenticated production
context, same-site origin/credentials classification, closed value taxonomy, and
header taxonomy above. No live run is authorized until the actual implementation
and tests receive a source review.

## Native-two-room developer mode

A third explicit mode, `native-two-room`, collects provider evidence for two-room
cash pricing without changing any production route, property, offers or account
code. It accepts only a fixed shape: 2 rooms, the form's adults field set to 3,
no children, USD, exactly 4 nights. The old `observe` and `form-only` modes keep
rejecting two rooms. The run never activates or focuses a tab, never builds a
results URL, never reads credentials and never issues an offers request of its own.

1. Prove the bound account in the owned inactive tab.
2. Fill IHG's own form with an independent readback of each guest field and date.
3. Arm a one-shot landing marker, then submit IHG's form once. The marker is
   class-based: owned top frame, nonce, expiry, origin, results path, requested
   date parameters, two rooms and no children.
4. Read IHG's landed URL as finite classes: dates match, `qRms` two or other,
   `qAdlt` `matches-input`, `matches-input-times-rooms` or other. These are
   numeric relations only, not proof of per-room or total meaning.
5. Select the first property's own `select-roomrate` link for the same stay, arm
   the existing exact-target marker for it, and navigate the inactive tab there.
6. If IHG's room page issues its own offers request, the in-page observer records
   finite tallies for the first request and a bounded response (2 MiB, at most 20
   non-reward offers):
   - **request:** product count, quantity, adult-count relation, children;
   - **response:** quantity, adult-count relation, pricing frequency and method,
     how the stay total relates to the nightly average (×nights,
     ×nights×rooms, other), and the same relation for the tax subtotals;
   - **total-rate keys:** fixed key names present; other key names are counted only.
7. Stop the observer, drop the registration, prove the account again, close the tab.

The record is captured only for a completed observation with confirmed cleanup.
`offers-not-observed` is a diagnostic gap, not a login or human blocker. No
amount, code, URL, identity or field text leaves the page. These numeric relations
establish a two-room unit only together with the native quantity echo; anything
else leaves IHG two-room scope unverified.

```bash
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/ihg-request-contract-host.mts \
  --mode native-two-room --profile <ihg-profile> --connection-source hilton \
  --connection-profile <hilton-profile> --destination Miami \
  --check-in 2026-11-23 --check-out 2026-11-27 --adults 3 \
  --output /private/absolute/path/ihg-native-two-room.json
```

## Production amendment: public application contract

Revision `ihg-request-contract-r4`, 2026-09-24, supersedes the two-endpoint
GraphQL production assumption above. The cached public application established a
narrower one-property route with five closed, one-shot phases:

1. `destination-clarify`: one credential-omitting GET using the validated user
   destination and page-derived chain class. Admit exactly one clarified city,
   either an exact city match or a unique city-prefix match; otherwise return
   `DESTINATION_AMBIGUOUS`.
2. `redirect`: one credential-omitting GET using only the clarified destination,
   mechanically derived stay/occupancy fields and reviewed constants. Admit only
   the same origin and exact `/hotels/us/en/find-hotels/hotel-search` path.
3. `results-navigation`: navigate the existing owned inactive tab once. The
   pinned results URL must remain equivalent to the clarified destination,
   dates, occupancy, and fixed `qRtP=6CBARC` search contract.
4. `property-projection`: inspect a bounded number of exact select-room-rate
   anchors. An admitted anchor repeats the same stay and contains one
   five-character property code. Project only one code and bounded safe card
   name/address text. No admitted anchor is a terminal closed outcome.
5. `offers`: issue one credential-omitting POST for that code from the pinned
   MAIN world. The response must echo the code and dates and contain only product
   definitions accepted by the existing room parser. Project bounded room-only
   cash, fee, tax and cancellation evidence; points remain unverified.

The public client key is read and used inside the same MAIN-world function that
performs each fetch. It is never returned. Closed projection validators reject
unknown fields before transport, and tests place a canary in the page constant
and prove that serialized results and host messages do not contain it.

Every phase has a single request/read budget. HTTP 403 and 429 are terminal, as
are any non-2xx response, ambiguous destination, redirect or query mismatch,
malformed property code, offers mismatch, document replacement, account drift,
challenge, cancellation, or cleanup failure. The implementation does not retry,
activate a tab, focus Chrome, create a window, export raw content, or broaden the
endpoint set. Exact account and installation proof are required before and after
the route.

The production flow attempts one silent session restoration during its initial
account check before returning signed-out. Property projection applies requested
name and brand filters to the normalized brand-plus-property display name. Results
navigation admits provider query reordering only when every managed value remains
equivalent, and the projected room URL is reconstructed from the closed set of
required stay and property parameters.
