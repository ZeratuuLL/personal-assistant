import type {Handle, Method, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {HotelAccountStage} from '../../../../browser-extension/src/hotel/protocol.js';
import {HotelError} from '../../errors.js';
import {randomBytes} from 'node:crypto';
import {PreparedOutcome, type AccountDriver, type AccountObservation} from '../../connector/recovery.js';
import {inPage, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {markBoundary} from '../../connector/diagnostics.js';
import type {RetainedReference} from '../../connector/operation.js';
import {IhgAnchorStore} from './connector-anchor.js';
import {factOf, identityOf, truncated, type ConnectorOperation as IhgOperation, type Observation} from '../connector-observation.js';
import {delay, tabCreate, tabNavigate, tabReady} from '../connector-tab.js';

export const ihgHomeURL = 'https://www.ihg.com/hotels/us/en/reservation';
/** Everything a session proof and the human sign-in (human wait) need, on their own. */
export const ihgAccountMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'tab.retain', 'tab.adopt', 'sdk.read', 'document.probe', 'document.extract', 'public.click', 'human.wait', 'private.release'] as const satisfies readonly Method[];

type Pending = {state: 'pending'; stage: HotelAccountStage};
type SignedOut = {state: 'signed-out'; stage: HotelAccountStage};
type Terminal = {state: 'access-denied' | 'site-changed' | 'network-error'; stage?: HotelAccountStage};
export type IhgInspection = {state: 'authenticated'; observation: Observation} | Pending | SignedOut | Terminal;
const pending = (stage: HotelAccountStage): Pending => ({state: 'pending', stage});

/** Fact to stage mapping of ihgAccountPage('inspect'); the same mapping
 * connector-ihg-sdk-fixtures pins against the original 0.3 results. A registered SDK
 * identity beside a stable Sign In (`ihg-sdk-site-inactive`) is never a session. */
export function interpretAccount(r: Observation): IhgInspection {
    const fact = (id: string) => String(factOf(r, id) ?? 'unobserved');
    if (truncated(r)) return {state: 'site-changed', stage: 'ihg-sdk-error'};
    if (fact('page.refusal') === 'true') return {state: 'access-denied'};
    if (fact('page.challenge') === 'true') return {state: 'access-denied', stage: 'ihg-human-verification'};
    const before = fact('header.before'), phase = fact('sdk.error-phase'), closed = (value: string) => ['sign-out', 'conflict'].includes(value);
    if (fact('page.password-before') === 'true') return closed(before) ? pending('ihg-signin-signout-conflict') : {state: 'signed-out', stage: 'ihg-password-visible'};
    if (phase === 'receiver-before' || phase === 'receiver-after') return {state: 'site-changed', stage: 'ihg-sdk-error'};
    const method = fact('sdk.method-before-kind');
    if (['absent', 'null'].includes(method)) return pending(fact('sdk.present') === 'true' ? 'ihg-sdk-accounts-missing' : fact('document.ready') === 'complete' ? 'ihg-sdk-missing-complete' : 'ihg-sdk-missing-loading');
    if (method !== 'callable') return {state: 'site-changed', stage: 'ihg-sdk-error'};
    if (fact('page.password-after') === 'true') return pending('ihg-controls-changed');
    if (fact('sdk.receiver-same') !== 'true' || fact('sdk.method-same') !== 'true') return pending('sdk-changed');
    if (fact('sdk.callback') === 'callback-timeout') return {state: 'network-error', stage: 'ihg-identity-timeout'};
    const after = fact('header.after'), code = fact('sdk.error-code'), registered = fact('sdk.registered');
    if (code === 'zero' && registered === 'false') return [before, after].some(closed) ? pending('ihg-signin-signout-conflict') : {state: 'signed-out', stage: 'ihg-sdk-unregistered'};
    if (code === 'unauthorized') return [before, after].every(header => ['sign-in', 'fallback'].includes(header)) ? {state: 'signed-out', stage: 'ihg-sdk-unauthorized'} : {state: 'site-changed', stage: 'member-identity-invalid'};
    const uid = identityOf(r, 'ihg.uid');
    if (phase !== 'none' || code !== 'zero' || registered !== 'true' || uid?.shape !== 'valid') return {state: 'site-changed', stage: 'member-identity-invalid'};
    if (before === 'conflict' || after === 'conflict') return pending('ihg-signin-signout-conflict');
    if (before !== after) return pending('ihg-controls-changed');
    if (after === 'sign-out') return {state: 'authenticated', observation: r};
    if (['sign-in', 'fallback'].includes(after)) return {state: 'signed-out', stage: 'ihg-sdk-site-inactive'};
    return pending('ihg-site-session-unverified');
}

type TabHandle = Handle & {kind: 'tab'};
type DocumentHandle = Handle & {kind: 'document'};

/** What the driver needs beyond the shared operation surface; LocalHotelOperation satisfies it. */
export interface IhgAccountOperation extends IhgOperation {
    retain(tab: TabHandle): Promise<RetainedReference>;
    adopt(reference: RetainedReference): Promise<Results<'tab.adopt'>>;
}
export interface IhgAccountOptions {
    /** Stabilization pauses; tests inject shorter ones. Page ends come only from the shared page
     * guard (contract 4b): no IHG-specific proof or post-submission window. */
    pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Where the retained anchor reference is kept; omitted keeps none. */
    anchors?: IhgAnchorStore;
}
type Inspected = {state: IhgInspection; document?: DocumentHandle};
const isStop = (state: IhgInspection) => !['pending', 'signed-out', 'authenticated'].includes(state.state);
/** The outcomes a proof completes its step for: a candidate for the policy, or the challenge as a
 * completed human-required outcome. Other stops are terminal failures and need no completion. */
const completes = (state: IhgInspection) => state.state === 'authenticated' || state.state === 'signed-out' || state.state === 'access-denied' && state.stage === 'ihg-human-verification';
/** A classified stop as the proof's terminal error. */
const stopError = (state: IhgInspection): HotelError => {
    const stage = 'stage' in state ? state.stage : undefined, step = 'ihg-account' + (stage ? '-' + stage : '');
    return new HotelError(state.state === 'access-denied' ? (stage === 'ihg-human-verification' ? 'VERIFICATION_REQUIRED' : 'ACCESS_DENIED') : state.state === 'network-error' ? 'NETWORK_ERROR' : 'SITE_CHANGED', step);
};

/** AccountDriver over the registered IHG reads. It keeps one owned account tab. An account-only
 * authenticated `settle` retains that tab as the session anchor (the next operation adopts it);
 * after a search lends the tab, final settlement closes it instead. After an extension reload or browser restart the ledger recovers
 * that anchor only by exact-document proof; otherwise it abandons it and this command
 * creates one fresh tab. A current-epoch anchor the ledger cannot resolve is terminal. A human sign-in is presented on the home route (the human clicks Sign In) and
 * the following proof reads the page again. Every entry point runs inside the caller's page step
 * (contract 4b) or, called directly, as its own. */
export class IhgAccountDriver implements AccountDriver {
    private tab: TabHandle | undefined;
    private authenticated = false;
    /** A search borrowed this driver's tab. Its final settlement releases the tab instead of
     * retaining another cross-command anchor; account-only flows never set this flag. */
    private lent = false;
    private proofs = 0;
    /** A saved credential was just submitted in this tab (observed live: navigating home right
     * away interrupts IHG's sign-in, which then reads signed out). */
    private afterSubmission = false;
    submitted(): void { this.afterSubmission = true; }
    private readonly anchors: IhgAnchorStore;
    constructor(private readonly options: IhgAccountOptions = {}) { this.anchors = options.anchors ?? new IhgAnchorStore(); }
    private sleep(ms: number, signal: AbortSignal) { return (this.options.pause ?? delay)(ms, signal); }
    private step<T>(raw: IhgAccountOperation, kind: PageKind, work: (op: IhgAccountOperation, page: PageGuard) => Promise<T>, output = false): Promise<T> {
        return inPage({kind, provider: 'ihg', operationEnd: raw.deadline}, page => work(page.bind(raw), page), output);
    }
    private pause(op: IhgOperation, page: PageGuard, ms: number) { return page.pause(ms, (wait, signal) => this.sleep(wait, signal), op.signal); }

    /** Hands the owned home tab to `human.wait`; the human clicks Sign In (the lifecycle presents
     * only the `ihg.home` route, so the engine never navigates the tab away from it). */
    async humanTab(raw: IhgAccountOperation): Promise<Params<'human.wait'>['tab']> {
        return this.step(raw, 'human-preparation', async (op, page) => {
            const tab = await this.acquire(op);
            await this.home(op, page);
            return tab;
        }, true);
    }
    /** The human phase's progress proof: the owned tab's current document as it stands. It never
     * navigates (not even home), clicks Sign In or acquires a tab. With no owned tab, or while the tab
     * positively shows another page than home (the person may be signing in there), it completes as
     * unknown. On home a positive stable inspection decides either way; a stop keeps its error. */
    async manualProof(raw: IhgAccountOperation, salt: string): Promise<AccountObservation> {
        return this.step(raw, 'post-human', async (op, page) => {
            this.authenticated = false;
            if (!this.tab || (await op.call('tab.state', {tab: this.tab})).route !== 'ihg.home') { page.complete(); return {status: 'unavailable'}; }
            for (;;) {
                const {state} = await this.inspect(op, page, salt, state => state.state === 'authenticated' || state.state === 'signed-out' || isStop(state));
                if (state.state === 'authenticated') {
                    this.authenticated = true;
                    return {status: 'authenticated', owner: op.reference.owner, capturedAt: state.observation.capturedAt};
                }
                if (state.state === 'signed-out') return {status: 'signed-out'};
                if (state.state !== 'pending') throw stopError(state);
                await this.pause(op, page, 250);
            }
        });
    }
    /** Whether the owned tab, observed as it stands, is still on the home route `human.wait` presents. */
    async humanPresentable(raw: IhgAccountOperation): Promise<boolean> {
        return this.step(raw, 'human-preparation', async op => {
            if (!this.tab) return false;
            const state = await op.call('tab.state', {tab: this.tab});
            return state.route === 'ihg.home' && !!state.document && (state.ready === 'interactive' || state.ready === 'complete');
        }, true);
    }
    /** `human.wait` confirmed this tab's disappearance: forget only that handle. The next preparation
     * acquires through the existing ledger path; the anchor store is left as it is. */
    humanClosed(tab: Params<'human.wait'>['tab']): void {
        if (this.tab?.id !== tab.id) return;
        this.tab = undefined; this.authenticated = false;
    }
    async settle(op: IhgAccountOperation): Promise<void> {
        const tab = this.tab;
        if (!tab || !this.authenticated) return;
        if (this.lent) { await this.releaseLent(op, tab); return; }
        this.anchors.write(await op.retain(tab));
    }
    /** The proved account tab is lent to a search. Once lent, both operation rotation and the
     * final successful settlement release it with a confirmed tab.close. */
    lend(): TabHandle | undefined {
        if (!this.authenticated || !this.tab) return undefined;
        this.lent = true;
        return this.tab;
    }
    /** Release the presently lent owned tab. The saved anchor remains until tab.close confirms;
     * a failed close never pretends that either the tab or anchor was released. */
    async releaseLent(op: IhgAccountOperation, tab: TabHandle): Promise<void> {
        const cleanupFailure = () => { const error = new ConnectorError('cleanup-unconfirmed'); markBoundary(error, {at: 'cleanup'}); return error; };
        if (this.tab?.id !== tab.id) throw cleanupFailure();
        try { await op.call('tab.close', {tab}); }
        catch { throw cleanupFailure(); }
        this.anchors.clear();
        this.tab = undefined;
    }
    /** A fresh results tab created in the replacement operation becomes the lent proof tab. */
    replaceLent(tab: TabHandle): void { this.tab = tab; }
    /** Credential preparation (contract 4b): one complete same-branch, same-document paired negative
     * inspection with the full 1,500 ms gap on the home tab, returning the document it proved. Gigya's
     * no-visible-form path needs no visible form. An authenticated inspection is a full fresh proof
     * (no delivery follows); a challenge is a completed human-required outcome. */
    async credentialDocument(raw: IhgAccountOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<DocumentHandle> {
        return this.step(raw, 'credential-preparation', async (op, page) => {
            await openTab();
            const salt = randomBytes(32).toString('hex');
            for (;;) {
                const {state, document} = await this.inspect(op, page, salt, state => state.state === 'authenticated' || isStop(state));
                if (state.state === 'authenticated') throw new PreparedOutcome({status: 'authenticated', owner: op.reference.owner, capturedAt: state.observation.capturedAt});
                if (state.state === 'signed-out' && document) return document;
                if (state.state !== 'pending') throw stopError(state);
                await this.pause(op, page, 250);
            }
        }, true);
    }
    async prove(raw: IhgAccountOperation, salt: string): Promise<AccountObservation> {
        return this.step(raw, 'initial-proof', async (op, page) => {
            const first = this.proofs++ === 0;
            this.authenticated = false;
            if (!this.tab) this.tab = await this.acquire(op);
            else if (this.afterSubmission) {
                // Let the submitted sign-in finish in place: wait on the current page for the
                // authenticated account. A completed in-place negative pair permits the one existing
                // return home promptly, within the same post-submit end; an unresolved observation
                // never does (the page end stops it).
                this.afterSubmission = false;
                for (;;) {
                    const {state} = await this.inspect(op, page, salt, state => state.state === 'authenticated' || isStop(state));
                    if (state.state === 'authenticated') {
                        this.authenticated = true;
                        return {status: 'authenticated', owner: op.reference.owner, capturedAt: state.observation.capturedAt};
                    }
                    if (isStop(state)) throw stopError(state);
                    if (state.state === 'signed-out') break;
                    await this.pause(op, page, 500);
                }
                await tabNavigate(op, this.tab, 'ihg.home', ihgHomeURL);
            }
            else await tabNavigate(op, this.tab, 'ihg.home', ihgHomeURL);
            // Only the first proof may restore a lapsed site session: click Sign In once and re-read.
            let restoreAttempted = false, restorePending = false;
            const final = (state: IhgInspection) => state.state === 'authenticated' ? !restorePending : state.state === 'signed-out' ? !(first && !restoreAttempted) : isStop(state);
            for (;;) {
                const {state, document} = await this.inspect(op, page, salt, final);
                if (state.state === 'authenticated') {
                    if (restorePending) {
                        restorePending = false;
                        await tabNavigate(op, this.tab, 'ihg.home', ihgHomeURL);
                        await this.pause(op, page, 350);
                        continue;
                    }
                    this.authenticated = true;
                    return {status: 'authenticated', owner: op.reference.owner, capturedAt: state.observation.capturedAt};
                }
                if (state.state === 'signed-out') {
                    // A lapsed site session (registered SDK beside Sign In) is restored by the one public
                    // Sign In click below, whichever member it names: session reuse, not a password attempt.
                    if (first && !restoreAttempted) {
                        restoreAttempted = restorePending = true;
                        if (document) await this.openSignIn(op, page, document);
                        await this.pause(op, page, 350);
                        await this.home(op, page);
                        continue;
                    }
                    return {status: 'signed-out'};
                }
                if (state.state !== 'pending') throw stopError(state);
                await this.pause(op, page, 250);
            }
        });
    }

    /** The retained anchor when the ledger holds or recovers it; otherwise one fresh tab in
     * the same command. One adoption attempt; on a definitive ledger answer (it refused
     * adoption, or holds no such anchor) one ordinary tab.create follows and the ledger
     * decides: it retires an expired-epoch anchor it could not prove by document and creates,
     * or refuses while a current-epoch anchor is unresolved (then terminal). Uncertain
     * results never create. A navigation failure of an adopted tab never creates another. */
    private async acquire(op: IhgAccountOperation): Promise<TabHandle> {
        if (this.tab) return this.tab;
        const reference = this.anchors.read();
        if (reference) {
            let adopted: Results<'tab.adopt'>;
            try { adopted = await op.adopt(reference); }
            catch (error) {
                if (!(error instanceof ConnectorError) || error.code !== 'retained-resource-unresolved' && error.code !== 'ownership-mismatch') throw error;
                if (error.code === 'ownership-mismatch') this.anchors.clear(); // the ledger holds no such anchor
                this.tab = (await tabCreate(op, 'ihg.home', ihgHomeURL)).tab;
                this.anchors.clear(); // the ledger retired the old anchor; settle writes the new one
                return this.tab;
            }
            // The reference is consumed: `settle` writes the next one after the next proof.
            this.anchors.clear();
            this.tab = adopted.tab;
            await tabNavigate(op, adopted.tab, 'ihg.home', ihgHomeURL);
            return adopted.tab;
        }
        this.tab = (await tabCreate(op, 'ihg.home', ihgHomeURL)).tab;
        return this.tab;
    }

    /** Back on the home route: a site-directed Sign In navigation (or a failed restore) leaves it,
     * and neither the next pin nor `human.wait` accepts another route. The one return home follows
     * only a positively observed location (4c: a registered other route or an unregistered page);
     * an inconclusive observation keeps observing within the page end. */
    private async home(op: IhgOperation, page: PageGuard): Promise<void> {
        for (;;) {
            const state = await op.call('tab.state', {tab: this.tab!, observeUnregistered: true});
            if (state.route === 'ihg.home') break;
            if (state.pageDisposition === 'unregistered' || state.route !== null && state.document) { await tabNavigate(op, this.tab!, 'ihg.home', ihgHomeURL); break; }
            await this.pause(op, page, 250);
        }
        await tabReady(op, this.tab!, 'interactive');
    }
    private async sample(op: IhgOperation, document: DocumentHandle): Promise<'same' | 'changed'> {
        const state = await op.call('tab.state', {tab: this.tab!});
        return state.document?.id === document.id && state.ready !== 'loading' && state.ready !== 'unavailable' ? 'same' : 'changed';
    }
    /** Opens the site's own hooked header Sign In control (ihgAccountPage 'login'): nothing is
     * clicked when a sign-out control or a password field is already visible. A challenge is a
     * completed human-required outcome of this proof. */
    private async openSignIn(op: IhgOperation, page: PageGuard, document: DocumentHandle): Promise<void> {
        const probe = await op.call('document.probe', {document, facts: ['page.refusal', 'page.challenge', 'page.password-visible', 'ihg.header']});
        const fact = (id: string) => String(probe.facts.find(v => v.id === id)?.value);
        if (fact('page.refusal') === 'true') throw new HotelError('ACCESS_DENIED', 'ihg-account');
        if (fact('page.challenge') === 'true') { page.restrict('challenge'); page.complete(); throw new HotelError('VERIFICATION_REQUIRED', 'ihg-account-ihg-human-verification'); }
        if (fact('page.password-visible') === 'true' || ['sign-out', 'conflict'].includes(fact('ihg.header'))) return;
        const entries = await op.call('document.extract', {document, authority: 'ihg.sign-in-entry', selectors: ['a'], fields: ['node']});
        const node = entries.rows[0]?.node;
        if (!entries.complete || !node) throw new HotelError('SITE_CHANGED', 'ihg-account-ihg-login-control-unavailable');
        await op.call('public.click', {document, authority: 'ihg.sign-in-entry', node, actionId: randomHex(), guards: []});
    }
    /** One inspection that releases every account read it received once it is classified
     * (the paired negative check included): classification is the last consumer. When `final`
     * selects a completed outcome (a candidate, or the challenge as a completed human-required
     * outcome) as the step's result, the page step is completed before that mandatory release;
     * other stops are terminal failures and need no completion. A release failure ends the proof;
     * when the inspection itself failed, its own error is kept. */
    private async inspect(op: IhgOperation, page: PageGuard, salt: string, final: (state: IhgInspection) => boolean): Promise<Inspected> {
        const delivered: Observation['result'][] = [];
        // Every delivered capture gets its release attempt, even after another one failed; the first
        // failure is then reported.
        const release = async () => {
            let failure: {error: unknown} | undefined;
            for (const result of delivered.splice(0)) { try { await op.call('private.release', {result}); } catch (error) { failure ??= {error}; } }
            if (failure) throw failure.error;
        };
        let inspected: Inspected;
        try {
            inspected = await this.classify(op, page, salt, delivered);
            if (final(inspected.state) && completes(inspected.state)) page.complete();
        }
        catch (error) { await release().catch(() => undefined); throw error; }
        try { await release(); } catch (error) { page.cleanupFailed(error); throw error; }
        return inspected;
    }
    /** ihgAccountPage + the pin continuity around it. A signed-out answer counts only if a
     * second read, 1.5 s later in the same document, gives the same reason (no UID compared). Each
     * observed stop is kept before any continuity check. An authenticated read is a counted candidate
     * under the guard (contract 4b): a sample that does not confirm its document keeps the saved veto.
     * A signed-out read is not: a reload, redirect or different signed-out reason before its second
     * read is ordinary page behaviour, and the pair simply restarts. Only an authenticated second read
     * contradicts it (saved veto). */
    private async classify(op: IhgOperation, page: PageGuard, salt: string, delivered: Observation['result'][]): Promise<Inspected> {
        const changed = pending('document-changing');
        try {
            const first = await tabReady(op, this.tab!, 'interactive');
            if (!first.document || first.ready === 'loading' || first.ready === 'unavailable') return {state: changed};
            const document = first.document, read = async () => { const observation = await op.call('sdk.read', {document, operation: 'ihg.account', salt}); delivered.push(observation.result); return interpretAccount(observation); };
            const one = await read();
            if (isStop(one)) { page.restrict('provider-stop'); return {state: one, document}; }
            // Ordinary loading before a candidate exists: a changed sample is no restriction.
            if (one.state === 'pending') return await this.sample(op, document) === 'changed' ? {state: changed} : {state: one, document};
            page.usable();
            if (one.state === 'authenticated') return await page.counted(document, async (): Promise<Inspected> => await this.sample(op, document) === 'changed' ? {state: changed} : {state: one, document});
            if (await this.sample(op, document) === 'changed') return {state: changed};
            const unconfirmed = pending('ihg-signed-out-unconfirmed');
            await page.hold(1500, (wait, signal) => this.sleep(wait, signal), op.signal);
            if (await this.sample(op, document) === 'changed') return {state: unconfirmed};
            const two = await read();
            if (isStop(two)) { page.restrict('provider-stop'); return {state: two, document}; }
            if (await this.sample(op, document) === 'changed') return {state: unconfirmed};
            if (two.state === 'signed-out' && two.stage === one.stage) return {state: two, document};
            if (two.state !== 'authenticated') return {state: unconfirmed};
            page.restrict('sample-contradicted');
            return {state: two, document};
        } catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (error.code === 'unauthorized-origin') throw new HotelError('SITE_CHANGED', 'ihg-account-origin-mismatch');
            if (['document-changed', 'stale-handle', 'node-replaced'].includes(error.code)) return {state: changed};
            if (error.code === 'network-error') return {state: {state: 'network-error', stage: 'ihg-identity-timeout'}};
            // The closed retry allowlist for rejected page reads. Cancellation, timeouts, ownership,
            // authority, effect and every other failure stay terminal.
            if (['invalid-result', 'incomplete', 'oversized', 'internal-error'].includes(error.code)) return {state: pending('scripting-failure')};
            throw error;
        }
    }
}
