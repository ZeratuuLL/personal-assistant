import type {Handle, Method, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {HotelAccountStage} from '../../../../browser-extension/src/hotel/protocol.js';
import {HotelError} from '../../errors.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import type {RetainedReference} from '../../connector/operation.js';
import {IhgAnchorStore} from './connector-anchor.js';
import {factOf, identityOf, truncated, type IhgOperation, type Observation} from './connector-observation.js';

export const ihgHomeURL = 'https://www.ihg.com/hotels/us/en/reservation';
/** Everything an account proof, attach (consent) and login (human wait) needs, on its own. */
export const ihgAccountMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'tab.retain', 'tab.adopt', 'sdk.read', 'document.probe', 'document.extract', 'public.click', 'human.wait', 'consent.request', 'private.release'] as const satisfies readonly Method[];

type Pending = {state: 'pending'; stage: HotelAccountStage};
type SignedOut = {state: 'signed-out'; stage: HotelAccountStage; digest?: string};
type Terminal = {state: 'access-denied' | 'site-changed' | 'network-error'; stage?: HotelAccountStage};
export type IhgInspection = {state: 'authenticated'; digest: string; observation: Observation} | Pending | SignedOut | Terminal;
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
    if (after === 'sign-out') return {state: 'authenticated', digest: uid.digest!, observation: r};
    if (['sign-in', 'fallback'].includes(after)) return {state: 'signed-out', stage: 'ihg-sdk-site-inactive', digest: uid.digest!};
    return pending('ihg-site-session-unverified');
}

export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ConnectorError('cancelled'));
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(new ConnectorError('cancelled')); };
    const timer = setTimeout(() => { done(); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, {once: true});
});
type TabState = Results<'tab.state'>;
type TabHandle = Handle & {kind: 'tab'};
type DocumentHandle = Handle & {kind: 'document'};
export const tabReady = (op: IhgOperation, tab: TabHandle, ready: 'interactive' | 'complete' = 'interactive'): Promise<TabState> => op.call('tab.wait', {tab, ready});
export const tabCreate = (op: IhgOperation, route: Params<'tab.create'>['route'], href: string): Promise<TabState> => op.call('tab.create', {route, href, intentId: randomHex()});
export const tabNavigate = (op: IhgOperation, tab: TabHandle, route: Params<'tab.navigate'>['route'], href: string): Promise<TabState> => op.call('tab.navigate', {tab, route, href, actionId: randomHex()});

/** What the driver needs beyond the shared operation surface; LocalHotelOperation satisfies it. */
export interface IhgAccountOperation extends IhgOperation {
    readonly installationId: string;
    readonly snapshot: {readonly binding?: {readonly identityDigest: string}};
    retain(tab: TabHandle): Promise<RetainedReference>;
    adopt(reference: RetainedReference): Promise<Results<'tab.adopt'>>;
}
export interface IhgAccountOptions {
    /** Stabilization pauses; tests inject shorter ones. */
    pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Poll window for a pending page (0.3: 35 s). */
    windowMs?: number;
    /** How long a just-submitted sign-in may settle in place (default 25 s). */
    submissionSettleMs?: number;
    /** Where the retained anchor reference is kept; omitted keeps none. */
    anchors?: IhgAnchorStore;
}

/** AccountDriver over the registered IHG reads. It keeps one owned account tab. After
 * an authenticated proof `settle` retains that tab as the session anchor (the next
 * operation adopts it). After an extension reload or browser restart the ledger recovers
 * that anchor only by exact-document proof; otherwise it abandons it and this command
 * creates one fresh tab. A current-epoch anchor the ledger cannot resolve is terminal. A human sign-in is presented on the home route (the human clicks Sign In) and
 * the following proof reads the page again. */
export class IhgAccountDriver implements AccountDriver {
    private tab: TabHandle | undefined;
    private authenticated = false;
    private proofs = 0;
    /** A saved credential was just submitted in this tab (observed live: navigating home right
     * away interrupts IHG's sign-in, which then reads signed out). */
    private afterSubmission = false;
    submitted(): void { this.afterSubmission = true; }
    private readonly anchors: IhgAnchorStore;
    constructor(private readonly options: IhgAccountOptions = {}) { this.anchors = options.anchors ?? new IhgAnchorStore(); }
    private pause(op: IhgOperation, ms: number) { return (this.options.pause ?? delay)(ms, op.signal); }

    /** Hands the owned home tab to `human.wait`; the human clicks Sign In (the lifecycle presents
     * only the `ihg.home` route, so the engine never navigates the tab away from it). */
    async humanTab(op: IhgAccountOperation): Promise<Params<'human.wait'>['tab']> {
        const tab = await this.acquire(op);
        await this.home(op);
        return tab;
    }
    async settle(op: IhgAccountOperation): Promise<void> {
        const tab = this.tab;
        if (!tab || !this.authenticated) return;
        this.anchors.write(await op.retain(tab));
    }
    async prove(op: IhgAccountOperation, salt: string): Promise<AccountObservation> {
        const first = this.proofs++ === 0, end = Math.min(op.deadline, Date.now() + (this.options.windowMs ?? 35000));
        this.authenticated = false;
        if (!this.tab) this.tab = await this.acquire(op);
        else if (this.afterSubmission) {
            // Let the submitted sign-in finish in place: wait on the current page for the
            // authenticated account, then fall back to the ordinary fresh home check.
            this.afterSubmission = false;
            const settleEnd = Math.min(end, Date.now() + (this.options.submissionSettleMs ?? 25000));
            while (Date.now() < settleEnd) {
                const state = await this.inspect(op, salt);
                if (state.state === 'authenticated') {
                    this.authenticated = true;
                    return {status: 'authenticated', owner: op.reference.owner, proof: {salt, identityDigest: state.digest}, capturedAt: state.observation.capturedAt, candidate: state.observation.result, legacyInstallationId: op.installationId};
                }
                if (state.state !== 'pending' && state.state !== 'signed-out') break;
                await this.pause(op, 500);
            }
            await tabNavigate(op, this.tab, 'ihg.home', ihgHomeURL);
        }
        else await tabNavigate(op, this.tab, 'ihg.home', ihgHomeURL);
        // Only the first proof may restore a lapsed site session: click Sign In once and re-read.
        let restoreAttempted = false, restorePending = false;
        while (Date.now() < end) {
            const state = await this.inspect(op, salt);
            if (state.state === 'authenticated') {
                if (restorePending) {
                    restorePending = false;
                    await tabNavigate(op, this.tab, 'ihg.home', ihgHomeURL);
                    await this.pause(op, 350);
                    continue;
                }
                this.authenticated = true;
                return {status: 'authenticated', owner: op.reference.owner, proof: {salt, identityDigest: state.digest}, capturedAt: state.observation.capturedAt, candidate: state.observation.result, legacyInstallationId: op.installationId};
            }
            if (state.state === 'signed-out') {
                // Never click Sign In for a different registered SDK account.
                const binding = op.snapshot.binding;
                if (state.digest !== undefined && binding && state.digest !== binding.identityDigest) throw new HotelError('IDENTITY_MISMATCH', 'ihg-account-' + state.stage);
                if (first && !restoreAttempted) {
                    restoreAttempted = restorePending = true;
                    const document = (await tabReady(op, this.tab, 'interactive')).document;
                    if (document) await this.openSignIn(op, document);
                    await this.pause(op, 350);
                    await this.home(op);
                    continue;
                }
                return {status: 'signed-out'};
            }
            if (state.state !== 'pending') {
                const step = 'ihg-account' + (state.stage ? '-' + state.stage : '');
                throw new HotelError(state.state === 'access-denied' ? (state.stage === 'ihg-human-verification' ? 'VERIFICATION_REQUIRED' : 'ACCESS_DENIED') : state.state === 'network-error' ? 'NETWORK_ERROR' : 'SITE_CHANGED', step);
            }
            await this.pause(op, 250);
        }
        return {status: 'unavailable'};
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
     * and neither the next pin nor `human.wait` accepts another route. */
    private async home(op: IhgOperation): Promise<void> {
        const state = await op.call('tab.state', {tab: this.tab!});
        if (state.route !== 'ihg.home') await tabNavigate(op, this.tab!, 'ihg.home', ihgHomeURL);
        await tabReady(op, this.tab!, 'interactive');
    }
    private async sample(op: IhgOperation, document: DocumentHandle): Promise<'same' | 'changed'> {
        const state = await op.call('tab.state', {tab: this.tab!});
        return state.document?.id === document.id && state.ready !== 'loading' && state.ready !== 'unavailable' ? 'same' : 'changed';
    }
    /** Opens the site's own hooked header Sign In control (ihgAccountPage 'login'): nothing is
     * clicked when a sign-out control or a password field is already visible. */
    private async openSignIn(op: IhgOperation, document: DocumentHandle): Promise<void> {
        const probe = await op.call('document.probe', {document, facts: ['page.refusal', 'page.challenge', 'page.password-visible', 'ihg.header']});
        const fact = (id: string) => String(probe.facts.find(v => v.id === id)?.value);
        if (fact('page.refusal') === 'true') throw new HotelError('ACCESS_DENIED', 'ihg-account');
        if (fact('page.challenge') === 'true') throw new HotelError('VERIFICATION_REQUIRED', 'ihg-account-ihg-human-verification');
        if (fact('page.password-visible') === 'true' || ['sign-out', 'conflict'].includes(fact('ihg.header'))) return;
        const entries = await op.call('document.extract', {document, authority: 'ihg.sign-in-entry', selectors: ['a'], fields: ['node']});
        const node = entries.rows[0]?.node;
        if (!entries.complete || !node) throw new HotelError('SITE_CHANGED', 'ihg-account-ihg-login-control-unavailable');
        await op.call('public.click', {document, authority: 'ihg.sign-in-entry', node, actionId: randomHex(), guards: []});
    }
    /** One inspection that releases every account read it received once it is classified
     * (the paired negative check included), except the authenticated candidate the policy
     * and consent still need (B1's discipline). A release failure ends the proof; when the
     * inspection itself failed, its own error is kept. */
    private async inspect(op: IhgOperation, salt: string): Promise<IhgInspection> {
        const delivered: Observation['result'][] = [];
        const release = async (keep?: string) => { for (const result of delivered.splice(0)) if (result.id !== keep && !op.signal.aborted) await op.call('private.release', {result}); };
        let state: IhgInspection;
        try { state = await this.classify(op, salt, delivered); }
        catch (error) { await release().catch(() => undefined); throw error; }
        await release(state.state === 'authenticated' ? state.observation.result.id : undefined);
        return state;
    }
    /** ihgAccountPage + the pin continuity around it. A signed-out answer counts only if a
     * second read, 1.5 s later in the same document, gives the same reason and identity. */
    private async classify(op: IhgOperation, salt: string, delivered: Observation['result'][]): Promise<IhgInspection> {
        const changed = pending('document-changing');
        try {
            const first = await tabReady(op, this.tab!, 'interactive');
            if (!first.document || first.ready === 'loading' || first.ready === 'unavailable') return changed;
            const document = first.document, read = async () => { const observation = await op.call('sdk.read', {document, operation: 'ihg.account', salt}); delivered.push(observation.result); return interpretAccount(observation); };
            const one = await read();
            if (await this.sample(op, document) === 'changed') return changed;
            if (one.state !== 'signed-out') return one;
            const unconfirmed = pending('ihg-signed-out-unconfirmed');
            await this.pause(op, 1500);
            if (await this.sample(op, document) === 'changed') return unconfirmed;
            const two = await read();
            if (await this.sample(op, document) === 'changed') return unconfirmed;
            if (two.state === 'signed-out') return two.stage === one.stage && two.digest === one.digest ? two : unconfirmed;
            return two.state === 'pending' ? unconfirmed : two;
        } catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (error.code === 'cancelled' || error.code === 'timeout') throw error;
            if (error.code === 'unauthorized-origin') throw new HotelError('SITE_CHANGED', 'ihg-account-origin-mismatch');
            if (['document-changed', 'stale-handle', 'node-replaced'].includes(error.code)) return changed;
            if (error.code === 'network-error') return {state: 'network-error', stage: 'ihg-identity-timeout'};
            return pending('scripting-failure');
        }
    }
}
