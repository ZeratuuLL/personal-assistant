import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {ownerSchema, type Handle, type OperationOwner, type Params} from '../../../browser-extension/src/hotel/connector/contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {CredentialStoreUnavailableReason} from '../credentials.js';
import {HotelError} from '../errors.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {ConnectorError} from './client.js';
import {LocalHotelOperation} from './operation.js';
import {ReceiptConsumer} from './receipts.js';
import {PageGuard, withPage, type PageKind} from './page-budget.js';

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
     * admission (`LocalHotelOperation.nativeDelivery`). Returns the specific unavailable
     * reason when the Keychain could not supply the credential; never interprets worker
     * status as authentication. */
    invoke(ticket: CredentialTicket, signal: AbortSignal, deadline: number): Promise<'dispatched' | CredentialStoreUnavailableReason>;
    receipts: ReceiptConsumer;
    /** Final prepared-context validation under the admitted permit, inside the preparation page step
     * and before reservation: the prepared credential document is still the current exact document.
     * Throws (and vetoes) when it is not; it never re-prepares or refunds anything. */
    validate?(): Promise<void>;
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

/** One provider/profile budget for an entire top-level invocation. It is deliberately
 * in-memory: independent commands start fresh, while handoffs and comparison stays share it.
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
    get savedVeto(): boolean { return this.vetoed; }
    fail(error: unknown): void { this.terminal ??= error; }
    assertOpen(): void { if (this.terminal !== undefined) throw this.terminal; }
}

/** A completed proof outcome, as the policy selects on it. */
type Outcome = Authenticated | {status: 'signed-out'} | {status: 'human-required'; code: 'VERIFICATION_REQUIRED' | 'SESSION_UNKNOWN'};
const challenged = (error: unknown) => error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED';

/** Request-scoped profile-session policy. Each instance runs original work at most once
 * and consumes the invocation's one saved slot and one human slot at most once. Every automated
 * page step it starts uses one shared page guard (contract 4b) whose restrictions set the
 * invocation's saved veto. */
export class HotelRecoveryPolicy {
    private used = false;
    constructor(private readonly operation: LocalHotelOperation, private readonly driver: AccountDriver, private readonly credentials: CredentialRecovery | undefined = undefined, private readonly invocation = new InvocationAuth()) {}
    private guard(kind: PageKind): PageGuard {
        return new PageGuard({kind, provider: this.operation.snapshot.source, operationEnd: this.operation.deadline, onRestrict: () => this.invocation.veto()});
    }
    /** One page step of this policy. The operation's own state revalidation around the step is page
     * work too (contract 4b: pre-call validation is inside the step), so it runs inside the guard and
     * retires with it at the fixed end; a completed step's closing revalidation still runs under the
     * operation's end. The step itself never starts after the end. */
    private page<T>(guard: PageGuard, step: (guard: PageGuard) => Promise<T>): Promise<T> {
        // The provider's own classification reaches the guard before the closing revalidation, so a
        // retiring step reports it rather than the page end it was recorded after.
        return withPage(guard, g => this.operation.outsideLocks(() => { g.live(); return step(g).catch((error: unknown) => { g.classified(error); throw error; }); }));
    }
    private validated(evidence: Authenticated, start: number): Authenticated {
        if (!ownerSchema.check(evidence.owner) || !isDeepStrictEqual(evidence.owner, this.operation.reference.owner) ||
            !Number.isSafeInteger(evidence.capturedAt) || evidence.capturedAt < start || evidence.capturedAt > Math.min(Date.now(), this.operation.deadline)) throw new HotelError('UNEXPECTED_RESPONSE');
        return immutableAccountSnapshot({status: 'authenticated', owner: evidence.owner, capturedAt: evidence.capturedAt});
    }
    /** One proof page step. Only a timely completed outcome leaves it; a challenge counts only when
     * the provider completed the step before throwing it. Completed unknowns and challenges set the
     * saved veto. */
    private async prove(salt: string, kind: PageKind | PageGuard): Promise<Outcome> {
        const guard = kind instanceof PageGuard ? kind : this.guard(kind);
        let start = Date.now(), evidence: AccountObservation;
        try { evidence = await this.page(guard, () => { start = Date.now(); return this.driver.prove(this.operation, salt); }); }
        catch (error) {
            if (challenged(error) && guard.state === 'completed') { this.invocation.veto(); return {status: 'human-required', code: 'VERIFICATION_REQUIRED'}; }
            throw error;
        }
        if (!evidence || typeof evidence !== 'object') throw new HotelError('UNEXPECTED_RESPONSE');
        if (evidence.status === 'authenticated') return this.validated(evidence, start);
        if (evidence.status === 'signed-out') {
            if (evidence.savedEligible === false) this.invocation.veto();
            return {status: 'signed-out'};
        }
        if (!['unavailable', 'context-changed'].includes(evidence.status)) throw new HotelError('UNEXPECTED_RESPONSE');
        this.invocation.veto();
        return {status: 'human-required', code: 'SESSION_UNKNOWN'};
    }
    private authenticated(evidence: Outcome): Authenticated {
        if (evidence.status !== 'authenticated') throw new HotelError(evidence.status === 'signed-out' ? 'SIGNED_OUT' : evidence.code);
        return evidence;
    }
    /** The bounded owned-tab human sign-in, then a fresh proof decides. When this invocation
     * already spent its one human fallback no layer remains: the target stops with the fixed
     * outcome of the fresh evidence that needed recovery (`exhausted`). */
    private async human(salt: string, exhausted: HotelError['code']): Promise<Authenticated> {
        if (this.operation.purpose === 'search') throw new ConnectorError('unauthorized-action');
        if (!this.invocation.takeHuman()) throw new HotelError(exhausted);
        const marriott = this.operation.snapshot.source === 'marriott';
        // Human preparation is its own page step after the legitimate selection above; the slot stays
        // consumed whatever happens. A positively non-presentable Marriott route (4c) is completed
        // as such and goes straight to the fresh proof, without presentation or a human wait.
        const tab = await this.page(this.guard('human-preparation'), async guard => {
            try { const value = await this.driver.humanTab(this.operation); guard.complete(); return value; }
            catch (error) { if (marriott && error instanceof HumanTabUnavailable) { guard.complete(); return undefined; } throw error; }
        });
        // Marriott only (Hilton/IHG keep a refused presentation terminal): the connector refuses to
        // present a sign-in tab that already left its sign-in page, and a wait can complete because
        // the tab redirected while being presented (a signed-in browser). Either way only a fresh
        // proof decides, and a negative one is an explicit unknown, never SIGNED_OUT.
        if (tab) {
            try { await this.operation.waitForHuman(tab); }
            catch (error) { if (!marriott || !(error instanceof ConnectorError && error.code === 'unauthorized-action')) throw error; }
        }
        // Human completion and a settled departure are not session proof; the fresh proof's page
        // step begins after the human window returned.
        const after = await this.prove(salt, 'post-human');
        if (marriott && after.status !== 'authenticated') throw new HotelError('SESSION_UNKNOWN');
        return this.authenticated(after);
    }
    /** Positive signed-out evidence under exclusive authentication: at most one saved attempt. */
    private async signIn(salt: string): Promise<Authenticated> {
        // No saved layer left (vetoed, used, or none configured): no worker check or credential document.
        if (!this.credentials || !this.invocation.savedOpen()) return this.human(salt, 'SIGNED_OUT');
        // Credential preparation is one page step: worker and document preparation (nested human-tab
        // preparation included), delivery admission and its final prepared-context validation, all
        // before reservation. Lane admission is no session evidence. The permit is released on every
        // path after it, as before.
        const preparation = this.guard('credential-preparation');
        let prepared: true | PreparedOutcome['outcome'];
        let start = Date.now();
        try {
            prepared = await this.page(preparation, async guard => {
                start = Date.now();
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
            if (error instanceof HotelError && ['CREDENTIAL_WORKER_UPDATE_REQUIRED', 'CREDENTIAL_RECOVERY_UNAVAILABLE'].includes(error.code)) return this.human(salt, 'SIGNED_OUT');
            throw error;
        }
        if (prepared !== true) {
            if (prepared.status === 'authenticated') return this.validated(prepared, start);
            this.invocation.veto();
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
        if (delivery === 'closed') return this.human(salt, 'SIGNED_OUT');
        if (delivery === 'receipt-invalid') return this.human(salt, 'LOGIN_UNCONFIRMED');
        const {outcome, ticket, dispatchedAt} = delivery;
        if (outcome !== 'dispatched') {
            if (outcome !== 'not-enrolled' && outcome !== 'vault-locked' && outcome !== 'access-denied') throw new ConnectorError('receipt-invalid');
            return this.human(salt, 'LOGIN_UNCONFIRMED');
        }
        // Native dispatch and receipt handling keep their own mechanical bounds: not page loading.
        let mechanical: Awaited<ReturnType<ReceiptConsumer['consume']>>;
        try { mechanical = await this.operation.outsideLocks(() => this.credentials!.receipts.consume(ticket, dispatchedAt, this.operation.deadline)); }
        catch (error) {
            if (error instanceof ConnectorError && error.code === 'receipt-invalid') return this.human(salt, 'LOGIN_UNCONFIRMED');
            throw error;
        }
        if (mechanical === 'unknown') return this.human(salt, 'LOGIN_UNCONFIRMED');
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
    async run<T>(work: (operation: LocalHotelOperation) => Promise<T>): Promise<T> {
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
        // failure is the comparison's to classify; a failed final proof ends this target.
        const value = await this.operation.outsideLocks(() => work(this.operation));
        // The final session may belong to another member than the first: only a signed-in
        // session is required before publishing.
        await latched(async () => {
            this.authenticated(await this.prove(salt, 'final-proof'));
            await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        });
        return value;
    }
}
