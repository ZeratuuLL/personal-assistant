import type {Handle, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import type {ConsumedReceipt} from '../../connector/receipts.js';
import {HotelRecoveryPolicy, HumanTabUnavailable, type AccountDriver, type AccountObservation, type CredentialRecovery, type InvocationAuth} from '../../connector/recovery.js';
import {currentPage, inPage, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import {MarriottAccountTrace} from './errors.js';
import {MarriottBrowser, marriottTiming, type DocumentHandle, type MarriottTiming, type TabHandle} from './connector-browser.js';

type Observation = Results<'fetch.read'>;
type PrivateResult = Params<'private.release'>['result'];
/** One userDetails read: `positive` is the established authentication predicate
 * (status success, with or without a member number); `nonconfirming`
 * is D1's 401, complete 200/JSON with status other/absent, or 5xx. */
/** `remembered`: a complete 200 JSON userDetails with status other and a string member: the user
 * confirmed live (2026-10-16/18) this is Marriott's remembered-member, signed-out state. */
type Identity = {kind: 'positive'; observation: Observation} | {kind: 'nonconfirming'; status: number; remembered?: true} | {kind: 'unavailable' | 'context-changed'};
type Session = {kind: 'ok'; observation: Observation} | {kind: 'signed-out' | 'unavailable' | 'context-changed' | 'server-error'};
/** One D1 sample of the owned sign-in tab: its document when settled on `marriott.login`
 * with forms=one, passwords=one and notice-class=none; otherwise null. */
type LoginSample = DocumentHandle | null | 'context-changed' | 'failed';
export type MarriottSignedOutReason = 'page-login' | 'identity-401' | 'remembered-member' | 'session';
const fact = (observation: Observation, id: string) => observation.facts.find(value => value.id === id)?.value;
/** A changed context of the owned tab. An origin refusal (`unauthorized-origin`) is not one: it is the
 * connector's authority check failing, never a positive 4c landing fact, so it stays terminal. */
const contextCodes = ['document-changed', 'stale-handle'];
type ObserverHandle = Handle & {kind: 'observer'};
/** A restrictive sign-in notice is a stop, never optional-form absence (the page seam has already
 * set the saved veto): a challenge is the completed human-required outcome, a refusal is terminal. */
const noticeStop = (notice: unknown): HotelError | undefined => notice === 'challenge' ? new HotelError('VERIFICATION_REQUIRED') :
    ['access-denied', 'locked', 'rate-limited'].includes(String(notice)) ? new HotelError('ACCESS_DENIED') : undefined;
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
 * Authenticated only from two consecutive positive reads and a continuous document, whatever members
 * they name (no member is compared or remembered); that never reads the session endpoint. Signed-out needs positive evidence:
 * D1 `page-login` (both nonconfirming reads paired with a stable sign-in form on the
 * owned login tab) or an independently validated 401/session-false answer. A session
 * 5xx is never evidence either way. Every entry point runs inside the caller's page step
 * (contract 4b) or, called directly, as its own; no Marriott-specific settle window remains and
 * nothing waits for Chrome complete. */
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
    /** The current proof is the human phase's in-place progress proof (`manualProof`). */
    private inPlace = false;
    /** The latest submission's trace (diagnostics/tests only). */
    submission?: MarriottSubmissionTrace;
    private summary?: string;
    /** How far the run got; read by the connect path to label a failure. */
    readonly trace = new MarriottAccountTrace();
    constructor(private readonly timing: MarriottTiming = marriottTiming) {}
    private step<T>(op: LocalHotelOperation, kind: PageKind, work: (page: PageGuard) => Promise<T>, output = false): Promise<T> {
        return inPage({kind, provider: 'marriott', operationEnd: op.deadline}, work, output);
    }
    /** After a submission, the post-click settlement runs first; the account proof starts only
     * once it ends, so no userDetails/session request races the site's own login. Both share the
     * post-submit page step. */
    async prove(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        return this.step(op, 'initial-proof', async page => {
            if (this.awaiting) { this.awaiting = false; await this.settleSubmission(op, page); }
            const trace = this.submission && !this.submission.proof ? this.submission : undefined;
            let status: MarriottSubmissionTrace['proof'] = 'error';
            try { const result = await this.classified(op, page, salt); status = result.status; return result; }
            finally { if (trace) { trace.proof = status; this.summary = summarize(trace); } }
        });
    }
    /** The human phase's progress proof: the ordinary proof, which only reads the owned home and
     * sign-in tabs as they stand, without creating either: a missing home tab completes as unknown and
     * a missing sign-in tab gives no page evidence. Nothing is navigated or submitted. */
    async manualProof(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        this.inPlace = true;
        try { return await this.prove(op, salt); }
        finally { this.inPlace = false; }
    }
    /** Whether the owned sign-in tab, observed as it stands, is still on the sign-in route `human.wait`
     * presents. A positively observed unregistered landing is not presentable (4c). */
    async humanPresentable(op: LocalHotelOperation): Promise<boolean> {
        return this.step(op, 'human-preparation', async () => {
            if (!this.human) return false;
            const state = await new MarriottBrowser(op, this.timing).call('tab.state', {tab: this.human, observeUnregistered: true});
            return state.pageDisposition !== 'unregistered' && state.route === 'marriott.login' && !!state.document && (state.ready === 'interactive' || state.ready === 'complete');
        }, true);
    }
    /** `human.wait` confirmed this sign-in tab's disappearance: forget only that handle. */
    humanClosed(tab: Params<'human.wait'>['tab']): void {
        if (this.human?.id === tab.id) this.human = undefined;
    }
    /** One proof that releases every capture it received once it is classified: the
     * classification is the last consumer, and the page step is completed just before that
     * mandatory release. A failed release ends the proof; when the proof itself failed, its own
     * error and step are kept. Releases are not traced; a failed one is noted. */
    private async classified(op: LocalHotelOperation, page: PageGuard, salt: string): Promise<AccountObservation> {
        const delivered: PrivateResult[] = this.delivered = [];
        let result: AccountObservation;
        try { result = await this.proof(op, page, salt); page.complete(); }
        catch (error) {
            // A classified challenge completes the proof (a human-required outcome) before the release.
            // A failed release is still recorded on the step: cleanup failure supersedes the challenge
            // and every other cause, so no layer is selected over unconfirmed settlement (contract 4b).
            if (error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED' && page.state === 'open') { try { page.complete(); } catch { /* the page end governs */ } }
            try { await this.release(op, page, delivered); } catch (failure) { page.cleanupFailed(failure); }
            throw error;
        }
        try { await this.release(op, page, delivered); } catch (error) { page.cleanupFailed(error); throw error; }
        return result;
    }
    /** Every delivered capture gets its release attempt through the step's seam (which records a
     * failure), even after another one failed; the first failure is then reported. */
    private async release(op: LocalHotelOperation, page: PageGuard, results: PrivateResult[]): Promise<void> {
        let failure: {error: unknown} | undefined;
        for (const result of results.splice(0)) {
            try { await page.call(op, 'private.release', {result}); }
            catch (error) { this.trace.call('private.release'); this.trace.failed(error); failure ??= {error}; }
        }
        if (failure) throw failure.error;
    }
    /** The owned sign-in tab's interactive-or-better document on `marriott.login`, or a positively
     * observed unregistered landing (4c). Inconclusive observations keep polling within the page. */
    private async loginReady(browser: MarriottBrowser, tab: TabHandle): Promise<Results<'tab.state'> | 'unregistered'> {
        for (;;) {
            const state = await browser.call('tab.state', {tab, observeUnregistered: true});
            if (state.pageDisposition === 'unregistered') return 'unregistered';
            if (state.document && (state.ready === 'interactive' || state.ready === 'complete') && state.route !== null) return state;
            await browser.pause(this.timing.pollMs);
        }
    }
    /** Credential preparation: the owned sign-in tab shows the fixed fill's single form, unchanged
     * across two reads of one current interactive-or-better document. A reload or re-render between
     * the two reads is ordinary page behaviour: the pair restarts, with no saved veto. The
     * account-auth observer is installed on that document just before it is handed to the
     * submission; its failure is visible, never a no-observer branch. */
    async credentialDocument(op: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<DocumentHandle> {
        return this.step(op, 'credential-preparation', async page => {
            const tab = await openTab() as TabHandle;
            const browser = new MarriottBrowser(op, this.timing);
            let previous: string | undefined;
            // One sample: the sign-in tab's readiness, then the form shape of its login document.
            const sample = async (): Promise<DocumentHandle | undefined> => {
                const state = await this.loginReady(browser, tab);
                const document = state !== 'unregistered' && state.route === 'marriott.login' && state.document ? state.document as DocumentHandle : undefined;
                if (!document) throw new HotelError('SITE_CHANGED', 'marriott-account-login-form-unavailable');
                const facts = await this.probe(browser, document, readinessFacts);
                const stop = noticeStop(facts?.['notice-class']);
                if (stop) { if (stop.code === 'VERIFICATION_REQUIRED') page.complete(); throw stop; }
                const ready = !!facts && facts.forms === 'one' && facts.passwords === 'one' && facts['notice-class'] === 'none' && ['ready', 'submit-disabled'].includes(facts.reason!);
                if (ready) page.usable();
                if (ready && previous === document.id) {
                    const observer = (await browser.call('network.observe', {document, endpoint: 'marriott.login-observer', durationMs: 30000})).observer as ObserverHandle;
                    this.credential = {tab, document, observer};
                    return document;
                }
                previous = ready ? document.id : undefined;
                await browser.pause(this.timing.pollMs);
                return undefined;
            };
            for (;;) {
                const document = await sample();
                if (document) return document;
            }
        }, true);
    }
    /** The signed receipt of the submission into `credentialDocument`. */
    receipt(value: ConsumedReceipt | undefined): void { this.submission = {receipt: value ?? 'missing'}; }
    /** After a submission the site may navigate or replace documents (observed live: a successful
     * sign-in): the post-submit proof reads the account tab's current document fresh from `tab.state`,
     * never a document pinned before the submission. */
    submitted(): void { this.trace.enter('credential-submitted'); this.awaiting = true; this.accountDocument = undefined; }
    /** The finished submission trace, once (connector-run reports it). */
    takeSubmissionSummary(): string | undefined { const value = this.summary; this.summary = undefined; return value; }
    private async proof(op: LocalHotelOperation, page: PageGuard, salt: string): Promise<AccountObservation> {
        this.reason = undefined;
        const trace = this.trace;
        trace.beginProof();
        const browser = new MarriottBrowser(op, this.timing, trace.observer()), until = page.end;
        // The home page is only read: a connector-proven interactive document suffices, and a
        // document an earlier proof read may continue through its exact-document probe.
        const home = {read: 'marriott.home' as const, ...(this.accountDocument ? {verified: this.accountDocument} : {})};
        let document: DocumentHandle;
        // In place: no home tab to read without creating one is a completed unknown.
        if (this.inPlace && !this.account) return {status: 'unavailable'};
        if (this.account) {
            trace.enter('home-ready');
            const state = await browser.ready(this.account, until, undefined, home);
            document = state.document!;
        } else {
            trace.enter('home-create');
            const created = await browser.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()});
            this.account = created.tab;
            trace.enter('home-ready');
            // A home document the connector already confirmed at creation belongs to this read
            // phase: the wait may continue it by exact-document probe (still two samples).
            const confirmed = created.document && created.route === 'marriott.home' && (created.ready === 'interactive' || created.ready === 'complete') ? created.document as DocumentHandle : undefined;
            document = (await browser.ready(created.tab, until, undefined, confirmed ? {...home, verified: confirmed} : home)).document!;
        }
        this.accountDocument = document;
        trace.enter('route-check');
        if ((await browser.call('tab.state', {tab: this.account})).route !== 'marriott.home') return {status: 'context-changed'};
        // Identity 1, optional form 1, the full 3 s gap, identity 2, optional form 2, then any
        // required session evidence, then final continuity, in that order.
        trace.enter('identity-1');
        const first = await this.identity(browser, document, salt);
        if (first.kind === 'unavailable' || first.kind === 'context-changed') return {status: first.kind};
        page.usable();
        // The sign-in tab is opened (or reused) only when userDetails does not confirm. A definite
        // non-form landing is positive absence; a failed or timed-out form read is not (veto).
        const page1 = first.kind === 'nonconfirming' ? await this.loginSample(browser, page) : null;
        if (page1 === 'context-changed') return {status: 'context-changed'};
        trace.enter('gap');
        await browser.hold(this.timing.accountGapMs);
        trace.enter('identity-2');
        let second = await this.identity(browser, document, salt);
        if (second.kind === 'unavailable' || second.kind === 'context-changed') return {status: second.kind};
        // Live 2026-10-21: remembered-member state can become signed in without human input.
        // A first positive at identity-2 needs one confirming read across the same full gap;
        // a mixed pair alone still proves neither authenticated nor signed-out.
        if (first.kind === 'nonconfirming' && second.kind === 'positive') {
            trace.enter('gap');
            await browser.hold(this.timing.accountGapMs);
            trace.enter('identity-2'); // The confirming identity phase, including this third read.
            second = await this.identity(browser, document, salt);
            if (second.kind === 'unavailable' || second.kind === 'context-changed') return {status: second.kind};
            if (second.kind !== 'positive') return {status: 'unavailable'};
        }
        if (first.kind === 'positive' || second.kind === 'positive') {
            if (second.kind !== 'positive') return {status: 'unavailable'};
            trace.enter('document-same');
            if (!await this.same(browser, document)) return {status: 'context-changed'};
            return {status: 'authenticated', owner: op.reference.owner, capturedAt: second.observation.capturedAt};
        }
        // Mixed identity samples defeat every signed-out predicate.
        if (second.kind !== 'nonconfirming') return {status: 'unavailable'};
        if (page1 && page1 !== 'failed') trace.enter('login-shape-2');
        const page2 = page1 && page1 !== 'failed' ? await this.loginSample(browser, page, page1) : null;
        if (page2 === 'context-changed') return {status: 'context-changed'};
        let reason: MarriottSignedOutReason | undefined;
        if (page1 && page1 !== 'failed' && page2 && page2 !== 'failed') reason = 'page-login';
        // Without page evidence, only independently validated answers sign out.
        else if (first.kind === 'nonconfirming' && first.status === 401 && second.status === 401) reason = 'identity-401';
        // Both reads in the remembered-member state (user-confirmed live): signed out, saved-eligible.
        else if (first.kind === 'nonconfirming' && first.remembered && second.remembered) reason = 'remembered-member';
        else {
            trace.enter('session-read');
            const session = await this.session(browser, document, salt);
            if (session.kind === 'signed-out' || session.kind === 'ok' && fact(session.observation, 'session.authenticated') === 'false') reason = 'session';
            else return {status: session.kind === 'context-changed' ? 'context-changed' : 'unavailable'};
        }
        trace.enter('document-same');
        if (!await this.same(browser, document)) { page.restrict('context-changed'); return {status: 'context-changed'}; }
        return this.signedOut(reason);
    }
    async humanTab(op: LocalHotelOperation): Promise<Params<'human.wait'>['tab']> {
        return this.step(op, 'human-preparation', async () => {
            const browser = new MarriottBrowser(op, this.timing);
            if (!this.human) {
                this.trace.enter('human-create');
                const created = await this.trace.watch('tab.create', browser.call('tab.create', {route: 'marriott.login', href: 'https://www.marriott.com/sign-in.mi', intentId: randomHex()}));
                this.human = created.tab as TabHandle;
            }
            // human.wait presents only the login route without a pending navigation. A positively
            // observed unregistered landing is not presentable (4c): the typed branch below.
            this.trace.enter('human-ready');
            const state = await this.loginReady(browser, this.human);
            if (state === 'unregistered') throw new HumanTabUnavailable();
            this.humanWaiting();
            return this.human;
        }, true);
    }
    humanWaiting(): void { this.trace.enter('human-wait'); this.trace.call('human.wait'); }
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
    /** D1: the owned sign-in tab on `marriott.login` with one form, one password and no notice.
     * The second sample must show the same document as the first. A positively observed non-form
     * landing (another route or an unregistered page) is `null`; a failed or timed-out read is
     * `failed` and sets the saved veto: it is never positive absence. A second sample that finds the
     * sign-in page reloaded, re-rendered or elsewhere is no page evidence (`null`), never a veto: the
     * proof then needs the independent identity or session evidence. */
    private async loginSample(browser: MarriottBrowser, page: PageGuard, previous?: DocumentHandle): Promise<LoginSample> {
        let state: Results<'tab.state'> | 'unregistered';
        // In place: a sign-in tab is never created, so none gives no page evidence.
        if (this.inPlace && !this.human) return null;
        try {
            if (!this.human) {
                this.trace.enter('login-create');
                const created = await browser.call('tab.create', {route: 'marriott.login', href: 'https://www.marriott.com/sign-in.mi', intentId: randomHex()});
                this.human = created.tab;
            }
            if (!previous) this.trace.enter('login-ready');
            state = previous ? await browser.call('tab.state', {tab: this.human, observeUnregistered: true}) : await this.loginReady(browser, this.human);
        } catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            // Losing the owned sign-in tab (or its context) is a changed context, never an escape.
            if (contextCodes.includes(error.code)) { if (error.code === 'stale-handle') this.human = undefined; page.restrict('context-changed'); return 'context-changed'; }
            if (error.code === 'timeout') { page.restrict('read-timeout'); return 'failed'; }
            throw error;
        }
        // A positive non-form landing, or a different sign-in document on the second sample, is no page evidence.
        if (state === 'unregistered' || state.pageDisposition === 'unregistered' || state.route !== 'marriott.login' || !state.document) return null;
        if (previous && state.document.id !== previous.id) return null;
        let facts;
        this.trace.enter(previous ? 'login-shape-2' : 'login-shape-1');
        try { facts = (await browser.call('document.probe', {document: state.document, facts: ['marriott.login-shape.forms', 'marriott.login-shape.passwords', 'marriott.login-shape.notice-class']})).facts; }
        catch (error) {
            if (!(error instanceof ConnectorError)) throw error;
            if (contextCodes.includes(error.code)) { if (previous) return null; page.restrict('context-changed'); return 'failed'; }
            if (error.code === 'timeout') { page.restrict('read-timeout'); return 'failed'; }
            throw error;
        }
        const value = (id: string) => facts.find(item => item.id === id)?.value;
        // Restrictive notices are classified before form absence or independent negative evidence.
        const stop = noticeStop(value('marriott.login-shape.notice-class'));
        if (stop) throw stop;
        const form = value('marriott.login-shape.forms') === 'one' && value('marriott.login-shape.passwords') === 'one' && value('marriott.login-shape.notice-class') === 'none';
        return form ? state.document as DocumentHandle : null;
    }
    /** userDetails. A numeric member (any status) is unavailable: never coerced. A complete 200 JSON
     * status success is authenticated whether or not a member number is present (live round 4,
     * 2026-10-18: success with an empty member on a signed-in session). The member value and the
     * observation's digest are never used. */
    private async identity(browser: MarriottBrowser, document: DocumentHandle, salt: string): Promise<Identity> {
        const read = await this.fetch(browser, document, 'marriott.identity', salt);
        if (!('observation' in read)) return read;
        const {observation, status} = read;
        // An observed numeric member stops the proof before any other evidence counts,
        // whatever the status: its representation is unresolved (no coercion, no anonymity).
        if (fact(observation, 'identity.member-class') === 'number') return {kind: 'unavailable'};
        if (status === 401 || status >= 500 && status < 600) return {kind: 'nonconfirming', status};
        if (status !== 200 || fact(observation, 'response.json') !== 'true' || !observation.complete) return {kind: 'unavailable'};
        if (fact(observation, 'identity.status') === 'other' && fact(observation, 'identity.member-class') === 'string') return {kind: 'nonconfirming', status, remembered: true};
        if (fact(observation, 'identity.status') !== 'success') return {kind: 'nonconfirming', status};
        return {kind: 'positive', observation};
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
            // A network failure or an origin authority refusal of a required read keeps its terminal
            // meaning (contract 4b): never a completed unknown or context change.
            if (error.code === 'network-error') throw new HotelError('NETWORK_ERROR');
            if (error.code === 'unauthorized-origin') throw new HotelError('SITE_CHANGED');
            if (['oversized', 'redirect-refused', 'internal-error', 'incomplete'].includes(error.code)) return {kind: 'unavailable'};
            throw error;
        }
        const status = fact(observation, 'http.status');
        this.trace.fetched(status, fact(observation, 'identity.status'), fact(observation, 'identity.member-class'));
        if (status === 403 || status === 429) throw new HotelError('ACCESS_DENIED');
        if (typeof status !== 'number') return {kind: 'unavailable'};
        return {observation, status};
    }
    /** Read-only observation of the sign-in tab after the click, inside the post-submit page step.
     * Only an actual notice, a positive departure (4c: an unregistered landing or another registered
     * route; never a refusal caused by pending navigation) or an observed account-auth response
     * followed by the full 3,000 ms no-pending/no-new-traffic grace permits the fresh proof. Quiet
     * expiry is the page timeout. Observer read/stop failures are not ignored; the observer is
     * stopped on every path. Nothing here fills, clicks or fetches.
     * Observed live (2026-10-18, Marriott): after the click the sign-in document is replaced (the
     * site navigates). That is a departure, never an error: the tab showing another document, or a
     * read of the old document or its observer refused as `document-changed`/`stale-handle`, ends the
     * settlement as departed, and the observer, gone with its document, is dropped without a stop
     * call on that document (its tab is closed in `settle`). Live 2026-10-20: the old document's
     * notice probe may instead refuse `unauthorized-origin` after the navigation commits between
     * `tab.state` and the probe. That is a navigation sample only here: re-read `tab.state` until it
     * positively shows the landing, then let the fresh proof decide. */
    private async settleSubmission(op: LocalHotelOperation, page: PageGuard): Promise<void> {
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
        const grace = 3000;
        let outcome: 'departed' | 'notice' | 'response' | undefined, route = 'marriott.login', observer: Record<string, string> = {}, answered: number | undefined, last = '';
        let facts: Record<string, string> = {};
        // The submitted document is positively gone: the tab shows another one, or the old one refused a read.
        let gone = false;
        const read = async () => { const value = await this.readObserver(browser); if (value === 'gone') { gone = true; return null; } return value; };
        try {
            while (!outcome) {
                const state = await this.tabState(browser, credential.tab);
                if (!state || state.pageDisposition === 'unregistered' || state.document && state.document.id !== credential.document.id) {
                    gone = true; outcome = 'departed'; route = !state ? 'changed' : state.pageDisposition === 'unregistered' ? 'unregistered' : state.route ?? 'changed'; break;
                }
                if (state.route !== null && state.route !== 'marriott.login' && state.document) { outcome = 'departed'; route = state.route; break; }
                const current = state.route === 'marriott.login' && state.document?.id === credential.document.id;
                const notice = current ? await this.probe(browser, credential.document, ['marriott.login-shape.notice-class'], true) : null;
                if (notice && notice['notice-class'] !== 'none') { outcome = 'notice'; break; }
                // The probe raced a navigation. Its old-document observer is gone too, but the
                // refusal is not itself a landing fact: poll tab.state again for positive departure.
                if (current && !notice) { gone = true; delete credential.observer; await browser.pause(this.timing.pollMs); continue; }
                if (gone) { await browser.pause(this.timing.pollMs); continue; }
                observer = await read() ?? observer;
                if (gone) { outcome = 'departed'; route = 'changed'; break; }
                // An answer settles only after the full quiet grace with nothing outstanding: the
                // observer's aggregate `pending` (every captured request, not each class's last one)
                // must read `no` throughout, and any new traffic restarts the grace.
                // In D3 prefix mode an earlier answer may be a preparation request before the login itself.
                const classes = ['other-auth', 'unknown'], signature = observerKeys.map(key => observer[key] ?? '').join('|');
                if (observer.pending !== 'no' || !classes.some(c => (observer[c + '-count'] ?? 'none') !== 'none')) answered = undefined;
                else if (answered === undefined || signature !== last) answered = Date.now();
                last = signature;
                if (answered !== undefined && Date.now() - answered >= grace) { outcome = 'response'; break; }
                await browser.pause(this.timing.pollMs);
            }
            if (outcome !== 'departed') {
                facts = await this.probe(browser, credential.document, responseFacts) ?? {};
                observer = await read() ?? observer;
            }
        } finally { if (gone) delete credential.observer; else await this.stopObserver(browser); }
        settled(outcome, route, facts, observer);
    }
    private async tabState(browser: MarriottBrowser, tab: TabHandle): Promise<Results<'tab.state'> | null> {
        try { return await browser.call('tab.state', {tab, observeUnregistered: true}); }
        catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return null; throw error; }
    }
    /** Closed login-shape/login-event facts by field name; null once the document is gone. */
    private async probe(browser: MarriottBrowser, document: DocumentHandle, ids: readonly ProbeFact[], navigationProbe = false): Promise<Record<string, string> | null> {
        try {
            const result = await browser.call('document.probe', {document, facts: [...ids]}, {navigationProbe});
            return Object.fromEntries(result.facts.map(item => [item.id.replace(/^marriott\.login-(?:shape|event)\./, ''), String(item.value)]));
        } catch (error) {
            if (error instanceof ConnectorError && (contextCodes.includes(error.code) || navigationProbe && error.code === 'unauthorized-origin')) return null;
            throw error;
        }
    }
    /** The observer's closed facts. A read failure is visible (it ends the step), never a quiet branch;
     * only its document being gone (`gone`) is the observed departure. */
    private async readObserver(browser: MarriottBrowser): Promise<Record<string, string> | null | 'gone'> {
        const observer = this.credential?.observer;
        if (!observer) return null;
        let result: Results<'network.read'>;
        try { result = await browser.call('network.read', {observer}); }
        catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return 'gone'; throw error; }
        const facts = new Map(result.facts.map(item => [item.id, String(item.value)]));
        return Object.fromEntries(observerKeys.flatMap(key => facts.has('login.' + key) ? [[key, facts.get('login.' + key)!]] : []));
    }
    /** Mandatory cleanup: a stop failure is visible as a cleanup failure. */
    private async stopObserver(browser: MarriottBrowser): Promise<void> {
        const observer = this.credential?.observer;
        if (!observer) return;
        delete this.credential!.observer;
        try { await browser.call('network.stop', {observer}); }
        catch (error) { currentPage()?.cleanupFailed(error); throw error; }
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

/** The policy run with no page work (tests): the session proof and any sign-in are the policy's;
 * this supplies the Marriott driver only. */
export async function verifyMarriottAccount(operation: LocalHotelOperation, options: {timing?: MarriottTiming; driver?: MarriottAccountDriver; credentials?: CredentialRecovery; invocation?: InvocationAuth} = {}): Promise<void> {
    const driver = options.driver ?? new MarriottAccountDriver(options.timing ?? marriottTiming);
    await new HotelRecoveryPolicy(operation, driver, options.credentials, options.invocation).run(async () => undefined);
}
