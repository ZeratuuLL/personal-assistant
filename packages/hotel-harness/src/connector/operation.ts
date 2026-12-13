import {isDeepStrictEqual} from 'node:util';
import {bounds, clientHelloSchema, methods, negotiate, refusalDiagnosticMinor, type CapturedObservationPolicy, type Handle, type Method, type Params, type Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex, type ClientHello} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {HotelError} from '../errors.js';
import {HotelConnectorClient, ConnectorError, type OperationReference} from './client.js';
import {readConnectorDiscovery} from './client-discovery.js';
import {attachConnectorStep, markBoundary, marked} from './diagnostics.js';
import {defaultExtensionWake, wakeRetryMs, type ExtensionWake} from './wake.js';
import {debugClient} from './debug-log.js';
import {LocalHotelState, type LocalStateSnapshot} from './state.js';
import {acquireCredentialLane} from './credential-lane.js';

/** One human sign-in step: ten minutes from the moment the owned tab is handed to the person
 * (inside the connector's own, longer `bounds.humanWaitMs`). */
export const humanLoginWindowMs = 600000;

export type OperationClient = Pick<HotelConnectorClient, 'open' | 'call' | 'cancel' | 'finish' | 'close'>;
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
    /** Wake on connect failure (wake.ts). Defaults to the process-wide wake the CLI configures;
     * absent there (library, tests), a connect timeout fails as before. */
    wake?: ExtensionWake;
}
/** The IHG anchor reference. The connector ledger alone decides adoption and creation. */
export interface RetainedReference {
    provider: 'ihg';
    purpose: 'ihg-anchor';
    resource: Handle & {kind: 'retained-resource'};
}

/** One local request. No reconnect, replay, recovery or installation.
 * The reference is private and the absolute budget includes browser admission.
 *
 * The budget is working time: the time the person spends in the one human sign-in step is outside
 * it. An `authentication` operation is therefore opened in the connector with room for one human
 * step on top of its working time, and the working end moves later by the time that step took. */
export class LocalHotelOperation {
    /** The end of the working time, without any human step. */
    private readonly requestedDeadline: number;
    /** Time already spent in finished human waits, and the start of the one in progress. */
    private humanSpent = 0;
    private humanStarted?: number;
    readonly signal: AbortSignal;
    readonly hello: ClientHello;
    private controller = new AbortController();
    private client!: OperationClient;
    private referenceValue!: OperationReference;
    private opening?: Promise<OperationReference>;
    private current!: LocalStateSnapshot;
    private discovery!: Awaited<ReturnType<typeof readConnectorDiscovery>>['discovery'];
    private humanEnd?: number;
    private terminal = false;
    private stoppedBy?: 'cancelled' | 'timeout';
    /** The attempt (credential ticket) ID this operation durably reserved, if any. */
    private reserved?: string;
    private abortListener: () => void;
    /** Release of the credential lane this operation holds, from `admitCredential` until
     * `releaseCredential` (deferred until a running native delivery settles). */
    private lane?: () => void;
    private native?: Promise<void>;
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
            requiredCapabilities: [...new Set([...['operation.open', 'operation.state', 'operation.cancel', 'operation.close', ...options.requiredMethods].map(method => methods[method as Method].capability), ...options.capabilities ?? []])]});
        if (!clientHelloSchema.check(this.hello)) throw new ConnectorError('invalid-input');
    }
    static async open(options: LocalOperationOptions): Promise<LocalHotelOperation> {
        const op = new LocalHotelOperation(options);
        try {
            op.check();
            op.current = await marked(options.state.snapshot(), {at: 'lock', phase: 'snapshot'});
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
            const connect = (ms: number) => marked((options.connect ?? HotelConnectorClient.connect)({enabled: true, root: op.current.connectionRoot, hello: op.hello, admissionMs: ms, signal: op.signal}), {at: 'connect'});
            try { op.client = await connect(admissionMs); }
            catch (error) {
                // Nothing dialled this command's listener: Chrome may not have started the extension's
                // worker. Open its wake page once, then retry connect once within a bounded window.
                const wake = options.wake ?? defaultExtensionWake();
                if (!(error instanceof ConnectorError && error.code === 'admission-timeout') || !wake || op.signal.aborted || op.deadline - Date.now() <= 0) throw error;
                const notStarted = () => attachConnectorStep(new HotelError('HOTEL_EXTENSION_NOT_STARTED'), 'connector-connect-admission-timeout');
                if (!await wake(op.discovery.extensionId)) throw notStarted();
                op.check();
                try { op.client = await connect(Math.max(1, Math.min(wakeRetryMs, op.remaining()))); }
                catch (retry) { throw retry instanceof ConnectorError && retry.code === 'admission-timeout' ? notStarted() : retry; }
            }
            // `--debug` only: public payloads are redacted; sensitive calls stay value-free (debug-log.ts).
            op.client = debugClient(op.client, options.state.source);
            // Only an authentication operation can hold a human step: the connector's operation covers
            // the working time plus one human window, inside its own maximum.
            const humanRoom = options.purpose === 'authentication' ? humanLoginWindowMs : 0;
            const opening = op.opening = op.client.open({provider: options.state.source, purpose: options.purpose, durationMs: Math.min(op.remaining() + humanRoom, bounds.operationMaxMs), admissionMs: Math.min(admissionMs, op.remaining())});
            // An abandoned admission may finish later. Cancel its exact owner;
            // never open another operation or silently release an uncertain lease.
            const reference = await marked(op.bounded(() => opening), {at: 'admission'});
            op.referenceValue = immutableAccountSnapshot({...reference, deadline: Math.min(reference.deadline, op.requestedDeadline + humanRoom)});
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
    /** The owner and proof of the connector operation; its `deadline` is the working end below. */
    get reference(): OperationReference { return immutableAccountSnapshot({...this.referenceValue, deadline: this.deadline}); }
    /** The working end: the requested end plus the time spent in the human step (the working clock
     * stands still while the person signs in), never past the connector's own end. */
    get deadline(): number { return Math.min(this.humanStarted === undefined ? this.requestedDeadline + this.humanSpent : Infinity, this.referenceValue?.deadline ?? Infinity); }
    /** Time spent in this operation's human sign-in step so far; it is outside the working time. */
    get humanMs(): number { return this.humanSpent; }
    get snapshot(): LocalStateSnapshot { return immutableAccountSnapshot(this.current); }
    get purpose(): LocalOperationOptions['purpose'] { return this.options.purpose; }
    /** The attempt ID this operation reserved before its one credential dispatch. */
    get reservedAttempt(): string | undefined { return this.reserved; }
    /** A conservative local count of the connector command records (`bounds.handlesPerOperation`)
     * this operation may have used: `operation.open`, then one before submitting each ordinary
     * call and human wait, whether it succeeds or fails, and one for the reserved-lane
     * credential submission. `operation.state/cancel/close` take no record. Scheduling information only: no wire field, never reset,
     * and it neither bypasses nor replaces the connector's own record, memory or deadline checks. */
    get commands(): number { return this.issued; }
    remaining(): number { this.check(); return Math.min(this.deadline, this.referenceValue?.deadline ?? Infinity) - Date.now(); }
    check(): void {
        if (this.stoppedBy) throw new ConnectorError(this.stoppedBy);
        if (this.signal.aborted) throw new ConnectorError('cancelled');
        if (Date.now() >= Math.min(this.deadline, this.referenceValue?.deadline ?? Infinity)) throw new ConnectorError('timeout');
        if (this.terminal) throw new ConnectorError('effect-unknown');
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
    /** N5 accessor and N6–N8 engine seam: bounded by the operation's deadline and signal; a late
     * completion is never published. */
    outsideLocks<T>(work: (signal: AbortSignal, deadline: number) => Promise<T>): Promise<T> { return this.bounded(() => work(this.signal, this.deadline)); }
    /** One connector call; a failure without an earlier boundary is labelled with this call. */
    private remote<M extends Method, T>(method: M, work: () => Promise<T>, end?: number): Promise<T> {
        return marked(this.bounded(work, end), {at: 'call', method});
    }
    /** `end` (contract 4b): the page step's fixed absolute end. It is sent as this command's request
     * deadline, capped by the operation's own, so the connector retires the command there; it never
     * renews or extends either deadline. */
    async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number; capture?: CapturedObservationPolicy; end?: number} = {}): Promise<Results<M>> {
        // A method outside the negotiated list (account confirmation included) fails locally.
        if (!this.hello.requiredCapabilities.includes(methods[method].capability)) throw new ConnectorError('update-required');
        if (method === 'credentials.submit') throw new ConnectorError('unauthorized-action'); // N5 reserved lane only.
        if (method === 'human.wait') throw new ConnectorError('unauthorized-action'); // fixed window below
        if (method.startsWith('operation.') && method !== 'operation.state') throw new ConnectorError('unauthorized-action');
        this.issued++;
        const {end, ...rest} = options;
        if (end !== undefined && !Number.isSafeInteger(end)) throw new ConnectorError('invalid-input');
        return this.remote(method, () => {
            if (end !== undefined && Date.now() >= end) throw new ConnectorError('timeout');
            return this.client.call({owner: this.referenceValue.owner, deadline: Math.min(end ?? Infinity, this.deadline)}, method, params, rest);
        }, end);
    }
    /** One human wait inside the phase (a direct call outside one is its own phase), bounded by the
     * window's fixed end alone: the working end does not cut it short. It reports how the connector's
     * wait ended: `completed`, or `closed` for the tab's confirmed disappearance. Neither is session
     * proof, and `closed` is not a user cancellation. Reaching the end is `LOGIN_TIMEOUT` and stops the
     * operation; every other failure keeps its own outcome. */
    async waitForHuman(tab: Params<'human.wait'>['tab']): Promise<Results<'human.wait'>['ended']> {
        if (this.purpose === 'search') throw new ConnectorError('unauthorized-action');
        if (!this.hello.requiredCapabilities.includes(methods['human.wait'].capability)) throw new ConnectorError('update-required');
        this.check();
        const own = this.humanStarted === undefined;
        const end = this.beginHuman();
        const started = Date.now();
        try {
            if (end <= started) throw new ConnectorError('timeout');
            this.issued++;
            const result = await this.remote('human.wait', () => this.client.call({owner: this.referenceValue.owner, deadline: end}, 'human.wait', {tab, purpose: 'sign-in', durationMs: end - started}, {timeoutMs: end - started}), end);
            return result.ended;
        } catch (error) {
            // Only the window's actual expiry is LOGIN_TIMEOUT (then nothing further runs). A timeout
            // before the fixed end (the connector's, or the operation's own end) keeps its own outcome.
            if (!(error instanceof ConnectorError && error.code === 'timeout') || Date.now() < end) throw error;
            throw this.loginTimeout();
        } finally {
            if (own) this.endHuman();
        }
    }
    /** Starts (or rejoins) the one human phase: `humanLoginWindowMs` is fixed once, by the first call,
     * immediately before the first readiness notification, and nothing restarts or extends it. Until
     * `endHuman` the working clock stands still for everything in the phase (waits, replacement
     * preparation and proofs alike); the connector's own operation end still bounds it. Returns the
     * fixed end. */
    beginHuman(): number {
        if (this.purpose === 'search') throw new ConnectorError('unauthorized-action');
        this.check();
        const now = Date.now();
        this.humanEnd ??= now + humanLoginWindowMs;
        this.humanStarted ??= now;
        return this.humanEnd;
    }
    /** Ends the human phase (callers run it in `finally`): its time stays outside the working time. */
    endHuman(): void {
        if (this.humanStarted === undefined) return;
        this.humanSpent += Date.now() - this.humanStarted;
        this.humanStarted = undefined;
    }
    /** The human window's fixed end, once a phase began. */
    get humanWindowEnd(): number | undefined { return this.humanEnd; }
    /** The human window actually expired: `LOGIN_TIMEOUT`, and the operation stops (nothing further
     * runs in it). Only reaching the fixed end calls this. */
    loginTimeout(): HotelError {
        this.terminal = true; this.stoppedBy ??= 'timeout';
        this.controller.abort();
        return new HotelError('LOGIN_TIMEOUT');
    }
    async retain(tab: Params<'tab.retain'>['tab']): Promise<RetainedReference> {
        const {resource} = await this.call('tab.retain', {tab, purpose: 'ihg-anchor'});
        return immutableAccountSnapshot({provider: 'ihg', purpose: 'ihg-anchor', resource});
    }
    adopt(reference: RetainedReference): Promise<Results<'tab.adopt'>> {
        return this.call('tab.adopt', {resource: reference.resource, purpose: 'ihg-anchor'});
    }
    /** The in-process credential lane, before the saved slot is taken, a ticket is reserved or a
     * dispatch is published. The wait holds no file lock and ends at `end` (the credential-preparation
     * page end), the operation deadline or its signal. It supplies no session evidence or authority. */
    async admitCredential(end = this.deadline): Promise<void> {
        if (this.purpose === 'search' || this.reserved || this.lane) throw new ConnectorError('unauthorized-action');
        this.check();
        this.lane = await acquireCredentialLane(Math.min(end, this.deadline), this.signal);
    }
    /** This operation is done with the lane. A still-running accessor keeps it until it settles. */
    releaseCredential(): void {
        const release = this.lane;
        this.lane = undefined;
        if (release) void (this.native ?? Promise.resolve()).then(release);
    }
    /** The single native delivery for the reserved ticket, under this operation's lane. `start`
     * returns the credential client's accessor promise; the lane is released only after it settles. */
    nativeDelivery<T>(ticketId: string, start: () => Promise<T>): Promise<T> {
        if (!this.lane || this.native || this.reserved !== ticketId) throw new ConnectorError('effect-unknown');
        this.check();
        let run: Promise<T>;
        try {run = start();} catch (error) {run = Promise.reject(error);}
        this.native = run.then(() => undefined, () => undefined);
        return run;
    }
    /** Durably reserves this operation's one saved-password attempt under the
     * target lock, after credential admission and before any dispatch: the discovery and the
     * exact state must still be the ones this operation opened with. The timestamp never
     * controls eligibility. */
    async reserveAttempt(ticket: CredentialTicket): Promise<void> {
        if (this.purpose === 'search' || this.reserved || !this.lane) throw new ConnectorError('unauthorized-action');
        this.check();
        const read = await readConnectorDiscovery(this.current.connectionRoot);
        if (!isDeepStrictEqual(read.connection, this.current.connection) || !isDeepStrictEqual(read.discovery, this.discovery)) throw new HotelError('PROFILE_MISMATCH');
        this.current = await this.options.state.reserve(this.current, ticket.ticket.id);
        this.reserved = ticket.ticket.id;
        this.issued++; // the one `credentials.submit` the reserved lane sends for this ticket
        this.check();
    }
    async close(cancel = false): Promise<void> {
        await this.end(cancel);
    }
    private async end(cancel: boolean): Promise<void> {
        // Cleanup uses N1's fixed original reference; never renew the deadline.
        // Cancellation remains possible even when local state has drifted.
        try {
            const result = cancel || this.signal.aborted || this.terminal ? await this.client.cancel(this.referenceValue) : await this.client.finish(this.referenceValue);
            if (result.cleanup === 'pending' || result.cleanup === 'unconfirmed') throw new ConnectorError('cleanup-unconfirmed');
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
