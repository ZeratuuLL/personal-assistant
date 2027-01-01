/** How the signed worker reaches the extension for a prepared entry. Trust never rests on the
 * transport: every frame is signed or sealed between the pinned worker and connector identities.
 *
 * - Hotels: the source's own reserved credential listener on the hotel connector (discovery
 *   `sourceCredentialPorts`), so different chains never share a slot.
 * - Airlines: the harness's one-entry loopback relay (relay.ts), forwarded over its lane
 *   connection.
 * - The password route (`dispatch.route`): that relay for every source, forwarded to the password
 *   extension, with the pairing the dispatch names. It reads nothing of a browser installation. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createConnectorHost, type ConnectorHost} from '../../../browser-extension/src/hotel/connector/transport/host.js';
import {coreContract, credentialLaneCapability} from '../../../browser-extension/src/hotel/connector/core-contract.js';
import {ConnectorError, randomHex, sourceSlots, type ConnectorSite, type Discovery} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {hotelBridgeRoot, profilesRootOf} from '../../../hotel-state/src/bridge.js';
import {readConnectorDiscovery} from '../../../hotel-harness/src/connector/client-discovery.js';
import type {InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import {readAccountAssociation} from '../../../flight-harness/src/extension-binding.js';
import {fileIdentityStore, passwordIdentityDirectory, workerIdentityDirectory} from '../hotel-credential-channel/store.js';
import type {IdentityStore} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import type {PreparedDispatch} from './policy.js';
import type {PreparedPeer} from './recovery.js';
import {relayPreparedPeer} from './relay.js';
import {pinnedWorker} from './store.js';

const hotelSources = new Set<string>(['hilton', 'ihg', 'marriott']);
export const isHotelSource = (source: string): source is ConnectorSite => hotelSources.has(source);

/** A peer over a hotel connector's credential listener for one source. */
export async function hotelPreparedPeer(discovery: Discovery, token: string, source: ConnectorSite, deadline: number, signal: AbortSignal,
    hostFactory: typeof createConnectorHost = createConnectorHost): Promise<PreparedPeer> {
    const slots = sourceSlots(discovery, 'credential', source);
    // An older discovery has only the shared slot: the prepared route needs the source's own.
    if (!discovery.sourceCredentialPorts || slots.length !== 1) throw new ConnectorError('update-required');
    const host: ConnectorHost = await hostFactory({discovery, token, slot: slots[0]!, contract: coreContract,
        hello: {clientId: randomHex(), logicVersion: '1.0.0', protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: [credentialLaneCapability]}});
    try { await host.ready(deadline, signal); } catch (error) { await host.close().catch(() => {}); throw error; }
    return {exchange: (frame, exchangeSignal) => host.credentialExchange(frame, deadline, exchangeSignal), close: () => host.close()};
}

/** The worker's identity store for this entry: an existing joint pairing directory, read only. The
 * prepared route requires the joint worker/connector pairing the hotel connector establishes; an
 * installation without it (flight-only) is refused with `pairing-required`, and nothing is
 * enrolled. `installationId` can only select a pairing that already exists. */
export function preparedIdentity(target: InstallationTarget, installationId: string | undefined): IdentityStore {
    if (target.kind !== 'joint' || installationId === undefined) throw new ConnectorError('pairing-required');
    return existingPairing(workerIdentityDirectory(target, installationId));
}
/** The same for the password route: an existing pairing with the password extension, read only. */
export function passwordIdentity(installationId: string | undefined): IdentityStore {
    if (installationId === undefined) throw new ConnectorError('pairing-required');
    return existingPairing(passwordIdentityDirectory(installationId));
}
function existingPairing(directory: string): IdentityStore {
    if (!fs.lstatSync(directory, {throwIfNoEntry: false})?.isDirectory()) throw new ConnectorError('pairing-required');
    return fileIdentityStore(directory);
}
/** Password route, airlines: the account must be associated for the installation the accessor
 * named, as on the other route. Refused before the worker connects or reads the secret. */
function requireAssociation(directory: string, target: InstallationTarget, {source, profile}: PreparedDispatch['ticket']): void {
    if (isHotelSource(source)) return;
    let associated = false;
    try { associated = target.kind === 'joint' && !!readAccountAssociation(directory, source, profile, target.extensionId); } catch { /* unreadable or invalid */ }
    if (!associated) throw new ConnectorError('unauthorized-action');
}

/** More than one valid joint pairing exists, so none is chosen. It keeps the `pairing-required` wire
 * code (setup is needed either way) and carries the distinct value-free cause in `reason`. */
export class PairingAmbiguousError extends ConnectorError {
    readonly reason = 'pairing-ambiguous' as const;
    constructor() { super('pairing-required'); this.name = 'PairingAmbiguousError'; this.message = 'pairing-ambiguous'; }
}
/** The pre-dispatch pairing refusals the harness propagates as typed outcomes. */
export type PairingRefusal = 'pairing-required' | 'pairing-ambiguous';
/** Which pairing refusal an error is, if any. Both happen before any dispatch is published or the
 * accessor runs, so nothing was read or delivered. */
export function pairingRefusal(error: unknown): PairingRefusal | undefined {
    if (error instanceof PairingAmbiguousError) return 'pairing-ambiguous';
    return error instanceof ConnectorError && error.code === 'pairing-required' ? 'pairing-required' : undefined;
}

/** The one existing joint pairing for an airline prepared entry, read only. A directory under
 * `hotel-credential-worker/joint/` counts only when its public pin validates (`pinnedWorker`) and both
 * pinned identities name that directory's installationId. None (or a non-joint target) is
 * `pairing-required`; more than one is `PairingAmbiguousError`, with no tie-break. Nothing is
 * created or enrolled; the signed offer still proves the connected extension matches the pin. */
export async function selectJointPairing(target: InstallationTarget, root = path.join(workerIdentityDirectory(), 'joint')): Promise<string> {
    if (target.kind !== 'joint') throw new ConnectorError('pairing-required');
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(root, {withFileTypes: true}); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ConnectorError('pairing-required'); throw error; }
    const valid: string[] = [];
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
            const pin = await pinnedWorker(fileIdentityStore(path.join(root, entry.name)));
            if (pin.local.installationId === entry.name && pin.peer.installationId === entry.name) valid.push(entry.name);
        } catch { /* not a usable pairing */ }
    }
    if (valid.length > 1) throw new PairingAmbiguousError();
    if (valid.length === 0) throw new ConnectorError('pairing-required');
    return valid[0]!;
}

/** The production connect for a worker invocation. Hotels read the neutral same-name connection's
 * discovery (as the legacy sealed route does); airlines need the harness's relay. */
export function preparedConnect(directory: string, target: InstallationTarget, deadline: () => number):
    {identity(dispatch: PreparedDispatch): Promise<IdentityStore>; connect(dispatch: PreparedDispatch, signal: AbortSignal): Promise<PreparedPeer>} {
    let discovered: Promise<{discovery: Discovery; token: string}> | undefined;
    const discover = (profile: string) => discovered ??= readConnectorDiscovery(hotelBridgeRoot(profilesRootOf(directory), profile, target))
        .then(({discovery, connection}) => ({discovery, token: connection.token}));
    return {
        // Hotels: the connector's discovery names the installation. Airlines: the dispatch does.
        identity: async dispatch => dispatch.route === 'password' ? passwordIdentity(dispatch.installationId) : preparedIdentity(target, isHotelSource(dispatch.ticket.source) ? (await discover(dispatch.ticket.profile)).discovery.installationId : dispatch.installationId),
        connect: async (dispatch, signal) => {
            if (dispatch.route === 'password') requireAssociation(directory, target, dispatch.ticket);
            if (dispatch.route === 'password' || !isHotelSource(dispatch.ticket.source)) {
                if (!dispatch.relay) throw new ConnectorError('update-required');
                return relayPreparedPeer(dispatch.relay, Math.min(deadline(), dispatch.ticket.expiresAt));
            }
            const {discovery, token} = await discover(dispatch.ticket.profile);
            return hotelPreparedPeer(discovery, token, dispatch.ticket.source, Math.min(deadline(), dispatch.ticket.expiresAt), signal);
        },
    };
}
export const profilesRoot = () => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');
