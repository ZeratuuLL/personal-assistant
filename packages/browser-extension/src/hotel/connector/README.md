# Fixed Hotels primitives

Audience: developers composing the Hotels 1.0 connector. N0's `contract.ts` and
security registry own the wire and authority definitions. The implementation here
is opt-in and is absent from the existing 0.3 worker entry point. Provider page
functions remain migration inputs.

`primitives/executor.ts` exports `HotelPrimitives`, which implements N1's `PrimitiveExecutor` for document reads, sanitized
snapshots, registered SDK/fetch observations, stored proofs, public actions and
bounded waits/scrolling. Compose it with N2's tab executor and N5's credential
executor. After an N2 create/adopt/state operation, `documentForTab` resolves the
owned tab and pins Chrome's exact document ID. Bind N2's tab handle in the same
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
same-operation/document source-to-sink pairs. Observer bodies are capped and yield
only registered finite facts; request credentials never enter observation state.

N1's execution hooks register handles/capture policies and account for retained
private payloads alongside replay/outbound buffers. Fetches reserve capacity before
dispatch. Network observers reserve their maximum concurrent bounded read budget.
Throttling calls and awaits `report429`. Exceptions expose fixed error codes only.

Cancellation races do not prove that Chrome stopped: the executor tracks the
underlying injection separately from its deadline and keeps per-tab serialization
until that work settles. `settle` waits for those injections, stops observers and
releases isolated document state, including on retained IHG anchors. The composed
executor must also call N2 `end` with the same absolute cleanup deadline before
releasing N1's lease. An uncertain action keeps primitive settlement false across
retries. Only after N2 proves the uncertain tabs closed may the trusted composition
hook `confirmClosedTabs` discard that state. It is not a wire operation and must
never be called merely because cancellation or a deadline occurred.

Synthetic regression tests are `hotel-connector-primitives.test.ts` and
`hotel-connector-primitives-session.test.ts`. They execute the serialized injection
functions with synthetic DOM/network data and exercise N1's actual buffer hooks.
They do not establish packaged Chrome, installed-provider, booking or credential
submission acceptance.
