# IHG cached application audit

Status: r1 stale and superseded; r2 completed; r3 closed findings recorded

Revision: `ihg-cache-audit-r1`, 2026-09-20. This note applied the offline gate
defined by `everyday-hotels-r5 / four-provider-production-r1` in
`docs/plans/hotel-everyday-chrome.md`.

The audit read only the everyday Chrome profile's existing IHG service-worker
CacheStorage, service-worker ScriptCache and IHG IndexedDB files. It made no
network request, opened no tab and injected no page code. Chromium's documented
simple-cache header and footer format was used to distinguish request keys,
response metadata and response bodies. No cached body, URL inventory, cookie,
token, page text or account value was retained in this note.

The available IHG CacheStorage contained provider API responses, fonts and one
monitoring library, but no search/results application bundle. ScriptCache held
the IHG service worker rather than the results application. The IHG IndexedDB
files did not contain either known hotel endpoint. The available cache therefore
cannot establish the production decisions:

- render gating: `unknown`;
- catalog trigger: `unknown`;
- `/availability/v3/hotels/offers`: method `unknown`, request contract
  `unknown`, authentication `unknown`;
- `/graphql/v1/hotels`: method `unknown`, request contract `unknown`,
  authentication `unknown`;
- two short result-URL rewrite keys: `unknown`.

This is gate G4. IHG ordinary search remains `ihg-search-migration-pending`.
There is no authority for another hidden diagnostic, a native re-request, a live
IHG run or user-visible activation from this evidence. Hilton, Marriott and
Hyatt work may continue independently.

## Revision r2: bound-route home public-asset cache diagnostic

The r1 conclusion is stale because it inspected selected Chromium storage files
before the current authenticated ordinary-Chrome home session and did not inspect
the browser HTTP cache through the page's own same-origin cache partition. It is
superseded by a narrower developer diagnostic. The r1 negative result remains
historical evidence only.

The r2 diagnostic opens one new owned inactive IHG home tab from the bound route.
An authenticated document must match the bound account proof; a signed-out public
home is recorded as such and may still contribute only public script assets. It
closes on identity mismatch. It never activates a
tab, drives a form, submits a search, reads credentials, or enters production
dispatch. A synchronous ISOLATED catalog reads only the first 512 resource-timing
URLs and first 128 browser-reflected script `src` URLs. It admits at most 24 exact
HTTPS `www.ihg.com` `.js`/`.mjs` paths and 10,000 URL characters, excludes account,
authentication, member, profile, reservation, booking, payment, checkout, session,
token, admin and private paths, deduplicates, and returns finite provenance, safe
size metadata and saturated counts. Query strings, fragments, userinfo, percent
encoding, alternate origins and non-script resources are rejected rather than
rewritten.

Only those observed, validated URLs are passed to the existing native ISOLATED
cache reader with `cache: 'only-if-cached'`, `mode: 'same-origin'`,
`credentials: 'omit'` and `redirect: 'error'`. The reader permits no network
fallback, caps one file at 1 MiB and the capture at 4 MiB, validates script MIME,
UTF-8, response URL/status and private/no-store policy, and pins the same document
before and after both phases. Bodies exist only in an exclusive mode-0600 operator
artifact under device application data. The host exports no body content to its
console.

The one-shot ignored operator backs up exact installed worker and manifest bytes,
hashes protected connection, binding, account and extension state, installs only
the temporary worker plus a patch-version manifest, and restores the originals in
`finally`. It then verifies byte equality and protected hashes. The diagnostic
worker also proves the expected installation ID before accepting its single run.
The first live execution returned signed-out with confirmed cleanup and exact
restoration, before signed-out public capture was enabled; it made no catalog or
cache read. That result also exposed a separate IHG saved-login form mismatch,
which remains outside this cache diagnostic.

The home route may not load the results application's request builders. A missing
bundle or endpoint string in r2 will therefore be inconclusive. This revision does
not load the known direct-results URL because that page may itself issue the hotel
catalog/offers requests, which would violate r2's no-provider-request boundary.
Any direct-results metadata experiment requires a separately reviewed revision
that explicitly permits those passive provider requests and reports a closed
endpoint-resource count. It must not be smuggled into a cache-only audit.

## Revision r3: closed public application-contract findings

The r2 cache-only diagnostic completed successfully and saved a private,
mode-0600 operator artifact under device application data. It retained twelve
public IHG JavaScript assets within the reviewed size caps, confirmed signed-out
public-home provenance, confirmed owned-tab cleanup, and restored the installed
Hotels extension and protected state exactly. The artifact remains local to the
device. No public client key, URL value, request body, response body, page text,
account value, cookie, token, or credential is recorded here.

Offline inspection of those already-cached public assets establishes the
following closed request classes:

- Destination clarification is one GET to the fixed IHG destinations endpoint.
  Inputs are the validated destination and a page-derived chain code. The
  request uses a public page constant in place, omits browser credentials, and
  projects only a bounded clarified-location string.
- Redirect construction is one GET to the fixed direct-channel redirect
  endpoint. Inputs are the clarified destination plus mechanically derived
  dates, occupancy, brand, locale, region, radius, sort, and fixed best-available
  rate classes. It omits browser credentials and projects only one redirect URL.
- Results navigation uses the returned URL only after exact same-origin and
  path validation. Search correlation requires the clarified destination,
  dates, occupancy, and the fixed best-available rate class.
- Property projection reads only bounded results-card anchors on the pinned
  results document. An admitted property has the exact select-room-rate path,
  the same correlated stay, and one five-character property code. Name and
  address may come only from bounded adjacent card text.
- Offers is one POST to the fixed availability endpoint. Its body contains the
  admitted property code, mechanically derived stay and occupancy fields, one
  room quantity, the fixed room-search product and fixed internal rate-plan
  class, plus closed accessibility and description options. The request uses a
  public page constant in place, omits browser credentials, and projects only
  bounded room, price, fee, tax, and cancellation fields already accepted by
  the room parser.

The public client configuration is eligible only when it is read and consumed
inside the same pinned MAIN-world function that issues the request. It must
never cross a script result, host message, console, artifact, cache record, or
error boundary. A key canary in any serialized result is a test failure.

Each phase is one-shot. HTTP 403 or 429, a non-2xx response, ambiguous
destination, redirect mismatch, results-query mismatch, missing or malformed
property evidence, offers-query mismatch, document replacement, account drift,
or cleanup failure is terminal for the operation. There is no retry, timing
increase, activation, focus, managed browser, cookie export, or raw response
export in this route. A results page with no admissible property link returns a
closed unavailable/site-changed outcome.
