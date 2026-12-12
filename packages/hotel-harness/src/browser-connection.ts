import fs from 'node:fs';
import path from 'node:path';
import { BridgeError } from '../../browser-extension/src/errors.js';
import { ConnectorError } from './connector/client.js';
import { readConnectorDiscovery } from './connector/client-discovery.js';
import { attachConnectorStep,boundaryStep } from './connector/diagnostics.js';
import type { Connection } from '../../browser-extension/src/install.js';
import { HotelError } from './errors.js';
import { createHotelBridgeState,hotelBridgeNamespace } from '../../hotel-state/src/bridge.js';
import { Sessions } from './session.js';
// Neutral settings and the device connection only: account bindings and legacy markers are not live state.
const bridgeState=createHotelBridgeState(code=>new HotelError(code));
export { mapError as hotelBrowserError };
const connectorCodes:Record<string,HotelError['code']>={'update-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pairing-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pin-mismatch':'HOTEL_BROWSER_UPDATE_REQUIRED','admission-timeout':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED','cancelled':'LOGIN_CANCELLED','network-error':'NETWORK_ERROR','rate-limited':'ACCESS_DENIED','access-denied':'ACCESS_DENIED','cleanup-unconfirmed':'HOTEL_CLEANUP_FAILED','retained-resource-unresolved':'HOTEL_CLEANUP_FAILED'};
/** Connector failures keep their fixed codes; everything else maps as before. A failure that crossed a
 * recorded local connector boundary also carries its closed step beside the error (B5-2). */
export function mapConnectorError(error:unknown):HotelError {
 if(error instanceof ConnectorError){
  const step=boundaryStep(error,error.code);
  if(error.code==='timeout')return attachConnectorStep(new HotelError('HOTEL_SEARCH_TIMEOUT'),step);
  // Connected but not admitted is not a connection problem (diagnostics.ts phase labels).
  if(error.code==='admission-timeout'&&step==='connector-admission-admission-timeout')return attachConnectorStep(new HotelError('HOTEL_BROWSER_ADMISSION_TIMEOUT',error.code),step);
  const code=connectorCodes[error.code];
  return attachConnectorStep(code?new HotelError(code,error.code):new HotelError('UNEXPECTED_RESPONSE',error.code),step);
 }
 const mapped=mapError(error);
 return mapped===error?attachConnectorStep(mapped,boundaryStep(error)):mapped;
}

function mapError(error:unknown):HotelError {
 if(error instanceof HotelError)return error;
 if(error&&typeof error==='object'&&'code' in error&&['EPERM','EACCES'].includes(String(error.code)))return new HotelError('HOTEL_LOCAL_ACCESS_DENIED');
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
/** The public `browser setup`: a non-installing diagnostic. It reads the installed connector's signed
 * discovery at `<profiles-root>/hotels/<profile>/.hotel-browser-bridge`; when present it records the
 * neutral settings file every provider's same-name profile reads. It never installs, pairs, builds,
 * reloads or relocates anything: that is the deliberate installer's job. */
export async function hotelConnectorSetup(profile:string,options:{sessions?:Sessions}={}):Promise<{installed:boolean;release?:string;text:string}> {
 const store=options.sessions??new Sessions(),selection=store.select(hotelBridgeNamespace,profile),sessions=store.pinned(selection);
 profile=selection.profile;
 const publicProfile=selection.canonicalAlias,root=sessions.bridgeRoot(profile);
 try{return await sessions.locked(hotelBridgeNamespace,profile,async()=>{
  if(!fs.lstatSync(path.join(root,'connection.json'),{throwIfNoEntry:false}))
   return {installed:false,text:`Hotels connector installation required. Run:\n  ${installerCommand('install',sessions.root,publicProfile)}\n${installerHelp}`};
  let release:string;
  try{release=(await readConnectorDiscovery(root)).discovery.connector.release;}
  catch{return {installed:false,text:`Hotels connector installation required. Run:\n  ${installerCommand('upgrade',sessions.root,publicProfile)}\n${installerHelp}`};}
  bridgeState.writeHotelBridgeSettings(sessions.root,profile);
  return {installed:true,release,text:`Hotels connector ${release} is installed for profile ${publicProfile}; Hilton, IHG and Marriott profile ${publicProfile} use it. Settings recorded; nothing was installed or changed.`};
 });}catch(error){throw mapError(error);}
}

/** The neutral connection for `profile`, without a lock. Developer discovery selects an existing
 * installation; it says nothing about a signed-in session. */
export function readHotelConnection(sessions:Sessions,profile:string):Connection {
 const selection=sessions.select(hotelBridgeNamespace,profile);
 return bridgeState.readHotelBridge(sessions.root,selection.profile);
}
