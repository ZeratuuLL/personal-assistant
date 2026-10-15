import path from 'node:path';
import {hiltonState} from '../../../hotel-state/src/hilton.js';
import {ihgState} from '../../../hotel-state/src/ihg.js';
import {marriottState} from '../../../hotel-state/src/marriott.js';
import {readConnectorDiscovery} from '../../../hotel-harness/src/connector/client-discovery.js';
import {fileIdentityStore, takeDispatch, workerIdentityDirectory} from './store.js';
import {submitHotelCredential} from './recovery.js';
import type {SealedStep} from '../outcome.js';
import type {Secret} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';

/** Native profile/transport locks are already held by the unchanged accessor.
 * N4 released CLI locks before invocation and armed its existing marker. */
export async function recoverSealedHotel(directory: string, source: 'hilton' | 'ihg' | 'marriott', profile: string, credential: Secret, signal: AbortSignal, onStep?: (step: SealedStep) => void): Promise<'failed'> {
    try {
        const dispatch = takeDispatch(directory, source); onStep?.('dispatch');
        let transportProfile = profile;
        if (source === 'hilton') {
            const state = hiltonState.readBoundHotelConnection(directory, 'hilton', profile);
            if (!hiltonState.hiltonRecoverySuppressed(directory, state.binding)) return 'failed';
        } else if (source === 'ihg') {
            const state = ihgState.readIhgState(directory, profile); transportProfile = state.route.transport.profile;
            if (!ihgState.ihgRecoverySuppressed(directory, state.binding)) return 'failed';
        } else {
            const state = marriottState.read(directory, profile); transportProfile = state.route.transport.profile;
            if (!marriottState.accountSuppressed(directory, state) && !marriottState.suppressed(directory, state)) return 'failed';
        }
        onStep?.('suppression-armed');
        const transport = path.join(path.dirname(path.dirname(directory)), 'hilton', transportProfile, '.hotel-browser-bridge');
        const {discovery, connection} = await readConnectorDiscovery(transport); onStep?.('discovery');
        return await submitHotelCredential({directory, store: fileIdentityStore(workerIdentityDirectory()), dispatch, credential,
            discovery, token: connection.token, signal, onStep});
    } catch { return 'failed'; }
    finally { credential.username = ''; credential.password = ''; }
}
