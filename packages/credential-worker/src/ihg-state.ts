import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {privateRead,readDeviceConnection,type Connection} from '../../browser-extension/src/install.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../browser-extension/src/account-protocol.js';

interface Route {version:1;source:'ihg';profile:string;transport:{source:'hilton';profile:string};connectionDigest:string}
export interface IhgWorkerBinding extends AccountProof {version:1;source:'ihg';profile:string;connectionDigest:string;installationId:string;establishedAt:number}
const profilePattern=/^[a-z0-9_-]{1,32}$/,hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const invalid=():never=>{throw new Error('invalid IHG worker state');};
const connectionFingerprint=(connection:Connection)=>createHash('sha256').update(JSON.stringify([connection.extensionId,connection.port,connection.token])).digest('hex');
const bindingFingerprint=(binding:IhgWorkerBinding)=>createHash('sha256').update(binding.salt+'\0'+binding.identityDigest).digest('hex');

export function readIhgWorkerState(directory:string,profile:string):{connection:Connection;binding:IhgWorkerBinding;route:Route}{
 if(!profilePattern.test(profile))invalid();
 let routeValue:unknown,bindingValue:unknown;
 try{
  routeValue=JSON.parse(privateRead(path.join(directory,'.ihg-ordinary-route.json'),4096));
  bindingValue=JSON.parse(privateRead(path.join(directory,'.ihg-ordinary-account.json'),4096));
 }catch{return invalid();}
 if(!exactKeys(routeValue,['version','source','profile','transport','connectionDigest'])||routeValue.version!==1||routeValue.source!=='ihg'||routeValue.profile!==profile||!hex(routeValue.connectionDigest)||
   !exactKeys(routeValue.transport,['source','profile'])||routeValue.transport.source!=='hilton'||typeof routeValue.transport.profile!=='string'||!profilePattern.test(routeValue.transport.profile))invalid();
 const route=routeValue as unknown as Route;
 if(!exactKeys(bindingValue,['version','source','profile','connectionDigest','installationId','establishedAt','salt','identityDigest'])||bindingValue.version!==1||bindingValue.source!=='ihg'||bindingValue.profile!==profile||bindingValue.connectionDigest!==route.connectionDigest||!hex(bindingValue.installationId)||!Number.isSafeInteger(bindingValue.establishedAt)||Number(bindingValue.establishedAt)<=0||!validProof({salt:bindingValue.salt,identityDigest:bindingValue.identityDigest}))invalid();
 const binding=bindingValue as unknown as IhgWorkerBinding;
 const profilesRoot=path.dirname(path.dirname(directory)),transportDirectory=path.join(profilesRoot,'hilton',route.transport.profile),bridge=path.join(transportDirectory,'.hotel-browser-bridge');
 let settings:unknown;try{settings=JSON.parse(privateRead(path.join(bridge,'hotel.json'),4096));}catch{return invalid();}
 if(!exactKeys(settings,['version','source','profile'])||settings.version!==2||settings.source!=='hilton'||settings.profile!==route.transport.profile)invalid();
 const connection=readDeviceConnection(bridge);
 if(connectionFingerprint(connection)!==route.connectionDigest)invalid();
 return {connection,binding,route};
}

const suppressionFile=(directory:string)=>path.join(directory,'.ihg-recovery-suppression.json');
export function ihgWorkerRecoverySuppressed(directory:string,binding:IhgWorkerBinding):boolean{
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{return invalid();}
 if(!exactKeys(value,['version','source','profile','connectionDigest','installationId','bindingFingerprint','reason','createdAt'])||value.version!==1||value.source!=='ihg'||value.profile!==binding.profile||value.connectionDigest!==binding.connectionDigest||value.installationId!==binding.installationId||value.bindingFingerprint!==bindingFingerprint(binding)||value.reason!=='password-effect-unknown'||!Number.isSafeInteger(value.createdAt)||Number(value.createdAt)<=0)invalid();
 return true;
}
export function suppressIhgWorkerRecovery(directory:string,binding:IhgWorkerBinding):void{
 const value={version:1,source:'ihg',profile:binding.profile,connectionDigest:binding.connectionDigest,installationId:binding.installationId,bindingFingerprint:bindingFingerprint(binding),reason:'password-effect-unknown',createdAt:Date.now()};
 const file=suppressionFile(directory),temporary=file+'.'+randomBytes(12).toString('hex');
 try{if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}
 finally{fs.rmSync(temporary,{force:true});}
}
export function clearIhgWorkerRecoverySuppression(directory:string,binding:IhgWorkerBinding):boolean{
 const current=readIhgWorkerState(directory,binding.profile).binding;
 if(current.version!==binding.version||current.source!==binding.source||current.profile!==binding.profile||current.connectionDigest!==binding.connectionDigest||
   current.installationId!==binding.installationId||current.establishedAt!==binding.establishedAt||current.salt!==binding.salt||current.identityDigest!==binding.identityDigest)invalid();
 const file=suppressionFile(directory);if(!fs.lstatSync(file,{throwIfNoEntry:false})||!ihgWorkerRecoverySuppressed(directory,current))return false;
 try{fs.unlinkSync(file);return true;}catch{return invalid();}
}
