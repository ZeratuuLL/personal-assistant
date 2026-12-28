/** The extension's half of the sealed password delivery. The signed worker speaks this exact form
 * (`browser-extension/src/hotel/connector/credentials/{crypto,prepared}.ts` hold its half), so the
 * signed bytes, domains and field names may not change; `test/sealed.test.ts` holds both together.
 *
 * Local code relays two frames. The worker's signed hello names one ticket; the answer is a signed
 * one-use key. The envelope sealed to that key is opened once and its fields go to `fill`; the
 * answer is the signed result. The relay sees signatures and ciphertext only.
 *
 * One use, also across a stopped service worker: ticket and action are stored as used before a key
 * is offered, and the key itself is only in memory. Stopped before the envelope, the key is gone and
 * the envelope is refused; stopped during a fill, there is no answer and the outcome stays unknown.
 * In both cases the same ticket or action is refused from then on. */
import type {PasswordStore} from './store.js';

export type ChannelErrorCode = 'invalid-input' | 'timeout' | 'ownership-mismatch' | 'pin-mismatch' | 'pairing-required' | 'already-paired' | 'effect-unknown' | 'access-denied' | 'unauthorized-action';
/** Carries a fixed code only, never input or exception text. */
export class ChannelError extends Error { constructor(readonly code: ChannelErrorCode) { super(code); } }

// ---------- strict JSON shapes ----------
export type Check<T> = (value: unknown) => value is T;
export type Checked<C> = C extends Check<infer T> ? T : never;
export const text = (max: number, min = 1): Check<string> => (v): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
export const hexText = (max: number, min = max): Check<string> => (v): v is string => typeof v === 'string' && v.length >= min && v.length <= max && /^[a-f0-9]+$/.test(v);
export const oneOf = <const T extends readonly (string | number)[]>(...values: T): Check<T[number]> => (v): v is T[number] => (values as readonly unknown[]).includes(v);
export const timestamp: Check<number> = (v): v is number => Number.isSafeInteger(v) && Number(v) > 0;
export const shape = <S extends Record<string, Check<unknown>>>(fields: S): Check<{[K in keyof S]: Checked<S[K]>}> =>
    (v): v is {[K in keyof S]: Checked<S[K]>} => typeof v === 'object' && v !== null && !Array.isArray(v) &&
        Object.keys(v).length === Object.keys(fields).length && Object.entries(fields).every(([name, check]) => Object.hasOwn(v, name) && check((v as Record<string, unknown>)[name]));
export const id = hexText(32), key = hexText(64), signature = hexText(128);

// ---------- identities and signatures ----------
const endpointFields = {installationId: key, signingPublicKey: key, sealingPublicKey: key, keyId: key};
const connectorEndpoint = shape({role: oneOf('connector'), ...endpointFields});
export const workerEndpoint = shape({role: oneOf('signed-worker'), ...endpointFields});
export type ConnectorEndpoint = Checked<typeof connectorEndpoint>;
export type WorkerEndpoint = Checked<typeof workerEndpoint>;
const identity = shape({identity: connectorEndpoint, signingPrivateKey: hexText(256, 96)});
export type Identity = Checked<typeof identity>;
/** Public keys only. The worker holds the same pin with `local` and `peer` exchanged. */
const pin = shape({version: oneOf(1), local: connectorEndpoint, peer: workerEndpoint, pairingTranscriptDigest: key});
export type Pin = Checked<typeof pin>;

export const hex = (bytes: ArrayBuffer | Uint8Array): string => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
export const unhex = (value: string): Uint8Array<ArrayBuffer> => Uint8Array.from(value.match(/../g) ?? [], n => parseInt(n, 16));
export const randomHex = (bytes: number): string => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
    return JSON.stringify(value);
};
const bytes = (domain: string, value: unknown) => new TextEncoder().encode(domain + '\n' + canonical(value));
export const digest = async (value: unknown): Promise<string> => hex(await crypto.subtle.digest('SHA-256', bytes('hotels-credentials-v1/digest', value)));
export async function sign(local: Identity, domain: string, value: unknown): Promise<string> {
    const k = await crypto.subtle.importKey('pkcs8', unhex(local.signingPrivateKey), 'Ed25519', false, ['sign']);
    return hex(await crypto.subtle.sign('Ed25519', k, bytes('hotels-credentials-v1/' + domain, value)));
}
export async function verify(endpoint: ConnectorEndpoint | WorkerEndpoint, domain: string, value: unknown, proof: string): Promise<boolean> {
    try {
        const k = await crypto.subtle.importKey('raw', unhex(endpoint.signingPublicKey), 'Ed25519', false, ['verify']);
        return await crypto.subtle.verify('Ed25519', k, unhex(proof), bytes('hotels-credentials-v1/' + domain, value));
    } catch { return false; }
}
export async function validEndpoint({keyId, ...rest}: ConnectorEndpoint | WorkerEndpoint): Promise<boolean> { return keyId === await digest(rest); }
/** The stored identity, or undefined before the first pairing. */
export async function readIdentity(store: PasswordStore): Promise<Identity | undefined> {
    const local = await store.readIdentity();
    if (local === undefined) return undefined;
    if (!identity(local) || !await validEndpoint(local.identity)) throw new ChannelError('pin-mismatch');
    return local;
}
/** The identity and the pinned worker, which must belong together. */
export async function readPinned(store: PasswordStore): Promise<{local: Identity; pin: Pin}> {
    const [local, pinned] = await Promise.all([readIdentity(store), store.readPin()]);
    if (local === undefined || pinned === undefined) throw new ChannelError('pairing-required');
    if (!pin(pinned) || canonical(pinned.local) !== canonical(local.identity) || pinned.peer.installationId !== local.identity.installationId || !await validEndpoint(pinned.peer)) throw new ChannelError('pin-mismatch');
    return {local, pin: pinned};
}

// ---------- the delivery ----------
/** What a step releases, sorted. */
const released = {identifier: ['username'], password: ['password'], credentials: ['password', 'username']} as const;
/** `grant`, `document` and `targets` are the handles this extension's `prepare` gave out. Which
 * sites, profiles and operations exist is not decided here, so those are plain text. */
const ticket = shape({version: oneOf(1), kind: oneOf('prepared-fill'), id, source: text(32), profile: text(32), operation: text(32), attempt: text(64), actionId: text(64),
    step: oneOf('identifier', 'password', 'credentials'), grant: id, document: id, targets: id, factsDigest: key, expiresAt: timestamp});
export type Ticket = Checked<typeof ticket>;
const hello = shape({type: oneOf('prepared-hello'), ticket, workerKeyId: key, connectorKeyId: key, nonce: key, signature});
export type Hello = Checked<typeof hello>;
export interface Offer {type: 'prepared-key'; hello: Hello; ephemeralPublicKey: string; nonce: string; signature: string}
const envelope = shape({type: oneOf('prepared-envelope'), ticket, senderKeyId: key, recipientKeyId: key, ephemeralPublicKey: key, nonce: hexText(24), ciphertext: hexText(12000, 32), signature});
export interface Secret {username?: string; password?: string}
/** One authorized fill. `secret` holds exactly the fields of the ticket's step and is emptied when
 * the fill settles. */
export interface FillRequest {grant: string; document: string; targets: string; factsDigest: string; actionId: string; expiresAt: number; secret: Secret}
export interface FillResult {filled: boolean; submitted: 'dispatched' | 'not-dispatched' | 'unknown'; stage: 'refused' | 'suppressed' | 'changed' | 'fill' | 'check' | 'submit' | 'done'}
export type Fill = (request: FillRequest) => Promise<FillResult>;
export interface Ack {type: 'prepared-ack'; ticket: Ticket; result: FillResult; completedAt: number; signature: string}

const context = (domain: string, value: unknown) => bytes('prepared-credentials-v1/' + domain, value);
const unsigned = <T extends {signature: string}>({signature: _, ...rest}: T): Omit<T, 'signature'> => rest;
async function sessionKey(privateKey: CryptoKey, publicKey: string, offer: Offer): Promise<CryptoKey> {
    const peer = await crypto.subtle.importKey('raw', unhex(publicKey), 'X25519', false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({name: 'X25519', public: peer}, privateKey, 256));
    try {
        const k = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
        return await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(await crypto.subtle.digest('SHA-256', context('salt', offer))), info: context('session', offer.hello)},
            k, {name: 'AES-GCM', length: 256}, false, ['decrypt']);
    } finally { shared.fill(0); }
}
function secretOf(plaintext: Uint8Array, step: Ticket['step']): Secret {
    const value = JSON.parse(new TextDecoder().decode(plaintext)) as Secret;
    if (Object.keys(value).sort().join() !== released[step].join() || !Object.entries(value).every(([name, v]) => text(name === 'username' ? 1024 : 4096)(v))) throw new Error();
    return value;
}

/** One per service worker, for all sites: it holds the keys that were offered and not yet used. */
export class SealedChannel {
    private readonly offered = new Map<string, {offer: Offer; privateKey: CryptoKey}>();
    constructor(private readonly store: PasswordStore, private readonly now: () => number = Date.now) {}
    /** Answers one frame of the worker. `site.source` is the site whose connection carried it, never
     * one read from the frame. */
    async handle(frame: unknown, site: {source: string; fill: Fill}): Promise<Offer | Ack> {
        const pinned = await readPinned(this.store);
        if (hello(frame)) return this.offer(frame, site.source, pinned);
        if (!envelope(frame)) throw new ChannelError('invalid-input');
        const held = this.offered.get(frame.ticket.id);
        if (!held) throw new ChannelError('effect-unknown');
        this.offered.delete(frame.ticket.id); // Used up even when the envelope is wrong.
        const {offer, privateKey} = held, granted = offer.hello.ticket, {ciphertext, signature: proof, ...header} = frame;
        this.live(granted);
        if (canonical(frame.ticket) !== canonical(granted) || granted.source !== site.source || frame.senderKeyId !== pinned.pin.peer.keyId || frame.recipientKeyId !== pinned.pin.local.keyId ||
            !await verify(pinned.pin.peer, 'prepared-envelope', {body: unsigned(frame), offer}, proof)) throw new ChannelError('pin-mismatch');
        let plaintext: Uint8Array | undefined, secret: Secret | undefined;
        try {
            try {
                plaintext = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: unhex(frame.nonce), additionalData: context('envelope', {header, offer})}, await sessionKey(privateKey, frame.ephemeralPublicKey, offer), unhex(ciphertext)));
                secret = secretOf(plaintext, granted.step);
            } catch { throw new ChannelError('access-denied'); }
            const {grant, document, targets, factsDigest, actionId, expiresAt} = granted;
            const result = await site.fill({grant, document, targets, factsDigest, actionId, expiresAt, secret});
            const body = {type: 'prepared-ack' as const, ticket: granted, result, completedAt: this.now()};
            return {...body, signature: await sign(pinned.local, 'prepared-ack', body)};
        } finally {
            plaintext?.fill(0);
            if (secret?.username !== undefined) secret.username = '';
            if (secret?.password !== undefined) secret.password = '';
        }
    }
    private async offer(frame: Hello, source: string, pinned: {local: Identity; pin: Pin}): Promise<Offer> {
        this.live(frame.ticket);
        if (frame.ticket.source !== source) throw new ChannelError('ownership-mismatch');
        if (frame.workerKeyId !== pinned.pin.peer.keyId || frame.connectorKeyId !== pinned.pin.local.keyId || !await verify(pinned.pin.peer, 'prepared-hello', unsigned(frame), frame.signature)) throw new ChannelError('pin-mismatch');
        if (!await this.store.claim(['ticket:' + frame.ticket.id, 'action:' + frame.ticket.actionId])) throw new ChannelError('effect-unknown');
        for (const [id, held] of this.offered) if (held.offer.hello.ticket.expiresAt <= this.now()) this.offered.delete(id);
        const pair = await crypto.subtle.generateKey('X25519', false, ['deriveBits']) as CryptoKeyPair;
        const body = {type: 'prepared-key' as const, hello: frame, ephemeralPublicKey: hex(await crypto.subtle.exportKey('raw', pair.publicKey)), nonce: randomHex(32)};
        const offer: Offer = {...body, signature: await sign(pinned.local, 'prepared-key-offer', body)};
        this.offered.set(frame.ticket.id, {offer, privateKey: pair.privateKey});
        return offer;
    }
    private live(value: Ticket): void { if (value.expiresAt <= this.now()) throw new ChannelError('timeout'); }
}
