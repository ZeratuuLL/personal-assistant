# Hotel search

Audience: developers maintaining the hotel CLI and its ordinary-Chrome integration.
Task agents follow the [hotel skill](../../skills/hotel-search/SKILL.md).

## Scope

IHG, Hilton and Marriott; one room and one to three adults. Search by destination
and dates, compare supported cash and points offers, and report available fee and
cancellation evidence. Provider support for mixed payment is explicit. There is
no booking operation. Hyatt, children and multiroom searches are outside scope.

## Execution

The CLI validates the request and selected profile, then calls a provider-specific
ordinary-Chrome search. Account verification surrounds retrieval. A signed-out
account may recover through the shared credential accessor; the search resumes
only after matching-account verification. Missing credentials may require human
sign-in. A disconnected browser, access denial or changed page is not proof that
a password is needed.

The Hotels extension runs in the user's existing Chrome profile. It creates and
cleans up only tabs owned by the current operation. It does not launch a dedicated
browser profile or silently fall back to public prices. Account identity, login
completion and successful price retrieval are separate claims.

The [shared accessor](../credential-accessor/README.md) owns Keychain access and
passes credentials to the worker over a private pipe. Keep its signed identity
stable across normal worker updates. Never print credentials, cookies, raw account
identifiers or page captures in ordinary results.

## Harness provider and result boundaries

`src/providers/provider.ts` defines the small provider contract; `providers/index.ts`
resolves IHG, Hilton and Marriott. CLI account dispatch, query support, searches,
comparison payment planning and scan limits use that contract. Each provider owns
its account operations, retrieval and normalization. Global connection installation
and explicit browser opening live in `browser-connection.ts`; they do not establish
account identity. `packages/hotel-state/src/` owns persisted provider codecs and
atomic writes shared with the credential worker; IHG/Marriott `state.ts` adapters
and `browser-connection.ts` supply paths and harness errors. See [saved state](../../docs/device-local-state.md#hotel-state-contract).

Normalizers return `HotelPriceEvidence`: required offers, per-hotel and aggregate
payment coverage, and scan coverage. IHG projects every successfully priced native
hotel directly into canonical offers; one room-selection accumulator per hotel
preserves rate preferences and mixed-payment failures, while native reward
arithmetic is checked before publication. Its coverage keeps catalog, name/brand
matching, within-boundary, distance-unknown, selected, attempted, priced,
no-verified-price, failed and unattempted counts. A provider response with no
verified price is not described as an execution failure. Unknown-distance hotels
are not treated as within the boundary.
Public results have one version-7 harness
shape, mandatory verified account context and required provenance. There is no
room-result renderer or anonymous-to-public version conversion. The extension wire
versions are negotiated separately from persisted cache/state schemas.

Only completed provider account operations produce `HotelResult`. IHG and Hilton
validate their operation's bound proof and reread connection state before publishing.
Hilton cache reuse validates the original wire capture against the current binding
and request; its provenance explicitly denotes an account-bound historical capture,
not a fresh identity check. Marriott retains strict canonical before/after proof
times, query/account binding, and every offer/room capture inside that proof window.
A retrieval or final-proof error never initiates credential recovery.

`request.ts`, `offers.ts` and `result.ts` are pure common validators; they never
import provider execution. Static capabilities live in `sources.ts`. Public search
composes common and provider evidence validation, and each completed provider
operation runs the same checks locally before publishing an authenticated result. Marriott's room-total, reward and nightly-card
rules belong to `providers/marriott/evidence.ts`; provider normalizers retain their
native arithmetic and scope checks. Shared filtering and rendering consume offers
only and preserve unknown fees, cancellation evidence and bounded coverage.

## Marriott extension boundary

The extension's `src/hotel/providers/marriott/` owns query and protocol validation,
destination interaction, results and room parsing, and bounded search flow. Its tab
adapter uses the shared owner to create, pin and close only operation-owned tabs.
The shared `src/hotel/owned-tabs.ts` owns tab descendants, navigation revisions,
waiters, confirmation tabs, document observations and bounded cleanup; provider
adapters retain their own loading, replacement and session policies. Marriott room cash/points flows share exact document injection
checks and consecutive read-only inspection mechanics in `room-search.ts`; action
ordering, readiness deadlines and replacement policies stay with each caller.
`src/hotel/operations.ts` owns the pure request/result contracts,
frame limits, default budgets and source-specific probe selection shared by host
and worker. `src/hotel/version-probes.ts` owns probe wire versions and transport
failure policies. Browser execution stays in the worker; pending host operations
retain credential-free matching scopes. Injected page functions remain standalone
serializable functions with no imported closure. Cash results precede optional
room-points enrichment. The direct-results path can
fall back to the home form only for the recognized static-shell condition.

Ordinary searches return compact failures and verified price evidence. They do
not collect exploratory DOM snapshots or write rate-page captures. Wire-version
negotiation rejects an outdated extension before the incompatible operation runs.
The flight manifest and protocol are independent. Building produces checkout-local
artifacts. `hotel browser setup --source hilton --profile NAME` builds and updates
the installed Hotels folder, preserving its connection and extension ID. For an
existing enabled installation, `hotel browser activate --source hilton --profile
NAME` opens a fixed extension-owned update page that validates the public extension
ID and target disk-manifest version before reloading itself. It accepts no URL,
token or configuration input. Each validated activation restarts the worker, even
when the semantic version is unchanged, and Chrome tears down only the update tab.
Chrome Extensions Reload remains a fallback when the update page cannot run; Retry
is still required for a load error. Account verification is a separate operation.
IHG and Marriott setup only configure routes to that installation, so they do not
update its files or loaded code.

Price failures retain stage/reason and bounded evidence. Hilton availability-shape
and IHG offers-projection rejections name the first structural defect (missing,
wrong type, or over-cap) through finite reasons or phases that carry no response
value. Readiness `waitMs` is
authorization evidence for the short static-shell window, not disposable telemetry;
passes, window, destination/rate hints and initial response status also remain.
Room inspection waits for the exact pinned document to be complete, including
after the one points submission. Page-side loading observations remain guarded
because readiness and inspection occur in separate injections. No read retry
repeats a click or password submission.

## Device state and setup

Saved state belongs in protected device storage; see
[device-local state](../../docs/device-local-state.md). A profile is an explicit
alias for an account. Account bindings and transport installation bindings are
checked independently. Preserve both lock scopes during credential recovery.

The current browser connection is configured through a Hilton transport profile;
IHG and Marriott store explicit routes to that installation. This is a storage
compatibility constraint, not an instruction to use the Hilton account at other
providers. Moving the connection to a provider-neutral location requires a tested
migration; never silently rewrite or choose between conflicting bindings.

Use the [hotel skill](../../skills/hotel-search/SKILL.md#setup-and-account-commands)
for setup, account verification and credential enrollment commands. Each provider
owns its login entry and identity checks. Saved sessions are tried first,
credentials second, and human interaction last. A suppressed uncertain credential
attempt requires verified resolution or explicit reauthorization.

## Maintained boundaries

- Reject unsupported source, occupancy, currency and payment requests before
  opening tabs or reading credentials.
- Match account proofs and installation identity at every trust boundary; a
  page displaying an account-like label is not sufficient.
- Never retry a password submission whose effect is unknown. Preserve the
  suppression marker until a verified resolution or explicit reauthorization.
- Respect cancellation and deadlines, including cleanup. A lost browser connection
  does not prove an owned tab closed.
- Never navigate or close unrelated tabs, including stale IDs from an old browser
  session. Visible interaction belongs to required human sign-in or consent.
- Preserve source price units and fee inclusion. Unknown mandatory fees cannot
  satisfy a hard final-total budget. List/nightly amounts are not stay totals.
- Preserve actual cancellation text/deadlines; rate names do not establish
  refundability. Ranking covers the scanned and priced set, not the entire market.
- IHG, Hilton and Marriott default to a 48.28032 km (30 provider miles) straight-line
  boundary from the resolved destination and select every provider-observed
  matching in-boundary property. None has a property-count selection ceiling.
  IHG's 120-row and Hilton's 150-row provider catalog caps are disclosed only as
  provider truncation. Coverage distinguishes an
  explicit requested-radius catalog from an opaque provider-defined extent; the
  latter is distance-postfiltered but cannot establish spatial completeness.
  `--scan-limit` is rejected for every provider and comparisons. Marriott validates
  its provider distance sort, contiguous pagination and terminal result count;
  properties without a validated distance are excluded and counted. A comparison
  applies the boundary independently to each provider's own distance evidence.

## Validation

Run `npm run check`, `npm run build:hotel-browser-extension`, and
`npm run build:credential-worker`. Run the retained hotel, browser-extension,
credential-worker and shared flight regression suites. The unchanged native
accessor has its own component test script. Fixtures must not depend on a previously
built local extension or access real saved credentials.

Tests follow request/comparison, common offers/results, provider account/state,
retrieval/normalization, injected pages, owned tabs, host/protocol and packaging
boundaries. `test/fixtures/result.ts` supplies common result evidence and
`test/fixtures/host.ts` supplies private temporary connections and deny-by-default
hosts; `test/fixtures/marriott-public.ts` adds the Marriott route.
Extension page serialization lives in `../browser-extension/test/fixtures/hotel-page.ts`;
page tests remain separate from Node account/state tests. Preserve named auth,
uncertainty, cleanup, fee and price-arithmetic assertions when consolidating tests.

Real acceptance requires a fresh task agent to obtain authenticated offers through
the ordinary interface for all supported providers. Separately verify saved-session
reuse and the credential recovery boundary. A disconnected extension, skipped live
test or successful anonymous price read is not authenticated acceptance.
