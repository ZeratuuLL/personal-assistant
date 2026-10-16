import type {Handle, Method, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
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
    /** Poll window for a pending page (0.3: 20 s). */
    windowMs?: number;
    /** How long the sign-in tab may take to render a settled login form (default 20 s). */
    loginFormMs?: number;
    /** How long an SDK-false page may take to finish loading before its stability samples (default 30 s). */
    documentCompleteMs?: number;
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

    async humanTab(operation: HiltonOperation): Promise<Params<'human.wait'>['tab']> {
        const op = this.traced(operation);
        this.note(trace => trace.enter('human-tab'));
        this.human = true;
        // human.wait presents only a settled login route: wait for a pending navigation first.
        if (!this.tab) { const created = await tabCreate(op, 'hilton.login', hiltonLoginURL); this.tab = created.tab; await tabReady(op, created.tab, 'complete'); return this.waiting(created.tab); }
        // Preserve a loaded login form and any forward destination the site selected.
        const state = await op.call('tab.state', {tab: this.tab});
        if (state.route !== 'hilton.login') { await tabNavigate(op, this.tab, 'hilton.login', hiltonLoginURL); await tabReady(op, this.tab, 'complete'); }
        return this.waiting(this.tab);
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
        const op = this.traced(operation);
        this.note(trace => trace.enter('credential-form'));
        const end = Math.min(op.deadline, Date.now() + (this.options.loginFormMs ?? 20000));
        let previous: string | undefined;
        while (Date.now() < end) {
            const state = await tabReady(op, tab, 'complete');
            if (state.document && state.route === 'hilton.login') {
                // login.settled reads React props from the isolated world, where real Chrome
                // never exposes them (observed live: always false). The fixed submission's own
                // MAIN-world readiness check gates the click; here a stable combined form suffices.
                const probe = await op.call('document.probe', {document: state.document, facts: ['login.shape', 'login.submit']});
                const fact = (id: string) => String(probe.facts.find(v => v.id === id)?.value);
                const shape = fact('login.submit') === 'sign-in' ? fact('login.shape') : 'pending';
                if (shape === 'combined' && previous === state.document.id) return state.document as Handle & {kind: 'document'};
                previous = shape === 'combined' ? state.document.id : undefined;
            } else previous = undefined;
            await this.pause(op, 750);
        }
        throw new HotelError('SITE_CHANGED', 'hilton-account-login-form-unavailable');
    }
    async prove(operation: HiltonOperation, salt: string): Promise<AccountObservation> {
        const op = this.traced(operation);
        this.note(trace => trace.beginProof());
        const started = Date.now(), end = Math.min(op.deadline, started + (this.options.windowMs ?? 20000));
        let backoff = 150;
        if (!this.tab) { this.note(trace => trace.enter('tab-create')); this.tab = (await tabCreate(op, 'hilton.home', hiltonHomeURL)).tab; }
        // A document that already gave a proof is never read again: later proofs start on a fresh account document.
        else if (!this.human || this.proven) { this.note(trace => trace.enter('tab-navigate')); await tabNavigate(op, this.tab, 'hilton.home', hiltonHomeURL); }
        while (Date.now() < end) {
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
            if (wait <= 0) break;
            this.note(trace => trace.enter('pause'));
            await this.pause(op, wait);
            backoff = Math.min(1500, backoff * 2);
        }
        // The window expired on a pending page: the trace keeps its last stage and document class.
        this.note(trace => trace.enter('expired'));
        return {status: 'unavailable'};
    }

    /** One inspection that releases every result it received before it returns: the session
     * classification is its last consumer. The releases run outside inspect's
     * read-error mapping: a release failure ends the proof, and when the inspection itself
     * failed its own error is kept. Releases are not traced; a failed one is noted. */
    private async inspection(raw: HiltonOperation, op: HiltonOperation, salt: string): Promise<HiltonInspection> {
        const delivered: PrivateResult[] = this.delivered = [];
        let state: HiltonInspection;
        try { state = await this.inspect(op, salt); }
        catch (error) { await this.release(raw, delivered).catch(() => {}); throw error; }
        await this.release(raw, delivered);
        return state;
    }
    private async release(op: HiltonOperation, results: PrivateResult[]): Promise<void> {
        for (const result of results.splice(0)) {
            try { await op.call('private.release', {result}); }
            catch (error) { this.note(trace => { trace.call('private.release'); trace.failed(error); }); throw error; }
        }
    }
    private async read(op: HiltonOperation, document: DocumentHandle, salt: string, operation: Params<'sdk.read'>['operation']) {
        const observation = await op.call('sdk.read', {document, operation, salt});
        this.delivered.push(observation.result);
        return observation;
    }
    /** Chrome's view of the owned tab, or undefined when this read-only call timed out before
     * the operation deadline (observed live: a busy loading page). Not evidence either way. */
    private async tabState(op: HiltonOperation, timeoutMs?: number): Promise<TabState | undefined> {
        try { return await op.call('tab.state', {tab: this.tab!}, timeoutMs === undefined ? undefined : {timeoutMs}); }
        catch (error) { if (error instanceof ConnectorError && error.code === 'timeout' && op.remaining() > 0) return undefined; throw error; }
    }
    private async sample(op: HiltonOperation, document: DocumentHandle): Promise<'same' | 'changed' | 'unsettled'> {
        const state = await this.tabState(op);
        if (!state) return 'unsettled';
        if (state.document && state.document.id !== document.id) this.note(trace => trace.replaced());
        return state.document?.id === document.id && state.ready !== 'loading' && state.ready !== 'unavailable' ? 'same' : 'changed';
    }
    /** Observed live: a signed-out account page reads SDK false while it is still loading, and
     * stays loading past the counted samples. Wait, bounded, for Chrome to report the same
     * document complete; this only delays the samples, which still require the complete document.
     * Undefined when it completed; otherwise the pending stage (never signed-out evidence). */
    private async documentComplete(op: HiltonOperation, document: DocumentHandle): Promise<HiltonInspection | undefined> {
        const end = Math.min(op.deadline, Date.now() + (this.options.documentCompleteMs ?? 30000));
        // Every call and pause is clamped to the local end, checked before each one.
        for (;;) {
            const left = end - Date.now();
            if (left <= 0) return pending('sdk-false-document-incomplete');
            const state = await this.tabState(op, Math.min(left, 2500));
            if (state?.document && state.document.id !== document.id) { this.note(trace => trace.replaced()); return pending('document-changing'); }
            if (state?.document && state.ready === 'complete') return undefined;
            const wait = Math.min(500, end - Date.now());
            if (wait <= 0) return pending('sdk-false-document-incomplete');
            await this.pause(op, wait);
        }
    }
    private async inspect(op: HiltonOperation, salt: string): Promise<HiltonInspection> {
        let nativeAttempted = false;
        const changed = (): HiltonInspection => nativeAttempted && !this.human ? siteChanged('native-session-changed') : pending('document-changing');
        try {
            this.note(trace => trace.enter('tab-ready'));
            const first = await tabReady(op, this.tab!, 'interactive');
            if (!first.document || first.ready === 'loading' || first.ready === 'unavailable') return pending('document-changing');
            const document = first.document;
            this.note(trace => trace.enter('session-read'));
            let inspection = interpretSession(await this.read(op, document, salt, 'hilton.session'));
            if (inspection.state === 'pending' && ['sdk-missing', 'sdk-missing-login-app', 'sdk-missing-login-page', 'sdk-missing-app-shell'].includes(inspection.stage)) {
                const sdk = inspection;
                this.note(trace => trace.enter('native-read'));
                const native = await this.nativeInspect(op, document, salt, sdk);
                nativeAttempted = native.attempted;
                // Absent metadata is not positive signed-out evidence: keep the SDK stage.
                inspection = !native.attempted && native.inspection.state === 'pending' && native.inspection.stage === 'native-session-missing' ? sdk : native.inspection;
                if (!['pending', 'signed-out', 'authenticated'].includes(inspection.state)) return inspection;
            }
            if (inspection.state === 'pending' && inspection.stage === 'sdk-missing-login-app') {
                const sampleLogin = async (): Promise<HiltonInspection | {state: 'eligible'; shape: string}> => {
                    if (await this.sample(op, document) !== 'same') return pending('document-changing');
                    // Both settle before a failure is mapped, so a delivered read is always released with this inspection.
                    const settled = await Promise.allSettled([this.read(op, document, salt, 'hilton.session'), op.call('document.probe', {document, facts: ['login.shape', 'login.submit', 'login.settled']})] as const);
                    for (const outcome of settled) if (outcome.status === 'rejected') throw outcome.reason;
                    const [account, probe] = settled.map(outcome => (outcome as PromiseFulfilledResult<unknown>).value) as [Observation, Results<'document.probe'>];
                    const fact = (id: string) => String(probe.facts.find(v => v.id === id)?.value);
                    const shape = fact('login.shape');
                    if (shape === 'denied') return {state: 'access-denied'};
                    if (shape === 'challenge') return {state: 'challenge', stage: 'sdk-missing-login-challenge'};
                    const next = interpretSession(account);
                    if (next.state !== 'pending' || next.stage !== 'sdk-missing-login-app') return next;
                    return fact('login.settled') === 'true' && ['identifier-only', 'combined', 'password-only'].includes(shape) ? {state: 'eligible', shape} : pending('sdk-missing-login-app');
                };
                // The first counted sample is delayed from the initial pin; the second must match.
                // A sample that is not an eligible form is carried on, never returned early: an SDK
                // false enters the stabilization below, and every outcome gets the final document check.
                this.note(trace => trace.enter('login-sample'));
                await this.pause(op, 3000);
                const one = await sampleLogin();
                if (one.state !== 'eligible') inspection = one;
                else {
                    await this.pause(op, 1500);
                    const two = await sampleLogin();
                    inspection = two.state !== 'eligible' ? two : two.shape !== one.shape ? pending('sdk-missing-login-app') :
                        {state: 'signed-out', stage: two.shape === 'identifier-only' ? 'sdk-missing-stable-identifier-form' : two.shape === 'password-only' ? 'sdk-missing-stable-password-form' : 'sdk-missing-stable-login-form'};
                }
            }
            // SDK false with visible sign-in evidence is signed out only after two further
            // samples (1.5 s, then 3 s) read the same branch in the same complete document.
            if (inspection.state === 'signed-out' && (inspection.stage === 'sdk-false-password-field' || inspection.stage === 'sdk-false-signin-control')) {
                const branch = inspection.stage;
                const sampleFalse = async (): Promise<HiltonInspection> => {
                    if (await this.sample(op, document) !== 'same') return pending('document-changing');
                    const ready = await op.call('document.probe', {document, facts: ['document.ready']});
                    if (ready.facts.find(v => v.id === 'document.ready')?.value !== 'complete') return pending('sdk-false-document-incomplete');
                    const next = interpretSession(await this.read(op, document, salt, 'hilton.session'));
                    return next;
                };
                this.note(trace => trace.enter('false-sample'));
                // Incomplete is not a branch change: wait for completeness before the counted samples.
                const incomplete = await this.documentComplete(op, document);
                let stable = !incomplete;
                if (incomplete) inspection = incomplete;
                else for (const wait of [1500, 3000]) {
                    await this.pause(op, wait);
                    const next = await sampleFalse();
                    if (next.state !== 'signed-out') { inspection = next; stable = false; break; }
                    if (next.stage !== branch) { inspection = pending('sdk-false-branch-changed'); stable = false; break; }
                }
                if (stable) inspection = {state: 'signed-out', stage: branch === 'sdk-false-password-field' ? 'sdk-false-stable-password-field' : 'sdk-false-stable-signin-control'};
            }
            this.note(trace => trace.enter('document-sample'));
            const last = await this.sample(op, document);
            // A timed-out final read confirms nothing: it discards only an unconfirmed signed-out or
            // authenticated candidate. A challenge (human), a refusal or an error (terminal) seen on the
            // pinned document is a stop condition and is kept, never erased by a later observation.
            if (last === 'unsettled') return inspection.state === 'signed-out' || inspection.state === 'authenticated' ? pending('document-changing') : inspection;
            if (last === 'changed') return changed();
            return inspection;
        } catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (error.code === 'cancelled') throw error;
            if (error.code === 'unauthorized-origin') throw new HotelError('SITE_CHANGED', 'hilton-account-origin-mismatch');
            if (['document-changed', 'stale-handle', 'node-replaced'].includes(error.code)) return changed();
            if (nativeAttempted || error.code === 'network-error') return {state: 'network-error', stage: 'native-request-failed'};
            if (error.code === 'timeout') throw error;
            return pending('scripting-failure');
        }
    }
    private async nativeInspect(op: HiltonOperation, document: DocumentHandle, salt: string, original: HiltonInspection): Promise<{inspection: HiltonInspection; attempted: boolean}> {
        const passive = (inspection: HiltonInspection) => ({inspection, attempted: false});
        if (this.human && this.nativeDocuments.has(document.id)) return passive(pending('native-awaiting-login'));
        if (this.human && this.humanNativeChecks >= 2) return passive(pending('native-human-check-limit'));
        const config = await this.read(op, document, salt, 'hilton.configuration');
        const kind = String(factOf(config, 'native-config.kind'));
        if (factOf(config, 'config.present') !== 'true' || factOf(config, 'config.own-data') !== 'true') return passive(pending('native-config-pending'));
        if (!['auth', 'guests', 'search'].includes(kind)) return passive(this.human ? original : siteChanged('native-config-unsupported'));
        const metadata = interpretNativeMetadata(await this.read(op, document, salt, 'hilton.native-metadata'));
        if (metadata !== 'request') return passive(metadata);
        this.nativeDocuments.add(document.id);
        if (this.human) this.humanNativeChecks++;
        try {
            const observation = await op.call('fetch.read', {document, endpoint: 'hilton.guest', input: {language: 'en'}, salt});
            this.delivered.push(observation.result);
            const inspection = interpretNativeRequest(observation);
            return {inspection: inspection.state === 'pending' ? {state: 'network-error', stage: 'native-request-failed'} : inspection, attempted: true};
        } catch (error) {
            if (error instanceof ConnectorError && error.code === 'cancelled') throw error;
            return {inspection: {state: 'network-error', stage: 'native-request-failed'}, attempted: true};
        }
    }
}
