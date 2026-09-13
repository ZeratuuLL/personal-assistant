import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {callCredentialHelper,CredentialClientError,type HelperOperation,type HelperResult} from '../../credential-client/src/client.js';
import {Sessions} from './session.js';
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
export function ihgRecoveryInstalled():boolean{
  const file=path.join(os.userInfo().homedir,'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)return false;
    const manifest=JSON.parse(fs.readFileSync(file,'utf8'));return Array.isArray(manifest.recovery)&&manifest.recovery.includes('ihg');
  }catch{return false;}
}
export async function hotelCredentials(operation:HelperOperation,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void):Promise<HelperResult>{
  const directory=new Sessions().ensure('ihg',profile);
  if(operation==='recover'&&!ihgRecoveryInstalled())throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE');
  try{
    const result=await callCredentialHelper(operation,'ihg',profile,directory,onVerification,onEvidence);
    if(result==='authenticated'||result==='enrolled'||operation==='status'&&result==='not-enrolled')return result;
    return helperFailure(result);
  }catch(error){
    if(error instanceof CredentialClientError)throw new HotelError(error.code==='KEYCHAIN_SETUP_REQUIRED'?'CREDENTIAL_SETUP_REQUIRED':error.code==='KEYCHAIN_ACCESS_DENIED'?'CREDENTIAL_ACCESS_DENIED':error.code);
    throw error;
  }
}
