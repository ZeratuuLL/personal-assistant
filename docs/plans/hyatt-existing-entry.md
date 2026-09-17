# Explicit Hyatt existing-tab reader

Revision: r1. Status: existing-tab reader milestone accepted; native dated pricing pending.

## Objective and behavior

Extend the existing Marriott `entry.mts --tab-id` read operation to Hyatt. Both
supported discovery sources use an explicit positive decimal tab ID, their current
site permission and one unchanged source-specific public evidence collector.
The response retains `inspection: existing-tab`, finite failures and unverified
browser context. No tab/document identity, full href, field values, private text,
HTML or account state is exported. This is developer evidence, not dated pricing.

## Constraints and design

Keep the existing 15-second total budget, per-read limits, exact full-href checks,
original top-level document pin, one collector read, 23 KiB evidence and 24 KiB
result bounds. Missing, navigating, changed or unavailable documents discard
all evidence without replacement, repinning, polling or retry. Source-specific
evidence rules remain unchanged: Marriott-only public prose and light DOM;
Hyatt-only generic role descriptors, open-shadow diagnostics and public-frame
metadata. Frame contents and closed roots remain outside scope.

Remove only the existing-entry Marriott source restrictions from the request and
result validators. Generalize the reader's fixed entry origin, permission and
injection arguments by supported source, rename it `performHotelExistingEntry`,
and dispatch before constructing any tab owner. Preserve strict CLI ID parsing,
duplicate rejection and the activation-check conflict before device access.
Hotels release 0.1.42 negotiates discovery revision 12 (previously 11); global
hello protocol 11 and native capabilities remain unchanged. `permission-required`
means site access is currently absent for that profile; it says nothing about
whether access was previously granted.

## Lifecycle and provenance

Root may open one owned, visible Hyatt homepage for this engineering check,
restore the prior focus and tab where appropriate, and close only that owned tab
afterwards. The extension's exact-tab operation retains zero create, query,
activate, navigate, remove or close, and no window APIs or ownership listeners.
The tab identity is supplied to it by the operator; the extension never discovers,
borrows or infers a tab. Host close is transport cleanup only.

The engineering reproduction is a newly opened page with its own document
identity, not the previously tested document. A negative result does not
contradict the user's manually usable page, and a positive result does not show
that the earlier page was the same. Supplying an ID does not establish visibility.

## Evidence and next decision

The earlier sanitized artifact had 841 elements, 24 native controls, 7 visible
native controls and 5 exported navigation controls, with one auth-context and one
label exclusion. These aggregates do not establish or exclude hydration, custom
control shape or cause. Changed counts with an available form support a document
state difference, without proving causation. Usable form controls lead to their
observed contract for native dated search. The same limited evidence leads to
no repeated passive reads or blind widening: obtain targeted public booking-opener
semantics from the normal visible page before choosing a collector correction.

## Verification and acceptance

Parameterize explicit-tab protocol and flow regression tests for both sources:
correct permissions/arguments; exact permission,get,pin,get,collector,pin,get
sequence; mutation/query/window/listener APIs forbidden; one collector on the
original document; source mismatch, full href changes, reload, malformed/private
results, refusal, cancellation, deadlines and hung-read failures discard evidence.
CLI regressions cover accepted Hyatt IDs and malformed IDs, duplicates, activation
conflict and unsupported sources before device access. Authenticated wrapper and
host tests preserve source/profile, ID, marker and cleanup validation. Revision 11
must reject before worker/browser execution. Run affected Node suites, type check,
Hotels bundle build and diff whitespace check.

A fresh consumer must use the documented skill and ordinary command once with
an explicit current Hyatt tab ID, report the artifact and public-control evidence
or finite failure, and use no workaround. Fixtures are regressions, not live E2E.
Changed/missing documents and untested behavior are not acceptance passes.
Dated prices, account identity, multi-room, fees, refundability and points remain
unmet. Root owns activation, live consumer acceptance and final integration.

## Alignment and scope

Root Codex and Claude Code explicitly aligned on this r1 after correcting both
hydration inferences, permission history wording, operator/extension lifecycle
separation and fresh-reproduction provenance. No remaining design disagreement.
The shared collector, native price/search flows, account/credential handling,
manifest and installation are outside this implementation worker's ownership.
Recovery is a finite failure; reverting parity restores Marriott-only behavior.

## Implementation verification and review (2026-09-16)

Local-verification status at this stage: r1 implemented; live acceptance was pending.
The affected extension regression run passed 128 tests with one opt-in packaged
browser test skipped (`HOTEL_DISCOVERY_BROWSER_TEST` unset). Both sources passed
original-document guards, finite failures and source-specific evidence boundaries.
The existing-entry authenticated host/wrapper cases passed 16/16. The full
`hotel-entry-cli.test.ts` suite passed 4/4, including accepted Hyatt and Marriott
parsing through the real wrapper using a private synthetic connection and injected
host. Its local uv profile-lock subprocess required permitted execution outside
the default restricted test sandbox; the restricted run was a test-environment
failure, not a passing result. These are regression fixtures, not live acceptance.

Combined `npm run check`, `npm run build:hotel-browser-extension` and
`git diff --check` passed. The full shared `hotel-host.test.ts` and
`hotel-worker-compat.test.ts` run passed 207/207 after integration with the separate
Marriott public-price diagnostic capability revision. No collector change was made.

Claude Code inspected the actual frozen four-file production diff against r1 and
returned APPROVED with no blocking findings (clean provider result, no permission
denials). No PR or commit was created by this worker. The review applies to this
SHA256 source snapshot; subsequent production changes require renewed review:

| File | SHA256 |
| --- | --- |
| `packages/browser-extension/src/hotel/discovery-protocol.ts` | `9a55aef0e58b4fdcbe58697c06615c3f71528dc82d3006897ad38ffa94b65a9c` |
| `packages/browser-extension/src/hotel/existing-entry-flow.ts` | `85775cb8232e7908b441406d2e51b26ef991314eaff8d5a7ae442302c57d9a3d` |
| `packages/browser-extension/src/hotel/discovery-flow.ts` | `73ec0d1919b2858a25108c797078134f46c61b54042264e457d2db9e7b9cc8e9` |
| `scripts/hotel-observation/entry.mts` | `7f9f4519ac4eecffad071340361dc51f817c1831e734eebdc61fb55ad140aeeb` |

The reviewer noted that an evidence-cap failure cannot establish a site/form
problem, and that the installed revision must negotiate 12 before reading a page.
Root owns Hotels0.1.42 installation and the fresh consumer's single documented
Hyatt read; no live browser, network, credential or device action was performed by
this implementation worker. Dated native hotel pricing remains unfinished.


## Fresh live Hotels0.1.42 reader acceptance (2026-09-16)

A fresh consumer read the documented hotel skill and ordinary exact-tab command,
without implementation hints. Its first invocation returned
`HOTEL_LOCAL_ACCESS_DENIED` before provider inspection. The same scoped command
with permitted device-state access then performed one actual live read, exited 0,
and returned `ready` at `completed`, `inspection: existing-tab`, with
`unverified-browser` context. This passes the explicit-tab public reader milestone.

Root opened a fresh normal Hyatt homepage for the engineering reproduction. The
settled document was on the same HTTPS origin at public path `/loyalty/en-US`,
without URL userinfo. Root supplied its current tab identity to the reader, then
closed only that owned tab and restored the prior tab/focus. The consumer made no
clicks, fills, login, navigation or tab-lifecycle actions. The extension retained
its zero-mutation lifecycle boundary.

The actual sanitized evidence contains a text input with role `combobox` and
ID/name `search-term`, buttons labelled `Check-in Date Wednesday, September 16,
2026` and `Checkout Date Thursday, September 17, 2026`, and a `Find Hotels` button.
Ten control descriptors were exported, four search-related. Layout metadata
reported 1345 elements, 117 native controls, 15 visible native controls, 44
open-shadow hosts and six hidden frame declarations. These are observations of
this fresh document; they do not identify a hydration cause or establish what the
earlier manually usable document exposed.

The returned date labels are website-default public form evidence, not accepted
requested dates. No account identity, submitted native search, hotel prices,
fees, refundability, multi-room or points were established. The next design step
uses these observed public element semantics for a native dated query; it must
verify date and destination acceptance before treating any offer as responsive.
The overall hotel-pricing objective remains incomplete. Consumer identifiers,
absolute local artifact paths and raw execution records remain in local scratch.
This acceptance update changes documentation only; tests were not rerun.
