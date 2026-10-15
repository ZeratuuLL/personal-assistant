import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { BridgeError } from '../../browser-extension/src/errors.js';
import { HotelHostError } from '../../browser-extension/src/hotel/host.js';
import { ConnectorError } from './connector/client.js';
import { readConnectorDiscovery } from './connector/client-discovery.js';
import { attachConnectorStep,boundaryStep } from './connector/diagnostics.js';
import { readDeviceConnection } from '../../browser-extension/src/install.js';
import { hotelAccountLoginURL } from './account-routes.js';
import { HotelError } from './errors.js';
import {createHiltonState} from '../../hotel-state/src/hilton.js';
import { Sessions,validate } from './session.js';
import type { HotelSource } from './sources.js';
export {hotelBindingName,hotelSettingsName,type HotelBrowserBinding,type HotelBrowserSettings,type HiltonRecoverySuppression} from '../../hotel-state/src/hilton.js';
export const {writeHotelBrowserSettings,establishHotelBrowserBinding,hotelConnectionRoot,invalidHotelBrowserState,readHotelBrowserSettings,readHotelBrowserBinding,readBoundHotelConnection,hasHiltonRecoverySuppression,hiltonRecoverySuppressed,suppressHiltonRecovery,clearHiltonRecoverySuppression}=createHiltonState(code=>new HotelError(code));
export function assertHotelBrowserSource(source:string):asserts source is 'hilton' {if(source!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');}
const assertSource:typeof assertHotelBrowserSource=assertHotelBrowserSource;
const readSettings=readHotelBrowserSettings;
export { mapError as hotelBrowserError };
const connectorCodes:Record<string,HotelError['code']>={'update-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pairing-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pin-mismatch':'HOTEL_BROWSER_UPDATE_REQUIRED','admission-timeout':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED','cancelled':'LOGIN_CANCELLED','network-error':'NETWORK_ERROR','rate-limited':'ACCESS_DENIED','access-denied':'ACCESS_DENIED','cleanup-unconfirmed':'HOTEL_CLEANUP_FAILED','retained-resource-unresolved':'HOTEL_CLEANUP_FAILED','unauthorized-action':'HOTEL_ACCOUNT_CONNECT_REQUIRED'};
/** Connector failures keep their fixed codes; everything else maps as before. A failure that crossed a
 * recorded local connector boundary also carries its closed step beside the error (B5-2). */
export function mapConnectorError(error:unknown,kind:'search'|'account'):HotelError {
 if(error instanceof ConnectorError){
  const step=boundaryStep(error,error.code);
  if(error.code==='timeout')return attachConnectorStep(new HotelError(kind==='search'?'HOTEL_SEARCH_TIMEOUT':'LOGIN_TIMEOUT'),step);
  const code=connectorCodes[error.code];
  return attachConnectorStep(code?new HotelError(code,error.code):new HotelError('UNEXPECTED_RESPONSE',error.code),step);
 }
 const mapped=mapError(error);
 return mapped===error?attachConnectorStep(mapped,boundaryStep(error)):mapped;
}

const exec=promisify(execFile);
export function hasHotelConnection(source:HotelSource,profile:string,sessions=new Sessions()):boolean {
 return !!fs.lstatSync(hotelConnectionRoot(sessions.directory(source,profile)),{throwIfNoEntry:false});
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

// Developer discovery selects an existing installation without asserting a target account.
export function readHotelConnection(directory:string,source:HotelSource,profile:string){
 readSettings(directory,source,profile);return readDeviceConnection(hotelConnectionRoot(directory));
}
