import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {privateRead,readDeviceConnection,type Connection} from '../../browser-extension/src/install.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../browser-extension/src/account-protocol.js';

interface MarriottRoute {version:1;source:'marriott';profile:string;transport:{source:'hilton';profile:string}}
export interface MarriottWorkerBinding extends AccountProof {version:1;source:'marriott';profile:string;transport:{source:'hilton';profile:string;extensionId:string};establishedAt:number}
export interface MarriottWorkerState {connection:Connection;binding?:MarriottWorkerBinding;route:MarriottRoute}
export interface MarriottWorkerStateAccess {
 read(directory:string,profile:string):MarriottWorkerState;
 suppressed(directory:string,state:MarriottWorkerState):boolean;
 suppress(directory:string,state:MarriottWorkerState,salt:string):void;
 clear(directory:string,state:MarriottWorkerState,salt:string):boolean;
 reauthorize(directory:string,state:MarriottWorkerState):boolean;
 clearVerified(directory:string,profile:string):boolean;
 accountSuppressed(directory:string,state:MarriottWorkerState):boolean;
 establish(directory:string,profile:string,state:MarriottWorkerState,proof:AccountProof):void;
}

const profilePattern=/^[a-z0-9_-]{1,32}$/,extensionPattern=/^[a-p]{32}$/;
const invalid=():never=>{throw new Error('invalid Marriott worker state');};
const bindingFile=(directory:string)=>path.join(directory,'.marriott-account-binding.json');
const suppressionFile=(directory:string)=>path.join(directory,'.marriott-bootstrap-suppression.json');
const accountSuppressionFile=(directory:string)=>path.join(directory,'.marriott-recovery-suppression.json');
const fingerprint=(state:MarriottWorkerState,salt:string)=>createHash('sha256').update([state.route.source,state.route.profile,state.route.transport.source,state.route.transport.profile,state.connection.extensionId,salt,state.binding?.salt??'',state.binding?.identityDigest??''].join('\0')).digest('hex');

function readState(directory:string,profile:string):MarriottWorkerState {
 if(!profilePattern.test(profile))invalid();let routeValue:unknown;
 try{routeValue=JSON.parse(privateRead(path.join(directory,'.marriott-public-route.json'),4096));}catch{return invalid();}
 if(!exactKeys(routeValue,['version','source','profile','transport'])||routeValue.version!==1||routeValue.source!=='marriott'||routeValue.profile!==profile||!exactKeys(routeValue.transport,['source','profile'])||routeValue.transport.source!=='hilton'||typeof routeValue.transport.profile!=='string'||!profilePattern.test(routeValue.transport.profile))invalid();
 const route=routeValue as unknown as MarriottRoute,bridge=path.join(path.dirname(path.dirname(directory)),'hilton',route.transport.profile,'.hotel-browser-bridge');let settings:unknown;
 try{settings=JSON.parse(privateRead(path.join(bridge,'hotel.json'),4096));}catch{return invalid();}
 if(!exactKeys(settings,['version','source','profile'])||settings.version!==2||settings.source!=='hilton'||settings.profile!==route.transport.profile)invalid();
 const connection=readDeviceConnection(bridge),file=bindingFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return {connection,route};
 let bindingValue:unknown;try{bindingValue=JSON.parse(privateRead(file,4096));}catch{return invalid();}
 if(!exactKeys(bindingValue,['version','source','profile','transport','salt','identityDigest','establishedAt'])||bindingValue.version!==1||bindingValue.source!=='marriott'||bindingValue.profile!==profile||!exactKeys(bindingValue.transport,['source','profile','extensionId'])||bindingValue.transport.source!=='hilton'||bindingValue.transport.profile!==route.transport.profile||bindingValue.transport.extensionId!==connection.extensionId||typeof bindingValue.transport.extensionId!=='string'||!extensionPattern.test(bindingValue.transport.extensionId)||!validProof({salt:bindingValue.salt,identityDigest:bindingValue.identityDigest})||!Number.isSafeInteger(bindingValue.establishedAt)||Number(bindingValue.establishedAt)<=0)invalid();
 return {connection,route,binding:bindingValue as MarriottWorkerBinding};
}
function suppressed(directory:string,state:MarriottWorkerState):boolean {
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{return invalid();}
 const record=value as Record<string,unknown>;
 if(!exactKeys(value,['version','source','profile','transport','extensionId','salt','stateFingerprint','reason','createdAt'])||record.version!==1||record.source!=='marriott'||record.profile!==state.route.profile||!exactKeys(record.transport,['source','profile'])||record.transport.source!=='hilton'||record.transport.profile!==state.route.transport.profile||record.extensionId!==state.connection.extensionId||typeof record.salt!=='string'||!/^[a-f0-9]{64}$/.test(record.salt)||record.reason!=='password-effect-unknown'||!Number.isSafeInteger(record.createdAt)||Number(record.createdAt)<=0)invalid();
 const current=fingerprint(state,record.salt as string),bootstrap=state.binding?fingerprint({...state,binding:undefined},record.salt as string):current;
 if(record.stateFingerprint!==current&&record.stateFingerprint!==bootstrap)invalid();return true;
}
function accountSuppressed(directory:string,state:MarriottWorkerState):boolean {
 const file=accountSuppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;if(!state.binding)return invalid();const binding=state.binding;let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{return invalid();}
 const record=value as Record<string,unknown>,expected=createHash('sha256').update([binding.source,binding.profile,binding.transport.source,binding.transport.profile,binding.transport.extensionId,binding.salt,binding.identityDigest].join('\0')).digest('hex');
 if(!exactKeys(value,['version','source','profile','transport','bindingFingerprint','reason','createdAt'])||record.version!==1||record.source!=='marriott'||record.profile!==binding.profile||!exactKeys(record.transport,['source','profile','extensionId'])||record.transport.source!==binding.transport.source||record.transport.profile!==binding.transport.profile||record.transport.extensionId!==binding.transport.extensionId||record.bindingFingerprint!==expected||record.reason!=='password-effect-unknown'||!Number.isSafeInteger(record.createdAt)||Number(record.createdAt)<=0)invalid();return true;
}
function suppress(directory:string,state:MarriottWorkerState,salt:string):void {
 if(!/^[a-f0-9]{64}$/.test(salt))invalid();const value={version:1,source:'marriott',profile:state.route.profile,transport:state.route.transport,extensionId:state.connection.extensionId,salt,stateFingerprint:fingerprint(state,salt),reason:'password-effect-unknown',createdAt:Date.now()},file=suppressionFile(directory),temporary=file+'.'+randomBytes(12).toString('hex');
 try{if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{fs.rmSync(temporary,{force:true});}
}
function clear(directory:string,state:MarriottWorkerState,salt:string):boolean {
 const current=readState(directory,state.route.profile),base={connection:current.connection,route:current.route};if(JSON.stringify(base)!==JSON.stringify({connection:state.connection,route:state.route}))invalid();
 const markerState=state.binding?current:{...current,binding:undefined};
 if(state.binding){if(JSON.stringify(current)!==JSON.stringify(state)||salt!==state.binding.salt)invalid();}
 else if(current.binding&&(current.binding.salt!==salt||current.binding.transport.extensionId!==state.connection.extensionId))invalid();
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false})||!suppressed(directory,markerState))return false;let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{return invalid();}if((value as {salt?:unknown}).salt!==salt)invalid();try{fs.unlinkSync(file);return true;}catch{return invalid();}
}
function clearVerified(directory:string,profile:string):boolean {const current=readState(directory,profile);if(!current.binding)return false;const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;if(!suppressed(directory,current))invalid();try{fs.unlinkSync(file);return true;}catch{return invalid();}}
function reauthorize(directory:string,state:MarriottWorkerState):boolean {
 const current=readState(directory,state.route.profile);if(JSON.stringify(current)!==JSON.stringify(state))invalid();
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;if(!suppressed(directory,current))invalid();
 try{fs.unlinkSync(file);return true;}catch{return invalid();}
}
function establish(directory:string,profile:string,state:MarriottWorkerState,proof:AccountProof):void {
 if(state.binding||!validProof(proof)||proof.salt.length!==64)invalid();const current=readState(directory,profile);if(JSON.stringify(current)!==JSON.stringify(state)||current.binding)invalid();
 const binding:MarriottWorkerBinding={version:1,source:'marriott',profile,transport:{source:'hilton',profile:state.route.transport.profile,extensionId:state.connection.extensionId},...proof,establishedAt:Date.now()},file=bindingFile(directory),temporary=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temporary,JSON.stringify(binding)+'\n',{flag:'wx',mode:0o600});fs.linkSync(temporary,file);}catch{return invalid();}finally{fs.rmSync(temporary,{force:true});}
}
export const marriottWorkerStateAccess:MarriottWorkerStateAccess={read:readState,suppressed,suppress,clear,reauthorize,clearVerified,accountSuppressed,establish};
