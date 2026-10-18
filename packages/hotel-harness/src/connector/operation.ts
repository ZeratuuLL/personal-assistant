import {isDeepStrictEqual} from 'node:util';
import {bounds, clientHelloSchema, handleSchema, methods, negotiate, refusalDiagnosticMinor, type CapturedObservationPolicy, type Handle, type Method, type Params, type Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex, type ClientHello} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {HotelError} from '../errors.js';
import {HotelConnectorClient, ConnectorError, type OperationReference} from './client.js';
import {readConnectorDiscovery} from './client-discovery.js';
import {markBoundary, marked, type ConnectorLockPhase} from './diagnostics.js';
import {LocalHotelState, type LocalStateSnapshot, type StateAdmission} from './state.js';
import {admitCredentialDelivery, type CredentialPermit} from './credential-admission.js';

export type OperationClient = Pick<HotelConnectorClient, 'open' | 'call' | 'resume' | 'cancel' | 'finish' | 'close'>;
export interface LocalOperationOptions {
    state: LocalHotelState;
    logicVersion: string;
    /** Profile sessions only: a shared `search` or an exclusive `authentication`. */
    purpose: 'search' | 'authentication';
    requiredMethods: readonly Method[];
    capabilities?: readonly string[];
    durationMs?: number;
    admissionMs?: number;
    signal?: AbortSignal;
    /** Fixture/integration seam, with the exact N1 client interface. */
    connect?: (options: Parameters<typeof HotelConnectorClient.connect>[0]) => Promise<OperationClient>;
}
export interface RetainedReference {
    /** Ruling 6: the operation's discovery installationId, i.e. the exact stored
     * 64-hex `hotelInstallationIdV1`; adoption requires identical equality. */
    installationId: string;
    /** The retaining operation's transport epoch. Informational only: every worker
     * has a new one, and the connector ledger (with its own durable epoch) decides. */
    epoch: string;
    provider: 'ihg';
    purpose: 'ihg-anchor';
    resource: Handle & {kind: 'retained-resource'};
}

/** One local request. No automatic reconnect, replay, recovery or installation.
 * The reference is private and the absolute budget includes browser admission. */
export class LocalHotelOperation {
    private readonly requestedDeadline: number;
    readonly signal: AbortSignal;
    readonly hello: ClientHello;
    private controller = new AbortController();
    private client!: OperationClient;
    private referenceValue!: OperationReference;
    private remoteDeadline!: number;
    private opening?: Promise<OperationReference>;
    private current!: LocalStateSnapshot;
    private discovery!: Awaited<ReturnType<typeof readConnectorDiscovery>>['discovery'];
    private humanEnd?: number;
    private terminal = false;
    private stoppedBy?: 'cancelled' | 'timeout';
    private retainedUnresolved = false;
    /** The attempt (credential ticket) ID this operation durably reserved, if any. */
    private reserved?: string;
    private abortListener: () => void;
    /** This operation's local state transactions run one at a time (B5-1). Each is short
     * and holds only its own source file lock inside it; another holder of that lock still
     * meets PROFILE_BUSY at once. A Hilton transaction first passes bounded credential
     * admission, so it may queue there behind a finite native delivery instead of colliding. */
    private transactions: Promise<unknown> = Promise.resolve();
    /** The credential admission permit this operation owns, from `admitCredential` until
     * `releaseCredential`. Private: passed explicitly to this operation's own transactions only. */
    private permit?: CredentialPermit;
    /** B3-F: connector command records this operation may have used (see `commands`). */
    private issued = 0;
    private constructor(private readonly options: LocalOperationOptions) {
        const duration = options.durationMs ?? bounds.operationDefaultMs;
        if (!Number.isSafeInteger(duration) || duration < 1 || duration > bounds.operationMaxMs) throw new ConnectorError('invalid-input');
        if (options.admissionMs !== undefined && (!Number.isSafeInteger(options.admissionMs) || options.admissionMs < 1 || options.admissionMs > bounds.admissionMaxMs)) throw new ConnectorError('invalid-input');
        if (!['search', 'authentication'].includes(options.purpose) || options.requiredMethods.some(method => !Object.hasOwn(methods, method))) throw new ConnectorError('invalid-input');
        this.requestedDeadline = Date.now() + duration;
        this.signal = this.controller.signal;
        this.abortListener = () => this.controller.abort();
        options.signal?.addEventListener('abort', this.abortListener, {once: true});
        if (options.signal?.aborted) this.controller.abort();
        this.hello = immutableAccountSnapshot({clientId: randomHex(), logicVersion: options.logicVersion, protocols: [{major: 1, minMinor: 0, maxMinor: refusalDiagnosticMinor}], // minor 1: the 2.7.1 error-diagnostic opt-in, not a version
            requiredCapabilities: [...new Set([...['operation.open', 'operation.resume', 'operation.state', 'operation.cancel', 'operation.close', ...options.requiredMethods].map(method => methods[method as Method].capability), ...options.capabilities ?? []])]});
        if (!clientHelloSchema.check(this.hello)) throw new ConnectorError('invalid-input');
    }
    static async open(options: LocalOperationOptions): Promise<LocalHotelOperation> {
        const op = new LocalHotelOperation(options);
        try {
            op.check();
            op.current = await marked(options.state.snapshot(op.admission()), {at: 'lock', phase: 'snapshot'});
            const read = await readConnectorDiscovery(op.current.connectionRoot);
            if (!isDeepStrictEqual(read.connection, op.current.connection)) throw new HotelError('PROFILE_MISMATCH');
            op.discovery = immutableAccountSnapshot(read.discovery);
            const compatible = negotiate(op.hello, read.discovery.connector);
            if (!compatible.ok) throw new ConnectorError(compatible.code);
            op.check();
            const admissionMs = Math.min(options.admissionMs ?? bounds.admissionDefaultMs, op.remaining());
            op.issued = 1; // `operation.open` takes the operation's first record.
            // No file lock survives snapshot(), including while all slots/site
            // leases are occupied or while Chrome is absent.
            op.client = await marked((options.connect ?? HotelConnectorClient.connect)({enabled: true, root: op.current.connectionRoot, hello: op.hello, admissionMs, signal: op.signal}), {at: 'connect'});
            await op.revalidate('open-revalidate');
            const opening = op.opening = op.client.open({provider: options.state.source, purpose: options.purpose, durationMs: op.remaining(), admissionMs: Math.min(admissionMs, op.remaining())});
            // An abandoned admission may finish later. Cancel its exact owner;
            // never open another operation or silently release an uncertain lease.
            const reference = await marked(op.bounded(() => opening), {at: 'admission'});
            op.remoteDeadline = reference.deadline;
            op.referenceValue = immutableAccountSnapshot({...reference, deadline: Math.min(reference.deadline, op.deadline)});
            if (op.referenceValue.owner.clientId !== op.hello.clientId) throw new ConnectorError('invalid-result');
            await op.revalidate('open-revalidate');
            return op;
        } catch (error) {
            op.terminal = true;
            if (op.referenceValue) {
                await op.client.cancel(op.referenceValue).catch(() => undefined);
                await op.client.close();
            } else if (op.opening) {
                // Keep the authenticated listener alive until bounded N1
                // admission returns its owner. Closing early loses the only
                // receipt that permits cancellation of a late admitted lease.
                void op.opening.then(ref => op.client.cancel(ref)).finally(() => op.client.close()).catch(() => undefined);
            } else await op.client?.close();
            options.signal?.removeEventListener('abort', op.abortListener);
            throw error;
        }
    }
    get reference(): OperationReference { return immutableAccountSnapshot(this.referenceValue); }
    get deadline(): number { return Math.min(this.requestedDeadline, this.referenceValue?.deadline ?? Infinity); }
    get snapshot(): LocalStateSnapshot { return immutableAccountSnapshot(this.current); }
    get installationId(): string { return this.discovery.installationId; }
    get purpose(): LocalOperationOptions['purpose'] { return this.options.purpose; }
    /** The attempt ID this operation reserved before its one credential dispatch. */
    get reservedAttempt(): string | undefined { return this.reserved; }
    /** A conservative local count of the connector command records (`bounds.handlesPerOperation`)
     * this operation may have used: `operation.open`, then one before submitting each ordinary
     * call, human wait and resume, whether it succeeds or fails, and one for the reserved-lane
     * credential submission. `operation.state/cancel/close` and resume take no record and
     * a resume is counted anyway. Scheduling information only: no wire field, never reset,
     * and it neither bypasses nor replaces the connector's own record, memory or deadline checks. */
    get commands(): number { return this.issued; }
    remaining(): number { this.check(); return Math.min(this.deadline, this.referenceValue?.deadline ?? Infinity) - Date.now(); }
    check(): void {
        if (this.stoppedBy) throw new ConnectorError(this.stoppedBy);
        if (this.signal.aborted) throw new ConnectorError('cancelled');
        if (Date.now() >= Math.min(this.deadline, this.referenceValue?.deadline ?? Infinity)) throw new ConnectorError('timeout');
        if (this.terminal) throw new ConnectorError('effect-unknown');
    }
    private serial<T>(work: () => Promise<T>): Promise<T> {
        const run = this.transactions.then(work, work);
        this.transactions = run.catch(() => undefined);
        return run;
    }
    /** The original absolute deadline and signal bound any admission wait; this operation's own
     * permit, while held, is reused rather than reacquired. */
    private admission(): StateAdmission {
        return {deadline: this.deadline, signal: this.signal, ...this.permit ? {permit: {permit: this.permit, owner: this}} : {}};
    }
    revalidate(phase?: ConnectorLockPhase, method?: Method): Promise<void> { return this.serial(() => this.revalidateNow(phase, method)); }
    private async revalidateNow(phase?: ConnectorLockPhase, method?: Method): Promise<void> {
        this.check();
        const transaction = this.options.state.revalidate(this.current, this.admission());
        await (phase ? marked(transaction, {at: 'lock', phase, ...method ? {method} : {}}) : transaction);
        const read = await readConnectorDiscovery(this.current.connectionRoot);
        if (!isDeepStrictEqual(read.connection, this.current.connection) || !isDeepStrictEqual(read.discovery, this.discovery)) throw new HotelError('PROFILE_MISMATCH');
        this.check();
    }
    private async bounded<T>(work: () => Promise<T>, end = this.deadline): Promise<T> {
        this.check();
        // Contract 4b: nothing starts at or after the fixed end a caller passed. A continuation held
        // before dispatch (for example in the pre-call revalidation) finds the end passed and never
        // dispatches; the operation itself stays live.
        if (end < this.deadline && Date.now() >= end) throw new ConnectorError('timeout');
        let timer: ReturnType<typeof setTimeout> | undefined, abort: () => void = () => {};
        try {
            return await Promise.race([work(), new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {this.terminal = true; this.stoppedBy = 'timeout'; reject(new ConnectorError('timeout')); this.controller.abort();}, Math.max(0, Math.min(end, this.deadline) - Date.now()));
                abort = () => {this.terminal = true; this.stoppedBy ??= 'cancelled'; reject(new ConnectorError(this.stoppedBy));};
                this.signal.addEventListener('abort', abort, {once: true});
                if (this.signal.aborted) abort();
            })]);
        } finally {clearTimeout(timer); this.signal.removeEventListener('abort', abort);}
    }
    /** N5 accessor and N6–N8 engine seam. State is revalidated on both sides,
     * including failure; late completion can never publish a state mutation. */
    outsideLocks<T>(work: (signal: AbortSignal, deadline: number) => Promise<T>): Promise<T> { return this.guarded(work); }
    private async guarded<T>(work: (signal: AbortSignal, deadline: number) => Promise<T>, method?: Method): Promise<T> {
        await this.revalidate('call-before', method);
        let value: T;
        try {value = await this.bounded(() => work(this.signal, this.deadline));}
        catch (error) {
            // B2-C: once the work has failed, the closing revalidation's stop refusal (cancelled/timeout)
            // never replaces that failure; drift and lock failures still do.
            await this.revalidate('call-after', method).catch(after => {if (!(after instanceof ConnectorError && ['cancelled', 'timeout'].includes(after.code))) throw after;});
            throw error;
        }
        await this.revalidate('call-after', method);
        return value;
    }
    /** One connector call; a failure without an earlier boundary is labelled with this call. */
    private remote<M extends Method, T>(method: M, work: () => Promise<T>, end?: number): Promise<T> {
        return marked(this.guarded(() => end === undefined ? work() : this.bounded(work, end), method), {at: 'call', method});
    }
    /** `end` (contract 4b): the page step's fixed absolute end. It is sent as this command's request
     * deadline, capped by the operation's own, so the connector retires the command there; it never
     * renews or extends either deadline. */
    async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number; capture?: CapturedObservationPolicy; end?: number; retired?: () => boolean} = {}): Promise<Results<M>> {
        // A method outside the negotiated list (account confirmation included) fails locally.
        if (!this.hello.requiredCapabilities.includes(methods[method].capability)) throw new ConnectorError('update-required');
        if (method === 'credentials.submit') throw new ConnectorError('unauthorized-action'); // N5 reserved lane only.
        if (method === 'human.wait') throw new ConnectorError('unauthorized-action'); // fixed window below
        if (method.startsWith('operation.') && method !== 'operation.state') throw new ConnectorError('unauthorized-action');
        if (method === 'tab.create' && this.retainedUnresolved) throw new ConnectorError('retained-resource-unresolved');
        this.issued++;
        const {end, retired, ...rest} = options;
        if (end !== undefined && !Number.isSafeInteger(end)) throw new ConnectorError('invalid-input');
        return this.remote(method, () => {
            // Checked at the dispatch point itself, after the pre-call revalidation, with the page guard's
            // own retirement and monotonic end (`retired`), never the wall clock alone: a continuation held
            // there dispatches nothing after the end, even across a wall-clock rollback (contract 4b).
            if (retired?.() || end !== undefined && Date.now() >= end) throw new ConnectorError('timeout');
            return this.client.call(end === undefined ? this.referenceValue : {owner: this.referenceValue.owner, deadline: Math.min(end, this.referenceValue.deadline)}, method, params, rest);
        });
    }
    async waitForHuman(tab: Params<'human.wait'>['tab']): Promise<void> {
        if (this.purpose === 'search') throw new ConnectorError('unauthorized-action');
        if (!this.hello.requiredCapabilities.includes(methods['human.wait'].capability)) throw new ConnectorError('update-required');
        this.humanEnd ??= Math.min(this.deadline, Date.now() + bounds.humanWaitMs);
        const end = this.humanEnd;
        if (end <= Date.now()) throw new ConnectorError('timeout');
        this.issued++;
        const result = await this.remote('human.wait', () => this.client.call(this.referenceValue, 'human.wait', {tab, purpose: 'sign-in', durationMs: end - Date.now()}, {timeoutMs: end - Date.now()}), end);
        if (result.ended !== 'completed') throw new ConnectorError('cancelled');
    }
    async retain(tab: Params<'tab.retain'>['tab']): Promise<RetainedReference> {
        const {resource} = await this.call('tab.retain', {tab, purpose: 'ihg-anchor'});
        return immutableAccountSnapshot({installationId: this.installationId, epoch: this.referenceValue.owner.epoch, provider: 'ihg', purpose: 'ihg-anchor', resource});
    }
    async adopt(reference: RetainedReference): Promise<Results<'tab.adopt'>> {
        // Mark before even validating: an unresolved anchor never permits a new tab
        // until the connector ledger has answered; local metadata is no authority.
        this.retainedUnresolved = true;
        if (this.options.state.source !== 'ihg' || reference.provider !== 'ihg' || reference.purpose !== 'ihg-anchor' || reference.installationId !== this.installationId || !handleSchema.check(reference.resource) || reference.resource.kind !== 'retained-resource') throw new ConnectorError('retained-resource-unresolved');
        try {
            const result = await this.call('tab.adopt', {resource: reference.resource, purpose: 'ihg-anchor'});
            this.retainedUnresolved = false;
            return result;
        } catch (error) {
            // A definitive ledger answer: it refused adoption (`retained-resource-unresolved`) or
            // holds no such anchor (`ownership-mismatch`). A tab.create is then the ledger's
            // decision too: it retires an expired-epoch anchor it could not recover, and
            // refuses while a current-epoch anchor is unresolved. Local validation failures
            // and uncertain transport results never unlock creation.
            if (error instanceof ConnectorError && (error.code === 'retained-resource-unresolved' || error.code === 'ownership-mismatch')) this.retainedUnresolved = false;
            throw error;
        }
    }
    /** Admission to the one native credential-delivery lane, before the saved slot is taken,
     * a ticket is reserved or a dispatch is published. Waits (holding no file lock and keeping
     * this exclusive provider-site operation) for the endpoint of the validated discovery's
     * reserved listener, bounded by this operation's original deadline and signal, then
     * revalidates state, route, discovery, ownership, cancellation and remaining time under the
     * permit. Admission supplies no session evidence or credential authority. */
    async admitCredential(end = this.deadline): Promise<void> {
        // Serialized with this operation's transactions: no earlier transaction can be waiting
        // for the endpoint this operation is about to own, and none starts until the permit is
        // stored for reuse.
        await this.serial(async () => {
            if (this.purpose === 'search' || this.reserved || this.permit || this.referenceValue?.owner.clientId !== this.hello.clientId) throw new ConnectorError('unauthorized-action');
            this.check();
            // `end`: the credential-preparation page end (contract 4b); queue expiry before reservation stops here.
            this.permit = await admitCredentialDelivery(this.discovery.credentialPort, {owner: this, deadline: Math.min(end, this.deadline), signal: this.signal});
            // The permit's required validation shares that end: a held or late validation never admits.
            try {await this.bounded(() => this.revalidateNow(), end);}
            catch (error) {this.releaseCredential(); throw error;}
        });
    }
    /** This operation is done with its permit: after native settlement and the required local
     * post-invocation validation, before receipt consumption, fresh proof, provider work or
     * human fallback. A still-running accessor keeps the endpoint until its process closes. */
    releaseCredential(): void {
        const permit = this.permit;
        this.permit = undefined;
        permit?.release(this);
    }
    /** The single native delivery for the reserved ticket. `start` returns the credential
     * client's accessor promise; the permit is released only after it settles. Launch joins this
     * operation's transaction chain: transactions already in flight finish (and release their
     * file lock) first, and later ones are refused before any lock attempt while it runs.
     * Cancellation, deadline and permit lifetime are rechecked at the launch boundary. */
    nativeDelivery<T>(ticketId: string, start: () => Promise<T>): Promise<T> {
        if (!this.permit || !this.reserved || this.reserved !== ticketId) throw new ConnectorError('effect-unknown');
        let run!: Promise<T>;
        return this.serial(async () => {
            this.check();
            if (!this.permit || this.reserved !== ticketId) throw new ConnectorError('effect-unknown');
            run = this.permit.native(this, start);
        }).then(() => run);
    }
    /** Durably reserves this operation's one saved-password attempt under the
     * target lock, after credential admission and before any dispatch. The timestamp never
     * controls eligibility. */
    async reserveAttempt(ticket: CredentialTicket): Promise<void> {
        if (this.purpose === 'search' || this.reserved || !this.permit) throw new ConnectorError('unauthorized-action');
        await this.serial(async () => {
            await this.revalidateNow();
            this.current = await this.options.state.reserve(this.current, ticket.ticket.id, this.admission());
            this.reserved = ticket.ticket.id;
            this.issued++; // the one `credentials.submit` the reserved lane sends for this ticket
            this.check();
        });
    }
    /** Explicit listener replacement retains owner, deadline and human window.
     * It never replays a provider action or changes the attempt record. */
    async reconnect(): Promise<void> {
        await this.revalidate();
        await this.client.close();
        this.client = await (this.options.connect ?? HotelConnectorClient.connect)({enabled: true, root: this.current.connectionRoot, hello: this.hello, admissionMs: Math.min(bounds.admissionDefaultMs, this.remaining()), signal: this.signal});
        this.issued++;
        const state = await this.outsideLocks(() => this.client.resume(this.referenceValue));
        if (state.deadline !== this.remoteDeadline || state.state !== 'active') throw new ConnectorError('effect-unknown');
    }
    async close(cancel = false): Promise<void> {
        // Cleanup uses N1's fixed original reference; never renew the deadline.
        // Cancellation remains possible even when local state has drifted.
        try {
            const result = cancel || this.signal.aborted || this.terminal ? await this.client.cancel(this.referenceValue) : await this.client.finish(this.referenceValue);
            if (result.cleanup !== 'complete') throw new ConnectorError('cleanup-unconfirmed');
        } catch (error) {
            markBoundary(error, {at: 'cleanup'});
            throw error;
        } finally {
            this.terminal = true;
            this.releaseCredential();
            this.options.signal?.removeEventListener('abort', this.abortListener);
            await this.client.close();
        }
    }
}
