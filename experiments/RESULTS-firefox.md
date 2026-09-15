# Firefox container experiment — E1 completed

Firefox 155.0.1 and web-ext 10.6.0 ran actual headless tests. One browser profile
and the same extension held fake accounts A and B in separate native containers.
The working flight tool was not changed by these experiments.

## Observed results

The final [complete run](results/firefox-2026-09-12T22-44-03-625Z-full.json) exited
successfully. All eight storage checks passed: A empty/write, B empty/write,
A/B return, and A/B after a full browser process restart. Persistent cookies,
localStorage, IndexedDB, CacheStorage and service-worker registration remained
separate and survived restart. Session-only cookies disappeared. Container IDs
were stable, browser-extension WebSocket checks passed before and after restart,
and both browser launches shut down without forced termination.

Both runtimes used fixture SHA256
`25a3f5ad5b8c2c1641de6698397db66e253643c5387e979dbf2747349a551f3d`.
This tests synthetic storage, not two real airline accounts or device trust.

Public SEA–LAX one-way pages for December 7, 2026 were checked without credentials:

| Source | Final bounded observation |
| --- | --- |
| Delta | HTTP 200; remained on `book-a-flight` after 45.23 seconds, one form, no flight-card or flight-code markers. |
| United | HTTP 200; 19 flight-card containers and six flight-code text markers after 45.01 seconds. Prices were not confirmed. |

Neither probe detected a challenge, explicit error message, failed first-party
script request, or first-party API error. These observations do not establish
successful authentication or complete flight search. United's price probe scoped
text to card headers, so zero price markers does **not** mean no fares existed.
The saved outcome label `search-form-without-confirmed-flights` is conservative;
its accompanying card and flight-code counts are the stronger observation.

The [initial public probe](results/firefox-initial-public.json) stopped early at
search controls or document completion. The final run corrected that early-stop
condition and gave each page up to 45 seconds. Additional earlier attempts failed
locally before navigation because the test extension lacked `cookies` permission.

## Peer review and fixes

Codex identified Firefox's isolated-world readback problem; reading the fixture's
DOM result replaced reading a page-created global and removed the false timeout.
The peers strengthened the A/B/restart checks, added missing container permission,
flattened network evidence, preserved separate run files, included WebSocket and
container mappings in acceptance, and checked controlled process shutdown.
Codex also fixed startup cleanup and recorded redirect status history in the
Electron experiment after Claude's review. Both agreed session-cookie loss is an
observation, not a required invariant.

The shared WebSocket fixture is deliberately minimal and is not production code.
The probe used Firefox MV2 APIs; this does not verify the existing Chrome MV3
extension or native credential helper in Firefox. The Firefox app occupies about
519 MB and stays in ignored scratch storage.

## Conclusion

Firefox containers are the better candidate for a future profile-switching
prototype. Electron also passed isolation but its public probes encountered Delta
HTTP 444/challenge and United HTTP/2 failure. This comparison does not establish
why the runtimes differed. Full price extraction, Delta form submission, credential
recovery, and real account switching remain unverified. No production migration
or per-account extension installation was made.
