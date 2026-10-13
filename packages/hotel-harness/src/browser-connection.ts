import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { BridgeError } from '../../browser-extension/src/errors.js';
import { HotelHostError } from '../../browser-extension/src/hotel/host.js';
import { ConnectorError } from './connector/client.js';
import { readConnectorDiscovery } from './connector/client-discovery.js';
import { install,privateRead,readDeviceConnection,repositoryRoot } from '../../browser-extension/src/install.js';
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
const connectorCodes:Record<string,HotelError['code']>={'update-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pairing-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pin-mismatch':'HOTEL_BROWSER_UPDATE_REQUIRED','admission-timeout':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED','cancelled':'LOGIN_CANCELLED','network-error':'NETWORK_ERROR','rate-limited':'ACCESS_DENIED','access-denied':'ACCESS_DENIED','cleanup-unconfirmed':'HOTEL_CLEANUP_FAILED','retained-resource-unresolved':'HOTEL_CLEANUP_FAILED','unauthorized-action':'HOTEL_ACCOUNT_CONNECT_REQUIRED'};
/** Connector failures keep their fixed codes; everything else maps as before. */
export function mapConnectorError(error:unknown,kind:'search'|'account'):HotelError {
 if(error instanceof ConnectorError){
  if(error.code==='timeout')return new HotelError(kind==='search'?'HOTEL_SEARCH_TIMEOUT':'LOGIN_TIMEOUT');
  const code=connectorCodes[error.code];
  return code?new HotelError(code,error.code):new HotelError('UNEXPECTED_RESPONSE',error.code);
 }
 return mapError(error);
}

function activationURL(extensionId:string,version:string):string {
 if(!/^[a-p]{32}$/.test(extensionId)||!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version))throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 return `chrome-extension://${extensionId}/reload.html?version=${version}`;
}

export function readHotelActivationURL(source:HotelSource,profile:string,sessions=new Sessions()):string {
 validate(source,profile);assertSource(source);
 try{
  const directory=sessions.directory(source,profile);readSettings(directory,source,profile);
  const root=hotelConnectionRoot(directory),connection=readDeviceConnection(root);
  const extension=path.join(root,connection.extensionDirectory);
  let manifest:Record<string,unknown>;
  try{manifest=JSON.parse(privateRead(path.join(extension,'manifest.json'))) as Record<string,unknown>;}catch(error){if(error instanceof BridgeError)throw error;throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
  if(manifest.name!=='Personal Assistant — Hotels'||manifest.key!==connection.publicKey||typeof manifest.version!=='string')throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
  for(const name of ['reload.html','reload.js'])if(!privateRead(path.join(extension,name),65536))throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
  return activationURL(connection.extensionId,manifest.version);
 }catch(error){throw mapError(error);}
}

const exec=promisify(execFile);
export function hasHotelConnection(source:HotelSource,profile:string,sessions=new Sessions()):boolean {
 return !!fs.lstatSync(hotelConnectionRoot(sessions.directory(source,profile)),{throwIfNoEntry:false});
}
function hotelBundleAssets():string[] {
 try {
  const text=fs.readFileSync(path.join(repositoryRoot(),'packages/browser-extension/hotel-bundle.json'),'utf8');
  if(text.length>16384)throw new Error('Invalid bundle inventory');
  const inventory=JSON.parse(text);
  if(!inventory||Object.keys(inventory).sort().join(',')!=='assets,scripts')throw new Error('Invalid bundle inventory');
  const names=new Set<string>();
  for(const group of [inventory.scripts,inventory.assets]){
   if(!group||typeof group!=='object'||Array.isArray(group))throw new Error('Invalid bundle inventory');
   for(const [name,source] of Object.entries(group)){
    if(!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)||name==='config.js'||names.has(name)||typeof source!=='string'||!source.split('/').every(part=>/^[a-z0-9][a-z0-9._-]*$/i.test(part)))throw new Error('Invalid bundle inventory');
    names.add(name);
   }
  }
  if(!Object.hasOwn(inventory.scripts,'worker.js')||!Object.hasOwn(inventory.assets,'manifest.json'))throw new Error('Invalid bundle inventory');
  return [...names].filter(name=>name!=='worker.js'&&name!=='manifest.json');
 }catch{throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');}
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
  for(const name of hotelBundleAssets()){
   let text:string;try{text=fs.readFileSync(path.join(bundle,name),'utf8');}catch{throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');}
   if(!text||text.length>65536)throw new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');extraAssets.set(name,text);
  }
  // The shared installer owns the connection identity; this installation has its own private root.
  let instructionsText='';
  let updatePage='';
  const installed=await install(root,undefined,undefined,bundle,extraAssets,{renderInstructions:({extension,extensionId,version})=>{
   updatePage=activationURL(extensionId,version);
   return instructionsText=`Install Personal Assistant — Hotels in your everyday Chrome profile.\nOpen that profile yourself, then open chrome://extensions, enable Developer mode, choose Load unpacked, and select:\n${extension}\nSetup has updated the installed files. For an existing enabled installation, run: npm run hotel -- browser activate --source ${source} --profile ${profile}\nThat command opens only this self-update page: ${updatePage}\nIf Chrome reports a load error, click Retry; if the update page cannot activate the update, click Reload. Make sure the extension is On. Do not Remove it because removal resets its installation identity.\nAllow access to www.hilton.com when Chrome asks. Keep this Chrome profile running with Hotels enabled.\nThen run: npm run hotel -- auth attach --source ${source} --profile ${profile}\nConfirm the masked Hilton account in the connection page once. Future checks reuse it.\nThis connection belongs only to ${source}/${profile} on this device. Do not copy its private files.\n`;
  }});
  const settings:Settings={version:2,source,profile};
  writeHotelBrowserSettings(directory,settings);
  return {...installed,instructionsText,activationURL:updatePage};
 });}catch(error){throw mapError(error);}
}
const shellQuote=(value:string)=>"'"+value.replace(/'/g,"'\\''")+"'";
const installerCommand=(mode:'install'|'upgrade',root:string,profile:string)=>`npm run hotel-connector -- ${mode} --root ${shellQuote(root)} --profile ${profile}`;
const installerHelp='See npm run hotel-connector -- --help for the build, worker and installation-id options.';
export const installerGuidance=(mode:'install'|'upgrade',sessions:Sessions,profile:string)=>`\n  ${installerCommand(mode,sessions.root,profile)}\n${installerHelp}`;
/** The public `browser setup`: a non-installing diagnostic. It reads the installed connector's signed
 * discovery; when present it records the Hilton settings file the other readers need. It never
 * installs, pairs, builds or reloads anything: that is the deliberate installer's job. */
export async function hotelConnectorSetup(source:HotelSource,profile:string,options:{sessions?:Sessions}={}):Promise<{installed:boolean;release?:string;text:string}> {
 validate(source,profile);assertSource(source);
 const sessions=options.sessions??new Sessions();
 try{return await sessions.locked(source,profile,async directory=>{
  const root=hotelConnectionRoot(directory);
  if(!fs.lstatSync(path.join(root,'connection.json'),{throwIfNoEntry:false}))
   return {installed:false,text:`Hotels connector installation required. Run:\n  ${installerCommand('install',sessions.root,profile)}\n${installerHelp}`};
  let release:string;
  try{release=(await readConnectorDiscovery(root)).discovery.connector.release;}
  catch{return {installed:false,text:`Hotels connector installation required. Run:\n  ${installerCommand('upgrade',sessions.root,profile)}\n${installerHelp}`};}
  writeHotelBrowserSettings(directory,{version:2,source,profile});
  return {installed:true,release,text:`Hotels connector ${release} is installed for ${source}/${profile}. Settings recorded; nothing was installed or changed. Then run: npm run hotel -- auth attach --source ${source} --profile ${profile}`};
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

export async function activateHotelBrowser(source:HotelSource,profile:string,sessions=new Sessions(),open:VisibleBrowserOpen=openEverydayChrome):Promise<string>{
 const url=readHotelActivationURL(source,profile,sessions);
 if(process.platform!=='darwin')throw new HotelError('HOTEL_BROWSER_OPEN_UNSUPPORTED','platform');
 try{await open(url);}catch{throw new HotelError('BROWSER_ERROR','hotel-extension-activate');}
 return url;
}

// Developer discovery selects an existing installation without asserting a target account.
export function readHotelConnection(directory:string,source:HotelSource,profile:string){
 readSettings(directory,source,profile);return readDeviceConnection(hotelConnectionRoot(directory));
}
