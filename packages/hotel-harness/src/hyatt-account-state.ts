import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {privateRead,type Connection} from '../../browser-extension/src/install.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../browser-extension/src/account-protocol.js';
import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {readHyattPublicRoute,type HyattPublicRoute} from './hyatt-public-route.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
import {hyattSuppressionMarker,hyattSuppressionMatches,type HyattSuppressionIdentity,type HyattSuppressionMarker} from '../../credential-worker/src/hyatt-suppression.js';

export const hyattAccountBindingName='.hyatt-account-binding.json';
export const hyattRecoverySuppressionName='.hyatt-recovery-suppression.json';
export interface HyattAccountTransport {source:'hilton';profile:string;extensionId:string}
export interface HyattAccountBinding extends AccountProof {version:1;source:'hyatt';profile:string;transport:HyattAccountTransport;establishedAt:number}
export type HyattRecoverySuppression=HyattSuppressionMarker;

function invalid():never {throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
function bindingFile(profile:string,sessions:Sessions):string {return path.join(sessions.directory('hyatt',profile),hyattAccountBindingName);}
function suppressionFile(profile:string,sessions:Sessions):string {return path.join(sessions.directory('hyatt',profile),hyattRecoverySuppressionName);}
// The current connection is derived only from the caller-selected route's
// transport profile, never from a value carried inside the saved binding.
function currentTransportConnection(route:HyattPublicRoute,sessions:Sessions):Connection {
 try{return readHotelDevelopmentConnection(sessions.directory('hilton',route.transport.profile),'hilton',route.transport.profile);}
 catch(error){throw hotelBrowserError(error);}
}
function validTransportShape(value:unknown):value is HyattAccountTransport {
 return exactKeys(value,['source','profile','extensionId'])&&value.source==='hilton'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&
  typeof value.extensionId==='string'&&/^[a-p]{32}$/.test(value.extensionId);
}
// Structural validity only. Freshness against the live route/connection is a
// separate, ordered check so a stale transport profile is distinguishable
// from a genuinely corrupted file.
function validBindingShape(value:unknown,profile:string):value is HyattAccountBinding {
 if(!exactKeys(value,['version','source','profile','transport','salt','identityDigest','establishedAt'])||value.version!==1||value.source!=='hyatt'||value.profile!==profile)return false;
 if(!validTransportShape(value.transport)||!validProof({salt:value.salt,identityDigest:value.identityDigest}))return false;
 return Number.isSafeInteger(value.establishedAt)&&Number(value.establishedAt)>0;
}
export function readHyattAccountBinding(profile:string,sessions=new Sessions()):{route:HyattPublicRoute;connection:Connection;binding:HyattAccountBinding} {
 validate('hyatt',profile);
 const route=readHyattPublicRoute(profile,sessions),file=bindingFile(profile,sessions);
 if(!fs.lstatSync(file,{throwIfNoEntry:false}))throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{invalid();}
 if(!validBindingShape(value,profile))invalid();
 const binding=value as HyattAccountBinding;
 if(binding.transport.profile!==route.transport.profile)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 // Only a binding whose transport profile still matches the current route
 // reaches a live connection read, so a stale route never masks itself as an
 // unrelated transport failure.
 const connection=currentTransportConnection(route,sessions);
 if(binding.transport.extensionId!==connection.extensionId)invalid();
 return {route,connection,binding};
}
// Write-once: an already-attached account is never silently replaced or
// rebound. Callers hold the agreed hyatt/hilton dual lock; this function
// acquires none and trusts an already-prepared, already-locked directory.
export function establishHyattAccountBinding(profile:string,proof:AccountProof,sessions=new Sessions()):HyattAccountBinding {
 validate('hyatt',profile);
 if(!validProof(proof))invalid();
 const route=readHyattPublicRoute(profile,sessions),connection=currentTransportConnection(route,sessions);
 const file=bindingFile(profile,sessions);
 if(fs.lstatSync(file,{throwIfNoEntry:false}))throw new HotelError('PROFILE_ALREADY_EXISTS');
 const binding:HyattAccountBinding={version:1,source:'hyatt',profile,transport:{source:'hilton',profile:route.transport.profile,extensionId:connection.extensionId},salt:proof.salt,identityDigest:proof.identityDigest,establishedAt:Date.now()};
 const temp=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temp,JSON.stringify(binding)+'\n',{flag:'wx',mode:0o600});fs.linkSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;throw new HotelError('PROFILE_ALREADY_EXISTS');}
 finally{fs.rmSync(temp,{force:true});}
 return binding;
}
export function readHyattRecoveryIdentity(profile:string,sessions=new Sessions()):HyattSuppressionIdentity {
 validate('hyatt',profile);
 // Missing is the only unbound case: malformed, stale or redirected binding
 // state remains an error rather than silently becoming bootstrap permission.
 if(fs.lstatSync(bindingFile(profile,sessions),{throwIfNoEntry:false}))return readHyattAccountBinding(profile,sessions).binding;
 const route=readHyattPublicRoute(profile,sessions),connection=currentTransportConnection(route,sessions);
 return {source:'hyatt',profile,transport:{source:'hilton',profile:route.transport.profile,extensionId:connection.extensionId}};
}
export function hasHyattRecoverySuppression(profile:string,sessions=new Sessions()):boolean {
 validate('hyatt',profile);return !!fs.lstatSync(suppressionFile(profile,sessions),{throwIfNoEntry:false});
}
export function hyattRecoverySuppressed(profile:string,binding:HyattSuppressionIdentity,sessions=new Sessions()):boolean {
 validate('hyatt',profile);if(binding.profile!==profile)invalid();
 const file=suppressionFile(profile,sessions),entry=fs.lstatSync(file,{throwIfNoEntry:false});if(!entry)return false;
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{invalid();}
 if(!hyattSuppressionMatches(value,binding))invalid();return true;
}
export function suppressHyattRecovery(profile:string,binding:HyattSuppressionIdentity,sessions=new Sessions()):void {
 validate('hyatt',profile);if(binding.profile!==profile)invalid();
 const value=hyattSuppressionMarker(binding);
 const file=suppressionFile(profile,sessions),temp=file+'.'+randomBytes(12).toString('hex');
 try{if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;invalid();}
 finally{fs.rmSync(temp,{force:true});}
}
export function clearHyattRecoverySuppression(profile:string,binding:HyattSuppressionIdentity,sessions=new Sessions()):boolean {
 validate('hyatt',profile);if(binding.profile!==profile)invalid();
 const file=suppressionFile(profile,sessions);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;
 if(!hyattRecoverySuppressed(profile,binding,sessions))return false;
 try{fs.unlinkSync(file);return true;}catch{invalid();}
}
