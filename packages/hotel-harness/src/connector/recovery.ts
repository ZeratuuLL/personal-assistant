import {randomBytes} from 'node:crypto';
import {type Handle, type OperationOwner, type Params} from '../../../browser-extension/src/hotel/connector/contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {CredentialStoreUnavailableReason} from '../credentials.js';
import {HotelError} from '../errors.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {ConnectorError} from './client.js';
import {LocalHotelOperation} from './operation.js';
import {ReceiptConsumer} from './receipts.js';
import {isPageTimeout, PageGuard, withPage, type PageKind} from './page-budget.js';
import {recordPath, type HumanReason, type PathRecord, type PathStep, type SavedOutcome, type VetoCause} from './path-records.js';
import type {SubmissionStage} from '../../../browser-extension/src/hotel/connector/contract.js';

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
export interface AccountDriver {
    prove(operation: LocalHotelOperation, salt: string): Promise<AccountObservation>;
    /** Creates/reuses an owned sign-in tab on its presentable route at interactive-or-better
     * readiness (never Chrome complete). Marriott may instead throw `HumanTabUnavailable` (4c). */
    humanTab(operation: LocalHotelOperation): Promise<Params<'human.wait'>['tab']>;
    /** Diagnostics only: the policy is about to request the human sign-in window. */
    humanWaiting?(): void;
    /** The human phase's progress proof: a fresh, identity-bound proof of the owned tabs and
     * documents as they stand. Unlike `prove` it never navigates, creates a tab, clicks a sign-in
     * control or otherwise restarts a sign-in; with nothing it may read it completes as unknown. */
    manualProof?(operation: LocalHotelOperation, salt: string): Promise<AccountObservation>;
    /** Positive observation, without navigation, of whether the owned human tab's current document
     * still meets the existing presentation conditions of `human.wait`. Completes no page step. */
    humanPresentable?(operation: LocalHotelOperation): Promise<boolean>;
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
    /** The owned document a saved credential is filled into, once the provider's own credential
     * preparation evidence holds. It may instead throw `PreparedOutcome` (contract 4b). */
    credentialDocument?(operation: LocalHotelOperation, openTab: () => Promise<Params<'human.wait'>['tab']>): Promise<Handle & {kind: 'document'}>;
}
export interface CredentialRecovery {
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
}
/** The narrow escalation signal: shared admission could not positively prove a session.
 * Only this reopens the command as exclusive authentication after confirmed cleanup. */
export class InitialRecovery extends Error {
    constructor() { super('initial session needs authentication'); }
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
 * credential-ineligible negative, no later proof, handoff or stay clears it. */
export class InvocationAuth {
    private saved = false;
    private human = false;
    private vetoed = false;
    private terminal: unknown;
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
/** The pause between two in-place progress proofs of the human phase when no wait is presentable. */
const manualPaceMs = 3000;

/** Request-scoped profile-session policy. Each instance runs original work at most once
 * and consumes the invocation's one saved slot and one human slot at most once. Every automated
 * page step it starts uses one shared page guard (contract 4b) whose restrictions set the
 * invocation's saved veto. */
export class HotelRecoveryPolicy {
    private used = false;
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
        if (!this.invocation.savedVeto) this.note({step: 'veto', cause, ...kind ? {kind} : {}});
        this.invocation.veto();
    }
    private saved(outcome: SavedOutcome, stage?: SubmissionStage): void { this.note({step: 'saved', outcome, ...stage ? {stage} : {}}); }
    /** One page step of this policy, bounded by the operation as well. The step itself never
     * starts after the end. */
    private page<T>(guard: PageGuard, step: (guard: PageGuard) => Promise<T>): Promise<T> {
        return withPage(guard, g => this.operation.outsideLocks(() => { g.live(); return step(g).catch((error: unknown) => { g.classified(error); throw error; }); }));
    }
    /** One proof page step. Only a timely completed outcome leaves it; a challenge counts only when
     * the provider completed the step before throwing it. Completed unknowns and challenges set the
     * saved veto. */
    private async prove(salt: string, kind: PageKind | PageGuard, prepare?: () => Promise<void>, manual = false): Promise<Outcome> {
        const guard = kind instanceof PageGuard ? kind : this.guard(kind);
        let evidence: AccountObservation;
        // The human phase reads through the driver's non-navigating seam (drivers without one only prove).
        const read = (op: LocalHotelOperation, value: string) => manual && this.driver.manualProof ? this.driver.manualProof(op, value) : this.driver.prove(op, value);
        try { evidence = await this.page(guard, async () => { await prepare?.(); return read(this.operation, salt); }); }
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
        this.note({step: 'proof', kind: guard.kind, verdict: 'unknown', reason: evidence.status});
        this.veto('proof-unknown', guard.kind);
        return {status: 'human-required', code: 'SESSION_UNKNOWN'};
    }
    private authenticated(evidence: Outcome): Authenticated {
        if (evidence.status !== 'authenticated') throw new HotelError(evidence.status === 'signed-out' ? 'SIGNED_OUT' : evidence.code);
        return evidence;
    }
    /** The bounded owned-tab human sign-in. When this invocation already spent its one human fallback
     * no layer remains: the target stops with the fixed outcome of the fresh evidence that needed
     * recovery (`exhausted`). */
    private async human(salt: string, exhausted: HotelError['code']): Promise<Authenticated> {
        if (this.operation.purpose === 'search') throw new ConnectorError('unauthorized-action');
        if (!this.invocation.takeHuman()) throw new HotelError(exhausted);
        this.note({step: 'human', reason: exhausted as HumanReason});
        const marriott = this.operation.snapshot.source === 'marriott';
        // Marriott can sign itself in while its tab is being prepared. Read a full fresh proof
        // before asking for human input, under the preparation step's same fixed end. Its
        // non-presentable landing (4c) also goes through this proof without a human wait.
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
    /** The one human phase. Its 600 s window is fixed immediately before the one readiness notification
     * and the working clock stands still until it ends (restored in `finally`). Inside it: the owned
     * tab's wait, then a fresh non-navigating proof; a positive proof accepted before the window's end
     * authenticates. Otherwise the phase continues on the live tab and document: another wait on the
     * same handle only when the proof found the session signed out and the tab, observed again, still
     * meets the presentation conditions; else a paced in-place proof. A `completed` or `closed` wait is
     * an observation, never proof or user cancellation; only `closed` forgets that exact handle, and its
     * replacement comes from the driver's existing owned preparation. Every step is capped by the fixed
     * end, whose actual expiry is `LOGIN_TIMEOUT`: a step that meets the end first (a full stability gap
     * that no longer fits) is retired with its mandatory cleanup, and the phase waits out the actual
     * remaining window, still subject to the caller's abort and the operation's own end. A connector
     * refusal, an authority, ownership, identity or cleanup failure, a terminal provider stop and the
     * caller's abort all end the phase with their own outcome. */
    private async manual(salt: string, first: HumanTab, marriott: boolean): Promise<Authenticated> {
        const end = this.operation.beginHuman();
        try {
            this.driver.humanWaiting?.();
            this.onHuman?.();
            let tab: HumanTab | undefined = first, wait = true;
            for (;;) {
                if (wait && tab) {
                    if (await this.operation.waitForHuman(tab) === 'closed') {
                        this.driver.humanClosed?.(tab);
                        tab = undefined;
                        await this.page(this.guard('human-preparation', end), async guard => { tab = await this.humanTab(marriott); guard.complete(); });
                        continue;
                    }
                }
                const proof = await this.manualProof(salt, end);
                if (proof !== 'unresolved' && proof.status === 'authenticated') {
                    // A proof is accepted only inside the window: no late success.
                    if (Date.now() >= end) throw this.operation.loginTimeout();
                    return proof;
                }
                wait = proof !== 'unresolved' && proof.status === 'signed-out' && tab !== undefined && await this.presentable(end);
                if (!wait) await this.pace(end);
            }
        } catch (error) {
            if (error instanceof HumanWindowReached) return await this.expiry(end);
            throw error;
        } finally { this.operation.endHuman(); }
    }
    /** One non-navigating progress proof of the phase. Only this proof's own step, pending at its own
     * 20 s page end with its cleanup settled, gave no answer yet (`unresolved`). Any other failure keeps
     * its outcome, including a page timeout that is not this step's own expiry and a connector,
     * authority, identity or cleanup failure that became the step's first cause. */
    private async manualProof(salt: string, end: number): Promise<Outcome | 'unresolved'> {
        const guard = this.guard('post-human', end);
        try { return await this.prove(salt, guard, undefined, true); }
        catch (error) {
            const own = isPageTimeout(error) && guard.state === 'stopped' && guard.cause === error && guard.expired() && guard.cleanupFailure === undefined
                && (error as HotelError).step?.startsWith(`page-${guard.kind}-`) === true;
            if (own) return 'unresolved';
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
            await this.operation.outsideLocks(signal => new Promise<void>(resolve => {
                const timer = setTimeout(resolve, left);
                signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, {once: true});
            }));
            this.operation.check();
        }
        this.operation.check();
        throw this.operation.loginTimeout();
    }
    /** The driver's positive presentation observation of the owned human tab (none: not presentable). */
    private presentable(end: number): Promise<boolean> {
        return this.page(this.guard('human-preparation', end), async guard => {
            const value = this.driver.humanPresentable ? await this.driver.humanPresentable(this.operation) : false;
            guard.complete();
            return value === true;
        });
    }
    /** The pause before the next in-place proof, never past the window's end or the caller's abort. */
    private async pace(end: number): Promise<void> {
        const ms = Math.min(manualPaceMs, end - Date.now());
        if (ms <= 0) return;
        await this.operation.outsideLocks(signal => new Promise<void>(resolve => {
            const timer = setTimeout(resolve, ms);
            signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, {once: true});
        }));
    }
    /** Positive signed-out evidence under exclusive authentication: at most one saved attempt. */
    private async signIn(salt: string): Promise<Authenticated> {
        // No saved layer left (vetoed, used, or none configured): no worker check or credential document.
        if (!this.credentials || !this.invocation.savedOpen()) {
            this.saved(!this.credentials ? 'skipped-no-credentials' : `skipped-${this.invocation.savedClosedBy() ?? 'vetoed'}`);
            return this.human(salt, 'SIGNED_OUT');
        }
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
            if (error instanceof HotelError && ['CREDENTIAL_WORKER_UPDATE_REQUIRED', 'CREDENTIAL_RECOVERY_UNAVAILABLE'].includes(error.code)) { this.saved('preparation-unavailable'); return this.human(salt, 'SIGNED_OUT'); }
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
                try { delivery = {outcome: await this.operation.outsideLocks((signal, end) => this.credentials!.invoke(ticket, signal, end)), ticket, dispatchedAt}; }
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
        try { mechanical = await this.operation.outsideLocks(() => this.credentials!.receipts.consume(ticket, dispatchedAt, this.operation.deadline)); }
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
        const proof = await this.prove(salt, settled);
        if (proof.status === 'authenticated') return proof;
        return this.human(salt, proof.status === 'human-required' && proof.code === 'VERIFICATION_REQUIRED' ? 'VERIFICATION_REQUIRED' : 'LOGIN_UNCONFIRMED');
    }
    /** `sessionLost` decides a signed-out final proof after authenticated work: it returns the value
     * to publish (a partial result that reports the session ending, nothing claimed after the
     * loss) or undefined to discard the work. No sign-in is retried inside the same work. */
    async run<T>(work: (operation: LocalHotelOperation) => Promise<T>, sessionLost?: (value: T) => T | undefined): Promise<T> {
        if (this.used) throw new ConnectorError('effect-unknown');
        this.used = true;
        this.invocation.assertOpen();
        const salt = randomBytes(32).toString('hex');
        // Every authentication-stage failure, including a network or site error of the initial
        // proof, is latched for the rest of the invocation; only the shared escalation is not.
        const latched = async <V>(step: () => Promise<V>): Promise<V> => {
            try { return await step(); }
            catch (error) { if (!(error instanceof InitialRecovery)) this.invocation.fail(error); throw error; }
        };
        await latched(async () => {
            let proof = await this.prove(salt, 'initial-proof');
            if (proof.status !== 'authenticated') {
                // A shared search escalates only on a completed nonauthenticated outcome; the fresh
                // exclusive proof then selects the layer under the unchanged invocation deadline.
                if (this.operation.purpose === 'search') throw new InitialRecovery();
                proof = proof.status === 'signed-out' ? await this.signIn(salt) : await this.human(salt, proof.code);
            }
            this.authenticated(proof);
            await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        });
        // No catch around original work or final proof: neither can enter recovery. A work
        // failure is the command's to report; a failed final proof ends this provider's part.
        const value = await this.operation.outsideLocks(() => work(this.operation));
        // The final session may belong to another member than the first: only a signed-in
        // session is required before publishing.
        return latched(async () => {
            const proof = await this.prove(salt, 'final-proof');
            const kept = proof.status === 'signed-out' ? sessionLost?.(value) : undefined;
            if (kept !== undefined) return kept;
            this.authenticated(proof);
            await this.operation.outsideLocks(() => this.driver.settle(this.operation));
            return value;
        });
    }
}
