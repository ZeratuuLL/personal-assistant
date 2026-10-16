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
import {connectorSidecarName} from './client-discovery.js';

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
    /** The common saved-password attempt record (a rate-limit fact, never an account). */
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

/** All callbacks inside transactions are synchronous, local codec operations.
 * No browser admission, accessor, human callback or provider engine runs here. */
export class LocalHotelState {
    constructor(readonly source: HotelSource, readonly profile: string, private readonly sessions = new Sessions()) {
        validate(source, profile);
        assertExternalHotelState(sessions.root);
    }
    private transaction<T>(work: (directory: string, current: LocalStateSnapshot) => T): Promise<T> {
        assertExternalHotelState(this.sessions.root);
        return this.sessions.locked(this.source, this.profile, async directory => {
            const route = this.source === 'ihg' ? ihg.readIhgOrdinaryRoute(directory, this.profile) :
                this.source === 'marriott' ? marriott.readMarriottPublicRoute(directory, this.profile) : undefined;
            const transportProfile = route?.transport.profile ?? this.profile;
            const read = () => work(directory, this.read(directory, transportProfile, route));
            // Hilton's target IS its transport. Never acquire the same lock twice.
            return this.source === 'hilton' ? read() : this.sessions.locked('hilton', transportProfile, async () => read());
        });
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
        // First read under these locks imports legacy marker history once; afterwards
        // the common record is authoritative and the old markers stay inert.
        const attempt = attempts.loadAuthAttempt(directory, this.source, this.profile);
        const discoveryFile = path.join(connectionRoot, connectorSidecarName);
        const discovery = fs.lstatSync(discoveryFile, {throwIfNoEntry: false}) ? privateRead(discoveryFile, 32768) : undefined;
        return immutableAccountSnapshot({source: this.source, profile: this.profile, transportProfile, connectionRoot, connection, route, discovery, ...attempt ? {attempt} : {}});
    }
    snapshot(): Promise<LocalStateSnapshot> { return this.transaction((_directory, current) => current); }
    async revalidate(expected: LocalStateSnapshot): Promise<void> {
        await this.transaction((_directory, current) => this.same(current, expected));
    }
    private same(current: LocalStateSnapshot, expected: LocalStateSnapshot): void {
        if (!isDeepStrictEqual(current, expected)) throw new HotelError('PROFILE_MISMATCH');
    }
    /** Durably records one saved-password attempt before any dispatch, under the
     * target-then-transport locks: exact state revalidation, the interval check
     * (skipped only for explicit login), then the atomic, flushed record write.
     * Nothing ever clears or rolls back the record. */
    async reserve(expected: LocalStateSnapshot, attemptId: string, explicitLogin: boolean): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            this.same(current, expected);
            const reservation = attempts.reserveAuthAttempt(directory, this.source, this.profile, current.attempt, attemptId, {explicitLogin});
            if (reservation.status === 'interval-closed') throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
            if (reservation.status !== 'reserved') throw new HotelError('PROFILE_MISMATCH');
            return this.read(directory, current.transportProfile, current.route);
        });
    }
}
