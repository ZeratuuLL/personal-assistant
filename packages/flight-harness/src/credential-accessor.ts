import {runAccessor,CredentialClientError,type AccessorOperation,type AccessorResult} from '../../credential-client/src/client.js';
import fs from 'node:fs';
import {FlightError} from './errors.js';
import {diagnosticStep} from './diagnostics.js';
import {validateProfileName, profiles} from './profile.js';
import {releaseSavedLogin} from './account/saved-login.js';
import type {AccountSource} from './provider-routes.js';
import {flightInstallation,flightCacheDirectory} from './installation.js';
import {resolveInstallationTarget,type InstallationTarget} from '../../browser-extension/src/installation-target.js';

export interface AccessorInvocationOptions {verifyAccess?:boolean;signal?:AbortSignal}
/** The device owner's credential commands (enroll, migrate, status), outside any browser installation.
 * Credential recovery runs on the joint installation's lanes (lane-recovery.ts), never through here. */
export async function callCredentialAccessor(operation:AccessorOperation, source:AccountSource, profile:string, options:AccessorInvocationOptions={}):Promise<AccessorResult> {
  validateProfileName(profile);
  if(source!=='alaska' && source!=='delta' && source!=='united') throw new FlightError('KEYCHAIN_RECOVERY_UNAVAILABLE');
  if(operation==='recover')throw new FlightError('INVALID_INPUT');
  if(options.verifyAccess!==undefined&&(operation!=='status'||typeof options.verifyAccess!=='boolean'))throw new FlightError('INVALID_INPUT');
  if(options.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  profiles.require(source,profile);
  if(flightInstallation()?.kind==='joint')throw new FlightError('INVALID_INPUT');
  try{
    return await runAccessor(operation,[operation,source,profile,...(options.verifyAccess?['--verify-access']:[])],{
      get signal(){return options.signal;},
      onVerification:()=>{diagnosticStep('credential-verification');},
    });
  }catch(error){
    if(error instanceof CredentialClientError){
      if(error.code==='KEYCHAIN_ACCESSOR_UPDATE_REQUIRED')throw new FlightError('KEYCHAIN_SETUP_REQUIRED');
      if(error.code==='KEYCHAIN_ACCESS_DENIED'||error.code==='UNEXPECTED_RESPONSE')throw new FlightError(error.code);
    }
    throw error;
  }
}
function fail(result:AccessorResult):never {
  const codes={
    'not-enrolled':'KEYCHAIN_SETUP_REQUIRED','vault-locked':'KEYCHAIN_LOCKED','access-denied':'KEYCHAIN_ACCESS_DENIED',
    'accessor-invalid':'KEYCHAIN_SETUP_REQUIRED','invalid-input':'INVALID_INPUT','unsupported':'KEYCHAIN_RECOVERY_UNAVAILABLE',
    'profile-busy':'PROFILE_BUSY','credential-rejected':'CREDENTIAL_REJECTED','unknown-page':'SITE_CHANGED',
    'network-error':'NETWORK_ERROR','cancelled':'LOGIN_CANCELLED',
    'migration-required':'KEYCHAIN_MIGRATION_REQUIRED','migration-incomplete':'KEYCHAIN_MIGRATION_INCOMPLETE',
    'interaction-required':'KEYCHAIN_ACCESS_DENIED','conflict':'KEYCHAIN_MIGRATION_CONFLICT',
    'cleanup-pending':'KEYCHAIN_MIGRATION_CLEANUP_PENDING','invalid-payload':'KEYCHAIN_INVALID_PAYLOAD',
    'accessor-update-required':'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED','authorization-incomplete':'KEYCHAIN_AUTHORIZATION_INCOMPLETE',
  } as const;
  throw new FlightError(codes[result as keyof typeof codes]??'UNEXPECTED_RESPONSE');
}
export async function enrollCredentials(source:AccountSource,profile:string):Promise<void> {
  diagnosticStep('credential-enrollment');
  const result=await callCredentialAccessor('enroll',source,profile);
  if(result!=='enrolled')fail(result);
  await profiles.withLock(source,profile,async directory=>{clearSavedResults(directory);releaseSavedLogin(directory);});
}
const recordedJoint=()=>{try{return resolveInstallationTarget('joint');}catch{return undefined;}};
/** The results this profile's searches saved on the recorded joint installation. Enrolment runs
 * outside any installation scope, so the installation is named here; with none, nothing was saved. */
export function clearSavedResults(directory:string,target:InstallationTarget|undefined=recordedJoint()):void {
  if(target)fs.rmSync(flightCacheDirectory(directory,'chrome',target),{recursive:true,force:true});
}
export async function migrateCredentials(source:AccountSource,profile:string):Promise<void> {
  diagnosticStep('credential-migration');
  const result=await callCredentialAccessor('migrate',source,profile);
  if(result!=='enrolled')fail(result);
}
