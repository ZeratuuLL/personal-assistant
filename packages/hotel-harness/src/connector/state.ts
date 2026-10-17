import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {privateRead, type Connection} from '../../../browser-extension/src/install.js';
import {createAuthAttemptState, type AuthAttempt} from '../../../hotel-state/src/auth-attempt.js';
import {createHiltonState} from '../../../hotel-state/src/hilton.js';
import {createIhgState, type IhgRoute} from '../../../hotel-state/src/ihg.js';
import {createMarriottState, type MarriottPublicRoute} from '../../../hotel-state/src/marriott.js';
import {HotelError} from '../errors.js';
import {Sessions, validate} from '../session.js';
import type {HotelSource} from '../sources.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {bounds} from '../../../browser-extension/src/hotel/connector/contract.js';
import {connectorSidecarName, readConnectorDiscovery} from './client-discovery.js';
import {admitCredentialDelivery, type CredentialPermit} from './credential-admission.js';

const error = (code: ConstructorParameters<typeof HotelError>[0]) => new HotelError(code);
const hilton = createHiltonState(error), ihg = createIhgState(error), marriott = createMarriottState(error), attempts = createAuthAttemptState(error);
type Route = IhgRoute | MarriottPublicRoute;
/** Private, in-memory continuity snapshot. Never serialize this into a result or
 * checkout: connection includes the unchanged device token. */
export interface LocalStateSnapshot {
    source: HotelSource;
    profile: string;
    transportProfile: string;
    connectionRoot: string;
    connection: Connection;
    route?: Route;
    discovery?: string;
    /** The common saved-password reservation record (ticket evidence, never an account or hold). */
    attempt?: AuthAttempt;
}

// Check before Sessions.ensure can create a profile or lock directory. Resolve
// ancestors too, so a symlink to a checkout cannot disguise private state.
export function assertExternalHotelState(root: string): void {
    if (!path.isAbsolute(root) || path.resolve(root) !== root) throw new HotelError('PROFILE_MISMATCH');
    let ancestor = root;
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    for (let current = fs.realpathSync(ancestor);;) {
        if (current !== fs.realpathSync(os.homedir()) && fs.existsSync(path.join(current, '.git'))) throw new HotelError('PROFILE_MISMATCH');
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
}

/** The discovery record of a raw sidecar read, or undefined when absent or unparsable. */
function sidecarDiscovery(raw: string | undefined): unknown {
    try {return raw === undefined ? undefined : (JSON.parse(raw) as {discovery?: unknown}).discovery;} catch {return undefined;}
}
/** How a transaction meets credential admission: the caller's original absolute deadline and
 * signal bound a Hilton admission wait; `permit` is the owning operation's own admitted permit,
 * reused (never reacquired) by that operation's transactions. */
export interface StateAdmission {
    deadline?: number;
    signal?: AbortSignal;
    permit?: {permit: CredentialPermit; owner: object};
}
/** A caller without an operation deadline (a pre-open snapshot) is bounded by one default
 * operation budget; the operation it opens enforces the request deadline again. */
const defaultAdmissionMs = bounds.operationDefaultMs;

/** All callbacks inside transactions are synchronous, local codec operations.
 * No browser admission, accessor, human callback or provider engine runs here.
 * A transaction takes exactly its own `(source, profile)` file lock. IHG/Marriott read the
 * selected Hilton transport's settings, connection and discovery without its lock; Hilton
 * first takes credential admission (see credential-admission.ts) so it never collides with a
 * native delivery that holds the transport lock. */
export class LocalHotelState {
    constructor(readonly source: HotelSource, readonly profile: string, private readonly sessions = new Sessions()) {
        validate(source, profile);
        assertExternalHotelState(sessions.root);
    }
    private async transaction<T>(work: (directory: string, current: LocalStateSnapshot) => T, admission: StateAdmission = {}, established = false): Promise<T> {
        assertExternalHotelState(this.sessions.root);
        // The owning operation's permit: no transaction (not even a lock attempt) while its
        // accessor runs and holds the native locks.
        admission.permit?.permit.use(admission.permit.owner);
        if (this.source !== 'hilton') return this.sessions.locked(this.source, this.profile, async directory => {
            const route = this.source === 'ihg' ? ihg.readIhgOrdinaryRoute(directory, this.profile) : marriott.readMarriottPublicRoute(directory, this.profile);
            const current = this.read(directory, route.transport.profile, route);
            admission.permit?.permit.use(admission.permit.owner, current.connection.port);
            return work(directory, current);
        });
        // Hilton: the endpoint is the credentialPort of a privately validated, authenticated
        // provisional connection/discovery pair read before admission; the admitted transaction
        // rereads and compares that exact selection. Drift is terminal, never a switch of endpoint.
        const directory = this.sessions.ensure('hilton', this.profile);
        const {connection} = hilton.readHotelProfileConnection(directory, this.profile);
        // Against an established snapshot, a pair that no longer authenticates is drift.
        const provisional = await readConnectorDiscovery(hilton.hotelConnectionRoot(directory)).catch(error => {throw established ? new HotelError('PROFILE_MISMATCH') : error;});
        if (!isDeepStrictEqual(provisional.connection, connection)) throw new HotelError('PROFILE_MISMATCH');
        const port = provisional.discovery.credentialPort;
        const own = admission.permit, owner = own?.owner ?? {};
        let permit: CredentialPermit;
        if (own) {own.permit.use(own.owner, port); permit = own.permit;}
        else permit = await admitCredentialDelivery(port, {owner, deadline: admission.deadline ?? Date.now() + defaultAdmissionMs, signal: admission.signal});
        try {
            return await this.sessions.locked(this.source, this.profile, async directory => {
                const current = this.read(directory, this.profile);
                if (!isDeepStrictEqual(current.connection, provisional.connection) || !isDeepStrictEqual(sidecarDiscovery(current.discovery), provisional.discovery)) throw new HotelError('PROFILE_MISMATCH');
                permit.use(owner, port);
                return work(directory, current);
            });
        } finally {if (!own) permit.release(owner);}
    }
    private read(directory: string, transportProfile: string, route?: Route): LocalStateSnapshot {
        const transportDirectory = this.sessions.directory('hilton', transportProfile);
        const connectionRoot = hilton.hotelConnectionRoot(transportDirectory);
        let connection: Connection;
        // Profile and transport only: an account binding file is never read, whether
        // present, absent or obsolete.
        if (this.source === 'hilton') ({connection} = hilton.readHotelProfileConnection(directory, this.profile));
        else if (this.source === 'ihg') {
            const currentRoute = ihg.readIhgOrdinaryRoute(directory, this.profile);
            if (!isDeepStrictEqual(route, currentRoute)) throw new HotelError('PROFILE_MISMATCH');
            connection = hilton.readHotelTransportConnection(transportDirectory, transportProfile);
            if (ihg.fingerprint(connection) !== currentRoute.connectionDigest) throw new HotelError('PROFILE_MISMATCH');
        } else {
            const current = marriott.readRoute(directory, this.profile);
            if (!isDeepStrictEqual(route, current.route)) throw new HotelError('PROFILE_MISMATCH');
            connection = current.connection;
        }
        // The common record only: retired legacy markers are never read or imported.
        const attempt = attempts.readAuthAttempt(directory, this.source, this.profile);
        const discoveryFile = path.join(connectionRoot, connectorSidecarName);
        const discovery = fs.lstatSync(discoveryFile, {throwIfNoEntry: false}) ? privateRead(discoveryFile, 32768) : undefined;
        return immutableAccountSnapshot({source: this.source, profile: this.profile, transportProfile, connectionRoot, connection, route, discovery, ...attempt ? {attempt} : {}});
    }
    snapshot(admission?: StateAdmission): Promise<LocalStateSnapshot> { return this.transaction((_directory, current) => current, admission); }
    async revalidate(expected: LocalStateSnapshot, admission?: StateAdmission): Promise<void> {
        await this.transaction((_directory, current) => this.same(current, expected), admission, true);
    }
    private same(current: LocalStateSnapshot, expected: LocalStateSnapshot): void {
        if (!isDeepStrictEqual(current, expected)) throw new HotelError('PROFILE_MISMATCH');
    }
    /** Durably records one saved-password attempt before any dispatch, under the
     * target lock (Hilton: after admission): exact state revalidation, then the exact
     * expected-record comparison and the atomic, flushed record write; timestamps never
     * impose a hold.
     * Nothing ever clears or rolls back the record. */
    async reserve(expected: LocalStateSnapshot, attemptId: string, admission?: StateAdmission): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            this.same(current, expected);
            const reservation = attempts.reserveAuthAttempt(directory, this.source, this.profile, current.attempt, attemptId);
            if (reservation.status !== 'reserved') throw new HotelError('PROFILE_MISMATCH');
            return this.read(directory, current.transportProfile, current.route);
        }, admission, true);
    }
}
