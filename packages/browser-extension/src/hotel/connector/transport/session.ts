import type {CredentialTicket} from '../pairing.js';
import {bounds, budgetDiagnostic, cleanupTabsSchema, coreContract, jsonDigest, observationDigest, operationMethods as sessionMethods, ownsHandle,
    type CapturedPolicy, type ContractSet, type ErrorCode, type Handle, type HandleBinding, type OperationParams,
    type CleanupObservation, type HumanPresentationEvent, type OperationOwner, type PresentationObservation, type WireCommand as Command, type WireReply as Reply} from '../core-contract.js';
type Method = string;
/** A captured-result policy of the executor's contract set; the session keeps it by result handle. */
type CapturedObservationPolicy = CapturedPolicy;
// The executor-facing shapes: validated by, and narrowed to, the executor's own contract set.
type ExecutorCommand = Command & {method: any; params?: any};
type ExecutorCapture = CapturedPolicy & {[key: string]: any};
import {jsonBytes} from '../schema.js';
import {ConnectorScheduler, type AdmissionObserver, type Purpose, type Site} from './scheduler.js';
import {ConnectorError, fixedFailure, randomHex, type Lane} from './wire.js';

/** `refusalDiagnostic`: the peer's hello opted in to the 2.7.1 error diagnostic (contract.ts acceptsRefusalDiagnostic).
 * `source`: a credential listener reserved for one site; such a peer is authorized only for that site's operations. */
export interface Peer {id: string; clientId: string; lane: Lane; source?: Site; refusalDiagnostic?: boolean; presentationObservation?: boolean; presentationEvents?: boolean; cleanupObservation?: boolean; cleanupTabsObservation?: boolean; admissionEvents?: boolean}
export interface ExecutionContext {
    /** Passive, command-local presentation evidence; never authorization. */
    presentation?(stage: 'attempted' | 'acknowledged'): void;
    owner: OperationOwner; provider: Site; deadline: number; signal: AbortSignal;
    bindHandle(binding: Omit<HandleBinding, 'owner' | 'provider'>): void;
    /** `policy`: the executor's own contract set's captured-result policy (the session keeps it opaque). */
    capture(policy: ExecutorCapture): void;
    retainPrivateBytes(bytes: number): void;
    /** Captures nothing can read again: a replaced document's (the handle bindings stay),
     * or one explicitly retired by private.release (N1 then deletes that binding). */
    releaseCaptures?(ids: readonly string[]): void;
    report429(retryAfterMs?: number): Promise<void>;
    /** Contract 5a: this command now waits for a per-tab execution fence (an earlier, possibly
     * retired, injection on its tab has not settled). The operation's dispatch order no longer
     * waits for it; it still retires at its own deadline or cancellation. Before any dispatch it
     * also records that nothing has reached Chrome. Optional for direct callers. */
    awaitingFence?(): void;
    /** Contract 5a: the command passed its per-tab fence and may run its read-only preflight. An
     * effect whose operation is already uncertain is refused here, before that preflight
     * (effect-unknown, never dispatched). Optional for direct callers. */
    admitted?(): void;
    /** Contract 5a: the effect-dispatch boundary. Called synchronously immediately before the one
     * Chrome call that performs this command's effect, after every asynchronous preflight: it
     * refuses if the operation has become uncertain meanwhile (effect-unknown, never dispatched,
     * action identity returned) and otherwise records the dispatch, from which point the command
     * is dispatched whatever it waits for later. An effect retired while still fenced is refused
     * as never dispatched (no effect-unknown, no consumed action identity). */
    dispatching?(): void;
    /** Raw Chrome work this command started. The session keeps an uncertain action's fence until
     * this actually settles, not merely until the executor's bounded result. */
    physical?(pending: Promise<unknown>): void;
    /** An earlier dispatched effect of this operation is uncertain: further effects are refused. */
    uncertain?(): boolean;
}
/** These callbacks are connector-owned browser code, never supplied by the CLI.
 * settle must confirm that effects have ended and resources are closed/quiesced.
 * Its absolute deadline also governs any nested cleanup. */
export interface PrimitiveExecutor {
    capabilities: readonly string[];
    /** The method table this executor serves; omitted: the core `operation.*` set. */
    contract?: ContractSet;
    /** Internal notification once a new operation obtains admission; never resume/replay. */
    opened?(owner: OperationOwner, provider: Site): void;
    /** `command` has passed the executor's own contract set (`contract`), whose types the executor narrows it to. */
    execute(command: ExecutorCommand, context: ExecutionContext): Promise<unknown>;
    settle(owner: OperationOwner, deadline: number, observe?: (cleanup: CleanupObservation['cleanup'], tabs?: CleanupObservation['tabs']) => void): Promise<boolean>;
    /** Drop one private result whose reply never reaches the client (replaced by a refusal): its
     * capture and bytes, idempotently. Returns the operation's new private-byte total (retained
     * bytes plus outstanding reservations), or undefined when the executor holds no such state. */
    discardResult?(owner: OperationOwner, resultId: string): number | undefined;
}
interface RecordEntry {fingerprint: string; reply?: Reply; pending: Promise<Reply>}
/** Contract 5a: the lifecycle of one started command, kept until the real settlement of the
 * work it started. Every fence and permission below is derived from these records and the two
 * monotonic operation flags, never from a snapshot of operation-wide state. */
interface CommandState {
    present?: (event: HumanPresentationEvent, headroom: number) => void;
    observationEnabled?: boolean;
    presentation?: PresentationObservation['presentation'];
    observationFrozen?: boolean;
    readonly method: Method;
    /** An `effect-unknown-after-dispatch` method. */
    readonly effect: boolean;
    /** private.release / private.prove: local and immediate, outside the dispatch order. */
    readonly local: boolean;
    /** Monotonic. `queued`: the executor reported nothing yet (a direct executor may never report;
     * its retired effect stays conservatively uncertain). `fenced`: the command reported a wait
     * for a per-tab fence (or waits for the uncertain-action fence), nothing reached Chrome.
     * `admitted`: the fence admitted its read-only preflight, nothing reached Chrome yet.
     * `dispatched`: the effect-dispatch boundary was crossed (`dispatching`), the only evidence
     * that an effect was sent; a later fence wait (an optional attachment behind a retired read)
     * never leaves it. */
    phase: 'queued' | 'fenced' | 'admitted' | 'dispatched';
    /** A dispatched effect whose outcome is unknown. */
    uncertain: boolean;
    /** An effect refused at its dispatch boundary because the operation had become uncertain
     * meanwhile: nothing reached Chrome. */
    refused: boolean;
    /** Value-free settlement of the executor task once started, and of each raw Chrome promise
     * it reported (`physical`) while that promise is still pending. A record holds settlement
     * tokens and flags only, never a result or a raw reply: the operation's byte budget alone
     * accounts for retained payloads. */
    task?: Promise<void>; readonly pending: Set<Promise<void>>;
    /** The task has settled (its raw work may still be pending). */
    done: boolean;
    /** Resolves once the task and every raw promise it reported have settled; the record is then
     * dropped from the operation. Never rejects. */
    settled?: Promise<void>;
}
/** The value-free settlement of `work`: resolves once it settles, with neither its value nor its reason. */
const settlementOf = (work: Promise<unknown>): Promise<void> => Promise.resolve(work).then(() => {}, () => {});
/** Page-kernel refusals returned before its action ID is claimed. The injection was dispatched,
 * but these codes prove that the requested page effect did not run. */
const definiteEffectRefusals: ReadonlySet<ErrorCode> = new Set(['stale-handle', 'node-replaced', 'unauthorized-action', 'guard-failed']);
type CleanupResult = {complete: true; cleanup: 'complete'} | {complete: false; cleanup: Exclude<CleanupObservation['cleanup'], 'complete'>; tabs?: CleanupObservation['tabs']};
const cleanupComplete = (): CleanupResult => ({complete: true, cleanup: 'complete'});
const cleanupFailed = (cleanup: Exclude<CleanupObservation['cleanup'], 'complete'>, tabs?: CleanupObservation['tabs']): CleanupResult => ({complete: false, cleanup, ...(cleanup === 'tabs-unconfirmed' && tabs !== undefined ? {tabs} : {})});
interface Operation {
    owner: OperationOwner; provider: Site; purpose: Purpose; deadline: number; proof: string; peers: Map<Lane, string>;
    state: 'queued' | 'active' | 'cancelling' | 'settling' | 'closed'; controller: AbortController;
    admitted: Promise<void>; leased: boolean; timer: ReturnType<typeof setTimeout>;
    records: Map<string, RecordEntry>; actions: Map<string, {fingerprint: string; reply?: Reply}>;
    handles: Map<string, HandleBinding>; captures: Map<string, CapturedObservationPolicy>;
    /** Every started command whose task or raw Chrome work has not settled (contract 5a): the
     * pending-work registry, the credential-settlement obligation and the uncertain-action fence
     * are read from here. */
    commands: Set<CommandState>; serial: Promise<unknown>;
    cleanup?: Promise<CleanupResult>; attempt?: Promise<CleanupResult>; cleanupComplete: boolean;
    publicBytes: number; privateBytes: number; captureBytes: number;
    /** Monotonic until closure: a dispatched effect of this operation is uncertain (every further
     * effect is refused) / an action-bearing effect was actually dispatched (never rolled back). */
    unknown: boolean; effects: boolean;
    humanDeadline?: number;
    /** Where this operation's extension-tier admission spans go: the ordinary peer that opened or last resumed it. */
    admission?: AdmissionObserver;
}
const operationKey = (owner: OperationOwner) => owner.clientId + ':' + owner.operationId;
/** A digest, never the payload: a repeated request ID or action ID is compared by it. */
const fingerprint = (c: Command) => jsonDigest([c.method, c.params]);
/** What a settled command still holds for replay protection: its request ID, the fingerprint
 * digest and the record entry (plus its kept reply, charged separately). Its own payload copies
 * are refunded at settlement. */
const settledRecordBytes = 512;
type Budget = Pick<Operation, 'publicBytes' | 'privateBytes' | 'captureBytes'>;
const exhausted = (stage: Parameters<typeof budgetDiagnostic>[0], op: Budget, request: number) => new ConnectorError('buffer-exhausted', budgetDiagnostic(stage, op, request));
/** The wire error for this peer: the closed diagnostic only to a peer that opted in, else code-only. */
export const peerFailure = (peer: Pick<Peer, 'refusalDiagnostic'>, error: unknown): ReturnType<typeof fixedFailure> => {
    const failure = fixedFailure(error);
    return peer.refusalDiagnostic === true ? failure : {code: failure.code};
};
/** The final delivery boundary: whichever peer started the request, a reply handed to this
 * receiving peer (resolved or a joined pending one) keeps its diagnostic only if this peer opted in. */
export const replyForPeer = (peer: Pick<Peer, 'refusalDiagnostic' | 'presentationObservation' | 'cleanupObservation' | 'cleanupTabsObservation'>, reply: Reply): Reply => {
    if (reply.ok && peer.cleanupTabsObservation !== true && reply.cleanupObservation?.tabs !== undefined) reply = {...reply, cleanupObservation: {cleanup: reply.cleanupObservation.cleanup}};
    if (reply.ok && peer.cleanupObservation !== true && Object.hasOwn(reply, 'cleanupObservation')) {
        const {cleanupObservation: _cleanup, ...legacy} = reply; reply = legacy as Reply;
    }
    if (peer.presentationObservation !== true && Object.hasOwn(reply, 'observation')) {
        const {observation: _observation, ...legacy} = reply;
        reply = legacy as Reply;
    }
    return reply.ok || peer.refusalDiagnostic === true || !Object.hasOwn(reply.error, 'diagnostic') ? reply : {...reply, error: {code: reply.error.code}} as Reply;
};
const errorReply = (c: Command, error: ErrorCode | ReturnType<typeof fixedFailure>): Reply => ({protocol: 1, requestId: c.requestId, owner: c.owner, method: c.method, ok: false, error: typeof error === 'string' ? {code: error} : error} as Reply);
const successReply = (c: Command, result: unknown): Reply => ({protocol: 1, requestId: c.requestId, owner: c.owner, method: c.method, ok: true, result} as Reply);
export const sessionCapabilities = Object.values(sessionMethods).map(policy => policy.capability);

/** Socket-independent state. A new worker always has a new epoch: no replay of
 * old actions, handles or operation.open is possible after lost memory. */
export class ConnectorSessions {
    readonly epoch = randomHex();
    readonly capabilities: string[];
    private readonly operations = new Map<string, Operation>();
    private readonly seen = new Set<string>();
    private stopped = false;
    /** The method table this session validates with: the executor's contract set, else the core
     * `operation.*` set (the new build). */
    private readonly contract: ContractSet;
    constructor(readonly scheduler: ConnectorScheduler, private readonly executor: PrimitiveExecutor) {
        this.contract = executor.contract ?? coreContract;
        this.capabilities = [...new Set([...sessionCapabilities, ...executor.capabilities])];
    }
    detach(peer: Peer): void {
        for (const op of this.operations.values()) if (op.peers.get(peer.lane) === peer.id) op.peers.delete(peer.lane);
    }
    /** N5 calls this only after sealed, operation-bound worker authorization.
     * Merely authenticating on the reserved listener grants no operation access. */
    authorizeCredentialPeer(peer: Peer, owner: OperationOwner): void {
        const op = this.operations.get(operationKey(owner));
        if (peer.lane !== 'credential' || owner.epoch !== this.epoch || peer.clientId !== owner.clientId || !op || op.purpose === 'search' || op.state !== 'active' ||
            peer.source !== undefined && peer.source !== op.provider) throw new ConnectorError('ownership-mismatch');
        op.peers.set('credential', peer.id);
    }
    /** N5 supplies only a verified signed ticket. This is deliberately not a
     * wire command. Bind the ticket to the existing document and exclusive lease. */
    authorizeCredentialTicket(peer: Peer, ticket: CredentialTicket, document: Handle): void {
        const op = this.operations.get(operationKey(ticket.owner));
        if (!op) throw new ConnectorError('ownership-mismatch');
        const binding = op.handles.get(document.id);
        if (op.provider !== ticket.provider || ticket.expiresAt > op.deadline || ticket.expiresAt <= Date.now() ||
            document.kind !== 'document' || !binding || !ownsHandle(op.owner, document, binding)) throw new ConnectorError('ownership-mismatch');
        if (op.handles.has(ticket.ticket.id)) throw new ConnectorError('effect-unknown');
        if (op.handles.size >= bounds.handlesPerOperation) throw new ConnectorError('buffer-exhausted');
        // Reserve bounded hello/envelope/cleartext memory in the operation's
        // aggregate budget. N3 sets privateBytes independently, so keep this
        // fixed reservation with the replay/metadata allocation until close.
        const reservation = 2 * bounds.commandBytes;
        if (op.publicBytes + op.privateBytes + op.captureBytes + reservation > bounds.operationBufferedBytes) throw new ConnectorError('buffer-exhausted');
        this.authorizeCredentialPeer(peer, ticket.owner);
        op.publicBytes += reservation;
        op.handles.set(ticket.ticket.id, {...binding, handle: ticket.ticket});
    }
    /** Include the serialized frame and socket backlog in the operation budget.
     * A cached result is not permission to allocate another oversized envelope. */
    outbound(reply: Reply, bufferedBytes: number, peer: Pick<Peer, 'refusalDiagnostic' | 'presentationObservation' | 'cleanupObservation' | 'cleanupTabsObservation'> = {}): Reply {
        const op = this.operations.get(operationKey(reply.owner));
        const size = jsonBytes(reply);
        if (op && op.publicBytes + op.privateBytes + op.captureBytes + bufferedBytes + size > bounds.operationBufferedBytes) {
            const failure = fixedFailure(exhausted('outbound', op, bufferedBytes + size));
            this.discardUnreachable(op, reply);
            return replyForPeer(peer, {protocol: 1, requestId: reply.requestId, owner: reply.owner, method: reply.method, ok: false, error: failure} as Reply);
        }
        return replyForPeer(peer, reply);
    }
    /** A successful fetch.read/sdk.read reply that will not reach the client carries the only
     * reference to its new private result: drop that capture everywhere (executor capture and
     * bytes, this session's policy copy and handle binding). Idempotent; never throws. */
    private discardUnreachable(op: Operation, reply: Reply): void {
        if (!reply.ok || (reply.method !== 'fetch.read' && reply.method !== 'sdk.read')) return;
        const id = (reply.result as {result?: Handle} | undefined)?.result?.id;
        if (typeof id !== 'string') return;
        const prior = op.captures.get(id);
        if (prior) { op.captureBytes -= jsonBytes(prior); op.captures.delete(id); }
        op.handles.delete(id);
        try {
            const total = this.executor.discardResult?.({...op.owner}, id);
            if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 && !op.cleanupComplete) op.privateBytes = total;
        } catch { /* accounting only */ }
    }
    private state(op: Operation) { return {state: op.state, deadline: op.deadline, creationStopped: op.state !== 'active'}; }
    /** `admission`: where an operation this peer opens or resumes sends its extension-tier admission spans. */
    async dispatch(peer: Peer, value: unknown, present?: (event: HumanPresentationEvent, headroom: number) => void, admission?: AdmissionObserver): Promise<Reply> {
        if (!this.contract.commandSchema.check(value)) throw new ConnectorError(jsonBytes(value) > bounds.commandBytes ? 'oversized' : 'invalid-input');
        const command = structuredClone(value);
        let reply: Reply;
        try { reply = await this.accept(peer, command, present, admission); } catch (error) { reply = errorReply(command, fixedFailure(error)); }
        return replyForPeer(peer, reply);
    }
    private async accept(peer: Peer, c: Command, present?: (event: HumanPresentationEvent, headroom: number) => void, admission?: AdmissionObserver): Promise<Reply> {
        if (this.stopped) throw new ConnectorError('effect-unknown');
        if (c.owner.clientId !== peer.clientId) throw new ConnectorError('ownership-mismatch');
        if (c.owner.epoch !== this.epoch) throw new ConnectorError('effect-unknown');
        if (!this.contract.inputSchemas[c.method]!.check(c.params)) throw new ConnectorError('invalid-input');
        let op = this.operations.get(operationKey(c.owner));
        if (c.method === 'operation.open' && !op) {
            if (peer.lane !== 'ordinary') throw new ConnectorError('unauthorized-action');
            op = this.open(peer, c, admission);
        }
        if (!op) throw new ConnectorError('effect-unknown');
        if (c.method === 'operation.resume') {
            if (peer.lane !== 'ordinary') throw new ConnectorError('unauthorized-action');
            const supplied = (c.params as OperationParams<'operation.resume'>).resumeProof;
            let difference = 0;
            for (let i = 0; i < op.proof.length; i++) difference |= op.proof.charCodeAt(i) ^ supplied.charCodeAt(i);
            if (difference) throw new ConnectorError('ownership-mismatch');
            if (!this.contract.resolveDeadline(c.method, Date.now(), op.deadline, c.deadline, c.timeoutMs)) throw new ConnectorError(c.deadline <= Date.now() || op.deadline <= Date.now() ? 'timeout' : 'invalid-input');
            op.peers.set(peer.lane, peer.id); op.admission = admission; return successReply(c, this.state(op));
        }
        if (op.peers.get(peer.lane) !== peer.id) throw new ConnectorError('ownership-mismatch');
        const context = {capabilities: this.capabilities, provider: op.provider, now: Date.now(), operationDeadline: op.deadline,
            owner: op.owner, lane: peer.lane, lease: op.purpose === 'search' ? 'site-sequence' as const : 'exclusive-auth' as const};
        const validation = this.contract.validateCommand(c, context);
        if (!validation.ok) throw new ConnectorError(validation.code);
        if (c.method === 'operation.state') return successReply(c, this.state(op));
        if (c.method === 'operation.cancel' || c.method === 'operation.close') {
            const result = await this.finish(op, validation.deadline);
            const reply = successReply(c, c.method === 'operation.close' ? {closed: true, cleanup: result.complete ? 'complete' : 'unconfirmed'} :
                {cancelled: true, effects: op.unknown ? 'unknown' : op.effects ? 'known' : 'none', cleanup: result.complete ? 'complete' : 'unconfirmed'});
            return peer.cleanupObservation === true ? {...reply, cleanupObservation: {cleanup: result.cleanup, ...(!result.complete && peer.cleanupTabsObservation === true && result.tabs !== undefined ? {tabs: result.tabs} : {})}} as Reply : reply;
        }
        const previous = op.records.get(c.requestId);
        if (previous) {
            if (previous.fingerprint !== fingerprint(c)) throw new ConnectorError('invalid-input');
            return previous.reply ?? (this.contract.methods[c.method]!.cancellation === 'effect-unknown-after-dispatch' ? errorReply(c, 'effect-unknown') : previous.pending);
        }
        if (op.records.size >= bounds.handlesPerOperation) throw new ConnectorError('buffer-exhausted');
        if (op.state !== 'active' && !(c.method === 'operation.open' && op.state === 'queued')) throw new ConnectorError('cancelled');
        // Charge command plus request/action fingerprints conservatively while the command runs;
        // these are payloads too, even when the executor ultimately rejects the input. Refunded to
        // settledRecordBytes once the command settles (delivery below).
        const retainedCommandBytes = jsonBytes(c) * 3;
        if (op.publicBytes + op.privateBytes + op.captureBytes + retainedCommandBytes + 1024 > bounds.operationBufferedBytes) throw exhausted('command', op, retainedCommandBytes + 1024);
        op.publicBytes += retainedCommandBytes;
        const selected = op;
        const entry: RecordEntry = {fingerprint: fingerprint(c), pending: Promise.resolve(undefined as unknown as Reply)};
        op.records.set(c.requestId, entry);
        // Contract 5a: ordered logical dispatch per operation. A command starts once every
        // earlier command of this operation has completed, retired (deadline, cancellation)
        // or yielded while it waits for a fence (a per-tab execution fence, or the settlement
        // of an uncertain action); the order never joins a retired command's raw execution
        // (the pending-work registry op.commands is separate). Every wait for a turn is
        // bounded by the waiting command's own deadline and the operation signal: a queued
        // command retires without dispatch. Local release/proof take no turn at all: they
        // wait for no renderer work, pacing or other command.
        const predecessors = selected.serial;
        const record: CommandState = {method: c.method, present: peer.lane === 'ordinary' && peer.presentationEvents === true ? present : undefined, observationEnabled: c.method === 'human.wait' && (peer.presentationObservation === true || peer.presentationEvents === true), effect: this.contract.methods[c.method]!.cancellation === 'effect-unknown-after-dispatch',
            local: c.method === 'private.release' || c.method === 'private.prove', phase: 'queued', uncertain: false, refused: false, pending: new Set(), done: false};
        let yielded!: () => void;
        const yieldPoint = new Promise<void>(resolve => { yielded = resolve; });
        const run = async (): Promise<Reply> => {
            try {
                if (!record.local) await this.turn(predecessors, validation.deadline, selected.controller.signal);
                await selected.admitted;
                if (selected.controller.signal.aborted) throw new ConnectorError('cancelled');
                if (c.method === 'operation.open') return successReply(c, {owner: selected.owner, resumeProof: selected.proof, deadline: selected.deadline});
                // A further effect is refused in execute() instead of waiting.
                if (!record.local && !record.effect) await this.uncertainFence(selected, record, validation.deadline, yielded);
                return await this.execute(selected, c, validation.deadline, record, yielded);
            } catch (error) { return errorReply(c, fixedFailure(error)); }
        };
        // Controls/resume bypass this chain so cancellation can abort pending work.
        // A read's reply is not kept for replay: the fingerprint stays, and a
        // repeated request ID is refused instead of answered from memory. While
        // the read runs, a duplicate joins it; once settled, the record holds
        // only the refusal, so no reply body stays reachable from it.
        const read = this.contract.methods[c.method]!.cancellation === 'stop-read';
        // Include admission/turn waits that have no executor command record yet.
        const delivery = run().then(reply => {
            record.observationFrozen = true;
            if (record.observationEnabled) reply = {...reply, observation: {presentation: record.presentation ?? 'not-observed'}} as Reply;
            // Settled: the command's payload copies are no longer held; keep only its record.
            selected.publicBytes -= retainedCommandBytes - Math.min(retainedCommandBytes, settledRecordBytes);
            const size = jsonBytes(reply);
            if (selected.publicBytes + selected.privateBytes + selected.captureBytes + size + 1024 > bounds.operationBufferedBytes) {
                const failure = fixedFailure(exhausted('reply', selected, size + 1024));
                this.discardUnreachable(selected, reply);
                reply = errorReply(c, failure);
            }
            else if (!read) selected.publicBytes += size;
            entry.reply = read ? errorReply(c, 'invalid-input') : reply;
            if (read) { entry.pending = Promise.resolve(entry.reply); selected.publicBytes += jsonBytes(entry.reply); }
            return reply;
        });
        entry.pending = delivery;
        // A retired or uncertain result may be returned before browser execution settles.
        // Physical exclusion stays with the executor's per-tab fences and the command records
        // (op.commands, which also carry the uncertain-action fence); the logical order only
        // sequences command starts.
        if (!record.local) selected.serial = Promise.all([predecessors, Promise.race([delivery, yieldPoint])]).then(() => {}, () => {});
        return delivery;
    }
    /** The operation fence of an uncertain action (contract 5a): a later non-local command starts
     * only once the task and every raw Chrome promise of each uncertain action have actually
     * settled, within its own deadline. It does not hold the dispatch order while it waits, and
     * it has reached no browser code (a retired effect would be never dispatched). */
    private async uncertainFence(op: Operation, record: CommandState, deadline: number, yielded: () => void): Promise<void> {
        for (;;) {
            const pending = [...op.commands].filter(c => c !== record && c.uncertain && c.settled);
            if (!pending.length) return;
            if (record.phase === 'queued') record.phase = 'fenced';
            yielded();
            await this.turn(Promise.all(pending.map(c => c.settled)), deadline, op.controller.signal);
        }
    }
    /** Real settlement of a started command: its task, then every raw Chrome promise it reported
     * (raw work is reported only while the task runs; re-checked after each wait). Never rejects. */
    private async settlement(record: CommandState): Promise<void> {
        await record.task;
        record.done = true;
        while (record.pending.size) await Promise.all([...record.pending]);
    }
    /** Wait for this command's turn in the operation's logical dispatch order, within its own
     * deadline and the operation signal. */
    private async turn(previous: Promise<unknown>, deadline: number, signal: AbortSignal): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let abort = () => {};
        try {
            await Promise.race([previous, new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new ConnectorError('timeout')), Math.max(0, deadline - Date.now()));
                abort = () => reject(new ConnectorError('cancelled'));
                signal.addEventListener('abort', abort, {once: true});
                if (signal.aborted) abort();
            })]);
        } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
        if (signal.aborted) throw new ConnectorError('cancelled');
        if (Date.now() >= deadline) throw new ConnectorError('timeout');
    }
    private open(peer: Peer, c: Command, admission?: AdmissionObserver): Operation {
        if (this.seen.has(operationKey(c.owner))) throw new ConnectorError('effect-unknown');
        if (this.seen.size >= 65536) throw new ConnectorError('buffer-exhausted');
        const p = c.params as OperationParams<'operation.open'>, now = Date.now();
        const validation = this.contract.validateCommand(c, {capabilities: this.capabilities, provider: p.provider, now, operationDeadline: c.deadline, owner: c.owner, lane: peer.lane, lease: p.purpose === 'search' ? 'site-sequence' : 'exclusive-auth'});
        if (!validation.ok) throw new ConnectorError(validation.code);
        for (const [key, old] of this.operations) if (old.state === 'closed' && old.deadline <= now) this.operations.delete(key);
        if (this.operations.size >= 128) throw new ConnectorError('buffer-exhausted');
        const deadline = Math.min(c.deadline, now + (p.durationMs ?? bounds.operationDefaultMs));
        const controller = new AbortController();
        const op: Operation = {owner: {...c.owner}, provider: p.provider, purpose: p.purpose, deadline, proof: randomHex(32), peers: new Map([[peer.lane, peer.id]]),
            state: 'queued', controller, admitted: Promise.resolve(), leased: false, timer: setTimeout(() => { void this.finish(op, Date.now() + bounds.cleanupDefaultMs); }, Math.max(1, deadline - now)),
            records: new Map(), actions: new Map(), handles: new Map(), captures: new Map(), commands: new Set(), serial: Promise.resolve(), cleanupComplete: false, publicBytes: 0, privateBytes: 0, captureBytes: 0, unknown: false, effects: false, admission};
        this.operations.set(operationKey(c.owner), op);
        this.seen.add(operationKey(c.owner));
        const admissionDeadline = Math.min(validation.deadline, now + (p.admissionMs ?? bounds.admissionDefaultMs));
        // An earlier same-site operation whose cleanup was unconfirmed is retried first;
        // the scheduler still grants this lease only after that one is released.
        // That wait is bounded by this admission's own deadline and cancellation.
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        const retried = Promise.race([this.retryCleanup(p.provider), new Promise<void>(resolve => {
            retryTimer = setTimeout(resolve, Math.max(0, admissionDeadline - Date.now()));
            controller.signal.addEventListener('abort', () => resolve(), {once: true});
        })]).finally(() => clearTimeout(retryTimer));
        op.admitted = retried.then(() => this.scheduler.acquire(op.owner, p.provider, p.purpose, admissionDeadline, controller.signal, event => op.admission?.(event))).then(() => {
            op.leased = true;
            if (!controller.signal.aborted) {
                op.state = 'active';
                try { this.executor.opened?.({...op.owner}, op.provider); } catch { /* notification only */ }
            }
        }).catch(error => {
            op.state = 'closed'; clearTimeout(op.timer);
            throw error;
        });
        // Cancellation can arrive before the first serial continuation observes it.
        void op.admitted.catch(() => {});
        return op;
    }
    private assertHandles(op: Operation, value: unknown, allowRetained = false): void {
        if (!value || typeof value !== 'object') return;
        const reference = value as Handle;
        if ('kind' in value && 'id' in value) {
            if (allowRetained && reference.kind === 'retained-resource') return; // N2's explicit transfer policy.
            const binding = op.handles.get(reference.id);
            if (!binding || !ownsHandle(op.owner, reference, binding)) throw new ConnectorError('ownership-mismatch');
        }
        for (const child of Object.values(value)) this.assertHandles(op, child, allowRetained);
    }
    private async execute(op: Operation, c: Command, deadline: number, record: CommandState, yielded: () => void): Promise<Reply> {
        if (c.method === 'human.wait') {
            op.humanDeadline ??= Math.min(op.deadline, Date.now() + bounds.humanWaitMs);
            deadline = Math.min(deadline, op.humanDeadline);
        }
        if (Date.now() >= deadline) throw new ConnectorError('timeout');
        this.assertHandles(op, c.params, c.method === 'tab.adopt');
        const actionId = (c.params as {actionId?: string}).actionId;
        if (record.effect && actionId) {
            const prior = op.actions.get(actionId);
            if (prior) {
                if (prior.fingerprint !== fingerprint(c) || !prior.reply) throw new ConnectorError('effect-unknown');
                return {...prior.reply, requestId: c.requestId} as Reply;
            }
        }
        // An uncertain dispatched effect prohibits further effects on every dispatch path.
        if (record.effect && op.unknown) throw new ConnectorError('effect-unknown');
        // private.release and private.prove are local (no browser request): they neither wait
        // for nor advance site pacing or cooldown.
        if (!record.local) await this.scheduler.beforeRequest(op.provider, deadline, op.controller.signal);
        if (Date.now() >= deadline) throw new ConnectorError('timeout');
        // Revalidated after the asynchronous pacing wait: a yielded action may have dispatched and
        // become uncertain meanwhile.
        if (record.effect && op.unknown) throw new ConnectorError('effect-unknown');
        const controller = new AbortController();
        const abort = () => controller.abort(); op.controller.signal.addEventListener('abort', abort, {once: true});
        if (op.controller.signal.aborted) controller.abort();
        if (controller.signal.aborted) throw new ConnectorError('cancelled');
        // The action identity is reserved now (a concurrent repeat is refused) and consumed only
        // by dispatch; a command retired before it dispatched returns it.
        const action = record.effect && actionId ? {fingerprint: fingerprint(c), reply: undefined as Reply | undefined} : undefined;
        if (action) op.actions.set(actionId!, action);
        // Known effects are recorded by the command's own dispatch, never by a snapshot: a
        // command retired without dispatch has nothing to roll back.
        const dispatched = () => { if (record.phase !== 'dispatched') { record.phase = 'dispatched'; if (action) op.effects = true; } };
        const poison = () => { record.uncertain = true; op.unknown = true; };
        const refuse = (): never => { record.refused = true; throw new ConnectorError('effect-unknown'); };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stop = () => {};
        const interruption = new Promise<never>((_, reject) => {
            stop = () => reject(new ConnectorError('cancelled'));
            controller.signal.addEventListener('abort', stop, {once: true});
            timer = setTimeout(() => { reject(new ConnectorError('timeout')); controller.abort(); }, Math.max(1, deadline - Date.now()));
        });
        // Contract 5a: a retired command (deadline, cancellation, closed operation) publishes
        // nothing more. Every publication checks this synchronously, whatever its timer did.
        const retired = (): ConnectorError | undefined => controller.signal.aborted || op.state !== 'active' ? new ConnectorError('cancelled') : Date.now() >= deadline ? new ConnectorError('timeout') : undefined;
        const task = Promise.resolve().then(() => this.executor.execute(c, {
            owner: {...op.owner}, provider: op.provider, deadline, signal: controller.signal,
            presentation: stage => {
                if (!record.observationEnabled || record.observationFrozen || retired()) return;
                if (stage === 'attempted' && record.presentation === undefined) record.presentation = stage;
                else if (stage === 'acknowledged' && record.presentation === 'attempted') record.presentation = stage;
                else return;
                try { record.present?.({type: 'human-presentation', protocol: 1, requestId: c.requestId, owner: {...c.owner}, method: 'human.wait', stage},
                    bounds.operationBufferedBytes - op.publicBytes - op.privateBytes - op.captureBytes - bounds.outboundBytes); } catch { /* evidence only */ }
            },
            // A fence wait releases this command's turn in the dispatch order; before any
            // dispatch it also records that nothing has reached Chrome.
            awaitingFence: () => { if (record.phase === 'queued') record.phase = 'fenced'; yielded(); },
            // The fence passed: read-only preflight may run. An effect already known to be
            // uncertain is refused before that preflight.
            admitted: () => {
                if (record.effect && record.phase !== 'dispatched' && op.unknown) refuse();
                if (record.phase === 'queued' || record.phase === 'fenced') record.phase = 'admitted';
            },
            // The effect-dispatch boundary: synchronous, immediately before the one Chrome call
            // that performs the effect, after every asynchronous preflight. An operation made
            // uncertain meanwhile refuses the effect here; only here does an effect become
            // dispatched.
            dispatching: () => { if (record.effect && record.phase !== 'dispatched' && op.unknown) refuse(); dispatched(); },
            physical: pending => {
                const token = settlementOf(pending);
                record.pending.add(token); void token.then(() => { record.pending.delete(token); });
            },
            uncertain: () => op.unknown,
            bindHandle: binding => {
                const refusal = retired(); if (refusal) throw refusal;
                if (!op.handles.has(binding.handle.id) && op.handles.size >= bounds.handlesPerOperation) throw new ConnectorError('buffer-exhausted');
                op.handles.set(binding.handle.id, structuredClone({...binding, owner: op.owner, provider: op.provider}));
            },
            capture: policy => {
                const refusal = retired(); if (refusal) throw refusal;
                if (!op.captures.has(policy.result.id) && op.captures.size >= bounds.privateResultsPerOperation) throw new ConnectorError('buffer-exhausted');
                // The executor keeps the observation itself; this copy keeps only its digest.
                const {observation, ...rest} = policy;
                const copy: CapturedObservationPolicy = structuredClone({...rest, ...(observation !== undefined ? {observationDigest: observationDigest(observation)} : {})}), size = jsonBytes(copy);
                const prior = op.captures.get(policy.result.id), total = op.captureBytes + size - (prior ? jsonBytes(prior) : 0);
                if (total + op.privateBytes + op.publicBytes > bounds.operationBufferedBytes) throw exhausted('capture', op, size);
                op.captureBytes = total; op.captures.set(policy.result.id, copy);
            },
            releaseCaptures: ids => { for (const id of ids) { const prior = op.captures.get(id); if (prior) { op.captureBytes -= jsonBytes(prior); op.captures.delete(id); } } },
            // Accounting stays allowed for a retired command's settling continuation, but nothing
            // is charged again once cleanup has confirmed the operation closed.
            retainPrivateBytes: bytes => { if (!op.cleanupComplete) this.privateBytes(op, bytes); }, report429: ms => this.scheduler.report429(op.provider, ms),
        })).then(result => {
            // Inside the underlying task, so before any later command of this operation runs,
            // and even when a timeout or disconnect already lost the reply: a validated release
            // acknowledgement deletes the result's binding, and every consumer then refuses it.
            if (c.method === 'private.release' && this.contract.outputSchemas['private.release']!.check(result)) op.handles.delete((c.params as {result: Handle}).result.id);
            return result;
        });
        record.task = settlementOf(task); op.commands.add(record);
        // Contract 5a: a read-only command keeps its start order (its pacing slot above was taken
        // in turn) but not the turn: later commands of the operation may start while it runs.
        // Effects and resource commands hold the turn until they settle; per-tab physical order
        // stays with the executor's per-tab fence.
        if (this.contract.methods[c.method]!.cancellation === 'stop-read') yielded();
        record.settled = this.settlement(record).then(() => { op.commands.delete(record); });
        try {
            const result = await Promise.race([task, interruption]);
            // A delayed timer never permits late success: retire it here, and abort its signal
            // so the executor discards anything the late completion had accepted.
            if (controller.signal.aborted || Date.now() >= deadline) {
                controller.abort();
                throw new ConnectorError(op.controller.signal.aborted ? 'cancelled' : 'timeout');
            }
            let reply = successReply(c, result);
            if (!this.contract.replyMatchesCommand(reply, c, op.captures.get((c.params as {result?: Handle}).result?.id ?? ''))) {
                const refused = errorReply(c, record.effect ? 'effect-unknown' : jsonBytes(reply) > this.contract.methods[c.method]!.maxOutputBytes ? 'oversized' : 'invalid-result');
                this.discardUnreachable(op, reply); reply = refused;
            }
            if (action) { action.reply = reply; if (!reply.ok && reply.error.code === 'effect-unknown') poison(); }
            return reply;
        } catch (error) {
            if (record.effect) {
                // Positively never dispatched: refused at the boundary, or the executor reported a
                // fence wait or an admission (so it uses the dispatch protocol) and then failed or
                // retired before crossing the boundary, without itself reporting uncertainty. The
                // action identity is returned and nothing new is uncertain; a refusal is
                // effect-unknown, a retirement keeps its own code and a definite preflight refusal
                // its own. An executor that reported nothing keeps the conservative effect-unknown.
                const reported = error instanceof ConnectorError && error.code === 'effect-unknown';
                if (record.refused || ((record.phase === 'fenced' || record.phase === 'admitted') && !reported)) {
                    const retired = controller.signal.aborted || op.state !== 'active' || Date.now() >= deadline;
                    controller.abort();
                    if (action && op.actions.get(actionId!) === action) op.actions.delete(actionId!);
                    if (record.refused) throw new ConnectorError('effect-unknown');
                    if (retired) throw new ConnectorError(op.controller.signal.aborted || op.state !== 'active' ? 'cancelled' : 'timeout');
                    throw error;
                }
                // The page injection crossed the transport dispatch boundary, but these kernel
                // refusals are returned before the page action is claimed. Cache the definite
                // result for this action ID and leave the operation usable for later effects.
                if (error instanceof ConnectorError && definiteEffectRefusals.has(error.code)) {
                    if (action) action.reply = errorReply(c, error.code);
                    throw error;
                }
                poison(); if (action) action.reply = errorReply(c, 'effect-unknown'); throw new ConnectorError('effect-unknown');
            }
            throw error;
        } finally {
            clearTimeout(timer); controller.signal.removeEventListener('abort', stop); op.controller.signal.removeEventListener('abort', abort);
        }
    }
    private privateBytes(op: Operation, bytes: number): void {
        if (!Number.isSafeInteger(bytes) || bytes < 0) throw new ConnectorError('buffer-exhausted');
        if (bytes + op.captureBytes + op.publicBytes > bounds.operationBufferedBytes) throw exhausted('private', op, bytes - op.privateBytes);
        op.privateBytes = bytes;
    }
    /** Retry every unconfirmed cleanup (optionally of one site) within the default
     * cleanup bound. Runs on wake and before a same-site admission; never rejects.
     * A cleanup already in flight is joined; if it too ends unconfirmed, one fresh
     * attempt runs within the same bound (S-15: a queued admission must not wait for
     * a release that nothing retries). */
    async retryCleanup(provider?: Site): Promise<void> {
        const deadline = Date.now() + bounds.cleanupDefaultMs;
        const pending = [...this.operations.values()].filter(op => !op.cleanupComplete && (op.state === 'settling' || op.cleanup) && (provider === undefined || op.provider === provider));
        // The joined attempt and any fresh one share this single bound. A wait that expires
        // leaves the underlying cleanup running and the lease held.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(pending.map(async op => {
            if (op.cleanup && (await op.cleanup).complete) return;
            await this.finish(op, deadline);
        })), new Promise<void>(resolve => { timer = setTimeout(resolve, Math.max(1, deadline - Date.now())); })]).finally(() => clearTimeout(timer));
    }
    private finish(op: Operation, deadline: number): Promise<CleanupResult> {
        if (op.cleanupComplete) return Promise.resolve(cleanupComplete());
        if (op.cleanup) return op.cleanup;
        op.state = 'cancelling'; op.controller.abort(); clearTimeout(op.timer);
        // One attempt per operation at a time, covering every wait and the settle
        // itself. A caller whose bound expires leaves it running; later calls join
        // it. Only an attempt that ends unconfirmed is cleared, for a fresh retry.
        op.attempt ??= (async () => {
            try { await op.admitted; } catch { return cleanupComplete(); }
            // Dispatch is frozen and logical work retired (state, abort above). Wait for
            // in-flight execution only within a quarter of the one cleanup deadline: never
            // unboundedly for a hung injection, so primitive settlement keeps its bounded share
            // and N2 `end` can still close the owned tabs (what ends a held injection). Settle
            // alone decides whether physical execution is confirmed ended.
            op.state = 'settling';
            await this.settledBy([...op.commands].flatMap(command => command.task ? [command.task] : []), Date.now() + Math.floor(Math.max(0, deadline - Date.now()) / 4));
            let component: Exclude<CleanupObservation['cleanup'], 'complete'> = 'unknown';
            let tabs: CleanupObservation['tabs'];
            if (!await this.executor.settle({...op.owner}, deadline, (value, detail) => {
                if (value === 'primitives-unconfirmed' || value === 'credentials-unconfirmed' || value === 'tabs-unconfirmed' || value === 'multiple-unconfirmed') component = value;
                if (value === 'tabs-unconfirmed' && cleanupTabsSchema.check(detail)) tabs = detail;
            })) return cleanupFailed(component, tabs);
            // Credential delivery needs actual settlement of its submission task (already given
            // the bounded in-flight wait above): owned-tab closure, which may have discharged the
            // primitive fences, cannot erase it. A later cleanup attempt confirms once it settles.
            if ([...op.commands].some(command => command.method === 'credentials.submit' && !command.done)) return cleanupFailed('credentials-unconfirmed');
            if (op.leased) {
                try { await this.scheduler.release(op.owner, op.provider); } catch { return cleanupFailed('lease-release-refused'); }
            }
            return cleanupComplete();
        })().catch(() => cleanupFailed('unknown')).then(result => {
            const complete = result.complete;
            op.attempt = undefined;
            if (complete) { op.state = 'closed'; op.cleanupComplete = true; op.handles.clear(); op.captures.clear(); op.privateBytes = 0; op.captureBytes = 0; }
            else op.state = 'settling';
            return result;
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        op.cleanup = Promise.race([op.attempt, new Promise<CleanupResult>(resolve => { timer = setTimeout(() => resolve(cleanupFailed('deadline')), Math.max(1, deadline - Date.now())); })]).then(result => {
            clearTimeout(timer);
            // An unconfirmed result is not cached: a later finish, wake or same-site
            // admission retries (or joins the still-running attempt).
            if (!result.complete) { op.cleanup = undefined; if (!op.cleanupComplete) op.state = 'settling'; }
            return result;
        });
        return op.cleanup;
    }
    private async settledBy(work: Promise<unknown>[], end: number): Promise<void> {
        if (!work.length) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.allSettled(work), new Promise<void>(resolve => { timer = setTimeout(resolve, Math.max(0, end - Date.now())); })]).finally(() => clearTimeout(timer));
    }
    /** Worker shutdown differs from caller cancellation: keep durable fences. */
    stop(): void {
        this.stopped = true; this.scheduler.stop();
        for (const op of this.operations.values()) { clearTimeout(op.timer); op.controller.abort(); }
    }
}
