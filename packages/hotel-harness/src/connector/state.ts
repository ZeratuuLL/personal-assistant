import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../browser-extension/src/install.js';
import {readInstallationConnection,type InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import {createAuthAttemptState, type AuthAttempt} from '../../../hotel-state/src/auth-attempt.js';
import {createHotelBridgeState, hotelBridgeRoot} from '../../../hotel-state/src/bridge.js';
import {HotelError} from '../errors.js';
import {Sessions, validate} from '../session.js';
import type {ChainSource} from '../sources.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';

const error = (code: ConstructorParameters<typeof HotelError>[0]) => new HotelError(code);
const bridge = createHotelBridgeState(error), attempts = createAuthAttemptState(error);
/** Private, in-memory continuity snapshot. Never serialize this into a result or
 * checkout: connection includes the unchanged device token. */
export interface LocalStateSnapshot {
    source: ChainSource;
    /** Absent on a no-profile run (`LocalHotelState.connectionOnly`). */
    profile?: string;
    connectionRoot: string;
    connection: Connection;
    target?: InstallationTarget;
    installationConnection?: Connection;
    /** The common saved-password reservation record (ticket evidence, never an account or hold). */
    attempt?: AuthAttempt;
}

/** All callbacks inside transactions are synchronous, local codec operations.
 * No browser admission, accessor, human callback or provider engine runs here.
 * A transaction takes exactly its own `(source, profile)` file lock and reads the neutral
 * `hotels/<profile>` connection without its lock, so no provider's transaction ever meets
 * another provider's native delivery, which holds the shared hotels lock. */
export class LocalHotelState {
    /** `connectionName`: the neutral `hotels/<name>` connection that carries the calls; the profile's own
     * name, except on a no-profile run. */
    private readonly connectionName: string;
    constructor(readonly source: ChainSource, readonly profile: string | undefined, private readonly sessions = new Sessions(), connectionName?: string) {
        if (profile !== undefined) validate(source, profile);
        else if (connectionName === undefined) throw new HotelError('INVALID_INPUT');
        this.connectionName = connectionName ?? profile!;
    }
    /** The signed-out fallback with no profile: the installation's existing browser connection only, as
     * transport. No profile directory, lock or attempt record is read, and nothing can be reserved. */
    static connectionOnly(source: ChainSource, sessions = new Sessions()): LocalHotelState {
        return new LocalHotelState(source, undefined, sessions, sessions.installationConnectionName());
    }
    private transaction<T>(work: (directory: string | undefined, current: LocalStateSnapshot) => T): Promise<T> {
        if (this.profile === undefined) return Promise.resolve(work(undefined, this.read(undefined)));
        return this.sessions.locked(this.source, this.profile, async directory => work(directory, this.read(directory)));
    }
    private read(directory: string | undefined): LocalStateSnapshot {
        // Profile and connection only: an account binding file is never read, whether
        // present, absent or obsolete.
        this.sessions.assertInstallation();
        const connection = bridge.readHotelBridge(this.sessions.root, this.connectionName,this.sessions.target);
        const connectionRoot = hotelBridgeRoot(this.sessions.root, this.connectionName,this.sessions.target);
        // The common record only: retired legacy markers are never read or imported.
        const attempt = directory === undefined || this.profile === undefined ? undefined : attempts.readAuthAttempt(directory, this.source, this.profile);
        return immutableAccountSnapshot({source: this.source, ...this.profile === undefined ? {} : {profile: this.profile}, connectionRoot, connection, ...this.sessions.target.kind==='joint'?{target:this.sessions.target,installationConnection:readInstallationConnection(this.sessions.target)}:{}, ...attempt ? {attempt} : {}});
    }
    snapshot(): Promise<LocalStateSnapshot> {
        const read=()=>this.transaction((_directory, current) => current);
        return this.sessions.target.kind==='joint'?this.sessions.preflightInstallation(this.connectionName).then(read):read();
    }
    assertInstallation():void {this.sessions.assertInstallation();}
    /** Durably records one saved-password attempt before any dispatch, under the target lock
     * (the caller holds the credential lane): the exact expected-state comparison, then the atomic,
     * flushed record write; timestamps never impose a hold.
     * Nothing ever clears or rolls back the record. */
    async reserve(expected: LocalStateSnapshot, attemptId: string): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            if (directory === undefined || this.profile === undefined) throw new HotelError('PROFILE_MISMATCH');
            if (!isDeepStrictEqual(current, expected)) throw new HotelError('PROFILE_MISMATCH');
            const reservation = attempts.reserveAuthAttempt(directory, this.source, this.profile, current.attempt, attemptId);
            if (reservation.status !== 'reserved') throw new HotelError('PROFILE_MISMATCH');
            return this.read(directory);
        });
    }
}
