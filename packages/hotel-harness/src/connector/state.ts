import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../browser-extension/src/install.js';
import {createAuthAttemptState, type AuthAttempt} from '../../../hotel-state/src/auth-attempt.js';
import {createHiltonState} from '../../../hotel-state/src/hilton.js';
import {createIhgState, type IhgRoute} from '../../../hotel-state/src/ihg.js';
import {createMarriottState, type MarriottPublicRoute} from '../../../hotel-state/src/marriott.js';
import {HotelError} from '../errors.js';
import {Sessions, validate} from '../session.js';
import type {HotelSource} from '../sources.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {bounds} from '../../../browser-extension/src/hotel/connector/contract.js';
import {acquireCredentialLane, sharedLockEnd, sharedLockPause} from './credential-lane.js';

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
    /** The common saved-password reservation record (ticket evidence, never an account or hold). */
    attempt?: AuthAttempt;
}

/** How a transaction meets the credential lane: the caller's absolute deadline and signal bound a
 * Hilton wait for it; `laneHeld` says the calling operation already holds the lane. */
export interface StateAdmission {
    deadline?: number;
    signal?: AbortSignal;
    laneHeld?: boolean;
}
/** A caller without an operation deadline (a pre-open snapshot) is bounded by one default
 * operation budget; the operation it opens enforces the request deadline again. */
const defaultAdmissionMs = bounds.operationDefaultMs;

/** All callbacks inside transactions are synchronous, local codec operations.
 * No browser admission, accessor, human callback or provider engine runs here.
 * A transaction takes exactly its own `(source, profile)` file lock. IHG/Marriott read the
 * selected Hilton transport's settings and connection without its lock; Hilton first takes the
 * in-process credential lane (credential-lane.ts) so it never collides with this process's native
 * delivery, and waits (bounded) for the transport lock another process's delivery holds. */
export class LocalHotelState {
    constructor(readonly source: HotelSource, readonly profile: string, private readonly sessions = new Sessions()) {
        validate(source, profile);
    }
    private async transaction<T>(work: (directory: string, current: LocalStateSnapshot) => T, admission: StateAdmission = {}): Promise<T> {
        const once = () => this.sessions.locked(this.source, this.profile, async directory => work(directory, this.read(directory)));
        // Hilton's lock is the shared transport lock: another process's native delivery (any source)
        // may hold it, so a busy lock is waited for (sharedLock), never an immediate PROFILE_BUSY.
        // IHG and Marriott locks are their own source's: contention there stays fail-fast.
        const run = this.source !== 'hilton' ? once : async () => {
            const end = sharedLockEnd(admission.deadline ?? Date.now() + defaultAdmissionMs);
            for (;;) {
                try {return await once();}
                catch (error) {if (!(error instanceof HotelError && error.code === 'PROFILE_BUSY') || !await sharedLockPause(end, admission.signal)) throw error;}
            }
        };
        if (this.source !== 'hilton' || admission.laneHeld) return run();
        const release = await acquireCredentialLane(admission.deadline ?? Date.now() + defaultAdmissionMs, admission.signal);
        try {return await run();} finally {release();}
    }
    private read(directory: string): LocalStateSnapshot {
        let transportProfile = this.profile, route: Route | undefined, connection: Connection;
        // Profile and transport only: an account binding file is never read, whether
        // present, absent or obsolete.
        if (this.source === 'hilton') ({connection} = hilton.readHotelProfileConnection(directory, this.profile));
        else if (this.source === 'ihg') {
            const current = ihg.readIhgOrdinaryRoute(directory, this.profile);
            route = current; transportProfile = current.transport.profile;
            connection = hilton.readHotelTransportConnection(this.sessions.directory('hilton', transportProfile), transportProfile);
            if (ihg.fingerprint(connection) !== current.connectionDigest) throw new HotelError('PROFILE_MISMATCH');
        } else {
            const current = marriott.readRoute(directory, this.profile);
            route = current.route; transportProfile = current.route.transport.profile; connection = current.connection;
        }
        const connectionRoot = hilton.hotelConnectionRoot(this.sessions.directory('hilton', transportProfile));
        // The common record only: retired legacy markers are never read or imported.
        const attempt = attempts.readAuthAttempt(directory, this.source, this.profile);
        return immutableAccountSnapshot({source: this.source, profile: this.profile, transportProfile, connectionRoot, connection, route, ...attempt ? {attempt} : {}});
    }
    snapshot(admission?: StateAdmission): Promise<LocalStateSnapshot> { return this.transaction((_directory, current) => current, admission); }
    /** Durably records one saved-password attempt before any dispatch, under the target lock
     * (the caller holds the credential lane): the exact expected-state comparison, then the atomic,
     * flushed record write; timestamps never impose a hold.
     * Nothing ever clears or rolls back the record. */
    async reserve(expected: LocalStateSnapshot, attemptId: string, admission?: StateAdmission): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            if (!isDeepStrictEqual(current, expected)) throw new HotelError('PROFILE_MISMATCH');
            const reservation = attempts.reserveAuthAttempt(directory, this.source, this.profile, current.attempt, attemptId);
            if (reservation.status !== 'reserved') throw new HotelError('PROFILE_MISMATCH');
            return this.read(directory);
        }, admission);
    }
}
