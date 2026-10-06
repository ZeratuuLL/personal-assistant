import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createHotelHost,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import { resultMatchesRequest,type HotelAccountRequest,type HotelAccountResult,type HotelProgress } from '../../../../browser-extension/src/hotel/protocol.js';
import { readDeviceConnection,type Connection } from '../../../../browser-extension/src/install.js';
import { hasHotelConnection,hotelBrowserError as mapError,setupHotelBrowser } from '../../browser-connection.js';
import { credentialStoreUnavailable } from '../../credentials.js';
import { HotelError } from '../../errors.js';
import { assertHotelBrowserSource as assertSource,hotelBindingName as bindingName,clearHiltonRecoverySuppression,hotelConnectionRoot,invalidHotelBrowserState as invalid,readBoundHotelConnection,readHotelBrowserBinding,readHotelBrowserSettings as readSettings,type HotelBrowserBinding } from '../../hotel-browser-state.js';
import { assertHotelSessionContext,hiltonCredentialRecoveryUnsupported,hotelHumanFallbackError,hotelManualSession,hotelSessionPreflight } from '../../providers/hilton/session.js';
import { recoverHotel } from '../../recovery.js';
import { Sessions,validate } from '../../session.js';
import type { HotelSource } from '../../sources.js';

function accountFailureStep(source:HotelSource,result:HotelAccountResult):string|undefined {
 if(source!=='hilton'||!result.loginObservation)return result.status==='authenticated'?undefined:result.stage;
 const rows=result.loginObservation.rows.map(row=>`e${row.epoch}:${row.transition}:${row.shape}:${row.submit}:${row.settled?'settled':'unsettled'}:${row.gap}`);
 const trace=rows.length?rows.join(','):'no-rows';
 return `${result.status==='authenticated'?'authenticated':result.stage??'no-stage'}|${trace}${result.loginObservation.truncated?'|truncated':''}`;
}
function writePrivate(file:string,text:string,once=false):void {
 if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())invalid();
 const temp=file+'.'+randomBytes(12).toString('hex');
 try{fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});if(once)fs.linkSync(temp,file);else fs.renameSync(temp,file);}
 catch(error){if(error instanceof HotelError)throw error;invalid();}
 finally{fs.rmSync(temp,{force:true});}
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


export const hiltonAccount = {
 async setupConnection(profile:string,options:import('../provider.js').ConnectionOptions):Promise<string>{
  if(options.transportSource!==undefined||options.transportProfile!==undefined)throw new HotelError('INVALID_INPUT');
  const result=await setupHotelBrowser('hilton',profile,options);
  return result.instructionsText+(result.changed?'Extension files are ready; load them or Reload an existing installation.':'Extension files are unchanged.');
 },
 async connect(profile:string,action:'setup'|'attach'|'check'|'manual',options:import('../provider.js').AccountOptions):Promise<string>{
  await connectHotelBrowser('hilton',profile,action,options);
  return `Hilton profile ${profile}: account verified; owned tabs closed.`;
 },
 reauthorize:(profile:string,sessions?:Sessions)=>reauthorizeHotelRecovery('hilton',profile,sessions),
};
