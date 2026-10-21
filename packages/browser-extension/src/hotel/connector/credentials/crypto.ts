/** Shared WebCrypto only: usable in MV3 and the signed Node worker. No CLI
 * credential API, discovery trust, key generation on recovery, or exception text. */
import * as s from '../schema.js';
import {ownerSchema, submissionStages} from '../contract.js';
import type {EndpointIdentity, EndpointPin, EndpointRole, SealedCredentialEnvelope, SubmissionReceipt} from '../pairing.js';
import {ConnectorError, randomHex} from '../transport/wire.js';

export const hex = (bytes: ArrayBuffer | Uint8Array): string => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
export const unhex = (value: string): Uint8Array<ArrayBuffer> => Uint8Array.from(value.match(/../g) ?? [], n => parseInt(n, 16));
const key = s.text(64, 64, /^[a-f0-9]{64}$/), signature = s.text(128, 128, /^[a-f0-9]{128}$/);
/** installationId is the stored 64-hex hotelInstallationIdV1 (Ruling 6), bound into keyId. */
export const identitySchema = s.object({role: s.enumeration(['connector', 'signed-worker']), installationId: s.installationId, signingPublicKey: key, sealingPublicKey: key, keyId: s.digest});
export const pinSchema = s.object({version: s.literal(1), local: identitySchema, peer: identitySchema, pairingTranscriptDigest: s.digest});
export const ticketSchema = s.object({version: s.literal(1), ticket: s.object({kind: s.literal('credential-ticket'), id: s.id}), owner: ownerSchema,
    provider: s.enumeration(['hilton', 'ihg', 'marriott']), actionId: s.id, correlationId: s.id, expiresAt: s.timestamp});
export const documentSchema = s.object({kind: s.literal('document'), id: s.id});
export const credentialSchema = s.object({username: s.text(1024, 1), password: s.text(4096, 1)});
export interface Secret {username: string; password: string}
export interface LocalIdentity {identity: EndpointIdentity; signingPrivateKey: string; sealingPrivateKey: string}
export interface IdentityStore {
    readIdentity(): Promise<unknown>;
    readPin(): Promise<unknown>;
    /** Only trusted installation calls these writes. Persist atomically. */
    writeIdentity(value: LocalIdentity): Promise<void>;
    writePin(value: EndpointPin): Promise<void>;
}
const privateKey = s.text(256, 96, /^[a-f0-9]+$/);
export const localSchema = s.object({identity: identitySchema, signingPrivateKey: privateKey, sealingPrivateKey: privateKey});
export const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
    return JSON.stringify(value);
};
const bytes = (domain: string, value: unknown) => new TextEncoder().encode('hotels-credentials-v1/' + domain + '\n' + canonical(value));
export async function digest(value: unknown): Promise<string> { return hex(await crypto.subtle.digest('SHA-256', bytes('digest', value))); }
export async function sign(local: LocalIdentity, domain: string, value: unknown): Promise<string> {
    const k = await crypto.subtle.importKey('pkcs8', unhex(local.signingPrivateKey), 'Ed25519', false, ['sign']);
    return hex(await crypto.subtle.sign('Ed25519', k, bytes(domain, value)));
}
export async function verify(identity: EndpointIdentity, domain: string, value: unknown, proof: string): Promise<boolean> {
    try {
        if (!identitySchema.check(identity) || !signature.check(proof)) return false;
        const k = await crypto.subtle.importKey('raw', unhex(identity.signingPublicKey), 'Ed25519', false, ['verify']);
        return await crypto.subtle.verify('Ed25519', k, unhex(proof), bytes(domain, value));
    } catch { return false; }
}
export function unsigned<T extends {signature: string}>(value: T): Omit<T, 'signature'> { const {signature: _, ...rest} = value; return rest; }
export async function validIdentity(value: unknown): Promise<boolean> {
    if (!identitySchema.check(value)) return false;
    const {keyId, ...rest} = value;
    return keyId === await digest(rest);
}
/** Validate both public identity digest and private-key correspondence. */
export async function validLocalIdentity(value: unknown): Promise<boolean> {
    if (!localSchema.check(value) || !await validIdentity(value.identity)) return false;
    try {
        const probe = randomHex();
        if (!await verify(value.identity, 'local-check', probe, await sign(value, 'local-check', probe))) return false;
        const k = await crypto.subtle.importKey('pkcs8', unhex(value.sealingPrivateKey), 'X25519', true, ['deriveBits']);
        const jwk = await crypto.subtle.exportKey('jwk', k);
        const raw = Uint8Array.from(atob(jwk.x!.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        return hex(raw) === value.identity.sealingPublicKey;
    } catch { return false; }
}
export async function generateIdentity(role: EndpointRole, installationId: string): Promise<LocalIdentity> {
    if (!s.installationId.check(installationId)) throw new ConnectorError('invalid-input');
    const signing = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
    const sealing = await crypto.subtle.generateKey('X25519', true, ['deriveBits']) as CryptoKeyPair;
    const identity = {role, installationId, signingPublicKey: hex(await crypto.subtle.exportKey('raw', signing.publicKey)), sealingPublicKey: hex(await crypto.subtle.exportKey('raw', sealing.publicKey))};
    return {identity: {...identity, keyId: await digest(identity)}, signingPrivateKey: hex(await crypto.subtle.exportKey('pkcs8', signing.privateKey)), sealingPrivateKey: hex(await crypto.subtle.exportKey('pkcs8', sealing.privateKey))};
}
export async function loadPinned(store: IdentityStore, role: EndpointRole): Promise<{local: LocalIdentity; pin: EndpointPin}> {
    const [local, pin] = await Promise.all([store.readIdentity(), store.readPin()]);
    if (local === undefined || pin === undefined) throw new ConnectorError('pairing-required');
    if (!localSchema.check(local) || !pinSchema.check(pin) || local.identity.role !== role || pin.peer.role === role ||
        pin.peer.installationId !== local.identity.installationId || canonical(local.identity) !== canonical(pin.local) ||
        !await validIdentity(pin.local) || !await validIdentity(pin.peer) || !await validLocalIdentity(local)) throw new ConnectorError('pin-mismatch');
    return structuredClone({local, pin});
}
export const helloSchema = s.object({type: s.literal('credential-hello'), ticket: ticketSchema, document: documentSchema,
    workerKeyId: s.digest, connectorKeyId: s.digest, nonce: s.digest, signature});
export type CredentialHello = s.Infer<typeof helloSchema>;
export const offerSchema = s.object({type: s.literal('credential-key'), hello: helloSchema, ephemeralPublicKey: key, nonce: s.digest, signature});
export type CredentialKeyOffer = s.Infer<typeof offerSchema>;
export const envelopeSchema = s.object({version: s.literal(1), suite: s.literal('X25519-HKDF-SHA256-AES256GCM-Ed25519'), ticket: ticketSchema,
    senderKeyId: s.digest, recipientKeyId: s.digest, ephemeralPublicKey: key, nonce: s.text(24, 24, /^[a-f0-9]{24}$/),
    ciphertext: s.text(62000, 32, /^[a-f0-9]+$/), signature});
export const ackSchema = s.object({type: s.literal('credential-ack'), ticket: ticketSchema, receiptId: s.id,
    completedAt: s.timestamp, mechanical: s.enumeration(['submitted', 'not-submitted', 'unknown']), stage: s.optional(s.enumeration(submissionStages)), signature});
export type CredentialAck = s.Infer<typeof ackSchema>;
export const receiptSchema = s.object({version: s.literal(1), receiptId: s.id, owner: ownerSchema, provider: s.enumeration(['hilton', 'ihg', 'marriott']),
    actionId: s.id, ticketId: s.id, workerKeyId: s.digest, connectorKeyId: s.digest, completedAt: s.timestamp,
    mechanical: s.enumeration(['submitted', 'not-submitted', 'unknown']), stage: s.optional(s.enumeration(submissionStages)), workerStatus: s.literal('failed'), signature});
export function liveTicket(ticket: unknown): void {
    if (!ticketSchema.check(ticket)) throw new ConnectorError('invalid-input');
    if (ticket.expiresAt <= Date.now()) throw new ConnectorError('timeout');
}
export async function ephemeral(): Promise<{privateKey: CryptoKey; publicKey: string}> {
    const pair = await crypto.subtle.generateKey('X25519', true, ['deriveBits']) as CryptoKeyPair;
    return {privateKey: pair.privateKey, publicKey: hex(await crypto.subtle.exportKey('raw', pair.publicKey))};
}
async function sealingKey(privateKey: CryptoKey, publicKey: string, offer: CredentialKeyOffer): Promise<CryptoKey> {
    const peer = await crypto.subtle.importKey('raw', unhex(publicKey), 'X25519', false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({name: 'X25519', public: peer}, privateKey, 256));
    try {
        const k = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
        return await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: unhex(await digest(offer)), info: bytes('session', offer.hello)}, k, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
    } finally { shared.fill(0); }
}
export async function seal(local: LocalIdentity, pin: EndpointPin, offer: CredentialKeyOffer, secret: Secret): Promise<SealedCredentialEnvelope> {
    if (!offerSchema.check(offer) || !credentialSchema.check(secret)) throw new ConnectorError('invalid-input');
    liveTicket(offer.hello.ticket);
    if (offer.hello.workerKeyId !== local.identity.keyId || offer.hello.connectorKeyId !== pin.peer.keyId ||
        !await verify(pin.peer, 'key-offer', unsigned(offer), offer.signature)) throw new ConnectorError('pin-mismatch');
    const pair = await ephemeral();
    const header = {version: 1 as const, suite: 'X25519-HKDF-SHA256-AES256GCM-Ed25519' as const, ticket: offer.hello.ticket,
        senderKeyId: local.identity.keyId, recipientKeyId: pin.peer.keyId, ephemeralPublicKey: pair.publicKey, nonce: randomHex(12)};
    const plaintext = new TextEncoder().encode(JSON.stringify(secret));
    try {
        const ciphertext = hex(await crypto.subtle.encrypt({name: 'AES-GCM', iv: unhex(header.nonce), additionalData: bytes('envelope', {header, offer})}, await sealingKey(pair.privateKey, offer.ephemeralPublicKey, offer), plaintext));
        const body = {...header, ciphertext};
        return {...body, signature: await sign(local, 'envelope', {body, offer})};
    } finally { plaintext.fill(0); }
}
export async function unseal(local: LocalIdentity, pin: EndpointPin, offer: CredentialKeyOffer, privateKey: CryptoKey, envelope: unknown): Promise<Secret> {
    if (!envelopeSchema.check(envelope)) throw new ConnectorError('invalid-input');
    liveTicket(envelope.ticket);
    if (canonical(envelope.ticket) !== canonical(offer.hello.ticket) || envelope.senderKeyId !== pin.peer.keyId || envelope.recipientKeyId !== local.identity.keyId ||
        !await verify(pin.peer, 'envelope', {body: unsigned(envelope), offer}, envelope.signature)) throw new ConnectorError('pin-mismatch');
    const {ciphertext, signature: _, ...header} = envelope;
    let plaintext: Uint8Array | undefined;
    try {
        plaintext = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: unhex(envelope.nonce), additionalData: bytes('envelope', {header, offer})}, await sealingKey(privateKey, envelope.ephemeralPublicKey, offer), unhex(ciphertext)));
        const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
        if (!credentialSchema.check(value)) throw Error();
        return value;
    } catch { throw new ConnectorError('access-denied'); }
    finally { plaintext?.fill(0); }
}
export async function signReceipt(local: LocalIdentity, value: Omit<SubmissionReceipt, 'signature'>): Promise<SubmissionReceipt> {
    return {...value, signature: await sign(local, 'receipt', value)};
}
