import {randomBytes} from 'node:crypto';
import type {OperationOwner, Params} from './compat/legacy-contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {CredentialStoreUnavailableReason} from '../credentials.js';
import type {PreparedCredential} from './credential-entry.js';
import type {HumanProofTrigger, HumanTabEvidence, PrimitiveHumanHooks} from './primitive-human.js';
import {HotelError} from '../errors.js';
import {noProfile as noProfileSession, sessionLost as sessionLostSession, signedIn as signedInSession, signInFailed, type PricingCause, type PricingSession} from '../pricing-session.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {ConnectorError} from './client.js';
import {LocalHotelOperation} from './operation.js';
import {ReceiptConsumer} from './receipts.js';
import {othersSigningIn, signingIn} from './credential-lane.js';
import {delay, isPageTimeout, PageGuard, withPage, type PageKind} from './page-budget.js';
import {recordPath, type HumanReason, type PathRecord, type PathStep, type SavedOutcome, type VetoCause} from './path-records.js';
import type {SubmissionStage} from './compat/legacy-contract.js';
import {validatedStep} from '../failure-steps.js';
import {finalReadMs, recordSignInPage, type SignInPageAt} from './sign-in-page.js';
import {codeSlug, elapsedSince, failureOf, hotelTrace, traceFailure, withTraceStage} from './trace.js';

/** Provider drivers interpret the connector's atomic observations. Throw fixed errors for
 * malformed, refused or incomplete evidence; never turn exceptions into missing sessions.
 * A session proof says only that this profile's Chrome state is signed in: no provider
 * member is named, remembered or compared.
 *
 * Contract 4b: every proof runs inside one page step (`page-budget.ts`) and returns only a
 * completed outcome, explicitly completing that step first: authenticated; positive stable
 * signed-out (`savedEligible: false` for a credential-ineligible completed negative branch); or a
 * completed unknown (`unavailable`/`context-changed`). A challenge is a completed human-required
 * outcome thrown as `VERIFICATION_REQUIRED` after completion. Pending never escapes: at the step's
 * end it is `HOTEL_PAGE_TIMEOUT`, which selects no recovery layer. */
export type AccountObservation = {status: 'signed-out'; savedEligible?: boolean} | {status: 'unavailable' | 'context-changed'} |
    {status: 'authenticated'; owner: OperationOwner; capturedAt: number};
type Authenticated = Extract<AccountObservation, {status: 'authenticated'}>;
export interface AccountDriver extends PrimitiveHumanHooks {
    prove(operation: LocalHotelOperation, salt: string): Promise<AccountObservation>;
    /** Creates/reuses an owned sign-in tab on its presentable route at interactive-or-better
     * readiness (never Chrome complete). Marriott may instead throw `HumanTabUnavailable` (4c). */
    humanTab(operation: LocalHotelOperation): Promise<Params<'human.wait'>['tab']>;
    /** Diagnostics only: the policy is about to request the human sign-in window. */
    humanWaiting?(): void;
    /** Diagnostics only: the tab this sign-in stands on, for the evidence of a sign-in that did not
     * succeed (sign-in-page.ts). It reads nothing and creates nothing. */
    signInPage?(operation: LocalHotelOperation): SignInPageAt | undefined;
    /** `human.wait` confirmed this exact tab's disappearance: forget that cached handle (and nothing
     * else; it proves no cleanup and grants no adoption or deletion). */
    humanClosed?(tab: Params<'human.wait'>['tab']): void;
    /** Confirm cleanup of account resources before original work and before publishing.
     * Unconfirmed cleanup throws. */
    settle(operation: LocalHotelOperation): Promise<void>;
    /** Told once a saved credential was mechanically submitted in the owned tab, before the
     * policy's next proof: the driver lets the site finish that sign-in in place instead of
     * navigating away from it. */
    submitted?(): void;
    /** The last proof was signed out on the provider's typed remembered-member pair (Marriott: two
     * complete reads of the remembered, signed-out member). After a saved submission it lets the
     * human phase send its notice before preparation and present without a second proof. */
    rememberedSignedOut?(): boolean;
    /** The site answered the saved login just submitted with its own message that it is wrong. */
    savedLoginRefused?(): boolean;
    /** The sign-in form's targets named and prepared on the operation's grant (`credential.prepare`),
     * once the provider's own credential preparation evidence holds, its facts checked by the
     * provider. It may instead throw `PreparedOutcome` (contract 4b). */
    prepareCredential(operation: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<PreparedCredential>;
}
export interface CredentialRecovery {
    /** The site refused this saved login in an earlier command, and it was not saved again since: it is
     * not submitted. An unclear answer never holds it. */
    held?(): boolean;
    /** Remembers the site's refusal for later commands, until the login is saved again. */
    refused?(): void;
    /** Before the attempt is reserved: the signed worker is installed and the owned credential
     * document is ready. Reads no secret and submits nothing. */
    prepare?(): Promise<void>;
    /** Delivers the reserved ticket for this same exclusive browser operation through the
     * unchanged native ABI, without any CLI file lock, under the operation's credential
     * lane (`LocalHotelOperation.nativeDelivery`). Returns the specific unavailable
     * reason when the Keychain could not supply the credential; never interprets worker
     * status as authentication. */
    invoke(ticket: CredentialTicket, signal: AbortSignal, deadline: number): Promise<'dispatched' | CredentialStoreUnavailableReason>;
    receipts: ReceiptConsumer;
    /** Final prepared-context validation under the credential lane, inside the preparation page step
     * and before reservation: the prepared credential document is still the current exact document.
     * Throws (and vetoes) when it is not; it never re-prepares or refunds anything. */
    validate?(): Promise<void>;
    /** Diagnostics only: the signed submission stage of the last consumed receipt, if any. */
    lastStage?(): SubmissionStage | undefined;
    /** Diagnostics only: a closed slug for why the last entry has no submission stage (the prepared
     * route's signed no-dispatch cause), if any. */
    lastCause?(): string | undefined;
}
/** The narrow escalation signal: shared admission could not positively prove a session.
 * Only this reopens the command as exclusive authentication after confirmed cleanup. */
export class InitialRecovery extends Error {
    constructor() { super('initial session needs authentication'); }
}
/** The sign-in ended without a proven session and the fallback is on (`InvocationAuth.fallback`): the
 * call closes this exclusive operation and reruns the work signed out in a fresh shared one, whose
 * deadline keeps the person's time and the evidence wait (`humanMs`) outside the working time. Never an outcome itself. */
export class SignedOutRetry extends Error {
    constructor(readonly humanMs: number) { super('the work reruns signed out'); }
}
/** A sign-in that ended on the person's or the account's side, as the fallback's cause; undefined for
 * everything that stays an error (blocks, network failures, a site that does not answer, the caller's
 * cancellation, browser, cleanup and connector failures). Hotels name no account, so `other_account`
 * never arises here. */
export function signInEndCause(error: unknown): PricingCause | undefined {
    if (error instanceof SignInClosedByPerson) return 'tab_closed';
    if (!(error instanceof HotelError)) return undefined;
    switch (error.code) {
        case 'LOGIN_TIMEOUT': return 'timed_out';
        case 'CREDENTIAL_REJECTED': case 'VERIFICATION_REQUIRED': case 'LOGIN_UNCONFIRMED': return 'not_accepted';
        case 'CREDENTIAL_SETUP_REQUIRED': case 'CREDENTIAL_RECOVERY_UNAVAILABLE': case 'CREDENTIAL_WORKER_UPDATE_REQUIRED': case 'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED':
        case 'CREDENTIAL_MIGRATION_REQUIRED': case 'CREDENTIAL_MIGRATION_INCOMPLETE': case 'CREDENTIAL_MIGRATION_CONFLICT': case 'CREDENTIAL_MIGRATION_CLEANUP_PENDING':
        case 'CREDENTIAL_INVALID_PAYLOAD': case 'CREDENTIAL_LOCKED': case 'CREDENTIAL_ACCESS_DENIED': case 'CREDENTIAL_AUTHORIZATION_NOT_PERSISTED': return 'not_set_up';
        case 'SESSION_UNKNOWN': case 'SIGNED_OUT': return 'unknown';
        default: return undefined;
    }
}
/** A typed completed credential-preparation outcome other than a prepared document (contract 4b):
 * a full fresh authenticated proof, or a completed human-required outcome. The provider completes
 * the preparation step before throwing it. */
export class PreparedOutcome extends Error {
    constructor(readonly outcome: Authenticated | {status: 'human-required'; code: 'VERIFICATION_REQUIRED' | 'SESSION_UNKNOWN'}) { super('credential preparation outcome'); }
}
/** 4c: Marriott's positively observed non-presentable sign-in route. Human preparation takes the
 * existing refused-presentation fresh-proof path without presentation or a new human wait. */
export class HumanTabUnavailable extends HotelError {
    constructor() { super('SESSION_UNKNOWN'); }
}
/** The sign-in outcome `closed-by-person` (real-par8, Hilton: the person closed the shown sign-in tab
 * four times and each time a new one opened; their ruling: a closed sign-in tab is a sign-in
 * failure). The person removed the sign-in tab handed to them during the human phase: the phase ends
 * at once, with no replacement tab, no other login attempt and no wait for the window's end. Its
 * public code is `LOGIN_CANCELLED` for now; callers tell it apart by `outcome` (or the step), so the
 * search can map it to its own result. Our own cleanup closes tabs only after the phase, and a child
 * or popup the site opens is never the handed-off tab, so neither ends a phase this way. */
export class SignInClosedByPerson extends HotelError {
    readonly outcome = 'closed-by-person';
    constructor() { super('LOGIN_CANCELLED', 'closed-by-person'); }
}
/** Internal to the human phase: one of its page steps met the window's fixed end before its own work
 * could finish (for example a full identity gap that no longer fits). The phase retires that step and
 * stops only at the window's actual expiry; this is never an outcome by itself. */
class HumanWindowReached extends HotelError {
    constructor() { super('LOGIN_TIMEOUT'); }
}

/** One provider/profile budget for an entire top-level invocation. It is deliberately
 * in-memory: independent commands start fresh, while handoffs and one command's stays share it.
 * `savedVeto` (contract 4b) is monotone: once set by a challenge, completed unknown, failed
 * required evidence read, contradictory evidence, lost candidate continuity or a
 * credential-ineligible negative, no later proof, handoff or stay clears it. One completed unknown
 * never sets it: an initial proof whose session appears to have ended while it was read (`PageGuard.sessionEnded`: a
 * marked identity read refused with a redirect, either the first or the second after a positive
 * first), on the same document,
 * with no restriction in that step and the saved layer still open. That unknown is no signed-out
 * evidence and submits nothing: only a fresh, complete, eligible signed-out proof can then use the
 * one saved attempt. */
export class InvocationAuth {
    private saved = false;
    private human = false;
    private vetoed = false;
    private terminal: unknown;
    /** The signed-out fallback (orch78 signed-out spec). `noProfile`: no account was named, so the
     * work runs at once with no proof, sign-in, Keychain read or notice. `fallback`: a sign-in that
     * ends without a proven session (`signInEndCause`) is recorded and the work runs signed out
     * instead of failing (the points balance has none: it needs the account). */
    readonly noProfile: boolean;
    readonly fallback: boolean;
    private pricing?: PricingSession;
    constructor(options: {noProfile?: boolean; fallback?: boolean} = {}) {
        this.noProfile = options.noProfile ?? false;
        this.fallback = options.fallback ?? this.noProfile;
        if (this.noProfile) this.pricing = noProfileSession;
    }
    /** The label of the latest read in this invocation: set by the policy's proofs, never by a caller. */
    get session(): PricingSession | undefined { return this.pricing; }
    /** A sign-in ended without a proven session: later steps of this invocation run signed out too. */
    get signedOut(): boolean { return this.pricing?.state === 'signed_out'; }
    markSignedIn(): void { if (!this.signedOut) this.pricing = signedInSession; }
    /** A signed-out read's page already showed a signed-in account (read at no extra cost): its prices
     * may be that account's, though no sign-in of the requested profile was proven. */
    markSiteShowsSignedIn(): void { if (this.signedOut && !this.pricing!.site_shows_signed_in) this.pricing = Object.freeze({...this.pricing!, site_shows_signed_in: true as const}); }
    /** A proven session that was no longer confirmed before the work was finished. */
    markSessionLost(): void { if (!this.signedOut) this.pricing = sessionLostSession; }
    markSignInFailed(cause: PricingCause): void { if (!this.signedOut) this.pricing = signInFailed(cause); }
    /** The saved layer is still available: unused, not vetoed, and no human fallback entered yet. */
    savedOpen(): boolean { return !this.saved && !this.human && !this.vetoed; }
    takeSaved(): boolean { if (!this.savedOpen()) return false; this.saved = true; return true; }
    takeHuman(): boolean { if (this.human) return false; this.human = true; return true; }
    veto(): void { this.vetoed = true; }
    /** Diagnostics only: why the saved layer is closed, if it is. */
    savedClosedBy(): 'used' | 'human-entered' | 'vetoed' | undefined { return this.saved ? 'used' : this.human ? 'human-entered' : this.vetoed ? 'vetoed' : undefined; }
    get savedVeto(): boolean { return this.vetoed; }
    fail(error: unknown): void { this.terminal ??= error; }
    assertOpen(): void { if (this.terminal !== undefined) throw this.terminal; }
}

/** A completed proof outcome, as the policy selects on it. */
type Outcome = Authenticated | {status: 'signed-out'} | {status: 'human-required'; code: 'VERIFICATION_REQUIRED' | 'SESSION_UNKNOWN'};
const challenged = (error: unknown) => error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED';
type HumanTab = Params<'human.wait'>['tab'];

/** Request-scoped profile-session policy. Each instance runs original work at most once
 * and consumes the invocation's one saved slot and one human slot at most once. Every automated
 * page step it starts uses one shared page guard (contract 4b) whose restrictions set the
 * invocation's saved veto. */
export class HotelRecoveryPolicy {
    private used = false;
    /** The human phase's readiness notice was sent: it goes out once per policy. */
    private notified = false;
    constructor(private operation: LocalHotelOperation, private readonly driver: AccountDriver, private readonly credentials: CredentialRecovery | undefined = undefined, private readonly invocation = new InvocationAuth(), private readonly onHuman?: () => void) {}
    /** The original work replaced the operation (IHG rotation, after the retained handoff
     * confirmed the previous cleanup): the final proof and settlement run in the replacement. */
    follow(operation: LocalHotelOperation): void { this.operation = operation; }
    /** `humanEnd`: inside the human phase every step is capped by the window's fixed end. A step that
     * meets it stops with `HumanWindowReached`, never the operation: only the phase, after the actual
     * expiry, stops it with `LOGIN_TIMEOUT`. */
    private guard(kind: PageKind, humanEnd?: number): PageGuard {
        return new PageGuard({kind, provider: this.operation.snapshot.source, operationEnd: this.operation.deadline, onRestrict: cause => this.veto(cause, kind),
            ...humanEnd !== undefined ? {enclosing: {end: humanEnd, error: () => new HumanWindowReached()}} : {}});
    }
    /** Value-free path diagnostics; recording never changes an outcome. */
    private note(record: PathStep): void {
        try { recordPath({provider: this.operation.snapshot.source, purpose: this.operation.purpose, ...record} as PathRecord); } catch { /* diagnostics only */ }
    }
    /** The monotone saved veto; its first cause is recorded. */
    private veto(cause: VetoCause, kind?: PageKind): void {
        if (!this.invocation.savedVeto) {
            this.note({step: 'veto', cause, ...kind ? {kind} : {}});
            hotelTrace({source: this.operation.snapshot.source, stage: 'sign-in', step: 'saved-veto', phase: 'point', cause});
        }
        this.invocation.veto();
    }
    private saved(outcome: SavedOutcome, stage?: SubmissionStage, preparationError?: HotelError): void {
        this.note({step: 'saved', outcome, ...stage ? {stage} : {}});
        // The saved-attempt decision; `cause` is the signed submission stage when there is one, else
        // (an entry that sent nothing or has no receipt) the channel's value-free cause, or
        // `update-required` when preparation needs a helper update.
        const cause = stage ?? (outcome === 'not-submitted' || outcome === 'receipt-unknown' ? (() => { try { return this.credentials?.lastCause?.(); } catch { return undefined; } })()
            : outcome === 'preparation-unavailable' && preparationError?.code === 'CREDENTIAL_WORKER_UPDATE_REQUIRED' ? 'update-required' : undefined);
        hotelTrace({source: this.operation.snapshot.source, stage: 'sign-in', step: 'saved.' + outcome, phase: 'point', cause,
            outcome: outcome.startsWith('skipped-') || outcome === 'closed-at-reservation' ? 'skipped' : outcome === 'submitted' || outcome === 'preparation-authenticated' ? 'completed'
                : outcome === 'receipt-unknown' || outcome === 'preparation-human-required' ? 'partial' : 'refused'});
    }
    /** The sign-in page as the driver last saw it, on the local evidence file: never awaited while the
     * sign-in goes on. `tab` names the handed-off tab. */
    private async evidence(step: string, reason: string, options: {state?: string; tab?: string; page?: false} = {}): Promise<void> {
        try {
            let at = options.page === false ? undefined : this.driver.signInPage?.(this.operation);
            if (at && options.tab && at.tab !== options.tab) at = {...at, tab: options.tab, document: undefined};
            await recordSignInPage({source: this.operation.snapshot.source, step, reason, state: options.state}, at);
        } catch { /* evidence never changes the sign-in */ }
    }
    /** The record of a sign-in that ended in `error`. The decision is made; the short wait only lets the
     * page be read before its tab is closed. The caller's cancellation and a tab the person closed leave
     * no page to read. Returns the time it took, which the signed-out rerun gets back. */
    private async failed(error: unknown): Promise<number> {
        const started = Date.now();
        const failure = failureOf(error, validatedStep);
        const recorded = this.evidence('sign-in-end', [failure.error, ...failure.steps].join('.').slice(0, 96), failure.outcome === 'cancelled' ? {page: false} : {});
        const wait = new AbortController();
        await Promise.race([recorded, delay(finalReadMs, wait.signal)]);
        wait.abort();
        return Date.now() - started;
    }
    /** One page step of this policy, bounded by the operation as well. The step itself never
     * starts after the end. */
    private page<T>(guard: PageGuard, step: (guard: PageGuard) => Promise<T>): Promise<T> {
        return withPage(guard, g => this.operation.outsideLocks(() => { g.live(); return step(g).catch((error: unknown) => { g.classified(error); throw error; }); }));
    }
    /** One proof page step. Only a timely completed outcome leaves it; a challenge counts only when
     * the provider completed the step before throwing it. Completed unknowns and challenges set the
     * saved veto, except the session that ended during an initial proof (`InvocationAuth`). */
    private async prove(salt: string, kind: PageKind | PageGuard, prepare?: () => Promise<void>): Promise<Outcome> {
        const guard = kind instanceof PageGuard ? kind : this.guard(kind);
        // The trace's account proof: its page kind, then the verdict or the failure's closed step.
        const source = this.operation.snapshot.source, step = 'proof.' + guard.kind, started = performance.now();
        hotelTrace({source, stage: 'sign-in', step, phase: 'start'});
        try {
            const outcome = await this.proveStep(salt, guard, prepare);
            hotelTrace({source, stage: 'sign-in', step, phase: 'end', outcome: 'completed', dur: elapsedSince(started),
                cause: outcome.status === 'human-required' ? outcome.code === 'VERIFICATION_REQUIRED' ? 'challenge' : 'unknown' : outcome.status});
            return outcome;
        } catch (error) {
            traceFailure({source, stage: 'sign-in', step, phase: 'end', dur: elapsedSince(started)}, failureOf(error, validatedStep));
            throw error;
        }
    }
    private async proveStep(salt: string, guard: PageGuard, prepare?: () => Promise<void>): Promise<Outcome> {
        let evidence: AccountObservation;
        try { evidence = await this.page(guard, async () => { await prepare?.(); return this.driver.prove(this.operation, salt); }); }
        catch (error) {
            if (challenged(error) && guard.state === 'completed') {
                this.note({step: 'proof', kind: guard.kind, verdict: 'challenge', reason: 'challenge'});
                this.veto('proof-challenge', guard.kind);
                return {status: 'human-required', code: 'VERIFICATION_REQUIRED'};
            }
            throw error;
        }
        if (!evidence || typeof evidence !== 'object') throw new HotelError('UNEXPECTED_RESPONSE');
        if (evidence.status === 'authenticated') { this.note({step: 'proof', kind: guard.kind, verdict: 'authenticated', reason: 'session'}); return evidence; }
        if (evidence.status === 'signed-out') {
            this.note({step: 'proof', kind: guard.kind, verdict: 'signed-out', reason: evidence.savedEligible === false ? 'saved-ineligible' : 'saved-eligible'});
            if (evidence.savedEligible === false) this.veto('signed-out-ineligible', guard.kind);
            return {status: 'signed-out'};
        }
        if (!['unavailable', 'context-changed'].includes(evidence.status)) throw new HotelError('UNEXPECTED_RESPONSE');
        const sessionEnded = guard.kind === 'initial-proof' && evidence.status === 'unavailable' && guard.sessionEnded && !guard.restricted && this.invocation.savedOpen();
        this.note({step: 'proof', kind: guard.kind, verdict: 'unknown', reason: sessionEnded ? 'session-ended' : evidence.status});
        if (!sessionEnded) this.veto('proof-unknown', guard.kind);
        return {status: 'human-required', code: 'SESSION_UNKNOWN'};
    }
    private authenticated(evidence: Outcome): Authenticated {
        if (evidence.status !== 'authenticated') throw new HotelError(evidence.status === 'signed-out' ? 'SIGNED_OUT' : evidence.code);
        return evidence;
    }
    /** The bounded owned-tab human sign-in. When this invocation already spent its one human fallback
     * no layer remains: the target stops with the fixed outcome of the fresh evidence that needed
     * recovery (`exhausted`). */
    private async human(salt: string, exhausted: HotelError['code'], early = false): Promise<Authenticated> {
        if (this.operation.purpose === 'search') throw new ConnectorError('unauthorized-action');
        if (!this.invocation.takeHuman()) throw new HotelError(exhausted);
        this.note({step: 'human', reason: exhausted as HumanReason});
        // The trace's human layer: the fixed code it was entered with, then how it ended.
        const source = this.operation.snapshot.source, started = performance.now(), entered = codeSlug(exhausted);
        hotelTrace({source, stage: 'sign-in', step: 'human', phase: 'start', cause: entered});
        // Before the preparation may navigate the tab: the page that led to the handoff.
        void this.evidence('human-handoff', entered);
        try {
            const authenticated = await this.humanLayer(salt, early);
            hotelTrace({source, stage: 'sign-in', step: 'human', phase: 'end', outcome: 'completed', cause: entered, dur: elapsedSince(started)});
            return authenticated;
        } catch (error) {
            traceFailure({source, stage: 'sign-in', step: 'human', phase: 'end', dur: elapsedSince(started)}, failureOf(error, validatedStep));
            throw error;
        }
    }
    /** The readiness notice, once: the early path sends it before preparation, the human phase otherwise. */
    private notifyHuman(cause: 'early' | 'phase'): void {
        if (this.notified) return;
        this.notified = true;
        hotelTrace({source: this.operation.snapshot.source, stage: 'sign-in', step: 'human-notice', phase: 'point', cause});
        this.onHuman?.();
    }
    /** `early` (a saved submission whose post-submit proof was signed out on the typed remembered-member
     * pair, `AccountDriver.rememberedSignedOut`): the notice goes out first, and a prepared tab is
     * presented without the preparation proof. Live (real-par5 and real-par7, 2026-12-22): both failed
     * saved submissions read signed out four times over 13 to 15 s, through preparation; none of six
     * successful ones read that pair. With no tab prepared, the proof still decides, as on every other path. */
    private async humanLayer(salt: string, early = false): Promise<Authenticated> {
        const marriott = this.operation.snapshot.source === 'marriott';
        if (early) {
            this.notifyHuman('early');
            let tab: HumanTab | undefined;
            await this.page(this.guard('human-preparation'), async guard => { tab = await this.humanTab(marriott); guard.complete(); });
            if (tab) return this.manual(salt, tab, marriott);
            const proof = await this.prove(salt, 'human-preparation');
            if (proof.status === 'authenticated') return proof;
            throw new HotelError('SESSION_UNKNOWN');
        }
        // Marriott can finish signing in while its tab is prepared. Read a full fresh proof
        // under that same fixed end; its non-presentable landing (4c) also reaches that proof
        // without a human wait.
        const preparation = this.guard('human-preparation');
        let tab: HumanTab | undefined;
        const prepare = async () => { tab = await this.humanTab(marriott); };
        if (marriott) {
            const before = await this.prove(salt, preparation, prepare);
            if (before.status === 'authenticated') return before;
            if (!tab) throw new HotelError('SESSION_UNKNOWN');
        } else await this.page(preparation, async guard => { await prepare(); guard.complete(); });
        if (!tab) throw new HotelError('SESSION_UNKNOWN');
        return this.manual(salt, tab, marriott);
    }
    /** The driver's existing owned sign-in tab preparation; Marriott's positively observed
     * non-presentable landing (4c) is no tab rather than a failure. */
    private async humanTab(marriott: boolean): Promise<HumanTab | undefined> {
        try { return await this.driver.humanTab(this.operation); }
        catch (error) { if (!marriott || !(error instanceof HumanTabUnavailable)) throw error; return undefined; }
    }
    /** The one human phase (connector/primitive-human.ts). Its window (180 s at most; the person's
     * 120 s from the tab's first show) is fixed immediately before the one readiness notification and
     * the working clock stands still until it ends (restored in `finally`); its actual expiry is
     * `LOGIN_TIMEOUT`. The harness presents and follows the owned tab (`watchHuman`); at each address
     * change or 30 s slice the chain's local proof (`humanProof`) reads
     * the tab. Only `signed-in` ends the phase. `sign-in`, `challenge` and `pending` are the person
     * still at work: the wait continues on the same tab, and nothing here starts credential recovery.
     * A confirmed removal of the tab once it was shown is the person closing the sign-in tab: the
     * phase ends at once (`SignInClosedByPerson`). Only a tab removed before it was ever shown (the
     * person never had it) is replaced from the driver's owned preparation. */
    private async manual(salt: string, first: HumanTab, marriott: boolean): Promise<Authenticated> {
        // A build without browser-primitives has no grant to present the tab through.
        if (!this.operation.primitive) throw new ConnectorError('update-required');
        // The phase's end: the overall cap, brought in to the person's window at the tab's first show.
        let end = this.operation.beginHuman();
        const driver = this.driver;
        try {
            driver.humanWaiting?.();
            this.notifyHuman('phase');
            let tab: HumanTab | undefined = first;
            for (;;) {
                if (!tab) {
                    await this.page(this.guard('human-preparation', end), async guard => { tab = await this.humanTab(marriott); guard.complete(); });
                    if (!tab) throw new HotelError('SESSION_UNKNOWN');
                }
                const current: HumanTab = tab;
                const trigger = await this.operation.watchHuman(current).finally(() => { end = this.operation.humanWindowEnd ?? end; });
                const evidence = trigger === 'closed' ? 'closed' : await this.humanEvidence(current, trigger, salt, end);
                if (evidence === 'closed') {
                    if (this.operation.shown(current.id)) this.closedByPerson(current);
                    driver.humanClosed?.(current); tab = undefined; continue;
                }
                this.note({step: 'proof', kind: 'post-human', verdict: evidence.state === 'signed-in' ? 'authenticated' : evidence.state === 'sign-in' ? 'signed-out' : evidence.state === 'challenge' ? 'challenge' : 'unknown',
                    reason: evidence.state === 'signed-in' ? 'session' : evidence.state === 'challenge' ? 'challenge' : evidence.state === 'sign-in' ? 'saved-eligible' : 'unavailable'});
                if (evidence.state !== 'signed-in') void this.evidence('human-wait', (trigger as HumanProofTrigger).kind, {state: evidence.state, tab: current.id});
                else {
                    // A proof is accepted only inside the window: no late success.
                    if (Date.now() >= end) throw this.operation.loginTimeout();
                    return evidence.proof;
                }
            }
        } catch (error) {
            if (error instanceof HumanWindowReached) return await this.expiry(end);
            throw error;
        } finally { this.operation.endHuman(); }
    }
    /** The person closed the sign-in tab handed to them: the driver forgets the handle and the phase
     * ends now, as a sign-in failure the caller can tell apart (`closed-by-person`). */
    private closedByPerson(tab: HumanTab): never {
        this.driver.humanClosed?.(tab);
        hotelTrace({source: this.operation.snapshot.source, stage: 'sign-in', step: 'human-tab', phase: 'point', outcome: 'failed', cause: 'closed-by-person'});
        throw new SignInClosedByPerson();
    }
    /** One chain proof of the handed-off tab, as one `post-human` page step. A removed tab is
     * `closed`; this step's own page expiry gave no answer yet (`pending`). */
    private async humanEvidence(tab: HumanTab, trigger: HumanProofTrigger, salt: string, end: number): Promise<HumanTabEvidence | 'closed'> {
        const guard = this.guard('post-human', end);
        try {
            return await this.page(guard, async g => { const evidence = await this.driver.humanProof(this.operation, tab.id, trigger, salt); g.complete(); return evidence; });
        } catch (error) {
            if ((error as {code?: unknown} | null)?.code === 'tab-gone') return 'closed';
            const own = isPageTimeout(error) && guard.state === 'stopped' && guard.cause === error && guard.expired() && guard.cleanupFailure === undefined
                && (error as HotelError).step?.startsWith(`page-${guard.kind}-`) === true;
            if (own) return {state: 'pending'};
            throw error;
        }
    }
    /** The window's actual expiry: waits out what is left of it (the caller's abort and the operation's
     * own end still end the wait with their own outcome), then stops the operation with
     * `LOGIN_TIMEOUT`. */
    private async expiry(end: number): Promise<never> {
        // The caller's abort or an earlier operation stop keeps its own outcome, even when the window
        // has already elapsed at entry.
        this.operation.check();
        for (let left = end - Date.now(); left > 0; left = end - Date.now()) {
            await this.operation.rest(left);
            this.operation.check();
        }
        this.operation.check();
        throw this.operation.loginTimeout();
    }
    /** Positive signed-out evidence under exclusive authentication: at most one saved attempt. */
    private async signIn(salt: string): Promise<Authenticated> {
        const source = this.operation.snapshot.source;
        // No saved layer left (vetoed, used, or none configured): no worker check or credential document.
        if (!this.credentials || !this.invocation.savedOpen()) {
            this.saved(!this.credentials ? 'skipped-no-credentials' : `skipped-${this.invocation.savedClosedBy() ?? 'vetoed'}`);
            return this.human(salt, 'SIGNED_OUT');
        }
        // Repeating a login the site refused could lock the account: the person is asked instead. An
        // uncertain result holds nothing, unlike flights: in the traces since 2026-12-19, 7 of 57 saved
        // sign-ins ended uncertain, never more than two in a row, and the saved login later worked again at every hotel.
        if (this.credentials.held?.()) { this.saved('skipped-refused'); return this.human(salt, 'SIGNED_OUT'); }
        // Credential preparation is one page step: worker and document preparation (nested human-tab
        // preparation included), delivery admission and its final prepared-context validation, all
        // before reservation. The lane is no session evidence; it is released on every path after it.
        const preparation = this.guard('credential-preparation');
        let prepared: true | PreparedOutcome['outcome'];
        try {
            prepared = await this.page(preparation, async guard => {
                try { await this.credentials!.prepare?.(); }
                catch (error) {
                    if (error instanceof PreparedOutcome && guard.state === 'completed') return error.outcome;
                    if (challenged(error) && guard.state === 'completed') return {status: 'human-required', code: 'VERIFICATION_REQUIRED'} as const;
                    throw error;
                }
                await this.operation.admitCredential(guard.end);
                try { await this.credentials!.validate?.(); guard.complete(); } catch (error) { this.operation.releaseCredential(); throw error; }
                return true as const;
            });
        } catch (error) {
            this.operation.releaseCredential();
            if (error instanceof HotelError && ['CREDENTIAL_WORKER_UPDATE_REQUIRED', 'CREDENTIAL_RECOVERY_UNAVAILABLE'].includes(error.code)) { this.saved('preparation-unavailable', undefined, error); void this.evidence('saved-not-entered', error.step ?? error.code); return this.human(salt, 'SIGNED_OUT'); }
            throw error;
        }
        if (prepared !== true) {
            if (prepared.status === 'authenticated') { this.saved('preparation-authenticated'); return prepared; }
            this.saved('preparation-human-required');
            this.veto('preparation-human-required', 'credential-preparation');
            return this.human(salt, prepared.code);
        }
        let delivery: {outcome: Awaited<ReturnType<CredentialRecovery['invoke']>>; ticket: CredentialTicket; dispatchedAt: number} | 'closed' | 'receipt-invalid';
        try {
            // The saved veto, the slot and live authority are rechecked immediately before reservation.
            this.operation.check();
            if (!this.invocation.takeSaved()) delivery = 'closed';
            else {
                const ticket: CredentialTicket = immutableAccountSnapshot({version: 1, owner: this.operation.reference.owner, provider: this.operation.snapshot.source,
                    ticket: {kind: 'credential-ticket', id: randomHex()}, actionId: randomHex(), correlationId: randomHex(), expiresAt: this.operation.deadline});
                // From here the slot is spent whatever happens: success, rejection, crash or timeout.
                await this.operation.reserveAttempt(ticket);
                // ...and before dispatch. Nothing refunds the reserved slot.
                if (this.invocation.savedVeto) throw new ConnectorError('unauthorized-action');
                const dispatchedAt = Date.now();
                // `in-process`: a source signing in from another call (its own process) is not counted.
                if (source === 'marriott') try { hotelTrace({source, stage: 'sign-in', step: 'saved.others-signing-in', phase: 'point', counts: {'in-process': othersSigningIn(source)}}); } catch { /* tracing never changes the sign-in */ }
                // The installation pin, immediately before the saved password is handed over (no await between).
                try { delivery = {outcome: await signingIn(source, () => this.operation.outsideLocks((signal, end) => { this.operation.assertInstallation(); return this.credentials!.invoke(ticket, signal, end); })), ticket, dispatchedAt}; }
                catch (error) {
                    if (!(error instanceof ConnectorError && error.code === 'receipt-invalid')) throw error;
                    delivery = 'receipt-invalid';
                }
            }
        } finally { this.operation.releaseCredential(); }
        if (delivery === 'closed') { this.saved('closed-at-reservation'); return this.human(salt, 'SIGNED_OUT'); }
        if (delivery === 'receipt-invalid') { this.saved('receipt-invalid'); return this.human(salt, 'LOGIN_UNCONFIRMED'); }
        const {outcome, ticket, dispatchedAt} = delivery;
        if (outcome !== 'dispatched') {
            if (outcome !== 'not-enrolled' && outcome !== 'vault-locked' && outcome !== 'access-denied') throw new ConnectorError('receipt-invalid');
            this.saved(`store-${outcome}`);
            return this.human(salt, 'LOGIN_UNCONFIRMED');
        }
        // Native dispatch and receipt handling keep their own mechanical bounds: not page loading.
        let mechanical: Awaited<ReturnType<ReceiptConsumer['consume']>>;
        try { mechanical = await signingIn(source, () => this.operation.outsideLocks(() => this.credentials!.receipts.consume(ticket, dispatchedAt, this.operation.deadline))); }
        catch (error) {
            if (error instanceof ConnectorError && error.code === 'receipt-invalid') { this.saved('receipt-invalid'); return this.human(salt, 'LOGIN_UNCONFIRMED'); }
            throw error;
        }
        const stage = (() => { try { return this.credentials!.lastStage?.(); } catch { return undefined; } })();
        this.saved(mechanical === 'submitted' ? 'submitted' : mechanical === 'not-submitted' ? 'not-submitted' : 'receipt-unknown', stage);
        // Observed live (2026-10-18, Hilton): a successful sign-in leaves the login page during the
        // connector's post-click observation, so the signed receipt is `unknown` at stage `observe`:
        // the click ran and only its observation failed. As for a submitted receipt, only the fresh
        // post-submit proof decides. Any other unknown receipt goes directly to the human layer.
        if (mechanical === 'unknown' && stage !== 'observe') return this.human(salt, 'LOGIN_UNCONFIRMED');
        // The post-submit page step begins at the authenticated receipt's consumption, immediately
        // before `submitted()`: in-place settlement and the fresh proof share its one end.
        const settled = this.guard('post-submit');
        // A not-submitted receipt still reaches the driver (Marriott N4 records its settlement)
        // before the human layer; it never permits another saved attempt.
        this.driver.submitted?.();
        if (mechanical === 'not-submitted') return this.human(salt, 'LOGIN_UNCONFIRMED');
        // Only a fresh read-only proof decides; no receipt or worker status authenticates.
        let proof: Outcome;
        try { proof = await signingIn(source, () => this.prove(salt, settled)); }
        finally { if (this.driver.savedLoginRefused?.()) this.credentials.refused?.(); }
        if (proof.status === 'authenticated') return proof;
        const early = proof.status === 'signed-out' && (() => { try { return this.driver.rememberedSignedOut?.() === true; } catch { return false; } })();
        return this.human(salt, proof.status === 'human-required' && proof.code === 'VERIFICATION_REQUIRED' ? 'VERIFICATION_REQUIRED' : 'LOGIN_UNCONFIRMED', early);
    }
    /** `sessionLost` decides a signed-out final proof after authenticated work: it returns the value
     * to publish (a partial result that reports the session ending, nothing claimed after the
     * loss) or undefined to discard the work. No sign-in is retried inside the same work. */
    async run<T>(work: (operation: LocalHotelOperation) => Promise<T>, sessionLost?: (value: T) => T | undefined): Promise<T> {
        if (this.used) throw new ConnectorError('effect-unknown');
        this.used = true;
        this.invocation.assertOpen();
        // The signed-out fallback: no profile was named, or an earlier sign-in of this invocation
        // ended without a proven session. The work runs as it stands: no proof, sign-in or notice,
        // and no account claim afterwards. Nothing signs anyone out.
        if (this.invocation.signedOut) {
            hotelTrace({source: this.operation.snapshot.source, stage: 'sign-in', step: 'pricing-session', phase: 'point', outcome: 'skipped',
                cause: this.invocation.session!.reason === 'no_profile' ? 'no-profile' : this.invocation.session!.reason === 'session_lost' ? 'session-lost' : `sign-in-failed.${this.invocation.session!.cause?.replaceAll('_', '-')}`});
            try { return await this.operation.outsideLocks(() => withTraceStage('search', () => work(this.operation))); }
            finally { await this.operation.outsideLocks(() => this.driver.settle(this.operation)).catch(() => {}); }
        }
        const salt = randomBytes(32).toString('hex');
        // Every authentication-stage failure, including a network or site error of the initial
        // proof, is latched for the rest of the invocation; only the shared escalation is not. With the
        // fallback on, a sign-in that ends on the person's or the account's side (`signInEndCause`) is
        // recorded instead and the call reruns the work signed out (`SignedOutRetry`).
        const latched = async <V>(step: () => Promise<V>, initial = false): Promise<V> => {
            try { return await withTraceStage('sign-in', step); }
            catch (error) {
                const cause = initial && this.invocation.fallback && this.operation.purpose === 'authentication' ? signInEndCause(error) : undefined;
                if (cause) {
                    this.invocation.markSignInFailed(cause);
                    hotelTrace({source: this.operation.snapshot.source, stage: 'sign-in', step: 'pricing-session', phase: 'point', outcome: 'failed', cause: `sign-in-failed.${cause.replaceAll('_', '-')}`});
                    const waited = await this.failed(error);
                    throw new SignedOutRetry(this.operation.humanMs + waited);
                }
                if (!(error instanceof InitialRecovery) && !(error instanceof SignedOutRetry)) { this.invocation.fail(error); await this.failed(error); }
                throw error;
            }
        };
        await latched(async () => {
            let proof = await this.prove(salt, 'initial-proof');
            if (proof.status !== 'authenticated') {
                // A shared search escalates only on a completed nonauthenticated outcome; the fresh
                // exclusive proof then selects the layer under the unchanged invocation deadline.
                // Live 2026-12-18 (Marriott remembered-member): the proof's own home and sign-in tabs were
                // left to the escalation's cancel, which then reported its tab cleanup unconfirmed and kept
                // the site's lease, so neither the exclusive sign-in nor a later request could start. The
                // driver closes its tabs first, as after every authenticated proof.
                if (this.operation.purpose === 'search') { await this.operation.outsideLocks(() => this.driver.settle(this.operation)); throw new InitialRecovery(); }
                proof = proof.status === 'signed-out' ? await this.signIn(salt) : await this.human(salt, proof.code);
            }
            this.authenticated(proof);
            // Only this proven sign-in of the requested profile labels the prices signed in.
            this.invocation.markSignedIn();
            await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        }, true);
        // No catch around original work or final proof: neither can enter recovery. A work
        // failure is the command's to report; a failed final proof ends this provider's part.
        // With the fallback on, a session lost during the work or found lost by the final proof is the
        // user's rule too: the work reruns signed out (`session_lost`: the sign-in itself had worked)
        // instead of the command failing.
        const lost = (): never => {
            this.invocation.markSessionLost();
            hotelTrace({source: this.operation.snapshot.source, stage: 'search', step: 'pricing-session', phase: 'point', outcome: 'failed', cause: 'session-lost'});
            throw new SignedOutRetry(this.operation.humanMs);
        };
        let value: T;
        try { value = await this.operation.outsideLocks(() => withTraceStage('search', () => work(this.operation))); }
        catch (error) { if (this.invocation.fallback && error instanceof HotelError && error.code === 'SIGNED_OUT') lost(); throw error; }
        // The final session may belong to another member than the first: only a signed-in
        // session is required before publishing.
        return latched(async () => {
            const proof = await this.prove(salt, 'final-proof');
            const kept = proof.status === 'signed-out' ? sessionLost?.(value) : undefined;
            if (kept !== undefined) return kept;
            if (proof.status === 'signed-out' && this.invocation.fallback) lost();
            this.authenticated(proof);
            await this.operation.outsideLocks(() => this.driver.settle(this.operation));
            return value;
        });
    }
}
