import {readIhgOrdinaryRoute,readBinding,readBoundIhgOrdinaryConnection,hasIhgRecoverySuppression,ihgRecoverySuppressed,suppressIhgRecovery,clearIhgRecoverySuppression,writeIhgRoute,writeIhgBinding,fingerprint,type Binding,type Route,type IhgOrdinaryContext} from './state.js';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type AccountProof } from '../../../../browser-extension/src/account-protocol.js';
import { createHotelHost,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import { resultMatchesRequest,type HotelAccountRequest,type HotelProgress } from '../../../../browser-extension/src/hotel/protocol.js';
import { privateRead } from '../../../../browser-extension/src/install.js';
import { hotelBrowserError,readHotelConnection } from '../../browser-connection.js';
import { credentialStoreUnavailable } from '../../credentials.js';
import { HotelError } from '../../errors.js';
import { recoverHotel } from '../../recovery.js';
import { Sessions,validate } from '../../session.js';
import { IhgRetrievalError } from './errors.js';

const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const invalid=():never=>{throw new HotelError('HOTEL_BROWSER_STATE_INVALID');};

function validLegacyExpectation(value:unknown,profile:string):value is AccountProof {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 return JSON.stringify(Object.keys(v).sort())===JSON.stringify(['browserSubdir','establishedAt','identityDigest','profile','salt','source','version'])&&
  v.version===1&&v.source==='ihg'&&v.profile===profile&&hex(v.salt)&&hex(v.identityDigest)&&
  typeof v.browserSubdir==='string'&&/^\.account-session-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v.browserSubdir)&&
  typeof v.establishedAt==='number'&&Number.isSafeInteger(v.establishedAt)&&v.establishedAt>0;
}

// The old file supplies an expected identity only. No browser path is opened or
// copied, and its saved session is never treated as current authentication.
function readLegacyExpectation(directory:string,profile:string):AccountProof|undefined {
 const file=path.join(directory,'.account-binding.json');if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
 try{
  const value:unknown=JSON.parse(privateRead(file,4096));
  if(!validLegacyExpectation(value,profile))return invalid();
  return {salt:value.salt,identityDigest:value.identityDigest};
 }catch{return invalid();}
}
export async function setupIhgOrdinaryRoute(profile:string,transportSource:string|undefined,transportProfile:string|undefined,sessions=new Sessions()):Promise<string>{
 validate('ihg',profile);validate(transportSource,transportProfile);
 if(transportSource!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');
 try{return await sessions.locked('hilton',transportProfile,async transportDirectory=>{
  const connection=readHotelConnection(transportDirectory,'hilton',transportProfile);
  return sessions.locked('ihg',profile,async directory=>{
   const connectionDigest=fingerprint(connection),binding=readBinding(directory,profile);
   if(binding&&binding.connectionDigest!==connectionDigest)throw new HotelError('PROFILE_MISMATCH');
   const route:Route={version:1,source:'ihg',profile,transport:{source:'hilton',profile:transportProfile},connectionDigest};
   writeIhgRoute(directory,route);
   return `IHG ${profile} uses the Hotels extension already installed for ${transportSource}/${transportProfile}. Allow www.ihg.com in the extension, then run hotel auth attach --source ihg --profile ${profile}. The account is verified live before attachment; no browser profile is copied.`;
  });
 });}catch(error){throw hotelBrowserError(error);}
}
export async function reauthorizeIhgRecovery(profile:string,sessions=new Sessions()):Promise<boolean>{
 validate('ihg',profile);const route=readIhgOrdinaryRoute(profile,sessions);
 return sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',profile,async directory=>{
 const {binding}=readBoundIhgOrdinaryConnection(profile,sessions);return clearIhgRecoverySuppression(directory,binding);
 }));
}
export async function retainIhgRecoverySuppression(profile:string,sessions=new Sessions()):Promise<void>{
 validate('ihg',profile);const route=readIhgOrdinaryRoute(profile,sessions);
 await sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',profile,async directory=>{
  if(JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  const {binding}=readBoundIhgOrdinaryConnection(profile,sessions);
  if(hasIhgRecoverySuppression(directory)){if(ihgRecoverySuppressed(directory,binding))return;return invalid();}
  suppressIhgRecovery(directory,binding);
 }));
}
export function assertIhgOrdinaryContext(profile:string,expected:IhgOrdinaryContext,sessions=new Sessions()):void {
 try{if(!isDeepStrictEqual(readBoundIhgOrdinaryConnection(profile,sessions),expected))throw new HotelError('PROFILE_MISMATCH');}
 catch{throw new HotelError('PROFILE_MISMATCH');}
}
export async function connectIhgOrdinaryBrowser(profile:string,action:'attach'|'setup'|'check'|'manual',options:{sessions?:Sessions;signal?:AbortSignal;expectedContext?:IhgOrdinaryContext;onProgress?:(event:HotelProgress)=>void;hostFactory?:typeof createHotelHost}={}):Promise<void>{
 validate('ihg',profile);const sessions=options.sessions??new Sessions(),route=readIhgOrdinaryRoute(profile,sessions);
 const controller=new AbortController(),interrupt=()=>controller.abort(),signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{await sessions.locked('hilton',route.transport.profile,async transportDirectory=>sessions.locked('ihg',profile,async directory=>{
  if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
  if(options.expectedContext)assertIhgOrdinaryContext(profile,options.expectedContext,sessions);
  if(JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  const connection=readHotelConnection(transportDirectory,'hilton',route.transport.profile),binding=readBinding(directory,profile),legacy=readLegacyExpectation(directory,profile);
  if(fingerprint(connection)!==route.connectionDigest||(binding&&binding.connectionDigest!==route.connectionDigest))throw new HotelError('PROFILE_MISMATCH');
  if(action==='check'&&!binding)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
  const expected:AccountProof|undefined=binding??legacy;
  const request:HotelAccountRequest=expected?{source:'ihg',profile,action:action==='manual'||action==='attach'||!binding?'manual':'check',expected:{salt:expected.salt,identityDigest:expected.identityDigest}}:
   {source:'ihg',profile,action:'attach',salt:randomBytes(32).toString('hex'),nonce:randomBytes(32).toString('hex')};
  const expectedInstallationId=action==='attach'?undefined:binding?.installationId;
  let host:HotelHost|undefined,next:Binding|undefined;
  try{
   host=await (options.hostFactory??createHotelHost)(connection,{expectedInstallationId});
   await host.wait(signal);if(!host.installation)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
   const installationId=await host.installation(signal,expectedInstallationId);
   if(!hex(installationId)||(expectedInstallationId!==undefined&&installationId!==expectedInstallationId))throw new HotelError('PROFILE_MISMATCH');
   const result=await host.run(request,signal,undefined,options.onProgress);
   if(!resultMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
   if(result.status!=='authenticated'){
    const codes={'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SESSION_UNKNOWN','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
    throw new HotelError(codes[result.status],result.stage);
   }
   if(expected&&(result.proof.salt!==expected.salt||result.proof.identityDigest!==expected.identityDigest))throw new HotelError('IDENTITY_MISMATCH');
   if(request.action==='attach'&&result.confirmation!==request.nonce)throw new HotelError('UNEXPECTED_RESPONSE');
   if(await host.installation(signal,installationId)!==installationId)throw new HotelError('PROFILE_MISMATCH');
   next={version:1,source:'ihg',profile,connectionDigest:route.connectionDigest,installationId,establishedAt:Date.now(),...result.proof};
  }finally{await host?.close();}
  if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
  if(fingerprint(readHotelConnection(transportDirectory,'hilton',route.transport.profile))!==route.connectionDigest||JSON.stringify(readBinding(directory,profile))!==JSON.stringify(binding)||JSON.stringify(readLegacyExpectation(directory,profile))!==JSON.stringify(legacy)||JSON.stringify(readIhgOrdinaryRoute(profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  // A fresh authenticated proof for the exact bound account and installation
  // makes an older unknown-password-effect marker stale. Clear it only after
  // browser cleanup and every connection/binding continuity check succeeds.
  if(binding&&next&&hasIhgRecoverySuppression(directory))clearIhgRecoverySuppression(directory,binding);
  if(next&&(!binding||action==='attach'&&next.installationId!==binding.installationId))writeIhgBinding(directory,next);
 }));}catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

export const ihgAccount = {
 async setupConnection(profile:string,options:import('../provider.js').ConnectionOptions):Promise<string>{
  if(options.browserDirectory!==undefined)throw new HotelError('INVALID_INPUT');
  return setupIhgOrdinaryRoute(profile,options.transportSource,options.transportProfile,options.sessions);
 },
 async connect(profile:string,action:'setup'|'attach'|'check'|'manual',options:import('../provider.js').AccountOptions):Promise<string>{
  if(action==='manual'||action==='attach')await connectIhgOrdinaryBrowser(profile,action,options);
  else await withIhgRecovery(profile,(expectedContext,signal)=>connectIhgOrdinaryBrowser(profile,action,{...options,signal,expectedContext}),{sessions:options.sessions,completeAfterManual:true,onHumanLogin:options.onHumanLogin});
  return `IHG profile ${profile}: account verified; transient tabs closed; one inactive session anchor retained.`;
 },
 reauthorize:reauthorizeIhgRecovery,
};

// Ordinary IHG operations retain their exact account/installation across the
// unlocked native-helper tier. Only a parsed unavailable-store result permits
// manual login; suppression and ambiguous password outcomes remain terminal.
interface IhgRecoveryOptions {sessions?:Sessions;signal?:AbortSignal;recover?:()=>Promise<void>;hostFactory?:NonNullable<Parameters<typeof connectIhgOrdinaryBrowser>[2]>['hostFactory'];onHumanLogin?:(message:string)=>void}
type IhgRecoveryWork<T>=(context:IhgOrdinaryContext|undefined,signal:AbortSignal)=>Promise<T>;
export function withIhgRecovery(profile:string,work:IhgRecoveryWork<void>,options:IhgRecoveryOptions&{completeAfterManual:true}):Promise<void>;
export function withIhgRecovery<T>(profile:string,work:IhgRecoveryWork<T>,options?:IhgRecoveryOptions&{completeAfterManual?:false}):Promise<T>;
export async function withIhgRecovery<T>(profile:string,work:IhgRecoveryWork<T>,options:IhgRecoveryOptions&{completeAfterManual?:boolean}={}):Promise<T|void>{
 validate('ihg',profile);const sessions=options.sessions??new Sessions();
 const controller=new AbortController(),signal=options.signal??controller.signal,interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 const cancelled=()=>{if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');};
 try{
  cancelled();let context:IhgOrdinaryContext|undefined;
  try{context=readBoundIhgOrdinaryConnection(profile,sessions);}catch(error){if(!(error instanceof HotelError)||error.code!=='HOTEL_ACCOUNT_CONNECT_REQUIRED')throw error;}
  // First-time setup retains its existing explicit account-confirmation path.
  if(!context)return await work(undefined,signal);
  try{return await work(context,signal);}catch(error){
   if(error instanceof IhgRetrievalError||!(error instanceof HotelError)||!['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(error.code))throw error;
  }
  cancelled();assertIhgOrdinaryContext(profile,context,sessions);
  let manualCompleted=false;
  try{await (options.recover??(()=>recoverHotel('ihg',profile)))();}
  catch(error){
   const unavailable=credentialStoreUnavailable(error);if(!unavailable)throw error;
   cancelled();assertIhgOrdinaryContext(profile,context,sessions);
   let notified=false;
   await connectIhgOrdinaryBrowser(profile,'manual',{sessions,signal,expectedContext:context,hostFactory:options.hostFactory,onProgress:event=>{
    if(event!=='login-required'||notified)return;notified=true;
    const why={'not-enrolled':'No saved IHG credentials are available','vault-locked':'The credential store is locked','access-denied':'The credential store denied access'}[unavailable];
    (options.onHumanLogin??console.error)(why+'. Complete IHG sign-in in the owned Chrome tab. Completion is detected automatically.');
   }});
   manualCompleted=true;
  }
  cancelled();assertIhgOrdinaryContext(profile,context,sessions);
  // A verified manual account operation already completes setup/check.
  if(manualCompleted&&options.completeAfterManual)return;
  try{return await work(context,signal);}catch(error){
   if(!(error instanceof IhgRetrievalError)&&error instanceof HotelError&&['SIGNED_OUT','IDENTITY_UNVERIFIED','IDENTITY_MISMATCH'].includes(error.code)){
    // Unavailable saved credentials never caused a saved-password action.
    // A search that loses the human session must not invent such evidence.
    if(manualCompleted){if(error.code==='IDENTITY_MISMATCH')throw error;throw new HotelError('RECOVERY_FAILED',error.step);}
    await retainIhgRecoverySuppression(profile,sessions);throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
   }
   throw error;
  }
 }finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
