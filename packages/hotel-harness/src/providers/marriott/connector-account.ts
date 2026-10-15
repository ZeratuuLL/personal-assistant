import type {Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import {HotelError} from '../../errors.js';
import {MarriottBrowser, marriottTiming, type DocumentHandle, type MarriottTiming, type TabHandle} from './connector-browser.js';

type Observation = Results<'fetch.read'>;
type Read = {kind: 'ok'; observation: Observation} | {kind: 'signed-out' | 'unavailable' | 'context-changed' | 'server-error'};
const fact = (observation: Observation, id: string) => observation.facts.find(value => value.id === id)?.value;

/** Port of 0.3 `marriottAccountPage`/`performMarriottAccountProof` over fixed
 * `fetch.read` observations: userDetails, a fixed 3 s gap, then userDetails again.
 * The identity is the connector's salted `marriott.member` digest; equality across
 * reads is decided here. */
export class MarriottAccountDriver implements AccountDriver {
    private account?: TabHandle;
    private human?: TabHandle;
    constructor(private readonly timing: MarriottTiming = marriottTiming) {}
    async prove(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        const browser = new MarriottBrowser(op, this.timing), until = Date.now() + this.timing.settleMs;
        let document: DocumentHandle;
        if (this.account) {
            const state = await browser.ready(this.account, until);
            document = state.document!;
        } else {
            const opened = await browser.open('marriott.home', 'https://www.marriott.com/', until);
            this.account = opened.tab; document = opened.document;
        }
        if ((await browser.call('tab.state', {tab: this.account})).route !== 'marriott.home') return {status: 'context-changed'};
        const first = await this.proof(browser, document, salt);
        if (first.kind !== 'ok') return {status: first.kind === 'server-error' ? 'unavailable' : first.kind};
        await browser.pause(this.timing.accountGapMs);
        const second = await this.proof(browser, document, salt);
        if (second.kind !== 'ok') return {status: second.kind === 'server-error' ? 'unavailable' : second.kind};
        if (this.digest(second.observation) !== this.digest(first.observation)) return {status: 'context-changed'};
        try { await browser.call('document.probe', {document, facts: ['document.same']}); }
        catch (error) { if (error instanceof ConnectorError && ['document-changed', 'unauthorized-origin', 'stale-handle'].includes(error.code)) return {status: 'context-changed'}; throw error; }
        return {status: 'authenticated', owner: op.reference.owner, proof: {salt, identityDigest: this.digest(second.observation)!}, capturedAt: second.observation.capturedAt, candidate: second.observation.result};
    }
    async humanTab(op: LocalHotelOperation): Promise<Params<'human.wait'>['tab']> {
        if (this.human) return this.human;
        const created = await op.call('tab.create', {route: 'marriott.login', href: 'https://www.marriott.com/sign-in.mi', intentId: randomHex()});
        // human.wait presents only a settled login route: wait for the pending navigation first.
        await op.call('tab.wait', {tab: created.tab, ready: 'complete'});
        this.human = created.tab;
        return created.tab;
    }
    async settle(op: LocalHotelOperation): Promise<void> {
        for (const tab of [this.account, this.human]) if (tab) await op.call('tab.close', {tab});
        this.account = undefined; this.human = undefined;
    }
    private digest(observation: Observation): string | null {
        const identity = observation.identities.find(value => value.id === 'marriott.member');
        return identity?.shape === 'valid' ? identity.digest : null;
    }
    /** The account is the member number from userDetails (observed live: the session endpoint
     * may answer HTTP 500 for an existing browser state while userDetails still answers). A
     * session read is consulted only for signed-out evidence when userDetails does not confirm. */
    private async proof(browser: MarriottBrowser, document: DocumentHandle, salt: string): Promise<Read> {
        const identity = await this.read(browser, document, 'marriott.identity', salt);
        if (identity.kind === 'ok' && fact(identity.observation, 'identity.status') === 'success')
            return this.digest(identity.observation) === null ? {kind: 'unavailable'} : identity;
        if (identity.kind === 'signed-out' || identity.kind === 'context-changed') return identity;
        const session = await this.read(browser, document, 'marriott.session', salt);
        if (session.kind === 'signed-out' || session.kind === 'server-error' || session.kind === 'ok' && fact(session.observation, 'session.authenticated') === 'false') return {kind: 'signed-out'};
        return session.kind === 'context-changed' ? session : {kind: 'unavailable'};
    }
    private async read(browser: MarriottBrowser, document: DocumentHandle, endpoint: 'marriott.session' | 'marriott.identity', salt: string): Promise<Read> {
        let observation: Observation;
        try { observation = await browser.call('fetch.read', {document, endpoint, input: {}, salt}); }
        catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (['document-changed', 'unauthorized-origin', 'stale-handle'].includes(error.code)) return {kind: 'context-changed'};
            if (['network-error', 'oversized', 'redirect-refused', 'internal-error', 'incomplete'].includes(error.code)) return {kind: 'unavailable'};
            throw error;
        }
        const status = fact(observation, 'http.status');
        if (status === 401) return {kind: 'signed-out'};
        if (status === 403 || status === 429) throw new HotelError('ACCESS_DENIED');
        if (typeof status === 'number' && status >= 500 && status < 600) return {kind: 'server-error'};
        if (status !== 200 || fact(observation, 'response.json') !== 'true' || !observation.complete) return {kind: 'unavailable'};
        return {kind: 'ok', observation};
    }
}
