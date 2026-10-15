import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {validProof, type AccountProof} from '../../../browser-extension/src/account-protocol.js';
import {handleSchema, ownerSchema, type Handle, type OperationOwner, type Params} from '../../../browser-extension/src/hotel/connector/contract.js';
import type {CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../errors.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {ConnectorError} from './client.js';
import {LocalHotelOperation} from './operation.js';
import {ReceiptConsumer} from './receipts.js';

/** N6–N8 interpret N3's atomic observations. Throw fixed errors for malformed,
 * refused, mismatched or incomplete evidence; never turn exceptions into missing
 * sessions. These three missing states are validated provider outcomes only. */
export type AccountObservation = {status: 'signed-out' | 'unavailable' | 'context-changed'} |
    {status: 'authenticated'; owner: OperationOwner; proof: AccountProof; capturedAt: number;
        candidate: Handle & {kind: 'private-result'};
        /** Ruling 6: an explicitly equal alias of the operation's
         * `installationId` (the stored 64-hex `hotelInstallationIdV1`), never a
         * second identity. IHG evidence must carry it; any value present must be
         * identical. Bindings are written from the operation's value only. */
        legacyInstallationId?: string};
type Authenticated = Extract<AccountObservation, {status: 'authenticated'}>;
export interface AccountDriver {
    prove(operation: LocalHotelOperation, salt: string): Promise<AccountObservation>;
    /** Creates/reuses an owned sign-in tab. No fill readiness pin is required:
     * unknown/loading documents and same-origin reloads remain human-usable. */
    humanTab(operation: LocalHotelOperation): Promise<Params<'human.wait'>['tab']>;
    /** Confirm cleanup of account/consent resources before publishing proof or
     * clearing markers. Unconfirmed cleanup throws and keeps suppression. */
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
    /** N5 authorizes the ticket for this same exclusive browser operation and
     * invokes the unchanged native ABI without any CLI file lock. It must not
     * overwrite N4's suppression marker or interpret worker status as auth. */
    invoke(ticket: CredentialTicket, signal: AbortSignal, deadline: number): Promise<'dispatched' | 'credentials-unavailable'>;
    receipts: ReceiptConsumer;
}

/** Request-scoped policy ported from manual-resolution. No reauthorize/reset or
 * cache-resolution entry point. Each instance runs original work at most once. */
export class HotelRecoveryPolicy {
    private used = false;
    private submission = false;
    /** `onConsent` runs just before the binding confirmation page opens, so the caller can
     * tell the human to click Confirm there. */
    constructor(private readonly operation: LocalHotelOperation, private readonly driver: AccountDriver, private readonly credentials?: CredentialRecovery, private readonly mode: 'session-first' | 'manual' = 'session-first', private readonly onConsent?: () => void) {}
    private async prove(salt: string): Promise<AccountObservation> {
        const start = Date.now();
        const evidence = await this.operation.outsideLocks(() => this.driver.prove(this.operation, salt));
        if (!evidence || typeof evidence !== 'object') throw new HotelError('UNEXPECTED_RESPONSE');
        if (evidence.status === 'authenticated') {
            if (!validProof(evidence.proof) || evidence.proof.salt !== salt || !ownerSchema.check(evidence.owner) || !isDeepStrictEqual(evidence.owner, this.operation.reference.owner) ||
                !Number.isSafeInteger(evidence.capturedAt) || evidence.capturedAt < start || evidence.capturedAt > Math.min(Date.now(), this.operation.deadline) ||
                !handleSchema.check(evidence.candidate) || evidence.candidate.kind !== 'private-result') throw new HotelError('UNEXPECTED_RESPONSE');
            const binding = this.operation.snapshot.binding;
            if (binding && evidence.proof.identityDigest !== binding.identityDigest) throw new HotelError('IDENTITY_MISMATCH');
            const installationId = this.operation.installationId;
            if (!/^[a-f0-9]{64}$/.test(installationId) || evidence.legacyInstallationId !== undefined && evidence.legacyInstallationId !== installationId ||
                this.operation.snapshot.source === 'ihg' && (evidence.legacyInstallationId !== installationId ||
                binding && binding.source === 'ihg' && binding.installationId !== installationId)) throw new HotelError('PROFILE_MISMATCH');
        } else if (!['signed-out', 'unavailable', 'context-changed'].includes(evidence.status)) throw new HotelError('UNEXPECTED_RESPONSE');
        return immutableAccountSnapshot(evidence);
    }
    private authenticated(evidence: AccountObservation): Authenticated {
        if (evidence.status !== 'authenticated') throw new HotelError(evidence.status === 'signed-out' ? 'SIGNED_OUT' : 'SESSION_UNKNOWN');
        return evidence;
    }
    private async human(salt: string): Promise<Authenticated> {
        if (this.operation.purpose === 'search') throw new ConnectorError('unauthorized-action');
        const tab = await this.operation.outsideLocks(() => this.driver.humanTab(this.operation));
        try { await this.operation.waitForHuman(tab); }
        catch (error) {
            if (!(error instanceof ConnectorError && error.code === 'unauthorized-action')) throw error;
            // The connector refuses to present a sign-in tab that already left its sign-in page,
            // before or during presentation (e.g. it redirected because the browser is signed in).
            // Only a fresh proof decides; the redirect itself is neither sign-in nor sign-out.
            const raced = await this.prove(salt);
            if (raced.status !== 'authenticated') throw new HotelError('SESSION_UNKNOWN');
            return raced;
        }
        // Human completion and a settled departure are not account proof. For Marriott the wait can
        // also complete because the tab redirected during presentation (a signed-in browser), so a
        // negative proof after it is an explicit unknown, never SIGNED_OUT.
        const after = await this.prove(salt);
        if (this.operation.snapshot.source === 'marriott' && after.status !== 'authenticated') throw new HotelError('SESSION_UNKNOWN');
        return this.authenticated(after);
    }
    private async automatic(salt: string): Promise<Authenticated> {
        if (this.operation.suppressed || this.submission) throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
        if (!this.credentials) return this.human(salt);
        this.submission = true;
        await this.operation.armSuppression(salt);
        const dispatchedAt = Date.now();
        const ticket: CredentialTicket = immutableAccountSnapshot({version: 1, owner: this.operation.reference.owner, provider: this.operation.snapshot.source,
            ticket: {kind: 'credential-ticket', id: randomHex()}, actionId: randomHex(), correlationId: randomHex(), expiresAt: this.operation.deadline});
        const outcome = await this.operation.outsideLocks((signal, end) => this.credentials!.invoke(ticket, signal, end));
        if (outcome === 'credentials-unavailable') return this.human(salt);
        if (outcome !== 'dispatched') throw new ConnectorError('receipt-invalid');
        await this.operation.outsideLocks(() => this.credentials!.receipts.consume(ticket, dispatchedAt, this.operation.deadline));
        this.driver.submitted?.();
        const proof = await this.prove(salt);
        return proof.status === 'authenticated' ? proof : this.human(salt);
    }
    async run<T>(work: (operation: LocalHotelOperation) => Promise<T>): Promise<T> {
        if (this.used) throw new ConnectorError('effect-unknown');
        this.used = true;
        const initial = this.operation.snapshot;
        if (!initial.binding && this.operation.purpose !== 'binding') throw new ConnectorError('unauthorized-action');
        const salt = initial.binding?.salt ?? randomBytes(32).toString('hex');
        let proof = await this.prove(salt);
        // A suppressed profile never submits saved credentials again. An authenticated fresh
        // proof resolves it (an unbound one through the binding confirmation below); anything
        // else needs the owned human sign-in.
        if (proof.status !== 'authenticated') {
            if (this.operation.suppressed || this.mode === 'manual') proof = await this.human(salt);
            else if (proof.status === 'signed-out') {
                // Hilton/IHG have no unbound suppression format. Preserve that
                // contract and use human sign-in until a confirmed binding exists.
                proof = !initial.binding && initial.source !== 'marriott' ? await this.human(salt) : await this.automatic(salt);
            }
            else throw new HotelError('SESSION_UNKNOWN');
        }
        let verified = this.authenticated(proof), confirmed = false;
        if (!initial.binding) {
            if (this.operation.purpose !== 'binding') throw new ConnectorError('unauthorized-action');
            const nonce = randomHex();
            this.onConsent?.();
            const consent = await this.operation.call('consent.request', {provider: initial.source, candidate: verified.candidate, purpose: 'new-account-binding', nonce});
            if (consent.nonce !== nonce || consent.decision !== 'confirmed') throw new ConnectorError('cancelled');
            const after = this.authenticated(await this.prove(salt));
            if (!isDeepStrictEqual(after.proof, verified.proof) || after.legacyInstallationId !== verified.legacyInstallationId) throw new HotelError('IDENTITY_MISMATCH');
            verified = after;
            confirmed = true;
        }
        await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        await this.operation.commitVerified(verified.proof, confirmed);
        // No catch around original work or final proof: neither can enter recovery.
        // Cache reuse belongs inside work, after suppressed resolution, and has
        // no suppression-clearing method or authentication claim of its own.
        const value = await this.operation.outsideLocks(() => work(this.operation));
        const final = this.authenticated(await this.prove(salt));
        if (!isDeepStrictEqual(final.proof, verified.proof)) throw new HotelError('IDENTITY_MISMATCH');
        await this.operation.outsideLocks(() => this.driver.settle(this.operation));
        return value;
    }
}
