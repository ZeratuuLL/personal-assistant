/** IHG on an installation that advertises browser-primitives v1 (H1 wiring for M-ihg): the account
 * driver over the operation's grant, and the runner that proves the account and lends the work an
 * `IhgSession` (grant, signal, deadline, proved tab). Every page fact is read and decided by
 * `account.ts`; this module only sequences the account steps as the legacy driver
 * (`../connector-account.ts`) does. The path is picked by the installation's capability. */
import type {Params} from '../../../connector/compat/legacy-contract.js';
import type {PreparedCredential} from '../../../connector/credential-entry.js';
import type {LocalHotelOperation} from '../../../connector/operation.js';
import {inPage, pageSeams, type PageKind} from '../../../connector/page-budget.js';
import {PreparedOutcome, type AccountDriver, type AccountObservation} from '../../../connector/recovery.js';
import {recordSignInPage, type SignInPageAt} from '../../../connector/sign-in-page.js';
import {requirePreparedPost, requireSafeSubmit} from '../../../connector/submit-guard.js';
import {HotelError} from '../../../errors.js';
import type {LayerContext} from '../../../layers/reader.js';
import {commandSignal, runWork} from '../../connector-run.js';
import {hotelTrace, outcomeOfCode} from '../../../connector/trace.js';
import {ihgCredentialFactsAccepted, ihgHomeURL, ihgPasswordForm, ihgSignInConflict, interpretIhgPage, readIhgCredentialTargets, readIhgLoginRefused, readIhgPageFacts, readIhgSignInEntry, type IhgDomInspection, type IhgPageFacts} from './account.js';
import {IhgPage, IhgTab, primitiveCode, type IhgSession} from './session.js';
import type {HumanProofTrigger, HumanTabEvidence} from '../../../connector/primitive-human.js';
import {tabPlacement} from '../../../../../domain_api/tab-placement.js';

/** A negative look counts only when the same document reads the same after this gap (as the legacy
 * paired inspection). */
const pairGapMs = 1500;
const homePath = new URL(ihgHomeURL).pathname;
const atHome = (href: string | null) => { try { return href !== null && new URL(href).pathname === homePath; } catch { return false; } };
type Settled = {state: 'authenticated'} | {state: 'signed-out' | 'conflict'; document: string};


export class IhgPrimitiveAccount implements AccountDriver {
    private tab?: IhgTab;
    /** The grant the tab belongs to: a rotated operation has its own grant and needs its own tab. */
    private tabGrant?: string;
    private authenticated = false;
    private proofs = 0;
    private afterSubmission = false;
    private refused = false;
    private lastLook?: IhgPageFacts;
    /** The document last looked at (evidence only). */
    private lastDocument?: string;
    /** Where the proof's confirmed restore click left the tab (value-free, for its end record). */
    private restore?: 'in-place' | 'in-place-conflict' | 'left-home' | 'unresolved';
    /** Looks taken by this driver, and the in-place reading after a restore click: from the click
     * (time and look count) to its settled result. */
    private lookCount = 0;
    private inPlace?: {start: {mono: number; looks: number}; end?: {mono: number; looks: number}};
    constructor(private readonly signal: AbortSignal) {}
    private session(op: LocalHotelOperation): IhgSession {
        if (!op.primitive) throw new HotelError('UNEXPECTED_RESPONSE', 'ihg-primitive-grant');
        if (this.tabGrant !== op.primitive.id) { this.tab = undefined; this.authenticated = false; }
        return {grant: op.primitive, signal: this.signal, deadline: op.deadline, tab: this.tab?.id ?? ''};
    }
    private step<T>(op: LocalHotelOperation, kind: PageKind, work: (page: IhgPage) => Promise<T>, output = false): Promise<T> {
        const session = this.session(op);
        return inPage({kind, provider: 'ihg', operationEnd: op.deadline}, guard => work(new IhgPage(session, guard)), output);
    }
    /** The operation's IHG tab, created on first use. */
    private async own(op: LocalHotelOperation, page: IhgPage): Promise<IhgTab> {
        if (!this.tab) {
            const {tab} = await page.call('tab.create', {url: ihgHomeURL, placement: tabPlacement('ihg')});
            this.tab = new IhgTab(tab); this.tabGrant = op.primitive!.id;
        }
        return this.tab;
    }
    private stop(page: IhgPage, state: IhgDomInspection): never {
        if (state.state === 'access-denied' && state.stage === 'ihg-human-verification') { page.guard.restrict('challenge'); page.guard.complete(); throw new HotelError('VERIFICATION_REQUIRED', 'ihg-account-ihg-human-verification'); }
        if (state.state === 'access-denied') throw new HotelError('ACCESS_DENIED', 'ihg-account');
        throw new HotelError('SITE_CHANGED', `ihg-account-${state.state}`);
    }
    /** Looks at the tab where it is until the page decides: authenticated, or the same signed-out
     * reading twice on one document `pairGapMs` apart. A refusal or challenge stops. Only with
     * `conflictEnds` does the same pair of conflicting looks end the wait too. */
    private async settled(page: IhgPage, tab: IhgTab, conflictEnds = false): Promise<Settled> {
        const pairOf = (look: IhgDomInspection) => look.state === 'signed-out' ? 'signed-out' : conflictEnds && ihgSignInConflict(look) ? 'conflict' : undefined;
        for (;;) {
            const document = await tab.ready(page);
            const state = interpretIhgPage(await this.look(page, document)), pair = pairOf(state);
            if (state.state === 'authenticated') return {state: 'authenticated'};
            if (pair) {
                await page.pause(pairGapMs);
                const again = await tab.ready(page);
                if (again === document && pairOf(interpretIhgPage(await this.look(page, document))) === pair) return {state: pair, document};
                continue;
            }
            if (state.state !== 'pending') this.stop(page, state);
            await page.pause(250);
        }
    }
    private authenticatedAt(op: LocalHotelOperation): Extract<AccountObservation, {status: 'authenticated'}> {
        this.authenticated = true;
        return {status: 'authenticated', owner: op.reference.owner, capturedAt: Date.now()};
    }
    /** One account look, kept as the proof's last look for its end record. */
    private async look(page: IhgPage, document: string): Promise<IhgPageFacts> {
        this.lookCount++; this.lastDocument = document;
        return this.lastLook = await readIhgPageFacts(page, document);
    }
    /** Where the tab stands after the restore click, once Chrome shows it (as the incumbent's `home`):
     * home, or positively elsewhere (another route of the policy origin, or an off-policy page). A
     * pending navigation or an unavailable page keeps observing within the page end. */
    private async location(page: IhgPage, tab: IhgTab): Promise<'home' | 'left'> {
        for (;;) {
            const state = await tab.state(page);
            if (!state.pending && state.status !== 'unloaded') {
                if (state.page === 'policy' && state.href !== null) return atHome(state.href) ? 'home' : 'left';
                if (state.page === 'other') return 'left';
            }
            await page.pause(250);
        }
    }
    /** Live r5 (2026-12-20, joint): the initial proof read every look as pending until its page end, and
     * the trace could not say why. The proof's end records its last look, value-free: the header's
     * class, its sign-in and sign-out rows by visibility, and whether the look was complete and showed
     * a password field. */
    private traceLook(outcome: ReturnType<typeof outcomeOfCode>): void {
        const look = this.lastLook, restore: Record<string, number> = this.restore ? {[`restore-${this.restore}`]: 1} : {};
        if (this.inPlace) {
            // From the restore click until the in-place reading settled (or the proof ended), to 250 ms.
            const end = this.inPlace.end ?? {mono: pageSeams.clock.mono(), looks: this.lookCount};
            restore['inplace-ms'] = Math.floor((end.mono - this.inPlace.start.mono) / 250) * 250;
            restore['inplace-looks'] = end.looks - this.inPlace.start.looks;
        }
        hotelTrace({source: 'ihg', stage: 'sign-in', step: 'ihg-proof-look', phase: 'end', outcome,
            counts: look ? {[`header-${look.header}`]: 1, ...look.controls, complete: Number(look.complete), password: Number(look.password), ...restore} : {looks: 0, ...restore}});
    }
    async prove(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        this.lastLook = undefined; this.restore = undefined; this.inPlace = undefined;
        try {
            const value = await this.proof(op, salt);
            this.traceLook('completed');
            return value;
        } catch (error) {
            const code = error instanceof HotelError ? error.code : primitiveCode(error);
            this.traceLook(code ? outcomeOfCode(code) : 'failed');
            throw error;
        }
    }
    private proof(op: LocalHotelOperation, salt: string): Promise<AccountObservation> {
        void salt;
        return this.step(op, 'initial-proof', async page => {
            const first = this.proofs++ === 0, existed = !!this.tab;
            this.authenticated = false;
            const tab = await this.own(op, page);
            if (this.afterSubmission) {
                // Let the submitted sign-in finish in place before the one return home.
                this.afterSubmission = false;
                const after = await this.settled(page, tab);
                if (after.state === 'authenticated') { page.guard.complete(); return this.authenticatedAt(op); }
                // Still signed out: what this page says is gone once the home page opens.
                void recordSignInPage({source: 'ihg', step: 'after-password', reason: 'still-signed-out'}, this.signInPage(op));
                try { this.refused = await readIhgLoginRefused(page, after.document); }
                catch (error) { if (primitiveCode(error) !== 'document-changed' && primitiveCode(error) !== 'stale-handle') throw error; }
                await tab.open(page, ihgHomeURL);
            } else if (existed) await tab.open(page, ihgHomeURL);
            // Only the first proof may restore a lapsed site session: one Sign In click. As the incumbent
            // (connector-account.ts `home`), the tab returns home only on positive evidence that the Sign In
            // left it; a tab still home is read in place (one signed-out pair, as the incumbent), and a
            // session restored in place is read once more on a fresh home page before it counts. Live r5e
            // (2026-12-20): the home page was opened again about 350 ms after the click whatever the tab
            // showed, and the proof read signed out. Live 2026-12-24: the click came before the header had
            // finished loading, which then showed Sign Out behind the sign-in form the click had opened, for as
            // long as the proof looked. The fresh home page decides that too, without another click.
            let restored = !first, inPlace = false;
            for (;;) {
                const settled = await this.settled(page, tab, inPlace);
                if (inPlace && this.inPlace) this.inPlace.end ??= {mono: pageSeams.clock.mono(), looks: this.lookCount};
                if (settled.state === 'conflict') this.restore = 'in-place-conflict';
                if (settled.state === 'conflict' || settled.state === 'authenticated' && inPlace) { inPlace = false; await tab.open(page, ihgHomeURL); continue; }
                if (settled.state === 'authenticated') { page.guard.complete(); return this.authenticatedAt(op); }
                if (restored) { page.guard.complete(); return {status: 'signed-out'}; }
                restored = true;
                const entry = await readIhgSignInEntry(page, settled.document);
                const clicked = entry !== undefined && entry !== null && await page.click(settled.document, entry);
                const at = {mono: pageSeams.clock.mono(), looks: this.lookCount};
                // From the performed click until the tab is positively home or elsewhere the restore is
                // unresolved: a page end then is a page timeout (no recovery), never a signed-out proof.
                if (clicked) this.restore = 'unresolved';
                await page.pause(350);
                if (!clicked) { await tab.open(page, ihgHomeURL); continue; }
                inPlace = await this.location(page, tab) === 'home';
                this.restore = inPlace ? 'in-place' : 'left-home';
                if (inPlace) this.inPlace = {start: at};
                else await tab.open(page, ihgHomeURL);
            }
        });
    }
    /** The owned home tab for the human (who signs in from its Sign In control); the harness presents it. */
    async humanTab(op: LocalHotelOperation): Promise<Params<'human.wait'>['tab']> {
        return this.step(op, 'human-preparation', async page => {
            const tab = await this.own(op, page);
            if (!atHome(await tab.href(page))) await tab.open(page, ihgHomeURL);
            return {kind: 'tab', id: tab.id} as Params<'human.wait'>['tab'];
        }, true);
    }
    /** The harness's proof of the handed-off tab during the human wait (connector/primitive-human.ts):
     * one look at that tab as it stands, never navigating, clicking or creating. The look counts only on
     * one document: the tab is bound before and after the reads, and any replacement in between (a
     * redirect, the site's own session restore) is pending, so a fresh tab and a tab this driver did not
     * create (a retained one) are proved the same way. Signed out needs the same reading again on the
     * same document after the paired gap; a partial or ambiguous look is pending. A refusal stops; a
     * challenge is reported as such. */
    async humanProof(op: LocalHotelOperation, tab: string, trigger: HumanProofTrigger, salt: string): Promise<HumanTabEvidence> {
        void trigger; void salt;
        return this.step(op, 'post-human', async page => {
            this.authenticated = false;
            const handed = new IhgTab(tab);
            const evidence = async (): Promise<HumanTabEvidence> => {
                const document = await handed.current(page);
                if (!document) return {state: 'pending'};
                const look = interpretIhgPage(await readIhgPageFacts(page, document));
                if (await handed.current(page) !== document) return {state: 'pending'};
                if (look.state === 'access-denied' && look.stage === 'ihg-human-verification') return {state: 'challenge'};
                if (look.state === 'access-denied') throw new HotelError('ACCESS_DENIED', 'ihg-account');
                if (look.state === 'authenticated') {
                    // The proved tab is the one the work borrows, whether this driver created it or not.
                    this.tab = handed; this.tabGrant = op.primitive!.id;
                    return {state: 'signed-in', proof: this.authenticatedAt(op)};
                }
                if (look.state !== 'signed-out') return {state: 'pending'};
                await page.pause(pairGapMs);
                if (await handed.current(page) !== document) return {state: 'pending'};
                const again = interpretIhgPage(await readIhgPageFacts(page, document));
                return again.state === 'signed-out' && again.stage === look.stage && await handed.current(page) === document ? {state: 'sign-in'} : {state: 'pending'};
            };
            let result: HumanTabEvidence;
            try { result = await evidence(); }
            catch (error) { if (primitiveCode(error) !== 'document-changed' && primitiveCode(error) !== 'stale-handle') throw error; result = {state: 'pending'}; }
            page.guard.complete();
            return result;
        });
    }
    signInPage(op: LocalHotelOperation): SignInPageAt | undefined {
        return this.tab && op.primitive && this.tabGrant === op.primitive.id ? {grant: op.primitive, tab: this.tab.id, document: this.lastDocument} : undefined;
    }
    humanClosed(tab: Params<'human.wait'>['tab']): void { if (this.tab?.id === tab.id) { this.tab = undefined; this.authenticated = false; } }
    submitted(): void { this.afterSubmission = true; }
    savedLoginRefused(): boolean { return this.refused; }
    /** The operation's grant closes the tab with the operation (operation.ts `close`). */
    async settle(op: LocalHotelOperation): Promise<void> { void op; }
    /** The new build's credential entry: the native gigya form opened from the header's Sign In
     * control, its targets named here and prepared in the page's world; the facts are checked here
     * before the signed worker sees them. An authenticated page is a full fresh proof instead. */
    async prepareCredential(op: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<PreparedCredential> {
        await openTab();
        return this.step(op, 'credential-preparation', async page => {
            const tab = this.tab!;
            const settled = await this.settled(page, tab);
            // Authenticated at preparation is a full fresh proof: the work is lent this tab, as after `prove`.
            if (settled.state === 'authenticated') { page.guard.complete(); throw new PreparedOutcome(this.authenticatedAt(op)); }
            let document = settled.document, targets = await readIhgCredentialTargets(page, document);
            if (!targets) {
                const entry = await readIhgSignInEntry(page, document);
                if (entry === undefined || entry === null) throw new HotelError('SITE_CHANGED', 'ihg-account-ihg-login-control-unavailable');
                await page.click(document, entry);
                for (;;) {
                    await page.pause(250);
                    document = await tab.ready(page);
                    if ((targets = await readIhgCredentialTargets(page, document))) break;
                }
            }
            const method = await requireSafeSubmit(op, {document, grant: page}, targets, page.signal);
            // The page can change after the Sign In click above (a late Sign Out header, a refusal, a challenge), so
            // the last look decides. Only a partial look is taken again; anything but the form gets no password.
            let facts = await this.look(page, document);
            while (!facts.complete) { await page.pause(250); facts = await this.look(page, document); }
            const last = interpretIhgPage(facts);
            if (last.state === 'access-denied') this.stop(page, last);
            if (!ihgPasswordForm(last)) throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', `ihg-account-${'stage' in last && last.stage || 'ihg-signed-out-unconfirmed'}`);
            const prepared = await page.call('credential.prepare', {document, targets, mode: 'native-set', submit: 'click', world: 'MAIN'});
            requirePreparedPost('ihg', method, prepared);
            if (!ihgCredentialFactsAccepted(prepared.facts)) throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'ihg-account-form-facts');
            return {document, targets: prepared.targets, facts: prepared.facts, factsDigest: prepared.factsDigest};
        }, true);
    }
    /** The tab the work navigates: the proved one when it belongs to this operation's grant, else a
     * fresh home tab on it (a rotated operation). A hidden read gets none: the ordinary proved tab closes
     * first, so that its closing cannot bring the reading tab forward, and the read's first page opens its
     * own (`IhgTab.open`). */
    async lend(op: LocalHotelOperation): Promise<string> {
        if (op.hidden) {
            const {tab} = this.session(op);
            if (tab) await this.step(op, 'search', async page => {
                if (!(await page.call('tab.close', {tab})).confirmed) throw new HotelError('UNEXPECTED_RESPONSE', 'ihg-account-tab-close');
                this.tab = undefined;
            }, true);
            return '';
        }
        if (this.authenticated && this.tab && this.tabGrant === op.primitive?.id) return this.tab.id;
        return this.step(op, 'search', async page => (await this.own(op, page)).id, true);
    }
    /** The hidden read opened its tab: the final proof reads the account there. */
    reads(op: LocalHotelOperation, tab: string): void { this.tab = new IhgTab(tab); this.tabGrant = op.primitive!.id; }
}

/** Proves the account over the operation's grant, then runs `work` with the proved tab. */
export async function runIhgPrimitive<T>(profile: string | undefined, context: LayerContext, work: (session: IhgSession) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    let driver: IhgPrimitiveAccount | undefined;
    try {
        return await runWork({source: 'ihg', profile, driver: () => driver = new IhgPrimitiveAccount(signal), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation},
            async op => work({grant: op.primitive!, signal, deadline: op.deadline, tab: await driver!.lend(op), hidden: op.hidden, opened: tab => driver!.reads(op, tab), ...context.invocation?.signedOut ? {visitor: true} : {}}));
    } finally { dispose(); }
}
