/** Trusted installer API only. Not imported by ordinary connector dispatch or CLI
 * recovery. The installer/OS authenticates the two public endpoints before this
 * exchange; signatures prove possession, not trust-on-first-use over loopback. */
import * as s from '../schema.js';
import type {EndpointIdentity, EndpointPin, EndpointRole, PairingOffer, PairingAcceptance} from '../pairing.js';
import {ConnectorError, randomHex} from '../transport/wire.js';
import {canonical, digest, generateIdentity, identitySchema, localSchema, pinSchema, sign, validIdentity, verify, type IdentityStore, type LocalIdentity} from './crypto.js';
export interface InstallationAuthorization {mode: 'trusted-deliberate-installation'; installationId: string}
// Ruling 6: the exact stored hotelInstallationIdV1; 32-hex development records are incompatible.
const authorizationSchema = s.object({mode: s.literal('trusted-deliberate-installation'), installationId: s.installationId});
const offerSchema = s.object({mode: s.literal('credential-free-pairing'), version: s.literal(1), bootstrapId: s.id, endpoint: identitySchema, challenge: s.digest, expiresAt: s.timestamp});
export interface PairingSession {offer: PairingOffer; local: LocalIdentity; consumed: boolean}
export async function beginPairing(store: IdentityStore, role: EndpointRole, authorization: InstallationAuthorization, bootstrapId: string): Promise<PairingSession> {
    if (!authorizationSchema.check(authorization) || !s.id.check(bootstrapId)) throw new ConnectorError('unauthorized-action');
    const existing = await store.readIdentity();
    // Missing identity is generated ONLY here. Broken/changed state is never
    // repaired implicitly, including during ordinary deliberate upgrades.
    let local: LocalIdentity;
    if (existing === undefined) { local = await generateIdentity(role, authorization.installationId); await store.writeIdentity(local); }
    else {
        if (!localSchema.check(existing) || !await validIdentity(existing.identity) || existing.identity.role !== role || existing.identity.installationId !== authorization.installationId) throw new ConnectorError('pin-mismatch');
        local = existing;
    }
    return {local, consumed: false, offer: {mode: 'credential-free-pairing', version: 1, bootstrapId, endpoint: local.identity, challenge: randomHex(32), expiresAt: Date.now() + 60000}};
}
function transcript(connector: PairingOffer, worker: PairingOffer) {
    if (!offerSchema.check(connector) || !offerSchema.check(worker) || connector.endpoint.role !== 'connector' || worker.endpoint.role !== 'signed-worker' ||
        connector.bootstrapId !== worker.bootstrapId || connector.endpoint.installationId !== worker.endpoint.installationId || Math.min(connector.expiresAt, worker.expiresAt) <= Date.now()) throw new ConnectorError('access-denied');
    return {mode: 'credential-free-pairing' as const, version: 1 as const, bootstrapId: connector.bootstrapId, connector: connector.endpoint as EndpointIdentity<'connector'>, worker: worker.endpoint as EndpointIdentity<'signed-worker'>,
        connectorChallenge: connector.challenge, workerChallenge: worker.challenge};
}
export async function pairingSignature(session: PairingSession, peer: PairingOffer): Promise<string> {
    if (session.consumed) throw new ConnectorError('access-denied');
    const [c, w] = session.local.identity.role === 'connector' ? [session.offer, peer] : [peer, session.offer];
    return sign(session.local, 'pairing', {...transcript(c, w), transcriptDigest: await digest([c, w])});
}
export async function finishPairing(store: IdentityStore, session: PairingSession, peer: PairingOffer, connectorSignature: string, workerSignature: string,
    authorization: InstallationAuthorization, replacePin = false): Promise<PairingAcceptance> {
    if (!authorizationSchema.check(authorization) || authorization.installationId !== session.local.identity.installationId || session.consumed) throw new ConnectorError('unauthorized-action');
    session.consumed = true;
    const [c, w] = session.local.identity.role === 'connector' ? [session.offer, peer] : [peer, session.offer];
    const body = {...transcript(c, w), transcriptDigest: await digest([c, w])};
    if (!await validIdentity(c.endpoint) || !await validIdentity(w.endpoint) || !await verify(c.endpoint, 'pairing', body, connectorSignature) || !await verify(w.endpoint, 'pairing', body, workerSignature)) throw new ConnectorError('pin-mismatch');
    const pin: EndpointPin = {version: 1, local: session.local.identity, peer: peer.endpoint, pairingTranscriptDigest: body.transcriptDigest};
    const previous = await store.readPin();
    if (previous !== undefined && !replacePin && (!pinSchema.check(previous) || canonical(previous.peer) !== canonical(pin.peer) || canonical(previous.local) !== canonical(pin.local))) throw new ConnectorError('pin-mismatch');
    await store.writePin(pin);
    return {...body, connectorSignature, workerSignature};
}
/** chrome.storage.local stays authoritative; no ordinary caller can supply pins. */
export function connectorIdentityStore(storage: {get(key: string): Promise<Record<string, unknown>>; set(value: Record<string, unknown>): Promise<void>}): IdentityStore {
    const identity = 'hotel-credential-identity-v1', pin = 'hotel-credential-pin-v1';
    return {readIdentity: async () => (await storage.get(identity))[identity], readPin: async () => (await storage.get(pin))[pin],
        writeIdentity: value => storage.set({[identity]: value}), writePin: value => storage.set({[pin]: value})};
}
