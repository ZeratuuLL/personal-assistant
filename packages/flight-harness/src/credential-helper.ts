import {readRecoveryOutcome,validOutcome, type RecoveryEvent,type RecoveryOutcome as WorkerRecoveryOutcome} from '../../credential-worker/src/outcome.js';
import {recoveryRouteArguments,type RecoveryRoute} from '../../credential-worker/src/recovery-route.js';
import type {RecoveryOutcome as RoutedOutcome,Reason} from './provider-routes.js';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {FlightError} from './errors.js';
import {diagnosticStep} from './diagnostics.js';
import {validateProfileName, profiles} from './profile.js';
import type {SourceName} from './sources.js';

export const helperBundle = path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantHelper.app');
export const helperExecutable = path.join(helperBundle,'Contents','MacOS','PersonalAssistantHelper');
export type HelperOperation = 'enroll'|'authorize'|'status'|'recover';
export type HelperResult = 'enrolled'|'not-enrolled'|'authenticated'|'vault-locked'|'access-denied'|'invalid-input'|'unsupported'|'profile-busy'|'verification-required'|'credential-rejected'|'unknown-page'|'network-error'|'helper-invalid'|'cancelled'|'failed';
const results = new Set<HelperResult>(['enrolled','not-enrolled','authenticated','vault-locked','access-denied','invalid-input','unsupported','profile-busy','verification-required','credential-rejected','unknown-page','network-error','helper-invalid','cancelled','failed']);
export function parseHelperResult(output:string, exit:number|null):HelperResult {
  if (!/^[a-z-]+\n$/.test(output) || !results.has(output.trim() as HelperResult)) throw new FlightError('UNEXPECTED_RESPONSE');
  const result=output.trim() as HelperResult;
  if ((result==='authenticated'||result==='enrolled') && exit!==0) throw new FlightError('UNEXPECTED_RESPONSE');
  return result;
}
export class HelperOutput {
  private buffer='';
  private output='';
  private received=0;
  private verificationSeen=false;
  constructor(private readonly allowVerification=false,private readonly onVerification?:()=>void){}
  push(chunk:Buffer):void {
    this.received+=chunk.length;
    if(this.received>256)throw new FlightError('UNEXPECTED_RESPONSE');
    this.buffer+=chunk.toString('utf8');
    while(this.buffer.includes('\n')) {
      const end=this.buffer.indexOf('\n');
      const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1);
      if(line==='verification-ready' && this.allowVerification && !this.verificationSeen && !this.output) {
        this.verificationSeen=true;this.onVerification?.();
      }else if(results.has(line as HelperResult) && !this.output)this.output=line+'\n';
      else throw new FlightError('UNEXPECTED_RESPONSE');
    }
  }
  finish(exit:number|null):HelperResult {
    if(this.buffer)throw new FlightError('UNEXPECTED_RESPONSE');
    return parseHelperResult(this.output,exit);
  }
}
export interface RecoveryPrompts {allowEnrollment?:boolean; onEnrollmentReady?:()=>void; onVerificationReady?:()=>void; onEvidence?:(events:RecoveryEvent[])=>void}
export interface HelperInvocationOptions {route?:RecoveryRoute;verifyAccess?:boolean;signal?:AbortSignal;onOutcome?:(outcome:WorkerRecoveryOutcome)=>void}
export async function callCredentialHelper(operation:HelperOperation, source:SourceName, profile:string, onVerification?:()=>void, onEvidence?:(events:RecoveryEvent[])=>void,options:HelperInvocationOptions={}):Promise<HelperResult> {
  validateProfileName(profile);
  if(source!=='alaska' && source!=='delta' && source!=='united') throw new FlightError('KEYCHAIN_RECOVERY_UNAVAILABLE');
  if(options.route&&operation!=='recover')throw new FlightError('INVALID_INPUT');
  if(options.verifyAccess!==undefined&&(operation!=='status'||typeof options.verifyAccess!=='boolean'))throw new FlightError('INVALID_INPUT');
  let routeArgs:string[];try{routeArgs=recoveryRouteArguments(source,options.route);}catch{throw new FlightError('INVALID_INPUT');}
  if(options.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  const directory=profiles.require(source,profile);
  const file=fs.lstatSync(helperExecutable,{throwIfNoEntry:false});
  if(!file) throw new FlightError('KEYCHAIN_SETUP_REQUIRED');
  if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid?.()) throw new FlightError('KEYCHAIN_ACCESS_DENIED');
  return new Promise((resolve,reject)=>{
    const startedAfter=Date.now();
    const child=spawn(helperExecutable,[operation,source,profile,...routeArgs,...(options.verifyAccess?['--verify-access']:[])],{
      stdio:['ignore','pipe','ignore'],
      env:{PATH:'/usr/bin:/bin',HOME:os.homedir(),LANG:'en_US.UTF-8',TMPDIR:os.tmpdir()},
    });
    let invalid=false;
    let killTimer:ReturnType<typeof setTimeout>|undefined;
    const interrupt=()=>{child.kill('SIGTERM');killTimer??=setTimeout(()=>child.kill('SIGKILL'),15_000);};
    process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
    options.signal?.addEventListener('abort',interrupt,{once:true});
    let timer=(operation==='enroll'||operation==='authorize')?undefined:setTimeout(()=>{invalid=true;interrupt();},110_000);
    const protocol=new HelperOutput(operation==='recover',()=>{
      clearTimeout(timer);timer=undefined;
      diagnosticStep('credential-verification');
      onVerification?.();
    });
    child.stdout.on('data',(chunk:Buffer)=>{
      if(invalid)return;
      try{protocol.push(chunk);}catch{invalid=true;interrupt();}
    });
    const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);options.signal?.removeEventListener('abort',interrupt);};
    child.once('error',()=>{cleanup();reject(new FlightError('UNEXPECTED_RESPONSE'));});
    child.once('close',code=>{
      cleanup();
      if(invalid){reject(new FlightError('UNEXPECTED_RESPONSE'));return;}
      try{
        const result=protocol.finish(code);
        if(operation==='recover' && child.pid) {
          const outcome=readRecoveryOutcome(directory,{helperPid:child.pid,startedAfter,result,...(options.route&&source!=='alaska'?{source,route:options.route}:{})});
          if(outcome){for(const event of outcome.events)diagnosticStep(`recovery-${event}`);onEvidence?.(outcome.events);options.onOutcome?.(outcome);}
        }
        resolve(result);
      }catch{reject(new FlightError('UNEXPECTED_RESPONSE'));}
    });
  });
}
function fail(result:HelperResult):never {
  const codes={
    'not-enrolled':'KEYCHAIN_SETUP_REQUIRED','vault-locked':'KEYCHAIN_LOCKED','access-denied':'KEYCHAIN_ACCESS_DENIED',
    'helper-invalid':'KEYCHAIN_SETUP_REQUIRED','invalid-input':'INVALID_INPUT','unsupported':'KEYCHAIN_RECOVERY_UNAVAILABLE',
    'profile-busy':'PROFILE_BUSY','credential-rejected':'CREDENTIAL_REJECTED','unknown-page':'SITE_CHANGED',
    'network-error':'NETWORK_ERROR','cancelled':'LOGIN_CANCELLED',
  } as const;
  throw new FlightError(codes[result as keyof typeof codes]??'UNEXPECTED_RESPONSE');
}
export async function credentialsEnrolled(source:SourceName,profile:string):Promise<boolean> {
  const result=await callCredentialHelper('status',source,profile);
  if(result==='enrolled')return true;
  if(result==='not-enrolled')return false;
  return fail(result);
}
export async function enrollCredentials(source:SourceName,profile:string):Promise<void> {
  diagnosticStep('credential-enrollment');
  const result=await callCredentialHelper('enroll',source,profile);
  if(result!=='enrolled')fail(result);
  await profiles.withLock(source,profile,async directory=>{fs.rmSync(path.join(directory,'.flight-cache'),{recursive:true,force:true});});
}
export async function recoverCredentials(source:SourceName,profile:string,prompts:RecoveryPrompts={},
  invoke:typeof callCredentialHelper=callCredentialHelper):Promise<'authenticated'|'verification-required'> {
  diagnosticStep('credential-recovery');
  const onVerificationReady=prompts.onVerificationReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
  let mismatch=false;let extensionFailure:RecoveryEvent|undefined;
  const evidence=(events:RecoveryEvent[])=>{mismatch=events.includes('account-mismatch');extensionFailure=events.find(e=>['extension-cancelled','extension-browser-required','extension-connection-required','extension-reload-required','extension-busy','extension-contract-unobserved','extension-flow-timeout','extension-credential-field-unusable'].includes(e));prompts.onEvidence?.(events);};
  let result=await invoke('recover',source,profile,onVerificationReady,evidence);
  if(result==='not-enrolled') {
    diagnosticStep('credential-missing');
    if(prompts.allowEnrollment===false) throw new FlightError('KEYCHAIN_SETUP_REQUIRED');
    prompts.onEnrollmentReady?.();
    diagnosticStep('credential-enrollment');
    const enrolled=await invoke('enroll',source,profile);
    if(enrolled!=='enrolled')fail(enrolled);
    result=await invoke('recover',source,profile,onVerificationReady,evidence);
  }
  if(result==='authenticated'||result==='verification-required')return result;
  if(mismatch)throw new FlightError('IDENTITY_MISMATCH');
  if(extensionFailure){
   if(extensionFailure==='extension-credential-field-unusable')throw new FlightError('CREDENTIAL_FIELD_UNUSABLE');
   if(extensionFailure==='extension-cancelled')throw new FlightError('LOGIN_CANCELLED');
   if(extensionFailure==='extension-flow-timeout')throw new FlightError('LOGIN_INCOMPLETE');
   if(extensionFailure==='extension-reload-required')throw new FlightError('EXTENSION_UPDATE_REQUIRED');
   if(extensionFailure==='extension-busy')throw new FlightError('PROFILE_BUSY');
   if(extensionFailure==='extension-contract-unobserved')throw new FlightError('SOURCE_CONTRACT_UNOBSERVED');
   throw new FlightError('BROWSER_CONNECTION_REQUIRED');
  }
  return fail(result);
}

export async function authorizeCredentials(source:SourceName,profile:string):Promise<void> {
  diagnosticStep('credential-authorization');
  const result=await callCredentialHelper('authorize',source,profile);
  if(result!=='enrolled')fail(result);
  const verified=await callCredentialHelper('status',source,profile,undefined,undefined,{verifyAccess:true});
  if(verified!=='enrolled')fail(verified);
}

// The route coordinator consumes this receipt, never the legacy first-event
// heuristic. No worker receipt means no permission for secondary credentials.
const nativeRecoveryFailure=(result:HelperResult):Reason=>{
 const reasons:Partial<Record<HelperResult,Reason>>={
  'access-denied':'credential-access-denied','vault-locked':'locked','profile-busy':'busy','cancelled':'cancelled',
  'not-enrolled':'credential-setup-required','helper-invalid':'credential-setup-required','invalid-input':'credential-setup-required',
  'unsupported':'recovery-unavailable','verification-required':'human-incomplete','credential-rejected':'credential-rejected',
 };
 return reasons[result]??'invalid-evidence';
};
export async function recoverRoutedCredentials(source:'delta'|'united',profile:string,route:RecoveryRoute,
 context:{signal:AbortSignal;onVerificationReady?:()=>void;onRecoveryEvidence?:(events:RecoveryEvent[])=>void;allowEnrollment?:boolean},invoke:typeof callCredentialHelper=callCredentialHelper):Promise<RoutedOutcome> {
 let outcome:WorkerRecoveryOutcome|undefined;
 const unavailable=(reason:Reason):RoutedOutcome=>({kind:'failure',reason,evidence:'unverified',passwordSubmission:'unknown',cleanup:'unknown',human:'none',eligibility:'terminal'});
 const verification=context.onVerificationReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
 const options:HelperInvocationOptions={route,signal:context.signal,onOutcome:value=>{outcome=value;}};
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
