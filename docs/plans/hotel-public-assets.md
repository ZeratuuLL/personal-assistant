# Hotel public search-client discovery

Revision: hotel-public-assets-r1. Status: Codex and Claude Code explicitly aligned before implementation.

## Objective and existing evidence
Ordinary Hyatt058 and Marriott057 searches do not return prices, although the user can use both websites manually. The temporary rendering baseline in `docs/plans/hotel-render-probe.md` observed a timer but no animation-frame callback in a hidden Hyatt page. It does not establish the cause of the ordinary failures. This diagnostic discovers the public script URLs actually loaded by the ordinary-owned inactive Hyatt search document, as a first step toward understanding its request contract without depending on visual rendering.

This plan also serves as its reference spec. It makes no hotel-price, authentication or ordinary-tool acceptance claim. The four-provider search goal remains incomplete.

## Scope and design
Add a separate temporary developer worker/host under `scripts/hotel-observation/`, built separately into `dist/hotel-public-assets/`. Do not change ordinary production worker, dispatch, host, schemas, readers, manifest source, shared credentials or flight runtime. Reuse `HotelTabs` initialize/openHyattResults/close and validated `HyattPublicQuery`. One explicit Hyatt source/profile/query run; no arbitrary URL, tab or script input. Use only a new owned inactive tab and close its descendants. No activation, browser restart, borrowed tabs, login, credentials, provider clicks, new permissions or fingerprint changes.

Transport uses a distinct `hotel-public-assets-hello` version1 handshake, the existing authenticated loopback connection and profile lock, exact Origin/Host/path and token checks, one peer/run, finite request and closed response. Controller45s, host70s then10s cleanup acknowledgement. Abort and owned cleanup on disconnect/cancellation. Preserve the rendering baseline's original URL/document-ID pins around every injected operation, bounded initial missing-URL/loading wait, and fail on post-pin changes.

One synchronous ISOLATED catalog reads only resource timing entries (first512) and browser-reflected script-element `src` URLs (first128; no manual URL resolution) after navigation settles. No inline text, form fields, global application state, cookies, credentials or response bodies. No fetch or other new request. Return only exact observed HTTPS URLs at `https://www.hyatt.com`: full string equals origin plus pathname, no query/hash/userinfo/percent/backslash, ASCII path-safe characters, .js/.mjs suffix, at most512 characters. Conservatively reject paths containing account/auth/login/member/profile/reservation/booking/payment/checkout/session/token/admin/private. Do not rewrite URLs.

DOM-only entries have unknown initiator and null sizes. Resource timing metadata takes precedence; duplicate resource entries use script/fetch/other/unknown priority and maximum finite sizes. Deduplicate the scanned eligible entries before sorting: initiatorType script first, then descending encodedBodySize (zero/null lowest), lexical URL tie-break. Cap40 results and12000 total URL characters. Each entry has provenance resource/script/both; initiatorType script/fetch/other/unknown; encodedBodySize and decodedBodySize integer0..16MiB or null. Add saturated0..65535 resource-entry count and inspected-excluded count; `truncated` records input scan or output cap loss. Closed complete artifact at most32KiB, including finite stage/outcome/elapsed and cleanup status. These fields are diagnostic and never passed through as instructions.

## Installation and recovery
Temporary installed version0.1.60 changes only the Hotels worker and manifest version. Preserve every other manifest field, key, permissions and optional grants. Root locally records exact058 backup and protected config/connection/account/shared worker/helper hashes. Always restore exact058 bytes in finally, reload through the existing scoped extension page, confirm protected hashes and ordinary Hyatt capability10 without a provider request, then close only owned reload tabs. Never export protected device data to another agent. No concurrent ordinary hotel job during the temporary installation.

## Acceptance and verification
Serialized page tests cover exact-URL filtering, no body/private data access, dedup/ranking, size/count bounds and truncation. Flow tests cover original pins, pending initial URL, changes, cancellation, bounded execution, no focus and owned cleanup. Validate closed transport results, strict standalone TypeScript check, separate build and diff check. Claude reviews actual source against this revision. One controlled live catalog followed by verified restoration is diagnostic acceptance; an empty catalog is valid evidence, not a retry trigger. Hotel acceptance still requires fresh ordinary skill consumers returning real prices after a working fix.

## Next decision, limits and alternatives
Inspect exact returned URLs before designing a separate bounded cache-only source retrieval using the existing native ISOLATED cache policy. No guessed asset paths, network fallback or executing captured scripts. Useful source must establish endpoint/method, destination/date/occupancy bindings and price amount/currency/unit before a search adapter can be designed.

Performance resource entries can include dynamic imports absent from document.scripts, but the browser may have dropped entries or never requested the needed chunk. Counts and provenance give limited context, not causal proof. Absent chunks do not prove no API exists. Exclusions can remove public booking-related assets; report count without exporting excluded paths. Cached misses remain possible even after observing a URL.

A permanent production diagnostic and speculative all-script fetch were deferred in favor of this finite catalog. Full Chromium rendering-source audit is deferred because no universal rendering claim is needed. Repeated timeout/parser changes without new evidence are not this plan.

## Joint critique resolutions
Codex proposed the owned finite catalog and temporary restore design. Claude proposed sorting before caps, finite resource/exclusion counts, distinct handshake and the absent-dynamic-import caveat; Codex accepted all. Earlier claims that quick injection returns prove uninterrupted frame execution or attribute the full delay to worker pacing were withdrawn: neither is established. Both providers explicitly aligned on final hotel-public-assets-r1 before implementation. Resource-entry count means all entries available from getEntriesByType, before the scan cap; it does not establish whether the browser dropped entries. No other unresolved design choices.

## r1 live observation
A single owned inactive Hyatt query catalog completed in8269ms with20 accepted
public script URLs,83 resource entries and127 inspected URL exclusions; no
collector cap was reached. Exclusions include non-JavaScript resources and inline
scripts, so the number does not measure privacy-filtered scripts. Fifteen observed
URLs belong to the current Next.js search-app chunk directory and have resource
metadata. Generic Bellhop code previously inspected is not evidence of this
current search application's implementation. Absence from this snapshot does not
prove a script never loaded or that the browser dropped no resource entries.

Owned cleanup, exact058 byte restoration, protected device hashes and ordinary
Hyatt capability10 were verified. All scoped reload pages are absent. Page9 and
flow6 tests, strict standalone TypeScript, separate build and diff checks passed;
Claude's actual-source review was CLEAR. No hotel prices or ordinary acceptance
were produced.

## Revision hotel-public-assets-r2: inspect observed cached search code
Status: Codex and Claude Code aligned on the cache-only follow-up; Claude's stage
budget correction is adopted before implementation. r1 catalog files stay frozen.

A new separate temporary cache diagnostic retrieves exactly15 URLs observed in r1
under `/search/hotels/_next/static/chunks/`. The fixed source-owned list excludes
marketing/consent/bookends and the DOM-only polyfill. These files totaled1216390
decoded bytes in resource metadata, the largest689590 bytes; these are observations,
not guaranteed current body sizes. No runtime URL/script input or guessed files.

Reuse the existing serialized `hotelStaticCachePage` in native ISOLATED, revalidate
every constant with `validPublicAssetUrl` immediately before injection, and retain
original document/URL pins before and after. A changed pin discards all bodies.
Native fetch is only-if-cached, same-origin, credentials omit, redirect error;
1MiB/file,4MiB total,8s/file with script MIME/UTF8/status/URL/private-no-store checks
already enforced by that kernel. There is no network fallback or file retry.
A stage timeout discards the entire capture, as the existing kernel specifies;
per-file unavailable/rejected outcomes do not discard the other completed files.

Use the r1 owned-inactive query lifecycle,45s controller and70s host with10s cancel
acknowledgement. The whole15-file list gets min(25000, remaining-global-time-2000)
ms, requiring at least10000ms before dispatch. This floor avoids dispatching with
negligible remaining time; it does not guarantee every file finishes. The25s
budget applies to the whole list, not each file. Temporary installed061 restores
exact058 in finally with the same protected-state/capability/owned-tab checks.

Keep distinct `hotel-public-assets-cache-hello` v1 and closed result kind
`hotel-public-assets-cache-v1`, explicit source/profile, finite outcome/stage/elapsed,
fixed-order file results and cleanup status. Independent decoder validation checks
base64/UTF8/MIME,1MiB/file and4MiB total;6MiB transport and6MiB-512 result cap reserve
envelope room. Private artifact uses exclusive creation and0600. Decode confirmed
bodies offline to private files with content hashes; never execute captured code.
Production dispatch, manifest source, credentials and flight runtime remain unchanged.

Verify serialized cache regression coverage, new closed result and lifecycle tests,
strict TypeScript and separate build. Claude reviews actual source. One bounded
live capture then verified restoration precedes code inspection. Report actual
cached/unavailable counts; no file count establishes an API or a hotel price.
Look for concrete endpoint/method/query bindings and price amount/currency/unit
fields before designing a search adapter. PRT absence of a declared polyfill does
not prove it loaded or that any buffer overflow occurred. No new authentication
or ordinary price-test retry is part of this diagnostic.

## Revision hotel-public-assets-r3: admit public static route filenames
Status: Codex and Claude Code aligned before this narrow predicate correction.
The061 capture returned all15 requested files,1216390bytes,in8053ms. Exact058
restoration/protected-state/capability and owned cleanup passed. Static inspection
found shared UI, Stencil, framework and runtime code, but no hotel pricing request
contract. No captured body was executed. The ordinary search goal remains unmet.

The r1 URL filter rejects static route chunks with bracket/group/slot syntax.
Whether it omitted the needed client is unproved. Amend only the serialized
predicate and matching protocol predicate to admit, under the exact prefix
`https://www.hyatt.com/search/hotels/_next/static/chunks/`, existing path characters
plus literal brackets, parentheses and at-sign, or the exact encoded sequences
`%(?:5[BbDd]|28|29|40)`. Percent must remain a sequence alternative, never a
character-class member. Do not apply a global case-insensitive flag. All other
paths retain the old character rules. Canonical origin-plus-path equality,
account-path exclusions, suffix, length, count and character-budget checks remain.
No rewriting, general percent decoding, new fetch, arbitrary URL or query input.

Run a shared accepted/rejected corpus through the serialized collector and host
predicate, including literal/encoded route syntax, traversal and encoded slash,
dot, query, null and nonprefix variants. Keep r1 lifecycle/transport and r2 fixed
cache targets unchanged. Claude reviews the two actual predicate changes. One
revised catalog via temporary062, then mandatory exact058 restoration, determines
whether such filenames were observed. No observed route chunk means only none
was observed, not none exists; do not repeat this catalog blindly. Any cache
retrieval uses only concrete URLs returned by that revised observation.

## Revision hotel-public-assets-r4: inspect observed route chunks
Status: fixed-target refresh within the aligned r2 cache design, after r3 evidence.
The062 catalog completed in9918ms,25 entries/93 resources/no collector truncation,
with owned cleanup and exact058 restoration/capability/protected hashes confirmed.
It observed five Next route chunks whose bracket encodings the r1 filter could
not admit, including the hotel-search page and two layouts. This does not prove
which entries were loaded in the earlier run.

Refresh only the temporary cache diagnostic's source-owned fixed URL list to the
five exact newly observed route chunks, totaling204007 decoded bytes in resource
metadata. Keep all retrieval, validation, budgets, finite input, transport, document
pins, ownership and restoration behavior from r2 unchanged. This is a target-data
change, not a new network capability. Update fixed-count tests, review the exact
URL list against the observed artifact, and perform one temporary063 cache capture
with mandatory058 restoration. Price/API acceptance remains separate.

## r4 live observation and source result
The five route files were all cached:204007 bytes in5471ms, with owned cleanup and
exact058 restoration/protected-state/capability verification. Fixed-target tests
(protocol8,flow7), strict TypeScript, separate build and diff checks passed; Claude
reviewed the exact observed URL list CLEAR. The page chunk provides initial
`hotelData.hotelSummaries` props and public rate-display logic; its refresh path is
a Next server action called `getHotelSummaries`. No REST pricing endpoint has been
established or called. Points-map fallback may be cash, and total display rounds
nightly figures before multiplying nights. Further observation is specified in
`docs/plans/hotel-flight-props.md`; no ordinary price acceptance follows from this
source capture.
