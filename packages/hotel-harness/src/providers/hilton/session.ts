import { isDeepStrictEqual } from 'node:util';
import { createHotelHost,HotelHostError,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import { resultMatchesRequest,type HotelAccountRequest,type HotelAccountResult,type HotelAccountStage } from '../../../../browser-extension/src/hotel/protocol.js';
import type { CredentialStoreUnavailableReason } from '../../credentials.js';
import { HotelError } from '../../errors.js';
import { readBoundHotelConnection } from '../../browser-connection.js';
import type { Sessions } from '../../session.js';

type BoundContext=ReturnType<typeof readBoundHotelConnection>;
export function hiltonCredentialRecoveryUnsupported(stage:HotelAccountStage|undefined):boolean{
 return stage==='sdk-missing-stable-identifier-form'||stage==='sdk-missing-stable-password-form';
}
export function assertHotelSessionContext(profile:string,bound:BoundContext,signal:AbortSignal,readCurrent:()=>BoundContext):void{
 if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
 let current:BoundContext;
 try{current=readCurrent();}catch{throw new HotelError('PROFILE_MISMATCH');}
 if(bound.binding.source!=='hilton'||bound.binding.profile!==profile||!isDeepStrictEqual(current,bound))throw new HotelError('PROFILE_MISMATCH');
}
// Internal session-only check. The caller retains the host and profile lock and
// owns unconditional host cleanup; this helper cannot enter credential recovery.
export async function hotelSessionPreflight(host:Pick<HotelHost,'run'>,profile:string,bound:BoundContext,signal:AbortSignal,readCurrent:()=>BoundContext):Promise<'reused'|'missing'>{
 const continuity=()=>assertHotelSessionContext(profile,bound,signal,readCurrent);
 continuity();
 const request:HotelAccountRequest={source:'hilton',profile,action:'check',expected:{salt:bound.binding.salt,identityDigest:bound.binding.identityDigest}};
 let result:HotelAccountResult;
 try{result=await host.run(request,signal);}finally{continuity();}
 if(!resultMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
 if(result.status==='authenticated')return 'reused';
 if(result.status==='signed-out')return 'missing';
 const codes={'identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SESSION_UNKNOWN','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
 throw new HotelError(codes[result.status],'hilton-session-preflight'+(result.stage?'-'+result.stage:''));
}

// A final human tier, entered only by callers holding validated missing-session
// and native-store-unavailable evidence. No locks, credential calls or rebinds.
export async function hotelManualSession(host:Pick<HotelHost,'run'>,profile:string,bound:BoundContext,signal:AbortSignal,readCurrent:()=>BoundContext,reason:CredentialStoreUnavailableReason,onHumanLogin:(message:string)=>void=message=>console.error(message)):Promise<void>{
 const continuity=()=>assertHotelSessionContext(profile,bound,signal,readCurrent);
 continuity();
 const request:HotelAccountRequest={source:'hilton',profile,action:'manual',expected:{salt:bound.binding.salt,identityDigest:bound.binding.identityDigest}};
 let result:HotelAccountResult,notified=false;
 try{result=await host.run(request,signal,undefined,event=>{
  if(event!=='login-required'||notified)return;
  notified=true;
  const why={'not-enrolled':'No saved Hilton credentials are available','vault-locked':'The credential store is locked','access-denied':'The credential store denied access'}[reason];
  onHumanLogin(why+'. Complete Hilton sign-in in the owned Chrome tab. Completion is detected automatically.');
 });}catch(error){
  if(error instanceof HotelHostError&&error.reason==='timeout')throw new HotelError('HOTEL_HUMAN_LOGIN_TIMEOUT');
  throw error;
 }finally{continuity();}
 if(!resultMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
 if(result.status==='authenticated')return;
 const codes={'signed-out':'HOTEL_SESSION_UNAVAILABLE','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SESSION_UNKNOWN','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'HOTEL_HUMAN_LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
 throw new HotelError(codes[result.status],'hilton-human-login'+(result.stage?'-'+result.stage:''));
}
// This report concerns the unavailable native credential tier, not anything the
// human may have typed in Chrome. Keep context values out of the exception.
export function hotelHumanFallbackError(error:unknown):unknown{
 return error instanceof HotelError&&error.code==='PROFILE_MISMATCH'?new HotelError('HOTEL_HUMAN_CONTEXT_CHANGED'):error;
}

export async function runHiltonManualSession(profile:string,bound:BoundContext,signal:AbortSignal,reason:CredentialStoreUnavailableReason,dependencies:{sessions:Sessions;hostFactory?:typeof createHotelHost;onHumanLogin?:(message:string)=>void}):Promise<void>{
 try{await dependencies.sessions.locked('hilton',profile,async directory=>{
  const current=()=>readBoundHotelConnection(directory,'hilton',profile);
  assertHotelSessionContext(profile,bound,signal,current);
  let host:HotelHost|undefined;
  try{
   host=await (dependencies.hostFactory??createHotelHost)(bound.connection);await host.wait(signal);
   await hotelManualSession(host,profile,bound,signal,current,reason,dependencies.onHumanLogin);
  }finally{await host?.close();assertHotelSessionContext(profile,bound,signal,current);}
 });}catch(error){throw hotelHumanFallbackError(error);}
}
