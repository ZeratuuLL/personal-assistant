# Hotel search

Audience: developers maintaining the hotel CLI and its ordinary-Chrome integration.
Task agents follow the [hotel skill](../../skills/hotel-search/SKILL.md).

## Scope

IHG, Hilton and Marriott; one room and one to three adults. Search by destination
and dates, compare supported cash and points offers, and report available fee and
cancellation evidence. Provider support for mixed payment is explicit. There is
no booking operation. Hyatt, children and multiroom searches are outside scope.

## Execution

The CLI validates the request and selected profile, then runs the provider-specific
logic locally and drives ordinary Chrome through the extension, a pass-through. A fresh session proof
surrounds retrieval: any session signed in to the profile's Chrome state is usable, and no provider member
is named, remembered or compared. Every live call uses the same policy: the current session first, then at
most one saved-password attempt on fresh positive signed-out evidence, then one bounded owned-tab human
fallback when needed. There is no elapsed-time hold, privileged login mode or automatic command retry.
A disconnected browser or access denial is terminal, not proof that a password is needed.

The Hotels extension runs in the user's existing Chrome profile. It creates and
cleans up only tabs owned by the current operation. It does not launch a dedicated
browser profile or silently fall back to public prices. Session proof, login
completion and successful price retrieval are separate claims.

The [shared accessor](../credential-accessor/README.md) owns Keychain access and
passes credentials to the worker over a private pipe. Keep its signed identity
stable across normal worker updates. Never print credentials, cookies, raw account
identifiers or page captures in ordinary results.

## Harness provider and result boundaries

`src/providers/provider.ts` defines the small provider contract; `providers/index.ts`
resolves IHG, Hilton and Marriott. CLI account dispatch, query support, searches,
comparison payment planning and scan limits use that contract. Each provider owns
its session proof, retrieval and normalization. Connection installation lives in
`connector-install.ts` and explicit browser opening in `connector/wake.ts`; they
do not prove a session. `packages/hotel-state/src/` owns the codecs and atomic writes shared with
the credential worker: `bridge.ts` for the provider-neutral connection and
`auth-attempt.ts` for the common sign-in attempt record. `session.ts` supplies
provider and shared `hotels` profile paths and locks; `browser-connection.ts`
supplies `browser setup`, the unlocked connection read and harness error mapping. See [saved state](../../docs/device-local-state.md#hotel-state-contract).

Normalizers return `HotelPriceEvidence`: required offers, per-hotel and aggregate
payment coverage, and scan coverage. IHG projects every usable non-confidential
room/rate row directly into a distinct canonical offer, including packages and
ancillary product uses; it never combines room and plan lists into invented rates.
Plan fields supply the public/member and flexible/advance/package rate type, while
native reward arithmetic is checked before publication. Its coverage keeps catalog, name/brand
matching, within-boundary, distance-unknown, selected, attempted, priced,
no-verified-price, failed and unattempted counts. A provider response with no
verified price is not described as an execution failure. Unknown-distance hotels
are not treated as within the boundary.
Public results have one version-9 harness
shape, mandatory session context (`accountContext: 'session-verified'`) and required provenance. There is no
room-result renderer or anonymous-to-public version conversion. The extension wire
versions are negotiated separately from persisted cache/state schemas.

Only completed session-checked operations produce `HotelResult`. IHG and Hilton
publish only after a final authenticated proof and reread connection state
(`in-operation-session-proof`). The Hilton 15-minute cache (revision 7) is keyed by
provider/profile, the installed extension and the request, never by an account; a hit
is read only after current-session authentication, labelled `profile-historical-capture`
with its original capture time, and is not itself session evidence. Marriott retains strict canonical before/after proof times
(`same-source-session-proof`) and every offer/room capture inside that proof window.
Older version-8 results and revision-6 cache entries are not accepted.
A retrieval or final-proof error never initiates credential recovery.

`request.ts`, `offers.ts` and `result.ts` are pure common validators; they never
import provider execution. Static capabilities live in `sources.ts`. Public search
composes common and provider evidence validation, and each completed provider
operation runs the same checks locally before publishing an authenticated result. Marriott's room-total, reward and nightly-card
rules belong to `providers/marriott/evidence.ts`; provider normalizers retain their
native arithmetic and scope checks. Shared filtering and rendering consume offers
only and preserve unknown fees, cancellation evidence and bounded coverage.
Default text shows the cheapest eligible quote per requested payment for each
displayed hotel. JSON retains every eligible IHG quote in each displayed hotel and
reports how many matching hotels were omitted by its hotel projection; its
`roomRateGroups` map each room to the retained native rate identities. `--all-rates`
(or `--room-limit N`, capped at N room types) requests detailed text for every
source, grouped as room type then its rates.

## Marriott boundary

Marriott runs locally, like the other providers: query validation, results and room
parsing and the bounded search flow live in `src/providers/marriott/`, and the
extension is a pass-through. The extension's tab adapter uses the shared owner to create, pin and close only operation-owned tabs.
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
artifacts. `hotel browser setup --profile NAME` is a read-only installation
diagnostic that also records the neutral settings. Installing and
updating is the deliberate `npm run hotel-connector -- install|upgrade` command (flags,
including the signed credential worker, are in the [hotel skill](../../skills/hotel-search/SKILL.md#setup-and-account-commands));
`restore-backup` rolls back. There is one installation per device, and tool runs never pair. A session check
is a separate operation.
One connection, `<profiles-root>/hotels/NAME/.hotel-browser-bridge`, serves the
Hilton, IHG and Marriott profiles named NAME directly; there are no routes.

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

## Debug logs

`--debug` writes JSONL call and page/path timing records, and a compact view on
stderr. Public search, results, room and rate calls retain params and results:
hotel names, prices, points rates, page text, DOM rows and attributes, public URL
query values, response bodies and HTTP status. Each JSONL record is at most 8 KB
including its newline; oversized records retain metadata and a sanitized JSON
`preview` marked `"truncated":"[truncated]"`.

Credentials, human waits, private/operation/network calls, and routes, endpoints
or SDK operations concerning guests, login, membership, sessions, identity,
accounts, consumers, payments or profiles retain only value-free shapes. Sensitive
DOM authorities/selectors and documents on private routes use the same treatment.
Every record also redacts secret and personal field names, path/value cells,
header and attribute name/value pairs, encoded JSON bodies, card-like numbers,
emails, bearer tokens, JWTs and long hex/base64 values. URLs lose userinfo and
sensitive query/fragment values; private handles use per-run anonymous labels.
Passwords, credential delivery, payment details, cookies, authorization/session
headers and personal account fields are excluded. Points rates remain public;
account points balances are redacted.

`--debug --debug-dir PATH` selects the output directory for search or compare. The
default is the existing sibling `pa-worktrees/run/debug` or `run/debug` directory
when available under the user's home, otherwise `runs/debug` beside the profile
root. Logs use 0600 files in a directory created with 0700 permissions; the default
never uses the OS temporary directory. Failures write timestamp-prefixed `*-diagnostic.json` files there and
print its location before the debug-log location. Without `--debug`, no debug log
is created and connector execution is unchanged.

## Device state and setup

Saved state belongs in protected device storage; see
[device-local state](../../docs/device-local-state.md). A profile selects saved
credentials and a Chrome state, not a provider account. Every state read validates
the neutral connection read-only. Provider transactions lock only their own
profile; native recovery holds the target lock and then the shared `hotels` profile
lock, and no provider is privileged.

Nothing detects or moves an installation from an earlier location; a one-time
manual relocation is described in [device-local state](../../docs/device-local-state.md).
Never silently rewrite or choose between conflicting connections.

Use the [hotel skill](../../skills/hotel-search/SKILL.md#setup-and-account-commands)
for setup, session checks and credential enrollment commands. Each provider owns
its session proof and login entry. Saved sessions are tried first, one saved
credential attempt second, and bounded human interaction third on every live call.

## Maintained boundaries

- Reject unsupported source, occupancy, currency and payment requests before
  opening tabs or reading credentials.
- Match operation ownership, installation identity and connection at every trust
  boundary; a page displaying an account-like label is not a session proof.
- Never retry a password submission whose effect is unknown. The attempt record
  is written before dispatch and survives every outcome; nothing clears it.
- Respect cancellation and deadlines, including cleanup. A lost browser connection
  does not prove an owned tab closed.
- Never navigate or close unrelated tabs, including stale IDs from an old browser
  session. Visible interaction belongs only to the common policy's bounded human sign-in.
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
hosts on the neutral connection; `test/fixtures/connector-operation.ts` adds one
provider profile per source.
Extension page serialization lives in `../browser-extension/test/fixtures/hotel-page.ts`;
page tests remain separate from Node account/state tests. Preserve named auth,
uncertainty, cleanup, fee and price-arithmetic assertions when consolidating tests.

Real acceptance requires a fresh task agent to obtain authenticated offers through
the ordinary interface for all supported providers. Separately verify saved-session
reuse and the credential recovery boundary. A disconnected extension, skipped live
test or successful anonymous price read is not authenticated acceptance.
