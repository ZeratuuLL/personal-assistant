import {callCredentialAccessor,CredentialClientError,type AccessorInvocationOptions,type AccessorResult} from '../../credential-client/src/client.js';
import {Sessions,validate} from './session.js';
import {isHotelSource, type ChainSource} from './sources.js';
import {HotelError} from './errors.js';
import {releaseSavedLogin} from '../../flight-harness/src/account/saved-login.js';

export type CredentialStoreUnavailableReason='not-enrolled'|'vault-locked'|'access-denied';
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
export async function hotelCredentials(operation:'status'|'enroll'|'migrate',source:ChainSource,profile:string,options:AccessorInvocationOptions={}):Promise<AccessorResult>{
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  validate(source,profile);
  const sessions=new Sessions(),selection=sessions.select(source,profile),pinned=sessions.pinned(selection);
  profile=selection.profile;
  const directory=await pinned.locked(source,profile,async directory=>directory);
  sessions.assertSelection(selection);
  try{
    const result=await callCredentialAccessor(operation,source,profile,directory,undefined,undefined,options);
    if(operation==='migrate'){
      if(result==='authorization-incomplete')throw new HotelError('CREDENTIAL_AUTHORIZATION_NOT_PERSISTED');
      if(result!=='enrolled')return helperFailure(result);
      return result;
    }
    if(operation==='enroll'&&result==='enrolled')await pinned.locked(source,profile,async held=>releaseSavedLogin(held));
    if(result==='authenticated'||result==='enrolled'||operation==='status'&&result==='not-enrolled')return result;
    return helperFailure(result);
  }catch(error){
    if(error instanceof CredentialClientError)throw new HotelError(error.code==='KEYCHAIN_SETUP_REQUIRED'?'CREDENTIAL_SETUP_REQUIRED':error.code==='KEYCHAIN_ACCESS_DENIED'?'CREDENTIAL_ACCESS_DENIED':error.code);
    throw error;
  }
}
