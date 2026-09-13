import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {identityDigest} from './account-binding.js';
import {FlightError} from './errors.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof,type AccountSource} from '../../browser-extension/src/account-protocol.js';
export interface ExtensionBinding extends AccountProof {
 version:2;transport:'extension';source:AccountSource;profile:string;extensionId:string;establishedAt:number;
}
const bindingFile=(browser:'chrome'|'firefox')=>browser==='firefox'?'.firefox-account-binding.json':'.extension-account-binding.json';
const invalid=():never=>{throw new FlightError('ACCOUNT_BINDING_INVALID');};
export function validExtensionBinding(v:unknown,source:AccountSource,profile:string,extensionId:string):v is ExtensionBinding {
 return exactKeys(v,['version','transport','source','profile','extensionId','salt','identityDigest','establishedAt']) &&
  v.version===2&&v.transport==='extension'&&v.source===source&&v.profile===profile&&/^[a-z0-9_-]{1,32}$/.test(profile)&&
  v.extensionId===extensionId&&/^[a-p]{32}$/.test(extensionId)&&validProof({salt:v.salt,identityDigest:v.identityDigest})&&Number.isSafeInteger(v.establishedAt)&&Number(v.establishedAt)>0;
}
export function readExtensionBinding(directory:string,source:AccountSource,profile:string,extensionId:string,browser:'chrome'|'firefox'='chrome'):ExtensionBinding|undefined {
 const fileName=bindingFile(browser);
 let fd:number|undefined;
 try {
  try{fd=fs.openSync(path.join(directory,fileName),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o777)!==0o600||stat.size>4096||stat.size===0)return invalid();
  const bytes=Buffer.alloc(4097);const length=fs.readSync(fd,bytes,0,bytes.length,null);if(length>4096)return invalid();
  const value:unknown=JSON.parse(bytes.subarray(0,length).toString('utf8'));
  if(!validExtensionBinding(value,source,profile,extensionId))return invalid();return value;
 }catch{return invalid();}finally{if(fd!==undefined)fs.closeSync(fd);}
}
export function extensionAccountMatches(proof:AccountProof,identity:string):boolean {
 return timingSafeEqual(Buffer.from(proof.identityDigest,'hex'),Buffer.from(identityDigest(proof.salt,identity),'hex'));
}
// Separate schema and file: no extension binding can select a managed Chrome
// directory. Caller holds the profile lock; only the signed worker establishes it.
export function establishExtensionBinding(directory:string,source:AccountSource,profile:string,extensionId:string,identity:string,
 proof:{passwordAttempted:boolean;identityAnchor?:AccountProof},expected?:ExtensionBinding,browser:'chrome'|'firefox'='chrome'):ExtensionBinding {
 const fileName=bindingFile(browser);
 if((!proof.passwordAttempted&&!proof.identityAnchor)||!identity.trim()||identity.length>256||/[\u0000-\u001f\u007f]/.test(identity))return invalid();
 if(proof.identityAnchor&&(!validProof(proof.identityAnchor)||!extensionAccountMatches(proof.identityAnchor,identity)))throw new FlightError('IDENTITY_MISMATCH');
 const existing=readExtensionBinding(directory,source,profile,extensionId,browser);
 if(JSON.stringify(existing)!==JSON.stringify(expected))return invalid();
 if(expected&&!extensionAccountMatches(expected,identity))throw new FlightError('IDENTITY_MISMATCH');
 if(expected)return expected;
 const salt=randomBytes(32).toString('hex');
 const value:ExtensionBinding={version:2,transport:'extension',source,profile,extensionId,salt,identityDigest:identityDigest(salt,identity),establishedAt:Date.now()};
 if(!validExtensionBinding(value,source,profile,extensionId))return invalid();
 const temporary=path.join(directory,fileName+'.'+randomUUID());
 try {fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});fs.linkSync(temporary,path.join(directory,fileName));}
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
