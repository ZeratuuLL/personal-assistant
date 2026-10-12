/** Interfaces only. N5 owns trusted bootstrap, pin persistence and crypto.
 * No credential payload is part of the ordinary CLI protocol. Bootstrap is
 * credential-free and allowed only by deliberate installation/re-pairing.
 */
import type {Handle, OperationOwner} from './contract.js';
import type {Provider} from './policy-schema.js';
export type EndpointRole = 'connector' | 'signed-worker';
export interface EndpointIdentity<R extends EndpointRole = EndpointRole> {
    role: R;
    /** The exact stored `hotelInstallationIdV1` (64 lowercase hex, Ruling 6). */
    installationId: string;
    signingPublicKey: string;
    sealingPublicKey: string;
    keyId: string;
}
export interface PairingOffer {
    mode: 'credential-free-pairing';
    version: 1;
    bootstrapId: string;
    endpoint: EndpointIdentity;
    challenge: string;
    expiresAt: number;
}
export interface PairingAcceptance {
    mode: 'credential-free-pairing';
    version: 1;
    bootstrapId: string;
    connector: EndpointIdentity<'connector'>;
    worker: EndpointIdentity<'signed-worker'>;
    connectorChallenge: string;
    workerChallenge: string;
    transcriptDigest: string;
    connectorSignature: string;
    workerSignature: string;
}
/** Each endpoint pins the other in its authoritative private store before use.
 * Missing/mismatched pins require deliberate re-pairing; discovery is not trust. */
export interface EndpointPin {
    version: 1;
    local: EndpointIdentity;
    peer: EndpointIdentity;
    pairingTranscriptDigest: string;
}
export interface CredentialTicket {
    version: 1;
    ticket: Handle & {kind: 'credential-ticket'};
    owner: OperationOwner;
    provider: Provider;
    actionId: string;
    correlationId: string;
    expiresAt: number;
}
/** Only the reserved worker↔connector lane carries this ciphertext. Bind every
 * routing field and both pinned key IDs into AAD and the signed transcript. */
export interface SealedCredentialEnvelope {
    version: 1;
    suite: 'X25519-HKDF-SHA256-AES256GCM-Ed25519';
    ticket: CredentialTicket;
    senderKeyId: string;
    recipientKeyId: string;
    ephemeralPublicKey: string;
    nonce: string;
    ciphertext: string;
    signature: string;
}
/** Mechanical evidence is not authentication and cannot authorize resubmission.
 * Atomically persisted, single-consumption, exact-operation and exact-action bound. */
export interface SubmissionReceipt {
    version: 1;
    receiptId: string;
    owner: OperationOwner;
    provider: Provider;
    actionId: string;
    ticketId: string;
    workerKeyId: string;
    connectorKeyId: string;
    completedAt: number;
    mechanical: 'submitted' | 'not-submitted' | 'unknown';
    workerStatus: 'failed';
    signature: string;
}
export interface BridgeChallenge {
    version: 1;
    listenerSlot: number;
    clientId: string;
    connectorNonce: string;
    clientNonce: string;
    transcriptDigest: string;
    proof: string; // HMAC of the domain-separated transcript; never the device token.
}
export interface ConnectorDiscoverySidecar {
    version: 1;
    installationId: string;
    release: string;
    build: string;
    ordinaryListeners: readonly {slot: number; port: number}[]; // exactly eight, loopback only
    credentialListener: {port: number};
    // Deliberately excludes endpoint pins and the unchanged v2 port/token record.
}
