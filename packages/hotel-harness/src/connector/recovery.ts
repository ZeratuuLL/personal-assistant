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

/** Provider drivers interpret the connector's atomic observations. Throw fixed errors for
 * malformed, refused or incomplete evidence; never turn exceptions into missing sessions.
 * A session proof says only that this profile's Chrome state is signed in: no provider
 * member is named, remembered or compared. */
export type AccountObservation = {status: 'signed-out' | 'unavailable' | 'context-changed'} |
    {status: 'authenticated'; owner: OperationOwner; capturedAt: number};
type Authenticated = Extract<AccountObservation, {status: 'authenticated'}>;
export interface AccountDriver {
    prove(operation: LocalHotelOperation, salt: string): Promise<AccountObservation>;
    /** Creates/reuses an owned sign-in tab. No fill readiness pin is required:
     * unknown/loading documents and same-origin reloads remain human-usable. */
    humanTab(operation: LocalHotelOperation): Promise<Params<'human.wait'>['tab']>;
    /** Confirm cleanup of account resources before original work and before publishing.
     * Unconfirmed cleanup throws. */
    settle(operation: LocalHotelOperation): Promise<void>;
    /** Told once a saved credential was mechanically submitted in the owned tab, before the
     * policy's next proof: the driver lets the site finish that sign-in in place instead of
     * navigating away from it. */
    submitted?(): void;
    /** Optional: the owned document a saved credential is filled into, once the site's login
     * form is ready. Without it the human sign-in tab's interactive document is used. */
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
}
/** The narrow escalation signal: shared admission could not positively prove a session.
 * Only this reopens the command as exclusive authentication after confirmed cleanup. */
export class InitialRecovery extends Error {
    constructor() { super('initial session needs authentication'); }
}

/** One provider/profile budget for an entire top-level invocation. It is deliberately
 * in-memory: independent commands start fresh, while handoffs and comparison stays share it. */
export class InvocationAuth {
    private saved = false;
    private human = false;
    private terminal: unknown;
    /** The saved layer is still available: unused, and no human fallback entered yet. */
    savedOpen(): boolean { return !this.saved && !this.human; }
    takeSaved(): boolean { if (!this.savedOpen()) return false; this.saved = true; return true; }
    takeHuman(): boolean { if (this.human) return false; this.human = true; return true; }
    fail(error: unknown): void { this.terminal ??= error; }
    assertOpen(): void { if (this.terminal !== undefined) throw this.terminal; }
}

/** Request-scoped profile-session policy. Each instance runs original work at most once
 * and consumes the invocation's one saved slot and one human slot at most once. */
export class HotelRecoveryPolicy {
    private used = false;
    constructor(private readonly operation: LocalHotelOperation, private readonly driver: AccountDriver, private readonly credentials: CredentialRecovery | undefined = undefined, private readonly invocation = new InvocationAuth()) {}
    private async prove(salt: string): Promise<AccountObservation> {
        const start = Date.now();
        const evidence = await this.operation.outsideLocks(() => this.driver.prove(this.operation, salt));
        if (!evidence || typeof evidence !== 'object') throw new HotelError('UNEXPECTED_RESPONSE');
        if (evidence.status === 'authenticated') {
            if (!ownerSchema.check(evidence.owner) || !isDeepStrictEqual(evidence.owner, this.operation.reference.owner) ||
                !Number.isSafeInteger(evidence.capturedAt) || evidence.capturedAt < start || evidence.capturedAt > Math.min(Date.now(), this.operation.deadline)) throw new HotelError('UNEXPECTED_RESPONSE');
            return immutableAccountSnapshot({status: 'authenticated', owner: evidence.owner, capturedAt: evidence.capturedAt});
        }
        if (!['signed-out', 'unavailable', 'context-changed'].includes(evidence.status)) throw new HotelError('UNEXPECTED_RESPONSE');
        return immutableAccountSnapshot({status: evidence.status});
    }
    private authenticated(evidence: AccountObservation): Authenticated {
        if (evidence.status !== 'authenticated') throw new HotelError(evidence.status === 'signed-out' ? 'SIGNED_OUT' : 'SESSION_UNKNOWN');
        return evidence;
    }
    /** The bounded owned-tab human sign-in, then a fresh proof decides. When this invocation
     * already spent its one human fallback no layer remains: the target stops with the fixed
     * outcome of the fresh evidence that needed recovery (`exhausted`). */
    private async human(salt: string, exhausted: HotelError['code']): Promise<Authenticated> {
        if (this.operation.purpose === 'search') throw new ConnectorError('unauthorized-action');
        if (!this.invocation.takeHuman()) throw new HotelError(exhausted);
        const tab = await this.operation.outsideLocks(() => this.driver.humanTab(this.operation));
        // Marriott only (Hilton/IHG keep a refused presentation terminal): the connector refuses to
        // present a sign-in tab that already left its sign-in page, and a wait can complete because
        // the tab redirected while being presented (a signed-in browser). Either way only a fresh
        // proof decides, and a negative one is an explicit unknown, never SIGNED_OUT.
        const marriott = this.operation.snapshot.source === 'marriott';
        try { await this.operation.waitForHuman(tab); }
        catch (error) { if (!marriott || !(error instanceof ConnectorError && error.code === 'unauthorized-action')) throw error; }
        // Human completion and a settled departure are not session proof.
        const after = await this.prove(salt);
        if (marriott && after.status !== 'authenticated') throw new HotelError('SESSION_UNKNOWN');
        return this.authenticated(after);
    }
    /** Positive signed-out evidence under exclusive authentication: at most one saved attempt. */
    private async signIn(salt: string): Promise<Authenticated> {
        // No saved layer left (or none configured): no worker check or credential document.
        if (!this.credentials || !this.invocation.savedOpen()) return this.human(salt, 'SIGNED_OUT');
        try { await this.operation.outsideLocks(async () => this.credentials!.prepare?.()); }
        catch (error) {
            if (error instanceof HotelError && ['CREDENTIAL_WORKER_UPDATE_REQUIRED', 'CREDENTIAL_RECOVERY_UNAVAILABLE'].includes(error.code)) return this.human(salt, 'SIGNED_OUT');
            throw error;
        }
        // Admission to the one native credential-delivery lane precedes the saved slot, the
        // ticket and its reservation. It is released after native settlement and the
        // post-invocation validation, before the receipt, fresh proof or any human fallback.
        await this.operation.admitCredential();
        let delivery: {outcome: Awaited<ReturnType<CredentialRecovery['invoke']>>; ticket: CredentialTicket; dispatchedAt: number} | 'closed' | 'receipt-invalid';
        try {
            if (!this.invocation.takeSaved()) delivery = 'closed';
            else {
                const ticket: CredentialTicket = immutableAccountSnapshot({version: 1, owner: this.operation.reference.owner, provider: this.operation.snapshot.source,
                    ticket: {kind: 'credential-ticket', id: randomHex()}, actionId: randomHex(), correlationId: randomHex(), expiresAt: this.operation.deadline});
                // From here the slot is spent whatever happens: success, rejection, crash or timeout.
                await this.operation.reserveAttempt(ticket);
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
        let mechanical: Awaited<ReturnType<ReceiptConsumer['consume']>>;
        try { mechanical = await this.operation.outsideLocks(() => this.credentials!.receipts.consume(ticket, dispatchedAt, this.operation.deadline)); }
        catch (error) {
            if (error instanceof ConnectorError && error.code === 'receipt-invalid') return this.human(salt, 'LOGIN_UNCONFIRMED');
            throw error;
        }
        if (mechanical === 'unknown') return this.human(salt, 'LOGIN_UNCONFIRMED');
        // A not-submitted receipt still reaches the driver (Marriott N4 records its settlement)
        // before the human layer; it never permits another saved attempt.
        this.driver.submitted?.();
        if (mechanical === 'not-submitted') return this.human(salt, 'LOGIN_UNCONFIRMED');
        // Only a fresh read-only proof decides; no receipt or worker status authenticates.
        let proof: AccountObservation;
        try { proof = await this.prove(salt); }
        catch (error) { if (error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED') return this.human(salt, 'VERIFICATION_REQUIRED'); throw error; }
        if (proof.status === 'authenticated') return proof;
        return this.human(salt, 'LOGIN_UNCONFIRMED');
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
            let proof: AccountObservation;
            try { proof = await this.prove(salt); }
            catch (error) {
                if (!(error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED')) throw error;
                if (this.operation.purpose === 'search') throw new InitialRecovery();
                proof = await this.human(salt, 'VERIFICATION_REQUIRED');
            }
            if (proof.status !== 'authenticated') {
                if (this.operation.purpose === 'search') throw new InitialRecovery();
                proof = proof.status === 'signed-out' ? await this.signIn(salt) : await this.human(salt, 'SESSION_UNKNOWN');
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
            this.authenticated(await this.prove(salt));
            await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        });
        return value;
    }
}
