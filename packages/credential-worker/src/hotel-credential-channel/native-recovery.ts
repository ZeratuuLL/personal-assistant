import {authAttemptState} from '../../../hotel-state/src/auth-attempt.js';
import {hotelBridgeRoot, hotelBridgeState, profilesRootOf} from '../../../hotel-state/src/bridge.js';
import {readConnectorDiscovery} from '../../../hotel-harness/src/connector/client-discovery.js';
import {fileIdentityStore, takeDispatch, workerIdentityDirectory} from './store.js';
import {submitHotelCredential} from './recovery.js';
import type {SealedStep} from '../outcome.js';
import type {Secret} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {assertInstallationTarget,readInstallationConnection,type InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import {assertJointHotelProof,readJointHotelProof} from '../../../hotel-harness/src/connector/installation.js';
import {isDeepStrictEqual} from 'node:util';

/** The accessor already holds the target profile lock and the shared hotels profile lock. The CLI
 * released its locks after durably reserving the attempt record. The exact-attempt gate:
 * the selected provider/profile's common attempt record must name this dispatch's ticket.
 * An absent, malformed or different record, or a legacy marker alone, fails before any
 * delivery. The worker only reads the record: it never imports, reserves, clears or extends it. */
export async function recoverSealedHotel(directory: string, source: 'hilton' | 'ihg' | 'marriott', profile: string, credential: Secret, signal: AbortSignal, onStep?: (step: SealedStep) => void,target:InstallationTarget={kind:'legacy'}): Promise<'failed'> {
    try {
        assertInstallationTarget(target);target=Object.freeze({...target});
        const expected=target.kind==='joint'?JSON.stringify(readInstallationConnection(target)):undefined;
        // The neutral same-name connection only; an account binding file is never read.
        const profilesRoot = profilesRootOf(directory);
        const proof=target.kind==='joint'?await readJointHotelProof(profilesRoot,profile,target):undefined;
        const bridge=hotelBridgeState.readHotelBridge(profilesRoot, profile,target);
        const checkTarget=()=>{
            if(proof&&signal.aborted)throw Error();
            if(expected!==undefined&&(JSON.stringify(readInstallationConnection(target))!==expected||JSON.stringify(hotelBridgeState.readHotelBridge(profilesRoot,profile,target))!==JSON.stringify(bridge)))throw Error();
            if(proof)assertJointHotelProof(profilesRoot,profile,proof);
        };
        checkTarget();
        const dispatch = takeDispatch(directory, source); onStep?.('dispatch');
        const attempt = authAttemptState.readAuthAttempt(directory, source, profile);
        if (!attempt || attempt.attemptId !== dispatch.ticket.ticket.id) return 'failed';
        // The step label predates the common record: it marks the passed attempt gate.
        onStep?.('suppression-armed');
        const {discovery, connection} = await readConnectorDiscovery(hotelBridgeRoot(profilesRoot, profile,target)); onStep?.('discovery');
        checkTarget();
        if(JSON.stringify(connection)!==JSON.stringify(bridge))return 'failed';
        if(proof&&!isDeepStrictEqual(discovery,proof.discovery))return 'failed';
        return await submitHotelCredential({directory, store: fileIdentityStore(workerIdentityDirectory(target,discovery.installationId)), dispatch, credential,
            discovery, token: connection.token, signal, onStep,checkTarget,expectedPin:proof?.pin});
    } catch { return 'failed'; }
    finally { credential.username = ''; credential.password = ''; }
}
