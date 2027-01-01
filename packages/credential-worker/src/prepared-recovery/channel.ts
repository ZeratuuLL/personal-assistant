/** The harness's side of a prepared credential entry: M-account's `CredentialChannel` for the
 * airlines (flight-harness/src/account/credential-entry.ts) and H1's `HotelCredentialChannel`
 * (hotel-harness/src/connector/credential-entry.ts). It publishes the non-secret dispatch, runs the
 * accessor with the pinned `--credential prepared` route (the accessor reads the Keychain and starts
 * the signed worker), and turns the worker's signed receipt into the extension's mechanical status.
 * It never holds the secret or the identifier. Call `enter` outside the harness's own source/profile
 * lock: the accessor's target lock serializes the same source and profile. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {runAccessor, type AccessorResult} from '../../../credential-client/src/client.js';
import type {InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {CredentialChannel, CredentialEntryRequest, CredentialEntryResult} from '../../../flight-harness/src/account/credential-entry.js';
import type {HotelCredentialChannel, HotelCredentialEntryRequest, HotelCredentialEntryResult} from '../../../hotel-harness/src/connector/credential-entry.js';
import type {PreparedSource} from '../../../browser-extension/src/hotel/connector/credentials/prepared.js';
import {abandonPreparedDispatch, pinnedWorker, preparedCauseSlug, publishPreparedDispatch, takePreparedReceipt, type PinnedPublic, type PreparedCause} from './store.js';
import type {PreparedDispatch} from './policy.js';
import {openPreparedRelay, type RelayForward} from './relay.js';

/** Accessor results that come before any worker starts: nothing was read or delivered. */
const beforeWorker = new Set<AccessorResult>(['not-enrolled', 'vault-locked', 'access-denied', 'authorization-incomplete', 'profile-busy', 'invalid-input', 'unsupported',
    'accessor-invalid', 'accessor-update-required', 'migration-required', 'migration-incomplete', 'invalid-payload', 'interaction-required']);
export type PreparedEntryResult = CredentialEntryResult & {accessor?: AccessorResult; cause?: PreparedCause};
/** Starts the accessor for one entry and resolves with its one status line. `target` (set by
 * `accessorInvoke`) lets the channel find the pinned pair without another argument. */
export type PreparedInvoke = ((source: string, profile: string, signal: AbortSignal) => Promise<AccessorResult>) & {target?: InstallationTarget};
export interface PreparedChannelOptions {
    invoke: PreparedInvoke;
    /** The target profile directory; defaults to the standard browser-profiles layout. */
    directory?(source: string, profile: string): string;
    /** `password`: deliver to the password extension, for any source. `installationId` then names its
     * pairing and `relay` reaches it; both are required. Absent: the browser extension's route. */
    route?: 'password';
    /** Airlines: the existing joint pairing the worker should use (it can only select one). */
    installationId?: string;
    /** The pinned pair's public identities, which check every receipt. Defaults to the pin of the
     * existing joint pairing for the invoke's target, or of the password pairing on that route. */
    worker?(source: string, profile: string): Promise<PinnedPublic>;
    /** Airlines: forwards one worker frame over the harness's lane connection to the extension and
     * resolves with its answer. A loopback relay is opened for this one entry. */
    relay?: RelayForward;
    ttlMs?: number; now?(): number;
}
export const preparedTicketTtlMs = 90_000;
const appRoot = () => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant');
const profilesRoot = () => path.join(appRoot(), 'browser-profiles');

async function defaultWorker(options: PreparedChannelOptions, source: string, profile: string): Promise<PinnedPublic> {
    const target = options.invoke.target;
    if (target?.kind !== 'joint') throw new ConnectorError('pairing-required');
    const {isHotelSource, passwordIdentity, preparedIdentity} = await import('./transport.js');
    if (options.route === 'password') return pinnedWorker(passwordIdentity(options.installationId));
    let installationId = options.installationId;
    if (isHotelSource(source)) {
        const [{readConnectorDiscovery}, {hotelBridgeRoot}] = await Promise.all([import('../../../hotel-harness/src/connector/client-discovery.js'), import('../../../hotel-state/src/bridge.js')]);
        installationId = (await readConnectorDiscovery(hotelBridgeRoot(profilesRoot(), profile, target))).discovery.installationId;
    }
    return pinnedWorker(preparedIdentity(target, installationId));
}

export async function enterPrepared(options: PreparedChannelOptions, request: CredentialEntryRequest, signal: AbortSignal): Promise<PreparedEntryResult> {
    const now = options.now?.() ?? Date.now();
    const dispatch: PreparedDispatch = {version: 1, ticket: {version: 1, kind: 'prepared-fill', id: randomBytes(16).toString('hex'), source: request.source as PreparedSource, profile: request.profile,
        operation: request.operation, attempt: request.attempt, actionId: request.actionId, step: request.step, grant: request.grant, document: request.document,
        targets: request.prepared.targets, factsDigest: request.prepared.factsDigest, expiresAt: now + (options.ttlMs ?? preparedTicketTtlMs)},
    facts: request.prepared.facts, ...(options.route ? {route: options.route} : {}), ...(options.installationId ? {installationId: options.installationId} : {})};
    const directory = (options.directory ?? ((source, profile) => path.join(profilesRoot(), source, profile)))(request.source, request.profile);
    if (signal.aborted) throw new Error('cancelled');
    // A failure here leaves nothing published: the worker was not asked.
    const pinned = await (options.worker ?? ((source, profile) => defaultWorker(options, source, profile)))(request.source, request.profile);
    const relay = options.relay ? await openPreparedRelay(options.relay, signal) : undefined;
    const published: PreparedDispatch = relay ? {...dispatch, relay: {port: relay.port, token: relay.token}} : dispatch;
    try { publishPreparedDispatch(directory, published, now); }
    catch (error) { await relay?.close(); throw error; }
    try {
        let accessor: AccessorResult | undefined;
        try { accessor = await options.invoke(request.source, request.profile, signal); } catch { /* asked; outcome from the receipt alone */ }
        const receipt = await takePreparedReceipt(directory, dispatch.ticket, pinned);
        if (receipt) return {...receipt.result, ...(receipt.cause ? {cause: receipt.cause} : {}), ...(accessor ? {accessor} : {})};
        if (accessor === 'accessor-update-required') return {filled: false, submitted: 'not-dispatched', stage: 'update-required', accessor};
        if (accessor && beforeWorker.has(accessor)) return {filled: false, submitted: 'not-dispatched', stage: 'unavailable', accessor};
        return {filled: false, submitted: 'unknown', stage: 'no-receipt', ...(accessor ? {accessor} : {})};
    } finally { abandonPreparedDispatch(directory, published); await relay?.close(); }
}

export {pinnedWorker};

/** The production `invoke`: `recover SOURCE PROFILE --credential prepared` with the joint selector.
 * No ticket, path or secret is added; the worker finds the dispatch in the target profile. The
 * route is joint only: without a joint target the channel refuses with `pairing-required` before
 * anything is published. */
export function accessorInvoke(target: InstallationTarget | undefined): PreparedInvoke {
    return Object.assign((source: string, profile: string, signal: AbortSignal) =>
        runAccessor('recover', ['recover', source, profile, '--credential', 'prepared'], {signal, ...(target ? {target} : {})}), {target});
}

/** The harness's capability check before preparing an entry: the installed worker declares the
 * prepared route (`preparedRecovery: 1`, with the joint and protocol-4 keys). The accessor checks
 * the sealed manifest again before the Keychain read. */
export function requirePreparedWorker(manifestFile = installedManifest()): void { requireWorker(manifestFile, () => true); }
/** The same for the password route: the installed worker also declares `passwordRoute: 1`. An older
 * worker cannot read a dispatch that names a route, so check this before preparing an entry. */
export function requirePasswordWorker(manifestFile = installedManifest()): void { requireWorker(manifestFile, manifest => manifest.passwordRoute === 1); }
const installedManifest = () => path.join(appRoot(), 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
function requireWorker(manifestFile: string, declares: (manifest: {passwordRoute?: unknown}) => boolean): void {
    try {
        const fd = fs.openSync(manifestFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
            const st = fs.fstatSync(fd);
            if (!st.isFile() || st.uid !== process.getuid?.() || st.size > 4096) throw Error();
            const manifest = JSON.parse(fs.readFileSync(fd, 'utf8'));
            if (manifest.preparedRecovery !== 1 || manifest.jointRecovery !== 1 || manifest.accessorProtocol?.minimum !== 4 || manifest.accessorProtocol?.maximum !== 4 || !declares(manifest)) throw Error();
        } finally { fs.closeSync(fd); }
    } catch { throw new ConnectorError('update-required'); }
}

/** H1's hotel channel: the reserved attempt's ticket supplies the attempt and action IDs. */
export function hotelPreparedChannel(options: PreparedChannelOptions): HotelCredentialChannel {
    return {enter: async (request: HotelCredentialEntryRequest, signal) => {
        const result = await enterPrepared(options, {source: request.source, profile: request.profile, operation: 'recover', attempt: request.ticket.ticket.id, actionId: request.ticket.actionId,
            step: request.prepared.facts.password === null ? 'identifier' : request.prepared.facts.username === null ? 'password' : 'credentials',
            grant: request.grant, document: request.document, prepared: {targets: request.prepared.targets, facts: request.prepared.facts, factsDigest: request.prepared.factsDigest}}, signal);
        if (result.submitted === 'not-dispatched' && (result.accessor === 'not-enrolled' || result.accessor === 'vault-locked' || result.accessor === 'access-denied')) return {unavailable: result.accessor};
        // `cause`: the signed receipt's value-free reason no envelope was sent, as one trace slug.
        const entry: HotelCredentialEntryResult & {cause?: string} = {filled: result.filled, submitted: result.submitted, stage: result.stage,
            ...(result.cause ? {cause: preparedCauseSlug(result.cause)} : {})};
        return entry;
    }};
}

/** M-account's channel for one airline installation. */
export function preparedCredentialChannel(options: PreparedChannelOptions): CredentialChannel {
    return {enter: async (request, signal) => { const {filled, submitted, stage} = await enterPrepared(options, request, signal); return {filled, submitted, stage}; }};
}
