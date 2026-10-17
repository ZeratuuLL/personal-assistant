import {methods, type Handle, type Method, type Params, type Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {HotelAccountStage} from '../../../../browser-extension/src/hotel/protocol.js';
import {HotelError} from '../../errors.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import {HiltonAccountTrace} from './account-errors.js';
import {factOf, identityOf, truncated, type HiltonOperation, type Observation} from './connector-observation.js';

export const hiltonHomeURL = 'https://www.hilton.com/en/hilton-honors/guest/my-account/';
export const hiltonLoginURL = 'https://www.hilton.com/en/hilton-honors/login/';
/** Methods the account driver needs beyond the HotelRecoveryPolicy ones. */
export const hiltonAccountMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'sdk.read', 'fetch.read', 'document.probe', 'private.release'] as const satisfies readonly Method[];

type Pending = {state: 'pending'; stage: HotelAccountStage};
type Terminal = {state: 'signed-out' | 'access-denied' | 'challenge' | 'site-changed' | 'network-error'; stage?: HotelAccountStage};
export type HiltonInspection = {state: 'authenticated'; observation: Observation} | Pending | Terminal;
type Settled = Exclude<HiltonInspection, {state: 'authenticated'}>;
const pending = (stage: HotelAccountStage): Pending => ({state: 'pending', stage});
const siteChanged = (stage: HotelAccountStage): Terminal => ({state: 'site-changed', stage});

/** Fact to stage mapping of hiltonPage; the same mapping connector-hilton-sdk-fixtures
 * pins against the original 0.3 results. */
export function interpretSession(r: Observation): HiltonInspection {
    const f = (id: string) => String(factOf(r, id) ?? 'unobserved');
    const negative = (): HiltonInspection | undefined => f('page.password-visible') === 'true' ? {state: 'signed-out', stage: 'sdk-false-password-field'} : f('page.signin-visible') === 'true' ? {state: 'signed-out', stage: 'sdk-false-signin-control'} : undefined;
    if (truncated(r)) return siteChanged('scripting-failure');
    if (f('page.refusal') === 'true') return {state: 'access-denied'};
    const phase = f('sdk.error-phase');
    if (['method-before', 'call-before'].includes(phase)) return siteChanged('login-state-error');
    if (f('sdk.method-before-kind') === 'other') return siteChanged('login-state-unavailable');
    if (f('sdk.login-before') !== 'true') {
        if (f('sdk.login-before') === 'false') { const n = negative(); if (n) return n; }
        if (f('sdk.present') === 'false') return pending(f('reference-page.present') === 'true' ? 'sdk-missing-reference-page' : f('login-title.present') === 'true' && (f('page.signin-visible') === 'true' || f('page.password-visible') === 'true') ? f('app-shell.present') === 'true' ? 'sdk-missing-login-app' : 'sdk-missing-login-page' : f('app-shell.present') === 'true' ? 'sdk-missing-app-shell' : 'sdk-missing');
        return pending(['absent', 'null'].includes(f('sdk.method-before-kind')) ? 'login-state-unavailable' : 'sdk-pending');
    }
    if (f('sdk.promise-before-descriptor') === 'absent') return siteChanged('guest-promise-missing');
    if (f('sdk.promise-before-descriptor') === 'accessor') return siteChanged('guest-promise-accessor');
    if (f('sdk.promise-before-kind') === 'null') return pending('guest-promise-pending');
    if (f('sdk.promise-before-kind') !== 'native-promise') return siteChanged('guest-promise-non-native');
    if (phase === 'await') return {state: 'network-error', stage: 'guest-promise-error'};
    if (phase === 'receiver-after') return siteChanged('scripting-failure');
    if (f('sdk.receiver-same') === 'false') return pending('sdk-changed');
    if (['method-after', 'call-after'].includes(phase)) return siteChanged('login-state-error');
    if (['absent', 'null'].includes(f('sdk.method-after-kind'))) return pending('login-state-unavailable');
    if (f('sdk.method-after-kind') === 'other') return siteChanged('login-state-unavailable');
    if (f('sdk.login-after') !== 'true') {
        if (f('sdk.login-after') === 'false') { const n = negative(); if (n) return n; }
        return pending('sdk-pending');
    }
    if (phase === 'descriptor-after') return siteChanged('guest-promise-error');
    if (f('sdk.promise-after-descriptor') === 'absent') return siteChanged('guest-promise-missing');
    if (f('sdk.promise-after-descriptor') === 'accessor') return siteChanged('guest-promise-accessor');
    if (f('sdk.promise-same') === 'false') return pending('guest-promise-changed');
    const identity = identityOf(r, 'hilton.member-sdk');
    if (identity?.shape === 'valid') return {state: 'authenticated', observation: r};
    return siteChanged(f('sdk.member-nullish') === 'true' ? 'member-identity-missing' : 'member-identity-invalid');
}
/** hiltonNativeAccount's cookie and refusal part; 'request' means the guest read may run. */
export function interpretNativeMetadata(r: Observation): Settled | 'request' {
    const f = (id: string) => String(factOf(r, id) ?? 'unobserved');
    if (f('reference-page.present') === 'true' || f('page.refusal') === 'true' || f('page.challenge') === 'true') return {state: 'access-denied'};
    const envelope = f('metadata.envelope'), legacy = f('metadata.authentication-present') === 'true' || f('metadata.wso2-present') === 'true';
    if (['invalid', 'over-limit', 'error'].includes(envelope)) return siteChanged('native-metadata-invalid');
    if (envelope === 'absent') return legacy ? siteChanged('native-legacy-unsupported') : pending('native-session-missing');
    if (!legacy && f('metadata.corporate') === 'false' && ['app', 'tempLogin'].includes(f('metadata.token-kind')) && f('metadata.negative-form') === 'true') return {state: 'signed-out'};
    if (f('metadata.token-kind') !== 'user' || f('metadata.corporate') === 'true' || f('metadata.guest-valid') !== 'true') return siteChanged('native-session-unsupported');
    return 'request';
}
/** The registered guest read: member number, guest id echo and metadata continuity. */
export function interpretNativeRequest(r: Observation): HiltonInspection {
    const f = (id: string) => String(factOf(r, id) ?? 'unobserved');
    const status = factOf(r, 'http.status');
    if (status !== 200) return status === 401 ? {state: 'signed-out'} : status === 403 ? {state: 'access-denied'} : {state: 'network-error', stage: 'native-request-failed'};
    const errors = f('graphql.errors-shape');
    if (truncated(r) || f('response.complete') === 'false' || f('response.json') !== 'true' || errors !== 'absent' && !(errors === 'array' && f('graphql.errors') === 'false') || f('guest.request-response-equal') !== 'equal') return siteChanged('native-response-invalid');
    const member = identityOf(r, 'hilton.member-native'), guest = identityOf(r, 'hilton.guest');
    if (member?.shape !== 'valid') return siteChanged('member-identity-invalid');
    if (guest?.shape !== 'valid' || f('metadata.before-after-equal') !== 'equal' || f('metadata.user-token') !== 'true' || f('metadata.non-corporate') !== 'true') return siteChanged('native-session-changed');
    return {state: 'authenticated', observation: r};
}

type TabState = Results<'tab.state'>;
type DocumentHandle = Handle & {kind: 'document'};
type PrivateResult = Params<'private.release'>['result'];
export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ConnectorError('cancelled'));
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(new ConnectorError('cancelled')); };
    const timer = setTimeout(() => { done(); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, {once: true});
});
export const tabReady = async (op: HiltonOperation, tab: Handle & {kind: 'tab'}, ready: 'interactive' | 'complete' = 'interactive'): Promise<TabState> => op.call('tab.wait', {tab, ready});
export const tabCreate = (op: HiltonOperation, route: Params<'tab.create'>['route'], href: string): Promise<TabState> => op.call('tab.create', {route, href, intentId: randomHex()});
export const tabNavigate = (op: HiltonOperation, tab: Handle & {kind: 'tab'}, route: Params<'tab.navigate'>['route'], href: string): Promise<TabState> => op.call('tab.navigate', {tab, route, href, actionId: randomHex()});

export interface HiltonAccountOptions {
    /** Stabilization pauses; tests inject shorter ones. */
    pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Proof window (default 60 s; 0.3 used 20 s). Observed live: a signed-out Hilton account page
     * stays loading for more than 20 s, so a 20 s window can never reach a complete negative. */
    windowMs?: number;
    /** How long the sign-in tab may take to render a settled login form (default 20 s). */
    loginFormMs?: number;
    /** How long an SDK-false page may take to finish loading before its stability samples (default
     * 45 s). It is clamped inside the proof window and never extends it. */
    documentCompleteMs?: number;
    /** Human-tab preparation: create or navigate, then a settled login route (default 30 s). */
    humanTabMs?: number;
}

/** The phase end passed the time an evidence call or a stabilization pause needed. Local to the
 * driver: an expired proof is unavailable, never signed-out or authenticated evidence. */
class PhaseExpired extends Error {
    constructor(readonly end: number) { super('phase-expired'); }
}
/** An operation bounded by a fixed phase end; `expired` is set once the phase ended any evidence
 * work, after which no further inspection starts. */
type Phased = HiltonOperation & {readonly end: number; expired: boolean};
const expire = (op: Phased): PhaseExpired => { op.expired = true; return new PhaseExpired(op.end); };
/** Per-call request caps. Readiness, snapshots and readiness probes get an explicit 5 s; other
 * reads and effects keep their method default. All are reduced by the phase and operation time left. */
const readCapMs = 5000;
const capOf = (method: Method) => method === 'tab.state' || method === 'tab.wait' || method === 'document.probe' ? readCapMs : methods[method].defaultTimeoutMs;
/** A local request timeout of a read with operation and phase time left: not evidence either way. */
const transient = (error: unknown, op: HiltonOperation) => error instanceof ConnectorError && error.code === 'timeout' && op.remaining() > 0 && !op.signal.aborted;
/** The complete retry allowlist for rejected page reads. A future connector code is a stop until it
 * is deliberately classified here. Local read timeouts are handled separately by `transient`, only
 * at the readiness/snapshot/probe boundaries where the specification permits them. */
const retryablePageReadCodes: readonly string[] = ['invalid-result', 'incomplete', 'oversized', 'internal-error'];
const isStop = (inspection: HiltonInspection) => !['pending', 'signed-out', 'authenticated'].includes(inspection.state);

/** One outcome of a set of parallel or settled work: a thrown error (already classified: terminal or
 * phase expiry; `cleanup` marks a mandatory release failure) or a classified inspection. */
type Outcome = {error: unknown; cleanup?: true} | {inspection: HiltonInspection};
/** The total precedence, lower wins; equal ranks keep the earlier outcome, so neither arrival order
 * nor the clock decides between ranks:
 *   1. explicit terminal stops: cancellation, operation expiry, ownership/authority/budget/effect/
 *      cleanup refusals, origin mismatch, access denied, challenge;
 *   2. observed provider refusals (a changed or refused site);
 *   3. network errors;
 *   4. retryable scripting failures and other inconclusive (pending) states;
 *   5. phase expiry;
 *   6. unconfirmed signed-out or authenticated candidates. */
const rank = (outcome: Outcome): number => {
    if ('inspection' in outcome) {
        const state = outcome.inspection.state;
        return state === 'access-denied' || state === 'challenge' ? 1 : state === 'site-changed' ? 2 : state === 'network-error' ? 3 : state === 'pending' ? 4 : 6;
    }
    return outcome.cleanup ? 0 : outcome.error instanceof PhaseExpired ? 5 : 1;
};
const settleOutcome = (outcome: Outcome): HiltonInspection => { if ('inspection' in outcome) return outcome.inspection; throw outcome.error; };

/** Internal control flow only. Classified failures never escape into another error classifier. */
class InspectionInterrupted extends Error {}
/** One append-only ledger for an inspection, owned through its cleanup and acceptance cutoff.
 * Candidates are deliberately outside the ledger: only the caller's completed proof can supply
 * one. Every observed stop and interruption is retained, even when a later result wins precedence.
 * A terminal stop vetoes human recovery; a challenge can win only in its absence. Within that
 * constraint the documented ranks apply, with deterministic source order for ties. Cleanup errors
 * always win, including over another terminal failure. */
class InspectionOutcomes {
    private readonly outcomes: Outcome[] = [];
    private candidate: HiltonInspection = pending('document-changing');
    nativeAttempted = false;
    constructor(private readonly human: boolean) {}
    observe<T extends HiltonInspection>(inspection: T): T {
        if (isStop(inspection)) this.outcomes.push({inspection});
        else if (inspection.state === 'pending') this.candidate = inspection;
        return inspection;
    }
    changed(): HiltonInspection {
        return this.nativeAttempted && !this.human ? siteChanged('native-session-changed') : pending('document-changing');
    }
    interrupt(inspection: HiltonInspection): void { this.outcomes.push({inspection}); }
    failure(error: unknown, nativeRead = false): void {
        if (error instanceof InspectionInterrupted) return;
        // Closed allowlist. In particular, a rejected native guest read is never a readiness
        // retry, even before it has returned any observation or in human mode.
        if (error instanceof ConnectorError && error.code === 'unauthorized-origin')
            this.outcomes.push({error: new HotelError('SITE_CHANGED', 'hilton-account-origin-mismatch')});
        else if (error instanceof ConnectorError && (error.code === 'network-error' || (nativeRead || this.nativeAttempted) && retryablePageReadCodes.includes(error.code)))
            this.interrupt({state: 'network-error', stage: 'native-request-failed'});
        else if (!nativeRead && error instanceof ConnectorError && ['document-changed', 'stale-handle', 'node-replaced'].includes(error.code))
            this.interrupt(this.changed());
        else if (!nativeRead && error instanceof ConnectorError && retryablePageReadCodes.includes(error.code))
            this.interrupt(pending('scripting-failure'));
        else this.outcomes.push({error});
    }
    cleanup(error: unknown): void {
        // The raw operation normally throws ConnectorError. Even an unexpected recoverable
        // error from that boundary must not escape as proof expiry or a human challenge.
        if (error instanceof PhaseExpired || error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED') error = new ConnectorError('cleanup-unconfirmed');
        this.outcomes.push({error, cleanup: true});
    }
    confirm(inspection: HiltonInspection): void { this.candidate = inspection; }
    finish(): HiltonInspection {
        const all = [...this.outcomes, {inspection: this.candidate}];
        const terminal = all.filter(outcome => 'error' in outcome ? outcome.cleanup || !(outcome.error instanceof PhaseExpired) : isStop(outcome.inspection) && outcome.inspection.state !== 'challenge');
        const eligible = terminal.length ? terminal : all;
        return settleOutcome(eligible.reduce((best, outcome) => rank(outcome) < rank(best) ? outcome : best));
    }
}

/** AccountDriver over the registered Hilton reads. It keeps one owned tab and
 * closes it in `settle`; a human sign-in leaves the tab on the login route and the
 * following proof reads that page as it stands (0.3 human mode). */
export class HiltonAccountDriver implements AccountDriver {
    private tab: (Handle & {kind: 'tab'}) | undefined;
    private human = false;
    private proven = false;
    private readonly nativeDocuments = new Set<string>();
    private humanNativeChecks = 0;
    /** Results the current inspection received; all released when it ends. */
    private delivered: PrivateResult[] = [];
    /** How far the run got; read by the account and search entrypoints to label a failure. */
    readonly trace = new HiltonAccountTrace();
    constructor(private readonly options: HiltonAccountOptions = {}) {}
    private pause(op: HiltonOperation, ms: number) { return (this.options.pause ?? delay)(ms, op.signal); }
    /** A full stabilization delay inside the phase, or the phase ends: never a shortened delay. */
    private async hold(op: Phased, ms: number): Promise<void> {
        this.open(op);
        if (Date.now() + ms > op.end) throw expire(op);
        await this.pause(op, ms);
        this.open(op);
    }
    /** Diagnostics only: a failing trace never changes a call, a result or an error. */
    private note(record: (trace: HiltonAccountTrace) => void): void { try { record(this.trace); } catch { /* diagnostics only */ } }
    /** The same operation, with every call recorded in the trace. No call is added or changed. */
    private traced(op: HiltonOperation): HiltonOperation {
        const note = this.note.bind(this);
        return {
            call: <M extends Method>(method: M, params: Params<M>, options?: {timeoutMs?: number}): Promise<Results<M>> => {
                note(trace => trace.call(method));
                const result = op.call(method, params, options);
                result.then(value => note(trace => trace.succeeded(method, value)), error => note(trace => trace.failed(error)));
                return result;
            },
            remaining: () => op.remaining(),
            get signal() { return op.signal; },
            get deadline() { return op.deadline; },
            get reference() { return op.reference; },
        };
    }
    /** The operation bounded by a fixed phase end (never renewed). Before each call: cancellation,
     * then operation expiry (both terminal), then phase expiry. Each call carries a positive integer
     * timeout no greater than its cap and the phase and operation time left. A request timeout once
     * the phase ended is phase expiry; once the operation ended it stays a terminal timeout. */
    private phased(op: HiltonOperation, end: number): Phased {
        const check = () => {
            if (op.signal.aborted) throw new ConnectorError('cancelled');
            if (op.remaining() <= 0) throw new ConnectorError('timeout');
            if (end - Date.now() < 1) throw expire(phase);
        };
        const phase: Phased = {
            call: async <M extends Method>(method: M, params: Params<M>, options?: {timeoutMs?: number}): Promise<Results<M>> => {
                check();
                const timeoutMs = Math.floor(Math.min(options?.timeoutMs ?? capOf(method), capOf(method), end - Date.now(), op.remaining()));
                if (timeoutMs < 1) throw expire(phase);
                try { return await op.call(method, params, {timeoutMs}); }
                catch (error) {
                    const readiness = method === 'tab.wait' || method === 'tab.state' || method === 'document.probe' &&
                        (params as Params<'document.probe'>).facts.every(fact => fact === 'document.ready');
                    if (readiness && error instanceof ConnectorError && error.code === 'timeout' && !op.signal.aborted && op.remaining() > 0 && Date.now() >= end) throw expire(phase);
                    throw error;
                }
            },
            end,
            expired: false,
            remaining: () => op.remaining(),
            get signal() { return op.signal; },
            get deadline() { return op.deadline; },
            get reference() { return op.reference; },
        };
        return phase;
    }
    /** After an awaited evidence call, before its result is accepted: the phase is still open. */
    private open(op: Phased): void {
        if (op.signal.aborted) throw new ConnectorError('cancelled');
        if (op.remaining() <= 0) throw new ConnectorError('timeout');
        if (Date.now() >= op.end) throw expire(op);
    }
    /** Accept a classified read: an observed stop (ranks 1-3) stands whatever the clock; anything
     * weaker is accepted only while the operation and the phase are open. */
    private accept(op: Phased, outcomes: InspectionOutcomes, inspection: HiltonInspection): HiltonInspection {
        outcomes.observe(inspection);
        this.open(op);
        return inspection;
    }
    /** A settled, complete owned tab with a usable document (optionally on `route`). Bounded
     * `tab.wait complete` calls poll the lifecycle without attaching until Chrome reports complete;
     * a missing document or a local timeout is retried only inside the phase. */
    private async settledTab(op: Phased, route?: Params<'tab.navigate'>['route']): Promise<TabState> {
        for (;;) {
            let state: TabState | undefined;
            try { state = await op.call('tab.wait', {tab: this.tab!, ready: 'complete', pollMs: 500}); }
            catch (error) { if (!transient(error, op)) throw error; }
            this.open(op);
            if (state?.document && state.ready === 'complete' && (!route || state.route === route)) return state;
            await this.hold(op, 500);
        }
    }

    async humanTab(operation: HiltonOperation): Promise<Params<'human.wait'>['tab']> {
        const op = this.phased(this.traced(operation), Math.min(operation.deadline, Date.now() + (this.options.humanTabMs ?? 30000)));
        this.note(trace => trace.enter('human-tab'));
        this.human = true;
        try {
            // human.wait presents only a settled login route: wait for a pending navigation first.
            if (!this.tab) { this.tab = (await tabCreate(op, 'hilton.login', hiltonLoginURL)).tab; await this.settledTab(op, 'hilton.login'); return this.waiting(this.tab); }
            // Decide only on an observed settled state. A loaded login form and any forward
            // destination the site selected are kept; another settled route navigates once.
            const state = await this.settledTab(op);
            if (state.route !== 'hilton.login') { await tabNavigate(op, this.tab, 'hilton.login', hiltonLoginURL); await this.settledTab(op, 'hilton.login'); }
            return this.waiting(this.tab);
        } catch (error) {
            // Preparation never settled within its own budget: a fixed timeout, no guessed route.
            if (error instanceof PhaseExpired) throw new ConnectorError('timeout');
            throw error;
        }
    }
    /** The policy's human wait (or the saved-credential fill) follows the returned tab. */
    private waiting<T>(tab: T): T { this.note(trace => { trace.enter('human-wait'); trace.call('human.wait'); }); return tab; }
    submitted(): void { this.note(trace => trace.enter('credential-submitted')); }
    async settle(operation: HiltonOperation): Promise<void> {
        const op = this.traced(operation);
        this.note(trace => trace.enter('cleanup'));
        const tab = this.tab;
        this.tab = undefined;
        // The human sign-in is over once its proof is settled; later proofs are ordinary.
        this.human = false; this.proven = false; this.humanNativeChecks = 0; this.nativeDocuments.clear();
        if (tab) await op.call('tab.close', {tab});
        this.note(trace => trace.settledOnce());
    }
    /** Observed live: the sign-in tab reports complete before Hilton's login app renders its
     * form, and the fixed fill then finds no form. As in 0.3, wait for a combined form with
     * its Sign In control, read the same on two samples, before the credential is filled. */
    async credentialDocument(operation: HiltonOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<Handle & {kind: 'document'}> {
        const tab = await openTab();
        const op = this.phased(this.traced(operation), Math.min(operation.deadline, Date.now() + (this.options.loginFormMs ?? 20000)));
        this.note(trace => trace.enter('credential-form'));
        let previous: string | undefined;
        try {
            for (;;) {
                let state: TabState | undefined;
                try { state = await op.call('tab.wait', {tab, ready: 'complete', pollMs: 500}); }
                catch (error) { if (!transient(error, op)) throw error; }
                this.open(op);
                if (state?.document && state.ready === 'complete' && state.route === 'hilton.login') {
                    // login.settled reads React props from the isolated world, where real Chrome
                    // never exposes them (observed live: always false). The fixed submission's own
                    // MAIN-world readiness check gates the click; here a stable combined form suffices.
                    let shape = 'pending';
                    try {
                        const probe = await op.call('document.probe', {document: state.document, facts: ['login.shape', 'login.submit']});
                        const fact = (id: string) => String(probe.facts.find(v => v.id === id)?.value);
                        shape = fact('login.submit') === 'sign-in' ? fact('login.shape') : 'pending';
                    } catch (error) { if (!transient(error, op)) throw error; }
                    this.open(op);
                    if (shape === 'combined' && previous === state.document.id) return state.document as Handle & {kind: 'document'};
                    previous = shape === 'combined' ? state.document.id : undefined;
                } else previous = undefined;
                await this.hold(op, 750);
            }
        } catch (error) {
            if (error instanceof PhaseExpired) throw new HotelError('SITE_CHANGED', 'hilton-account-login-form-unavailable');
            throw error;
        }
    }
    async prove(operation: HiltonOperation, salt: string): Promise<AccountObservation> {
        this.note(trace => trace.beginProof());
        // The proof end is fixed once: the original operation deadline or the window, never renewed.
        const started = Date.now(), end = Math.min(operation.deadline, started + (this.options.windowMs ?? 60000));
        const op = this.phased(this.traced(operation), end);
        let backoff = 150;
        try {
            if (!this.tab) { this.note(trace => trace.enter('tab-create')); this.tab = (await tabCreate(op, 'hilton.home', hiltonHomeURL)).tab; }
            // A document that already gave a proof is never read again: later proofs start on a fresh account document.
            else if (!this.human || this.proven) { this.note(trace => trace.enter('tab-navigate')); await tabNavigate(op, this.tab, 'hilton.home', hiltonHomeURL); }
            while (Date.now() < end && !op.expired) {
                const state = await this.inspection(operation, op, salt);
                this.note(trace => trace.poll());
                if (state.state === 'authenticated') { this.proven = true; return {status: 'authenticated', owner: op.reference.owner, capturedAt: state.observation.capturedAt}; }
                this.note(trace => trace.inspected(state.stage));
                if (state.state === 'signed-out') {
                    if (state.stage === 'sdk-missing-stable-identifier-form' || state.stage === 'sdk-missing-stable-password-form') throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'hilton-account-' + state.stage);
                    return {status: 'signed-out'};
                }
                if (state.state !== 'pending') {
                    const step = 'hilton-account' + (state.stage ? '-' + state.stage : '');
                    throw new HotelError(state.state === 'access-denied' ? 'ACCESS_DENIED' : state.state === 'challenge' ? 'VERIFICATION_REQUIRED' : state.state === 'network-error' ? 'NETWORK_ERROR' : 'SITE_CHANGED', step);
                }
                // Pending pause: 150 ms doubling to 1.5 s, reset each proof, clamped to the remaining
                // window so it never waits past the proof or operation end.
                const wait = Math.min(backoff, end - Date.now());
                if (wait <= 0 || op.expired) break;
                this.note(trace => trace.enter('pause'));
                await this.pause(op, wait);
                backoff = Math.min(1500, backoff * 2);
            }
        } catch (error) { if (!(error instanceof PhaseExpired)) throw error; }
        // The window expired on a pending page: the trace keeps its last stage and document class.
        this.note(trace => trace.enter('expired'));
        // Cancellation and the original operation's expiry stay terminal, also when the window ends with them.
        if (operation.signal.aborted) throw new ConnectorError('cancelled');
        if (operation.remaining() <= 0) throw new ConnectorError('timeout');
        return {status: 'unavailable'};
    }

    /** The sole publication boundary. Inspection, cleanup and the final clock check all feed the
     * same ledger; no catch may select an outcome early or reinterpret an already classified stop. */
    private async inspection(raw: HiltonOperation, op: Phased, salt: string): Promise<HiltonInspection> {
        const delivered: PrivateResult[] = this.delivered = [];
        const outcomes = new InspectionOutcomes(this.human);
        try {
            const state = await this.inspect(op, salt, outcomes);
            if (state.state === 'pending') outcomes.interrupt(state);
        }
        catch (error) { outcomes.failure(error); }
        await this.release(raw, delivered, outcomes);
        try { this.open(op); } catch (error) { outcomes.failure(error); }
        return outcomes.finish();
    }
    private async release(op: HiltonOperation, results: PrivateResult[], outcomes: InspectionOutcomes): Promise<void> {
        for (const result of results.splice(0)) {
            try { await op.call('private.release', {result}); }
            catch (error) {
                this.note(trace => { trace.call('private.release'); trace.failed(error); });
                outcomes.cleanup(error);
                // A failed release cannot excuse releasing the remaining delivered captures.
                // Do not retry this uncertain release; operation settlement owns its remainder.
            }
        }
    }
    /** A delivered read is recorded for release; its classification decides acceptance (accept()). */
    private async read(op: Phased, document: DocumentHandle, salt: string, operation: Params<'sdk.read'>['operation']) {
        const observation = await op.call('sdk.read', {document, operation, salt});
        this.delivered.push(observation.result);
        return observation;
    }
    /** A budgeted Chrome snapshot at an evidence boundary. `same`: the pinned handle at the readiness
     * the branch needs; `changed`: an observed different handle; anything else (no document, loading,
     * insufficient readiness, a local timeout) is `unsettled`, never an asserted replacement. */
    private async snapshot(op: Phased, document: DocumentHandle, need: 'interactive' | 'complete', outcomes: InspectionOutcomes): Promise<'same' | 'changed' | 'unsettled'> {
        let state: TabState;
        try { state = await op.call('tab.state', {tab: this.tab!}); }
        catch (error) { if (transient(error, op)) return 'unsettled'; throw error; }
        const changed = state.document && state.document.id !== document.id;
        // Like a fulfilled provider refusal, an observed native-session change is a stop even
        // when this snapshot's revalidation tail crosses the acceptance cutoff.
        if (changed) { this.note(trace => trace.replaced()); outcomes.observe(outcomes.changed()); }
        this.open(op);
        if (changed) return 'changed';
        if (!state.document || state.ready === 'loading' || state.ready === 'unavailable') return 'unsettled';
        return need === 'complete' && state.ready !== 'complete' ? 'unsettled' : 'same';
    }
    /** Observed live: a signed-out account page reads SDK false while it is still loading, and
     * stays loading past the counted samples. Wait, inside the proof window, for Chrome to report
     * the same document complete, through bounded `tab.wait complete` calls; this only delays the
     * samples, which still require the complete document. Undefined when it completed; otherwise the
     * pending stage (never signed-out evidence). */
    private async documentComplete(op: Phased, document: DocumentHandle): Promise<HiltonInspection | undefined> {
        const wait = this.phased(op, Math.min(op.end, Date.now() + (this.options.documentCompleteMs ?? 45000)));
        const incomplete = pending('sdk-false-document-incomplete');
        try {
            for (;;) {
                let state: TabState | undefined;
                try { state = await wait.call('tab.wait', {tab: this.tab!, ready: 'complete', pollMs: 500}); }
                catch (error) { if (!transient(error, wait)) throw error; }
                this.open(wait);
                if (state?.document && state.document.id !== document.id) { this.note(trace => trace.replaced()); return pending('document-changing'); }
                if (state?.document && state.ready === 'complete') return undefined;
                await this.hold(wait, 500);
            }
        } catch (error) {
            if (error instanceof PhaseExpired && error.end === wait.end) return incomplete;
            throw error;
        }
    }
    private async inspect(op: Phased, salt: string, outcomes: InspectionOutcomes): Promise<HiltonInspection> {
        let inspection: HiltonInspection = pending('document-changing');
        this.note(trace => trace.enter('tab-ready'));
        let first: TabState;
        try { first = await tabReady(op, this.tab!, 'interactive'); }
        catch (error) { if (transient(error, op)) return pending('document-changing'); throw error; }
        this.open(op);
        if (!first.document || first.ready === 'loading' || first.ready === 'unavailable') return pending('document-changing');
        const document = first.document;
        this.note(trace => trace.enter('session-read'));
        inspection = this.accept(op, outcomes, interpretSession(await this.read(op, document, salt, 'hilton.session')));
        if (inspection.state === 'pending' && ['sdk-missing', 'sdk-missing-login-app', 'sdk-missing-login-page', 'sdk-missing-app-shell'].includes(inspection.stage)) {
            const sdk = inspection;
            this.note(trace => trace.enter('native-read'));
            const native = await this.nativeInspect(op, document, salt, sdk, outcomes);
            // Absent metadata is not positive signed-out evidence: keep the SDK stage.
            inspection = !native.attempted && native.inspection.state === 'pending' && native.inspection.stage === 'native-session-missing' ? sdk : native.inspection;
            if (isStop(inspection)) return inspection;
        }
        if (inspection.state === 'pending' && inspection.stage === 'sdk-missing-login-app') {
            const sampleLogin = async (): Promise<HiltonInspection | {state: 'eligible'; shape: string}> => {
                if (await this.snapshot(op, document, 'interactive', outcomes) !== 'same') return pending('document-changing');
                // Both settle before anything is decided, so a delivered read is always released with
                // this inspection. Every outcome of the pair, plus the phase and operation check, goes
                // through the one precedence: arrival order and the clock never choose.
                const [read, form] = await Promise.allSettled([this.read(op, document, salt, 'hilton.session'), op.call('document.probe', {document, facts: ['login.shape', 'login.submit', 'login.settled']})] as const);
                // Record *both* outcomes in fixed source order before any clock check or
                // control-flow decision. Rejections are classified once, at this boundary.
                let next: HiltonInspection | undefined;
                if (read.status === 'rejected') outcomes.failure(read.reason);
                else next = outcomes.observe(interpretSession(read.value));
                const fact = (id: string) => form.status === 'fulfilled' ? String(form.value.facts.find(v => v.id === id)?.value) : 'unobserved';
                let formStop: HiltonInspection | undefined;
                if (form.status === 'rejected') outcomes.failure(form.reason);
                else if (fact('login.shape') === 'denied') formStop = outcomes.observe({state: 'access-denied'});
                else if (fact('login.shape') === 'challenge') formStop = outcomes.observe({state: 'challenge', stage: 'sdk-missing-login-challenge'});
                this.open(op);
                if (read.status === 'rejected' || form.status === 'rejected') throw new InspectionInterrupted();
                if (formStop) return formStop;
                if (next && (next.state !== 'pending' || next.stage !== 'sdk-missing-login-app')) return next;
                const shape = fact('login.shape');
                return fact('login.settled') === 'true' && ['identifier-only', 'combined', 'password-only'].includes(shape) ? {state: 'eligible', shape} : pending('sdk-missing-login-app');
            };
            // The first counted sample is delayed from the initial pin; the second must match.
            // A sample that is not an eligible form is carried on, never returned early: an SDK
            // false enters the stabilization below, and every outcome gets the final document check.
            this.note(trace => trace.enter('login-sample'));
            await this.hold(op, 3000);
            const one = await sampleLogin();
            if (one.state !== 'eligible') inspection = one;
            else {
                await this.hold(op, 1500);
                const two = await sampleLogin();
                inspection = two.state !== 'eligible' ? two : two.shape !== one.shape ? pending('sdk-missing-login-app') :
                    {state: 'signed-out', stage: two.shape === 'identifier-only' ? 'sdk-missing-stable-identifier-form' : two.shape === 'password-only' ? 'sdk-missing-stable-password-form' : 'sdk-missing-stable-login-form'};
            }
        }
        // SDK false with visible sign-in evidence is signed out only after two further
        // samples (1.5 s, then 3 s) read the same branch in the same complete document.
        let complete = false;
        if (inspection.state === 'signed-out' && (inspection.stage === 'sdk-false-password-field' || inspection.stage === 'sdk-false-signin-control')) {
            const branch = inspection.stage;
            const sampleFalse = async (): Promise<HiltonInspection> => {
                if (await this.snapshot(op, document, 'complete', outcomes) !== 'same') return pending('document-changing');
                let ready: Results<'document.probe'>;
                try { ready = await op.call('document.probe', {document, facts: ['document.ready']}); }
                catch (error) { if (transient(error, op)) return pending('document-changing'); throw error; }
                this.open(op);
                if (ready.facts.find(v => v.id === 'document.ready')?.value !== 'complete') return pending('sdk-false-document-incomplete');
                return this.accept(op, outcomes, interpretSession(await this.read(op, document, salt, 'hilton.session')));
            };
            this.note(trace => trace.enter('false-sample'));
            // Incomplete is not a branch change: wait for completeness before the counted samples.
            const incomplete = await this.documentComplete(op, document);
            let stable = !incomplete;
            if (incomplete) inspection = incomplete;
            else for (const wait of [1500, 3000]) {
                await this.hold(op, wait);
                const next = await sampleFalse();
                if (next.state !== 'signed-out') { inspection = next; stable = false; break; }
                if (next.stage !== branch) { inspection = pending('sdk-false-branch-changed'); stable = false; break; }
            }
            if (stable) { inspection = {state: 'signed-out', stage: branch === 'sdk-false-password-field' ? 'sdk-false-stable-password-field' : 'sdk-false-stable-signin-control'}; complete = true; }
        }
        this.note(trace => trace.enter('document-sample'));
        outcomes.observe(inspection);
        const last = await this.snapshot(op, document, complete ? 'complete' : 'interactive', outcomes);
        // Continuity can invalidate a candidate, never erase a stop already in the ledger.
        if (last !== 'same') outcomes.interrupt(last === 'changed' ? outcomes.changed() : pending('document-changing'));
        else outcomes.confirm(inspection);
        return inspection;
    }
    private async nativeInspect(op: Phased, document: DocumentHandle, salt: string, original: HiltonInspection, outcomes: InspectionOutcomes): Promise<{inspection: HiltonInspection; attempted: boolean}> {
        const passive = (inspection: HiltonInspection) => ({inspection: this.accept(op, outcomes, inspection), attempted: false});
        if (this.human && this.nativeDocuments.has(document.id)) return passive(pending('native-awaiting-login'));
        if (this.human && this.humanNativeChecks >= 2) return passive(pending('native-human-check-limit'));
        const config = await this.read(op, document, salt, 'hilton.configuration');
        const kind = String(factOf(config, 'native-config.kind'));
        if (factOf(config, 'config.present') !== 'true' || factOf(config, 'config.own-data') !== 'true') return passive(pending('native-config-pending'));
        if (!['auth', 'guests', 'search'].includes(kind)) return passive(this.human ? original : siteChanged('native-config-unsupported'));
        const metadata = interpretNativeMetadata(await this.read(op, document, salt, 'hilton.native-metadata'));
        if (metadata !== 'request') return passive(metadata);
        this.open(op);
        outcomes.nativeAttempted = true;
        this.nativeDocuments.add(document.id);
        if (this.human) this.humanNativeChecks++;
        let observation: Observation;
        try {
            observation = await op.call('fetch.read', {document, endpoint: 'hilton.guest', input: {language: 'en'}, salt});
            this.delivered.push(observation.result);
        } catch (error) {
            outcomes.failure(error, true);
            throw new InspectionInterrupted();
        }
        const inspection = interpretNativeRequest(observation);
        return {inspection: this.accept(op, outcomes, inspection.state === 'pending' ? {state: 'network-error', stage: 'native-request-failed'} : inspection), attempted: true};
    }
}
