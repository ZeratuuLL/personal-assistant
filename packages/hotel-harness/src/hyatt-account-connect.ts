import {immutableAccountSnapshot,type VerifiedAccountValue} from './verified-account-work.js';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {validHyattAccountCheckResult,type HyattAccountRequest,type HyattAccountCheckResult} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {readHyattPublicRoute} from './hyatt-public-route.js';
import {readHyattAccountBinding,readHyattRecoveryIdentity,establishHyattAccountBinding,hasHyattRecoverySuppression,hyattRecoverySuppressed,suppressHyattRecovery,clearHyattRecoverySuppression,type HyattAccountBinding} from './hyatt-account-state.js';
import {withHyattAccountLocks,type HyattAccountLockContext} from './hyatt-account-locks.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
import {credentialStoreUnavailable,hotelCredentials} from './credentials.js';
import type {AccessorResult} from '../../credential-client/src/client.js';

function optionalBinding(profile:string,sessions:Sessions):HyattAccountBinding|undefined {
 try{return readHyattAccountBinding(profile,sessions).binding;}
 catch(error){if(error instanceof HotelError&&error.code==='HOTEL_ACCOUNT_CONNECT_REQUIRED')return;throw error;}
}
function authenticated(result:HyattAccountCheckResult,request:HyattAccountRequest):{salt:string;identityDigest:string} {
 if(!validHyattAccountCheckResult(result))throw new HotelError('UNEXPECTED_RESPONSE');
 if(result.status==='authenticated'){
  const salt=(request.action==='attach'||request.action==='manual-attach')?request.salt:request.expected.salt;if(result.proof.salt!==salt)throw new HotelError('UNEXPECTED_RESPONSE');return result.proof;
 }
 const codes={
  'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','challenge':'SESSION_UNKNOWN','access-denied':'ACCESS_DENIED','site-changed':'SESSION_UNKNOWN',
  'browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'LOGIN_TIMEOUT',
  'network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED',
 } as const;
 throw new HotelError(codes[result.status],`hyatt-account-${result.stage??result.status}`);
}
function currentConnection(context:HyattAccountLockContext){return readHotelDevelopmentConnection(context.transportDirectory,context.route.transport.source,context.route.transport.profile);}
function assertContinuity(profile:string,context:HyattAccountLockContext,binding:HyattAccountBinding|undefined,sessions:Sessions,signal:AbortSignal):void {
 if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
 let route,connection,current;
 try{route=readHyattPublicRoute(profile,sessions);connection=currentConnection(context);current=optionalBinding(profile,sessions);}
 catch{throw new HotelError('PROFILE_MISMATCH');}
 if(!isDeepStrictEqual(route,context.route)||!isDeepStrictEqual(connection,context.connection)||!isDeepStrictEqual(current,binding))throw new HotelError('PROFILE_MISMATCH');
}

interface HyattConnectOptions {afterAuthenticated?:(context:HyattAccountLockContext,binding:HyattAccountBinding,signal:AbortSignal)=>Promise<void>;sessions?:Sessions;signal?:AbortSignal;hostFactory?:typeof createHotelHost;credentials?:(operation:'status'|'enroll')=>Promise<AccessorResult>;recover?:(account:'bound'|'bootstrap')=>Promise<void>;onHumanLogin?:(message:string)=>void}
interface MissingHyattSession {context:HyattAccountLockContext;binding:HyattAccountBinding|undefined}
// Missing-session provenance stays private and is never serialized in errors.
const missingSessions=new WeakMap<HotelError,MissingHyattSession>();
const retrievalFailures=new WeakSet<HotelError>();
async function connectHyattOnce(profile:string,action:'attach'|'check'|'setup',options:HyattConnectOptions={},expected?:MissingHyattSession):Promise<void> {
 validate('hyatt',profile);const sessions=options.sessions??new Sessions(),controller=new AbortController(),interrupt=()=>controller.abort(),signal=options.signal??controller.signal;
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  await withHyattAccountLocks(profile,async context=>{
   if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');
   const binding=optionalBinding(profile,sessions);
   if(expected&&(!isDeepStrictEqual(context,expected.context)||expected.binding&&!isDeepStrictEqual(binding,expected.binding)))throw new HotelError('PROFILE_MISMATCH');
   const selected=action==='setup'?(binding?'check':'attach'):action;
   if(selected==='attach'&&binding)throw new HotelError('PROFILE_ALREADY_EXISTS');
   if(selected==='check'&&!binding)throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
   const request:HyattAccountRequest=selected==='attach'?{source:'hyatt',profile,action:'attach',salt:randomBytes(32).toString('hex')}:{source:'hyatt',profile,action:'check',expected:{salt:binding!.salt,identityDigest:binding!.identityDigest}};
   let host:HotelHost|undefined,proof:{salt:string;identityDigest:string}|undefined,signedOut:HotelError|undefined;
   try{
    host=await (options.hostFactory??createHotelHost)(context.connection);await host.wait(signal);if(!host.checkHyatt)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
    const result=await host.checkHyatt(request,signal);
    if(validHyattAccountCheckResult(result)&&result.status==='signed-out')signedOut=new HotelError('SIGNED_OUT',`hyatt-account-${result.stage??result.status}`);
    else proof=authenticated(result,request);
   }
   finally{await host?.close();}
   // The provider proof is provisional until its owned tab has closed and the
   // locked route, transport connection and prior binding remain unchanged.
   assertContinuity(profile,context,binding,sessions,signal);
   if(signedOut){missingSessions.set(signedOut,{context,binding});throw signedOut;}
   if(selected==='check'){if(proof!.salt!==binding!.salt||proof!.identityDigest!==binding!.identityDigest)throw new HotelError('IDENTITY_MISMATCH');clearHyattRecoverySuppression(profile,binding!,sessions);await options.afterAuthenticated?.(context,binding!,signal);return;}
   establishHyattAccountBinding(profile,proof!,sessions);
   await options.afterAuthenticated?.(context,readHyattAccountBinding(profile,sessions).binding,signal);
  },sessions);
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

// Human completion is credential-free and publishes no proof until the owned
// operation has closed and the original device context is still unchanged.
async function manualHyattAccount(profile:string,missing:MissingHyattSession,options:HyattConnectOptions&{sessions:Sessions;signal:AbortSignal}):Promise<void>{
 const {sessions,signal}=options;
 await withHyattAccountLocks(profile,async context=>{
  assertContinuity(profile,missing.context,missing.binding,sessions,signal);
  if(!isDeepStrictEqual(context,missing.context))throw new HotelError('PROFILE_MISMATCH');
  const identity=readHyattRecoveryIdentity(profile,sessions);
  if(hasHyattRecoverySuppression(profile,sessions)&&hyattRecoverySuppressed(profile,identity,sessions))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
  const binding=missing.binding;
  const request:HyattAccountRequest=binding?{source:'hyatt',profile,action:'manual-check',expected:{salt:binding.salt,identityDigest:binding.identityDigest}}:{source:'hyatt',profile,action:'manual-attach',salt:randomBytes(32).toString('hex')};
  let host:HotelHost|undefined,proof:{salt:string;identityDigest:string}|undefined,notified=false;
  try{
   host=await (options.hostFactory??createHotelHost)(context.connection);await host.wait(signal);
   if(!host.checkHyatt)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
   proof=authenticated(await host.checkHyatt(request,signal,930000,()=>{
    if(!notified){notified=true;options.onHumanLogin?.('Saved Hyatt credentials are unavailable. Complete sign-in in the owned Chrome tab and keep it open until this command finishes; completion is detected automatically.');}
   }),request);
   if(binding&&(proof.salt!==binding.salt||proof.identityDigest!==binding.identityDigest))throw new HotelError('IDENTITY_MISMATCH');
  }finally{await host?.close();}
  assertContinuity(profile,context,binding,sessions,signal);
  if(binding)clearHyattRecoverySuppression(profile,binding,sessions);
  else establishHyattAccountBinding(profile,proof!,sessions);
  await options.afterAuthenticated?.(context,readHyattAccountBinding(profile,sessions).binding,signal);
 },sessions);
}

// Setup/check own the ladder; explicit attach remains a session-only operation.
// The native accessor takes these same locks, so its tier starts only after the
// session proof's host and both locks have closed.
export async function connectHyattAccount(profile:string,action:'attach'|'check'|'setup',options:HyattConnectOptions={}):Promise<void>{
 if(action==='attach')return connectHyattOnce(profile,action,options);
 validate('hyatt',profile);const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal,interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{
  let missing:MissingHyattSession;
  try{return await connectHyattOnce(profile,'setup',{...options,sessions,signal});}
  catch(error){const context=error instanceof HotelError&&!retrievalFailures.has(error)?missingSessions.get(error):undefined;if(!context)throw error;missing=context;}
  const continuity=()=>assertContinuity(profile,missing.context,missing.binding,sessions,signal);
  continuity();
  // An unresolved bootstrap has no binding yet, but its suppression scope still
  // forbids another credential read/enrollment or automatic password attempt.
  const identity=readHyattRecoveryIdentity(profile,sessions);
  if(hasHyattRecoverySuppression(profile,sessions)&&hyattRecoverySuppressed(profile,identity,sessions))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
  const credentials=options.credentials??(operation=>hotelCredentials(operation,'hyatt',profile));
  let status:AccessorResult;
  try{status=await credentials('status');}
  catch(error){
   if(!credentialStoreUnavailable(error))throw error;
   continuity();return await manualHyattAccount(profile,missing,{...options,sessions,signal});
  }
  continuity();
  if(status==='not-enrolled'){
   if(action==='check')return await manualHyattAccount(profile,missing,{...options,sessions,signal});
   if(await credentials('enroll')!=='enrolled')throw new HotelError('UNEXPECTED_RESPONSE');continuity();}
  else if(status!=='enrolled')throw new HotelError('UNEXPECTED_RESPONSE');
  // `missing` exists only after a positively signed-out preflight. Its absent
  // binding is the sole place that selects the explicit bootstrap mode.
  const account=missing.binding?'bound':'bootstrap';
  try{await (options.recover??(async(mode:'bound'|'bootstrap')=>{const {recoverHotel}=await import('./recovery.js');await recoverHotel('hyatt',profile,mode==='bootstrap'?{hyattAccount:'bootstrap'}:undefined);}))(account);}
  catch(error){
   if(!credentialStoreUnavailable(error))throw error;
   continuity();return await manualHyattAccount(profile,missing,{...options,sessions,signal});
  }
  // The trusted bootstrap worker publishes a first binding only after its own
  // independent identity proof. A previously bound account must stay exact.
  try{await connectHyattOnce(profile,'check',{...options,sessions,signal},missing);}
  catch(error){
   if(error instanceof HotelError&&!retrievalFailures.has(error)&&(missingSessions.has(error)||error.code==='IDENTITY_MISMATCH')){
    await retainHyattRecoverySuppression(profile,sessions);throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
   }
   throw error;
  }
 }catch(error){throw hotelBrowserError(error);}
 finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

export async function reauthorizeHyattRecovery(profile:string,sessions=new Sessions()):Promise<boolean>{
 return withHyattAccountLocks(profile,async()=>{const identity=readHyattRecoveryIdentity(profile,sessions);return clearHyattRecoverySuppression(profile,identity,sessions);},sessions);
}
export async function retainHyattRecoverySuppression(profile:string,sessions=new Sessions()):Promise<void>{
 await withHyattAccountLocks(profile,async()=>{
  const binding=readHyattRecoveryIdentity(profile,sessions);
  if(hasHyattRecoverySuppression(profile,sessions)){if(hyattRecoverySuppressed(profile,binding,sessions))return;throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
  suppressHyattRecovery(profile,binding,sessions);
 },sessions);
}


// Retrieval is part of the existing connector's successful locked branch.
// Failed retrieval/post-proof never authorizes another credential attempt.
export async function withVerifiedHyattAccount<T>(profile:string,work:(context:Readonly<HyattAccountLockContext>,signal:AbortSignal)=>Promise<T>,options:Omit<HyattConnectOptions,'afterAuthenticated'>={}):Promise<VerifiedAccountValue<T>>{
 const sessions=options.sessions??new Sessions();let completed:VerifiedAccountValue<T>|undefined;
 await connectHyattAccount(profile,'check',{...options,sessions,afterAuthenticated:async(context,binding,signal)=>{
  const stableContext=structuredClone(context),stableBinding=structuredClone(binding),provedBefore=new Date().toISOString();
  try{
   assertContinuity(profile,stableContext,stableBinding,sessions,signal);
   const value=await work(immutableAccountSnapshot(stableContext),signal);
   assertContinuity(profile,stableContext,stableBinding,sessions,signal);
   let host:HotelHost|undefined,verified:{salt:string;identityDigest:string}|undefined;
   try{
    host=await (options.hostFactory??createHotelHost)(stableContext.connection);await host.wait(signal);
    const request:HyattAccountRequest={source:'hyatt',profile,action:'check',expected:{salt:stableBinding.salt,identityDigest:stableBinding.identityDigest}};
     if(!host.checkHyatt)throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED');
     verified=authenticated(await host.checkHyatt(request,signal),request);
    if(verified.salt!==stableBinding.salt||verified.identityDigest!==stableBinding.identityDigest)throw new HotelError('IDENTITY_MISMATCH','hyatt-post-retrieval');
   }finally{await host?.close();}
   assertContinuity(profile,stableContext,stableBinding,sessions,signal);
   completed={value,provenance:{method:'same-source-identity-proof',source:'hyatt',profile,transport:{source:'hilton',profile:stableContext.route.transport.profile},bindingEstablishedAt:stableBinding.establishedAt,provedBefore,provedAfter:new Date().toISOString()}};
  }catch(error){const mapped=hotelBrowserError(error);retrievalFailures.add(mapped);throw mapped;}
 }});
 if(!completed)throw new HotelError('UNEXPECTED_RESPONSE');
 return completed;
}
