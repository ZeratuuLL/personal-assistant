import {callCredentialAccessor,CredentialClientError,type AccessorInvocationOptions,type AccessorOperation,type AccessorResult} from '../../credential-client/src/client.js';
import {Sessions,validate} from './session.js';
import {isHotelSource, type HotelSource} from './sources.js';
import {HotelError} from './errors.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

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
export async function hotelCredentials(operation:AccessorOperation,source:HotelSource,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void,options:AccessorInvocationOptions={}):Promise<AccessorResult>{
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  validate(source,profile);
  if(options.hyattAccount!==undefined)throw new HotelError('INVALID_INPUT');
  const directory=new Sessions().ensure(source,profile);
  try{
    const result=await callCredentialAccessor(operation,source,profile,directory,onVerification,onEvidence,options);
    if(operation==='migrate'){
      if(result==='authorization-incomplete')throw new HotelError('CREDENTIAL_AUTHORIZATION_NOT_PERSISTED');
      if(result!=='enrolled')return helperFailure(result);
      return result;
    }
    if(result==='authenticated'||result==='enrolled'||operation==='status'&&result==='not-enrolled')return result;
    if((operation==='recover'||operation==='status'&&(source==='marriott'))&&(source==='hilton'||source==='marriott'||source==='ihg')&&(result==='not-enrolled'||result==='vault-locked'||result==='access-denied'))throw new CredentialStoreUnavailable(result);
    return helperFailure(result);
  }catch(error){
    if(error instanceof CredentialClientError&&error.workerInstallReason==='missing-capability')throw new HotelError(source==='hilton'?'CREDENTIAL_WORKER_UPDATE_REQUIRED':'CREDENTIAL_RECOVERY_UNAVAILABLE');
    if(error instanceof CredentialClientError)throw new HotelError(error.code==='KEYCHAIN_WORKER_UPDATE_REQUIRED'?(source==='ihg'?'IHG_WORKER_UPDATE_REQUIRED':'CREDENTIAL_WORKER_UPDATE_REQUIRED'):error.code==='KEYCHAIN_SETUP_REQUIRED'?'CREDENTIAL_SETUP_REQUIRED':error.code==='KEYCHAIN_ACCESS_DENIED'?'CREDENTIAL_ACCESS_DENIED':error.code);
    throw error;
  }
}
