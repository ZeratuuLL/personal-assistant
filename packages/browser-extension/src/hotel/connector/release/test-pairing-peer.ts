/** The test installation's side of the pairing exchange, in the installer's own process. The
 * extension gets its installation ID only in that exchange, and the signed worker would keep the
 * test pin where the installed extension's sign-in reads its own. This peer takes the worker's part
 * with an identity it generates and holds in memory: afterwards nothing can seal a credential for
 * the test extension. Only the public pin is saved. */
import path from 'node:path';
import {privateDirectory, encode, replacePrivate} from '../../../device/state.js';
import {testPinDirectory} from '../../../installation-target.js';
import {beginPairing, finishPairing, pairingSignature} from '../credentials/bootstrap.js';
import type {IdentityStore, LocalIdentity} from '../credentials/crypto.js';
import type {EndpointPin, PairingAcceptance} from '../pairing.js';
import {randomHex} from '../transport/wire.js';
import {pinsAgree, type IngressExchange} from './pairing-ingress.js';
import {PairingWorkerError} from './pairing-worker.js';

export type PairingPeer = (exchange: Pick<IngressExchange, 'begin' | 'sign' | 'finish'>) => Promise<PairingAcceptance>;

export function saveTestPin(pin: EndpointPin): void {
    const directory = testPinDirectory(pin.local.installationId), pins = path.dirname(directory);
    for (const item of [path.dirname(pins), pins, directory]) privateDirectory(item, true);
    replacePrivate(path.join(directory, 'pin.json'), encode(pin));
}

export const testPairingPeer = (save: (pin: EndpointPin) => void = saveTestPin): PairingPeer => async exchange => {
    let identity: LocalIdentity | undefined, pin: EndpointPin | undefined;
    const store: IdentityStore = {readIdentity: async () => identity, readPin: async () => pin,
        writeIdentity: async value => { identity = value; }, writePin: async value => { pin = value; }};
    const connector = await exchange.begin(randomHex());
    const authorization = {mode: 'trusted-deliberate-installation' as const, installationId: connector.endpoint.installationId};
    const session = await beginPairing(store, 'signed-worker', authorization, connector.bootstrapId);
    const workerSignature = await pairingSignature(session, connector);
    const connectorSignature = await exchange.sign(session.offer);
    // Verifies both signatures over the same transcript, as the signed worker does before it pins.
    const acceptance = await finishPairing(store, session, connector, connectorSignature, workerSignature, authorization);
    const accepted = await exchange.finish(workerSignature);
    if (!await pinsAgree(accepted, acceptance)) throw new PairingWorkerError('pins-disagree');
    save(pin!);
    return accepted;
};
