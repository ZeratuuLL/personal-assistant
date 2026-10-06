import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createHotelHost,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import type { MarriottReadShape } from '../../../../browser-extension/src/hotel/providers/marriott/account-page.js';
import { validMarriottAccountProofResult,type MarriottAccountProofRequest,type MarriottAccountProofResult } from '../../../../browser-extension/src/hotel/providers/marriott/account-protocol.js';
import { recoveryResultMatchesRequest,type MarriottManualRecoveryRequest } from '../../../../browser-extension/src/hotel/recovery-protocol.js';
import type { Connection } from '../../../../browser-extension/src/install.js';
import type { AccessorResult } from '../../../../credential-client/src/client.js';
import { marriottWorkerStateAccess } from '../../../../credential-worker/src/marriott-state.js';
import { hotelBrowserError,openHotelBrowser,readHotelConnection } from '../../browser-connection.js';
import { credentialStoreUnavailable,hotelCredentials } from '../../credentials.js';
import { HotelError } from '../../errors.js';
import { Sessions,validate } from '../../session.js';
import { immutableAccountSnapshot,type VerifiedAccountValue } from '../../verified-account-work.js';
import type { MarriottPublicRoute } from './state.js';
import { clearMarriottRecoverySuppression,establishMarriottAccountBinding,hasMarriottRecoverySuppression,marriottRecoverySuppressed,readMarriottAccountBinding,readMarriottPublicRoute,setupMarriottPublicRoute,suppressMarriottRecovery,type MarriottAccountBinding } from './state.js';

function optionalBinding(profile:string,sessions:Sessions):MarriottAccountBinding|undefined {
 try{return readMarriottAccountBinding(profile,sessions).binding;}
 catch(error){if(error instanceof HotelError&&error.code==='HOTEL_ACCOUNT_CONNECT_REQUIRED')return;throw error;}
}
// v9: fixed labelled tokens for the read shape (classes only): s1/s2 are the
// session reads (cc/dc consumer, cm/dm memState for cacheData/data), st the
// identity status.
export function marriottShapeStep(shape:MarriottReadShape):string {
 const session=(name:string,value:MarriottReadShape['session1'])=>value==='unobserved'?`${name}-unobserved`:`${name}-cc-${value.cacheConsumer}-dc-${value.dataConsumer}-cm-${value.cacheMemState}-dm-${value.dataMemState}`;
 return `${session('s1',shape.session1)}-st-${shape.identityStatus}-${session('s2',shape.session2)}`;
}
function authenticated(result:MarriottAccountProofResult,request:MarriottAccountProofRequest):{salt:string;identityDigest:string} {
 if(!validMarriottAccountProofResult(result,request))throw new HotelError('UNEXPECTED_RESPONSE');
 if(result.outcome==='authenticated'){
  if(result.cleanupComplete&&result.proof)return result.proof;
  throw new HotelError('UNEXPECTED_RESPONSE');
 }
 const codes={
  'signed-out':'SIGNED_OUT','access-denied':'ACCESS_DENIED','unavailable':'SESSION_UNKNOWN','context-changed':'SESSION_UNKNOWN',
  'invalid-response':'UNEXPECTED_RESPONSE','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED',
  cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED',
 } as const;
 // v8: a validated unavailable detail names the proof read, fixed read and failure class.
 const detail=result.outcome==='unavailable'&&result.unavailable?`unavailable-${result.unavailable.proofRead}-${result.unavailable.read}-${result.unavailable.failure}-${marriottShapeStep(result.unavailable.shape)}`:result.stage;
 throw new HotelError(codes[result.outcome],`marriott-account-${detail}`);
}
function currentConnection(context:MarriottAccountLockContext){
 return readHotelConnection(context.transportDirectory,context.route.transport.source,context.route.transport.profile);
}
function assertContinuity(profile:string,context:MarriottAccountLockContext,binding:MarriottAccountBinding|undefined,sessions:Sessions,signal:AbortSignal):void {
 if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
 let route,connection,current;
 try{route=readMarriottPublicRoute(profile,sessions);connection=currentConnection(context);current=optionalBinding(profile,sessions);}
 catch{throw new HotelError('PROFILE_MISMATCH');}
 if(!isDeepStrictEqual(route,context.route)||!isDeepStrictEqual(connection,context.connection)||!isDeepStrictEqual(current,binding))throw new HotelError('PROFILE_MISMATCH');
}

interface MarriottConnectOptions {afterAuthenticated?:(context:MarriottAccountLockContext,binding:MarriottAccountBinding,signal:AbortSignal)=>Promise<void>;sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost;credentials?:(operation:'status'|'enroll')=>Promise<AccessorResult>;recover?:()=>Promise<void>;onHumanLogin?:(message:string)=>void}
// `step` is the finite signed-out diagnostic step (e.g. the proof branch); it is
// carried onto a later suppression error so the cause stays visible.
interface MissingMarriottSession {context:MarriottAccountLockContext;binding:MarriottAccountBinding|undefined;step?:string}
const missingSessions=new WeakMap<HotelError,MissingMarriottSession>();
const retrievalFailures=new WeakSet<HotelError>();
async function connectMarriottOnce(profile:string,action:'attach'|'check'|'setup',options:MarriottConnectOptions={},expected?:MissingMarriottSession):Promise<void> {
 validate('marriott',profile);const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort(),signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  await withMarriottAccountLocks(profile,async context=>{
   if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
   const binding=optionalBinding(profile,sessions);
   if(expected&&(!isDeepStrictEqual(context,expected.context)||expected.binding&&!isDeepStrictEqual(binding,expected.binding)))throw new HotelError('PROFILE_MISMATCH');
   const selected=action==='setup'?(binding?'check':'attach'):action;
   if(selected==='attach'&&binding)throw new HotelError('PROFILE_ALREADY_EXISTS');
   if(selected==='check'&&!binding)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
   const salt=selected==='attach'?randomBytes(32).toString('hex'):binding!.salt;
   const request:MarriottAccountProofRequest={source:'marriott',profile,action:'read-marriott-account-proof-v1',salt};
   let host:HotelHost|undefined,proof:{salt:string;identityDigest:string}|undefined,signedOut:HotelError|undefined;
   try{
    host=await (options.hostFactory??createHotelHost)(context.connection);await host.wait(signal);
    if(!host.marriottAccountProof)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    const readProof=async()=>{
     const result=await host!.marriottAccountProof!(request,signal);
     if(validMarriottAccountProofResult(result,request)&&result.outcome==='signed-out'){
      // The validated branch names which fixed read was signed-out; older results fall back to the stage.
      signedOut=new HotelError('SIGNED_OUT',`marriott-account-${result.branch?result.branch.replace(':','-'):result.stage}`);throw signedOut;
     }
     return authenticated(result,request);
    };
    const first=await readProof();
    if(selected==='attach'){
     const second=await readProof();
     if(!isDeepStrictEqual(second,first))throw new HotelError('IDENTITY_MISMATCH');
    }
    proof=first;
   }catch(error){if(!signedOut||error!==signedOut)throw error;}finally{await host?.close();}
   assertContinuity(profile,context,binding,sessions,signal);
   if(signedOut){missingSessions.set(signedOut,{context,binding,...(signedOut.step?{step:signedOut.step}:{})});throw signedOut;}
   if(selected==='check'){
   if(proof!.salt!==binding!.salt||proof!.identityDigest!==binding!.identityDigest)throw new HotelError('IDENTITY_MISMATCH');
    marriottWorkerStateAccess.clearVerified(context.targetDirectory,profile);
    clearMarriottRecoverySuppression(profile,binding!,sessions);
    await options.afterAuthenticated?.(context,binding!,signal);
    return;
   }
   establishMarriottAccountBinding(profile,proof!,sessions);marriottWorkerStateAccess.clearVerified(context.targetDirectory,profile);
   await options.afterAuthenticated?.(context,readMarriottAccountBinding(profile,sessions).binding,signal);
  },sessions);
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

// The existing Marriott manual protocol contains no credential fields. A bound
// manual operation uses the original salt and proves the exact identity again
// in a separate account operation before it may complete.
async function manualMarriottAccount(profile:string,missing:MissingMarriottSession,options:MarriottConnectOptions&{sessions:Sessions;signal:AbortSignal}):Promise<void>{
 const {sessions,signal}=options;
 await withMarriottAccountLocks(profile,async context=>{
  assertContinuity(profile,missing.context,missing.binding,sessions,signal);
  if(!isDeepStrictEqual(context,missing.context))throw new HotelError('PROFILE_MISMATCH');
  const binding=missing.binding,state=marriottWorkerStateAccess.read(context.targetDirectory,profile);
  if(marriottWorkerStateAccess.suppressed(context.targetDirectory,state)||marriottWorkerStateAccess.accountSuppressed(context.targetDirectory,state))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED',missing.step);
  const salt=binding?.salt??randomBytes(32).toString('hex'),scope={source:'marriott' as const,profile,salt};
  const request:MarriottManualRecoveryRequest={...scope,action:'manual',automaticTimeoutMs:70000};let host:HotelHost|undefined,proof:{salt:string;identityDigest:string}|undefined,notified=false;
  try{
   host=await (options.hostFactory??createHotelHost)(context.connection);await host.wait(signal);if(!host.recoverMarriott||!host.marriottAccountProof)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
   const result=await host.recoverMarriott(request,signal,()=>{if(!notified){notified=true;options.onHumanLogin?.('Complete Marriott sign-in in the owned Chrome tab. Completion is detected automatically.');}});
   if(!recoveryResultMatchesRequest(result,scope))throw new HotelError('UNEXPECTED_RESPONSE');
   // Manual navigation is deliberately inconclusive; only a fresh identity
   // proof can establish success. Known terminal failures remain authoritative.
   if(result.status!=='password-effect-unknown'&&result.status!=='authenticated'){
    const codes:Partial<Record<typeof result.status,HotelError['code']>>={'credential-rejected':'CREDENTIAL_REJECTED','access-denied':'ACCESS_DENIED','cleanup-failed':'HOTEL_CLEANUP_FAILED',cancelled:'LOGIN_CANCELLED',timeout:'HOTEL_HUMAN_LOGIN_TIMEOUT','network-error':'NETWORK_ERROR','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED','identity-mismatch':'IDENTITY_MISMATCH'};
    throw new HotelError(codes[result.status]??'LOGIN_UNCONFIRMED');
   }
   const wanted:MarriottAccountProofRequest={source:'marriott',profile,action:'read-marriott-account-proof-v1',salt};
   proof=authenticated(await host.marriottAccountProof(wanted,signal),wanted);
   if(binding&&(proof.salt!==binding.salt||proof.identityDigest!==binding.identityDigest))throw new HotelError('IDENTITY_MISMATCH');
  }finally{await host?.close();}
  assertContinuity(profile,context,binding,sessions,signal);
  if(!binding)establishMarriottAccountBinding(profile,proof!,sessions);
  marriottWorkerStateAccess.clearVerified(context.targetDirectory,profile);
  if(binding)clearMarriottRecoverySuppression(profile,binding,sessions);
  await options.afterAuthenticated?.(context,readMarriottAccountBinding(profile,sessions).binding,signal);
 },sessions);
}

export async function connectMarriottAccount(profile:string,action:'attach'|'check'|'setup',options:MarriottConnectOptions={}):Promise<void>{
 if(action==='attach')return connectMarriottOnce(profile,action,options);
 validate('marriott',profile);const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal,interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  let missing:MissingMarriottSession;
  try{return await connectMarriottOnce(profile,'setup',{...options,sessions,signal});}
  catch(error){const evidence=error instanceof HotelError&&!retrievalFailures.has(error)?missingSessions.get(error):undefined;if(!evidence)throw error;missing=evidence;}
  const continuity=()=>assertContinuity(profile,missing.context,missing.binding,sessions,signal);continuity();
  const state=marriottWorkerStateAccess.read(missing.context.targetDirectory,profile);
  if(marriottWorkerStateAccess.suppressed(missing.context.targetDirectory,state)||marriottWorkerStateAccess.accountSuppressed(missing.context.targetDirectory,state))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED',missing.step);
  const credentials=options.credentials??(operation=>hotelCredentials(operation,'marriott',profile));
  let status:AccessorResult;
  try{status=await credentials('status');}
  catch(error){
   if(!credentialStoreUnavailable(error))throw error;
   continuity();return await manualMarriottAccount(profile,missing,{...options,sessions,signal});
  }
  continuity();
  if(status==='not-enrolled'){
   if(action==='check')return await manualMarriottAccount(profile,missing,{...options,sessions,signal});
   if(await credentials('enroll')!=='enrolled')throw new HotelError('UNEXPECTED_RESPONSE');
   continuity();
  }else if(status!=='enrolled')throw new HotelError('UNEXPECTED_RESPONSE');
  try{await (options.recover??(async()=>{const {recoverHotel}=await import('../../recovery.js');await recoverHotel('marriott',profile);}))();}
  catch(error){
   if(!credentialStoreUnavailable(error))throw error;
   continuity();
   // A changed binding or an armed native marker forbids manual fallback.
   // The manual helper rechecks these constraints while holding both locks.
   return await manualMarriottAccount(profile,missing,{...options,sessions,signal});
  }
  try{await connectMarriottOnce(profile,'check',{...options,sessions,signal},missing);}
  catch(error){
   if(error instanceof HotelError&&!retrievalFailures.has(error)&&(missingSessions.has(error)||error.code==='IDENTITY_MISMATCH')){
    // A fresh signed-out keeps its own branch step; an identity mismatch has none.
    await retainMarriottRecoverySuppression(profile,sessions);throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED',missingSessions.get(error)?.step);
   }
   throw error;
  }
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

export async function retainMarriottRecoverySuppression(profile:string,sessions=new Sessions()):Promise<void>{
 await withMarriottAccountLocks(profile,async context=>{
  const directory=context.targetDirectory,state=marriottWorkerStateAccess.read(directory,profile);
  if(marriottWorkerStateAccess.suppressed(directory,state))return;
  if(hasMarriottRecoverySuppression(profile,sessions)){
   if(state.binding&&marriottRecoverySuppressed(profile,state.binding,sessions))return;
   throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
  }
  if(state.binding)suppressMarriottRecovery(profile,state.binding,sessions);
  else marriottWorkerStateAccess.suppress(directory,state,randomBytes(32).toString('hex'));
 },sessions);
}

export async function reauthorizeMarriottRecovery(profile:string,sessions=new Sessions()):Promise<boolean>{
 validate('marriott',profile);
 return withMarriottAccountLocks(profile,async context=>{
  const state=marriottWorkerStateAccess.read(context.targetDirectory,profile);
  const bootstrap=marriottWorkerStateAccess.suppressed(context.targetDirectory,state);
  const account=!!state.binding&&hasMarriottRecoverySuppression(profile,sessions)&&marriottRecoverySuppressed(profile,state.binding,sessions);
  const clearedBootstrap=bootstrap?marriottWorkerStateAccess.reauthorize(context.targetDirectory,state):false;
  const clearedAccount=account?clearMarriottRecoverySuppression(profile,state.binding!,sessions):false;
  return clearedBootstrap||clearedAccount;
 },sessions);
}


// Retrieval is part of the existing connector's successful locked branch.
// Failed retrieval/post-proof never authorizes another credential attempt.
export async function withVerifiedMarriottAccount<T>(profile:string,work:(context:Readonly<MarriottAccountLockContext>,signal:AbortSignal)=>Promise<T>,options:Omit<MarriottConnectOptions,'afterAuthenticated'>={}):Promise<VerifiedAccountValue<T>>{
 const sessions=options.sessions??new Sessions();let completed:VerifiedAccountValue<T>|undefined;
 await connectMarriottAccount(profile,'check',{...options,sessions,afterAuthenticated:async(context,binding,signal)=>{
  const stableContext=structuredClone(context),stableBinding=structuredClone(binding),provedBefore=new Date().toISOString();
  try{
   assertContinuity(profile,stableContext,stableBinding,sessions,signal);
   const value=await work(immutableAccountSnapshot(stableContext),signal);
   assertContinuity(profile,stableContext,stableBinding,sessions,signal);
   let host:HotelHost|undefined,verified:{salt:string;identityDigest:string}|undefined;
   try{
    host=await (options.hostFactory??createHotelHost)(stableContext.connection);await host.wait(signal);
    const request:MarriottAccountProofRequest={source:'marriott',profile,action:'read-marriott-account-proof-v1',salt:stableBinding.salt};
     if(!host.marriottAccountProof)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
     verified=authenticated(await host.marriottAccountProof(request,signal),request);
    if(verified.salt!==stableBinding.salt||verified.identityDigest!==stableBinding.identityDigest)throw new HotelError('IDENTITY_MISMATCH','marriott-post-retrieval');
   }finally{await host?.close();}
   assertContinuity(profile,stableContext,stableBinding,sessions,signal);
   completed={value,provenance:{method:'same-source-identity-proof',source:'marriott',profile,transport:{source:'hilton',profile:stableContext.route.transport.profile},bindingEstablishedAt:stableBinding.establishedAt,provedBefore,provedAfter:new Date().toISOString()}};
  }catch(error){const mapped=hotelBrowserError(error);retrievalFailures.add(mapped);throw mapped;}
 }});
 if(!completed)throw new HotelError('UNEXPECTED_RESPONSE');
 return completed;
}

export const marriottAccount = {
 async setupConnection(profile:string,options:import('../provider.js').ConnectionOptions):Promise<string>{
  if(options.browserDirectory!==undefined)throw new HotelError('INVALID_INPUT');
  return setupMarriottPublicRoute(profile,options.transportSource,options.transportProfile,options.sessions);
 },
 async connect(profile:string,action:'setup'|'attach'|'check'|'manual',options:import('../provider.js').AccountOptions):Promise<string>{
  if(action==='manual'){
   const url=await openHotelBrowser('marriott',profile,options.sessions);
   return `Opened Marriott sign-in in everyday Chrome: ${url}\nAfter signing in, run auth attach once.`;
  }
  await connectMarriottAccount(profile,action,options);
  return `Marriott profile ${profile}: account verified; owned tabs closed.`;
 },
 reauthorize:reauthorizeMarriottRecovery,
};

export interface MarriottAccountLockContext {
 targetDirectory:string;
 transportDirectory:string;
 route:MarriottPublicRoute;
 connection:Connection;
}

/// Account operations lock the Marriott target first and its explicit Hilton
/// transport second. Both locks remain held through the caller's complete
/// operation, including authenticated search and its final account proof.
export async function withMarriottAccountLocks<T>(profile:string,work:(context:MarriottAccountLockContext)=>Promise<T>,sessions=new Sessions()):Promise<T>{
 validate('marriott',profile);
 return sessions.locked('marriott',profile,async targetDirectory=>{
  const route=readMarriottPublicRoute(profile,sessions);
  return sessions.locked(route.transport.source,route.transport.profile,async transportDirectory=>{
   const current=readMarriottPublicRoute(profile,sessions);
   if(JSON.stringify(current)!==JSON.stringify(route))throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
   let connection:Connection;
   try{connection=readHotelConnection(transportDirectory,route.transport.source,route.transport.profile);}
   catch(error){throw hotelBrowserError(error);}
   return work({targetDirectory,transportDirectory,route,connection});
  });
 });
}
