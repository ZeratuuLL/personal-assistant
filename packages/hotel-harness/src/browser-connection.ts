import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {install,privateRead,readDeviceConnection,repositoryRoot,type Connection} from '../../browser-extension/src/install.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../browser-extension/src/account-protocol.js';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {resultMatchesRequest,type HotelAccountRequest,type HotelAccountResult,type HotelProgress} from '../../browser-extension/src/hotel/protocol.js';
import {Sessions,validate} from './session.js';
import type {HotelSource} from './sources.js';
import {HotelError} from './errors.js';
import {recoverHotel} from './recovery.js';

const exec=promisify(execFile);
const settingsName='hotel.json',bindingName='account.json';
interface Settings {version:1;source:'hilton';profile:string;browserSubdir:string}
export interface HotelBrowserBinding extends AccountProof {version:1;source:'hilton';profile:string;extensionId:string;establishedAt:number}
export const hotelConnectionRoot=(directory:string)=>path.join(directory,'.hotel-browser-bridge');
export function hasHotelConnection(source:HotelSource,profile:string,sessions=new Sessions()):boolean {
 return !!fs.lstatSync(hotelConnectionRoot(sessions.directory(source,profile)),{throwIfNoEntry:false});
}
function invalid():never {throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
function assertSource(source:HotelSource):asserts source is 'hilton' {if(source!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');}
function privateDirectory(directory:string):void {
 const stat=fs.lstatSync(directory,{throwIfNoEntry:false});
 if(!stat?.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(process.platform!=='win32'&&(stat.mode&0o077)!==0))invalid();
}
function browserDirectory(directory:string,subdir:string):string {
 if(!/^(?:\.hotel-browser-chrome|\.account-session-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|browser)$/.test(subdir))invalid();
 const selected=path.join(directory,subdir);privateDirectory(selected);return selected;
}
function writePrivate(file:string,text:string,once=false):void {
 if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();
 const temp=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});if(once)fs.linkSync(temp,file);else fs.renameSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;invalid();}
 finally{fs.rmSync(temp,{force:true});}
}
function readSettings(directory:string,source:HotelSource,profile:string):Settings {
 assertSource(source);const root=hotelConnectionRoot(directory);privateDirectory(root);
 let value:unknown;try{value=JSON.parse(privateRead(path.join(root,settingsName)));}catch{invalid();}
 if(!exactKeys(value,['version','source','profile','browserSubdir'])||value.version!==1||value.source!==source||value.profile!==profile||typeof value.browserSubdir!=='string')invalid();
 browserDirectory(directory,value.browserSubdir);return value as unknown as Settings;
}
export function readHotelBrowserBinding(directory:string,source:HotelSource,profile:string,connection:Connection):HotelBrowserBinding|undefined {
 assertSource(source);const root=hotelConnectionRoot(directory);privateDirectory(root);const file=path.join(root,bindingName);
 if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
 let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{invalid();}
 if(!exactKeys(value,['version','source','profile','extensionId','establishedAt','salt','identityDigest'])||value.version!==1||value.source!==source||value.profile!==profile||value.extensionId!==connection.extensionId||!Number.isSafeInteger(value.establishedAt)||Number(value.establishedAt)<=0||!validProof({salt:value.salt,identityDigest:value.identityDigest}))invalid();
 return value as unknown as HotelBrowserBinding;
}
function mapError(error:unknown):HotelError {
 if(error instanceof HotelError)return error;
 if(error instanceof HotelHostError){
  const codes={busy:'PROFILE_BUSY','connection-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','update-required':'HOTEL_BROWSER_UPDATE_REQUIRED','invalid-response':'UNEXPECTED_RESPONSE',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
  return new HotelError(codes[error.reason]);
 }
 if(error instanceof BridgeError){
  if(error.code==='BRIDGE_SETUP_REQUIRED')return new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  if(error.code==='BRIDGE_BUILD_REQUIRED')return new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');
  return new HotelError('HOTEL_BROWSER_STATE_INVALID');
 }
 return new HotelError('BROWSER_ERROR');
}
export async function setupHotelBrowser(source:HotelSource,profile:string,options:{browserDirectory?:string;bundleDirectory?:string;sessions?:Sessions}={}) {
 validate(source,profile);assertSource(source);const sessions=options.sessions??new Sessions();
 try{return await sessions.locked(source,profile,async directory=>{
  const root=hotelConnectionRoot(directory),settingsFile=path.join(root,settingsName);
  const prior=fs.lstatSync(settingsFile,{throwIfNoEntry:false})?readSettings(directory,source,profile):undefined;
  let subdir=prior?.browserSubdir??'.hotel-browser-chrome';
  if(options.browserDirectory){
   if(!path.isAbsolute(options.browserDirectory)||path.dirname(path.resolve(options.browserDirectory))!==path.resolve(directory))invalid();
   subdir=path.basename(options.browserDirectory);browserDirectory(directory,subdir);
   if(prior&&prior.browserSubdir!==subdir&&fs.lstatSync(path.join(root,bindingName),{throwIfNoEntry:false}))invalid();
  }else if(!prior){fs.mkdirSync(path.join(directory,subdir),{mode:0o700,recursive:true});browserDirectory(directory,subdir);}
  const bundle=options.bundleDirectory??path.join(repositoryRoot(),'dist/hotel-browser-extension');
  if(!options.bundleDirectory){
   try{await exec(process.execPath,[path.join(repositoryRoot(),'packages/browser-extension/build-hotel.mjs')],{cwd:repositoryRoot(),timeout:60000,maxBuffer:1024*1024});}
   catch{throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');}
  }
  const extraAssets=new Map<string,string>();
  for(const name of ['connect.html','connect.js','sites.html','sites.js']){
   let text:string;try{text=fs.readFileSync(path.join(bundle,name),'utf8');}catch{throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');}
   if(!text||text.length>65536)throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');extraAssets.set(name,text);
  }
  // The shared installer owns the connection identity; this installation has its own private root.
  const installed=await install(root,undefined,undefined,bundle);
  let changed=installed.changed;
  for(const [name,text] of extraAssets){
   const file=path.join(installed.extension,name);
   if(!fs.lstatSync(file,{throwIfNoEntry:false})||privateRead(file,65536)!==text){writePrivate(file,text);changed=true;}
  }
  const settings:Settings={version:1,source,profile,browserSubdir:subdir};
  writePrivate(settingsFile,JSON.stringify(settings)+'\n');
  const instructions=`Install Personal Assistant — Hotels in the selected ordinary Chrome profile.\nOpen chrome://extensions, enable Developer mode, choose Load unpacked, and select:\n${installed.extension}\nAllow access to www.hilton.com when Chrome asks. Keep Chrome running.\nThen run: npm run hotel -- auth attach --source ${source} --profile ${profile}\nConfirm the masked Hilton account in the connection page once. Future checks reuse it.\nThis connection belongs only to ${source}/${profile} on this device. Do not copy its private files.\n`;
  writePrivate(installed.instructions,instructions);
  return {...installed,changed,browserDirectory:browserDirectory(directory,subdir),instructionsText:instructions};
 });}catch(error){throw mapError(error);}
}
export async function openHotelBrowser(source:HotelSource,profile:string,sessions=new Sessions()):Promise<void>{
 assertSource(source);if(process.platform!=='darwin')throw new HotelError('HOTEL_BROWSER_OPEN_UNSUPPORTED');
 try{await sessions.locked(source,profile,async directory=>{
  const settings=readSettings(directory,source,profile);readDeviceConnection(hotelConnectionRoot(directory));
  // Ordinary Chrome only: no debugging, automation, hidden-target or browser-mode flags.
  await exec('/usr/bin/open',['-n','-a','Google Chrome','--args','--user-data-dir='+browserDirectory(directory,settings.browserSubdir),'--restore-last-session','chrome://extensions'],{timeout:15000});
 });}catch(error){throw mapError(error);}
}
interface MissingAccountSession {connection:Connection;binding:HotelBrowserBinding}
export async function connectHotelBrowser(source:HotelSource,profile:string,action:'setup'|'attach'|'check'|'manual',options:{sessions?:Sessions;signal?:AbortSignal;onProgress?:(event:HotelProgress)=>void;hostFactory?:typeof createHotelHost;recover?:()=>Promise<void>}={}):Promise<void>{
 validate(source,profile);assertSource(source);const sessions=options.sessions??new Sessions();
 const controller=new AbortController(),interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 const signal=options.signal??controller.signal;
 const connect=(recovery?:MissingAccountSession)=>sessions.locked(source,profile,async(directory):Promise<MissingAccountSession|undefined>=>{
  if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
  if(recovery){
   let current:ReturnType<typeof readBoundHotelConnection>;
   try{current=readBoundHotelConnection(directory,source,profile);}catch{throw new HotelError('PROFILE_MISMATCH');}
   if(JSON.stringify(current)!==JSON.stringify(recovery))throw new HotelError('PROFILE_MISMATCH');
  }
  if(!hasHotelConnection(source,profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  readSettings(directory,source,profile);const connection=readDeviceConnection(hotelConnectionRoot(directory));
  const binding=readHotelBrowserBinding(directory,source,profile,connection);
  if(action==='check'&&!binding)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
  // Explicit attachment is never permission to replace a previous account binding.
  const request:HotelAccountRequest=binding?{source,profile,action:action==='manual'?'manual':'check',expected:{salt:binding.salt,identityDigest:binding.identityDigest}}:
   {source,profile,action:'attach',salt:randomBytes(32).toString('hex'),nonce:randomBytes(32).toString('hex')};
  let host:HotelHost|undefined,result:HotelAccountResult;
  try{host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);result=await host.run(request,signal,undefined,options.onProgress);}
  finally{await host?.close();}
  if(!resultMatchesRequest(result!,request))throw new HotelError('UNEXPECTED_RESPONSE');
  if(result!.status!=='authenticated'){
   if(binding&&(action==='setup'||action==='check')&&(result!.status==='signed-out'||result!.status==='site-changed'&&result!.stage==='native-session-missing')){
    if(recovery)throw new HotelError('RECOVERY_FAILED',result!.stage);
    // Created only here after request-scoped validation, never from an error.
    return {connection,binding};
   }
   if(result!.status==='site-changed'&&result!.stage==='native-session-missing')throw new HotelError('HOTEL_SESSION_UNAVAILABLE',result!.stage);
   const codes={'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED','site-changed':'SESSION_UNKNOWN','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
   throw new HotelError(codes[result!.status],result!.stage);
  }
  if(!binding){
   if(request.action!=='attach'||result!.confirmation!==request.nonce)throw new HotelError('UNEXPECTED_RESPONSE');
   const next:HotelBrowserBinding={version:1,source,profile,extensionId:connection.extensionId,establishedAt:Date.now(),...result!.proof};
   writePrivate(path.join(hotelConnectionRoot(directory),bindingName),JSON.stringify(next)+'\n',true);
  }else if(JSON.stringify(readBoundHotelConnection(directory,source,profile))!==JSON.stringify({connection,binding}))throw new HotelError('PROFILE_MISMATCH');
 });
 try{
  const missing=await connect();
  if(missing){
   // Host and profile lock are closed before the helper obtains that lock.
   if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
   await (options.recover??(()=>recoverHotel(source,profile)))();
   await connect(missing);
  }
 }catch(error){throw mapError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

// Read-only reuse for the fixed developer observer. The caller holds the normal
// profile lock; this helper never prepares a profile or establishes a binding.
export function readBoundHotelConnection(directory:string,source:HotelSource,profile:string){
 readSettings(directory,source,profile);
 const connection=readDeviceConnection(hotelConnectionRoot(directory));
 const binding=readHotelBrowserBinding(directory,source,profile,connection);
 if(!binding)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 return {connection,binding};
}
export {mapError as hotelBrowserError};

// Developer discovery selects an existing installation without asserting a target account.
export function readHotelDevelopmentConnection(directory:string,source:HotelSource,profile:string){
 readSettings(directory,source,profile);return readDeviceConnection(hotelConnectionRoot(directory));
}
