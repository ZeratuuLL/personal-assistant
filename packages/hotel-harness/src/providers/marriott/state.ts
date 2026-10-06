import { createHash,randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validProof,type AccountProof } from '../../../../browser-extension/src/account-protocol.js';
import { privateRead,type Connection } from '../../../../browser-extension/src/install.js';
import { exactKeys } from '../../../../browser-extension/src/protocol.js';
import { hotelBrowserError,readHotelConnection } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { Sessions,validate } from '../../session.js';

export const marriottAccountBindingName='.marriott-account-binding.json';
export const marriottRecoverySuppressionName='.marriott-recovery-suppression.json';
export interface MarriottAccountTransport {source:'hilton';profile:string;extensionId:string}
export interface MarriottAccountBinding extends AccountProof {version:1;source:'marriott';profile:string;transport:MarriottAccountTransport;establishedAt:number}
export interface MarriottRecoverySuppression {version:1;source:'marriott';profile:string;transport:MarriottAccountTransport;bindingFingerprint:string;reason:'password-effect-unknown';createdAt:number}

function invalid():never {throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
function bindingFile(profile:string,sessions:Sessions):string {return path.join(sessions.directory('marriott',profile),marriottAccountBindingName);}
function suppressionFile(profile:string,sessions:Sessions):string {return path.join(sessions.directory('marriott',profile),marriottRecoverySuppressionName);}
// The current connection is derived only from the caller-selected route's
// transport profile, never from a value carried inside the saved binding.
function currentTransportConnection(route:MarriottPublicRoute,sessions:Sessions):Connection {
 try{return readHotelConnection(sessions.directory('hilton',route.transport.profile),'hilton',route.transport.profile);}
 catch(error){throw hotelBrowserError(error);}
}
function validTransportShape(value:unknown):value is MarriottAccountTransport {
 return exactKeys(value,['source','profile','extensionId'])&&value.source==='hilton'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&
  typeof value.extensionId==='string'&&/^[a-p]{32}$/.test(value.extensionId);
}
// Structural validity only. Freshness against the live route/connection is a
// separate, ordered check so a stale transport profile is distinguishable
// from a genuinely corrupted file.
function validBindingShape(value:unknown,profile:string):value is MarriottAccountBinding {
 if(!exactKeys(value,['version','source','profile','transport','salt','identityDigest','establishedAt'])||value.version!==1||value.source!=='marriott'||value.profile!==profile)return false;
 if(!validTransportShape(value.transport)||!validProof({salt:value.salt,identityDigest:value.identityDigest}))return false;
 return Number.isSafeInteger(value.establishedAt)&&Number(value.establishedAt)>0;
}
export function readMarriottAccountBinding(profile:string,sessions=new Sessions()):{route:MarriottPublicRoute;connection:Connection;binding:MarriottAccountBinding} {
 validate('marriott',profile);
 const route=readMarriottPublicRoute(profile,sessions),file=bindingFile(profile,sessions);
 if(!fs.lstatSync(file,{throwIfNoEntry:false}))throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{invalid();}
 if(!validBindingShape(value,profile))invalid();
 const binding=value as MarriottAccountBinding;
 if(binding.transport.profile!==route.transport.profile)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 // Only a binding whose transport profile still matches the current route
 // reaches a live connection read, so a stale route never masks itself as an
 // unrelated transport failure.
 const connection=currentTransportConnection(route,sessions);
 if(binding.transport.extensionId!==connection.extensionId)invalid();
 return {route,connection,binding};
}
// Write-once: an already-attached account is never silently replaced or
// rebound. Callers hold the agreed marriott/hilton dual lock; this function
// acquires none and trusts an already-prepared, already-locked directory.
export function establishMarriottAccountBinding(profile:string,proof:AccountProof,sessions=new Sessions()):MarriottAccountBinding {
 validate('marriott',profile);
 if(!validProof(proof))invalid();
 const route=readMarriottPublicRoute(profile,sessions),connection=currentTransportConnection(route,sessions);
 const file=bindingFile(profile,sessions);
 if(fs.lstatSync(file,{throwIfNoEntry:false}))throw new HotelError('PROFILE_ALREADY_EXISTS');
 const binding:MarriottAccountBinding={version:1,source:'marriott',profile,transport:{source:'hilton',profile:route.transport.profile,extensionId:connection.extensionId},salt:proof.salt,identityDigest:proof.identityDigest,establishedAt:Date.now()};
 const temp=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temp,JSON.stringify(binding)+'\n',{flag:'wx',mode:0o600});fs.linkSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;throw new HotelError('PROFILE_ALREADY_EXISTS');}
 finally{fs.rmSync(temp,{force:true});}
 return binding;
}
function suppressionFingerprint(binding:MarriottAccountBinding):string {
 return createHash('sha256').update([
  binding.source,binding.profile,binding.transport.source,binding.transport.profile,
  binding.transport.extensionId,binding.salt,binding.identityDigest,
 ].join('\0')).digest('hex');
}
function validSuppression(value:unknown,binding:MarriottAccountBinding):value is MarriottRecoverySuppression {
 if(!exactKeys(value,['version','source','profile','transport','bindingFingerprint','reason','createdAt']))return false;
 return value.version===1&&value.source==='marriott'&&value.profile===binding.profile&&
  exactKeys(value.transport,['source','profile','extensionId'])&&value.transport.source===binding.transport.source&&value.transport.profile===binding.transport.profile&&value.transport.extensionId===binding.transport.extensionId&&
  value.bindingFingerprint===suppressionFingerprint(binding)&&value.reason==='password-effect-unknown'&&Number.isSafeInteger(value.createdAt)&&Number(value.createdAt)>0;
}
export function hasMarriottRecoverySuppression(profile:string,sessions=new Sessions()):boolean {
 validate('marriott',profile);return !!fs.lstatSync(suppressionFile(profile,sessions),{throwIfNoEntry:false});
}
export function marriottRecoverySuppressed(profile:string,binding:MarriottAccountBinding,sessions=new Sessions()):boolean {
 validate('marriott',profile);if(binding.profile!==profile)invalid();
 const file=suppressionFile(profile,sessions),entry=fs.lstatSync(file,{throwIfNoEntry:false});if(!entry)return false;
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{invalid();}
 if(!validSuppression(value,binding))invalid();return true;
}
export function suppressMarriottRecovery(profile:string,binding:MarriottAccountBinding,sessions=new Sessions()):void {
 validate('marriott',profile);if(binding.profile!==profile)invalid();
 const value:MarriottRecoverySuppression={version:1,source:'marriott',profile:binding.profile,transport:binding.transport,bindingFingerprint:suppressionFingerprint(binding),reason:'password-effect-unknown',createdAt:Date.now()};
 const file=suppressionFile(profile,sessions),temp=file+'.'+randomBytes(12).toString('hex');
 try{if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;invalid();}
 finally{fs.rmSync(temp,{force:true});}
}
export function clearMarriottRecoverySuppression(profile:string,binding:MarriottAccountBinding,sessions=new Sessions()):boolean {
 validate('marriott',profile);if(binding.profile!==profile)invalid();
 const file=suppressionFile(profile,sessions);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;
 if(!marriottRecoverySuppressed(profile,binding,sessions))return false;
 try{fs.unlinkSync(file);return true;}catch{invalid();}
}

export const marriottPublicRouteName='.marriott-public-route.json';
export interface MarriottPublicRoute {version:1;source:'marriott';profile:string;transport:{source:'hilton';profile:string}}
export function readMarriottPublicRoute(profile:string,sessions=new Sessions()):MarriottPublicRoute {
 validate('marriott',profile);const file=path.join(sessions.directory('marriott',profile),marriottPublicRouteName);
 try{
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))throw new HotelError('MARRIOTT_PUBLIC_ROUTE_REQUIRED');
  const v:unknown=JSON.parse(privateRead(file,4096));
  if(!exactKeys(v,['version','source','profile','transport'])||v.version!==1||v.source!=='marriott'||v.profile!==profile||!exactKeys(v.transport,['source','profile'])||v.transport.source!=='hilton'||typeof v.transport.profile!=='string')throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
  validate(v.transport.source,v.transport.profile);return v as unknown as MarriottPublicRoute;
 }catch(e){if(e instanceof HotelError)throw e;throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
}
export async function setupMarriottPublicRoute(profile:string,transportSource:string|undefined,transportProfile:string|undefined,sessions=new Sessions()):Promise<string>{
 validate('marriott',profile);validate(transportSource,transportProfile);
 if(transportSource!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');
 try{
  // Validate the already-installed transport directly, never its account binding.
  readHotelConnection(sessions.directory('hilton',transportProfile),'hilton',transportProfile);
  await sessions.locked('hilton',transportProfile,async directory=>{readHotelConnection(directory,'hilton',transportProfile);});
  await sessions.locked('marriott',profile,async directory=>{
   const file=path.join(directory,marriottPublicRouteName);if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
   const route:MarriottPublicRoute={version:1,source:'marriott',profile,transport:{source:'hilton',profile:transportProfile}},temp=file+'.'+randomBytes(12).toString('hex');
   try{fs.writeFileSync(temp,JSON.stringify(route)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
  });
  return `Marriott ${profile} uses the existing ordinary Chrome installation ${transportSource}/${transportProfile}. Allow the Hotels extension access to www.marriott.com and keep that Chrome profile running. Public search is ready. To bind the intended signed-in account, run hotel auth attach --source marriott --profile ${profile}.`;
 }catch(e){throw hotelBrowserError(e);}
}
