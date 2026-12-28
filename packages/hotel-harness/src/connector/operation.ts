import {isDeepStrictEqual} from 'node:util';
import {bounds, clientHelloSchema, methods, negotiate, refusalDiagnosticMinor, type Method, type Params} from './compat/legacy-contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex, type ClientHello} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {HotelError} from '../errors.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {HotelConnectorClient, ConnectorError, type OperationReference} from './client.js';
import type {ConnectorDial} from '../../../browser-extension/src/hotel/connector/transport/host.js';
import {readConnectorDiscovery} from './client-discovery.js';
import {attachConnectorStep, markBoundary, marked, markHumanWaitCancellation} from './diagnostics.js';
import {defaultExtensionWake, wakeRetryMs, type ExtensionWake} from './wake.js';
import {elapsedSince, hotelTrace, outcomeOfCode, slug, traceClient} from './trace.js';
import {LocalHotelState, type LocalStateSnapshot} from './state.js';
import {acquireCredentialLane} from './credential-lane.js';
import {readInstallationConnection} from '../../../browser-extension/src/installation-target.js';
import {primitiveCapability, primitiveLimits} from '../../../browser-extension/src/primitives/wire.js';
import type {PrimitiveClient, PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import {loadSourcePolicy} from '../../../browser-policy/load.js';
import {traceCall} from './trace.js';
import {traceChildTab} from '../../../domain_api/request-trace.js';
import {frontTurns} from '../../../domain_api/front-turn.js';
import {hiddenTabs} from '../../../domain_api/tab-placement.js';
import {hiddenGrant} from './hidden-grant.js';
import {hotelPassword, type HotelPassword} from './password-route.js';
import {passwordRoute} from '../../../password-extension/src/local/index.js';
import type {HumanProofTrigger} from './primitive-human.js';

/** The pseudo-method every hotel run requires: the connector's `primitive` method
 * (browser-primitives v1). */
export const primitiveMethod = 'primitive' as unknown as Method;

/** One human sign-in step (the signed-out fallback spec, 2026-12-23): the person has
 * `humanPersonWindowMs` from the moment the sign-in tab is actually shown to them (presented in its
 * front turn), and the whole step ends at most `humanLoginWindowMs` after the handoff starts (up to
 * `signInTurnWaitMs` waiting for the turn, then the person's two minutes). Nothing extends either,
 * a person partway through included. Inside the connector's own, longer `bounds.humanWaitMs`. */
export const humanPersonWindowMs = 120_000;
export const humanLoginWindowMs = 180_000;
/** The primitive human wait (`watchHuman`): one `tab.state` poll, one proof slice, one tab step's bound (tests shorten them). */
export const humanWaitTiming = {pollMs: 2000, sliceMs: 30_000, stepMs: 10_000};
/** The sign-in's longest wait for a front turn (r30 shared contract): any holder's hold limit is
 * 20 s (`frontTurnTiming.holdMs`), so the sign-in gets the next turn after at most one held one. */
export const signInTurnWaitMs = 21_000;

export type OperationClient = Pick<HotelConnectorClient, 'open' | 'cancel' | 'finish' | 'close'>;
export interface LocalOperationOptions {
    state: LocalHotelState;
    logicVersion: string;
    /** Profile sessions only: a shared `search` or an exclusive `authentication`. */
    purpose: 'search' | 'authentication';
    requiredMethods: readonly Method[];
    durationMs?: number;
    admissionMs?: number;
    signal?: AbortSignal;
    /** Fixture/integration seam, with the exact N1 client interface. */
    connect?: (options: Parameters<typeof HotelConnectorClient.connect>[0]) => Promise<OperationClient>;
    /** Wake on connect failure (wake.ts). Defaults to the process-wide wake the CLI configures;
     * absent there (library, tests), a connect timeout fails as before. */
    wake?: ExtensionWake;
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
    /** The tab handle this operation last presented (`tab.present`), once per handle. */
    private presented?: string;
    /** The human wait's sign-in tab and whether it last read visible (`watchHuman`): a visible read
     * arms one notice, the next hidden read (another tab covered it) sends it. */
    private humanCover?: {tab: string; shown: boolean};
    /** The run's site-named sign-in notice, repeated once per cover of the waiting tab. */
    private humanCoverNotice?: () => void;
    /** The sign-in's hold on the front (`frontTurns.signIn`), given back when the human phase ends, or
     * before a closed tab's replacement takes its turn. */
    private signInProtection?: {release(): Promise<void>};
    private terminal = false;
    private stoppedBy?: 'cancelled' | 'timeout';
    /** The attempt (credential ticket) ID this operation durably reserved, if any. */
    private reserved?: string;
    private abortListener: () => void;
    /** Release of the credential lane this operation holds, from `admitCredential` until
     * `releaseCredential` (deferred until a running native delivery settles). */
    private lane?: () => void;
    private native?: Promise<void>;
    /** The listener's own client, before the trace wrapper (its `primitive` method). */
    private raw?: Partial<Pick<HotelConnectorClient, 'primitive'>>;
    private primitiveValue?: PrimitiveGrant;
    private passwordValue?: HotelPassword;
    /** The provider's own read is running (`read`), not an account check or a sign-in. */
    private reading = false;
    private constructor(private readonly options: LocalOperationOptions) {
        const duration = options.durationMs ?? bounds.operationDefaultMs;
        if (!Number.isSafeInteger(duration) || duration < 1 || duration > bounds.operationMaxMs) throw new ConnectorError('invalid-input');
        if (options.admissionMs !== undefined && (!Number.isSafeInteger(options.admissionMs) || options.admissionMs < 1 || options.admissionMs > bounds.admissionMaxMs)) throw new ConnectorError('invalid-input');
        if (!['search', 'authentication'].includes(options.purpose) || options.requiredMethods.some(method => method !== primitiveMethod && !Object.hasOwn(methods, method))) throw new ConnectorError('invalid-input');
        this.requestedDeadline = Date.now() + duration;
        this.signal = this.controller.signal;
        this.abortListener = () => this.controller.abort();
        options.signal?.addEventListener('abort', this.abortListener, {once: true});
        if (options.signal?.aborted) this.controller.abort();
        this.hello = immutableAccountSnapshot({clientId: randomHex(), logicVersion: options.logicVersion, protocols: [{major: 1, minMinor: 0, maxMinor: refusalDiagnosticMinor}], // minor 1: the 2.7.1 error-diagnostic opt-in, not a version
            requiredCapabilities: [...new Set([...['operation.open', 'operation.state', 'operation.cancel', 'operation.close', ...options.requiredMethods.filter(method => method !== primitiveMethod)].map(method => methods[method as Method].capability), ...options.requiredMethods.includes(primitiveMethod) ? [primitiveCapability] : []])]});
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
            // No file lock survives snapshot(), including while all slots/site
            // leases are occupied or while Chrome is absent.
            const connect = async (ms: number) => {
                const started = performance.now(), source = options.state.source;
                // What reached this command's listener before the extension connected: the listener
                // bound, then the first offscreen probe, upgrade and transport challenge (each with its
                // time since the bind), and their counts on the end record. Socket callbacks run outside
                // the call's trace scope, so the points are written in this one. Once the connect settles the
                // observer records nothing: no point follows the end record and its counts stay as written.
                const inScope = AsyncLocalStorage.snapshot(), counts = {upgrades: 0, refused: 0, probe: 0}, first = new Set<string>();
                let settled = false;
                const observe = (dial: ConnectorDial) => {
                    if (settled) return;
                    if (dial.kind === 'upgrade') counts.upgrades++; else if (dial.kind === 'refused') counts.refused++; else if (dial.kind === 'probe') counts.probe++;
                    if (dial.kind === 'refused' || first.has(dial.kind)) return;
                    if (dial.kind !== 'listen') first.add(dial.kind);
                    inScope(() => hotelTrace({source, stage: 'admission', step: 'connector-' + dial.kind, phase: 'point', ...dial.kind === 'listen' ? {} : {dur: dial.ms}}));
                };
                try {
                    const client = await marked((options.connect ?? HotelConnectorClient.connect)({enabled: true, root: op.current.connectionRoot, hello: op.hello, admissionMs: ms, signal: op.signal, source, observe}), {at: 'connect'});
                    settled = true;
                    hotelTrace({source, stage: 'admission', step: 'connector-connect', phase: 'end', outcome: 'completed', dur: elapsedSince(started), counts: {...counts}});
                    return client;
                } catch (error) {
                    settled = true;
                    const code = error instanceof ConnectorError ? error.code : undefined;
                    hotelTrace({source, stage: 'admission', step: 'connector-connect', phase: 'end', outcome: code ? outcomeOfCode(code) : 'failed', error: slug(code) ?? 'other', dur: elapsedSince(started), counts: {...counts}});
                    throw error;
                }
            };
            try { op.client = await connect(admissionMs); }
            catch (error) {
                // Nothing dialled this command's listener: Chrome may not have started the extension's
                // worker. Open its wake page once, then retry connect once within a bounded window.
                const wake = options.wake ?? defaultExtensionWake();
                if (!(error instanceof ConnectorError && error.code === 'admission-timeout') || !wake || op.signal.aborted || op.deadline - Date.now() <= 0) throw error;
                const notStarted = () => attachConnectorStep(new HotelError('HOTEL_EXTENSION_NOT_STARTED'), 'connector-connect-admission-timeout');
                const woke = await wake(op.discovery.extensionId);
                hotelTrace({source: options.state.source, stage: 'admission', step: 'extension-wake', phase: 'point', outcome: woke ? 'completed' : 'failed'});
                if (!woke) throw notStarted();
                op.check();
                try { op.client = await connect(Math.max(1, Math.min(wakeRetryMs, op.remaining()))); }
                catch (retry) { throw retry instanceof ConnectorError && retry.code === 'admission-timeout' ? notStarted() : retry; }
            }
            op.raw = op.client as Partial<Pick<HotelConnectorClient, 'primitive'>>;
            // Always on: every connector call's method, route class, outcome and duration (trace.ts).
            op.client = traceClient(op.client, options.state.source);
            // Only an authentication operation can hold a human step: the connector's operation covers
            // the working time plus one human window, inside its own maximum.
            const humanRoom = options.purpose === 'authentication' ? humanLoginWindowMs : 0;
            const durationMs = Math.min(op.remaining() + humanRoom, bounds.operationMaxMs);
            // The requested length is how long a process that dies without a cancel holds the site lease.
            hotelTrace({source: options.state.source, stage: 'admission', step: 'operation-duration', phase: 'point', counts: {'requested-ms': Math.max(0, Math.round(durationMs))}});
            const opening = op.opening = op.client.open({provider: options.state.source, purpose: options.purpose, durationMs, admissionMs: Math.min(admissionMs, op.remaining())});
            // An abandoned admission may finish later. Cancel its exact owner;
            // never open another operation or silently release an uncertain lease.
            const reference = await marked(op.bounded(() => opening), {at: 'admission'});
            op.referenceValue = immutableAccountSnapshot({...reference, deadline: Math.min(reference.deadline, op.requestedDeadline + humanRoom)});
            // On an installation with the `primitive` method this operation's one grant, over every
            // class the source's reviewed policy names, for the operation's whole connector life.
            if (op.discovery.connector.capabilities.includes(primitiveCapability) && op.raw?.primitive) {
                const call = traceCall(options.state.source);
                const client = await marked(op.bounded(() => op.raw!.primitive!(options.state.source, call.operation)), {at: 'admission'});
                // Read once per sign-in; on a site that is on, the grant cannot fill a password at all.
                const other = options.purpose === 'authentication' && passwordRoute(options.state.source) === 'password-extension';
                const {policy} = await loadSourcePolicy(options.state.source), classes = other ? policy.classes.filter(name => name !== 'credential') : policy.classes;
                const grant = await marked(op.bounded(() => client.open({classes, ttlMs: Math.max(1, Math.min(primitiveLimits.grantMaxMs, op.referenceValue.deadline - Date.now()))})), {at: 'admission'});
                const held = op.hold(grant, other ? hotelPassword(options.state.source, op.signal) : undefined);
                // The grant's child-tab ancestry, for the whole grant (until its close): evidence for the
                // request trace's child-tab check, never a decision here.
                held.onEvent(event => traceChildTab(call, event));
            }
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
    /** Every user of the grant gets it from here on, so its limits are put on it here: the hidden read's,
     * and outside them the fence that stops actions after an unknown entry by the password extension. */
    private hold(grant: PrimitiveGrant, password?: HotelPassword): PrimitiveGrant {
        const own = this.hidden ? hiddenGrant(grant, this.options.state.source, () => this.reading) : grant;
        this.passwordValue = password;
        return this.primitiveValue = password ? password.fence.wrap(own) : own;
    }
    /** The owner and proof of the connector operation; its `deadline` is the working end below. */
    get reference(): OperationReference { return immutableAccountSnapshot({...this.referenceValue, deadline: this.deadline}); }
    /** The working end: the requested end plus the time spent in the human step (the working clock
     * stands still while the person signs in), never past the connector's own end. */
    get deadline(): number { return Math.min(this.humanStarted === undefined ? this.requestedDeadline + this.humanSpent : Infinity, this.referenceValue?.deadline ?? Infinity); }
    /** Time spent in this operation's human sign-in step so far; it is outside the working time. */
    get humanMs(): number { return this.humanSpent; }
    get snapshot(): LocalStateSnapshot { return immutableAccountSnapshot(this.current); }
    /** The lane's grant (browser-primitives v1), opened at admission; undefined before that. */
    get primitive(): PrimitiveGrant | undefined { return this.primitiveValue; }
    /** The password extension, when it enters this site's password; undefined: the browser extension does. */
    get password(): HotelPassword | undefined { return this.passwordValue; }
    /** A client view whose grant is this operation's own: it is opened once, kept for the operation's
     * life and closed by `close`, so a provider's `close` of it does nothing. */
    primitives(): PrimitiveClient {
        const grant = this.primitiveValue;
        if (!grant) throw new ConnectorError('update-required');
        const shared: PrimitiveGrant = {id: grant.id, deadline: grant.deadline, epoch: grant.epoch, call: (command, params, options) => grant.call(command, params, options),
            onEvent: listener => grant.onEvent(listener), close: async () => ({cleanup: 'confirmed'})};
        return {source: this.current.source, policyDigest: '', open: async () => shared};
    }
    get installationId(): string { return this.discovery.installationId; }
    /** Whether the installed extension advertises `capability`. */
    offers(capability: string): boolean { return this.discovery.connector.capabilities.includes(capability); }
    get purpose(): LocalOperationOptions['purpose'] { return this.options.purpose; }
    /** This operation reads in hidden tabs: during `read` its grant creates every tab emulated and refuses
     * to show one, so a provider's read takes no front turn. Account checks and sign-in are as ever. */
    get hidden(): boolean { return hiddenTabs(this.options.state.source); }
    /** Runs the provider's read, the part of the operation a hidden source hides. */
    async read<T>(work: () => Promise<T>): Promise<T> {
        this.reading = true;
        try { return await work(); } finally { this.reading = false; }
    }
    /** The attempt ID this operation reserved before its one credential dispatch. */
    get reservedAttempt(): string | undefined { return this.reserved; }
    /** The installation pin (the connection file and each profile's joint proof) is still the one this
     * operation opened with. Checked at the boundaries, not before every browser call; recovery runs it
     * immediately before the saved-password entry. */
    assertInstallation(): void {
        if (this.current?.target?.kind !== 'joint') return;
        if (!isDeepStrictEqual(readInstallationConnection(this.current.target), this.current.installationConnection)) throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
        this.options.state.assertInstallation();
    }
    remaining(): number { this.check(); return Math.min(this.deadline, this.referenceValue?.deadline ?? Infinity) - Date.now(); }
    check(): void {
        if (this.stoppedBy) throw new ConnectorError(this.stoppedBy);
        if (this.signal.aborted) throw new ConnectorError('cancelled');
        if (Date.now() >= Math.min(this.deadline, this.referenceValue?.deadline ?? Infinity)) throw new ConnectorError('timeout');
        if (this.terminal) throw new ConnectorError('effect-unknown');
    }
    private async bounded<T>(work: () => Promise<T>): Promise<T> {
        this.check();
        let timer: ReturnType<typeof setTimeout> | undefined, abort: () => void = () => {};
        try {
            return await Promise.race([work(), new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    // A caller abort or existing stop wins over the expiry.
                    try { this.check(); }
                    catch (error) {
                        if (error instanceof ConnectorError && error.code === 'timeout' && !this.stoppedBy) {
                            this.terminal = true; this.stoppedBy = 'timeout'; this.controller.abort();
                        }
                        reject(error); return;
                    }
                    this.terminal = true; this.stoppedBy = 'timeout'; reject(new ConnectorError('timeout')); this.controller.abort();
                }, Math.max(0, this.deadline - Date.now()));
                abort = () => {
                    this.terminal = true; this.stoppedBy ??= 'cancelled';
                    reject(new ConnectorError(this.stoppedBy));
                };
                this.signal.addEventListener('abort', abort, {once: true});
                if (this.signal.aborted) abort();
            })]);
        } finally {clearTimeout(timer); this.signal.removeEventListener('abort', abort);}
    }
    /** N5 accessor and N6–N8 engine seam: bounded by the operation's deadline and signal; a late
     * completion is never published. */
    outsideLocks<T>(work: (signal: AbortSignal, deadline: number) => Promise<T>): Promise<T> { return this.bounded(() => work(this.signal, this.deadline)); }
    /** A wait of the human phase that resolves early on the operation's abort (the caller's `check`
     * then gives the outcome), or when the `done` handed to `started` is called. */
    rest(ms: number, started?: (done: () => void) => void): Promise<void> {
        return this.outsideLocks(signal => new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
            const timer = setTimeout(done, Math.max(0, ms));
            signal.addEventListener('abort', done, {once: true});
            started?.(done);
        }));
    }
    /** Whether this operation showed `tab` to the person (`tab.present` in the human wait): a
     * confirmed removal after that is the person closing the sign-in tab (recovery.ts). */
    shown(tab: string): boolean { return this.presented === tab; }
    /** The human wait (connector/primitive-human.ts); the extension has no human step. The owned
     * tab is presented once per handle (`tab.present`, during this authorized handoff only), then followed through `tab.state` every two seconds and the
     * grant's tab events, until its address changes or a 30 s slice passes; the chain's local proof
     * then decides. Only a confirmed removal (`tab-gone`, or the grant's `tab.removed` event for this
     * handle) is `closed`. A null address is no removal: it can also be an off-policy page. The
     * window's fixed end is `LOGIN_TIMEOUT`. */
    async watchHuman(tab: Params<'human.wait'>['tab']): Promise<'closed' | HumanProofTrigger> {
        if (this.purpose === 'search') throw new ConnectorError('unauthorized-action');
        const grant = this.primitiveValue;
        if (!grant) throw new ConnectorError('update-required');
        this.check();
        const own = this.humanStarted === undefined;
        const end = this.beginHuman();
        let removed = false, wake: (() => void) | undefined;
        const off = grant.onEvent(event => {
            if (event.tab !== tab.id) return;
            if (event.kind === 'tab.removed') removed = true;
            if (event.kind === 'tab.removed' || event.urlChanged === true) wake?.();
        });
        const gone = (error: unknown) => (error as {code?: unknown}).code === 'tab-gone';
        try {
            if (end <= Date.now()) throw this.loginTimeout();
            const href = async (): Promise<string | null | 'closed'> => {
                if (removed) return 'closed';
                let state: {href: string | null; visibilityState?: string};
                try { state = await grant.call('tab.state', {tab: tab.id}, {timeoutMs: humanWaitTiming.stepMs}); }
                catch (error) { if (gone(error)) return 'closed'; throw error; }
                // Outside the tab read: the repeat notice can never change the wait's outcome.
                this.followCover(tab.id, state.visibilityState);
                return state.href;
            };
            if (this.presented !== tab.id) {
                const shown = await this.presentInTurn(tab.id, end, async () => {
                    try { await grant.call('tab.present', {tab: tab.id}, {timeoutMs: humanWaitTiming.stepMs}); return true; }
                    catch (error) { if (gone(error)) return false; throw error; }
                });
                if (shown === 'closed') return 'closed';
                // r37: no turn yet. The chain's own signed-in proof reads the tab as it stands, so an
                // account that is already signed in ends the phase with nothing shown; otherwise the
                // next wait takes again.
                if (shown === 'waiting') {
                    const now = await href();
                    return now === 'closed' ? 'closed' : {kind: 'slice', href: now};
                }
            }
            const first = await href();
            if (first === 'closed') return 'closed';
            const sliceEnd = Math.min(end, Date.now() + humanWaitTiming.sliceMs);
            for (let left = sliceEnd - Date.now(); left > 0; left = sliceEnd - Date.now()) {
                await this.rest(Math.min(humanWaitTiming.pollMs, left), done => { wake = done; });
                this.check();
                const now = await href();
                if (now === 'closed') return 'closed';
                if (now !== first) return {kind: 'url-changed', href: now};
            }
            if (Date.now() >= end) throw this.loginTimeout();
            return {kind: 'slice', href: first};
        } catch (error) {
            // A cancelled wait keeps its observed cause, as on the connector's human.wait: a cancellation
            // after the tab's confirmed removal, or the local abort. Its code is unchanged.
            const cause = removed ? 'human-tab-closed' : this.signal.aborted ? 'local-abort' : undefined;
            if (cause && error instanceof ConnectorError && error.code === 'cancelled') {
                markHumanWaitCancellation(error, cause);
                markBoundary(error, {at: 'call', method: 'human.wait'});
            }
            throw error;
        } finally { off(); if (own) this.endHuman(); }
    }
    /** The sign-in tab's one show (r30 shared contract): a priority front turn, waited for beside at
     * most one held turn (`signInTurnWaitMs`), then `frontTurns.signIn` keeps the front from the first
     * show (`SIGN_IN_FRONT_MS`) until the human phase ends. The readiness notice has already gone out.
     * With no turn (something took the front in the gap), or a show that was not protected, it waits one
     * poll and returns `waiting`: the caller's chain proof reads the tab between attempts (r37), and the
     * next human wait takes again while the window lasts. It never presents without a turn. A replacement for a closed tab first gives
     * back that tab's protection: a held protection refuses every take, this sign-in's own included. */
    private async presentInTurn(tab: string, end: number, present: () => Promise<boolean>): Promise<'closed' | 'shown' | 'waiting'> {
        await this.releaseProtection();
        this.check();
        if (Date.now() >= end) throw this.loginTimeout();
        const turn = await this.outsideLocks(signal => frontTurns.take({source: this.current.source, operation: 'sign-in', stage: 'sign-in'},
            {priority: true, waitMs: Math.min(signInTurnWaitMs, end - Date.now()), signal}));
        if (turn.got) {
            let shown = false;
            const protection = await frontTurns.signIn(turn, async () => { shown = await present(); });
            // Not protected: nothing was shown (another protection, or the turn was gone); take again.
            if (protection.protected && !shown) { await protection.release(); return 'closed'; }
            if (protection.protected) {
                this.signInProtection = protection;
                this.presented = tab;
                this.shownToPerson();
                return 'shown';
            }
        }
        await this.rest(Math.min(humanWaitTiming.pollMs, end - Date.now()));
        this.check();
        if (Date.now() >= end) throw this.loginTimeout();
        return 'waiting';
    }
    /** The run's sign-in notice for a covered waiting tab (connector-run.ts `runWork`). */
    onHumanCovered(notice: () => void): void { this.humanCoverNotice = notice; }
    /** One `tab.state` read of the waiting tab: visible arms the notice, the next hidden read sends it
     * once (one notice per cover). An unread value changes nothing; a new handle starts unarmed.
     * Delivery is best-effort: anything the notice throws is dropped. */
    private followCover(tab: string, visibility: string | undefined): void {
        if (this.humanCover?.tab !== tab) this.humanCover = {tab, shown: false};
        if (visibility === 'visible') this.humanCover.shown = true;
        else if (visibility === 'hidden' && this.humanCover.shown) {
            this.humanCover.shown = false;
            try { this.humanCoverNotice?.(); } catch { /* a repeat is best-effort */ }
        }
    }
    /** The sign-in tab is visible to the person for the first time in this phase: their two minutes
     * start now, inside the phase's overall end (which only ever moves earlier). Returns the end. */
    private shownToPerson(): number {
        if (!this.personShown) { this.personShown = true; this.humanEnd = Math.min(this.humanEnd!, Date.now() + humanPersonWindowMs); }
        return this.humanEnd!;
    }
    private personShown = false;
    /** Starts (or rejoins) the one human phase: `humanLoginWindowMs` (the overall cap) is fixed once, by
     * the first call, immediately before the first readiness notification; the first show of the tab
     * brings it in to the person's window (`shownToPerson`), and nothing restarts or extends it. Until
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
        void this.releaseProtection();
    }
    private async releaseProtection(): Promise<void> {
        const protection = this.signInProtection;
        this.signInProtection = undefined;
        await protection?.release();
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
    /** The in-process credential lane, before the saved slot is taken, a ticket is reserved or a
     * dispatch is published. The wait holds no file lock and ends at `end` (the credential-preparation
     * page end), the operation deadline or its signal. It supplies no session evidence or authority. */
    async admitCredential(end = this.deadline): Promise<void> {
        if (this.purpose === 'search' || this.reserved || this.lane) throw new ConnectorError('unauthorized-action');
        this.check();
        // The accessor takes no shared lock, so each source has its own lane.
        this.lane = await acquireCredentialLane(Math.min(end, this.deadline), this.signal, this.primitiveValue ? this.snapshot.source : undefined);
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
        this.check();
    }
    async close(cancel = false): Promise<void> {
        // Cleanup uses N1's fixed original reference; never renew the deadline.
        // Cancellation remains possible even when local state has drifted.
        try {
            // Before the site is given back: its next sign-in listens on the same port.
            await this.passwordValue?.close();
            // The grant closes first, closing its tabs; the listener's close disposes the lane anyway.
            let grantClosed = true;
            if (this.primitiveValue) {
                const grant = this.primitiveValue;
                this.primitiveValue = undefined;
                grantClosed = (await grant.close().catch(() => undefined))?.cleanup === 'confirmed';
            }
            const result = cancel || this.signal.aborted || this.terminal ? await this.client.cancel(this.referenceValue) : await this.client.finish(this.referenceValue);
            if (result.cleanup === 'pending' || result.cleanup === 'unconfirmed' || !grantClosed) throw new ConnectorError('cleanup-unconfirmed');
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
