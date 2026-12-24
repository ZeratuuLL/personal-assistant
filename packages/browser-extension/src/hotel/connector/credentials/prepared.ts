/** The sealed credential channel for prepared targets (g0-contract.md section 6; plan-6-final,
 * "Credential entry"). Provider-neutral and shared by the flight lanes and the hotel connector.
 *
 * The harness prepares the targets on its ordinary grant (`credential.prepare`) and names them in a
 * non-secret ticket. The signed worker authorizes the facts against its per-source policy, then
 * signs a hello binding the ticket (lane source, grant, targets, facts digest, action, expiry). The
 * extension answers with a signed one-use ephemeral key; the worker seals exactly the targeted
 * fields to it; the extension unseals and hands them to the lane executor's `fillPrepared`, which
 * consumes the prepared handle once and compares the digest. The signed ack carries only the
 * executor's mechanical status.
 *
 * Trust is the existing worker/connector pairing (one installation's pinned identities): a relay
 * between the worker and the extension sees signatures and ciphertext only.
 *
 * Contract (K, plan-6-final row K):
 * - Route: the harness invokes `recover SOURCE PROFILE --credential prepared` with the joint
 *   selector. The accessor requires the worker's `preparedRecovery` capability before any lock or
 *   Keychain read (an older worker: `accessor-update-required`, never a legacy fallback) and passes
 *   the pair to the worker. Neither side infers the route from files; a missing dispatch fails
 *   closed.
 * - Keychain read order: as today, the accessor reads the Keychain and pipes the secret before the
 *   worker runs. "Before release" means before the worker reads that pipe. The worker reads it only
 *   after it has claimed the dispatch, authorized the facts (factsDigest = digest of the facts it
 *   authorized), and verified the pinned extension's live signed offer for this exact ticket
 *   (document, grant, targets, facts digest).
 * - Locks: the accessor's target lock serializes one source and profile. The prepared route takes
 *   no shared hotels lock; the joint connection is validated as a byte snapshot and compared again
 *   before delivery, so another source is never refused. The harness calls `enter` outside its own
 *   source/profile lock.
 * - Pairing: the prepared route requires the joint worker/connector pairing that the hotel
 *   connector establishes. An installation without it (flight-only) is refused with
 *   `pairing-required`; nothing is enrolled. A dispatch's installationId can only select an
 *   existing pairing, and the extension refuses a hello from any identity but its pinned worker.
 * - Transport: hotels use the source's own reserved credential listener; airlines use the
 *   harness's loopback TCP relay (one connection, one-use token, bounded lifetime), which forwards
 *   each frame over the lane. The lane passes its own source, never one from the frame.
 * - Receipts: the worker signs every receipt with its pinned identity, bound to the full ticket.
 *   Before an envelope is sent, the receipt is signed evidence that none was. After, an outcome is
 *   definitive only with the extension's verified signed ack inside it; otherwise there is no
 *   receipt and the harness reads `unknown`. */
import * as s from '../schema.js';
import {ConnectorError, randomHex} from '../transport/wire.js';
import {canonical, ephemeral, hex, loadPinned, sign, unhex, unsigned, verify, type IdentityStore, type LocalIdentity} from './crypto.js';
import type {EndpointPin} from '../pairing.js';
import type {FillRequest, FillResult} from '../../../primitives/credential.js';
import {sourceIds, type SourceId} from '../../../primitives/source-origins.js';

export const preparedSources: readonly SourceId[] = sourceIds;
export type PreparedSource = SourceId;
export const credentialSteps = ['identifier', 'password', 'credentials'] as const;
const handle = s.id;
const token = s.text(64, 1, /^[A-Za-z0-9-]+$/);
export const profileName = s.text(32, 1, /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/);
/** One prepared fill. `targets` and `grant` are the extension's own handles; `factsDigest` is the
 * digest `credential.prepare` returned. Nothing in it is secret. */
export const preparedTicketSchema = s.object({version: s.literal(1), kind: s.literal('prepared-fill'), id: handle, source: s.enumeration(preparedSources), profile: profileName,
    operation: s.text(32, 1, /^[a-z][a-z0-9-]*$/), attempt: token, actionId: token, step: s.enumeration(credentialSteps),
    grant: handle, document: handle, targets: handle, factsDigest: s.digest, expiresAt: s.timestamp});
export type PreparedTicket = s.Infer<typeof preparedTicketSchema>;
const signature = s.text(128, 128, /^[a-f0-9]{128}$/), key = s.text(64, 64, /^[a-f0-9]{64}$/);
export const preparedHelloSchema = s.object({type: s.literal('prepared-hello'), ticket: preparedTicketSchema, workerKeyId: s.digest, connectorKeyId: s.digest, nonce: s.digest, signature});
export type PreparedHello = s.Infer<typeof preparedHelloSchema>;
export const preparedOfferSchema = s.object({type: s.literal('prepared-key'), hello: preparedHelloSchema, ephemeralPublicKey: key, nonce: s.digest, signature});
export type PreparedOffer = s.Infer<typeof preparedOfferSchema>;
export const preparedEnvelopeSchema = s.object({type: s.literal('prepared-envelope'), ticket: preparedTicketSchema, senderKeyId: s.digest, recipientKeyId: s.digest,
    ephemeralPublicKey: key, nonce: s.text(24, 24, /^[a-f0-9]{24}$/), ciphertext: s.text(12000, 32, /^[a-f0-9]+$/), signature});
export type PreparedEnvelope = s.Infer<typeof preparedEnvelopeSchema>;
export const fillStages = ['refused', 'suppressed', 'changed', 'fill', 'check', 'submit', 'done'] as const;
export const fillResultSchema = s.object({filled: s.boolean, submitted: s.enumeration(['dispatched', 'not-dispatched', 'unknown']), stage: s.enumeration(fillStages)});
export const preparedAckSchema = s.object({type: s.literal('prepared-ack'), ticket: preparedTicketSchema, result: fillResultSchema, completedAt: s.timestamp, signature});
export type PreparedAck = s.Infer<typeof preparedAckSchema>;
/** The released fields: exactly those the ticket's step targets, nothing else. */
export interface ReleasedSecret {username?: string; password?: string}
const releasedSchema = s.schema<ReleasedSecret>(v => s.record(v) && Object.keys(v).every(k => k === 'username' || k === 'password') && Object.keys(v).length > 0 &&
    (v.username === undefined || s.text(1024, 1).check(v.username)) && (v.password === undefined || s.text(4096, 1).check(v.password)));
/** Which fields a step releases: the identifier alone, the password alone, or both. */
export const releasedFields = (step: PreparedTicket['step']): ('username' | 'password')[] =>
    step === 'identifier' ? ['username'] : step === 'password' ? ['password'] : ['username', 'password'];

const encode = (domain: string, value: unknown) => new TextEncoder().encode('prepared-credentials-v1/' + domain + '\n' + canonical(value));
export function liveTicket(ticket: unknown, now = Date.now()): asserts ticket is PreparedTicket {
    if (!preparedTicketSchema.check(ticket)) throw new ConnectorError('invalid-input');
    if (ticket.expiresAt <= now) throw new ConnectorError('timeout');
}
async function sessionKey(privateKey: CryptoKey, publicKey: string, offer: PreparedOffer): Promise<CryptoKey> {
    const peer = await crypto.subtle.importKey('raw', unhex(publicKey), 'X25519', false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({name: 'X25519', public: peer}, privateKey, 256));
    try {
        const k = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
        return await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(await crypto.subtle.digest('SHA-256', encode('salt', offer))), info: encode('session', offer.hello)},
            k, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
    } finally { shared.fill(0); }
}

// ---------- the worker's side ----------
export async function preparedHello(local: LocalIdentity, pin: EndpointPin, ticket: PreparedTicket): Promise<PreparedHello> {
    liveTicket(ticket);
    const body = {type: 'prepared-hello' as const, ticket, workerKeyId: local.identity.keyId, connectorKeyId: pin.peer.keyId, nonce: randomHex(32)};
    return {...body, signature: await sign(local, 'prepared-hello', body)};
}
/** The pinned extension's signed, live key offer for exactly this hello (and so for this ticket's
 * document, grant, targets and facts digest). The worker calls this before it reads the secret. */
export async function verifyPreparedOffer(pin: EndpointPin, hello: PreparedHello, offer: unknown, now = Date.now()): Promise<PreparedOffer> {
    if (!preparedOfferSchema.check(offer) || canonical(offer.hello) !== canonical(hello)) throw new ConnectorError('invalid-input');
    liveTicket(offer.hello.ticket, now);
    if (!await verify(pin.peer, 'prepared-key-offer', unsigned(offer), offer.signature)) throw new ConnectorError('pin-mismatch');
    return offer;
}
/** Verifies the extension's signed key offer for this hello again and seals exactly the released fields. */
export async function sealPrepared(local: LocalIdentity, pin: EndpointPin, hello: PreparedHello, input: unknown, secret: ReleasedSecret): Promise<PreparedEnvelope> {
    if (!releasedSchema.check(secret)) throw new ConnectorError('invalid-input');
    const offer = await verifyPreparedOffer(pin, hello, input);
    const wanted = releasedFields(hello.ticket.step);
    if (Object.keys(secret).sort().join(',') !== [...wanted].sort().join(',')) throw new ConnectorError('invalid-input');
    const pair = await ephemeral();
    const header = {type: 'prepared-envelope' as const, ticket: hello.ticket, senderKeyId: local.identity.keyId, recipientKeyId: pin.peer.keyId, ephemeralPublicKey: pair.publicKey, nonce: randomHex(12)};
    const plaintext = new TextEncoder().encode(JSON.stringify(secret));
    try {
        const ciphertext = hex(await crypto.subtle.encrypt({name: 'AES-GCM', iv: unhex(header.nonce), additionalData: encode('envelope', {header, offer})}, await sessionKey(pair.privateKey, offer.ephemeralPublicKey, offer), plaintext));
        const body = {...header, ciphertext};
        return {...body, signature: await sign(local, 'prepared-envelope', {body, offer})};
    } finally { plaintext.fill(0); }
}
/** The extension's signed mechanical status for exactly this ticket. Only the connector's public
 * identity is needed, so the harness can check the same ack inside the worker's receipt. */
export async function verifyPreparedAck(pin: {peer: EndpointPin['peer']}, ticket: PreparedTicket, ack: unknown): Promise<PreparedAck['result']> {
    if (!preparedAckSchema.check(ack) || canonical(ack.ticket) !== canonical(ticket) || !await verify(pin.peer, 'prepared-ack', unsigned(ack), ack.signature)) throw new ConnectorError('receipt-invalid');
    return ack.result;
}

// ---------- the extension's side ----------
/** The lane executor's fill (G0 `PrimitiveExecutor.fillPrepared`) for the lane the frame arrived on. */
export type PreparedFill = (request: FillRequest) => Promise<FillResult>;
interface Pending {offer: PreparedOffer; key: CryptoKey}
/** One channel per extension context. `handle` takes one frame from the worker (directly or relayed)
 * for the lane named by the transport and answers it. The ticket must name that lane's source, carry
 * the pinned worker's signature and be live and unused; only then is a key offered. The unsealed
 * fields go to the lane's `fillPrepared` and are cleared on return. */
export class PreparedCredentialChannel {
    private readonly pending = new Map<string, Pending>();
    private readonly used = new Set<string>();
    constructor(private readonly store: IdentityStore, private readonly now: () => number = Date.now) {}
    async handle(input: unknown, lane: {source: string; fill: PreparedFill}): Promise<PreparedOffer | PreparedAck> {
        const {local, pin} = await loadPinned(this.store, 'connector');
        if (preparedHelloSchema.check(input)) {
            const hello = structuredClone(input);
            liveTicket(hello.ticket, this.now());
            if (hello.ticket.source !== lane.source) throw new ConnectorError('ownership-mismatch');
            if (hello.workerKeyId !== pin.peer.keyId || hello.connectorKeyId !== local.identity.keyId || !await verify(pin.peer, 'prepared-hello', unsigned(hello), hello.signature)) throw new ConnectorError('pin-mismatch');
            // One key per ticket and per action, marked before any await.
            for (const used of [hello.ticket.id, 'action:' + hello.ticket.actionId]) if (this.used.has(used)) throw new ConnectorError('effect-unknown');
            if (this.used.size >= 65536) throw new ConnectorError('buffer-exhausted');
            this.used.add(hello.ticket.id); this.used.add('action:' + hello.ticket.actionId);
            for (const [id, value] of this.pending) if (value.offer.hello.ticket.expiresAt <= this.now()) this.pending.delete(id);
            if (this.pending.size >= 64) throw new ConnectorError('buffer-exhausted');
            const pair = await ephemeral();
            const body = {type: 'prepared-key' as const, hello, ephemeralPublicKey: pair.publicKey, nonce: randomHex(32)};
            const offer: PreparedOffer = {...body, signature: await sign(local, 'prepared-key-offer', body)};
            this.pending.set(hello.ticket.id, {offer, key: pair.privateKey});
            return offer;
        }
        if (!preparedEnvelopeSchema.check(input)) throw new ConnectorError('invalid-input');
        const envelope = structuredClone(input), pending = this.pending.get(envelope.ticket.id);
        if (!pending) throw new ConnectorError('effect-unknown');
        this.pending.delete(envelope.ticket.id); // Consumed even when invalid.
        const {offer} = pending, ticket = offer.hello.ticket;
        liveTicket(envelope.ticket, this.now());
        if (canonical(envelope.ticket) !== canonical(ticket) || ticket.source !== lane.source || envelope.senderKeyId !== pin.peer.keyId || envelope.recipientKeyId !== local.identity.keyId ||
            !await verify(pin.peer, 'prepared-envelope', {body: unsigned(envelope), offer}, envelope.signature)) throw new ConnectorError('pin-mismatch');
        const {ciphertext, signature: _signature, ...header} = envelope;
        let plaintext: Uint8Array | undefined, secret: ReleasedSecret | undefined;
        try {
            try {
                plaintext = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: unhex(envelope.nonce), additionalData: encode('envelope', {header, offer})}, await sessionKey(pending.key, envelope.ephemeralPublicKey, offer), unhex(ciphertext)));
                const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
                if (!releasedSchema.check(value) || Object.keys(value).sort().join(',') !== releasedFields(ticket.step).sort().join(',')) throw Error();
                secret = value;
            } catch { throw new ConnectorError('access-denied'); }
            const result = await lane.fill({grant: ticket.grant, document: ticket.document, targets: ticket.targets, factsDigest: ticket.factsDigest, actionId: ticket.actionId, expiresAt: ticket.expiresAt, secret});
            const reported = fillResultSchema.check(result) ? {filled: result.filled, submitted: result.submitted, stage: result.stage} : {filled: false, submitted: 'unknown' as const, stage: 'submit' as const};
            const body = {type: 'prepared-ack' as const, ticket, result: reported, completedAt: Math.max(1, this.now())};
            return {...body, signature: await sign(local, 'prepared-ack', body)};
        } finally {
            plaintext?.fill(0);
            if (secret) { if (secret.username !== undefined) secret.username = ''; if (secret.password !== undefined) secret.password = ''; }
        }
    }
}
