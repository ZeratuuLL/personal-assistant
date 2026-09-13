import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {FlightError} from './errors.js';
import {sourceCatalog, type SourceName} from './sources.js';
import {isHotelSource, type HotelSource} from '../../hotel-harness/src/sources.js';
export type AccountSource=SourceName|HotelSource;
export function isAccountSource(value:unknown):value is AccountSource {
  return typeof value==='string'&&(Object.hasOwn(sourceCatalog,value)||isHotelSource(value));
}

export interface AccountBinding {
  version:1; source:AccountSource; profile:string; salt:string; identityDigest:string;
  browserSubdir:string; establishedAt:number;
}
const filename='.account-binding.json';
const subdirPattern=/^\.account-session-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const keys=['browserSubdir','establishedAt','identityDigest','profile','salt','source','version'];
const invalid=():never=>{throw new FlightError('ACCOUNT_BINDING_INVALID');};
export function validAccountBinding(value:unknown,source:AccountSource,profile:string):value is AccountBinding {
  if(!isAccountSource(source)||!value||typeof value!=='object'||Array.isArray(value))return false;
  const v=value as AccountBinding;
  return JSON.stringify(Object.keys(v).sort())===JSON.stringify(keys) && v.version===1 && v.source===source && v.profile===profile &&
    typeof v.salt==='string' && /^[a-f0-9]{64}$/.test(v.salt) && typeof v.identityDigest==='string' && /^[a-f0-9]{64}$/.test(v.identityDigest) &&
    typeof v.browserSubdir==='string' && subdirPattern.test(v.browserSubdir) && Number.isSafeInteger(v.establishedAt) && v.establishedAt>0;
}
export function accountBrowserDirectory(directory:string,subdir:string):string {
  if(!subdirPattern.test(subdir))return invalid();
  const selected=path.join(directory,subdir);
  if(path.dirname(selected)!==path.resolve(directory))return invalid();
  const stat=fs.lstatSync(selected,{throwIfNoEntry:false});
  if(!stat?.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(stat.mode&0o077)!==0)return invalid();
  return selected;
}
export function readAccountBinding(directory:string,source:AccountSource,profile:string):AccountBinding|undefined {
  if(!isAccountSource(source))return invalid();
  let fd:number|undefined;
  try {
    try {fd=fs.openSync(path.join(directory,filename),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o777)!==0o600||stat.size>4096||stat.size===0)return invalid();
    const bytes=Buffer.alloc(4097);const size=fs.readSync(fd,bytes,0,bytes.length,null);
    if(size>4096)return invalid();
    const value:unknown=JSON.parse(bytes.subarray(0,size).toString('utf8'));
    if(!validAccountBinding(value,source,profile))return invalid();
    accountBrowserDirectory(directory,value.browserSubdir);
    return value;
  } catch {return invalid();}
  finally {if(fd!==undefined)fs.closeSync(fd);}
}
export function identityDigest(salt:string,identity:string):string {
  return createHash('sha256').update(salt+'\0'+identity).digest('hex');
}
export function accountMatches(binding:AccountBinding,identity:string):boolean {
  return timingSafeEqual(Buffer.from(binding.identityDigest,'hex'),Buffer.from(identityDigest(binding.salt,identity),'hex'));
}
export function newAccountCandidate(directory:string):string {
  const subdir='.account-session-'+randomUUID();
  fs.mkdirSync(path.join(directory,subdir),{mode:0o700});
  return subdir;
}
// Caller owns the source/profile lock. Only the signed worker calls this in production,
// after password submission or an explicit human login in a fresh private candidate,
// identity extraction and successful browser close.
export function establishAccountBinding(directory:string, source:AccountSource,profile:string,subdir:string,identity:string,
  proof:{passwordSubmitted:boolean;browserClosed:boolean;humanEnrollment?:{freshCandidate:boolean;handoffRequested:boolean}},expected?:AccountBinding):AccountBinding {
  const human=proof.humanEnrollment?.freshCandidate===true&&proof.humanEnrollment.handoffRequested===true;
  if((!proof.passwordSubmitted&&!human)||!proof.browserClosed||!identity||identity.length>256)return invalid();
  if(expected&&!accountMatches(expected,identity))throw new FlightError('IDENTITY_MISMATCH');
  const salt=expected?.salt??randomBytes(32).toString('hex');
  const value:AccountBinding={version:1,source,profile,salt,identityDigest:identityDigest(salt,identity),browserSubdir:subdir,establishedAt:Date.now()};
  if(!validAccountBinding(value,source,profile))return invalid();
  accountBrowserDirectory(directory,subdir);
  const temporary=path.join(directory,filename+'.'+randomUUID());
  try {
    fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});
    fs.renameSync(temporary,path.join(directory,filename));
  } finally {try{fs.unlinkSync(temporary);}catch{}}
  return value;
}
export function bindingProvenance(binding:AccountBinding):string {
  return createHash('sha256').update(JSON.stringify(binding)).digest('hex');
}
