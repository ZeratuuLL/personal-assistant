import {readRecoveryOutcome, type RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {hyattBootstrapArguments,type HyattAccountMode} from '../../credential-worker/src/recovery-route.js';
import {hotelProtocolVersion,hotelHiltonRecovery,hotelIhgRecovery,hotelMarriottRecovery} from '../../browser-extension/src/hotel/compatibility.mjs';
import {hyattWorkerExtensionMarker} from '../../browser-extension/src/hotel/hyatt-worker-marker.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
type WorkerInstallReason='missing-capability'|'ihg-account-stale'|'untrusted-manifest';
export class CredentialClientError extends Error { constructor(readonly code:'INVALID_INPUT'|'KEYCHAIN_SETUP_REQUIRED'|'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED'|'KEYCHAIN_WORKER_UPDATE_REQUIRED'|'KEYCHAIN_ACCESS_DENIED'|'UNEXPECTED_RESPONSE',readonly workerInstallReason?:WorkerInstallReason){super(code);} }

export const accessorBundle = path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantKeychainAccessor.app');
export const accessorExecutable = path.join(accessorBundle,'Contents','MacOS','PersonalAssistantKeychainAccessor');
export type AccessorOperation = 'enroll'|'migrate'|'status'|'recover';
export type AccessorResult = 'enrolled'|'not-enrolled'|'authenticated'|'vault-locked'|'access-denied'|'invalid-input'|'unsupported'|'profile-busy'|'verification-required'|'credential-rejected'|'unknown-page'|'network-error'|'accessor-invalid'|'migration-required'|'migration-incomplete'|'interaction-required'|'conflict'|'cleanup-pending'|'invalid-payload'|'accessor-update-required'|'authorization-incomplete'|'cancelled'|'failed';
const results = new Set<AccessorResult>(['enrolled','not-enrolled','authenticated','vault-locked','access-denied','invalid-input','unsupported','profile-busy','verification-required','credential-rejected','unknown-page','network-error','accessor-invalid','migration-required','migration-incomplete','interaction-required','conflict','cleanup-pending','invalid-payload','accessor-update-required','authorization-incomplete','cancelled','failed']);
export function parseAccessorResult(output:string, exit:number|null):AccessorResult {
  if (!/^[a-z-]+\n$/.test(output) || !results.has(output.trim() as AccessorResult)) throw new CredentialClientError('UNEXPECTED_RESPONSE');
  const result=output.trim() as AccessorResult;
  if ((result==='authenticated'||result==='enrolled') && exit!==0) throw new CredentialClientError('UNEXPECTED_RESPONSE');
  return result;
}
export class AccessorOutput {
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
      }else if(results.has(line as AccessorResult) && !this.output)this.output=line+'\n';
      else throw new CredentialClientError('UNEXPECTED_RESPONSE');
    }
  }
  finish(exit:number|null):AccessorResult {
    if(this.buffer)throw new CredentialClientError('UNEXPECTED_RESPONSE');
    return parseAccessorResult(this.output,exit);
  }
}
// hyattAccount is the internal first-login mode; omitted means bound recovery.
export interface AccessorInvocationOptions {verifyAccess?:boolean;hyattAccount?:HyattAccountMode}
const hyattBootstrapWorker='ordinary-extension-v3',hyattBoundWorkers=new Set(['ordinary-extension-v2',hyattBootstrapWorker]);
// Both Hyatt modes also require the worker built for this extension's exact
// Hyatt protocol versions; an older worker is refused before the accessor runs.
const hyattWorkerCurrent=(manifest:Record<string,unknown>)=>manifest.hotelHyattExtension===hyattWorkerExtensionMarker;
export function accessorArguments(operation:AccessorOperation,source:string,profile:string,options:AccessorInvocationOptions={}):string[]{
  if(options.verifyAccess!==undefined&&(operation!=='status'||typeof options.verifyAccess!=='boolean'))throw new CredentialClientError('INVALID_INPUT');
  if(options.hyattAccount!==undefined&&(operation!=='recover'||source!=='hyatt'||options.hyattAccount!=='bootstrap'))throw new CredentialClientError('INVALID_INPUT');
  return [operation,source,profile,...(options.verifyAccess?['--verify-access']:[]),...(options.hyattAccount?hyattBootstrapArguments:[])];
}
// Protocol 3 is unchanged. Explicit Hyatt bootstrap additionally requires the
// narrowly named native capability; older accessors cannot carry the mode.
export function accessorPlistSupported(plist:string,options:AccessorInvocationOptions={}):boolean{
  return plist.length<=65_536&&/<key>CFBundleIdentifier<\/key>\s*<string>com\.personal-assistant\.keychain-accessor<\/string>/.test(plist)&&/<key>PAAccessorProtocolVersion<\/key>\s*<integer>3<\/integer>/.test(plist)&&
    (options.hyattAccount!=='bootstrap'||/<key>PAHyattBootstrapRecoveryVersion<\/key>\s*<integer>1<\/integer>/.test(plist));
}
function validateAccessorInstall(options:AccessorInvocationOptions):void{
  for(const [target,kind] of [[accessorBundle,'directory'],[path.join(accessorBundle,'Contents'),'directory'],[path.join(accessorBundle,'Contents','MacOS'),'directory'],[accessorExecutable,'file'],[path.join(accessorBundle,'Contents','Info.plist'),'file']] as const){
    const stat=fs.lstatSync(target,{throwIfNoEntry:false});
    if(!stat)throw new CredentialClientError('KEYCHAIN_ACCESSOR_UPDATE_REQUIRED');
    if(stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(kind==='file'?!stat.isFile():!stat.isDirectory()))throw new CredentialClientError('KEYCHAIN_ACCESS_DENIED');
  }
  const plist=fs.readFileSync(path.join(accessorBundle,'Contents','Info.plist'),'utf8');
  if(!accessorPlistSupported(plist,options))throw new CredentialClientError('KEYCHAIN_ACCESSOR_UPDATE_REQUIRED');
}
function workerInstallReason(source:string,options:AccessorInvocationOptions):WorkerInstallReason|undefined {
  const manifestFile=path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  try {
    const stat=fs.lstatSync(manifestFile);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)return 'missing-capability';
    const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
    const supported=manifest.hotelProtocol===hotelProtocolVersion&&Array.isArray(manifest.recovery)&&manifest.recovery.includes(source)&&
      (source==='hilton'?manifest.hotelHiltonRecovery===hotelHiltonRecovery:source==='ihg'?manifest.hotelIhgRecovery===hotelIhgRecovery:source==='hyatt'?hyattWorkerCurrent(manifest)&&(options.hyattAccount==='bootstrap'?manifest.hotelHyattRecovery===hyattBootstrapWorker:hyattBoundWorkers.has(manifest.hotelHyattRecovery)):manifest.hotelMarriottRecovery===hotelMarriottRecovery);
    if(!supported)return 'missing-capability';
    if(source==='ihg'&&manifest.hotelIhgAccount!==ihgWorkerExtensionMarker)return 'ihg-account-stale';
    if(stat.uid!==process.getuid?.())return 'untrusted-manifest';
    return undefined;
  }catch{return 'missing-capability';}
}
export async function callCredentialAccessor(operation:AccessorOperation, source:string, profile:string, directory:string, onVerification?:()=>void, onEvidence?:(events:RecoveryEvent[])=>void, options:AccessorInvocationOptions={}):Promise<AccessorResult> {
  if(!/^[a-z0-9_-]{1,32}$/.test(source)||!/^[a-z0-9_-]{1,32}$/.test(profile))throw new CredentialClientError('INVALID_INPUT');
  const hotelRecovery=operation==='recover'&&(source==='hilton'||source==='ihg'||source==='marriott');
  const installReason=hotelRecovery?workerInstallReason(source,options):undefined;
  // The former hotel preflight preceded option validation. Owner rejection was
  // client-owned and followed it; retain that precedence with one manifest read.
  if(installReason&&installReason!=='untrusted-manifest')throw new CredentialClientError('KEYCHAIN_WORKER_UPDATE_REQUIRED',installReason);
  const args=accessorArguments(operation,source,profile,options);
  const expected=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
  if(directory!==expected)throw new CredentialClientError('INVALID_INPUT');
  if(installReason)throw new CredentialClientError('KEYCHAIN_WORKER_UPDATE_REQUIRED',installReason);
  if(operation==='recover'&&source==='hyatt'&&workerInstallReason(source,options))throw new CredentialClientError('KEYCHAIN_WORKER_UPDATE_REQUIRED');
  validateAccessorInstall(options);
  return new Promise((resolve,reject)=>{
    const startedAfter=Date.now();
    const child=spawn(accessorExecutable,args,{
      stdio:['ignore','pipe','ignore'],
      env:{PATH:'/usr/bin:/bin',HOME:os.homedir(),LANG:'en_US.UTF-8',TMPDIR:os.tmpdir()},
    });
    let invalid=false;
    let killTimer:ReturnType<typeof setTimeout>|undefined;
    const interrupt=()=>{child.kill('SIGTERM');killTimer??=setTimeout(()=>child.kill('SIGKILL'),15_000);};
    process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
    let timer=(operation==='enroll'||operation==='migrate')?undefined:setTimeout(()=>{invalid=true;interrupt();},110_000);
    const protocol=new AccessorOutput(operation==='recover',()=>{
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
