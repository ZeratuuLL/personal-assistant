import {beginPairing, finishPairing, pairingSignature} from '../../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore, LocalIdentity} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import type {EndpointPin, CredentialTicket} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
export function identityStore(): IdentityStore & {identity?: LocalIdentity; pin?: EndpointPin} {
    return {readIdentity: async function() {return structuredClone(this.identity);}, readPin: async function() {return structuredClone(this.pin);},
        writeIdentity: async function(value) {this.identity = structuredClone(value);}, writePin: async function(value) {this.pin = structuredClone(value);}};
}
export async function paired(installationId = randomHex(32)) {
    const connector = identityStore(), worker = identityStore(), authorization = {mode: 'trusted-deliberate-installation' as const, installationId};
    const bootstrapId = randomHex();
    const c = await beginPairing(connector, 'connector', authorization, bootstrapId), w = await beginPairing(worker, 'signed-worker', authorization, bootstrapId);
    const cs = await pairingSignature(c, w.offer), ws = await pairingSignature(w, c.offer);
    await finishPairing(connector, c, w.offer, cs, ws, authorization);
    await finishPairing(worker, w, c.offer, cs, ws, authorization);
    return {connector, worker, c, w, authorization, cs, ws};
}
export const ticket = (): CredentialTicket => ({version: 1, owner: {clientId: randomHex(), operationId: randomHex(), epoch: randomHex()},
    ticket: {kind: 'credential-ticket', id: randomHex()}, provider: 'hilton', actionId: randomHex(), correlationId: randomHex(), expiresAt: Date.now() + 20000});
