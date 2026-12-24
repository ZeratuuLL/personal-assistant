/** The recorded joint installation for hotel CLI calls without a continuity pin. Kept out of
 * connector/installation.ts, which the signed worker bundles. */
import {resolveInstallationTarget,type InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import {BridgeError} from '../../../browser-extension/src/errors.js';
import {HotelError} from '../errors.js';
import type {JointHotelTarget} from './installation.js';

/** Read only when a chain source's browser work needs it. None recorded: the existing
 * setup-required error; anything unreadable: the state error. */
export function recordedJointTarget():JointHotelTarget{
    let target:InstallationTarget;
    try{target=resolveInstallationTarget('joint');}
    catch(error){throw new HotelError(error instanceof BridgeError&&error.code==='BRIDGE_SETUP_REQUIRED'?'HOTEL_BROWSER_SETUP_REQUIRED':'HOTEL_BROWSER_STATE_INVALID');}
    if(target.kind!=='joint')throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
    return target;
}
