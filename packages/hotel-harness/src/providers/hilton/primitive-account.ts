import type {Params} from '../../connector/compat/legacy-contract.js';
import type {CredentialFacts} from '../../../../browser-extension/src/primitives/wire.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import {currentPage, inPage, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import type {HumanProofTrigger, HumanTabEvidence} from '../../connector/primitive-human.js';
import type {AccountDriver, AccountObservation} from '../../connector/recovery.js';
import {recordSignInPage, type SignInPageAt} from '../../connector/sign-in-page.js';
import {requirePreparedPost, requireSafeSubmit} from '../../connector/submit-guard.js';
import {HotelError} from '../../errors.js';
import {hiltonHomeURL, hiltonLoginURL} from './addresses.js';
import {classifyLogin, classifyPage, credentialFactsProblem, hiltonCredentialMode, hiltonRouteClass, loginEvidence, loginPath, observeLogin, readLoginForm, samplePage, signInPoint, submitHandlerReady,
    type HiltonRouteClass, type LoginOutcome,
    type HiltonPageState, type LoginTargets, type PageSample} from './recognition.js';
import {loginRefused} from '../../connector/login-refusal.js';
import {text} from './parse.js';
import {hiltonClasses, HiltonTab, primitiveCode, primitiveFailure, type HiltonGrant} from './primitive-page.js';

/** One command's grants: one per hotel operation (a rotated search opens another), all closed at the end. */
export class HiltonPrimitiveSession {
    private readonly grants = new Map<object, Promise<HiltonGrant>>();
    grant(operation: LocalHotelOperation): Promise<HiltonGrant> {
        let grant = this.grants.get(operation);
        if (!grant) {
            grant = operation.primitives().open({classes: hiltonClasses, ttlMs: Math.max(1, Math.min(3_600_000, operation.remaining()))});
            this.grants.set(operation, grant);
        }
        return grant;
    }
    async close(): Promise<void> {
        const grants = [...this.grants.values()];
        this.grants.clear();
        await Promise.allSettled(grants.map(async grant => (await grant).close()));
    }
}

/** A signed-out page must read so, on one document, for this long before it counts (Hilton's header
 * hydrates after the document is interactive; the legacy proof also waited for a stable negative). */
export const signedOutStableMs = 3000;
const sampleMs = 500;
const formGapMs = 750;
/** The site's own sign-in response is observed from just before the saved credential's submission
 * until the post-submit proof (one 20 s page step) has read it. */
const loginObserveMs = 20_000;

/** Samples `tab` until the page decides: signed in, a stable signed out (`stableMs` on one document),
 * a refusal or a challenge. Pending never escapes: the page step's end bounds it. */
export async function settledState(tab: HiltonTab, stableMs = signedOutStableMs, now: () => number = Date.now): Promise<Exclude<HiltonPageState, 'unknown'>> {
    return (await settle(tab, stableMs, now)).state as Exclude<HiltonPageState, 'unknown'>;
}
/** `settledState`'s wait with one way out at the page step's end (brief 173, after live so-hilton4):
 * when only `reserveMs` of the step is left and the last sample is unknown and `keep` holds for it, it
 * returns that sample instead of running into the page's end. Nothing else changes: the same samples,
 * the same stable signed-out rule and stops, and no return before the wait has run to that point. */
export async function settledOrPageEnd(tab: HiltonTab, reserveMs: number, keep: (sample: PageSample) => boolean): Promise<{state: HiltonPageState; sample: PageSample}> {
    return settle(tab, signedOutStableMs, Date.now, {reserveMs, keep});
}
async function settle(tab: HiltonTab, stableMs: number, now: () => number, end?: {reserveMs: number; keep: (sample: PageSample) => boolean}): Promise<{state: HiltonPageState; sample: PageSample}> {
    let since: number | undefined, document: string | undefined;
    for (;;) {
        const sample = await samplePage(tab), state = classifyPage(sample);
        if (state === 'signed-out') {
            if (since === undefined || document !== tab.document) { since = now(); document = tab.document; }
            if (now() - since >= stableMs) return {state, sample};
        } else if (state !== 'unknown') return {state, sample};
        else {
            since = undefined;
            const page = currentPage();
            if (end && page && page.left() <= end.reserveMs + sampleMs && end.keep(sample)) return {state, sample};
        }
        await tab.pause(sampleMs);
    }
}

/** AccountDriver over browser primitives (no 1.0 connector method: pages through tab.* and
 * document.bind, recognition through coverage-checked dom.read, the sign-in response through the
 * policy's network.observe rule). A proof reads the page as the site shows it: the stay's search
 * page for commands with a stay, otherwise the account page. Signed in is the header's balance
 * label; signed out is a visible sign-in control or password field held stable; the site's refusal
 * and verification pages stop. No identity is read or compared (a proof says only that this
 * profile's Chrome state is signed in). One instance per operation; nothing is shared. */
export class HiltonPrimitiveAccount implements AccountDriver {
    private tab?: HiltonTab;
    private human = false;
    private proven = false;
    private submittedOnce = false;
    private loginObserver?: string;
    /** The HTTP status of the site's own sign-in response (evidence only). */
    private loginStatus?: number;
    private refused = false;
    /** The class of the page the last human-tab preparation found, before it navigated (if it did). */
    private humanRoute?: HiltonRouteClass;
    constructor(private readonly session: HiltonPrimitiveSession, private readonly options: {searchProofHref?: string} = {}) {}
    private async own(operation: LocalHotelOperation): Promise<HiltonTab> {
        return this.tab ??= new HiltonTab(await this.session.grant(operation));
    }
    private step<T>(operation: LocalHotelOperation, kind: PageKind, work: (page: PageGuard) => Promise<T>, output = false): Promise<T> {
        return inPage({kind, provider: 'hilton', operationEnd: operation.deadline}, async page => {
            try { return await work(page); } catch (error) { throw primitiveFailure(error, 'hilton-prim-account'); }
        }, output);
    }
    async prove(operation: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        void salt;
        return this.step(operation, 'initial-proof', async page => {
            const href = this.options.searchProofHref ?? hiltonHomeURL;
            const tab = await this.own(operation);
            let postSubmit = false;
            if (this.submittedOnce && tab.tab) {
                this.submittedOnce = false;
                postSubmit = true;
                const after = await this.afterSubmit(tab);
                if (after) { page.complete(); return after; }
                await tab.open(href);
            } else if (!tab.tab || !this.human || this.proven) await tab.open(href);
            const state = await settledState(tab);
            // The page the post-submit proof settled on, from the address its last bind already read.
            if (postSubmit) signInPoint('post-submit-route', hiltonRouteClass(tab.href));
            if (state === 'signed-in') { this.proven = true; page.complete(); return {status: 'authenticated', owner: operation.reference.owner, capturedAt: Date.now()}; }
            if (state === 'access-denied') throw new HotelError('ACCESS_DENIED', 'hilton-prim-account');
            if (state === 'challenge') { page.complete(); throw new HotelError('VERIFICATION_REQUIRED', 'hilton-prim-account-challenge'); }
            // Signed out. On the sign-in page (the account page redirects there) the form decides
            // whether a saved credential can be entered.
            if (new URL(tab.href ?? href).pathname === loginPath) {
                const form = await readLoginForm(tab);
                if (form.shape === 'identifier-only' || form.shape === 'password-only') throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', `hilton-prim-account-${form.shape}-form`);
            }
            page.complete();
            return {status: 'signed-out'};
        });
    }
    /** After the saved credential's submission, in the sign-in tab, until the site has answered: the
     * tab leaving the sign-in page, the site's own sign-in response (the policy's sealed observer),
     * or the page in place showing a decision. A sign-in that finishes without leaving the sign-in
     * address (an accepted response, or the member header in place) goes on to the proof page like
     * any other; the response itself never authenticates. A rejected credential is signed out and
     * not eligible again; a verification step or a refusal stops. Undefined: load the proof page. */
    private async afterSubmit(tab: HiltonTab): Promise<AccountObservation | undefined> {
        const observer = this.loginObserver;
        this.loginObserver = undefined;
        // Each new classification of the sign-in response is one point (the first and every change).
        let traced: LoginOutcome | undefined;
        for (;;) {
            const where = await tab.where();
            if (where && new URL(where).pathname !== loginPath) return undefined;
            let outcome: LoginOutcome = 'no-request-observed';
            if (observer) {
                try { const evidence = await loginEvidence(tab, observer); this.loginStatus = evidence?.status; outcome = classifyLogin(evidence); }
                catch (error) { if (!['document-changed', 'stale-handle'].includes(primitiveCode(error) ?? '')) throw error; }
            }
            if (outcome !== traced) {
                traced = outcome; signInPoint('login-classified', outcome);
                // Answered, not accepted, and still on the sign-in page: what the page says about it.
                if (outcome !== 'accepted' && outcome !== 'no-request-observed') void recordSignInPage({source: 'hilton', step: 'after-password', reason: outcome}, this.signInPage());
            }
            if (outcome === 'challenge') throw new HotelError('VERIFICATION_REQUIRED', 'hilton-prim-account-login-challenge');
            if (outcome === 'denied') throw new HotelError('ACCESS_DENIED', 'hilton-prim-account-login-denied');
            if (outcome === 'credential-rejected') { this.refused = true; signInPoint('post-submit-route', hiltonRouteClass(where)); return {status: 'signed-out', savedEligible: false}; }
            if (outcome === 'accepted') return undefined;
            if (await tab.bindNow()) {
                const state = classifyPage(await samplePage(tab));
                if (state === 'signed-in') return undefined;
                if (state === 'challenge') throw new HotelError('VERIFICATION_REQUIRED', 'hilton-prim-account-login-challenge');
                if (state === 'access-denied') throw new HotelError('ACCESS_DENIED', 'hilton-prim-account');
                // Answered, with no code known here: the page may say that the login is wrong or the account locked.
                if (outcome === 'request-observed' && !this.refused)
                    this.refused = loginRefused((await tab.read('h1, h2, [role="alert"], form [class*="error" i]:not(input)', {fields: ['text', 'visible'], limit: 50})).filter(row => row.visible === true).map(text));
            }
            await tab.pause(sampleMs);
        }
    }
    /** H1's human-wait hook: one look at the handed-off tab as it stands (no navigation, no new tab,
     * no click, no waiting). Signed in: the member header's balance label, alone, on a fully covered
     * read. Sign-in: positive signed-out evidence on the sign-in page itself (its form, or the
     * signed-out header with a password field). Challenge: a visible verification control. A refusal
     * page stops with ACCESS_DENIED. Everything else (still loading, off Hilton, a moved document,
     * partial coverage, a header still hydrating with its server-rendered "Sign in") is pending. */
    async humanProof(operation: LocalHotelOperation, tab: string, trigger: HumanProofTrigger, salt: string): Promise<HumanTabEvidence> {
        void trigger; void salt;
        const view = this.tab?.tab === tab ? this.tab : Object.assign(new HiltonTab(await this.session.grant(operation)), {tab});
        const rebind = view.rebind;
        view.rebind = false;
        try {
            if (!await view.bindNow()) return {state: 'pending'};
            const state = classifyPage(await samplePage(view));
            if (state === 'signed-in') return {state: 'signed-in', proof: {status: 'authenticated', owner: operation.reference.owner, capturedAt: Date.now()}};
            if (state === 'challenge') return {state: 'challenge'};
            if (state === 'access-denied') throw new HotelError('ACCESS_DENIED', 'hilton-prim-account');
            if (state === 'signed-out' && new URL(view.href ?? hiltonLoginURL).pathname === loginPath && (await readLoginForm(view)).shape !== 'none') return {state: 'sign-in'};
            return {state: 'pending'};
        } catch (error) {
            if (['document-changed', 'stale-handle'].includes(primitiveCode(error) ?? '')) return {state: 'pending'};
            throw error;
        } finally { view.rebind = rebind; }
    }
    /** The sign-in tab on the sign-in page; the harness's human wait presents it (once per handle). */
    async humanTab(operation: LocalHotelOperation): Promise<Params<'human.wait'>['tab']> {
        return this.step(operation, 'human-preparation', async () => {
            this.human = true;
            const tab = await this.own(operation);
            const where = tab.tab ? await tab.where() : null;
            this.humanRoute = hiltonRouteClass(where);
            if (!where || new URL(where).pathname !== loginPath) await tab.open(hiltonLoginURL);
            return {kind: 'tab', id: tab.tab!} as Params<'human.wait'>['tab'];
        }, true);
    }
    /** The human phase starts (after its tab is prepared): one point with the class of the page that
     * preparation found before any navigation of its own. */
    humanWaiting(): void { signInPoint('human-route', this.humanRoute ?? 'other'); }
    signInPage(): SignInPageAt | undefined { return this.tab?.tab ? {grant: this.tab.grant, tab: this.tab.tab, document: this.tab.document, httpStatus: this.loginStatus} : undefined; }
    humanClosed(tab: Params<'human.wait'>['tab']): void { if (this.tab?.tab === tab.id) { this.tab.tab = undefined; this.tab.document = undefined; } }
    submitted(): void { this.submittedOnce = true; }
    savedLoginRefused(): boolean { return this.refused; }
    async settle(operation: LocalHotelOperation): Promise<void> {
        void operation;
        const tab = this.tab;
        this.tab = undefined; this.human = false; this.proven = false; this.submittedOnce = false; this.loginObserver = undefined; this.loginStatus = undefined; this.humanRoute = undefined;
        if (tab) await tab.close();
    }
    /** The sign-in form a saved credential goes into: one combined form with its Sign in control and
     * React submit handler, the same on two samples 750 ms apart (observed live: the login app
     * renders its form after the document is interactive). */
    private async signInForm(operation: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<LoginTargets> {
        await openTab();
        const tab = await this.own(operation);
        let previous: string | undefined;
        for (;;) {
            await tab.ready();
            const page = classifyPage(await samplePage(tab));
            if (page === 'challenge') throw new HotelError('VERIFICATION_REQUIRED', 'hilton-prim-account-login-challenge');
            if (page === 'access-denied') throw new HotelError('ACCESS_DENIED', 'hilton-prim-account');
            const form = new URL(tab.href ?? hiltonLoginURL).pathname === loginPath ? await readLoginForm(tab) : {shape: 'none' as const};
            const ready = form.shape === 'combined' && await submitHandlerReady(tab);
            if (ready && previous === tab.document) return form.targets!;
            previous = ready ? tab.document : undefined;
            await tab.pause(formGapMs);
        }
    }
    /** The saved credential's entry on the primitives build: the named targets prepared with
     * Hilton's fill mode, the facts checked here, and the site's sign-in response observed from
     * before the submission (read by the post-submit proof). K's channel then fills and submits. */
    async prepareCredential(operation: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<{document: string; targets: string; facts: CredentialFacts; factsDigest: string}> {
        return this.step(operation, 'credential-preparation', async () => {
            const targets = await this.signInForm(operation, openTab);
            const tab = this.tab!;
            const method = await requireSafeSubmit(operation, {document: tab.document!, grant: tab}, targets, operation.signal);
            const prepared = await tab.call('credential.prepare', {document: tab.document!, targets, ...hiltonCredentialMode});
            requirePreparedPost('hilton', method, prepared);
            const problem = credentialFactsProblem(prepared.facts);
            if (problem) throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', `hilton-prim-account-form-${problem}`);
            this.loginObserver = await observeLogin(tab, loginObserveMs);
            return {document: tab.document!, targets: prepared.targets, facts: prepared.facts, factsDigest: prepared.factsDigest};
        }, true);
    }
}
