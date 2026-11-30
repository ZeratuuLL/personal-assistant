import {readRecoveryOutcome,validOutcome, type RecoveryEvent,type RecoveryOutcome as WorkerRecoveryOutcome} from '../../credential-worker/src/outcome.js';
import {recoveryRouteArguments,type RecoveryRoute} from '../../credential-worker/src/recovery-route.js';
import {AccessorOutput as SharedAccessorOutput,parseAccessorResult as parseResult,runAccessor,CredentialClientError,type AccessorOperation,type AccessorResult} from '../../credential-client/src/client.js';
import type {RecoveryOutcome as RoutedOutcome,Reason} from './provider-routes.js';
import fs from 'node:fs';
import path from 'node:path';
import {FlightError,humanLoginWindowMs} from './errors.js';
import {diagnosticStep} from './diagnostics.js';
import {validateProfileName, profiles} from './profile.js';
import type {SourceName} from './sources.js';

export {accessorBundle,accessorExecutable,type AccessorOperation,type AccessorResult} from '../../credential-client/src/client.js';
const unexpectedResponse=()=>new FlightError('UNEXPECTED_RESPONSE');
export function parseAccessorResult(output:string, exit:number|null):AccessorResult {
  return parseResult(output,exit,unexpectedResponse);
}
export class AccessorOutput extends SharedAccessorOutput {
  constructor(allowVerification=false,onVerification?:()=>void){
    super(allowVerification,onVerification,unexpectedResponse);
  }
}
export interface RecoveryPrompts {allowEnrollment?:boolean; onEnrollmentReady?:()=>void; onVerificationReady?:()=>void; onEvidence?:(events:RecoveryEvent[])=>void}
export interface AccessorInvocationOptions {route?:RecoveryRoute;verifyAccess?:boolean;signal?:AbortSignal;onOutcome?:(outcome:WorkerRecoveryOutcome)=>void}
export async function callCredentialAccessor(operation:AccessorOperation, source:SourceName, profile:string, onVerification?:()=>void, onEvidence?:(events:RecoveryEvent[])=>void,options:AccessorInvocationOptions={}):Promise<AccessorResult> {
  validateProfileName(profile);
  if(source!=='alaska' && source!=='delta' && source!=='united') throw new FlightError('KEYCHAIN_RECOVERY_UNAVAILABLE');
  if(options.route&&operation!=='recover')throw new FlightError('INVALID_INPUT');
  if(options.verifyAccess!==undefined&&(operation!=='status'||typeof options.verifyAccess!=='boolean'))throw new FlightError('INVALID_INPUT');
  let routeArgs:string[];try{routeArgs=recoveryRouteArguments(source,options.route);}catch{throw new FlightError('INVALID_INPUT');}
  if(options.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  const directory=profiles.require(source,profile);
  try{
    return await runAccessor(operation,[operation,source,profile,...routeArgs,...(options.verifyAccess?['--verify-access']:[])],{
      get signal(){return options.signal;},
      onVerification:()=>{diagnosticStep('credential-verification');onVerification?.();},
      onRecoveryResult:expected=>{
        const outcome=readRecoveryOutcome(directory,{...expected,...(options.route&&source!=='alaska'?{source,route:options.route}:{})});
        if(outcome){for(const event of outcome.events)diagnosticStep(`recovery-${event}`);onEvidence?.(outcome.events);options.onOutcome?.(outcome);}
      },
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
export async function credentialsEnrolled(source:SourceName,profile:string):Promise<boolean> {
  const result=await callCredentialAccessor('status',source,profile);
  if(result==='enrolled')return true;
  if(result==='not-enrolled')return false;
  return fail(result);
}
export async function enrollCredentials(source:SourceName,profile:string):Promise<void> {
  diagnosticStep('credential-enrollment');
  const result=await callCredentialAccessor('enroll',source,profile);
  if(result!=='enrolled')fail(result);
  await profiles.withLock(source,profile,async directory=>{fs.rmSync(path.join(directory,'.flight-cache'),{recursive:true,force:true});});
}
export async function recoverCredentials(source:SourceName,profile:string,prompts:RecoveryPrompts={},
  invoke:typeof callCredentialAccessor=callCredentialAccessor):Promise<'authenticated'|'verification-required'> {
  diagnosticStep('credential-recovery');
  const relay=prompts.onVerificationReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
  // Alaska's verification wait lives in the signed worker and has no limit there.
  // Its human-login window is kept here: it starts at the first prompt, a repeated
  // prompt never restarts it, and it ends the helper through its cancel signal.
  // Delta and United keep their window in the extension; only the prompt is noted.
  const window=new AbortController();let prompted=false,timedOut=false;let timer:ReturnType<typeof setTimeout>|undefined;
  const onVerificationReady=()=>{
    if(!prompted){prompted=true;if(source==='alaska')timer=setTimeout(()=>{timedOut=true;window.abort();},humanLoginWindowMs);}
    relay();
  };
  const recover=async():Promise<AccessorResult>=>{
    try{
      const result=await invoke('recover',source,profile,onVerificationReady,evidence,source==='alaska'?{signal:window.signal}:{});
      // A login the helper completed as the window closed is still a login.
      if(timedOut&&result!=='authenticated')throw new FlightError('LOGIN_TIMEOUT');
      return result;
    }catch(error){if(timedOut)throw new FlightError('LOGIN_TIMEOUT');throw error;}
  };
  let mismatch=false;let extensionFailure:RecoveryEvent|undefined;
  const evidence=(events:RecoveryEvent[])=>{mismatch=events.includes('account-mismatch');extensionFailure=events.find(e=>['extension-cancelled','extension-browser-required','extension-connection-required','extension-reload-required','extension-busy','extension-contract-unobserved','extension-flow-timeout','extension-credential-field-unusable'].includes(e));prompts.onEvidence?.(events);};
  try{
  let result=await recover();
  if(result==='not-enrolled') {
    diagnosticStep('credential-missing');
    if(prompts.allowEnrollment===false) throw new FlightError('KEYCHAIN_SETUP_REQUIRED');
    prompts.onEnrollmentReady?.();
    diagnosticStep('credential-enrollment');
    const enrolled=await invoke('enroll',source,profile);
    if(enrolled!=='enrolled')fail(enrolled);
    result=await recover();
  }
  if(result==='authenticated'||result==='verification-required')return result;
  if(mismatch)throw new FlightError('IDENTITY_MISMATCH');
  if(extensionFailure){
   if(extensionFailure==='extension-credential-field-unusable')throw new FlightError('CREDENTIAL_FIELD_UNUSABLE');
   if(extensionFailure==='extension-cancelled')throw new FlightError('LOGIN_CANCELLED');
   if(extensionFailure==='extension-flow-timeout')throw new FlightError(prompted?'LOGIN_TIMEOUT':'LOGIN_INCOMPLETE');
   if(extensionFailure==='extension-reload-required')throw new FlightError('EXTENSION_UPDATE_REQUIRED');
   if(extensionFailure==='extension-busy')throw new FlightError('PROFILE_BUSY');
   if(extensionFailure==='extension-contract-unobserved')throw new FlightError('SOURCE_CONTRACT_UNOBSERVED');
   throw new FlightError('BROWSER_CONNECTION_REQUIRED');
  }
  return fail(result);
  }finally{clearTimeout(timer);}
}

export async function migrateCredentials(source:SourceName,profile:string):Promise<void> {
  diagnosticStep('credential-migration');
  const result=await callCredentialAccessor('migrate',source,profile);
  if(result!=='enrolled')fail(result);
}

// The route coordinator consumes this receipt, never the legacy first-event
// heuristic. No worker receipt means no permission for secondary credentials.
const nativeRecoveryFailure=(result:AccessorResult):Reason=>{
 const reasons:Partial<Record<AccessorResult,Reason>>={
  'access-denied':'credential-access-denied','vault-locked':'locked','profile-busy':'busy','cancelled':'cancelled',
  'not-enrolled':'credential-setup-required','accessor-invalid':'credential-setup-required','invalid-input':'credential-setup-required',
  'unsupported':'recovery-unavailable','verification-required':'human-incomplete','credential-rejected':'credential-rejected',
 };
 return reasons[result]??'invalid-evidence';
};
export async function recoverRoutedCredentials(source:'delta'|'united',profile:string,route:RecoveryRoute,
 context:{signal:AbortSignal;onVerificationReady?:()=>void;onRecoveryEvidence?:(events:RecoveryEvent[])=>void;allowEnrollment?:boolean},invoke:typeof callCredentialAccessor=callCredentialAccessor):Promise<RoutedOutcome> {
 let outcome:WorkerRecoveryOutcome|undefined;
 const unavailable=(reason:Reason):RoutedOutcome=>({kind:'failure',reason,evidence:'unverified',passwordSubmission:'unknown',cleanup:'unknown',human:'none',eligibility:'terminal'});
 const relay=context.onVerificationReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
 let prompted=false;const verification=()=>{prompted=true;relay();};
 const options:AccessorInvocationOptions={route,signal:context.signal,onOutcome:value=>{outcome=value;}};
 try{
  diagnosticStep('credential-recovery');
  let result=await invoke('recover',source,profile,verification,undefined,options);
  if(result==='not-enrolled'){
   diagnosticStep('credential-missing');
   if(context.allowEnrollment!==true)return unavailable('credential-setup-required');
   diagnosticStep('credential-enrollment');
   const enrolled=await invoke('enroll',source,profile,undefined,undefined,{signal:context.signal});
   if(enrolled!=='enrolled')return unavailable(nativeRecoveryFailure(enrolled));
   outcome=undefined;result=await invoke('recover',source,profile,verification,undefined,options);
  }
  if(context.signal.aborted)return unavailable('cancelled');
  if(!outcome||!validOutcome(outcome)||outcome.version!==2||outcome.source!==source||outcome.result!==result||
   outcome.route.browser!==route.browser||outcome.route.humanPolicy!==route.humanPolicy){
   return unavailable(nativeRecoveryFailure(result));
  }
  const reason=outcome.disposition==='authenticated'?'none':outcome.disposition;
  context.onRecoveryEvidence?.(outcome.events);
  // The extension owns the human-login window. A validated receipt whose human
  // step is still incomplete after the prompt is that window ending without login;
  // a closed tab, a wrong account and a rejected credential have their own receipts.
  if(prompted&&result==='failed'&&outcome.disposition==='human-incomplete'&&outcome.human==='incomplete'){
   return {kind:'failure',reason:'login-timeout',evidence:'validated-v2',passwordSubmission:outcome.passwordSubmission,cleanup:outcome.cleanup,human:outcome.human,eligibility:'terminal'};
  }
  const eligible=['browser-unavailable','setup-missing','provider-failure','network-failure'].includes(reason);
  return {kind:result==='authenticated'?'authenticated':'failure',reason,evidence:'validated-v2',passwordSubmission:outcome.passwordSubmission,
   cleanup:outcome.cleanup,human:outcome.human,eligibility:eligible?'next-route':'terminal'};
 }catch(error){
  if(context.signal.aborted)return unavailable('cancelled');
  if(error instanceof FlightError){
   if(error.code==='KEYCHAIN_SETUP_REQUIRED')return unavailable('credential-setup-required');
   if(error.code==='KEYCHAIN_ACCESS_DENIED')return unavailable('credential-access-denied');
   if(error.code==='LOGIN_CANCELLED')return unavailable('cancelled');
  }
  return unavailable('unknown-error');
 }
}
