# Marriott direct public results experiment
Revision: direct-r1. Status: root Codex and Claude explicitly aligned, including the corrections below; implementation frozen with local regression/typecheck verification. Final affected-source review, parent-controlled Hotels-only build/install and fresh live acceptance remain pending. Extends docs/plans/marriott-public-prices.md r4; its proposed r5 diagnostic-only change is deferred.

Objective: test whether the observed Marriott public /search/findHotels.mi accepts the user's explicit destination and known date/occupancy/cash parameters without homepage autocomplete. Unknown opaque parameters are omitted, not fabricated. Their optionality is unverified. No authentication/challenge bypass, APIs, account reads, credentials, foreground fallback or mode change.

Use the existing authenticated Marriott public-price transport and common result validation/reader/cleanup, rather than a second parallel stack. Add one finite developer-only action search-public-prices-direct-v1 to existing request union; normal ordinary search retains search-public-prices-v1. Response kind must distinguish direct versus native, and matcher enforce request/result action-kind correspondence. Independent Marriott public capability2→3; global hello11, discovery12, nativeMarriott5, Hyatt version2 unchanged. Add documented developer CLI marriott-direct-results.mts with explicit source/profile, connection-source/profile, full destination, check-in/out and1–4adults, optional existing scanLimit. One room, zero children, public cash only. No caller URL, selector, tabID or script. Return existing sanitized request echo/status/property observations with provenance; native selection/resolved destination must not be asserted from direct input alone.

Build only https://www.marriott.com/search/findHotels.mi using URLSearchParams of destinationAddress.destination + marriottManagedValues(query). All names/types/date aliases are observed. No fake seed for buildMarriottRequestedUrl, no placeId/cluster/searchType guesses, no other query keys. Existing native builder remains unchanged.

Add fixed HotelTabs.openMarriottResults(query) using the existing inactive about:blank tab creation and ownership registration before exactly one results URL update. Factor private owned-blank creation if needed; preserve existing open semantics and pending creation/descendant cleanup. Do not expose a generic URL primitive. No homepage request/autocomplete/native submit, no fallback after direct refusal.

Direct settling: after that one navigation, within existing8s result settling and global60s limits, require two identical ready trusted results URL/document samples; pending/loading/changing resets. Use existing marriottDestinationDocument and exact requested URL match. About:blank is pending, never a fake trusted native pin; direct has no retained-form success. Use strict pre/post reader pins and exact innerhref validation, no repin on guard failure. Existing native flow stays separate until common price read/validation/cleanup.

The existing URL destination echo is circular in this experiment. Extend the pinned public price reader with independent visible results-input proof before prices can pass in either path: exactly one public native text input id search-destination, name destinationAddress.destination, type text, safe label Destination (grounded in actual039 reader). Apply existing public/sensitive-form/ancestor/visibility checks BEFORE native value getter; bound and safe-text-check only that field value; require nonempty normalized full-place agreement with explicit destination. Export finite destinationProof: verified/missing/ambiguous/mismatch/unsafe (no raw field value); fail query-unverified/no properties otherwise. Preserve rendered CHECK IN/OUT and room/guest proof and all property/name/rate protections, unknown totals/fees/tax/refund/member/payment limitations. Add destinationProof nullable only before destination check for challenge/etc; validator enforces ready requires verified. Missing field/value is an experiment failure, not proof sites blocked.

Read the guarded price collector once, preserving current snapshot behavior and bounds for this narrow experiment. If rendering is incomplete, return finite honest proof/pricing failure; do not add blind polls or speculative deadline changes in this revision. Inspect observed outcome before deciding whether public result readiness needs bounded hydration handling.

Tests: exact fixed URL contents/encoding and no opaque values; invalid inputs no tab; owned inactive creation-before-update; exactlyoneupdate/no nativeactions; two equalready result pins; pending/loading/change resets; wrong/private origin or requested mismatch no read; strict pre/post pins; own tab/descendant cleanup on success/error/late create, preserve unrelated tabs; native path regression; serialized actual-result field proof good/missing/duplicate/hidden/private/mismatch/unsafe, getters not read before guards; protocol variant/capability/stale rejection; CLI normal wrapper/lock/concise results. Run affectedtests/typecheck/Hotels-onlybuild/diffcheck; reviewactualsourcewithClaude; rootcontrolledinstallprotects sharedhelper/accounts/connection. Fresh subagent realistic documented command Nov23–26,2026 MiamiFLUSA2adults returns actual dated properties or explicit failure. Developer pass is not ordinarysearch acceptance: if it works, separately align adoption into ordinary tool and test through skill. No four-provider completion from partialpass.

Recovery: revert isolated developer action/reader addition if incorrect; never retry login or recover credentials because a public experiment failed. Required native shared reader strengthening can surface missing destination proof honestly. No user permission question required for already authorized read-only public hotel engineering.

Canonical provider changes to the managed query can return site-changed at
direct-settle. That outcome does not alone establish site failure or which omitted
parameter was needed. Do not infer that from a query mismatch or retry unknown flags.

## Alignment corrections and acceptance limits

Add finite diagnostic stages `direct-navigation` and `direct-settle` to identify the actual direct flow. Never use `open-home` for the blank/results navigation. The independent capability bump covers the new diagnostic and page proof shapes, with native regression tests.

`destinationProof: mismatch` means the guarded rendered value does not match under the existing normalization. It does not establish incorrect geocoding or a different actual destination: provider spelling such as Florida versus FL may differ. Keep the strict full-place rule; canonical spelling is unknown until observed. A missing or mismatched public field cannot count as accepted dated prices.

Strengthening the shared reader with independent rendered destination proof changes ordinary native price acceptance too: it now rejects a page missing that proof. The ordinary entry route remains native pending experiment/adoption. This is intentional honest query verification and must be covered by regression tests, not represented as no ordinary behavior change.

Claude inspected the actual Marriott pin condition and confirmed it already tolerates tabs.status loading when a committed URL exists. Hyatt r3's unconditional tab-loading issue does not transfer to this path. Root accepts these corrections. No material planning disagreement remains. Tests prove code behavior; only the specified fresh live command proves the experiment, and the documented ordinary skill must separately pass after adoption.

## Local verification commands

Run the affected Marriott public query, serialized public-price page, direct/native flow, authenticated host/worker, wrapper and developer CLI suites. Run `npm run check`, `npm run build:hotel-browser-extension`, and `git diff --check`. Record exact commands/results and the independent actual-source review below before live acceptance. No credentials, browser state or installation actions belong to the implementation worker.

## Implementation verification and handoff

The frozen implementation uses the existing public-price host/worker dispatcher
and independent capability 3, with exact direct action/kind correspondence and null
native resolvedDestination. The ordinary action retains native entry. Its shared
reader now requires the guarded results-specific destination proof. Tab creation
factors existing blank ownership registration; direct entry issues one fixed results
URL update and reads the price snapshot once after two stable requested result pins.
Each direct document read is additionally capped by the remaining eight-second
settling budget. No source changes to host.ts/worker.ts or the shared credential
helper were necessary. The manifest, release skill, device installation and live
provider action belong to the parent.

Verification scopes (separate results, not a combined pass count):

- `node --import tsx --test packages/browser-extension/test/marriott-public-price-page.test.ts`: final 16/16 passed, exit 0. Covers known-only direct query encoding and guarded rendered results destination proof, including missing/duplicate/hidden/private/mismatch/unsafe and zero getter reads before guards.
- `node --import tsx --test packages/browser-extension/test/marriott-public-price-flow.test.ts`: final 20/20 passed, exit 0. Covers native compatibility, one direct update/no native action, query/pin/race rejection, finite proof failures, pending/changing samples, exact eight-second hung-read boundary, descendants and late owned creation cleanup.
- `node --import tsx --test packages/browser-extension/test/hotel-host.test.ts packages/browser-extension/test/hotel-worker-compat.test.ts`: 231/231 passed, exit 0. Covers public capability 3, refusal of stale capability 2 before actions, direct/native kind replay rejection, actual bundled dispatch and existing shared transport behavior.
- The initial three-suite query/page/flow/ordinary-service command had 41/42 passes; its sole failure was a destination fixture changing a label target without changing the input ID. The corrected reader suite above passed. Ordinary service/normal CLI suite `packages/hotel-harness/test/marriott-public-search.test.ts` passed all 7 tests in that command.
- The final affected flow/developer-CLI/native command passed 60/61 tests; its sole failure was the hung-read regression's shared driver advancing an extra 250ms after rejection. Replacing that test driver with explicit 7999+1ms ticks yielded the clean flow result above without a production change. `packages/hotel-harness/test/marriott-direct-results-cli.test.ts` passed 3/3, exercising the documented command, real wrapper and actual profile lock with synthetic local transport. `packages/browser-extension/test/marriott-native-search.test.ts` passed 38/38 in that same command.
- Final `npm run check` and `git diff --check` both exited 0 after all source and test changes.

Initial actual-source review: Claude approved the frozen nine-file production
snapshot without blockers. Root separately reviewed that source and identified the
direct read's remaining-window bound. The final two-file delta adds that cap and
clarifies normalized destination agreement in CLI text; final affected-source
review is pending and must not be inferred from the older approval. Exact raw
outputs, production snapshots/hashes and session metadata stay in local scratch.

Local fixtures do not establish omitted opaque parameter optionality, rendered live
destination spelling, live query acceptance or actual dated Marriott prices.
Next: parent final affected-source review and controlled build/install, then a fresh
consumer makes the documented November 23–26, 2026 Miami, FL, USA two-adult command.
Record its actual ready result or explicit finite failure; neither developer success
nor an error fallback establishes ordinary search acceptance.

## Actual-source review and installation

Claude reviewed the nine-file production snapshot and approved it with no
blockers. Root independently found the direct settling read could overrun its
eight-second window; the final correction bounds the existing read by the
remaining time, with no additional page action and no native-helper change. Claude
and root approved that actual delta and the normalized-agreement CLI wording.
The deterministic hung-read regression passed using the exact deadline. A timed
out read may finish later, but cannot produce an accepted result or replay a
website action; owned-tab cleanup remains in force.

The combined Hotels045 build passed. All thirteen changed Hyatt/Marriott production
hashes matched their reviewed final snapshots. Installation preserved the shared
credential runtime, account and connection hashes; the installed worker matched
the build and the manifest preserved its device identity key. No login or
credential access was performed. Fresh live developer acceptance is pending and
ordinary Marriott search still uses native entry.

## Fresh live outcome

A fresh subagent ran the documented direct-results command once for Miami, FL,
USA, November23–26,2026, two adults/one room/cash, after a pre-provider filesystem
permission retry. It returned timeout at direct-settle, exit1. Diagnostic total
elapsed was17152ms and stage elapsed17112ms; wrapper wall time18.844seconds. No
page, independent destination/date/guest proof or prices were returned. The
eight-second configured observation bound does not establish the cause of the
larger measured elapsed time; no scheduling or page-read cause is asserted.

No cleanup-failed outcome was reported; the result does not contain an explicit
cleanup success field. A separate90second metadata monitor sampled no Chrome
focus, hidden-state or on-screen window-count change. No provider retry, login,
credential access, foreground fallback or browser restart followed the failure.
The experiment and ordinary requested-price acceptance remain incomplete; the
timeout is not evidence of no availability or incorrect destination resolution.
