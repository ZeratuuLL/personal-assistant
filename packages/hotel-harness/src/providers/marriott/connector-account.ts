import type {Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import {HotelError} from '../../errors.js';
import {MarriottAccountTrace} from './errors.js';
import {MarriottBrowser, marriottTiming, type DocumentHandle, type MarriottTiming, type TabHandle} from './connector-browser.js';

type Observation = Results<'fetch.read'>;
/** One userDetails read: `positive` is the established authentication predicate
 * (status success, a string member and a valid exact-string digest); `nonconfirming`
 * is D1's 401, complete 200/JSON with status other/absent, or 5xx. */
type Identity = {kind: 'positive'; observation: Observation; digest: string} | {kind: 'nonconfirming'; status: number} | {kind: 'unavailable' | 'context-changed'};
type Session = {kind: 'ok'; observation: Observation} | {kind: 'signed-out' | 'unavailable' | 'context-changed' | 'server-error'};
/** One D1 sample of the owned sign-in tab: its document when settled on `marriott.login`
 * with forms=one, passwords=one and notice-class=none; otherwise null. */
type LoginSample = DocumentHandle | null | 'context-changed';
export type MarriottSignedOutReason = 'page-login' | 'identity-401' | 'session';
const fact = (observation: Observation, id: string) => observation.facts.find(value => value.id === id)?.value;
const contextCodes = ['document-changed', 'unauthorized-origin', 'stale-handle'];

/** Port of 0.3 `marriottAccountPage`/`performMarriottAccountProof` over fixed
 * `fetch.read` observations: userDetails, a fixed 3 s gap, then userDetails again.
 * Authenticated only from two positive reads with equal digests and a continuous
 * document; that never reads the session endpoint. Signed-out needs positive evidence:
 * D1 `page-login` (both nonconfirming reads paired with a stable sign-in form on the
 * owned login tab) or an independently validated 401/session-false answer. A session
 * 5xx is never evidence either way. */
export class MarriottAccountDriver implements AccountDriver {
    private account?: TabHandle;
    private human?: TabHandle;
    /** Why the last proof returned signed-out (diagnostics/tests only). */
    reason?: MarriottSignedOutReason;
    /** How far the run got; read by the connect path to label a failure. */
    readonly trace = new MarriottAccountTrace();
    constructor(private readonly timing: MarriottTiming = marriottTiming) {}
    async prove(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        this.reason = undefined;
        const trace = this.trace;
        trace.beginProof();
        const browser = new MarriottBrowser(op, this.timing, trace.observer()), until = Date.now() + this.timing.settleMs;
        let document: DocumentHandle;
        if (this.account) {
            trace.enter('home-ready');
            const state = await browser.ready(this.account, until);
            document = state.document!;
        } else {
            trace.enter('home-create');
            const created = await browser.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()});
            trace.enter('home-ready');
            document = (await browser.ready(created.tab, until)).document!;
            this.account = created.tab;
        }
        trace.enter('route-check');
        if ((await browser.call('tab.state', {tab: this.account})).route !== 'marriott.home') return {status: 'context-changed'};
        trace.enter('identity-1');
        const first = await this.identity(browser, document, salt);
        if (first.kind === 'unavailable' || first.kind === 'context-changed') return {status: first.kind};
        // The sign-in tab is opened (or reused) only when userDetails does not confirm.
        const page1 = first.kind === 'nonconfirming' ? await this.loginSample(browser, until) : null;
        if (page1 === 'context-changed') return {status: 'context-changed'};
        trace.enter('gap');
        await browser.pause(this.timing.accountGapMs);
        trace.enter('identity-2');
        const second = await this.identity(browser, document, salt);
        if (second.kind === 'unavailable' || second.kind === 'context-changed') return {status: second.kind};
        if (first.kind === 'positive') {
            if (second.kind !== 'positive') return {status: 'unavailable'};
            if (second.digest !== first.digest) return {status: 'context-changed'};
            trace.enter('document-same');
            if (!await this.same(browser, document)) return {status: 'context-changed'};
            return {status: 'authenticated', owner: op.reference.owner, proof: {salt, identityDigest: second.digest}, capturedAt: second.observation.capturedAt, candidate: second.observation.result};
        }
        // Mixed identity samples defeat every signed-out predicate.
        if (second.kind !== 'nonconfirming') return {status: 'unavailable'};
        if (page1) trace.enter('login-shape-2');
        const page2 = page1 ? await this.loginSample(browser, until, page1) : null;
        if (page2 === 'context-changed') return {status: 'context-changed'};
        trace.enter('document-same');
        if (!await this.same(browser, document)) return {status: 'context-changed'};
        if (page1 && page2) return this.signedOut('page-login');
        // Without page evidence, only independently validated answers sign out.
        if (first.kind === 'nonconfirming' && first.status === 401 && second.status === 401) return this.signedOut('identity-401');
        trace.enter('session-read');
        const session = await this.session(browser, document, salt);
        if (session.kind === 'signed-out' || session.kind === 'ok' && fact(session.observation, 'session.authenticated') === 'false') return this.signedOut('session');
        return {status: session.kind === 'context-changed' ? 'context-changed' : 'unavailable'};
    }
    async humanTab(op: LocalHotelOperation): Promise<Params<'human.wait'>['tab']> {
        if (this.human) { this.trace.enter('human-wait'); this.trace.call('human.wait'); return this.human; }
        this.trace.enter('human-create');
        const created = await this.trace.watch('tab.create', op.call('tab.create', {route: 'marriott.login', href: 'https://www.marriott.com/sign-in.mi', intentId: randomHex()}));
        // human.wait presents only a settled login route: wait for the pending navigation first.
        this.trace.enter('human-ready');
        await this.trace.watch('tab.wait', op.call('tab.wait', {tab: created.tab, ready: 'complete'}));
        this.human = created.tab;
        this.trace.enter('human-wait'); this.trace.call('human.wait');
        return created.tab;
    }
    submitted(): void { this.trace.enter('credential-submitted'); }
    async settle(op: LocalHotelOperation): Promise<void> {
        this.trace.enter('cleanup');
        for (const tab of [this.account, this.human]) if (tab) await this.trace.watch('tab.close', op.call('tab.close', {tab}));
        this.account = undefined; this.human = undefined;
        this.trace.enter('post-proof');
    }
    private signedOut(reason: MarriottSignedOutReason): AccountObservation {
        this.reason = reason;
        return {status: 'signed-out'};
    }
    private async same(browser: MarriottBrowser, document: DocumentHandle): Promise<boolean> {
        try { await browser.call('document.probe', {document, facts: ['document.same']}); return true; }
        catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return false; throw error; }
    }
    /** D1: the owned sign-in tab settled on `marriott.login` with one form, one password and
     * no notice. The second sample must show the same document as the first. */
    private async loginSample(browser: MarriottBrowser, until: number, previous?: DocumentHandle): Promise<LoginSample> {
        let state;
        try {
            if (!this.human) {
                this.trace.enter('login-create');
                const created = await browser.call('tab.create', {route: 'marriott.login', href: 'https://www.marriott.com/sign-in.mi', intentId: randomHex()});
                this.human = created.tab;
            }
            if (!previous) this.trace.enter('login-ready');
            state = previous ? await browser.call('tab.state', {tab: this.human}) : await browser.ready(this.human, until);
        } catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (error.code === 'timeout') return null;
            // Losing the owned sign-in tab (or its context) is a changed context, never an escape.
            if (contextCodes.includes(error.code)) { if (error.code === 'stale-handle') this.human = undefined; return 'context-changed'; }
            throw error;
        }
        if (state.route !== 'marriott.login' || state.ready !== 'complete' || !state.document) return null;
        if (previous && state.document.id !== previous.id) return 'context-changed';
        let facts;
        this.trace.enter(previous ? 'login-shape-2' : 'login-shape-1');
        try { facts = (await browser.call('document.probe', {document: state.document, facts: ['marriott.login-shape.forms', 'marriott.login-shape.passwords', 'marriott.login-shape.notice-class']})).facts; }
        catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return previous ? 'context-changed' : null; throw error; }
        const value = (id: string) => facts.find(item => item.id === id)?.value;
        return value('marriott.login-shape.forms') === 'one' && value('marriott.login-shape.passwords') === 'one' && value('marriott.login-shape.notice-class') === 'none' ? state.document as DocumentHandle : null;
    }
    /** userDetails. A numeric member (any status), or a successful status with a member that
     * is not a string (empty, absent) or an invalid digest, is unavailable: never coerced and
     * never anonymous. */
    private async identity(browser: MarriottBrowser, document: DocumentHandle, salt: string): Promise<Identity> {
        const read = await this.fetch(browser, document, 'marriott.identity', salt);
        if (!('observation' in read)) return read;
        const {observation, status} = read;
        // An observed numeric member stops the proof before any other evidence counts,
        // whatever the status: its representation is unresolved (no coercion, no anonymity).
        if (fact(observation, 'identity.member-class') === 'number') return {kind: 'unavailable'};
        if (status === 401 || status >= 500 && status < 600) return {kind: 'nonconfirming', status};
        if (status !== 200 || fact(observation, 'response.json') !== 'true' || !observation.complete) return {kind: 'unavailable'};
        if (fact(observation, 'identity.status') !== 'success') return {kind: 'nonconfirming', status};
        const identity = observation.identities.find(value => value.id === 'marriott.member');
        if (fact(observation, 'identity.member-class') !== 'string' || identity?.shape !== 'valid' || !identity.digest) return {kind: 'unavailable'};
        return {kind: 'positive', observation, digest: identity.digest};
    }
    /** The session endpoint: consulted only for independent signed-out evidence when the
     * sign-in page does not establish it. 5xx is server-error, which signs nothing out. */
    private async session(browser: MarriottBrowser, document: DocumentHandle, salt: string): Promise<Session> {
        const read = await this.fetch(browser, document, 'marriott.session', salt);
        if (!('observation' in read)) return read;
        const {observation, status} = read;
        if (status === 401) return {kind: 'signed-out'};
        if (status >= 500 && status < 600) return {kind: 'server-error'};
        if (status !== 200 || fact(observation, 'response.json') !== 'true' || !observation.complete) return {kind: 'unavailable'};
        return {kind: 'ok', observation};
    }
    private async fetch(browser: MarriottBrowser, document: DocumentHandle, endpoint: 'marriott.session' | 'marriott.identity', salt: string): Promise<{observation: Observation; status: number} | {kind: 'unavailable' | 'context-changed'}> {
        let observation: Observation;
        this.trace.fetching();
        try { observation = await browser.call('fetch.read', {document, endpoint, input: {}, salt}); }
        catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (contextCodes.includes(error.code)) return {kind: 'context-changed'};
            if (['network-error', 'oversized', 'redirect-refused', 'internal-error', 'incomplete'].includes(error.code)) return {kind: 'unavailable'};
            throw error;
        }
        const status = fact(observation, 'http.status');
        this.trace.fetched(status, fact(observation, 'identity.status'), fact(observation, 'identity.member-class'));
        if (status === 403 || status === 429) throw new HotelError('ACCESS_DENIED');
        if (typeof status !== 'number') return {kind: 'unavailable'};
        return {observation, status};
    }
}
