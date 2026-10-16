import path from 'node:path';
import {authAttemptState} from '../../../hotel-state/src/auth-attempt.js';
import {hiltonState} from '../../../hotel-state/src/hilton.js';
import {ihgState} from '../../../hotel-state/src/ihg.js';
import {marriottState} from '../../../hotel-state/src/marriott.js';
import {readConnectorDiscovery} from '../../../hotel-harness/src/connector/client-discovery.js';
import {fileIdentityStore, takeDispatch, workerIdentityDirectory} from './store.js';
import {submitHotelCredential} from './recovery.js';
import type {SealedStep} from '../outcome.js';
import type {Secret} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';

/** Native profile/transport locks are already held by the unchanged accessor. The CLI
 * released its locks after durably reserving the attempt record. The exact-attempt gate:
 * the selected provider/profile's common attempt record must name this dispatch's ticket.
 * An absent, malformed or different record, or a legacy marker alone, fails before any
 * delivery. The worker only reads the record: it never imports, reserves, clears or extends it. */
export async function recoverSealedHotel(directory: string, source: 'hilton' | 'ihg' | 'marriott', profile: string, credential: Secret, signal: AbortSignal, onStep?: (step: SealedStep) => void): Promise<'failed'> {
    try {
        const dispatch = takeDispatch(directory, source); onStep?.('dispatch');
        // Profile and route only; an account binding file is never read.
        let transportProfile = profile;
        if (source === 'hilton') hiltonState.readHotelProfileConnection(directory, profile);
        else if (source === 'ihg') transportProfile = ihgState.readIhgRouteState(directory, profile).route.transport.profile;
        else transportProfile = marriottState.readRoute(directory, profile).route.transport.profile;
        const attempt = authAttemptState.readAuthAttempt(directory, source, profile);
        if (!attempt || attempt.attemptId !== dispatch.ticket.ticket.id) return 'failed';
        // The step label predates the common record: it marks the passed attempt gate.
        onStep?.('suppression-armed');
        const transport = path.join(path.dirname(path.dirname(directory)), 'hilton', transportProfile, '.hotel-browser-bridge');
        const {discovery, connection} = await readConnectorDiscovery(transport); onStep?.('discovery');
        return await submitHotelCredential({directory, store: fileIdentityStore(workerIdentityDirectory()), dispatch, credential,
            discovery, token: connection.token, signal, onStep});
    } catch { return 'failed'; }
    finally { credential.username = ''; credential.password = ''; }
}
