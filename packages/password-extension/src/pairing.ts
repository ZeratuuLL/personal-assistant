/** The one first pairing with the signed worker, in the messages of
 * `browser-extension/src/hotel/connector/credentials/bootstrap.ts`, which the worker's pairing mode
 * speaks. All material exchanged is public.
 *
 * The connection token alone must not be able to choose the worker this extension trusts. So each
 * pairing run (`local/pair.ts`) puts the digest of a fresh random code into the extension folder and
 * presents the code itself in its first message. The code works once, before it expires, for this extension and
 * build only, and only while no worker is pinned. A pin is never replaced.
 *
 * Order of a run: `pairing-begin` here, `begin` at the worker with this offer's installationId and
 * the same bootstrapId, `pairing-peer` here, `sign` and `finish` at the worker, `pairing-finish`
 * here last. A run that breaks off earlier leaves nothing pinned here, so a new run with a new
 * code completes it. */
import type {PasswordStore} from './store.js';
import {ChannelError, digest, hex, hexText, id, key, oneOf, randomHex, readIdentity, readPinned, shape, sign, signature, text, timestamp, validEndpoint, verify, workerEndpoint,
    type Checked, type ConnectorEndpoint, type Identity, type Pin, type WorkerEndpoint} from './sealed.js';

/** Written into the extension folder by the pairing run. `build` is the identity compiled into the
 * built extension, so a different loaded build refuses it. */
const authority = shape({version: oneOf(1), codeDigest: key, extensionId: text(32), build: key, expiresAt: timestamp});
export type PairingAuthority = Checked<typeof authority>;
/** `code` is 32 random bytes as hex. */
export const pairingCodeDigest = (code: string): Promise<string> => digest({passwordPairingCode: code});

const offerFields = {mode: oneOf('credential-free-pairing'), version: oneOf(1), bootstrapId: id, challenge: key, expiresAt: timestamp};
export interface ConnectorOffer {mode: 'credential-free-pairing'; version: 1; bootstrapId: string; endpoint: ConnectorEndpoint; challenge: string; expiresAt: number}
const workerOffer = shape({...offerFields, endpoint: workerEndpoint});
export type WorkerOffer = Checked<typeof workerOffer>;
export interface PairingAcceptance {mode: 'credential-free-pairing'; version: 1; bootstrapId: string; connector: ConnectorEndpoint; worker: WorkerEndpoint;
    connectorChallenge: string; workerChallenge: string; transcriptDigest: string; connectorSignature: string; workerSignature: string}
const begin = shape({kind: oneOf('pairing-begin'), bootstrapId: id, code: hexText(64)});
const peer = shape({kind: oneOf('pairing-peer'), offer: workerOffer});
const finish = shape({kind: oneOf('pairing-finish'), workerSignature: signature});
export type PairingRequest = Checked<typeof begin> | Checked<typeof peer> | Checked<typeof finish>;
export type PairingReply = {kind: 'pairing-offer'; offer: ConnectorOffer} | {kind: 'pairing-signature'; signature: string} | {kind: 'pairing-complete'; acceptance: PairingAcceptance};

/** The pin, for the installer to compare with the worker's, or undefined when not paired. */
export const pairedWith = async (store: PasswordStore): Promise<Pin | undefined> => await store.readPin() === undefined ? undefined : (await readPinned(store)).pin;

const offerMs = 60000;
type Transcript = Omit<PairingAcceptance, 'connectorSignature' | 'workerSignature'>;
interface Session {local: Identity; offer: ConnectorOffer; signed?: {worker: WorkerEndpoint; transcript: Transcript; connectorSignature: string; expiresAt: number}}
export interface PairingOptions {
    store: PasswordStore;
    /** This extension's own ID (`chrome.runtime.id`) and the build identity compiled into it. */
    extensionId: string; build: string;
    /** Reads the authority from the extension folder; undefined when there is none. */
    authority(): Promise<unknown>;
    now?: () => number;
}
/** One per service worker. The exchange is only in memory: stopped midway, it needs a new code. */
export class Pairing {
    private session: Session | undefined;
    private readonly now: () => number;
    constructor(private readonly options: PairingOptions) { this.now = options.now ?? Date.now; }
    async handle(request: unknown): Promise<PairingReply> {
        if (begin(request)) return {kind: 'pairing-offer', offer: await this.begin(request.bootstrapId, request.code)};
        const session = this.session;
        this.session = undefined; // Each message is answered once.
        if (peer(request) && session && !session.signed) {
            const signed = await this.sign(session, request.offer);
            this.session = {...session, signed};
            return {kind: 'pairing-signature', signature: signed.connectorSignature};
        }
        if (finish(request) && session?.signed) return {kind: 'pairing-complete', acceptance: await this.finish(session.signed, session.local, request.workerSignature)};
        throw new ChannelError('invalid-input');
    }
    private async begin(bootstrapId: string, code: string): Promise<ConnectorOffer> {
        const {store, extensionId, build} = this.options, granted = await this.options.authority();
        if (!authority(granted) || granted.extensionId !== extensionId || granted.build !== build || granted.codeDigest !== await pairingCodeDigest(code)) throw new ChannelError('unauthorized-action');
        if (granted.expiresAt <= this.now()) throw new ChannelError('timeout');
        if (await store.readPin() !== undefined) throw new ChannelError('already-paired');
        if (!await store.claim(['pairing:' + granted.codeDigest])) throw new ChannelError('unauthorized-action');
        let local = await readIdentity(store);
        if (!local) { local = await newIdentity(); await store.writeIdentity(local); }
        const offer: ConnectorOffer = {mode: 'credential-free-pairing', version: 1, bootstrapId, endpoint: local.identity, challenge: randomHex(32), expiresAt: Math.min(this.now() + offerMs, granted.expiresAt)};
        this.session = {local, offer};
        return offer;
    }
    private async sign({local, offer}: Session, theirs: WorkerOffer): Promise<NonNullable<Session['signed']>> {
        const expiresAt = Math.min(offer.expiresAt, theirs.expiresAt);
        if (theirs.bootstrapId !== offer.bootstrapId || theirs.endpoint.installationId !== local.identity.installationId || expiresAt <= this.now()) throw new ChannelError('access-denied');
        if (!await validEndpoint(theirs.endpoint)) throw new ChannelError('pin-mismatch');
        const transcript: Transcript = {mode: 'credential-free-pairing', version: 1, bootstrapId: offer.bootstrapId, connector: local.identity, worker: theirs.endpoint,
            connectorChallenge: offer.challenge, workerChallenge: theirs.challenge, transcriptDigest: await digest([offer, theirs])};
        return {worker: theirs.endpoint, transcript, connectorSignature: await sign(local, 'pairing', transcript), expiresAt};
    }
    private async finish({worker, transcript, connectorSignature, expiresAt}: NonNullable<Session['signed']>, local: Identity, workerSignature: string): Promise<PairingAcceptance> {
        if (expiresAt <= this.now()) throw new ChannelError('timeout');
        if (!await verify(worker, 'pairing', transcript, workerSignature)) throw new ChannelError('pin-mismatch');
        if (await this.options.store.readPin() !== undefined) throw new ChannelError('already-paired');
        await this.options.store.writePin({version: 1, local: local.identity, peer: worker, pairingTranscriptDigest: transcript.transcriptDigest} satisfies Pin);
        return {...transcript, connectorSignature, workerSignature};
    }
}
async function newIdentity(): Promise<Identity> {
    const signing = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
    // The worker's format requires a sealing key in every identity, but deliveries are sealed to a
    // fresh key per ticket. Its private half would have no use, so it is not kept.
    const sealing = await crypto.subtle.generateKey('X25519', false, ['deriveBits']) as CryptoKeyPair;
    const endpoint = {role: 'connector' as const, installationId: randomHex(32), signingPublicKey: hex(await crypto.subtle.exportKey('raw', signing.publicKey)), sealingPublicKey: hex(await crypto.subtle.exportKey('raw', sealing.publicKey))};
    return {identity: {...endpoint, keyId: await digest(endpoint)}, signingPrivateKey: hex(await crypto.subtle.exportKey('pkcs8', signing.privateKey))};
}
