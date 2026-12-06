# Hotels connector transport

Audience: developers integrating the opt-in Hotels 1.0 transport. The primitive
contract and authority registries remain in the parent directory. This directory
is deliberately absent from the 0.3 worker/build entry point and public CLI routes.

`ConnectorTransport` connects to eight ordinary listeners and one reserved
credential listener. `ConnectorSessions` owns logical operations independently of
these sockets. `ConnectorScheduler` admits one sequence per provider site, in FIFO
order, with concurrent progress on other sites. Authentication uses the same queue
and waits for existing leases to finish. Waiting for a free OS listener
is bounded by the CLI admission deadline; site admission fairness starts once the
connector receives the operation. No file lock is acquired or held here.

The private `hotels-connector-v1.json` sidecar contains eight ordinary ports and the
unchanged v2 port as the reserved credential port. It is authenticated with the
existing device token. `client-discovery.ts` only reads/verifies it; the explicit
signing helper returns metadata for a deliberate installer without writing files.
N9 supplies both sidecar and matching private browser configuration. Existing
`connection.json` bytes and native accessor decoding remain unchanged.

Each WebSocket uses loopback, exact Host/Origin/path checks, a single three-second
handshake deadline and role-separated HMAC proofs. Both nonces, slot, lane,
installation/generation, worker epoch and capability/version hellos enter the
transcript. The device token never enters a frame. Ordinary commands are limited
to 64 KiB UTF-8 including framing whitespace; serialized results are limited by
N0's method/envelope budgets. Errors expose fixed codes only.

N4 uses `HotelConnectorClient.connect`, `open`, typed `call`, `resume`, `cancel`
and `finish`. Keep the returned operation reference private. Listener close or
socket loss does not cancel or release the operation. A replacement listener must
explicitly resume with the same client ID, operation tuple and resume proof.
Commands are never automatically resent. A dispatched action with no certain
result reports `effect-unknown`; repeating its action ID returns recorded evidence
or uncertainty without repeating execution. Once an action is uncertain, every
further effect of that operation, on any tab or dispatch path (N3 actions, N2
`tab.navigate`, credential submission), is refused with `effect-unknown`. Until
the uncertain action's actual work settles (its executor task and every raw Chrome
injection it started, reported through `ExecutionContext.physical`), a later
non-local command waits for it within its own deadline and then runs; a read is
not refused once the action has really settled. The local `private.release` and
`private.prove` never wait.

Command retirement (contract 5a). A command's logical lifetime ends at its fixed
deadline (the request end the client sends), whole-operation cancellation or
effect uncertainty; there is no request-level cancellation control. Retirement
never cancels Chrome execution. The session keeps one record per started command
until the real settlement of its task and raw Chrome work; every fence and
permission is derived from those records, never from a snapshot of shared state.
A record holds only flags and value-free settlement tokens (one for the task, one
per raw Chrome promise while it is pending): never a result or a raw reply, so a
polling command retains no historical responses outside the operation's byte
budget. A record's phase is monotonic: `queued` (the executor reported nothing),
`fenced` (it reported a wait for a per-tab execution fence or for an uncertain
action, `ExecutionContext.awaitingFence`), `admitted` (the fence admitted its
read-only preflight, `ExecutionContext.admitted`), `dispatched` (the
effect-dispatch boundary was crossed, `ExecutionContext.dispatching`; a later
fence wait, such as an optional attachment queued behind a retired read, never
leaves it). Uncertainty is checked before pacing, again after that asynchronous
wait, at admission, and finally at the effect-dispatch boundary (`dispatching`:
synchronous, immediately before the one Chrome call that performs the effect,
after every asynchronous preflight such as a tab read, a ledger write or a
document rebase). Only that boundary marks a command dispatched, and crossing it
is the only evidence that an effect was sent. An effect refused at any of these
checks, or one whose executor reported a fence wait or admission and then failed
or retired before the boundary without itself reporting uncertainty, is
positively never dispatched: its action ID is returned and nothing new becomes
uncertain (`effect-unknown` for a refusal, timeout or cancellation for a
retirement, a definite preflight refusal's own code otherwise). An executor that
reported nothing (a direct executor outside this protocol) keeps the
conservative `effect-unknown` for a retired effect, as does a navigation that
N2 retires inside its transaction after the ledger checkpoint. An effect that
fails or retires after the boundary is `effect-unknown`, except that the page
kernel's `stale-handle`, `node-replaced`, `unauthorized-action` and `guard-failed`
refusals prove the action was not claimed and pass through without poisoning the
operation. The raw work an uncertain effect started (an injection, or N2's
`tabs.update` registered by the composed
executor's `dispatchEffect` hook) keeps its settlement fence until Chrome
settles it. Known effects are recorded by a
command's own dispatch and never rolled back. Logical dispatch stays ordered per
operation: a command starts once every earlier command has completed, retired or
yielded while it waits for a fence; the order never joins a retired command's raw
execution. Each wait for a turn is bounded by the waiting command's own deadline
and the operation signal. `private.release` and `private.prove` take no turn at
all: they are local, immediate under exact ownership, and wait for no renderer
work, pacing, cooldown or other command. Handle, capture and result publication
re-check the deadline, signal and operation state synchronously, so a delayed
timer never admits a late result; a late reply also aborts the command's signal,
so its executor discards anything it had accepted. Accounting from a retired
continuation is allowed until cleanup confirms the operation closed, then
ignored. Cleanup freezes dispatch and retires logical work, then waits for
in-flight tasks for at most a quarter of its one absolute deadline before
executor settlement; only the executor's settlement result confirms that
physical execution ended. A credential submission still running keeps cleanup
unconfirmed and the lease held even after owned-tab closure; a later cleanup
confirms once it actually settles. A submission still waiting for its tab's
fence has reached no browser code: it yields the dispatch order and, at its
ticket's expiry, is retired undispatched with nothing uncertain. An expired
attempt ends at its deadline, so a later cleanup makes progress instead of
joining it.

N2/N3 provide a connector-owned `PrimitiveExecutor`: advertise only implemented
capabilities, register owned handles/captured observation policies, account for
retained private payloads, and confirm cleanup or quiescence using the shared
absolute cleanup deadline. A failed/unconfirmed cleanup retains the site fence.
N3 must await `context.report429()` to persist cooldown before finishing a
throttled request. Inputs retained for replay, public replies and private results
share the operation buffer budget. A command's own bytes are charged while it runs
and refunded to a fixed replay record (digests, not payloads) when it settles. A
successful read reply replaced by a refusal (`buffer-exhausted` at delivery or
outbound, or an invalid result) discards its private result through
`discardResult`, so no unreachable capture stays charged. A `buffer-exhausted`
refusal carries a value-free budget diagnostic (stage and KiB counts) to an opted-in
peer. Per-operation metadata and outstanding requests also have fixed caps. The
hotel harness requests one non-renewing 10-minute human-login window per provider
and profile, beginning at the first prompt. The transport's existing maxima
support this request, and the operation deadline allows the full window.

Supply a private connector-local `LeaseStore` (for example a namespaced
`chrome.storage.local` record) before constructing sessions. Acquire persists the
site lease before browser execution. A new worker loads old leases as fences and
uses a fresh epoch, refusing old operations with `effect-unknown`. Only the trusted
lifecycle callback `settleRecovered` may clear a fence after proving quiescence.
Cooldowns survive worker restarts. The store is deliberately independent of N2's
tab ledger; neither record alone proves that a tab can be adopted or closed.

The reserved lane authenticates and remains available under ordinary saturation.
It cannot open operations or use ordinary resume. N5 must first authenticate its
sealed worker channel and authorize a specific active exclusive operation using
`authorizeCredentialPeer`; this hook is not a wire command. Pairing, sealing,
credential execution and receipts remain N5 responsibilities.

The fixture tests use actual loopback WebSockets plus injected browser mechanics
and durable in-memory journals. They exercise multi-socket and worker-instance
restart behavior; packaged Chrome suspension, installation/cutover and live hotel
outcomes remain the later integration gates.
