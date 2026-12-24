/** Ordinary opt-in admission is read-only. No enrollment, old identity anchor,
 * credential helper, browser connection or repair is available here. */
import {assertInstallationTarget,readInstallationConnection,type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {completedJointDeviceStamp} from '../../browser-extension/src/device/joint.js';
import {readExtensionBinding,validExtensionBinding} from './extension-binding.js';
import {FlightError} from './errors.js';
import type {AccountSource} from './provider-routes.js';

const readers={completed:completedJointDeviceStamp,connection:readInstallationConnection,binding:readExtensionBinding};
export function preflightFlightInstallation(target:InstallationTarget,directory:string,source:AccountSource,profile:string,read=readers){
 assertInstallationTarget(target);
 if(target.kind!=='joint')throw new FlightError('INVALID_INPUT');
 const fixed=Object.freeze({...target});
 const completion=read.completed(fixed);
 if(typeof completion!=='string'||!/^[a-f0-9]{64}$/.test(completion))throw new FlightError('ACCOUNT_BINDING_INVALID');
 const connection=Object.freeze({...read.connection(fixed)});
 const found=read.binding(directory,source,profile,connection.extensionId,fixed);
 if(!validExtensionBinding(found,source,profile,fixed.extensionId))throw new FlightError('ACCOUNT_BINDING_INVALID');
 const binding=Object.freeze({...found});
 if(connection.extensionId!==fixed.extensionId||binding.extensionId!==fixed.extensionId)throw new FlightError('ACCOUNT_BINDING_INVALID');
 if(read.completed(fixed)!==completion)throw new FlightError('ACCOUNT_BINDING_INVALID');
 if(JSON.stringify(read.connection(fixed))!==JSON.stringify(connection)||
    JSON.stringify(read.binding(directory,source,profile,connection.extensionId,fixed))!==JSON.stringify(binding))throw new FlightError('ACCOUNT_BINDING_INVALID');
 return Object.freeze({target:fixed,connection,binding,completion});
}
/** A signed-out search's admission (signed-out spec): the completed installation's own connection,
 * as transport only. No binding, credential, Keychain or profile is read. */
export function preflightFlightTransport(target:InstallationTarget,read:Pick<typeof readers,'completed'|'connection'>=readers){
 assertInstallationTarget(target);
 if(target.kind!=='joint')throw new FlightError('INVALID_INPUT');
 const fixed=Object.freeze({...target});
 const completion=read.completed(fixed);
 if(typeof completion!=='string'||!/^[a-f0-9]{64}$/.test(completion))throw new FlightError('ACCOUNT_BINDING_INVALID');
 const connection=Object.freeze({...read.connection(fixed)});
 if(connection.extensionId!==fixed.extensionId||read.completed(fixed)!==completion||JSON.stringify(read.connection(fixed))!==JSON.stringify(connection))throw new FlightError('ACCOUNT_BINDING_INVALID');
 return Object.freeze({target:fixed,connection,completion});
}
/** The transport admission stays what it was for the whole call. */
export function flightTransportGuard(admission:ReturnType<typeof preflightFlightTransport>,read=preflightFlightTransport):()=>void {
 const expected=JSON.stringify(admission),target=Object.freeze({...admission.target});
 let invalidated=false;
 return ()=>{
  if(invalidated)throw new FlightError('ACCOUNT_BINDING_INVALID');
  try{if(JSON.stringify(read(target))!==expected)throw new FlightError('ACCOUNT_BINDING_INVALID');}
  catch(error){invalidated=true;throw error;}
 };
}
export function flightAdmissionGuard(admission:ReturnType<typeof preflightFlightInstallation>,directory:string,source:AccountSource,profile:string,read=preflightFlightInstallation):()=>void {
 const expected=JSON.stringify(admission),target=Object.freeze({...admission.target});
 let invalidated=false;
 return ()=>{
  if(invalidated)throw new FlightError('ACCOUNT_BINDING_INVALID');
  try{if(JSON.stringify(read(target,directory,source,profile))!==expected)throw new FlightError('ACCOUNT_BINDING_INVALID');}
  catch(error){invalidated=true;throw error;}
 };
}
