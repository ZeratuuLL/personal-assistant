import type {Handle, Params, Results} from '../../connector/compat/legacy-contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {PreparedCredential} from '../../connector/credential-entry.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import type {ConsumedReceipt} from '../../connector/receipts.js';
import {HotelRecoveryPolicy, HumanTabUnavailable, type AccountDriver, type AccountObservation, type CredentialRecovery, type InvocationAuth} from '../../connector/recovery.js';
import {currentPage, delay, inPage, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {recordSignInPage, type SignInPageAt} from '../../connector/sign-in-page.js';
import {requirePreparedPost, requireSafeSubmit} from '../../connector/submit-guard.js';
import {HotelError} from '../../errors.js';
import type {SubmitMethod} from '../../../../flight-harness/src/account/submit-guard.js';
import {MarriottAccountTrace} from './errors.js';
import {MarriottBrowser, actionId, marriottTiming, type DocumentHandle, type MarriottTiming, type TabHandle} from './connector-browser.js';
import {marriottOperation} from './primitive-operation.js';
import {PrimitiveError, type PrimitiveGrant} from '../../../../browser-extension/src/primitives/client.js';
import type {CommandParams} from '../../../../browser-extension/src/primitives/wire.js';
import type {HumanProofTrigger, HumanTabEvidence} from '../../connector/primitive-human.js';
import {marriottAccountRead, type AccountCalls} from './account-reads.js';
import {marriottCredentialTargets, readCoveredLoginShape, refusalNotices, savedLoginRefusals} from './page-facts.js';
import {marriottRouteOf, type MarriottRoute} from './site.js';
import {hotelTrace} from '../../connector/trace.js';
import {traceIdentity, traceSettlement} from './sign-in-trace.js';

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
/** A D1 form sample: the sign-in document and its full address when sampled (D1 evidence only). */
type FormSample = {document: DocumentHandle; href: string | undefined};
type LoginSample = FormSample | null | 'context-changed' | 'failed';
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
    /** Recorded once, by the human phase's preparation (`humanTab`), never before or during a proof. */
    landing?: MarriottLanding;
}
/** Where the submitted sign-in tab stood when the human phase began, in fixed labels only (no address,
 * page text or account value). It comes from the readiness read `humanTab` already makes before any
 * navigation, so it costs nothing and exists only after a proof that did not sign in (review, brief
 * 134). `route`: the registered page, or `unregistered` (a positively observed unregistered landing).
 * The notice class comes from the settlement's own read of the submitted document, and only while the
 * tab still shows that document on the sign-in route; otherwise it is `not-read`. No new read is made.
 * Live 2026-12-22 (toolu_01Cng9Y8): a submission departed like the successful ones, but no read after it
 * was ever signed in, and nothing recorded where the tab had gone. */
export interface MarriottLanding {
    route: MarriottRoute | 'unregistered';
    notice: typeof landingNotices[number] | 'not-read';
    challenge: 'yes' | 'no' | 'unknown' | 'not-read';
}
/** The sign-in page's notice classes (page-facts.ts `noticeClass`), `unknown` for a partial read; any
 * other value is recorded as `unknown`. */
const landingNotices = ['none', 'access-denied', 'challenge', 'locked', 'rate-limited', 'credential-rejected', 'cannot-sign-in', 'validation', 'other-alert', 'unknown'] as const;
/** The landing record from the route and, on the sign-in route only, the settlement's notice class of
 * the same document (`undefined`: not read). */
export function marriottLanding(route: MarriottLanding['route'], noticeClass?: string): MarriottLanding {
    if (route !== 'marriott.login' || noticeClass === undefined) return {route, notice: 'not-read', challenge: 'not-read'};
    const notice = (landingNotices as readonly string[]).includes(noticeClass) ? noticeClass as MarriottLanding['notice'] : 'unknown';
    return {route, notice, challenge: notice === 'challenge' ? 'yes' : notice === 'unknown' ? 'unknown' : 'no'};
}
const marriottSignInHref = 'https://www.marriott.com/sign-in.mi';
/** Whether `humanTab` first navigates the owned sign-in tab to the sign-in page: only in the human
 * phase's preparation step (not in credential preparation, which reuses `humanTab`), and only when the
 * tab stands ready on another registered route. Live 2026-12-22 (toolu_01Cng9Y8): after a saved
 * submission that did not sign in, the tab stood on another registered Marriott page and was shown to
 * the person as it stood, with no sign-in form. */
export function signInNavigation(kind: PageKind, state: Results<'tab.state'> | 'unregistered'): boolean {
    return kind === 'human-preparation' && state !== 'unregistered' && state.route !== null && state.route !== 'marriott.login';
}
/** The landing record as one trace cause, `<route>.<notice>` (fixed labels, a trace slug of at most 64). */
export const landingCause = (landing: MarriottLanding): string => `${landing.route}.${landing.notice}`;
/** The landing line, reported after the human phase's preparation proof (value-free). */
export const landingLine = (landing: MarriottLanding): string =>
    `Marriott saved sign-in: when the human phase began, the sign-in tab stood on ${landing.route} (notice ${landing.notice}, challenge ${landing.challenge}).`;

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
    private credential?: {tab: TabHandle; document: DocumentHandle; method: SubmitMethod; observer?: ObserverHandle};
    private awaiting = false;
    private refused = false;
    /** When a saved credential was submitted (trace only), until the account tabs are settled. */
    private submittedAt?: number;
    /** The private results the current proof received; released when it is classified. */
    private delivered: PrivateResult[] = [];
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
            try { await page.call(marriottOperation(op), 'private.release', {result}); }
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
     * the two reads is ordinary page behaviour: the pair restarts, with no saved veto. The saved
     * credential's targets are then named there and their form checked (submit-guard.ts), before the
     * observer's fixed time starts. The account-auth observer is installed on that document just before it is handed to the
     * submission; its failure is visible, never a no-observer branch. */
    async credentialDocument(op: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<CommandParams['credential.prepare']> {
        return this.step(op, 'credential-preparation', async page => {
            const tab = await openTab() as TabHandle;
            const browser = new MarriottBrowser(op, this.timing);
            let previous: string | undefined;
            // One sample: the sign-in tab's readiness, then the form shape of its login document.
            const sample = async (): Promise<CommandParams['credential.prepare'] | undefined> => {
                const state = await this.loginReady(browser, tab);
                const document = state !== 'unregistered' && state.route === 'marriott.login' && state.document ? state.document as DocumentHandle : undefined;
                if (!document) throw new HotelError('SITE_CHANGED', 'marriott-account-login-form-unavailable');
                const facts = await this.probe(browser, document, readinessFacts);
                const stop = noticeStop(facts?.['notice-class']);
                if (stop) { if (stop.code === 'VERIFICATION_REQUIRED') page.complete(); throw stop; }
                const ready = !!facts && facts.forms === 'one' && facts.passwords === 'one' && facts['notice-class'] === 'none' && ['ready', 'submit-disabled'].includes(facts.reason!);
                if (ready) page.usable();
                if (ready && previous === document.id) {
                    const grant = op.primitive!, params = await marriottCredentialTargets(read => grant.call('dom.read', read), document.id);
                    if (!params) throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'marriott-account-form');
                    const method = await requireSafeSubmit(op, {document: document.id, grant}, params.targets, op.signal);
                    const observer = (await browser.call('network.observe', {document, endpoint: 'marriott.login-observer', durationMs: 30000})).observer as ObserverHandle;
                    this.credential = {tab, document, method, observer};
                    return params;
                }
                previous = ready ? document.id : undefined;
                await browser.pause(this.timing.pollMs);
                return undefined;
            };
            for (;;) {
                const params = await sample();
                if (params) return params;
            }
        }, true);
    }
    /** The saved credential's targets prepared, on the document `credentialDocument` proved. */
    async prepareCredential(op: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<PreparedCredential> {
        const params = await this.credentialDocument(op, openTab);
        const prepared = await op.primitive!.call('credential.prepare', params);
        requirePreparedPost('marriott', this.credential!.method, prepared);
        return {document: params.document, targets: prepared.targets, facts: prepared.facts, factsDigest: prepared.factsDigest};
    }
    /** The signed receipt of the submission into `credentialDocument`. */
    receipt(value: ConsumedReceipt | undefined): void { this.submission = {receipt: value ?? 'missing'}; }
    /** After a submission the site may navigate or replace documents (observed live: a successful
     * sign-in): the post-submit proof reads the account tab's current document fresh from `tab.state`,
     * never a document pinned before the submission. */
    submitted(): void { this.trace.enter('credential-submitted'); this.awaiting = true; this.accountDocument = undefined;
        const receipt = this.submission?.receipt;
        this.submittedAt = receipt && receipt !== 'missing' && receipt.mechanical === 'not-submitted' ? undefined : Date.now();
    }
    savedLoginRefused(): boolean { return this.refused; }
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
        // Live 2026-12-24: a session that had just expired answered this first read with a redirect, and
        // a fresh proof about 7 s later read the same session normally (signed out). It is marked like
        // identity 2 below.
        const first = await this.identity(browser, document, salt, true);
        // That unknown keeps the saved layer open only on the home document this sample read.
        if (page.sessionEnded && !await this.sameHome(browser, document)) return {status: 'context-changed'};
        if (first.kind === 'unavailable' || first.kind === 'context-changed') return {status: first.kind};
        page.usable();
        // The sign-in tab is opened (or reused) only when userDetails does not confirm. A definite
        // non-form landing is positive absence; a failed or timed-out form read is not (veto).
        const page1 = first.kind === 'nonconfirming' ? await this.loginSample(browser, page) : null;
        if (page1 === 'context-changed') return {status: 'context-changed'};
        trace.enter('gap');
        await browser.hold(this.timing.accountGapMs);
        trace.enter('identity-2');
        // Live 2026-12-22: a session that ended after the positive first sample answered this read with a
        // redirect. Only identity 1 and this read after a positive first are marked for it, never the
        // confirming or the session read.
        let second = await this.identity(browser, document, salt, first.kind === 'positive');
        // That unknown keeps the saved layer open only on the home document both samples read.
        if (page.sessionEnded && !await this.sameHome(browser, document)) return {status: 'context-changed'};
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
    /** The owned sign-in tab, ready for the person or for credential preparation (whose own step reuses
     * it through this seam). A positively observed unregistered landing is not presentable (4c): the
     * typed branch below. Only in the human phase's own preparation step, a tab standing on another
     * registered Marriott route is navigated once to the sign-in page first (`signInNavigation`); the
     * proof that follows in that same step then decides, so a session that turns out signed in
     * continues the run without a wait. Nothing here fills, clicks or submits. */
    async humanTab(op: LocalHotelOperation): Promise<Params<'human.wait'>['tab']> {
        return this.step(op, 'human-preparation', async page => {
            const browser = new MarriottBrowser(op, this.timing);
            if (!this.human) {
                this.trace.enter('human-create');
                const created = await this.trace.watch('tab.create', browser.call('tab.create', {route: 'marriott.login', href: marriottSignInHref, intentId: randomHex()}));
                this.human = created.tab as TabHandle;
            }
            this.trace.enter('human-ready');
            let state = await this.loginReady(browser, this.human);
            if (page.kind === 'human-preparation') this.landed(state);
            if (signInNavigation(page.kind, state)) {
                this.trace.enter('human-navigate');
                await this.trace.watch('tab.navigate', browser.call('tab.navigate', {tab: this.human, route: 'marriott.login', href: marriottSignInHref, actionId: actionId()}));
                state = await this.loginReady(browser, this.human);
            }
            if (state === 'unregistered') throw new HumanTabUnavailable();
            this.humanWaiting();
            return this.human;
        }, true);
    }
    /** The landing record (`MarriottLanding`) of a saved submission, once, from the human phase's first
     * readiness read of the same owned sign-in tab: `credentialDocument` takes its tab from `humanTab`,
     * so `credential.tab` is `this.human`. No read, wait or failure is added. */
    private landed(state: Results<'tab.state'> | 'unregistered'): void {
        const trace = this.submission;
        if (!trace?.settlement || trace.landing) return;
        const same = state !== 'unregistered' && state.route === 'marriott.login' && !!state.document && state.document.id === this.credential?.document.id;
        const landing = trace.landing = marriottLanding(state === 'unregistered' ? 'unregistered' : state.route as MarriottRoute, same ? trace.settlement.facts['notice-class'] : undefined);
        hotelTrace({source: 'marriott', stage: 'sign-in', step: 'saved.landing', phase: 'point', cause: landingCause(landing)});
        this.summary = landingLine(landing);
    }
    /** The sign-in tab when there is one, else the home page the account proof reads. */
    signInPage(op: LocalHotelOperation): SignInPageAt | undefined {
        const tab = this.human ?? this.account;
        if (!tab || !op.primitive) return undefined;
        const document = !this.human ? this.accountDocument : this.credential?.tab.id === tab.id ? this.credential.document : undefined;
        return {grant: op.primitive, tab: tab.id, document: document?.id, httpStatus: marriottOperation(op).signInStatus};
    }
    humanWaiting(): void { this.trace.enter('human-wait'); this.trace.call('human.wait'); }
    async settle(op: LocalHotelOperation): Promise<void> {
        this.trace.enter('cleanup');
        await this.stopObserver(new MarriottBrowser(op, this.timing));
        this.credential = undefined; this.submittedAt = undefined; marriottOperation(op).signInStatus = undefined;
        for (const tab of [this.account, this.human]) if (tab) await this.trace.watch('tab.close', marriottOperation(op).call('tab.close', {tab}));
        this.account = undefined; this.accountDocument = undefined; this.human = undefined;
        this.trace.enter('post-proof');
    }
    private signedOut(reason: MarriottSignedOutReason): AccountObservation {
        this.reason = reason;
        return {status: 'signed-out'};
    }
    /** The last proof was signed out on two remembered-member reads (`AccountDriver.rememberedSignedOut`). */
    rememberedSignedOut(): boolean { return this.reason === 'remembered-member'; }
    private async same(browser: MarriottBrowser, document: DocumentHandle): Promise<boolean> {
        try { await browser.call('document.probe', {document, facts: ['document.same']}); return true; }
        catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return false; throw error; }
    }
    /** Whether the owned account tab still shows this exact home document, interactive or better.
     * No browser-primitives command reads the address and the document together: a page
     * that moves in place between them, before its address event retires the handle, still binds the
     * same document (review, brief 129). The tab is therefore read again after the first document read:
     * a move to another route shows there. */
    private async sameHome(browser: MarriottBrowser, document: DocumentHandle): Promise<boolean> {
        const home = (state: Results<'tab.state'>) => state.route === 'marriott.home' && state.document?.id === document.id && (state.ready === 'interactive' || state.ready === 'complete');
        try {
            const first = await browser.call('tab.state', {tab: this.account!}), again = await browser.call('tab.state', {tab: this.account!});
            return home(first) && home(again);
        } catch (error) { if (error instanceof ConnectorError && contextCodes.includes(error.code)) return false; throw error; }
    }
    /** D1: the owned sign-in tab on `marriott.login` with one form, one password and no notice.
     * The second sample must show the same document as the first. A positively observed non-form
     * landing (another route or an unregistered page) is `null`; a failed or timed-out read is
     * `failed` and sets the saved veto: it is never positive absence. A second sample that finds the
     * sign-in page reloaded, re-rendered or elsewhere is no page evidence (`null`), never a veto: the
     * proof then needs the independent identity or session evidence. The same holds when the sign-in
     * document's full address changed between the samples (on the primitives build a same-document
     * address change keeps its document). */
    private async loginSample(browser: MarriottBrowser, page: PageGuard, previous?: FormSample): Promise<LoginSample> {
        let state: Results<'tab.state'> | 'unregistered';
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
        if (previous && (state.document.id !== previous.document.id || state.href !== previous.href)) return null;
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
        // The site can answer the submission on a fresh sign-in page (the settlement read it as departed).
        if (this.submittedAt !== undefined && savedLoginRefusals.includes(value('marriott.login-shape.notice-class'))) this.refused = true;
        // Restrictive notices are classified before form absence or independent negative evidence.
        const stop = noticeStop(value('marriott.login-shape.notice-class'));
        if (stop) throw stop;
        const form = value('marriott.login-shape.forms') === 'one' && value('marriott.login-shape.passwords') === 'one' && value('marriott.login-shape.notice-class') === 'none';
        return form ? {document: state.document as DocumentHandle, href: state.href} : null;
    }
    /** userDetails. A numeric member (any status) is unavailable: never coerced. A complete 200 JSON
     * status success is authenticated whether or not a member number is present (live round 4,
     * 2026-10-18: success with an empty member on a signed-in session). The member value and the
     * observation's digest are never used. `sessionEndProbe` marks the read for the page guard. */
    private async identity(browser: MarriottBrowser, document: DocumentHandle, salt: string, sessionEndProbe = false): Promise<Identity> {
        const read = await this.identityRead(browser, document, salt, sessionEndProbe);
        if (this.submittedAt !== undefined) traceIdentity(read, Date.now() - this.submittedAt);
        return read;
    }
    private async identityRead(browser: MarriottBrowser, document: DocumentHandle, salt: string, sessionEndProbe: boolean): Promise<Identity> {
        const read = await this.fetch(browser, document, 'marriott.identity', salt, sessionEndProbe);
        if (!('observation' in read)) return read;
        const {observation} = read, kind = identityClass(observation.facts, observation.complete);
        return kind.kind === 'positive' ? {kind: 'positive', observation} : kind.kind === 'refused' ? {kind: 'unavailable'} : kind;
    }
    /** Browser-primitives build: one local proof read of the handed-off sign-in tab during the
     * harness's human wait (connector/primitive-human.ts), on the operation's grant, as the tab stands.
     * On the sign-in page its form shape and notice decide (coverage-checked `dom.read`, page-facts.ts):
     * a challenge notice is `challenge`, a refusal notice stops as ACCESS_DENIED, and only the stable
     * sign-in form (D1: one form, one password, no notice) is `sign-in`. Once the tab has left the
     * sign-in page, userDetails is read from its document twice across the account gap (the policy's
     * `request.send`, account-reads.ts); two positive reads on the same document are `signed-in`. All
     * else, including a stale or changed document, is `pending`; a removed tab throws `tab-gone`. It
     * never navigates, creates a tab, clicks or restarts a sign-in, and keeps no state. */
    async humanProof(op: LocalHotelOperation, tab: string, trigger: HumanProofTrigger, salt: string): Promise<HumanTabEvidence> {
        void trigger; void salt; // The tab is read as it stands; the account reads salt their own digests.
        const grant = op.primitive;
        if (!grant) throw new HotelError('UNEXPECTED_RESPONSE', 'marriott-primitive-grant');
        try { return await humanTabEvidence(grant, tab, () => op.check(), this.timing.accountGapMs, () => op.reference.owner); }
        catch (error) { if (error instanceof PrimitiveError && (error.code === 'stale-handle' || error.code === 'document-changed')) return {state: 'pending'}; throw error; }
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
    private async fetch(browser: MarriottBrowser, document: DocumentHandle, endpoint: 'marriott.session' | 'marriott.identity', salt: string, sessionEndProbe = false): Promise<{observation: Observation; status: number} | {kind: 'unavailable' | 'context-changed'}> {
        let observation: Observation;
        this.trace.fetching();
        try { observation = await browser.call('fetch.read', {document, endpoint, input: {}, salt}, {sessionEndProbe}); this.delivered.push(observation.result); }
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
            traceSettlement(trace.settlement);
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
                if (notice && notice['notice-class'] !== 'none') { this.refused ||= savedLoginRefusals.includes(notice['notice-class']); outcome = 'notice'; break; }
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
        // Answered without leaving the sign-in page: what the page says about it.
        if (outcome !== 'departed') void recordSignInPage({source: 'marriott', step: 'after-password', reason: outcome, state: facts['notice-class']}, this.signInPage(op));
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
type Fact = {id: string; value: string | number};
/** One userDetails answer's class, from its closed facts. A refusal (403/429) is ACCESS_DENIED. An
 * observed numeric member stops the proof before any other evidence counts, whatever the status:
 * its representation is unresolved (no coercion, no anonymity). */
function identityClass(facts: readonly Fact[], complete: boolean): {kind: 'positive'} | {kind: 'unavailable'} | {kind: 'refused'} | {kind: 'nonconfirming'; status: number; remembered?: true} {
    const value = (id: string) => facts.find(item => item.id === id)?.value, status = value('http.status');
    if (status === 403 || status === 429) return {kind: 'refused'};
    if (typeof status !== 'number' || value('identity.member-class') === 'number') return {kind: 'unavailable'};
    if (status === 401 || status >= 500 && status < 600) return {kind: 'nonconfirming', status};
    if (status !== 200 || value('response.json') !== 'true' || !complete) return {kind: 'unavailable'};
    if (value('identity.status') === 'other' && value('identity.member-class') === 'string') return {kind: 'nonconfirming', status, remembered: true};
    if (value('identity.status') !== 'success') return {kind: 'nonconfirming', status};
    return {kind: 'positive'};
}
type Owner = Extract<AccountObservation, {status: 'authenticated'}>['owner'];
/** The handed-off tab's evidence (`MarriottAccountDriver.humanProof`). Grant refusals propagate. */
async function humanTabEvidence(grant: PrimitiveGrant, tab: string, check: () => void, gapMs: number, owner: () => Owner): Promise<HumanTabEvidence> {
    const pending = {state: 'pending'} as const;
    /** The tab's current top document on a policy page, settled; null while it loads or is elsewhere. */
    const bound = async (): Promise<{document: string; href: string} | null> => {
        const state = await grant.call('tab.state', {tab});
        if (state.pending || state.page !== 'policy' || state.href === null) return null;
        return {document: (await grant.call('document.bind', {tab})).document, href: state.href};
    };
    const at = await bound();
    if (!at) return pending;
    if (marriottRouteOf(at.href) === 'marriott.login') {
        const shape = await readCoveredLoginShape(read => grant.call('dom.read', read), at.document, at.href), notice = shape['notice-class']!;
        if (notice === 'challenge') return {state: 'challenge'};
        if (refusalNotices.includes(notice)) throw new HotelError('ACCESS_DENIED', 'marriott-human-sign-in');
        return shape.forms === 'one' && shape.passwords === 'one' && notice === 'none' ? {state: 'sign-in'} : pending;
    }
    const calls: AccountCalls = {send: q => grant.call('request.send', q), digest: q => grant.call('network.digest', q), classify: q => grant.call('network.classify', q)};
    const positive = async (): Promise<boolean> => {
        const read = await marriottAccountRead(calls, at.document, 'marriott.identity'), kind = identityClass(read.facts, read.complete).kind;
        if (kind === 'refused') throw new HotelError('ACCESS_DENIED', 'marriott-human-sign-in');
        return kind === 'positive';
    };
    // As the account proof: two positive userDetails reads across the full gap, on one continuous document.
    if (!await positive()) return pending;
    check(); await delay(gapMs); check();
    if ((await bound())?.document !== at.document || !await positive() || (await bound())?.document !== at.document) return pending;
    return {state: 'signed-in', proof: {status: 'authenticated', owner: owner(), capturedAt: Date.now()}};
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
