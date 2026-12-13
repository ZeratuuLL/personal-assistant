import {methods, type Handle, type Method, type Params, type Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {HotelAccountStage} from '../../../../browser-extension/src/hotel/protocol.js';
import {HotelError} from '../../errors.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import {inPage, isPageTimeout, operationLive, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {HiltonAccountTrace, hiltonConfigurationSample, withHiltonSupplementDecision, type HiltonConfigurationSample, type HiltonSupplementDecision} from './account-errors.js';
import {routeAllowed} from '../../../../browser-extension/src/hotel/connector/security-registry.js';
import {debugEnabled, debugEvent} from '../../connector/debug-log.js';
import {factOf, identityOf, truncated, type ConnectorOperation as HiltonOperation, type Observation} from '../connector-observation.js';
import {delay, tabCreate, tabNavigate, tabReady} from '../connector-tab.js';

export {delay} from '../connector-tab.js';

/** Debug-log-only: the visible headings and alerts of a page refused as "Access Denied", so a live
 * `--debug` run shows what the refusal check matched. It reuses the inspection's document and runs
 * outside the page-call seam, only when its short window plus a reserve still fits the page. */
const refusalViewWindowMs = 1000, refusalViewReserveMs = 250;
const refusalWording = /^(access denied|forbidden|something went wrong)$/i;
async function refusalView(op: HiltonOperation, document: Handle & {kind: 'document'} | undefined, page: PageGuard): Promise<void> {
    if (!debugEnabled() || !document || page.left() <= refusalViewWindowMs + refusalViewReserveMs) return;
    try {
        // Only the connector retires this call at `timeoutMs`; a local `end` would arm the
        // operation-wide timer, whose expiry ends the whole operation as a timeout.
        const read = await op.call('dom.read', {document, selector: 'title, h1, h2, [role="alert"]', fields: ['text', 'tag'], limit: 20, maxTextPerRow: 300},
            {timeoutMs: refusalViewWindowMs});
        // An account page: only the refusal wording itself is kept; other text is reduced to its length.
        const rows = read.rows.map(row => {
            const text = String(row.text ?? '').trim();
            return refusalWording.test(text) ? {tag: row.tag, text} : {tag: row.tag, length: text.length};
        });
        debugEvent('refusal-view', {source: 'hilton', total: read.total, rows});
    } catch { /* diagnostics only */ }
}

export const hiltonHomeURL = 'https://www.hilton.com/en/hilton-honors/guest/my-account/';
export const hiltonLoginURL = 'https://www.hilton.com/en/hilton-honors/login/';
/** The registered search route with no stay: the compatibility supplement's only page. */
const hiltonSearchPageURL = 'https://www.hilton.com/en/search/';
/** Methods the account driver needs beyond the HotelRecoveryPolicy ones. */
export const hiltonAccountMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'sdk.read', 'fetch.read', 'document.probe', 'dom.read', 'private.release'] as const satisfies readonly Method[];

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
export interface HiltonAccountOptions {
    /** Search commands prove on their query's registered search page. Other commands use home. */
    searchProofHref?: string;
    /** Stabilization pauses; tests inject shorter ones. Page ends come only from the shared page
     * guard (contract 4b): no Hilton-specific proof, form, completeness or human-tab window. */
    pause?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** An operation bound to the current page step: every call passes its guard. */
type Phased = HiltonOperation & {readonly page: PageGuard};
/** Per-call request caps. Readiness, snapshots and readiness probes get an explicit 5 s; other
 * reads and effects keep their method default. All are reduced by the page end. */
const readCapMs = 5000;
const capOf = (method: Method) => method === 'tab.state' || method === 'tab.wait' || method === 'document.probe' ? readCapMs : methods[method].defaultTimeoutMs;
/** A local request timeout of a read while its page is open: not evidence either way. At the page end
 * the guard itself throws the page timeout instead. */
const transient = (error: unknown, op: Phased) => error instanceof ConnectorError && error.code === 'timeout' && op.page.state === 'open' && !op.page.expired() && op.remaining() > 0 && !op.signal.aborted;
/** The complete retry allowlist for rejected page reads. A future connector code is a stop until it
 * is deliberately classified here. Local read timeouts are handled separately by `transient`, only
 * at the readiness/snapshot/probe boundaries where the specification permits them. */
const retryablePageReadCodes: readonly string[] = ['invalid-result', 'incomplete', 'oversized', 'internal-error'];
const isStop = (inspection: HiltonInspection) => !['pending', 'signed-out', 'authenticated'].includes(inspection.state);
const challenged = (error: unknown) => error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED';

/** One outcome of a set of parallel or settled work: a thrown error (already classified: terminal or
 * phase expiry; `cleanup` marks a mandatory release failure) or a classified inspection. */
type Outcome = {error: unknown; cleanup?: true} | {inspection: HiltonInspection};
/** The total precedence, lower wins; equal ranks keep the earlier outcome, so neither arrival order
 * nor the clock decides between ranks:
 *   1. explicit terminal stops: cancellation, operation expiry, ownership/authority/budget/effect/
 *      cleanup refusals, origin mismatch, access denied, challenge;
 *   2. observed provider refusals (a changed or refused site);
 *   3. network errors;
 *   4. the page end (`HOTEL_PAGE_TIMEOUT`): an earlier observed stop stays the first cause;
 *   5. retryable scripting failures and other inconclusive (pending) states;
 *   6. unconfirmed signed-out or authenticated candidates. */
const rank = (outcome: Outcome): number => {
    if ('inspection' in outcome) {
        const state = outcome.inspection.state;
        return state === 'access-denied' || state === 'challenge' ? 1 : state === 'site-changed' ? 2 : state === 'network-error' ? 3 : state === 'pending' ? 5 : 6;
    }
    return outcome.cleanup ? 0 : isPageTimeout(outcome.error) ? 4 : 1;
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
        if (isPageTimeout(error) || error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED') error = new ConnectorError('cleanup-unconfirmed');
        this.outcomes.push({error, cleanup: true});
    }
    confirm(inspection: HiltonInspection): void { this.candidate = inspection; }
    /** Whether a mandatory release failed in this inspection (it supersedes the classification). */
    cleanupFailed(): boolean { return this.outcomes.some(outcome => 'error' in outcome && outcome.cleanup === true); }
    finish(): HiltonInspection {
        const all = [...this.outcomes, {inspection: this.candidate}];
        const terminal = all.filter(outcome => 'error' in outcome || isStop(outcome.inspection) && outcome.inspection.state !== 'challenge');
        const eligible = terminal.length ? terminal : all;
        return settleOutcome(eligible.reduce((best, outcome) => rank(outcome) < rank(best) ? outcome : best));
    }
}

/** AccountDriver over the registered Hilton reads. It keeps one owned tab and
 * closes it in `settle`; a human sign-in leaves the tab on the login route and the
 * following proof reads that page as it stands (0.3 human mode). Every entry point runs inside the
 * caller's page step (contract 4b) or, called directly, as its own; no Hilton-specific window
 * remains and nothing waits for Chrome complete. */
export class HiltonAccountDriver implements AccountDriver {
    private tab: (Handle & {kind: 'tab'}) | undefined;
    private human = false;
    /** The owned tab's intent route is the login route (this driver created or navigated it there).
     * `tab.state` reports the route the visible URL satisfies (2.10.1c), so the site's own
     * account→login redirect reads `hilton.login` while the intent stays `hilton.home`, and
     * `human.wait` presents only a tab whose intent is the login route. */
    private loginIntent = false;
    private proven = false;
    private readonly nativeDocuments = new Set<string>();
    private humanNativeChecks = 0;
    /** The compatibility supplement ran in this proof (at most once per proof). */
    private supplemented = false;
    /** This proof reads the search page it created or navigated to (never a post-human page). */
    private searchRouteProof = false;
    /** Unresolved search evidence asked for the account page's own proof: at most once per proof. */
    private homeFallback: 'requested' | 'used' | undefined;
    /** The current proof is the human phase's in-place progress proof (`manualProof`). */
    private inPlace = false;
    /** Results the current inspection received; all released when it ends. */
    private delivered: PrivateResult[] = [];
    /** How far the run got; read by the account and search entrypoints to label a failure. */
    readonly trace = new HiltonAccountTrace();
    constructor(private readonly options: HiltonAccountOptions = {}) {
        if (options.searchProofHref !== undefined && !routeAllowed('hilton.search', options.searchProofHref)) throw new ConnectorError('invalid-input');
    }
    private sleep(ms: number, signal: AbortSignal) { return (this.options.pause ?? delay)(ms, signal); }
    /** A full stabilization delay inside the page step, or the step stops: never a shortened delay. */
    private async hold(op: Phased, ms: number): Promise<void> { operationLive(op); await op.page.hold(ms, (wait, signal) => this.sleep(wait, signal), op.signal); operationLive(op); }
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
    /** The operation bound to `page`: each call passes the guard with a timeout no greater than its
     * cap and the page time left. */
    private paged(op: HiltonOperation, page: PageGuard): Phased {
        const traced = this.traced(op);
        return {
            call: <M extends Method>(method: M, params: Params<M>, options?: {timeoutMs?: number}): Promise<Results<M>> =>
                page.call(traced, method, params, {timeoutMs: Math.min(options?.timeoutMs ?? capOf(method), capOf(method))}),
            page,
            remaining: () => op.remaining(),
            get signal() { return op.signal; },
            get deadline() { return op.deadline; },
            get reference() { return op.reference; },
        };
    }
    /** After an awaited call or pause: cancellation and operation expiry (terminal), then the page end. */
    private live(op: Phased): void { operationLive(op); op.page.live(); }
    private step<T>(operation: HiltonOperation, kind: PageKind, work: (op: Phased) => Promise<T>, output = false): Promise<T> {
        return inPage({kind, provider: 'hilton', operationEnd: operation.deadline}, page => work(this.paged(operation, page)), output);
    }
    /** Accept a classified read: an observed stop (ranks 1-3) stands whatever the clock; anything
     * weaker is accepted only while the page step is open. */
    private accept(op: Phased, outcomes: InspectionOutcomes, inspection: HiltonInspection): HiltonInspection {
        outcomes.observe(inspection);
        this.live(op);
        if (inspection.state !== 'pending') op.page.usable();
        return inspection;
    }
    /** An owned tab with an attached interactive-or-better document (optionally on `route`). A
     * missing document or a local timeout is retried only inside the page step. */
    private async readyTab(op: Phased, route?: Params<'tab.navigate'>['route']): Promise<TabState> {
        for (;;) {
            let state: TabState | undefined;
            try { state = await op.call('tab.wait', {tab: this.tab!, ready: 'interactive', pollMs: 500}); }
            catch (error) { if (!transient(error, op)) throw error; }
            this.live(op);
            // A route-null document (the any-page channel on an unregistered path) is not a usable tab here.
            if (state?.document && (state.ready === 'interactive' || state.ready === 'complete') && (route ? state.route === route : state.route !== null)) return state;
            await this.hold(op, 500);
        }
    }

    async humanTab(operation: HiltonOperation): Promise<Params<'human.wait'>['tab']> {
        return this.step(operation, 'human-preparation', async op => {
            this.note(trace => trace.enter('human-tab'));
            this.human = true;
            // human.wait presents only the login route without a pending navigation.
            if (!this.tab) { this.tab = (await tabCreate(op, 'hilton.login', hiltonLoginURL)).tab; this.loginIntent = true; await this.readyTab(op, 'hilton.login'); return this.waiting(this.tab); }
            // Decide only on an observed state. A login form this driver opened (and anything the site
            // shows after a submission there) is kept; any other tab navigates once, including the
            // account page the site redirected to its login page (observed live: refused by human.wait).
            const state = await this.readyTab(op);
            if (!this.loginIntent || state.route !== 'hilton.login') { await tabNavigate(op, this.tab, 'hilton.login', hiltonLoginURL); this.loginIntent = true; await this.readyTab(op, 'hilton.login'); }
            return this.waiting(this.tab);
        }, true);
    }
    /** The policy's human wait (or the saved-credential fill) follows the returned tab. */
    private waiting<T>(tab: T): T { this.note(trace => { trace.enter('human-wait'); trace.call('human.wait'); }); return tab; }
    submitted(): void { this.note(trace => trace.enter('credential-submitted')); }
    /** The human phase's progress proof: the ordinary human-mode read of the owned tab as it stands,
     * with every route to a navigation closed: no tab is created, the owned tab is never navigated
     * (not to the query page, home or login), no account-page fallback runs and the compatibility
     * supplement is off (it would create and navigate a secondary tab). Without an owned tab in
     * human mode it completes as unknown. The SDK guards and stop precedence are those of `prove`. */
    async manualProof(operation: HiltonOperation, salt: string): Promise<AccountObservation> {
        this.inPlace = true;
        try { return await this.prove(operation, salt); }
        finally { this.inPlace = false; }
    }
    /** Whether the owned tab, observed as it stands, still meets `human.wait`'s presentation
     * conditions: this driver's login intent and an interactive-or-better login document. */
    async humanPresentable(operation: HiltonOperation): Promise<boolean> {
        return this.step(operation, 'human-preparation', async op => {
            if (!this.tab || !this.loginIntent) return false;
            const state = await op.call('tab.state', {tab: this.tab});
            this.live(op);
            return state.route === 'hilton.login' && !!state.document && (state.ready === 'interactive' || state.ready === 'complete');
        }, true);
    }
    /** `human.wait` confirmed this tab's disappearance: forget only that handle. */
    humanClosed(tab: Params<'human.wait'>['tab']): void {
        if (this.tab?.id !== tab.id) return;
        this.tab = undefined; this.loginIntent = false;
    }
    async settle(operation: HiltonOperation): Promise<void> {
        const op = this.traced(operation);
        this.note(trace => trace.enter('cleanup'));
        const tab = this.tab;
        this.tab = undefined;
        // The human sign-in is over once its proof is settled; later proofs are ordinary.
        this.human = false; this.loginIntent = false; this.proven = false; this.humanNativeChecks = 0; this.nativeDocuments.clear();
        if (tab) await op.call('tab.close', {tab});
        this.note(trace => trace.settledOnce());
    }
    /** Observed live: Hilton's login app renders its form after the sign-in document is interactive,
     * and the fixed fill then finds no form. As in 0.3, wait for a combined form with its Sign In
     * control, read the same on two samples 750 ms apart, before the credential is filled. A reload or
     * re-render between the samples is ordinary page behaviour: the pair restarts, with no saved veto.
     * Shares the credential-preparation page step with the nested human-tab preparation. */
    async credentialDocument(operation: HiltonOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<Handle & {kind: 'document'}> {
        return this.step(operation, 'credential-preparation', async op => {
            const tab = await openTab();
            this.note(trace => trace.enter('credential-form'));
            let previous: string | undefined;
            // One sample of the sign-in tab, then the 750 ms gap before the next.
            const sample = async (): Promise<(Handle & {kind: 'document'}) | undefined> => {
                let state: TabState | undefined;
                try { state = await op.call('tab.wait', {tab, ready: 'interactive', pollMs: 500}); }
                catch (error) { if (!transient(error, op)) throw error; }
                this.live(op);
                if (state?.document && (state.ready === 'interactive' || state.ready === 'complete') && state.route === 'hilton.login') {
                    // login.settled reads React props from the isolated world, where real Chrome
                    // never exposes them (observed live: always false). The fixed submission's own
                    // MAIN-world readiness check gates the click; here a stable combined form suffices.
                    let shape = 'pending';
                    try {
                        const probe = await op.call('document.probe', {document: state.document, facts: ['login.shape', 'login.submit']});
                        const fact = (id: string) => String(probe.facts.find(v => v.id === id)?.value);
                        // A restrictive shape is a stop whatever the submit control reads (the seam vetoed it).
                        if (fact('login.shape') === 'challenge') { this.live(op); op.page.complete(); throw new HotelError('VERIFICATION_REQUIRED', 'hilton-account-sdk-missing-login-challenge'); }
                        if (fact('login.shape') === 'denied') throw new HotelError('ACCESS_DENIED', 'hilton-account');
                        shape = fact('login.submit') === 'sign-in' ? fact('login.shape') : 'pending';
                    } catch (error) { if (!transient(error, op)) throw error; }
                    this.live(op);
                    if (shape === 'combined') op.page.usable();
                    if (shape === 'combined' && previous === state.document.id) return state.document as Handle & {kind: 'document'};
                    previous = shape === 'combined' ? state.document.id : undefined;
                } else previous = undefined;
                await this.hold(op, 750);
                return undefined;
            };
            for (;;) {
                const document = await sample();
                if (document) return document;
            }
        }, true);
    }
    async prove(operation: HiltonOperation, salt: string): Promise<AccountObservation> {
        return this.step(operation, 'initial-proof', async op => {
            this.note(trace => trace.beginProof());
            this.supplemented = false;
            this.searchRouteProof = false;
            this.homeFallback = undefined;
            let backoff = 150;
            try {
                // In place: no tab to read without creating or navigating one is a completed unknown.
                if (this.inPlace && (!this.tab || !this.human || this.proven)) { op.page.complete(); return {status: 'unavailable'}; }
                const route = this.options.searchProofHref ? 'hilton.search' : 'hilton.home', href = this.options.searchProofHref ?? hiltonHomeURL;
                if (!this.tab) { this.note(trace => trace.enter('tab-create')); this.loginIntent = false; this.tab = (await tabCreate(op, route, href)).tab; this.searchRouteProof = route === 'hilton.search'; }
                // A document that already gave a proof is never read again: later proofs start on a fresh account document.
                else if (!this.human || this.proven) { this.note(trace => trace.enter('tab-navigate')); this.loginIntent = false; await tabNavigate(op, this.tab, route, href); this.searchRouteProof = route === 'hilton.search'; }
                for (;;) {
                    const {inspection: state, document} = await this.inspection(operation, op, salt);
                    this.note(trace => trace.poll());
                    if (state.state === 'authenticated') { this.proven = true; return {status: 'authenticated', owner: op.reference.owner, capturedAt: state.observation.capturedAt}; }
                    this.note(trace => trace.inspected(state.stage));
                    if (state.state === 'signed-out') {
                        if (state.stage === 'sdk-missing-stable-identifier-form' || state.stage === 'sdk-missing-stable-password-form') throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'hilton-account-' + state.stage);
                        return {status: 'signed-out'};
                    }
                    if (state.state !== 'pending') {
                        if (state.state === 'access-denied') await refusalView(operation, document, op.page);
                        const step = 'hilton-account' + (state.stage ? '-' + state.stage : '');
                        throw new HotelError(state.state === 'access-denied' ? 'ACCESS_DENIED' : state.state === 'challenge' ? 'VERIFICATION_REQUIRED' : state.state === 'network-error' ? 'NETWORK_ERROR' : 'SITE_CHANGED', step);
                    }
                    // A search page that only showed anonymous or absent session metadata gave no sign-in
                    // answer: once per proof, the same tab moves to the account page, whose existing
                    // home/login classifier decides (and only it can find a signed-out session).
                    if (!this.inPlace && this.takeHomeFallback()) {
                        this.note(trace => trace.enter('tab-navigate')); this.loginIntent = false;
                        await tabNavigate(op, this.tab!, 'hilton.home', hiltonHomeURL);
                        continue;
                    }
                    // Pending pause: 150 ms doubling to 1.5 s, reset each proof, clamped to the page end.
                    this.note(trace => trace.enter('pause'));
                    await op.page.pause(backoff, (wait, signal) => this.sleep(wait, signal), op.signal);
                    operationLive(op);
                    backoff = Math.min(1500, backoff * 2);
                }
            } catch (error) {
                // The page ended on a pending page: the trace keeps its last stage and document class.
                if (isPageTimeout(error)) this.note(trace => trace.enter('expired'));
                throw error;
            }
        });
    }

    /** The sole publication boundary. Inspection and the clock check feed the same ledger; no catch
     * may select an outcome early or reinterpret an already classified stop. A final classification
     * completes the page step before the mandatory release of this inspection's captures; a release
     * failure then supersedes it. */
    private async inspection(raw: HiltonOperation, op: Phased, salt: string): Promise<{inspection: HiltonInspection; document?: DocumentHandle}> {
        const delivered: PrivateResult[] = this.delivered = [];
        const outcomes = new InspectionOutcomes(this.human);
        const view: {document?: DocumentHandle} = {};
        try {
            const state = await this.inspect(op, salt, outcomes, view);
            if (state.state === 'pending') outcomes.interrupt(state);
        }
        catch (error) { outcomes.failure(error); }
        try { this.live(op); } catch (error) { outcomes.failure(error); }
        let decided: {inspection: HiltonInspection} | {error: unknown};
        try { decided = {inspection: outcomes.finish()}; } catch (error) { decided = {error}; }
        // A completed outcome (a candidate, or a challenge for the human layer) completes the step;
        // other stops are terminal failures and need no completion.
        if ('inspection' in decided && ['authenticated', 'signed-out', 'challenge'].includes(decided.inspection.state) || 'error' in decided && challenged(decided.error)) {
            try { op.page.complete(); } catch (error) { decided = {error}; }
        }
        await this.release(raw, op.page, delivered, outcomes);
        if (outcomes.cleanupFailed()) return {inspection: outcomes.finish(), ...view};
        if ('error' in decided) throw decided.error;
        return {inspection: decided.inspection, ...view};
    }
    private async release(op: HiltonOperation, page: PageGuard, results: PrivateResult[], outcomes: InspectionOutcomes): Promise<void> {
        for (const result of results.splice(0)) {
            // Through the step's seam: the attempt is awaited by the step and its failure recorded there too.
            try { await page.call(op, 'private.release', {result}); }
            catch (error) {
                this.note(trace => { trace.call('private.release'); trace.failed(error); });
                outcomes.cleanup(error);
                page.cleanupFailed(error);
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
    /** A budgeted Chrome snapshot at an evidence boundary. `same`: the pinned handle at
     * interactive-or-better readiness; `changed`: an observed different handle; anything else (no
     * document, loading, a local timeout) is `unsettled`, never an asserted replacement. */
    private async snapshot(op: Phased, document: DocumentHandle, outcomes: InspectionOutcomes): Promise<'same' | 'changed' | 'unsettled'> {
        let state: TabState;
        try { state = await op.call('tab.state', {tab: this.tab!}); }
        catch (error) { if (transient(error, op)) return 'unsettled'; throw error; }
        const changed = state.document && state.document.id !== document.id;
        // Like a fulfilled provider refusal, an observed native-session change is a stop even
        // when this snapshot's revalidation tail crosses the acceptance cutoff.
        if (changed) { this.note(trace => trace.replaced()); outcomes.observe(outcomes.changed()); }
        this.live(op);
        if (changed) return 'changed';
        if (!state.document || state.ready === 'loading' || state.ready === 'unavailable') return 'unsettled';
        return 'same';
    }
    private async inspect(op: Phased, salt: string, outcomes: InspectionOutcomes, view: {document?: DocumentHandle}): Promise<HiltonInspection> {
        let inspection: HiltonInspection = pending('document-changing');
        this.note(trace => trace.enter('tab-ready'));
        let first: TabState;
        try { first = await tabReady(op, this.tab!, 'interactive'); }
        catch (error) { if (transient(error, op)) return pending('document-changing'); throw error; }
        this.live(op);
        if (!first.document || first.ready === 'loading' || first.ready === 'unavailable') return pending('document-changing');
        const document = first.document;
        view.document = document;
        this.note(trace => trace.enter('session-read'));
        const session = await this.read(op, document, salt, 'hilton.session');
        inspection = this.accept(op, outcomes, interpretSession(session));
        if (inspection.state === 'pending' && ['sdk-missing', 'sdk-missing-login-app', 'sdk-missing-login-page', 'sdk-missing-app-shell'].includes(inspection.stage)) {
            const sdk = inspection;
            this.note(trace => trace.enter('native-read'));
            const native = await this.nativeInspect(op, document, salt, sdk, outcomes, session, first.ready);
            // Absent metadata is not positive signed-out evidence: keep the SDK stage.
            inspection = !native.attempted && native.inspection.state === 'pending' && native.inspection.stage === 'native-session-missing' ? sdk : native.inspection;
            if (isStop(inspection)) return inspection;
        }
        // A signed-out candidate (a first signed-out branch or eligible form sample) that loses its
        // continuity or meets a different signed-out sample is ordinary page behaviour: it is not
        // confirmed, and sets no saved veto. Only an authenticated sample contradicting it, or an
        // authenticated candidate losing its continuity, sets the veto (contract 4b).
        if (inspection.state === 'pending' && inspection.stage === 'sdk-missing-login-app') {
            const sampleLogin = async (): Promise<HiltonInspection | {state: 'eligible'; shape: string}> => {
                if (await this.snapshot(op, document, outcomes) !== 'same') return pending('document-changing');
                // Both settle before anything is decided, so a delivered read is always released with
                // this inspection. Every outcome of the pair, plus the page check, goes through the
                // one precedence: arrival order and the clock never choose.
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
                else if (fact('login.shape') === 'challenge') { op.page.restrict('challenge'); formStop = outcomes.observe({state: 'challenge', stage: 'sdk-missing-login-challenge'}); }
                this.live(op);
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
                op.page.usable();
                let two: Awaited<ReturnType<typeof sampleLogin>>;
                try { await this.hold(op, 1500); two = await sampleLogin(); }
                catch (error) { op.page.restrict('sample-failed'); throw error; }
                if (two.state === 'authenticated') op.page.restrict('sample-contradicted');
                inspection = two.state !== 'eligible' ? two : two.shape !== one.shape ? pending('sdk-missing-login-app') :
                    {state: 'signed-out', stage: two.shape === 'identifier-only' ? 'sdk-missing-stable-identifier-form' : two.shape === 'password-only' ? 'sdk-missing-stable-password-form' : 'sdk-missing-stable-login-form'};
            }
        }
        // SDK false with visible sign-in evidence on an interactive document is an answered session
        // predicate; it is signed out only after two further samples (1.5 s, then 3 s) read the same
        // branch in the same current document. Chrome complete is not required.
        if (inspection.state === 'signed-out' && (inspection.stage === 'sdk-false-password-field' || inspection.stage === 'sdk-false-signin-control')) {
            const branch = inspection.stage;
            const sampleFalse = async (): Promise<HiltonInspection> => {
                if (await this.snapshot(op, document, outcomes) !== 'same') return pending('document-changing');
                return this.accept(op, outcomes, interpretSession(await this.read(op, document, salt, 'hilton.session')));
            };
            this.note(trace => trace.enter('false-sample'));
            let stable = true;
            try {
                for (const wait of [1500, 3000]) {
                    await this.hold(op, wait);
                    const next = await sampleFalse();
                    if (next.state !== 'signed-out') { inspection = next; stable = false; break; }
                    if (next.stage !== branch) { inspection = pending('sdk-false-branch-changed'); stable = false; break; }
                }
            } catch (error) { op.page.restrict('sample-failed'); throw error; }
            if (stable) inspection = {state: 'signed-out', stage: branch === 'sdk-false-password-field' ? 'sdk-false-stable-password-field' : 'sdk-false-stable-signin-control'};
            else if (inspection.state === 'authenticated') op.page.restrict('sample-contradicted');
        }
        this.note(trace => trace.enter('document-sample'));
        outcomes.observe(inspection);
        const candidate = inspection.state === 'signed-out' || inspection.state === 'authenticated';
        let last: Awaited<ReturnType<HiltonAccountDriver['snapshot']>>;
        try { last = await this.snapshot(op, document, outcomes); }
        catch (error) { if (candidate) op.page.restrict('sample-failed'); throw error; }
        // Continuity can invalidate a candidate, never erase a stop already in the ledger.
        if (last !== 'same') { if (inspection.state === 'authenticated') op.page.restrict('candidate-continuity-lost'); outcomes.interrupt(last === 'changed' ? outcomes.changed() : pending('document-changing')); }
        else outcomes.confirm(inspection);
        return inspection;
    }
    /** `ready`: the pinned document's readiness as this inspection observed it. */
    private async nativeInspect(op: Phased, document: DocumentHandle, salt: string, original: HiltonInspection, outcomes: InspectionOutcomes, session: Observation, ready: TabState['ready']): Promise<{inspection: HiltonInspection; attempted: boolean}> {
        const passive = (inspection: HiltonInspection) => ({inspection: this.accept(op, outcomes, inspection), attempted: false});
        if (this.human && this.nativeDocuments.has(document.id)) return passive(pending('native-awaiting-login'));
        if (this.human && this.humanNativeChecks >= 2) return passive(pending('native-human-check-limit'));
        const config = await this.read(op, document, salt, 'hilton.configuration');
        // Private compatibility evidence only: it never decides the outcome below.
        // The base sample is this read's own (its phase, document and inspection), with the stage and
        // entry facts of the session read it followed; a decision is attached to exactly this sample.
        let sample: HiltonConfigurationSample | undefined;
        this.note(trace => { sample = hiltonConfigurationSample(config, trace, {sdkStage: (original as {stage?: unknown}).stage, session}); trace.configuration = sample ?? trace.configuration; });
        const decision: HiltonSupplementDecision = {};
        const decide = () => this.note(trace => { if (sample && trace.configuration === sample) trace.configuration = withHiltonSupplementDecision(sample, decision) ?? sample; });
        const kind = String(factOf(config, 'native-config.kind'));
        if (factOf(config, 'config.present') !== 'true' || factOf(config, 'config.own-data') !== 'true') return passive(pending('native-config-pending'));
        if (!['auth', 'guests', 'search'].includes(kind)) {
            // The human phase's in-place proof creates and navigates nothing: no supplement, and human
            // mode keeps its original outcome.
            if (this.inPlace) return passive(original);
            // Readiness first (observed 2026-12-13): an own-data configuration that fits no profile on a
            // document that is still only interactive is not yet the page's answer. Like an absent one it
            // is pending, so the same-tab proof polls within its page step; the compatibility case below
            // is decided only on a complete document. Human mode keeps its original outcome.
            if (!this.human && ready === 'interactive') { decision.reason = 'waiting'; decide(); return passive(pending('native-config-pending')); }
            // The compatibility case is decided before its unsupported outcome is recorded: only an
            // authenticated supplement replaces it; anything else keeps exactly that outcome.
            let supplement: HiltonInspection | undefined;
            // Diagnostics only: whatever the supplement returns or throws is passed on unchanged.
            try { supplement = await this.searchSupplement(op, document, salt, original, outcomes, session, decision); }
            finally { if (!decision.reason) { decision.reason = 'failed'; decision.stage = undefined; } decide(); }
            return supplement ? {inspection: this.accept(op, outcomes, supplement), attempted: true} : passive(this.human ? original : siteChanged('native-config-unsupported'));
        }
        const metadataRead = await this.read(op, document, salt, 'hilton.native-metadata');
        const metadata = interpretNativeMetadata(metadataRead);
        if (metadata !== 'request') {
            // Unresolved search evidence is no outcome: decided before it is recorded, it keeps the SDK
            // stage and asks for the account page's proof (prove). Anything else is recorded as before.
            if (this.unresolvedSearch(metadataRead, metadata, ready)) { this.homeFallback = 'requested'; return passive(original); }
            return passive(metadata);
        }
        this.live(op);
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
    /** Compatibility supplement (reviewed): the account document is complete and unchanged, has no
     * SDK, its own configuration fits no profile, and it positively shows no login, refusal or
     * challenge evidence. Then, at most once per proof, the existing native guest proof runs on the
     * registered bare search page in an owned secondary tab, which is always closed; the account tab
     * is left as it is. It is positive-only: the authenticated inspection, after the search
     * document's continuity and the tab's cleanup, or nothing, so the caller keeps its original
     * outcome. Observed stops (refusal, identity contradiction, network, cleanup and terminal
     * failures) enter the ledger with their existing precedence; signed-out or anonymous evidence
     * there is ignored and never a signed-out result, so it never makes recovery eligible. */
    /** Takes a requested account-page fallback (the current value, set during the inspection):
     * marks it used and ends the search-route proof. False when none was requested. */
    private takeHomeFallback(): boolean {
        if (this.homeFallback !== 'requested') return false;
        this.homeFallback = 'used';
        this.searchRouteProof = false;
        return true;
    }
    /** Search-route evidence that answers nothing about the sign-in, on a proof that created or
     * navigated to the search page and has not yet used its account-page fallback: an anonymous
     * visitor's metadata (app or tempLogin token, non-corporate, not legacy) that the classifier
     * only rejected because no sign-in form is shown, or absent session metadata on a complete page.
     * Refusals, challenges, invalid or corporate metadata and an incomplete page are not included. */
    private unresolvedSearch(r: Observation, metadata: Settled, ready: TabState['ready']): boolean {
        if (!this.searchRouteProof || this.homeFallback !== undefined) return false;
        const f = (id: string) => String(factOf(r, id) ?? 'unobserved');
        if (metadata.state === 'site-changed' && metadata.stage === 'native-session-unsupported')
            return f('metadata.envelope') === 'valid' && f('metadata.authentication-present') !== 'true' && f('metadata.wso2-present') !== 'true'
                && f('metadata.corporate') === 'false' && ['app', 'tempLogin'].includes(f('metadata.token-kind'));
        return metadata.state === 'pending' && metadata.stage === 'native-session-missing' && ready === 'complete';
    }
    /** `decision` (private diagnostics only) receives the branch taken; it never changes a result. */
    private async searchSupplement(op: Phased, home: DocumentHandle, salt: string, original: HiltonInspection, outcomes: InspectionOutcomes, session: Observation, decision: HiltonSupplementDecision): Promise<HiltonInspection | undefined> {
        if (this.supplemented) { decision.reason = 'used'; return undefined; }
        if (original.state !== 'pending' || original.stage !== 'sdk-missing') { decision.reason = 'stage'; return undefined; }
        const clear = (r: Observation, ids: readonly string[]) => ids.every(id => factOf(r, id) === 'false');
        if (factOf(session, 'sdk.present') !== 'false' || !clear(session, ['page.refusal', 'reference-page.present', 'login-title.present', 'page.signin-visible', 'page.password-visible', 'app-shell.present'])) { decision.reason = 'session'; return undefined; }
        let state: TabState | undefined;
        try { state = await op.call('tab.state', {tab: this.tab!}); }
        catch (error) { if (!transient(error, op)) throw error; }
        this.live(op);
        if (state?.document && state.document.id !== home.id) { decision.reason = 'account-replaced'; this.note(trace => trace.replaced()); outcomes.observe(outcomes.changed()); return undefined; }
        if (!state?.document || state.ready !== 'complete' || state.route !== 'hilton.home') { decision.reason = 'account-unsettled'; return undefined; }
        // The session read has no challenge fact: the account page's own refusal/challenge facts must read false.
        const page = await this.read(op, home, salt, 'hilton.native-metadata');
        // As in accept(): an observed refusal or challenge enters the ledger before the clock check.
        const refused = ['reference-page.present', 'page.refusal', 'page.challenge'].some(id => factOf(page, id) === 'true');
        if (refused) { decision.reason = 'account-refused'; outcomes.observe({state: 'access-denied'}); }
        this.live(op);
        if (refused) return undefined;
        if (!clear(page, ['reference-page.present', 'page.refusal', 'page.challenge'])) { decision.reason = 'account-unclear'; return undefined; }
        this.supplemented = true;
        let tab: (Handle & {kind: 'tab'}) | undefined, result: HiltonInspection | undefined, guestRead = false;
        try {
            tab = (await tabCreate(op, 'hilton.search', hiltonSearchPageURL)).tab;
            let ready: TabState | undefined;
            try { ready = await op.call('tab.wait', {tab, ready: 'complete'}); }
            catch (error) { if (!transient(error, op)) throw error; }
            this.live(op);
            const document = ready?.document;
            if (!(document && ready!.ready === 'complete' && ready!.route === 'hilton.search')) decision.reason = 'search-unsettled';
            if (document && ready!.ready === 'complete' && ready!.route === 'hilton.search') {
                const config = await this.read(op, document, salt, 'hilton.configuration');
                this.live(op);
                if (!(factOf(config, 'config.present') === 'true' && factOf(config, 'config.own-data') === 'true' && ['auth', 'guests', 'search'].includes(String(factOf(config, 'native-config.kind'))))) {
                    decision.reason = 'search-config';
                    decision.searchKind = factOf(config, 'native-config.kind') as HiltonSupplementDecision['searchKind'];
                }
                if (factOf(config, 'config.present') === 'true' && factOf(config, 'config.own-data') === 'true' && ['auth', 'guests', 'search'].includes(String(factOf(config, 'native-config.kind')))) {
                    const metadata = interpretNativeMetadata(await this.read(op, document, salt, 'hilton.native-metadata'));
                    if (metadata !== 'request') { decision.reason = 'search-metadata'; decision.stage = (metadata as {stage?: unknown}).stage as HiltonSupplementDecision['stage']; }
                    // As in accept(): an observed refusal or challenge enters the ledger before the clock check.
                    if (metadata !== 'request' && metadata.state === 'access-denied') outcomes.observe(metadata);
                    this.live(op);
                    if (metadata === 'request') {
                        outcomes.nativeAttempted = true;
                        if (this.human) this.humanNativeChecks++;
                        guestRead = true;
                        const observation = await op.call('fetch.read', {document, endpoint: 'hilton.guest', input: {language: 'en'}, salt});
                        this.delivered.push(observation.result);
                        guestRead = false;
                        const answer = interpretNativeRequest(observation);
                        if (answer.state === 'authenticated') {
                            // Same-document continuity of the search page, as for the account page's own proof.
                            let last: TabState | undefined;
                            try { last = await op.call('tab.state', {tab}); }
                            catch (error) { if (!transient(error, op)) throw error; }
                            this.live(op);
                            if (last?.document?.id === document.id && last.route === 'hilton.search' && last.ready !== 'loading' && last.ready !== 'unavailable') result = answer;
                            decision.reason = result ? 'authenticated' : 'guest-continuity';
                        } else {
                            decision.reason = 'guest-not-authenticated';
                            decision.stage = (answer as {stage?: unknown}).stage as HiltonSupplementDecision['stage'];
                            if (answer.state !== 'signed-out') outcomes.observe(answer.state === 'pending' ? {state: 'network-error', stage: 'native-request-failed'} : answer);
                        }
                    }
                }
            }
        } catch (error) {
            decision.reason = 'failed'; decision.stage = undefined; decision.searchKind = undefined;
            outcomes.failure(error, guestRead);
            result = undefined;
        } finally {
            // Mandatory cleanup through the step's seam (its own bound); a failure supersedes the result.
            if (tab) { try { await op.call('tab.close', {tab}); } catch (error) { decision.reason = 'cleanup-failed'; outcomes.cleanup(error); result = undefined; } }
        }
        if (outcomes.cleanupFailed()) { decision.reason = 'cleanup-failed'; return undefined; }
        return result;
    }
}
