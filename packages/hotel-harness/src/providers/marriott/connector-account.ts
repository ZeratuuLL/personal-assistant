import type {Handle, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import type {ConsumedReceipt} from '../../connector/receipts.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import {HotelError} from '../../errors.js';
import {MarriottAccountTrace} from './errors.js';
import {MarriottBrowser, marriottTiming, type DocumentHandle, type MarriottTiming, type TabHandle} from './connector-browser.js';

type Observation = Results<'fetch.read'>;
type PrivateResult = Params<'private.release'>['result'];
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
type ObserverHandle = Handle & {kind: 'observer'};
type ProbeFact = Params<'document.probe'>['facts'][number];
/** Before the fill (and again after render): the single sign-in form the fixed fill resolves,
 * with no notice. Reading a recorder fact arms the page's event recorder for this document. */
const readinessFacts = ['marriott.login-shape.reason', 'marriott.login-shape.forms', 'marriott.login-shape.passwords', 'marriott.login-shape.notice-class', 'marriott.login-event.recorder'] as const satisfies readonly ProbeFact[];
/** After the click, on a sign-in document that is still current. */
const responseFacts = ['marriott.login-shape.notice-class', 'marriott.login-shape.password-fill', 'marriott.login-event.input', 'marriott.login-event.change', 'marriott.login-event.click',
    'marriott.login-event.submit', 'marriott.login-event.submit-default', 'marriott.login-event.invalid', 'marriott.login-event.page-error', 'marriott.login-event.control-continuity'] as const satisfies readonly ProbeFact[];
const observerKeys = ['path-class', 'other-auth-count', 'other-auth-method', 'other-auth-transport', 'other-auth-outcome', 'other-auth-http', 'other-auth-mime',
    'unknown-count', 'unknown-outcome', 'unknown-http', 'userdetails-count', 'userdetails-outcome', 'identifier', 'password', 'window', 'pending'] as const;
/** N4: the value-free trace of one saved-credential submission. `receipt` is the connector's
 * signed record (mechanics and its last phase); `settlement` is what this driver observed
 * afterwards, read-only, before the next account proof; `proof` is that proof's status. */
export interface MarriottSubmissionTrace {
    receipt: ConsumedReceipt | 'missing';
    settlement?: {outcome: 'departed' | 'notice' | 'response' | 'quiet' | 'not-submitted'; seconds: number; route: string; facts: Record<string, string>; observer: Record<string, string>};
    proof?: AccountObservation['status'] | 'error';
}

/** Port of 0.3 `marriottAccountPage`/`performMarriottAccountProof` over fixed
 * `fetch.read` observations: userDetails, a fixed 3 s gap, then userDetails again.
 * Authenticated only from two positive reads with equal digests and a continuous
 * document; that never reads the session endpoint. Signed-out needs positive evidence:
 * D1 `page-login` (both nonconfirming reads paired with a stable sign-in form on the
 * owned login tab) or an independently validated 401/session-false answer. A session
 * 5xx is never evidence either way. */
export class MarriottAccountDriver implements AccountDriver {
    private account?: TabHandle;
    /** The account tab's document an earlier proof of this run acquired and read. */
    private accountDocument?: DocumentHandle;
    private human?: TabHandle;
    /** Why the last proof returned signed-out (diagnostics/tests only). */
    reason?: MarriottSignedOutReason;
    /** The owned document a saved credential is submitted into, and its account-auth observer. */
    private credential?: {tab: TabHandle; document: DocumentHandle; observer?: ObserverHandle};
    private awaiting = false;
    /** The private results the current proof received; released when it is classified. */
    private delivered: PrivateResult[] = [];
    /** The latest submission's trace (diagnostics/tests only). */
    submission?: MarriottSubmissionTrace;
    private summary?: string;
    /** How far the run got; read by the connect path to label a failure. */
    readonly trace = new MarriottAccountTrace();
    constructor(private readonly timing: MarriottTiming = marriottTiming) {}
    /** After a submission, the post-click settlement runs first; the account proof starts only
     * once it ends, so no userDetails/session request races the site's own login. */
    async prove(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        if (this.awaiting) { this.awaiting = false; await this.settleSubmission(op); }
        const trace = this.submission && !this.submission.proof ? this.submission : undefined;
        let status: MarriottSubmissionTrace['proof'] = 'error';
        try { const result = await this.classified(op, salt); status = result.status; return result; }
        finally { if (trace) { trace.proof = status; this.summary = summarize(trace); } }
    }
    /** One proof that releases every capture it received once it is classified, except the
     * authenticated candidate the policy (consent, binding) still needs. A failed release ends
     * the proof; when the proof itself failed, its own error and step are kept. Releases are
     * not traced; a failed one is noted. */
    private async classified(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        const delivered: PrivateResult[] = this.delivered = [];
        let result: AccountObservation;
        try { result = await this.proof(op, salt); }
        catch (error) { await this.release(op, delivered).catch(() => {}); throw error; }
        await this.release(op, delivered, result.status === 'authenticated' ? result.candidate : undefined);
        return result;
    }
    private async release(op: LocalHotelOperation, results: PrivateResult[], keep?: Handle): Promise<void> {
        for (const result of results.splice(0)) if (result.id !== keep?.id) {
            try { await op.call('private.release', {result}); }
            catch (error) { this.trace.call('private.release'); this.trace.failed(error); throw error; }
        }
    }
    /** Readiness: the owned sign-in tab shows the fixed fill's single form, unchanged across two
     * reads of one complete document (before the fill and after render). The account-auth
     * observer is installed on that document just before it is handed to the submission. */
    async credentialDocument(op: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<DocumentHandle> {
        const tab = await openTab() as TabHandle;
        const browser = new MarriottBrowser(op, this.timing), until = Math.min(op.deadline, Date.now() + this.timing.settleMs);
        let previous: string | undefined;
        try {
            for (;;) {
                const state = await browser.ready(tab, until, undefined, 'complete');
                const document = state.route === 'marriott.login' && state.document ? state.document as DocumentHandle : undefined;
                const facts = document ? await this.probe(browser, document, readinessFacts) : null;
                const ready = !!facts && facts.forms === 'one' && facts.passwords === 'one' && facts['notice-class'] === 'none' && ['ready', 'submit-disabled'].includes(facts.reason!);
                if (ready && previous === document!.id) {
                    let observer: ObserverHandle | undefined;
                    try { observer = (await browser.call('network.observe', {document: document!, endpoint: 'marriott.login-observer', durationMs: 30000})).observer as ObserverHandle; }
                    catch (error) { if (!(error instanceof ConnectorError) || error.code === 'cancelled') throw error; }
                    this.credential = {tab, document: document!, ...(observer ? {observer} : {})};
                    return document!;
                }
                previous = ready ? document!.id : undefined;
                await browser.pause(Math.min(this.timing.pollMs, Math.max(1, until - Date.now())));
            }
        } catch (error) {
            if (error instanceof ConnectorError && error.code === 'timeout') throw new HotelError('SITE_CHANGED', 'marriott-account-login-form-unavailable');
            throw error;
        }
    }
    /** The signed receipt of the submission into `credentialDocument`. */
    receipt(value: ConsumedReceipt | undefined): void { this.submission = {receipt: value ?? 'missing'}; }
    submitted(): void { this.trace.enter('credential-submitted'); this.awaiting = true; }
    /** The finished submission trace, once (connector-run reports it). */
    takeSubmissionSummary(): string | undefined { const value = this.summary; this.summary = undefined; return value; }
    private async proof(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        this.reason = undefined;
        const trace = this.trace;
        trace.beginProof();
        const browser = new MarriottBrowser(op, this.timing, trace.observer()), until = Math.min(op.deadline, Date.now() + this.timing.settleMs);
        // The home page is only read: a connector-proven interactive document suffices, and a
        // document an earlier proof read may continue through its exact-document probe.
        const home = {read: 'marriott.home' as const, ...(this.accountDocument ? {verified: this.accountDocument} : {})};
        let document: DocumentHandle;
        if (this.account) {
            trace.enter('home-ready');
            const state = await browser.ready(this.account, until, undefined, home);
            document = state.document!;
        } else {
            trace.enter('home-create');
            const created = await browser.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()});
            trace.enter('home-ready');
            // A home document the connector already confirmed at creation belongs to this read
            // phase: the wait may continue it by exact-document probe (still two samples).
            const confirmed = created.document && created.route === 'marriott.home' && (created.ready === 'interactive' || created.ready === 'complete') ? created.document as DocumentHandle : undefined;
            document = (await browser.ready(created.tab, until, undefined, confirmed ? {...home, verified: confirmed} : home)).document!;
            this.account = created.tab;
        }
        this.accountDocument = document;
        trace.enter('route-check');
        if ((await browser.call('tab.state', {tab: this.account})).route !== 'marriott.home') return {status: 'context-changed'};
        trace.enter('identity-1');
        const first = await this.identity(browser, document, salt);
        if (first.kind === 'unavailable' || first.kind === 'context-changed') return {status: first.kind};
        // The sign-in tab is opened (or reused) only when userDetails does not confirm.
        // Its own bounded window from now, within the operation: never the spent home cutoff.
        const page1 = first.kind === 'nonconfirming' ? await this.loginSample(browser, Math.min(op.deadline, Date.now() + this.timing.settleMs)) : null;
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
        const page2 = page1 ? await this.loginSample(browser, 0, page1) : null;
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
    async settle(op: LocalHotelOperation): Promise<void> {
        this.trace.enter('cleanup');
        await this.stopObserver(new MarriottBrowser(op, this.timing));
        this.credential = undefined;
        for (const tab of [this.account, this.human]) if (tab) await this.trace.watch('tab.close', op.call('tab.close', {tab}));
        this.account = undefined; this.accountDocument = undefined; this.human = undefined;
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
            state = previous ? await browser.call('tab.state', {tab: this.human}) : await browser.ready(this.human, until, undefined, 'complete');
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
        try { observation = await browser.call('fetch.read', {document, endpoint, input: {}, salt}); this.delivered.push(observation.result); }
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
    /** Up to `settleMs` (12 s) of read-only observation of the sign-in tab after the click:
     * it settles on a departure, a notice, or a quiet interval after an account-auth answer.
     * Nothing here fills, clicks or fetches; the observer is stopped at the end. */
    private async settleSubmission(op: LocalHotelOperation): Promise<void> {
        const credential = this.credential, trace = this.submission ??= {receipt: 'missing'};
        const browser = new MarriottBrowser(op, this.timing), started = Date.now();
        const settled = (outcome: NonNullable<MarriottSubmissionTrace['settlement']>['outcome'], route: string, facts: Record<string, string>, observer: Record<string, string>) => {
            trace.settlement = {outcome, seconds: Math.round((Date.now() - started) / 1000), route, facts, observer};
        };
        if (!credential) return;
        if (trace.receipt !== 'missing' && trace.receipt.mechanical === 'not-submitted') {
            await this.stopObserver(browser);
            return settled('not-submitted', 'marriott.login', {}, {});
        }
        const end = Math.min(op.deadline, started + this.timing.settleMs), grace = Math.min(3000, this.timing.settleMs / 4);
        let outcome: NonNullable<MarriottSubmissionTrace['settlement']>['outcome'] = 'quiet', route = 'marriott.login', observer: Record<string, string> = {}, answered: number | undefined, last = '';
        while (Date.now() < end) {
            const state = await this.tabState(browser, credential.tab);
            if (!state || state.route !== 'marriott.login' || state.document?.id !== credential.document.id) { outcome = 'departed'; route = state?.route ?? 'none'; break; }
            const notice = await this.probe(browser, credential.document, ['marriott.login-shape.notice-class']);
            if (!notice) { outcome = 'departed'; route = 'none'; break; }
            if (notice['notice-class'] !== 'none') { outcome = 'notice'; break; }
            observer = await this.readObserver(browser) ?? observer;
            // An answer settles only after a quiet grace with nothing outstanding: the observer's
            // aggregate `pending` (every captured request, not each class's last one) must read `no`
            // throughout, and any new traffic restarts the grace. Otherwise the 12 s bound applies.
            // In D3 prefix mode an earlier answer may be a preparation request before the login itself.
            const classes = ['other-auth', 'unknown'], signature = observerKeys.map(key => observer[key] ?? '').join('|');
            if (observer.pending !== 'no' || !classes.some(c => (observer[c + '-count'] ?? 'none') !== 'none')) answered = undefined;
            else if (answered === undefined || signature !== last) answered = Date.now();
            last = signature;
            if (answered !== undefined && Date.now() - answered >= grace) { outcome = 'response'; break; }
            await browser.pause(Math.min(this.timing.pollMs, Math.max(1, end - Date.now())));
        }
        let facts: Record<string, string> = {};
        if (outcome !== 'departed') {
            facts = await this.probe(browser, credential.document, responseFacts) ?? {};
            observer = await this.readObserver(browser) ?? observer;
        }
        await this.stopObserver(browser);
        settled(outcome, route, facts, observer);
    }
    private async tabState(browser: MarriottBrowser, tab: TabHandle): Promise<Results<'tab.state'> | null> {
        try { return await browser.call('tab.state', {tab}); }
        catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return null; throw error; }
    }
    /** Closed login-shape/login-event facts by field name; null once the document is gone. */
    private async probe(browser: MarriottBrowser, document: DocumentHandle, ids: readonly ProbeFact[]): Promise<Record<string, string> | null> {
        try {
            const result = await browser.call('document.probe', {document, facts: [...ids]});
            return Object.fromEntries(result.facts.map(item => [item.id.replace(/^marriott\.login-(?:shape|event)\./, ''), String(item.value)]));
        } catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return null; throw error; }
    }
    private async readObserver(browser: MarriottBrowser): Promise<Record<string, string> | null> {
        const observer = this.credential?.observer;
        if (!observer) return null;
        try {
            const result = await browser.call('network.read', {observer});
            const facts = new Map(result.facts.map(item => [item.id, String(item.value)]));
            return Object.fromEntries(observerKeys.flatMap(key => facts.has('login.' + key) ? [[key, facts.get('login.' + key)!]] : []));
        } catch (error) { if (error instanceof ConnectorError && error.code !== 'cancelled') return null; throw error; }
    }
    private async stopObserver(browser: MarriottBrowser): Promise<void> {
        const observer = this.credential?.observer;
        if (!observer) return;
        delete this.credential!.observer;
        try { await browser.call('network.stop', {observer}); } catch (error) { if (!(error instanceof ConnectorError) || error.code === 'cancelled') throw error; }
    }
}
/** One value-free line: closed classes and a whole-second duration only. */
function summarize(trace: MarriottSubmissionTrace): string {
    const receipt = trace.receipt === 'missing' ? 'receipt missing' : `receipt ${trace.receipt.mechanical} at ${trace.receipt.stage ?? 'no stage'}`;
    const s = trace.settlement, o = s?.observer ?? {}, f = s?.facts ?? {};
    const after = !s ? 'no observation' : s.outcome === 'not-submitted' ? 'no click to observe'
        : `after the click ${s.outcome} in ${s.seconds}s (route ${s.route}${f['notice-class'] ? `, notice ${f['notice-class']}` : ''}${f['password-fill'] ? `, password ${f['password-fill']}` : ''}${f.click ? `, click ${f.click}, submit ${f.submit}, submit-default ${f['submit-default']}` : ''})`
            + (o['path-class'] ? `; account-auth ${o['path-class']}, other ${o['other-auth-count']} ${o['other-auth-method']} ${o['other-auth-outcome']} ${o['other-auth-http']} ${o['other-auth-mime']}, unknown ${o['unknown-count']}, userdetails ${o['userdetails-count']}, password ${o.password}, window ${o.window}` : '');
    return `Marriott saved sign-in: ${receipt}; ${after}; next proof ${trace.proof ?? 'none'}.`;
}
