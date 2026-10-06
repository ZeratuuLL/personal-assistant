import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { BridgeError } from '../../browser-extension/src/errors.js';
import { HotelHostError } from '../../browser-extension/src/hotel/host.js';
import { install,readDeviceConnection,repositoryRoot } from '../../browser-extension/src/install.js';
import { hotelAccountLoginURL } from './account-routes.js';
import { HotelError } from './errors.js';
import {createHiltonState,hotelSettingsName as settingsName,type HotelBrowserSettings as Settings} from '../../hotel-state/src/hilton.js';
import { Sessions,validate } from './session.js';
import type { HotelSource } from './sources.js';
export {hotelBindingName,hotelSettingsName,type HotelBrowserBinding,type HotelBrowserSettings,type HiltonRecoverySuppression} from '../../hotel-state/src/hilton.js';
export const {writeHotelBrowserSettings,establishHotelBrowserBinding,hotelConnectionRoot,invalidHotelBrowserState,readHotelBrowserSettings,readHotelBrowserBinding,readBoundHotelConnection,hasHiltonRecoverySuppression,hiltonRecoverySuppressed,suppressHiltonRecovery,clearHiltonRecoverySuppression}=createHiltonState(code=>new HotelError(code));
export function assertHotelBrowserSource(source:string):asserts source is 'hilton' {if(source!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');}
const assertSource:typeof assertHotelBrowserSource=assertHotelBrowserSource;
const invalid=invalidHotelBrowserState,readSettings=readHotelBrowserSettings;
export { mapError as hotelBrowserError };

const exec=promisify(execFile);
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
  writeHotelBrowserSettings(directory,settings);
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

// Developer discovery selects an existing installation without asserting a target account.
export function readHotelConnection(directory:string,source:HotelSource,profile:string){
 readSettings(directory,source,profile);return readDeviceConnection(hotelConnectionRoot(directory));
}
