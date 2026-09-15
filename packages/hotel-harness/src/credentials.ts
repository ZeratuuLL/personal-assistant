import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {callCredentialHelper,CredentialClientError,type HelperOperation,type HelperResult} from '../../credential-client/src/client.js';
import {Sessions} from './session.js';
import {isHotelSource, type HotelSource} from './sources.js';
import {HotelError} from './errors.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

export function helperFailure(result:HelperResult):never{
  const code={
    'not-enrolled':'CREDENTIAL_SETUP_REQUIRED','vault-locked':'CREDENTIAL_LOCKED','access-denied':'CREDENTIAL_ACCESS_DENIED',
    'helper-invalid':'CREDENTIAL_SETUP_REQUIRED','invalid-input':'PROFILE_MISMATCH','unsupported':'CREDENTIAL_RECOVERY_UNAVAILABLE',
    'profile-busy':'PROFILE_BUSY','credential-rejected':'CREDENTIAL_REJECTED','unknown-page':'LOGIN_UNCONFIRMED',
    'network-error':'NETWORK_ERROR','cancelled':'LOGIN_CANCELLED','verification-required':'VERIFICATION_REQUIRED',
  } as const;
  throw new HotelError(code[result as keyof typeof code]??'UNEXPECTED_RESPONSE');
}
export function hotelRecoveryInstalled(source:HotelSource,manifestFile?:string):boolean{
  const file=manifestFile??path.join(os.userInfo().homedir,'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)return false;
    const manifest=JSON.parse(fs.readFileSync(file,'utf8'));return Array.isArray(manifest.recovery)&&manifest.recovery.includes(source)&&
      (source!=='hilton'||manifest.hotelHiltonRecovery==='ordinary-extension-v1');
  }catch{return false;}
}
export function assertHotelRecoveryInstalled(source:HotelSource,manifestFile?:string):void{
  if(!hotelRecoveryInstalled(source,manifestFile))throw new HotelError(source==='hilton'?'CREDENTIAL_WORKER_UPDATE_REQUIRED':'CREDENTIAL_RECOVERY_UNAVAILABLE');
}
// Legacy IHG form retained for existing direct consumers. CLI always passes source.
export function ihgRecoveryInstalled():boolean{return hotelRecoveryInstalled('ihg');}
export function hotelCredentials(operation:HelperOperation,source:HotelSource,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void):Promise<HelperResult>;
export function hotelCredentials(operation:HelperOperation,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void):Promise<HelperResult>;
export async function hotelCredentials(operation:HelperOperation,sourceOrProfile:string,profileOrVerification?:string|(()=>void),verificationOrEvidence?:(()=>void)|((events:RecoveryEvent[])=>void),evidence?:(events:RecoveryEvent[])=>void):Promise<HelperResult>{
  const explicit=typeof profileOrVerification==='string';
  const source=explicit?sourceOrProfile:'ihg', profile=explicit?profileOrVerification:sourceOrProfile;
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  const onVerification=(explicit?verificationOrEvidence:profileOrVerification) as (()=>void)|undefined;
  const onEvidence=(explicit?evidence:verificationOrEvidence) as ((events:RecoveryEvent[])=>void)|undefined;
  const directory=new Sessions().ensure(source,profile);
  if(operation==='recover')assertHotelRecoveryInstalled(source);
  try{
    const result=await callCredentialHelper(operation,source,profile,directory,onVerification,onEvidence);
    if(operation==='authorize'){
      if(result!=='enrolled')return helperFailure(result);
      const verified=await callCredentialHelper('status',source,profile,directory,undefined,undefined,{verifyAccess:true});
      if(verified==='access-denied')throw new HotelError('CREDENTIAL_AUTHORIZATION_NOT_PERSISTED');
      if(verified!=='enrolled')return helperFailure(verified);
      return verified;
    }
    if(result==='authenticated'||result==='enrolled'||operation==='status'&&result==='not-enrolled')return result;
    return helperFailure(result);
  }catch(error){
    if(error instanceof CredentialClientError)throw new HotelError(error.code==='KEYCHAIN_SETUP_REQUIRED'?'CREDENTIAL_SETUP_REQUIRED':error.code==='KEYCHAIN_ACCESS_DENIED'?'CREDENTIAL_ACCESS_DENIED':error.code);
    throw error;
  }
}
