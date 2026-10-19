# Fixed Hotels primitives

Audience: developers composing the Hotels 1.0 connector. N0's `contract.ts` and
security registry own the wire and authority definitions. The implementation here
is opt-in and is absent from the existing 0.3 worker entry point. Provider page
functions remain migration inputs.

`primitives/executor.ts` exports `HotelPrimitives`, which implements N1's `PrimitiveExecutor` for document reads, sanitized
snapshots, registered SDK/fetch observations, stored proofs, public actions and
bounded waits/scrolling. Compose it with N2's tab executor and N5's credential
executor. After an N2 create/adopt/state operation, `documentForTab` (or
`attachDocument`, below) resolves the owned tab and pins Chrome's exact document ID. Bind N2's tab handle in the same
execution context before returning the combined tab/document result. The lifecycle
and session adapters must share the admitted operation owner/epoch; a numeric tab
ID, URL or marker cannot establish ownership.

Pass the effective negotiated capabilities to the constructor. Defaults permit
12,000 traversed nodes and default endpoint body sizes. The separate N0 extension
capabilities enable up to 24,000 nodes and IHG's 4 MiB offers response. All commands
are validated against N0 before injection. The fixed injection functions serialize
without imported closures; registry data is supplied by connector code, never by
the CLI. No supplied functions, JavaScript, arbitrary URLs or headers are executed.

DOM state lives in an isolated-world, per-operation/document ledger. Reads apply
positive public contexts, mandatory exclusions and safe associated-form/label
checks before matching selectors in an inert sanitized tree. Snapshots are public
rows, never HTML. Every traversed node, including text/comments and associated
context, consumes the node budget. Incomplete traversal cannot authorize an action
or an absence result. Query echoes read only registered native controls not written
by the connector. Correlation requires registered stay/guest echoes to agree with
the pinned public URL. Missing/unrecognized context fails closed; live provider
layout acceptance belongs to the later provider/integration nodes.

Click/fill checks and effects occur synchronously in one injection against the
original connected node. Focus-triggered callbacks cause a fresh policy/guard
check before the native input setter; Marriott emits `input`, not `change`.
Action IDs are claimed before effects and remain single-use across socket loss.
Identical markup never preserves a node identity. Destination reacquisition is
limited to one pre-write replacement. Named-room reacquisition is armed by an
observed click and permits only bounded, guarded read-only replacement; it emits
a new handle and never repeats the click. Stable waits require two consecutive
observations. Each scroll is at most one viewport. Export checks count serialized
UTF-8 bytes, including the outer reply, against N0's bounds.

MAIN-world capture recipes are fixed per SDK/endpoint. They read approved private
request sources, preserve credential modes, refuse redirects and accept only
registered GraphQL reads. SDK callback data is copied before the callback returns;
identity, continuity and public/structural evidence share that capture. Projection
uses registered canonical paths and preserves validated GraphQL response aliases.
`private.prove` returns an identical stored observation without another injection,
fetch or SDK invocation. Captured private inputs may move only through registered
same-operation/document source-to-sink pairs. `private.release` retires one
owned result: N3 drops its raw capture, stored observation and retained bytes and,
through `releaseCaptures`, N1's policy copy, all or nothing; N1 then deletes the
result's handle binding, so `private.prove`, captured private inputs and
configuration/URL sources refuse it. It makes no injection, fetch, SDK call or
document lookup, works after navigation or tab closure, and leaves request
records, quotas, actions and pricing slots unchanged. Observer bodies are capped and yield
only registered finite facts; request credentials never enter observation state.

A same-document URL change whose path still matches the binding's registered route
(same origin, the route's path pattern, generic bounds only: length, encoding, controls,
query entries, no userinfo; `url-policy.ts` `onRoutePath`) rebases the binding. Query keys,
values and fragments do not matter: the page may rewrite its own URL in place, and the
harness verifies the stay from what it observes. The page-side continuity reads and
`url.compare` (`equivalent`) accept the same. Another origin or path, a pending
navigation or a replaced document refuses. Opening a new binding, navigation and
`url.observe` still require a fully registered observed URL.

Chrome's document identity is the continuity proof: every page-side injection targets the
binding's exact `documentId` and checks the reply's. So the page side (document kernel
`pin`/`rebase`/`release`, every read: `dom.read`, `document.probe`/`extract`/`snapshot`/`wait`,
and the generic `dom.scroll`/`dom.click`;
the pin and readiness probes) never refuses a same-origin href on the binding's own path, in
either direction of Chrome's tab-URL lag; `rebase` sets the page state's href to the binding's,
and a read or rebase whose page-side state is gone re-establishes it. Authority effects, `url.link`,
`destination.observe` and unlisted captures keep their exact href guards.

`dom.scroll` (hotels.dom.scroll.v1, `scrollIntoView`) and `dom.click` (hotels.dom.click.v1, a
native click) act only on a node a `dom.read` of the same owned document returned, with a
single-use `actionId`. They carry no hotel knowledge; `dom.click` applies channel invariants only:
it refuses a disabled control, a password, payment/card, file or hidden input, an element inside a
form, fieldset or dialog that holds a password or cc-*/card/CVC input, a submit control of a form
holding such an input, an element in a form whose `action` (or the control's `formaction`) is not
the provider origin, and a link whose `href` leaves the provider origin (or a `javascript:` URL), has
a non-`_self` target or downloads. A navigation the click causes is classified by the ordinary
registered-route checks of the next command. Its receipt is mechanical: `clicked`,
`documentSame` (the tab's top frame still answers from the binding's Chrome document) and
`urlChanged` (page, Chrome or a pending navigation shows another URL). `url.observe` rebases
to the page's own href when it is on the route path.

N1's execution hooks register handles/capture policies and account for retained
private payloads alongside replay/outbound buffers. Fetches reserve capacity before
dispatch. Network observers reserve their maximum concurrent bounded read budget.
Throttling calls and awaits `report429`. Exceptions expose fixed error codes only,
with one closed exception: a `document-changed` refusal from `rebase()`'s failed
route check (refresh `rebase-inequivalent` or post-capture `capture-rebase`)
of a registered continuity read (`readContinuitySources`) on an `ihg.search` binding
carries an optional `diagnostic`. It holds the existing `urlRefusalClasses` value and
the `url-policy.ts` `urlRefusalFacts` booleans `addedUnregisteredOnly` and
`registeredSame` computed from that rejected pair, and never a URL, key, value or
handle. Absent fields mean unknown. Every `rebase()` refusal (all providers, and the
`url.navigate` source check) also carries `channel` (`urlChannelFacts`): origin-same,
path-same, the binding's and the new path's route names, fragment presence before/after,
and the NAMES of added/removed query keys (at most 16 each, only names matching
`^[A-Za-z0-9_.-]{1,40}$`, with complete counts); never a URL or value. A page-side or
injection `document-changed` (branch `page-reply`) carries `pageCheck`, the closed name of the
check that fired (`contract.ts` `pageChecks`), and, when the page reported its own href, the same
`channel` facts of the binding's href against it.
`contract.ts` `refusalDiagnostic` revalidates it when the error is created, when the
session exports it and when the client receives it, and the strict reply schema
refuses any other error field. These facts describe only the URL pair. They are
not acceptance, document continuity or permission to continue.
The session sends it only to a peer whose client hello opted in: a major-1
protocol range that also includes minor 1 (`refusalDiagnosticMinor`,
`acceptsRefusalDiagnostic`). That range is a client opt-in for this error shape,
not an advertised version. The connector keeps advertising 1.0, every other peer
receives the code-only error, and a pre-2.7.1 connector negotiates the opted-in
hello as 1.0.

Cancellation races do not prove that Chrome stopped: the executor tracks the
underlying injection separately from its deadline and keeps per-tab serialization
until that work settles (contract 5a). The fence is a reader/writer fence: the read-only
`fetch.read`, `sdk.read` and `document.probe` share it (they wait only for the tab's latest
exclusive entry and for injections no shared read started), every other command is exclusive and
waits for everything before it. The session lets a read-only command yield its operation's
dispatch turn once its pacing slot is taken and its task started, so later commands (other tabs,
same-tab shared reads) start while it runs; effects and resource commands keep the turn until they
settle, and the connector-wide >=100 ms dispatch spacing is unchanged. A Hilton pricing slot keeps
only its first, selection-establishing fetch exclusive (an in-flight count plus a latch for a
failed or lost first reply); later fetches of the document may overlap and must agree on the one
selection. The fence is per tab, not per operation:
work on another owned tab, `private.release` and `private.prove` never wait for
it. A caller queued behind a fenced tab waits only within its own deadline and
signal, releases its operation's dispatch tail while it waits, and its run refuses
at once if it starts after retirement. `bounded()` subscribes to the started work
before any deadline or abort check and re-checks both after the race, so neither
an already-rejected execution nor a late result escapes. Retained bytes are
charged from shared state plus per-request reservations; a held capture keeps its
raw-buffer reservation, and a timed-out action its observation reservation, until
the injection actually settles, and a capture whose
request is retired before N1 accepts the reply is discarded by its owner.
Settlement injections (observer stop, document release, the replacement probe)
join the same per-tab tracking and never start beside an unsettled injection.
So do N2's probe injections: the composed executor runs `tab.retain` inside N3's
per-tab fence (`fenced`, taken before N2's serialized ledger transaction), and
every lifecycle probe is admitted through `injectProbe` → `injectLifecycle` as
the requesting command's own work. Inside a fence that command holds the probe is
tracked; elsewhere it may start only on an unfenced tab, because a probe running
inside the ledger transaction cannot wait without stalling every other lifecycle
step: a fenced tab refuses it and N2 reports the anchor unresolved, so a second
cross-epoch recovery never overlaps a held one. A recovery probe into a tab the
operation does not own is held as foreign: closure of the operation's own tabs
does not end it, so only its actual settlement discharges the fence
(`confirmClosedTabs` returns false until then). An uncertain action refuses every
further effect; a read waits for the action's actual settlement and then runs.
The refusal is enforced at the real effect: synchronously before the one
injection that performs a public action, scroll or registered navigation (after
`refresh`/`current` and N2's ledger preflight), before the fixed credential
mechanics start, and, through N2's `dispatchEffect` hook, before `tabs.update`
in `tab.navigate`, whose raw promise the hook registers as the command's
physical work. A refusal there reaches no browser code, and so does a public
action whose read-only preflight fails or retires before its effect injection
starts: N3 returns the action identity and its record bytes and marks nothing
uncertain. A registered navigation that fails or retires inside N2's
transaction keeps N3's conservative uncertainty, and N2 still treats a failure
after its ledger checkpoint as a stop of that operation's creation.
`settle` waits for those injections, stops observers and
releases isolated document state, including on retained IHG anchors. The composed
executor must also call N2 `end` with the same absolute cleanup deadline before
releasing N1's lease. An uncertain action keeps primitive settlement false across
retries. Only after N2 proves the uncertain tabs closed may the trusted composition
hook `confirmClosedTabs` discard that state. It is not a wire operation and must
never be called merely because cancellation or a deadline occurred.

Synthetic regression tests are `hotel-connector-primitives.test.ts`,
`hotel-connector-primitives-session.test.ts` and, composed through the host,
sessions and executor, `hotel-connector-command-retirement.test.ts`. They execute the serialized injection
functions with synthetic DOM/network data and exercise N1's actual buffer hooks.
They do not establish packaged Chrome, installed-provider, booking or credential
submission acceptance.

## Tab observation and attachment

Tab state is information, not provider or session policy. `tab.state` is a
snapshot and `tab.wait` a readiness wait. The composed executor
(`runtime/executor.ts`) first runs the lifecycle step (create, navigate, adopt,
state or wait). Its result is authoritative, and its own failure or read timeout
propagates unchanged. Document attachment is a separate, optional step under the
same command deadline, less a transport reserve of a quarter of the remaining time
(at most 1 s). If only the attachment's bound runs out, the executor returns the
acquired lifecycle state with `document: null`. That result is inconclusive and
proves no replacement or route departure. Slow attachment therefore never turns a
completed navigation into `effect-unknown`. Cancellation, command or operation
expiry, ownership and every other failure keep their existing outcome.

`attachDocument` runs every nested step under the caller's deadline and signal,
including the wait for the tab's earlier in-flight injections. The identity pin,
the document kernel's `pin` and the readiness probe join the per-tab in-flight set.
A timeout does not cancel Chrome execution. A later attachment or read waits for
that work instead of overlapping it, and a late result binds no handle. `settle`
spends at most half of its budget waiting for earlier work. If that work is still
unsettled, it reports cleanup unconfirmed, so N2 can still confirm closure of the
owned tabs.

Readiness while Chrome reports loading is positive commit evidence only. The
document must not be the one last seen with the tab complete, and its own
`readyState` must be `interactive`. A complete DOM under a loading tab is not
evidence. A newly bound document uses the readiness in the kernel's `pin` reply.
An existing binding is asked through the fixed packaged probe `documentReadyProbe`.
It is a documentIds-targeted read that checks the top frame and current href and
returns only the closed `readyState`. It reads no DOM tree, provider hook, page
text, cookie or identity, and it never re-runs the state-initializing `pin`. A
readiness value is never reused from an earlier attachment. A complete wait polls
lifecycle only and attaches once.

A tab result's `route` is the registered route of the operation's provider that the
visible URL satisfies: the creation or navigation route first, then any other route
of that provider, else `null`. A `null` route is never evidence of an unregistered
page. A registered path whose query, fragment or encoding is rejected is also
`null`. Human presentation keeps its intent-route guard.

Unregistered pages (contract 4c). A client that negotiated
`hotels.tab-unregistered-observation.v1` may send `observeUnregistered: true` on
`tab.state` or `tab.wait`. When the attachment found no document and the route is
`null`, `observeUnregistered` checks whether the owned tab shows a safely parsed URL
at the provider's exact origin. Its path must lie outside every registered navigation
and observation path (`unregisteredPath`). On such a page only the fixed `pin` and
exact-document `ready` probes run, inside the tab's fence and under the command
deadline. Under Chrome loading, the page qualifies only when a newly committed
document, not the one last observed complete, reports DOM `interactive`. With Chrome
complete, the DOM must be `complete`. Before the answer, a fresh pin must name
the same document, ownership is rechecked, and the final Chrome sample must show
the same URL with nothing pending. The result then adds `pageDisposition:
'unregistered'` with `document: null` and `route: null`. That location fact ends an
interactive wait; a complete wait still waits for Chrome complete. No handle is
issued, and no kernel, DOM walk, SDK, fetch, action or identity read runs on the
page. Every inconclusive probe returns the plain state.

Any-page channel (Hotels 1.0). Page knowledge belongs to the harness. A tab result
carries `href`, the full current URL, whenever the tab shows an https page of the
provider's registered origin (`originHref`; never userinfo, absent off-origin, where
the existing ownership refusal applies). Without `observeUnregistered`, a tab on an
unregistered path of that origin binds a document handle with `route: null`. Its
binding rebases on any same-origin URL of the same Chrome document. `dom.read`,
`dom.scroll`, `dom.click`, generic `document.probe` facts and `url.observe`
(`current-document`, with `href` and every query key/value) work on it. Route-bound
authorities, `url.transform`/`url.compare`/`url.navigate` recipes, captures and
credential delivery stay route-bound and refuse it. `tab.create` and `tab.navigate`
without `route` may target any `originHref` URL. With `route`, `routeAllowed` still
applies. A request with `observeUnregistered` keeps the 4c behaviour above.

Omitted timeouts keep the wire defaults: 2.5 s for `tab.state` and
`document.probe`, and 30 s for `tab.wait`. A client that negotiated
`hotels.tab-observation-budget.v1` may explicitly request up to 60 s for those
snapshots, and up to the operation maximum for `tab.wait`. These bounds are listed
in `tabObservationBudget` and `maxTimeoutMs()`. Each remains capped by the original
operation deadline. Public `document.probe` keeps its facts, traversal, refusals
and evidence semantics.

Each attachment writes one worker-local, value-free timing record through
`attachmentSink`. The record holds the phases that actually ran: lifecycle,
attachment, identity, initialization and readiness. Each phase has a bounded
integer duration and a closed outcome label. Records are capped per operation, and
a full cap drops diagnostics, not work. A duration shows time spent waiting on a
phase. It does not explain why Chrome stalled.

## Registry ownership

Provider authority is registered in one module per provider:
`registry/hilton.ts`, `registry/ihg.ts` and `registry/marriott.ts` hold that
provider's routes, authorities and predicates, echoes, identities, SDK recipes,
GraphQL documents, endpoints, private pairs, public-value guards, projection
predicates and URL recipes. `registry/shared.ts` is core: shared types and
helpers, the mandatory exclusions, generic predicates and probe facts, and the
ownership checks. A provider module imports only that shared core and the pure
schema/policy modules, and never names another provider.

`security-registry.ts`, `graphql-registry.ts` and `url-policy.ts` are the core
assemblers. Their exports keep their existing names and types; they merge the
provider modules at load and fail closed if IDs collide, an ID lacks its
provider's `<provider>.`/`<provider>-` prefix, or a module names a route,
origin, endpoint, identity or document it does not own. `contract.ts` reads
provider-specific rules (restricted probe facts, public context, url.observe
sources, presentation keys, retained purposes) from those assemblies, so a
provider change does not edit the contract. Its remaining provider literals are
frozen wire-schema values.

`registry/ownership.json` is the machine-readable table: each provider's
module, origins, `test/connector-<provider>-*.test.ts` namespace and
`test/fixtures/<provider>/` fixture directory, plus the exact provider literals
each core file may still contain. Primitive files awaiting the C1b split are
listed with their current literals, which may shrink but not grow.
`test/connector-registry-ownership.test.ts` enforces the table and seeds
violations to show the assemblers refuse them.
