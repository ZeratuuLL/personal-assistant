import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../browser-extension/src/install.js';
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
    profile: string;
    connectionRoot: string;
    connection: Connection;
    /** The common saved-password reservation record (ticket evidence, never an account or hold). */
    attempt?: AuthAttempt;
}

/** All callbacks inside transactions are synchronous, local codec operations.
 * No browser admission, accessor, human callback or provider engine runs here.
 * A transaction takes exactly its own `(source, profile)` file lock and reads the neutral
 * `hotels/<profile>` connection without its lock, so no provider's transaction ever meets
 * another provider's native delivery, which holds the shared hotels lock. */
export class LocalHotelState {
    constructor(readonly source: ChainSource, readonly profile: string, private readonly sessions = new Sessions()) {
        validate(source, profile);
    }
    private transaction<T>(work: (directory: string, current: LocalStateSnapshot) => T): Promise<T> {
        return this.sessions.locked(this.source, this.profile, async directory => work(directory, this.read(directory)));
    }
    private read(directory: string): LocalStateSnapshot {
        // Profile and connection only: an account binding file is never read, whether
        // present, absent or obsolete.
        const connection = bridge.readHotelBridge(this.sessions.root, this.profile);
        const connectionRoot = hotelBridgeRoot(this.sessions.root, this.profile);
        // The common record only: retired legacy markers are never read or imported.
        const attempt = attempts.readAuthAttempt(directory, this.source, this.profile);
        return immutableAccountSnapshot({source: this.source, profile: this.profile, connectionRoot, connection, ...attempt ? {attempt} : {}});
    }
    snapshot(): Promise<LocalStateSnapshot> { return this.transaction((_directory, current) => current); }
    /** Durably records one saved-password attempt before any dispatch, under the target lock
     * (the caller holds the credential lane): the exact expected-state comparison, then the atomic,
     * flushed record write; timestamps never impose a hold.
     * Nothing ever clears or rolls back the record. */
    async reserve(expected: LocalStateSnapshot, attemptId: string): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            if (!isDeepStrictEqual(current, expected)) throw new HotelError('PROFILE_MISMATCH');
            const reservation = attempts.reserveAuthAttempt(directory, this.source, this.profile, current.attempt, attemptId);
            if (reservation.status !== 'reserved') throw new HotelError('PROFILE_MISMATCH');
            return this.read(directory);
        });
    }
}
