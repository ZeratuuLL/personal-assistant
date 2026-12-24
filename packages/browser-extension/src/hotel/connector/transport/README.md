# Hotels connector transport

This directory carries the hotel connector's authenticated loopback transport and
its operation sessions. The wire core and `operation.*` methods are in
`../core-contract.ts`. The `primitive` method's frames are in `primitive.ts`: each
ordinary listener is one source lane with one verified policy and its own
executor, which `../runtime/primitive-service.ts` supplies. Nothing here reads a
page or holds provider knowledge.

## Listeners and admission

`ConnectorTransport` connects to every listener the discovery names: eight
ordinary slots, the shared credential slot (the legacy port) and, when the
discovery has them, one reserved credential slot per source (`wire.ts`). Ordinary
slots are dealt to sources round-robin, so one source's busy listeners never take
another's. A source's credential listener is authorized only for that source.
`ConnectorSessions` owns logical operations independently of these sockets.
`ConnectorScheduler` admits one sequence per provider site, in FIFO order, with
concurrent progress on other sites. Authentication uses the same queue and waits
for existing leases to finish. Waiting for a free OS listener is bounded by the
client's admission deadline; site admission fairness starts once the connector
receives the operation. With `hotels.admission-events.v1`, an ordinary peer also
receives its operations' extension-tier admission spans for the request trace. No
file lock is acquired or held here.

The private `hotels-connector-v1.json` sidecar names these ports and is
authenticated with the existing device token. The harness's `client-discovery.ts`
only reads and verifies it. Only the deliberate installer writes it
(`../release/sidecar.ts`). Existing
`connection.json` bytes and native accessor decoding remain unchanged.

Each WebSocket uses loopback, exact Host/Origin/path checks, a three-second
handshake deadline from socket open, and a ten-second CONNECTING deadline after
which the slot is redialled, and role-separated HMAC proofs. Both nonces, slot, lane,
installation/generation, worker epoch and capability/version hellos enter the
transcript. The device token never enters a frame. Ordinary commands are limited
to 64 KiB UTF-8 including framing whitespace. Serialized results are limited by
the method and envelope budgets in `../core-contract.ts`. Errors expose fixed codes
only.

## Operations

The harness uses `HotelConnectorClient.connect`, `open`, typed `call`, `resume`,
`cancel` and `finish`. Keep the returned operation reference private. Listener
close or socket loss does not cancel or release the operation. A replacement
listener must explicitly resume with the same client ID, operation tuple and
resume proof. Commands are never automatically resent.

The session answers the `operation.*` methods itself, holds the site lease and
reports cleanup on close and cancel. In this build the composed executor
(`../runtime/composition.ts`, `coreRuntime`) serves no other method. Browser work
reaches Chrome only through the `primitive` method on the listener's lane, outside
the session's command records. That lane's executor
([`../../../primitives/executor.ts`](../../../primitives/executor.ts)) enforces its
own bounds. A grant admits at most eight commands in flight. A dispatched effect
whose outcome is unknown marks the grant uncertain, and an uncertain grant refuses
credential fills. Closing a grant closes its tabs and reports whether that cleanup
was confirmed. The harness closes the grant before the operation, and an
unconfirmed result is `cleanup-unconfirmed`. Closing the listener disposes its
lane executor.

## Command records (contract 5a)

`session.ts` still implements contract 5a for an executor whose contract set has
effect methods. The current build's executor has none, and no automated test
exercises these rules. A command's logical lifetime ends at its fixed
deadline, at whole-operation cancellation or at effect uncertainty. There is no
request-level cancellation, and retirement never cancels Chrome execution.

The session keeps one record per started command until its task and any raw Chrome
work it reported (`ExecutionContext.physical`) actually settle. Every fence and
permission comes from those records, never from a snapshot of shared state. A
record holds only flags and value-free settlement tokens, never a result. Its
phase is monotonic:

- `queued`: the executor reported nothing.
- `fenced`: it waits for a per-tab execution fence (`awaitingFence`).
- `admitted`: the fence admitted its read-only preflight (`admitted`).
- `dispatched`: it crossed the effect-dispatch boundary (`dispatching`).

The effect-dispatch boundary is called synchronously immediately before the one
Chrome call that performs the effect. Crossing it is the only evidence that an
effect was sent. Uncertainty is checked before pacing, after that wait, at
admission and at the boundary. An effect refused at any check, or one that fails
or retires before the boundary without reporting uncertainty, was never
dispatched: its action ID is returned and nothing becomes uncertain. An executor
that reported no phase keeps the conservative `effect-unknown` for a retired
effect. An effect that fails or retires after the boundary is `effect-unknown`.
The exceptions are `stale-handle`, `node-replaced`, `unauthorized-action` and
`guard-failed`, which prove the action was not claimed. Repeating an uncertain
action's ID returns recorded evidence or uncertainty without running it again.
Once an action is uncertain, every further effect of the operation is refused
with `effect-unknown`. A later non-local command waits, within its own deadline,
until the uncertain action's work has really settled. The local `private.release`
and `private.prove` never wait and take no turn.

Logical dispatch stays ordered per operation, and each wait for a turn is bounded
by the waiting command's deadline and the operation signal. Handle, capture and
result publication re-check the deadline, signal and operation state
synchronously, so a late result is never admitted. Cleanup freezes dispatch,
retires logical work, then waits for in-flight tasks for at most a quarter of its
one absolute deadline before executor settlement. Only the executor's settlement
result confirms that physical execution ended.

## Executor contract and budgets

An executor supplied to the sessions must advertise only implemented capabilities,
register owned handles and captured observation policies, account for retained
private payloads, and confirm cleanup or quiescence within the shared absolute
cleanup deadline. A failed or unconfirmed cleanup retains the site fence. It must
await `context.report429()` to persist a cooldown before finishing a throttled
request. Inputs retained for replay, public replies and private results share the
operation buffer budget. A command's own bytes are charged while it runs and
refunded to a fixed replay record (digests, not payloads) when it settles. A read
reply replaced by a refusal discards its private result through `discardResult`.
A `buffer-exhausted` refusal carries a value-free budget diagnostic (stage and KiB
counts) to an opted-in peer. Per-operation metadata and outstanding requests have
fixed caps. The harness requests one non-renewing 10-minute human-login window per
provider and profile, beginning at the first prompt; the operation maxima allow
the full window.

## Leases

Supply a private connector-local `LeaseStore` (the build uses a namespaced
`chrome.storage.local` record) before constructing sessions. Acquiring persists the
site lease before browser execution. A new worker loads old leases as fences and
uses a fresh epoch, refusing old operations with `effect-unknown`. Only the
lifecycle callback `settleRecovered` may clear a recovered fence, after the
executor's `quiesceRecovered` check. The build's executor has no such hook,
because nothing of it outlives a worker. Cooldowns survive worker restarts. A lease record
alone never proves that a tab can be adopted or closed.

## Reserved credential lane

The reserved lane authenticates and stays available under ordinary saturation. It
cannot open operations or use ordinary resume. It answers only prepared credential
entries from the pinned worker, on the source's own reserved listener; see the
[credential channel](../credentials/README.md).

## Tests

No automated test covers the transport; real end-to-end runs cover it.
