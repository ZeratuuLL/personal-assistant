import {readRecoveryOutcome, type RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export class CredentialClientError extends Error { constructor(readonly code:'INVALID_INPUT'|'KEYCHAIN_SETUP_REQUIRED'|'KEYCHAIN_ACCESS_DENIED'|'UNEXPECTED_RESPONSE'){super(code);} }

export const helperBundle = path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantHelper.app');
export const helperExecutable = path.join(helperBundle,'Contents','MacOS','PersonalAssistantHelper');
export type HelperOperation = 'enroll'|'authorize'|'status'|'recover';
export type HelperResult = 'enrolled'|'not-enrolled'|'authenticated'|'vault-locked'|'access-denied'|'invalid-input'|'unsupported'|'profile-busy'|'verification-required'|'credential-rejected'|'unknown-page'|'network-error'|'helper-invalid'|'cancelled'|'failed';
const results = new Set<HelperResult>(['enrolled','not-enrolled','authenticated','vault-locked','access-denied','invalid-input','unsupported','profile-busy','verification-required','credential-rejected','unknown-page','network-error','helper-invalid','cancelled','failed']);
export function parseHelperResult(output:string, exit:number|null):HelperResult {
  if (!/^[a-z-]+\n$/.test(output) || !results.has(output.trim() as HelperResult)) throw new CredentialClientError('UNEXPECTED_RESPONSE');
  const result=output.trim() as HelperResult;
  if ((result==='authenticated'||result==='enrolled') && exit!==0) throw new CredentialClientError('UNEXPECTED_RESPONSE');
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
    if(this.received>256)throw new CredentialClientError('UNEXPECTED_RESPONSE');
    this.buffer+=chunk.toString('utf8');
    while(this.buffer.includes('\n')) {
      const end=this.buffer.indexOf('\n');
      const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1);
      if(line==='verification-ready' && this.allowVerification && !this.verificationSeen && !this.output) {
        this.verificationSeen=true;this.onVerification?.();
      }else if(results.has(line as HelperResult) && !this.output)this.output=line+'\n';
      else throw new CredentialClientError('UNEXPECTED_RESPONSE');
    }
  }
  finish(exit:number|null):HelperResult {
    if(this.buffer)throw new CredentialClientError('UNEXPECTED_RESPONSE');
    return parseHelperResult(this.output,exit);
  }
}
export interface HelperInvocationOptions {verifyAccess?:boolean}
export async function callCredentialHelper(operation:HelperOperation, source:string, profile:string, directory:string, onVerification?:()=>void, onEvidence?:(events:RecoveryEvent[])=>void, options:HelperInvocationOptions={}):Promise<HelperResult> {
  if(!/^[a-z0-9_-]{1,32}$/.test(source)||!/^[a-z0-9_-]{1,32}$/.test(profile))throw new CredentialClientError('INVALID_INPUT');
  if(options.verifyAccess!==undefined&&(operation!=='status'||typeof options.verifyAccess!=='boolean'))throw new CredentialClientError('INVALID_INPUT');
  const expected=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
  if(directory!==expected)throw new CredentialClientError('INVALID_INPUT');
  const file=fs.lstatSync(helperExecutable,{throwIfNoEntry:false});
  if(!file) throw new CredentialClientError('KEYCHAIN_SETUP_REQUIRED');
  if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid?.()) throw new CredentialClientError('KEYCHAIN_ACCESS_DENIED');
  return new Promise((resolve,reject)=>{
    const startedAfter=Date.now();
    const child=spawn(helperExecutable,[operation,source,profile,...(options.verifyAccess?['--verify-access']:[])],{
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
      onVerification?.();
    });
    child.stdout.on('data',(chunk:Buffer)=>{
      if(invalid)return;
      try{protocol.push(chunk);}catch{invalid=true;interrupt();}
    });
    const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);};
    child.once('error',()=>{cleanup();reject(new CredentialClientError('UNEXPECTED_RESPONSE'));});
    child.once('close',code=>{
      cleanup();
      if(invalid){reject(new CredentialClientError('UNEXPECTED_RESPONSE'));return;}
      try{
        const result=protocol.finish(code);
        if(operation==='recover' && child.pid) {
          const outcome=readRecoveryOutcome(directory,{helperPid:child.pid,startedAfter,result});
          if(outcome)onEvidence?.(outcome.events);
        }
        resolve(result);
      }catch{reject(new CredentialClientError('UNEXPECTED_RESPONSE'));}
    });
  });
}
