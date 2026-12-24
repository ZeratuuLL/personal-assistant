import {readRecoveryOutcome, type RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertInstallationTarget, installationArguments, readInstallationConnection, type InstallationTarget} from '../../browser-extension/src/installation-target.js';
export class CredentialClientError extends Error { constructor(readonly code:'INVALID_INPUT'|'KEYCHAIN_SETUP_REQUIRED'|'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED'|'KEYCHAIN_ACCESS_DENIED'|'UNEXPECTED_RESPONSE'){super(code);} }

export const accessorBundle = path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantKeychainAccessor.app');
export const accessorExecutable = path.join(accessorBundle,'Contents','MacOS','PersonalAssistantKeychainAccessor');
export type AccessorOperation = 'enroll'|'migrate'|'status'|'recover';
export type AccessorResult = 'enrolled'|'not-enrolled'|'authenticated'|'vault-locked'|'access-denied'|'invalid-input'|'unsupported'|'profile-busy'|'verification-required'|'credential-rejected'|'unknown-page'|'network-error'|'accessor-invalid'|'migration-required'|'migration-incomplete'|'interaction-required'|'conflict'|'cleanup-pending'|'invalid-payload'|'accessor-update-required'|'authorization-incomplete'|'cancelled'|'failed';
const results = new Set<AccessorResult>(['enrolled','not-enrolled','authenticated','vault-locked','access-denied','invalid-input','unsupported','profile-busy','verification-required','credential-rejected','unknown-page','network-error','accessor-invalid','migration-required','migration-incomplete','interaction-required','conflict','cleanup-pending','invalid-payload','accessor-update-required','authorization-incomplete','cancelled','failed']);
const unexpectedResponse=()=>new CredentialClientError('UNEXPECTED_RESPONSE');
export function parseAccessorResult(output:string, exit:number|null,unexpected:()=>Error=unexpectedResponse):AccessorResult {
  if (!/^[a-z-]+\n$/.test(output) || !results.has(output.trim() as AccessorResult)) throw unexpected();
  const result=output.trim() as AccessorResult;
  if ((result==='authenticated'||result==='enrolled') && exit!==0) throw unexpected();
  return result;
}
export class AccessorOutput {
  private buffer='';
  private output='';
  private received=0;
  private verificationSeen=false;
  constructor(private readonly allowVerification=false,private readonly onVerification?:()=>void,private readonly unexpected:()=>Error=unexpectedResponse){}
  push(chunk:Buffer):void {
    this.received+=chunk.length;
    if(this.received>256)throw this.unexpected();
    this.buffer+=chunk.toString('utf8');
    while(this.buffer.includes('\n')) {
      const end=this.buffer.indexOf('\n');
      const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1);
      if(line==='verification-ready' && this.allowVerification && !this.verificationSeen && !this.output) {
        this.verificationSeen=true;this.onVerification?.();
      }else if(results.has(line as AccessorResult) && !this.output)this.output=line+'\n';
      else throw this.unexpected();
    }
  }
  finish(exit:number|null):AccessorResult {
    if(this.buffer)throw this.unexpected();
    return parseAccessorResult(this.output,exit,this.unexpected);
  }
}
export interface AccessorInvocationOptions {verifyAccess?:boolean; target?:InstallationTarget}
function accessorArguments(operation:AccessorOperation,source:string,profile:string,options:AccessorInvocationOptions={}):string[]{
  if(options.verifyAccess!==undefined&&(operation!=='status'||typeof options.verifyAccess!=='boolean'))throw new CredentialClientError('INVALID_INPUT');
  return [operation,source,profile,...(options.verifyAccess?['--verify-access']:[])];
}
export function accessorPlistSupported(plist:string):boolean{
  return plist.length<=65_536&&/<key>CFBundleIdentifier<\/key>\s*<string>com\.personal-assistant\.keychain-accessor<\/string>/.test(plist)&&/<key>PAAccessorProtocolVersion<\/key>\s*<integer>4<\/integer>/.test(plist);
}
function validateAccessorInstall():void{
  for(const [target,kind] of [[accessorBundle,'directory'],[path.join(accessorBundle,'Contents'),'directory'],[path.join(accessorBundle,'Contents','MacOS'),'directory'],[accessorExecutable,'file'],[path.join(accessorBundle,'Contents','Info.plist'),'file']] as const){
    const stat=fs.lstatSync(target,{throwIfNoEntry:false});
    if(!stat)throw new CredentialClientError('KEYCHAIN_ACCESSOR_UPDATE_REQUIRED');
    if(stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(kind==='file'?!stat.isFile():!stat.isDirectory()))throw new CredentialClientError('KEYCHAIN_ACCESS_DENIED');
  }
  const plist=fs.readFileSync(path.join(accessorBundle,'Contents','Info.plist'),'utf8');
  if(!accessorPlistSupported(plist))throw new CredentialClientError('KEYCHAIN_ACCESSOR_UPDATE_REQUIRED');
}
export async function callCredentialAccessor(operation:AccessorOperation, source:string, profile:string, directory:string, onVerification?:()=>void, onEvidence?:(events:RecoveryEvent[])=>void, options:AccessorInvocationOptions={}):Promise<AccessorResult> {
  // A profile alias may join its segments with single dots; a source name may not.
  if(!/^[a-z0-9_-]{1,32}$/.test(source)||profile.length>32||!/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(profile))throw new CredentialClientError('INVALID_INPUT');
  const args=accessorArguments(operation,source,profile,options);
  const expected=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
  if(directory!==expected)throw new CredentialClientError('INVALID_INPUT');
  return runAccessor(operation,args,{target:options.target,onVerification,onRecoveryResult:expected=>{
    const outcome=readRecoveryOutcome(directory,expected);
    if(outcome)onEvidence?.(outcome.events);
  }});
}

export async function runAccessor(operation:AccessorOperation,args:string[],options:{
  target?:InstallationTarget;
  signal?:AbortSignal;
  onVerification?:()=>void;
  onRecoveryResult?:(expected:{helperPid:number;startedAfter:number;result:AccessorResult})=>void;
}={}):Promise<AccessorResult> {
  const target=options.target===undefined?undefined:Object.freeze({...options.target});
  if(target!==undefined){
    assertInstallationTarget(target);
    if(operation!=='recover'||args[0]!=='recover'||!['alaska','delta','united','ihg','hilton','marriott'].includes(args[1]??''))throw new CredentialClientError('INVALID_INPUT');
  }
  if(args.includes('--installation')||args.includes('--extension-id'))throw new CredentialClientError('INVALID_INPUT');
  const joint=target?.kind==='joint'?target:undefined;
  const hotel=joint&&['ihg','hilton','marriott'].includes(args[1]??'');
  const profile=args[2]??'';
  if(hotel&&!/^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(profile))throw new CredentialClientError('INVALID_INPUT');
  const connection=joint?JSON.stringify(readInstallationConnection(joint)):undefined;
  const profilesRoot=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles');
  // Selection alone grants no recovery authority. This public proof is separate
  // from the worker's independent admission and never enrolls or repairs pins.
  const hotelAdmission=hotel?await import('../../hotel-harness/src/connector/installation.js'):undefined;
  const proof=hotelAdmission&&joint?await hotelAdmission.readJointHotelProof(profilesRoot,profile,joint):undefined;
  const checkTarget=()=>{
    if(joint&&options.signal?.aborted)throw new CredentialClientError('UNEXPECTED_RESPONSE');
    if(joint&&JSON.stringify(readInstallationConnection(joint))!==connection)throw new CredentialClientError('INVALID_INPUT');
    if(proof)hotelAdmission!.assertJointHotelProof(profilesRoot,profile,proof);
  };
  const invocation=[...args,...(target?installationArguments(target):[])];
  validateAccessorInstall();
  checkTarget();
  return new Promise((resolve,reject)=>{
    const startedAfter=Date.now();
    const child=spawn(accessorExecutable,invocation,{
      stdio:['ignore','pipe','ignore'],
      env:{PATH:'/usr/bin:/bin',HOME:os.homedir(),LANG:'en_US.UTF-8',TMPDIR:os.tmpdir()},
    });
    let invalid=false;
    let killTimer:ReturnType<typeof setTimeout>|undefined;
    const interrupt=()=>{child.kill('SIGTERM');killTimer??=setTimeout(()=>child.kill('SIGKILL'),15_000);};
    process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
    options.signal?.addEventListener('abort',interrupt,{once:true});
    let timer=(operation==='enroll'||operation==='migrate')?undefined:setTimeout(()=>{invalid=true;interrupt();},110_000);
    const protocol=new AccessorOutput(operation==='recover',()=>{
      checkTarget();
      clearTimeout(timer);timer=undefined;
      options.onVerification?.();
    });
    child.stdout.on('data',(chunk:Buffer)=>{
      if(invalid)return;
      try{protocol.push(chunk);}catch{invalid=true;interrupt();}
    });
    const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);options.signal?.removeEventListener('abort',interrupt);};
    child.once('error',()=>{cleanup();reject(new CredentialClientError('UNEXPECTED_RESPONSE'));});
    child.once('close',code=>{
      cleanup();
      if(invalid){reject(new CredentialClientError('UNEXPECTED_RESPONSE'));return;}
      try{
        checkTarget();
        const result=protocol.finish(code);
        // Receipt policy runs synchronously here so callback failures retain the
        // same result/error ordering as output validation and process cleanup.
        if(operation==='recover' && child.pid)options.onRecoveryResult?.({helperPid:child.pid,startedAfter,result});
        resolve(result);
      }catch{reject(new CredentialClientError('UNEXPECTED_RESPONSE'));}
    });
  });
}
