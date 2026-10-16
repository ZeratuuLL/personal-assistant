import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {ownerSchema, type Handle, type OperationOwner, type Params} from '../../../browser-extension/src/hotel/connector/contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {automaticAttemptOpen} from '../../../hotel-state/src/auth-attempt.js';
import {credentialUnavailableError, type CredentialStoreUnavailableReason} from '../credentials.js';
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
     * unchanged native ABI, without any CLI file lock. Returns the specific unavailable
     * reason when the Keychain could not supply the credential; never interprets worker
     * status as authentication. */
    invoke(ticket: CredentialTicket, signal: AbortSignal, deadline: number): Promise<'dispatched' | CredentialStoreUnavailableReason>;
    receipts: ReceiptConsumer;
}
/** The policy's narrow escalation signal: a shared `search` operation saw validated
 * signed-out evidence before any work. Only this reopens the command as an exclusive
 * `authentication` operation (after confirmed cleanup). */
export class InitialSignedOut extends Error {
    constructor() { super('initial session signed out'); }
}

/** Request-scoped profile-session policy. Each instance runs original work at most once
 * and makes at most one saved-password attempt. Ordinary commands stop on anything but an
 * authenticated session; only explicit `auth login` (`mode: 'login'`) may bypass the
 * attempt interval and continue into the bounded human sign-in. */
export class HotelRecoveryPolicy {
    private used = false;
    constructor(private readonly operation: LocalHotelOperation, private readonly driver: AccountDriver, private readonly credentials?: CredentialRecovery, private readonly mode: 'session-first' | 'login' = 'session-first') {}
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
    /** Explicit login only: a proof whose driver reports human verification (a challenge) hands
     * over to the bounded human sign-in; ordinary commands keep the plain error. */
    private async proveOrHuman(salt: string): Promise<AccountObservation> {
        try { return await this.prove(salt); }
        catch (error) {
            if (this.mode === 'login' && this.operation.purpose !== 'search' && error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED') return this.human(salt);
            throw error;
        }
    }
    /** Explicit login only: the bounded owned-tab human sign-in, then a fresh proof decides. */
    private async human(salt: string): Promise<Authenticated> {
        if (this.mode !== 'login' || this.operation.purpose === 'search') throw new ConnectorError('unauthorized-action');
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
        const login = this.mode === 'login';
        if (!this.credentials) return this.human(salt);
        if (!login && !automaticAttemptOpen(this.operation.snapshot.attempt, Date.now())) throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
        try { await this.operation.outsideLocks(async () => this.credentials!.prepare?.()); }
        catch (error) {
            // Saved credentials unavailable before anything was reserved: login hands over to
            // the human sign-in; an ordinary command stops with nothing spent.
            if (login && error instanceof HotelError && ['CREDENTIAL_WORKER_UPDATE_REQUIRED', 'CREDENTIAL_RECOVERY_UNAVAILABLE'].includes(error.code)) return this.human(salt);
            throw error;
        }
        const ticket: CredentialTicket = immutableAccountSnapshot({version: 1, owner: this.operation.reference.owner, provider: this.operation.snapshot.source,
            ticket: {kind: 'credential-ticket', id: randomHex()}, actionId: randomHex(), correlationId: randomHex(), expiresAt: this.operation.deadline});
        // From here the slot is spent whatever happens: success, rejection, crash or timeout.
        await this.operation.reserveAttempt(ticket, login);
        const dispatchedAt = Date.now();
        let outcome: Awaited<ReturnType<CredentialRecovery['invoke']>>;
        try { outcome = await this.operation.outsideLocks((signal, end) => this.credentials!.invoke(ticket, signal, end)); }
        catch (error) {
            // A failed saved branch (an invalid native result) is terminal for ordinary commands;
            // explicit login continues to the human sign-in. Stops and lost authority stay terminal.
            if (login && error instanceof ConnectorError && error.code === 'receipt-invalid') return this.human(salt);
            throw error;
        }
        if (outcome !== 'dispatched') {
            if (login) return this.human(salt);
            if (outcome !== 'not-enrolled' && outcome !== 'vault-locked' && outcome !== 'access-denied') throw new ConnectorError('receipt-invalid');
            throw credentialUnavailableError(outcome);
        }
        let mechanical: Awaited<ReturnType<ReceiptConsumer['consume']>>;
        try { mechanical = await this.operation.outsideLocks(() => this.credentials!.receipts.consume(ticket, dispatchedAt, this.operation.deadline)); }
        catch (error) {
            // A missing or invalid receipt is terminal for the automated branch; never a replay.
            if (login && error instanceof ConnectorError && error.code === 'receipt-invalid') return this.human(salt);
            throw error;
        }
        // An unknown mechanical outcome is terminal for the automated branch as well: an ordinary
        // command stops before any proof or work; explicit login continues to the human sign-in.
        if (mechanical === 'unknown') {
            if (login) return this.human(salt);
            throw new HotelError('LOGIN_UNCONFIRMED');
        }
        this.driver.submitted?.();
        // Only a fresh read-only proof decides; no receipt or worker status authenticates.
        const proof = await this.proveOrHuman(salt);
        if (proof.status === 'authenticated') return proof;
        if (login) return this.human(salt);
        throw new HotelError('LOGIN_UNCONFIRMED');
    }
    async run<T>(work: (operation: LocalHotelOperation) => Promise<T>): Promise<T> {
        if (this.used) throw new ConnectorError('effect-unknown');
        this.used = true;
        // A fresh observation salt per operation, never from disk.
        const salt = randomBytes(32).toString('hex');
        let proof = await this.proveOrHuman(salt);
        if (proof.status === 'signed-out') {
            // A shared search never signs in: it closes and reopens as exclusive authentication.
            if (this.operation.purpose === 'search') throw new InitialSignedOut();
            proof = await this.signIn(salt);
        } else if (proof.status !== 'authenticated') {
            // Unknown or changed context is never credential eligibility.
            if (this.mode !== 'login') throw new HotelError('SESSION_UNKNOWN');
            proof = await this.human(salt);
        }
        this.authenticated(proof);
        await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        // No catch around original work or final proof: neither can enter recovery.
        const value = await this.operation.outsideLocks(() => work(this.operation));
        // The final session may belong to another member than the first: only a signed-in
        // session is required before publishing.
        this.authenticated(await this.prove(salt));
        await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        return value;
    }
}
