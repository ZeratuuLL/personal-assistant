import { createHash,randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createHotelHost,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import { priceResultMatchesRequest,type HiltonPriceRequest,type HiltonPriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { hasHotelConnection,hotelBrowserError,readBoundHotelConnection } from '../../browser-connection.js';
import { credentialStoreUnavailable } from '../../credentials.js';
import { HotelError } from '../../errors.js';
import { recoverHotel } from '../../recovery.js';
import { validateCriteria,validateQuery } from '../../request.js';
import { validatePriceEvidence } from '../../result.js';
import { Sessions } from '../../session.js';
import { hotelCapabilities } from '../../sources.js';
import type { HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import type { HotelProvider } from '../provider.js';
import { hiltonAccount } from './account.js';
import { hiltonResult,validateHiltonEvidence } from './normalize.js';
import { assertHotelSessionContext,hiltonCredentialRecoveryUnsupported,hotelHumanFallbackError,hotelManualSession,hotelSessionPreflight } from './session.js';

// This context can be produced only by a validated native missing-session result.
// It never leaves this service or appears in an exception, diagnostic or cache.
interface MissingSession {kind:'missing-session';bound:ReturnType<typeof readBoundHotelConnection>;step:string;recoveryRequired:boolean}
export function hiltonPriceFailureStep(raw:Pick<HiltonPriceResult,'phase'|'catalogProgress'|'catalogFailure'|'catalogLanding'|'accountStage'|'nativeFailure'|'status'|'resolvedDestination'>):string{
 return 'hilton-'+raw.phase+(raw.catalogProgress?'-'+raw.catalogProgress:'')+(raw.catalogFailure?'-'+raw.catalogFailure:'')+(raw.catalogLanding?'-landing-'+raw.catalogLanding:'')+(raw.accountStage?'-'+raw.accountStage:'')+(raw.nativeFailure?'-'+raw.nativeFailure.status+'-'+raw.nativeFailure.phase+(raw.nativeFailure.reason?'-'+raw.nativeFailure.reason:''):'')+(raw.status==='destination-unverified'&&raw.resolvedDestination?': '+raw.resolvedDestination:'');
}
export async function searchHiltonOrdinary(query:HotelQuery,criteria:SearchCriteria&{refresh?:boolean;signal?:AbortSignal}={},dependencies:{sessions?:Sessions;hostFactory?:typeof createHotelHost;recover?:()=>Promise<void>;onHumanLogin?:(message:string)=>void}={}):Promise<HotelResult>{
 validateQuery(query);validateCriteria(criteria);
 query=structuredClone(query);
 criteria={...criteria,budgets:criteria.budgets?structuredClone(criteria.budgets):undefined};
 if(query.source!=='hilton')throw new HotelError('INVALID_SEARCH');
 assertHiltonQuerySupported(query);
 const sessions=dependencies.sessions??new Sessions();
 if(!hasHotelConnection('hilton',query.profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
 const controller=new AbortController(),interrupt=()=>controller.abort(),signal=criteria.signal??controller.signal;
 if(!criteria.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 const search=(recovery?:MissingSession)=>sessions.locked('hilton',query.profile,async(directory):Promise<HotelResult|MissingSession>=>{
  if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
  let bound:ReturnType<typeof readBoundHotelConnection>;
  try{bound=readBoundHotelConnection(directory,'hilton',query.profile);}catch(error){if(recovery)throw new HotelError('PROFILE_MISMATCH');throw error;}
  if(recovery&&JSON.stringify(bound)!==JSON.stringify(recovery.bound))throw new HotelError('PROFILE_MISMATCH');
  const {connection,binding}=bound;
  const {source,profile,...q}=query;
  const request:HiltonPriceRequest={source:'hilton',profile,action:'search-prices-v1',expected:{salt:binding.salt,identityDigest:binding.identityDigest},query:q,scanLimit:criteria.scanLimit??3,name:criteria.name??null,brand:criteria.brand??null};
  const bindingIdentity=JSON.stringify(binding),key=createHash('sha256').update(JSON.stringify([5,bindingIdentity,request])).digest('hex');// 4: room-type fallback; 5: cash cancellation fallback
  const file=path.join(directory,'.hotel-cache','hilton-native',key+'.json');
  let cached:HiltonPriceResult|undefined;
  if(!criteria.refresh&&!recovery){
   try{const stat=fs.lstatSync(file);if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=262144){const candidate=JSON.parse(fs.readFileSync(file,'utf8'));if(priceResultMatchesRequest(candidate,request)&&['complete','partial'].includes(candidate.status)&&Date.now()-candidate.observedAt>=0&&Date.now()-candidate.observedAt<900000)cached=candidate;}}catch{/* Read once from provider if absent/invalid. */}
  }
  if(cached)return authenticatedHiltonResult(query,cached,criteria,true);
  let host:HotelHost|undefined,raw:HiltonPriceResult,preflightComplete=false;
  try{
   host=await (dependencies.hostFactory??createHotelHost)(connection);await host.wait(signal);raw=await host.search(request,signal);
   if(!priceResultMatchesRequest(raw,request))throw new HotelError('UNEXPECTED_RESPONSE');
   if(!['complete','partial'].includes(raw.status)){
    if(raw.status==='signed-out'&&raw.phase==='initial-account'){
     const step='hilton-'+raw.phase+(raw.accountStage?'-'+raw.accountStage:'');
     if(hiltonCredentialRecoveryUnsupported(raw.accountStage??undefined))throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE',step);
     if(recovery)throw recovery.recoveryRequired?new HotelError('RECOVERY_FAILED',step):new HotelError('HOTEL_SESSION_UNAVAILABLE','hilton-session-reuse-lost');
     const state=await hotelSessionPreflight(host,query.profile,bound,signal,()=>readBoundHotelConnection(directory,'hilton',query.profile));
     preflightComplete=true;
     return {kind:'missing-session',bound,step,recoveryRequired:state==='missing'};
    }
    const code={ 'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'NETWORK_ERROR','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED','destination-unverified':'DESTINATION_AMBIGUOUS'} as const;
    throw new HotelError(code[raw.status as keyof typeof code]??'SITE_CHANGED',hiltonPriceFailureStep(raw));
   }
  }finally{
   await host?.close();
   if(preflightComplete)assertHotelSessionContext(query.profile,bound,signal,()=>readBoundHotelConnection(directory,'hilton',query.profile));
  }
  if(JSON.stringify(readBoundHotelConnection(directory,'hilton',query.profile))!==JSON.stringify(bound))throw new HotelError('PROFILE_MISMATCH');
  const result=authenticatedHiltonResult(query,raw!,criteria);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temporary=file+'.'+randomUUID();
  try{fs.writeFileSync(temporary,JSON.stringify(raw!),{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{fs.rmSync(temporary,{force:true});}
  return result;
 });
 try{
  const first=await search();
  if(!('kind' in first))return first;
  // The native Keychain Accessor acquires this same profile lock. Host cleanup and lock
  // release above must finish before it is invoked exactly once.
  if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
  try{if(first.recoveryRequired)await (dependencies.recover??(()=>recoverHotel('hilton',query.profile)))();}
  catch(error){
   const unavailable=credentialStoreUnavailable(error);
   if(unavailable){
    try{await sessions.locked('hilton',query.profile,async directory=>{
     const current=()=>readBoundHotelConnection(directory,'hilton',query.profile);
     assertHotelSessionContext(query.profile,first.bound,signal,current);
     let host:HotelHost|undefined;
     try{
      host=await (dependencies.hostFactory??createHotelHost)(first.bound.connection);await host.wait(signal);
      await hotelManualSession(host,query.profile,first.bound,signal,current,unavailable,dependencies.onHumanLogin);
     }finally{await host?.close();assertHotelSessionContext(query.profile,first.bound,signal,current);}
    });}catch(failure){throw hotelHumanFallbackError(failure);}
   }else{
   // Keep only the finite validated entry stage when recovery failed before
   // producing its own diagnostic. The private binding/connection stays local.
   if(error instanceof HotelError&&!error.step)throw new HotelError(error.code,first.step);
   throw error;
   }
  }
  const resumed=await search(first);
  if('kind' in resumed)throw new HotelError('RECOVERY_FAILED',resumed.step);
  return resumed;
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!criteria.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

// Called only after account-bound wire validation and connection continuity, or
// validation of a recent capture keyed to that same binding. Cache reuse is not
// a new identity proof.
function authenticatedHiltonResult(query:HotelQuery,raw:HiltonPriceResult,criteria:SearchCriteria,cached=false):HotelResult {
 const evidence=hiltonResult(query,raw,criteria,cached);validatePriceEvidence(evidence,query); validateHiltonEvidence(evidence,query);
 return {...evidence,version:7,accountContext:'identity-verified',rateAudience:'unverified',accountProvenance:{method:cached?'account-bound-historical-capture':'in-operation-identity-proof',source:'hilton',profile:query.profile,capturedAt:evidence.capturedAt}};
}

export function assertHiltonQuerySupported(query:HotelQuery):void {
 if(query.source!=='hilton')throw new HotelError('INVALID_SEARCH');
 if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
}
export const hiltonProvider:HotelProvider={
 source:'hilton',label:'Hilton',capabilities:hotelCapabilities.hilton,
 assertQuerySupported:assertHiltonQuerySupported,
 search:(query,criteria,context)=>searchHiltonOrdinary(query,{...criteria,signal:context.signal,refresh:context.refresh}),
 validateEvidence: validateHiltonEvidence,
 account:hiltonAccount,
};
