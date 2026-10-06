import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {callCredentialAccessor,CredentialClientError,type AccessorInvocationOptions,type AccessorOperation,type AccessorResult} from '../../credential-client/src/client.js';
import {Sessions,validate} from './session.js';
import {isHotelSource, type HotelSource} from './sources.js';
import {HotelError} from './errors.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {hyattWorkerExtensionMarker} from '../../browser-extension/src/hotel/hyatt-worker-marker.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';

export type CredentialStoreUnavailableReason='not-enrolled'|'vault-locked'|'access-denied';
// Only a parsed native-helper result may construct this marker. Public error
// codes deliberately do not establish whether a password action occurred.
class CredentialStoreUnavailable extends HotelError {
 constructor(readonly reason:CredentialStoreUnavailableReason){
  super({'not-enrolled':'CREDENTIAL_SETUP_REQUIRED','vault-locked':'CREDENTIAL_LOCKED','access-denied':'CREDENTIAL_ACCESS_DENIED'}[reason] as HotelError['code']);
 }
}
export function credentialStoreUnavailable(error:unknown):CredentialStoreUnavailableReason|undefined{
 return error instanceof CredentialStoreUnavailable?error.reason:undefined;
}
export function helperFailure(result:AccessorResult):never{
  const code={
    'not-enrolled':'CREDENTIAL_SETUP_REQUIRED','vault-locked':'CREDENTIAL_LOCKED','access-denied':'CREDENTIAL_ACCESS_DENIED',
    'accessor-invalid':'CREDENTIAL_SETUP_REQUIRED','invalid-input':'PROFILE_MISMATCH','unsupported':'CREDENTIAL_RECOVERY_UNAVAILABLE',
    'profile-busy':'PROFILE_BUSY','credential-rejected':'CREDENTIAL_REJECTED','unknown-page':'LOGIN_UNCONFIRMED',
    'network-error':'NETWORK_ERROR','cancelled':'LOGIN_CANCELLED','verification-required':'VERIFICATION_REQUIRED',
    'migration-required':'CREDENTIAL_MIGRATION_REQUIRED','migration-incomplete':'CREDENTIAL_MIGRATION_INCOMPLETE',
    'interaction-required':'CREDENTIAL_ACCESS_DENIED','conflict':'CREDENTIAL_MIGRATION_CONFLICT',
    'cleanup-pending':'CREDENTIAL_MIGRATION_CLEANUP_PENDING','invalid-payload':'CREDENTIAL_INVALID_PAYLOAD',
    'accessor-update-required':'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED','authorization-incomplete':'CREDENTIAL_AUTHORIZATION_NOT_PERSISTED',
  } as const;
  throw new HotelError(code[result as keyof typeof code]??'UNEXPECTED_RESPONSE');
}
// `stale`: a Hyatt- or IHG-capable worker built for older extension protocol
// versions (missing or different `hotelHyattExtension` / `hotelIhgAccount`); it
// needs a worker update before any Keychain read.
function hotelRecoveryInstall(source:HotelSource,manifestFile?:string):'installed'|'stale'|'missing'{
  const file=manifestFile??path.join(os.userInfo().homedir,'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)return 'missing';
    const manifest=JSON.parse(fs.readFileSync(file,'utf8'));const supported=manifest.hotelProtocol===hotelProtocolVersion&&Array.isArray(manifest.recovery)&&manifest.recovery.includes(source)&&
      (source!=='hilton'||manifest.hotelHiltonRecovery==='ordinary-extension-v14')&&
      (source!=='ihg'||manifest.hotelIhgRecovery==='ordinary-extension-v2')&&
      (source!=='hyatt'||manifest.hotelHyattRecovery==='ordinary-extension-v2'||manifest.hotelHyattRecovery==='ordinary-extension-v3')&&
      (source!=='marriott'||manifest.hotelMarriottRecovery==='ordinary-extension-v6');
    if(!supported)return 'missing';
    return source==='hyatt'&&manifest.hotelHyattExtension!==hyattWorkerExtensionMarker||source==='ihg'&&manifest.hotelIhgAccount!==ihgWorkerExtensionMarker?'stale':'installed';
  }catch{return 'missing';}
}
export function hotelRecoveryInstalled(source:HotelSource,manifestFile?:string):boolean{
  return hotelRecoveryInstall(source,manifestFile)==='installed';
}
export function assertHotelRecoveryInstalled(source:HotelSource,manifestFile?:string,hyattAccount?:AccessorInvocationOptions['hyattAccount']):void{
  const state=hotelRecoveryInstall(source,manifestFile);if(state==='installed')return;
  if(state==='stale')throw new HotelError(source==='ihg'?'IHG_WORKER_UPDATE_REQUIRED':hyattAccount==='bootstrap'?'HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED':'HYATT_WORKER_UPDATE_REQUIRED');
  throw new HotelError(source==='hilton'?'CREDENTIAL_WORKER_UPDATE_REQUIRED':'CREDENTIAL_RECOVERY_UNAVAILABLE');
}
// Legacy IHG form retained for existing direct consumers. CLI always passes source.
export function ihgRecoveryInstalled():boolean{return hotelRecoveryInstalled('ihg');}
export function hotelCredentials(operation:AccessorOperation,source:HotelSource,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void,options?:AccessorInvocationOptions):Promise<AccessorResult>;
export function hotelCredentials(operation:AccessorOperation,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void):Promise<AccessorResult>;
export async function hotelCredentials(operation:AccessorOperation,sourceOrProfile:string,profileOrVerification?:string|(()=>void),verificationOrEvidence?:(()=>void)|((events:RecoveryEvent[])=>void),evidence?:(events:RecoveryEvent[])=>void,options:AccessorInvocationOptions={}):Promise<AccessorResult>{
  const explicit=typeof profileOrVerification==='string';
  const source=explicit?sourceOrProfile:'ihg', profile=explicit?profileOrVerification:sourceOrProfile;
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  validate(source,profile);
  if(options.hyattAccount!==undefined&&(operation!=='recover'||source!=='hyatt'||options.hyattAccount!=='bootstrap'))throw new HotelError('INVALID_INPUT');
  const onVerification=(explicit?verificationOrEvidence:profileOrVerification) as (()=>void)|undefined;
  const onEvidence=(explicit?evidence:verificationOrEvidence) as ((events:RecoveryEvent[])=>void)|undefined;
  const directory=new Sessions().ensure(source,profile);
  if(operation==='recover')assertHotelRecoveryInstalled(source,undefined,options.hyattAccount);
  try{
    const result=await callCredentialAccessor(operation,source,profile,directory,onVerification,onEvidence,options);
    if(operation==='migrate'){
      if(result==='authorization-incomplete')throw new HotelError('CREDENTIAL_AUTHORIZATION_NOT_PERSISTED');
      if(result!=='enrolled')return helperFailure(result);
      return result;
    }
    if(result==='authenticated'||result==='enrolled'||operation==='status'&&result==='not-enrolled')return result;
    if((operation==='recover'||operation==='status'&&(source==='hyatt'||source==='marriott'))&&(source==='hilton'||source==='marriott'||source==='ihg'||source==='hyatt')&&(result==='not-enrolled'||result==='vault-locked'||result==='access-denied'))throw new CredentialStoreUnavailable(result);
    return helperFailure(result);
  }catch(error){
    // Bootstrap capability gates refuse before spawning; name the exact upgrade.
    if(error instanceof CredentialClientError&&options.hyattAccount==='bootstrap'){
      if(error.code==='KEYCHAIN_ACCESSOR_UPDATE_REQUIRED')throw new HotelError('HYATT_BOOTSTRAP_ACCESSOR_UPDATE_REQUIRED');
      if(error.code==='KEYCHAIN_WORKER_UPDATE_REQUIRED')throw new HotelError('HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED');
    }
    if(error instanceof CredentialClientError)throw new HotelError(error.code==='KEYCHAIN_WORKER_UPDATE_REQUIRED'?(source==='hyatt'?'HYATT_WORKER_UPDATE_REQUIRED':source==='ihg'?'IHG_WORKER_UPDATE_REQUIRED':'CREDENTIAL_WORKER_UPDATE_REQUIRED'):error.code==='KEYCHAIN_SETUP_REQUIRED'?'CREDENTIAL_SETUP_REQUIRED':error.code==='KEYCHAIN_ACCESS_DENIED'?'CREDENTIAL_ACCESS_DENIED':error.code);
    throw error;
  }
}
