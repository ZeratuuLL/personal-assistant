# Marriott cached application investigation

Revision: `3.13-marriott-cached-application-r2`.
Status: implemented and offline verified; live usable-code acceptance failed.
Design jointly aligned by Codex and Claude Code before implementation.
Both providers accepted revision r2 after the critique resolutions below.

## Objective and evidence

Read public Marriott application code already loaded in ordinary Chrome to
establish its native destination/date/occupancy search contract, then implement
normal hotel pricing from actual evidence. This step retrieves code, not prices.
The four-provider hotel goal and acceptance requirements remain unchanged in
[multi-hotel-search.md](multi-hotel-search.md).

The fresh r3.12 consumer found Destination, date-picker and Find Hotels in a
current Marriott homepage:2433 elements,49 native controls,eight visible. A
subsequent normal owned inactive-tab destination observation located and filled
Miami, but returned an unresolved form scope and mismatched aria-controls with
no selectable options. Neither outcome requires login. The earlier31-element
shell's cause remains unknown. An earlier anonymous GET of the literal current
build manifest returned403; do not repeat that network investigation. The Hyatt
cache-only reader already retrieved four public modules without network fallback.

## Design and scope

Extend the existing static-cache diagnostic with Marriott while preserving
Hyatt's action, CLI default, fixed four-module list and normal account behavior.
The Marriott action is `dev-read-marriott-static-cache-v1`; requests remain exact
`{source,profile,action}` with no URL, script or selector input. Validate the
source/action pair, match response source/profile, and negotiate explicit Marriott
cache capability before opening a tab. Global protocol11 and native apps stay
unchanged. Increment only the Hotels extension to0.1.31.

Use compile-time source configurations. The serialized page function receives a
list only from the flow's source configuration, never request or CLI data.
Validation requires each result URL to match its source's literal allowlist in
order. No dynamic URL enumeration, guessed route, recursive imports or broad fetch
primitive. The22 Marriott files are the21 non-framework/polyfills/vendor URLs
from the successful current-page evidence plus its same-build manifest observed
by earlier entry discovery. Excluding those three runtime bundles is a research
prioritization heuristic, not proof they contain no provider code.

Common prefix:
`https://www.marriott.com/mi-assets/mi-static/mi-homepage-renderer/web-rel-26.9.2-090820261900/_next/static/`

Read the manifest first:
`h8UyYJ0AOZwxbvoagmVqB/_buildManifest.js`.
Then these exact `chunks/` paths:

- `25304.2297d894c299564d.js`
- `9502.68118f0803a2f065.js`
- `14561.fee5e7b16b744615.js`
- `28371.ed61c34bb0b31b8e.js`
- `1690.fdb683f23c0d4087.js`
- `88287.73ff385b6ac8ec55.js`
- `70160.a50c4230773b9375.js`
- `39659.69dee648a5370136.js`
- `43712.57013fda949c8cf0.js`
- `67844.561235a51af0f181.js`
- `13395.6b6ba6e20362facd.js`
- `24216.e2e3c4ac24224074.js`
- `79817.3ed8f5f633de2477.js`
- `70434.b3e02e9fe7c1ce4f.js`
- `58273.1fa6b8b1d81dac37.js`
- `65279.dd2538414e7b402d.js`
- `webpack-3bb41896a7cfdd6e.js`
- `main-0e32ae2bad31dd73.js`
- `69ea16bc-69275134c89eb3ee.js`
- `db9fdea0-e729a59f8b9d38dd.js`
- `pages/_app-b9e84f55cac5c6ce.js`

The fixed ordinary homepage opens in one owned inactive tab. Preserve existing
host permission, original document/URL pin and public refusal checks before
reading. Use ISOLATED native Fetch with only-if-cached, same-origin,
credentials omit and redirect error; a miss never falls back to network. Retain
status200, exact responseURL, script MIME, private/no-store rejection and valid
UTF8 checks. Export no account state, cookies or raw response headers. No login,
verification bypass or interaction with a user's existing tab.

Keep1MiB per file,4MiB aggregate decoded bodies and6MiB transport bound. Enforce
aggregate accounting while reading; an oversized file returns too-large with no
body and cannot invalidate already retained files. Once the aggregate is full,
mark later files too-large without reading bodies. Marriott's whole in-page read
has30seconds; each file uses min(8seconds, remaining). The injection deadline
exceeds that page deadline. Keep the existing60second operation deadline and
separate bounded owned cleanup; do not claim cleanup fits inside the60seconds.
Abort/timeout/document change or cleanup failure discards the result. A cache
miss remains explicit unavailable; no revalidation or alternate path follows.
Hyatt's existing timing/interface contract remains unchanged.

The existing static-cache CLI gains optional --source (default hyatt), with
explicit --profile and --connection-profile. Save private decoded files and a
manifest with source/status/URL/byte count/SHA256; print a concise location/count
and no account or price claim. Preserve the old Hyatt wrapper as a compatibility
entry if needed; share validation and transport rather than duplicate them.

## Sequence and verification

After both providers align, implement protocol/configuration, shared reader/flow,
wrapper/CLI/docs and focused regressions. Relevant code is under
`packages/browser-extension/src/hotel/static-cache-*`, `hotel/tabs.ts`,
`hotel/host.ts`, the extension worker, `packages/hotel-harness/src/hotel-static-cache.ts`
and `scripts/hotel-observation/static-cache.mts`.

Regressions must cover source/action mismatch and extra URL fields, positional
allowlists, encoded/decoded limits and partial aggregate overflow, native Fetch
options/no miss fallback, deadline/abort, refusal/document change/cleanup,
capability before tab creation, CLI errors and unchanged Hyatt calls. Run focused
static-cache/host/worker/wrapper tests, npm run check,
npm run build:hotel-browser-extension and git diff --check. Claude reviews actual
changes. Install only Hotels while checking existing protected native/account/
connection/configuration hashes; preserve the prior extension for recovery.

A fresh consumer invokes the documented Marriott cache command once through
normal scoped permissions. Cached code is then inspected read-only for a native
search builder, destination identifier, dates/occupancy/payment serialization and
result route. Any inferred semantics remain marked unverified. Missing files or
no contract is an explicit research gap, never permission to retry a refused
network fetch. Success here is usable public code with provenance, not dated
prices. Normal-tool live prices and the fresh four-provider comparison remain
mandatory for the main goal.

## Alternatives, risk and recovery

Anonymous downloads already refused; do not retry. Guessing API parameters is
unsupported. Driving selection/calendar/occupancy without the missing contract
risks more unrelated diagnostic increments. Cached public code can establish the
real contract without those guesses, but may be evicted, exceed the size budget,
use changed build paths or lack the builder. Report those limitations honestly.
Restore only the previous Hotels extension if needed. No native upgrade,
credential reset, browser settings change or main-checkout mutation is involved.

Critique resolution: adopt constant-sourced serialized args and positional
validation; prioritize application modules; enforce aggregate limits in the page;
separate operation and cleanup deadlines. Open issues are availability and
usefulness of the actual cached files, not a settled price-search contract.


## Implementation and local verification

Implementation follows revision `3.13-marriott-cached-application-r2` in
Hotels0.1.31. Marriott uses its22 source-owned URLs, distinct fresh cache-capability
probe,30-second in-page deadline and shared pinned cache-only reader. Hyatt's
existing action/default, four URLs, independent8-second file timeouts and
34-second injection bound remain. Aggregate bounds are checked during streaming
and before result-body decoding; overflow omits that file and preserves prior
bodies. CLI errors now give cache-specific flags and developer-opt-in guidance.
The old Hyatt wrapper delegates to the shared wrapper.

Local validation on2026-09-16:

- Focused static-cache protocol/page/flow, hotel host, bundled worker compatibility,
  selected-connection wrapper and cache CLI tests:232/232 passed, zero skipped.
  Command: `node --import tsx --test packages/browser-extension/test/hotel-static-cache-protocol.test.ts packages/browser-extension/test/hotel-static-cache-page.test.ts packages/browser-extension/test/hotel-static-cache-flow.test.ts packages/browser-extension/test/hotel-host.test.ts packages/browser-extension/test/hotel-worker-compat.test.ts packages/hotel-harness/test/browser-connection.test.ts packages/hotel-harness/test/hotel-static-cache-cli.test.ts`.
- `npm run check`: passed.
- `npm run build:hotel-browser-extension`: passed; only the local Hotels bundle
  was built, with no installation or activation.
- `git diff --check`: passed.

The initial sandbox run could not open loopback fixture sockets or complete the
existing temporary Python profile locks, and was not counted as a pass. Scoped
local-only reruns passed. An early root review found a duplicated cache-probe busy
check omitting a pending destination probe; it was fixed, with regression coverage
in both probe directions. The first CLI expectation also exposed inherited generic
date guidance, now replaced by cache-specific guidance. No live provider/browser,
credential, Keychain, account, native installation or main-checkout actions were
performed during implementation.

These are offline regressions and build results. Claude's actual-change review,
protected-state deployment checks and the fresh documented installed-extension
consumer remain pending at this implementation handoff. Neither cached-code live
acceptance nor dated Marriott prices is established here. Prior consumer evidence
in `multi-hotel-search.md` is preserved.

### Review and installation

Claude Code reviewed the frozen actual implementation against revision r2 and
found no blockers, conditional on the final focused suite and typecheck. Both
conditions passed:232 tests, no failures or skips, plus successful typecheck,
Hotels build and diff check. The compatibility validator's Hyatt default remains
intentional. A timeout means a bounded read failed, not that code was evicted and
not an instruction to retry automatically.

The Hotels-only0.1.31 installation succeeded with a backup of the previous bundle.
Protected connection, account, configuration, native-helper and worker file hashes
were unchanged. The scoped reload page closed itself. The fresh documented live
consumer is pending; deployment alone establishes neither cached-code retrieval
nor hotel prices.

### Fresh installed-extension outcome

The fresh consumer invoked the documented Marriott command once through normal
scoped permissions. It exited1 with empty stderr and reported ready with0/22
modules read. All22 manifest rows were rejected with zero bytes and null SHA256;
the output directory contained only the manifest. No public application code was
retrieved. The current result does not distinguish which response check rejected
each file, so it establishes neither a provider refusal nor eviction or a cache
miss. The consumer found the output usable as failure evidence, not as input to
code research. No retry, login, credential action or network-fetch fallback was
performed. Live usable-code acceptance and all-four hotel-price acceptance remain
unmet. Reassess the next evidence step before another read.
