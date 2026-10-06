import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {install,readDeviceConnection,repositoryRoot,type Connection} from '../../browser-extension/src/install.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {resultMatchesRequest,type HotelAccountRequest,type HotelAccountResult,type HotelProgress} from '../../browser-extension/src/hotel/protocol.js';
import {Sessions,validate} from './session.js';
import type {HotelSource} from './sources.js';
import {HotelError} from './errors.js';
import {recoverHotel} from './recovery.js';
import {credentialStoreUnavailable} from './credentials.js';
import {hotelAccountLoginURL} from './account-routes.js';
import {assertHotelSessionContext,hiltonCredentialRecoveryUnsupported,hotelSessionPreflight,hotelManualSession,hotelHumanFallbackError} from './hotel-session-preflight.js';
import {hotelSettingsName as settingsName,hotelBindingName as bindingName,hotelConnectionRoot,invalidHotelBrowserState as invalid,assertHotelBrowserSource as assertSource,readHotelBrowserSettings as readSettings,readHotelBrowserBinding,readBoundHotelConnection,clearHiltonRecoverySuppression,type HotelBrowserSettings as Settings,type HotelBrowserBinding} from './hotel-browser-state.js';
export {hotelConnectionRoot,readHotelBrowserBinding,readBoundHotelConnection,type HotelBrowserBinding} from './hotel-browser-state.js';

const exec=promisify(execFile);
function accountFailureStep(source:HotelSource,result:HotelAccountResult):string|undefined {
 if(source!=='hilton'||!result.loginObservation)return result.status==='authenticated'?undefined:result.stage;
 const rows=result.loginObservation.rows.map(row=>`e${row.epoch}:${row.transition}:${row.shape}:${row.submit}:${row.settled?'settled':'unsettled'}:${row.gap}`);
 const trace=rows.length?rows.join(','):'no-rows';
 return `${result.status==='authenticated'?'authenticated':result.stage??'no-stage'}|${trace}${result.loginObservation.truncated?'|truncated':''}`;
}
export function hasHotelConnection(source:HotelSource,profile:string,sessions=new Sessions()):boolean {
 return !!fs.lstatSync(hotelConnectionRoot(sessions.directory(source,profile)),{throwIfNoEntry:false});
}
function writePrivate(file:string,text:string,once=false):void {
 if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();
 const temp=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});if(once)fs.linkSync(temp,file);else fs.renameSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;invalid();}
 finally{fs.rmSync(temp,{force:true});}
}
function mapError(error:unknown):HotelError {
 if(error instanceof HotelError)return error;
 if(error&&typeof error==='object'&&'code' in error&&['EPERM','EACCES'].includes(String(error.code)))return new HotelError('HOTEL_LOCAL_ACCESS_DENIED');
 if(error instanceof HotelHostError){
  const codes={busy:'PROFILE_BUSY','connection-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','update-required':'HOTEL_BROWSER_UPDATE_REQUIRED','invalid-response':'UNEXPECTED_RESPONSE',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
  return new HotelError(codes[error.reason],error.stage??undefined);
 }
 if(error instanceof BridgeError){
  if(error.code==='BRIDGE_SETUP_REQUIRED')return new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  if(error.code==='BRIDGE_BUILD_REQUIRED')return new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');
  return new HotelError('HOTEL_BROWSER_STATE_INVALID');
 }
 return new HotelError('BROWSER_ERROR');
}
export async function setupHotelBrowser(source:HotelSource,profile:string,options:{browserDirectory?:string;bundleDirectory?:string;sessions?:Sessions}={}) {
 validate(source,profile);assertSource(source);
 if(options.browserDirectory!==undefined)throw new HotelError('HOTEL_BROWSER_OPEN_UNSUPPORTED','browser-directory-selection-disabled');
 const sessions=options.sessions??new Sessions();
 try{return await sessions.locked(source,profile,async directory=>{
  const root=hotelConnectionRoot(directory),settingsFile=path.join(root,settingsName);
  if(fs.lstatSync(settingsFile,{throwIfNoEntry:false}))readSettings(directory,source,profile);
  const bundle=options.bundleDirectory??path.join(repositoryRoot(),'dist/hotel-browser-extension');
  if(!options.bundleDirectory){
   try{await exec(process.execPath,[path.join(repositoryRoot(),'packages/browser-extension/build-hotel.mjs')],{cwd:repositoryRoot(),timeout:60000,maxBuffer:1024*1024});}
   catch{throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');}
  }
  const extraAssets=new Map<string,string>();
  for(const name of ['connect.html','connect.js','sites.html','sites.js','bridge-wakeup.html','bridge-wakeup.js','bridge-wakeup-worker.js']){
   let text:string;try{text=fs.readFileSync(path.join(bundle,name),'utf8');}catch{throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');}
   if(!text||text.length>65536)throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');extraAssets.set(name,text);
  }
  // The shared installer owns the connection identity; this installation has its own private root.
  const installed=await install(root,undefined,undefined,bundle,extraAssets);
  const changed=installed.changed;
  const settings:Settings={version:2,source,profile};
  writePrivate(settingsFile,JSON.stringify(settings)+'\n');
  const instructions=`Install Personal Assistant — Hotels in your everyday Chrome profile.\nOpen that profile yourself, then open chrome://extensions, enable Developer mode, choose Load unpacked, and select:\n${installed.extension}\nFor an existing installation, click Retry if Chrome reports a load error; otherwise click Reload. Make sure the extension is On. Do not Remove it because removal resets its installation identity.\nAllow access to www.hilton.com when Chrome asks. Keep this Chrome profile running with Hotels enabled.\nThen run: npm run hotel -- auth attach --source ${source} --profile ${profile}\nConfirm the masked Hilton account in the connection page once. Future checks reuse it.\nThis connection belongs only to ${source}/${profile} on this device. Do not copy its private files.\n`;
  writePrivate(installed.instructions,instructions);
  return {...installed,changed,instructionsText:instructions};
 });}catch(error){throw mapError(error);}
}
type VisibleBrowserOpen=(url:string)=>Promise<void>;
const openEverydayChrome:VisibleBrowserOpen=async url=>{
 await exec('/usr/bin/open',['-a','Google Chrome',url],{timeout:15000,maxBuffer:64*1024});
};
export async function openHotelBrowser(source:HotelSource,profile:string,_sessions=new Sessions(),open:VisibleBrowserOpen=openEverydayChrome):Promise<string>{
 validate(source,profile);
 if(process.platform!=='darwin')throw new HotelError('HOTEL_BROWSER_OPEN_UNSUPPORTED','platform');
 const url=hotelAccountLoginURL(source);
 try{await open(url);}catch{throw new HotelError('BROWSER_ERROR','everyday-chrome-open');}
 return url;
}
interface MissingAccountSession {connection:Connection;binding:HotelBrowserBinding}
export async function connectHotelBrowser(source:HotelSource,profile:string,action:'setup'|'attach'|'check'|'manual',options:{sessions?:Sessions;signal?:AbortSignal;onProgress?:(event:HotelProgress)=>void;hostFactory?:typeof createHotelHost;recover?:()=>Promise<void>;onHumanLogin?:(message:string)=>void}={}):Promise<void>{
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
  let host:HotelHost|undefined,result:HotelAccountResult,preflightComplete=false;
  try{
   host=await (options.hostFactory??createHotelHost)(connection);await host.wait(signal);result=await host.run(request,signal,undefined,options.onProgress);
   if(!resultMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
   if(result.status!=='authenticated'){
    if(binding&&(action==='setup'||action==='check')&&result.status==='signed-out'){
     if(source==='hilton'&&hiltonCredentialRecoveryUnsupported(result.stage))throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE',result.stage);
     if(recovery)throw new HotelError('RECOVERY_FAILED',accountFailureStep(source,result));
     // Re-check the bound browser session immediately before credential work.
     // A stable login-form classification can race with silent session reuse;
     // only a second validated missing result may hand off to Keychain.
     const state=await hotelSessionPreflight(host,profile,{connection,binding},signal,()=>readBoundHotelConnection(directory,source,profile));
     preflightComplete=true;
     // Only a validated still-missing preflight can migrate credential work.
     if(state==='missing')return {connection,binding};
    }else{
     const codes={'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SESSION_UNKNOWN','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
     throw new HotelError(codes[result.status],accountFailureStep(source,result));
    }
   }
  }finally{
   await host?.close();
   if(preflightComplete&&binding)assertHotelSessionContext(profile,{connection,binding},signal,()=>readBoundHotelConnection(directory,source,profile));
  }
  if(!binding){
   if(result.status!=='authenticated'||request.action!=='attach'||result.confirmation!==request.nonce)throw new HotelError('UNEXPECTED_RESPONSE');
   const next:HotelBrowserBinding={version:1,source,profile,extensionId:connection.extensionId,establishedAt:Date.now(),...result!.proof};
   writePrivate(path.join(hotelConnectionRoot(directory),bindingName),JSON.stringify(next)+'\n',true);
  }else if(JSON.stringify(readBoundHotelConnection(directory,source,profile))!==JSON.stringify({connection,binding}))throw new HotelError('PROFILE_MISMATCH');
  // Any cleaned authenticated proof for the exact bound account makes an
  // older unknown-password-effect marker stale. Clear it only after the host
  // closes and the connection/binding continuity check above succeeds.
  else clearHiltonRecoverySuppression(directory,binding);
 });
 try{
  const missing=await connect();
  if(missing){
   // Host and profile lock are closed before the helper obtains that lock.
   if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
   try{await (options.recover??(()=>recoverHotel(source,profile)))();}
   catch(error){
    const unavailable=credentialStoreUnavailable(error);if(!unavailable)throw error;
    try{await sessions.locked(source,profile,async directory=>{
     const current=()=>readBoundHotelConnection(directory,source,profile);
     assertHotelSessionContext(profile,missing,signal,current);
     let host:HotelHost|undefined;
     try{
      host=await (options.hostFactory??createHotelHost)(missing.connection);await host.wait(signal);
      await hotelManualSession(host,profile,missing,signal,current,unavailable,options.onHumanLogin);
     }finally{await host?.close();assertHotelSessionContext(profile,missing,signal,current);}
    });}catch(failure){throw hotelHumanFallbackError(failure);}
    return;
   }
   await connect(missing);
  }
 }catch(error){throw mapError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

export async function reauthorizeHotelRecovery(source:HotelSource,profile:string,sessions=new Sessions()):Promise<boolean>{
 validate(source,profile);assertSource(source);
 return sessions.locked(source,profile,async directory=>{
  const {binding}=readBoundHotelConnection(directory,source,profile);
  return clearHiltonRecoverySuppression(directory,binding);
 });
}

export {mapError as hotelBrowserError};

// Developer discovery selects an existing installation without asserting a target account.
export function readHotelDevelopmentConnection(directory:string,source:HotelSource,profile:string){
 readSettings(directory,source,profile);return readDeviceConnection(hotelConnectionRoot(directory));
}
