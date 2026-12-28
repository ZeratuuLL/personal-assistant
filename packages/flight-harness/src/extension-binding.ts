import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {FlightError} from './errors.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../flight-transport/src/account-protocol.js';
import type {ProofVerification} from './extension-runtime/account-result.js';
import type {SourceName as AccountSource} from './sources.js';
import {assertInstallationTarget, readInstallationConnection, type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {flightInstallation} from './installation.js';
export interface ExtensionBinding extends AccountProof {
 version:2;transport:'extension';source:AccountSource;profile:string;extensionId:string;establishedAt:number;
}
const bindingFile='.extension-account-binding.json';
const invalid=():never=>{throw new FlightError('ACCOUNT_BINDING_INVALID');};
function bindingPath(directory:string,extensionId:string,target:InstallationTarget|undefined,create=false):string {
 if(target)assertInstallationTarget(target);
 if(target?.kind!=='joint')return path.join(directory,bindingFile);
 if(target.extensionId!==extensionId||readInstallationConnection(target).extensionId!==extensionId)return invalid();
 return jointBindingPath(directory,extensionId,create);
}
function jointBindingPath(directory:string,extensionId:string,create=false):string {
 const parent=path.join(directory,'.extension-account-bindings');
 if(create&&!fs.lstatSync(parent,{throwIfNoEntry:false}))fs.mkdirSync(parent,{mode:0o700});
 const stat=fs.lstatSync(parent,{throwIfNoEntry:false});
 if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(stat.mode&0o7777)!==0o700))return invalid();
 return path.join(parent,extensionId+'.json');
}
export function validExtensionBinding(v:unknown,source:AccountSource,profile:string,extensionId:string):v is ExtensionBinding {
 return exactKeys(v,['version','transport','source','profile','extensionId','salt','identityDigest','establishedAt']) &&
  v.version===2&&v.transport==='extension'&&v.source===source&&v.profile===profile&&/^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(profile)&&
  v.extensionId===extensionId&&/^[a-p]{32}$/.test(extensionId)&&validProof({salt:v.salt,identityDigest:v.identityDigest})&&Number.isSafeInteger(v.establishedAt)&&Number(v.establishedAt)>0;
}
export function readExtensionBinding(directory:string,source:AccountSource,profile:string,extensionId:string,target=flightInstallation()):ExtensionBinding|undefined {
 return readBinding(()=>bindingPath(directory,extensionId,target),source,profile,extensionId);
}
/** The account association saved for a joint installation ID, without reading that installation: for
 * the password route, which must keep working while the browser extension is updated. */
export function readAccountAssociation(directory:string,source:AccountSource,profile:string,extensionId:string):ExtensionBinding|undefined {
 if(!/^[a-p]{32}$/.test(extensionId))return invalid();
 return readBinding(()=>jointBindingPath(directory,extensionId),source,profile,extensionId);
}
function readBinding(file:()=>string,source:AccountSource,profile:string,extensionId:string):ExtensionBinding|undefined {
 let fd:number|undefined;
 try {
  try{fd=fs.openSync(file(),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o777)!==0o600||stat.size>4096||stat.size===0)return invalid();
  const bytes=Buffer.alloc(4097);const length=fs.readSync(fd,bytes,0,bytes.length,null);if(length>4096)return invalid();
  const value:unknown=JSON.parse(bytes.subarray(0,length).toString('utf8'));
  if(!validExtensionBinding(value,source,profile,extensionId))return invalid();return value;
 }catch{return invalid();}finally{if(fd!==undefined)fs.closeSync(fd);}
}
const sameProof=(a:AccountProof,b:AccountProof)=>a.salt===b.salt&&timingSafeEqual(Buffer.from(a.identityDigest,'hex'),Buffer.from(b.identityDigest,'hex'));
// The browser compared the signed-in account with these saved proofs and matched.
const verified=(verification:ProofVerification|null|undefined,proof:AccountProof)=>
 !!verification&&verification.outcome==='match'&&(sameProof(verification.primary,proof)||!!verification.secondary&&sameProof(verification.secondary,proof));
// Separate schema and file: no extension binding can select a managed Chrome
// directory. Caller holds the profile lock. A joint association is established
// only by the explicit credential-free operator, after confirmed host cleanup.
// The account identifier never reaches this process: `proof` is the browser's
// salted digest of the account it authenticated.
export function establishExtensionBinding(directory:string,source:AccountSource,profile:string,extensionId:string,proof:AccountProof,
 authority:{passwordAttempted:boolean;identityAnchor?:AccountProof;verification?:ProofVerification|null;revalidate?:()=>void},expected?:ExtensionBinding,target=flightInstallation()):ExtensionBinding {
 if(target?.kind==='joint'&&(authority.passwordAttempted||!authority.identityAnchor||!authority.revalidate||expected!==undefined))return invalid();
 authority.revalidate?.();
 if((!authority.passwordAttempted&&!authority.identityAnchor)||!validProof(proof))return invalid();
 if(authority.identityAnchor&&(!validProof(authority.identityAnchor)||!verified(authority.verification,authority.identityAnchor)))throw new FlightError('IDENTITY_MISMATCH');
 const existing=readExtensionBinding(directory,source,profile,extensionId,target);
 if(JSON.stringify(existing)!==JSON.stringify(expected))return invalid();
 if(expected&&!verified(authority.verification,expected))throw new FlightError('IDENTITY_MISMATCH');
 if(expected)return expected;
 const value:ExtensionBinding={version:2,transport:'extension',source,profile,extensionId,salt:proof.salt,identityDigest:proof.identityDigest,establishedAt:Date.now()};
 if(!validExtensionBinding(value,source,profile,extensionId))return invalid();
 const destination=bindingPath(directory,extensionId,target,true),temporary=destination+'.'+randomUUID();
 try {fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});bindingPath(directory,extensionId,target);authority.revalidate?.();fs.linkSync(temporary,destination);}
 finally {fs.rmSync(temporary,{force:true});}
 return value;
}

// Hash only a validated binding, in canonical order, independently of JSON key order.
export function extensionBindingProvenance(binding:ExtensionBinding):string {
 return createHash('sha256').update(JSON.stringify([
  'pa.extension-cache-provenance.v1',binding.version,binding.transport,
  binding.source,binding.profile,binding.extensionId,binding.salt,
  binding.identityDigest,binding.establishedAt,
 ])).digest('hex');
}
