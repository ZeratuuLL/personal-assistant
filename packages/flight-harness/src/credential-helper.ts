import {readRecoveryOutcome, type RecoveryEvent} from '../../credential-worker/src/outcome.js';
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
export async function callCredentialHelper(operation:HelperOperation, source:SourceName, profile:string, onVerification?:()=>void, onEvidence?:(events:RecoveryEvent[])=>void):Promise<HelperResult> {
  validateProfileName(profile);
  if(source!=='alaska' && source!=='delta' && source!=='united') throw new FlightError('KEYCHAIN_RECOVERY_UNAVAILABLE');
  const directory=profiles.require(source,profile);
  const file=fs.lstatSync(helperExecutable,{throwIfNoEntry:false});
  if(!file) throw new FlightError('KEYCHAIN_SETUP_REQUIRED');
  if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid?.()) throw new FlightError('KEYCHAIN_ACCESS_DENIED');
  return new Promise((resolve,reject)=>{
    const startedAfter=Date.now();
    const child=spawn(helperExecutable,[operation,source,profile],{
      stdio:['ignore','pipe','ignore'],
      env:{PATH:'/usr/bin:/bin',HOME:os.homedir(),LANG:'en_US.UTF-8',TMPDIR:os.tmpdir()},
    });
    let invalid=false;
    let killTimer:ReturnType<typeof setTimeout>|undefined;
    const interrupt=()=>{child.kill('SIGTERM');killTimer??=setTimeout(()=>child.kill('SIGKILL'),15_000);};
    process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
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
    const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);};
    child.once('error',()=>{cleanup();reject(new FlightError('UNEXPECTED_RESPONSE'));});
    child.once('close',code=>{
      cleanup();
      if(invalid){reject(new FlightError('UNEXPECTED_RESPONSE'));return;}
      try{
        const result=protocol.finish(code);
        if(operation==='recover' && child.pid) {
          const outcome=readRecoveryOutcome(directory,{helperPid:child.pid,startedAfter,result});
          if(outcome){for(const event of outcome.events)diagnosticStep(`recovery-${event}`);onEvidence?.(outcome.events);}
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
}
