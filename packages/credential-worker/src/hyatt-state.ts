import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {hyattSuppressionMarker,hyattSuppressionMatches,type HyattSuppressionIdentity} from './hyatt-suppression.js';
import {privateRead,readDeviceConnection,type Connection} from '../../browser-extension/src/install.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../browser-extension/src/account-protocol.js';

interface HyattRoute {version:1;source:'hyatt';profile:string;transport:{source:'hilton';profile:string}}
export interface HyattWorkerBinding extends AccountProof {version:1;source:'hyatt';profile:string;transport:{source:'hilton';profile:string;extensionId:string};establishedAt:number}
export interface HyattWorkerState {connection:Connection;binding:HyattWorkerBinding;route:HyattRoute}
export interface HyattUnboundWorkerState {connection:Connection;route:HyattRoute;binding?:never}
export interface HyattBootstrapStateAccess {
 readUnbound(directory:string,profile:string):HyattUnboundWorkerState;
 establish(directory:string,profile:string,proof:AccountProof,expected:HyattUnboundWorkerState):HyattWorkerBinding;
 suppressed(directory:string,identity:HyattSuppressionIdentity):boolean;
 suppress(directory:string,identity:HyattSuppressionIdentity):void;
 clear(directory:string,identity:HyattSuppressionIdentity):boolean;
}
export interface HyattWorkerStateAccess {
 read(directory:string,profile:string):HyattWorkerState;
 suppressed(directory:string,binding:HyattSuppressionIdentity):boolean;
 suppress(directory:string,binding:HyattSuppressionIdentity):void;
 clear(directory:string,binding:HyattSuppressionIdentity):boolean;
}

const profilePattern=/^[a-z0-9_-]{1,32}$/,extensionPattern=/^[a-p]{32}$/;
const invalid=():never=>{throw new Error('invalid Hyatt worker state');};
const suppressionFile=(directory:string)=>path.join(directory,'.hyatt-recovery-suppression.json');

function readState(directory:string,profile:string):HyattWorkerState {
 if(!profilePattern.test(profile))invalid();
 let routeValue:unknown,bindingValue:unknown;
 try{routeValue=JSON.parse(privateRead(path.join(directory,'.hyatt-public-route.json'),4096));bindingValue=JSON.parse(privateRead(path.join(directory,'.hyatt-account-binding.json'),4096));}catch{return invalid();}
 if(!exactKeys(routeValue,['version','source','profile','transport'])||routeValue.version!==1||routeValue.source!=='hyatt'||routeValue.profile!==profile||!exactKeys(routeValue.transport,['source','profile'])||routeValue.transport.source!=='hilton'||typeof routeValue.transport.profile!=='string'||!profilePattern.test(routeValue.transport.profile))invalid();
 const route=routeValue as unknown as HyattRoute;
 if(!exactKeys(bindingValue,['version','source','profile','transport','salt','identityDigest','establishedAt'])||bindingValue.version!==1||bindingValue.source!=='hyatt'||bindingValue.profile!==profile||!exactKeys(bindingValue.transport,['source','profile','extensionId'])||bindingValue.transport.source!=='hilton'||bindingValue.transport.profile!==route.transport.profile||typeof bindingValue.transport.extensionId!=='string'||!extensionPattern.test(bindingValue.transport.extensionId)||!validProof({salt:bindingValue.salt,identityDigest:bindingValue.identityDigest})||!Number.isSafeInteger(bindingValue.establishedAt)||Number(bindingValue.establishedAt)<=0)invalid();
 const binding=bindingValue as unknown as HyattWorkerBinding,bridge=path.join(path.dirname(path.dirname(directory)),'hilton',route.transport.profile,'.hotel-browser-bridge');
 let settings:unknown;try{settings=JSON.parse(privateRead(path.join(bridge,'hotel.json'),4096));}catch{return invalid();}
 if(!exactKeys(settings,['version','source','profile'])||settings.version!==2||settings.source!=='hilton'||settings.profile!==route.transport.profile)invalid();
 const connection=readDeviceConnection(bridge);if(connection.extensionId!==binding.transport.extensionId)invalid();return {connection,binding,route};
}
function readUnbound(directory:string,profile:string):HyattUnboundWorkerState {
 if(!profilePattern.test(profile)||fs.lstatSync(path.join(directory,'.hyatt-account-binding.json'),{throwIfNoEntry:false}))invalid();
 let routeValue:unknown;try{routeValue=JSON.parse(privateRead(path.join(directory,'.hyatt-public-route.json'),4096));}catch{return invalid();}
 if(!exactKeys(routeValue,['version','source','profile','transport'])||routeValue.version!==1||routeValue.source!=='hyatt'||routeValue.profile!==profile||!exactKeys(routeValue.transport,['source','profile'])||routeValue.transport.source!=='hilton'||typeof routeValue.transport.profile!=='string'||!profilePattern.test(routeValue.transport.profile))invalid();
 const route=routeValue as unknown as HyattRoute,bridge=path.join(path.dirname(path.dirname(directory)),'hilton',route.transport.profile,'.hotel-browser-bridge');
 let settings:unknown;try{settings=JSON.parse(privateRead(path.join(bridge,'hotel.json'),4096));}catch{return invalid();}
 if(!exactKeys(settings,['version','source','profile'])||settings.version!==2||settings.source!=='hilton'||settings.profile!==route.transport.profile)invalid();
 return {route,connection:readDeviceConnection(bridge)};
}
// Native accessor holds target and transport locks. Publish once only after the
// worker has independently proved identity, closed its host and checked state.
function establish(directory:string,profile:string,proof:AccountProof,expected:HyattUnboundWorkerState):HyattWorkerBinding {
 if(!validProof(proof)||!isDeepStrictEqual(readUnbound(directory,profile),expected))invalid();
 const binding:HyattWorkerBinding={version:1,source:'hyatt',profile,transport:{source:'hilton',profile:expected.route.transport.profile,extensionId:expected.connection.extensionId},...proof,establishedAt:Date.now()};
 const file=path.join(directory,'.hyatt-account-binding.json'),temporary=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temporary,JSON.stringify(binding)+'\n',{flag:'wx',mode:0o600});fs.linkSync(temporary,file);}
 catch{throw new Error('PROFILE_ALREADY_EXISTS');}finally{fs.rmSync(temporary,{force:true});}
 return binding;
}
function suppressed(directory:string,identity:HyattSuppressionIdentity):boolean {
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{return invalid();}
 if(!hyattSuppressionMatches(value,identity))invalid();return true;
}
function suppress(directory:string,identity:HyattSuppressionIdentity):void {
 const value=hyattSuppressionMarker(identity),file=suppressionFile(directory),temporary=file+'.'+randomBytes(12).toString('hex');
 try{if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{fs.rmSync(temporary,{force:true});}
}
function clear(directory:string,identity:HyattSuppressionIdentity):boolean {
 if('salt' in identity){if(!isDeepStrictEqual(readState(directory,identity.profile).binding,identity))invalid();}
 else{const current=readUnbound(directory,identity.profile);if(identity.transport.profile!==current.route.transport.profile||identity.transport.extensionId!==current.connection.extensionId)invalid();}
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false})||!suppressed(directory,identity))return false;
 try{fs.unlinkSync(file);return true;}catch{return invalid();}
}
export const hyattWorkerStateAccess:HyattWorkerStateAccess&HyattBootstrapStateAccess={read:readState,readUnbound,establish,suppressed,suppress,clear};
