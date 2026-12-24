import {profiles,type ProfileStore} from '../profile.js';
import {readAccountConnection,readAccountProofs,type AccountConnection} from '../browser-transport.js';
import {coordinateRoutes,routePolicy,type Route,type AccountSource,type FixedRouteCandidate} from '../provider-routes.js';
import {createAccountHost,createScopedAccountHost} from '../../../credential-worker/src/extension-host.js';
import {validAccountCheck,type AccountSource as WireSource} from '../../../flight-transport/src/account-protocol.js';
import {accountRouteFailure,classifyRouteError} from '../route-errors.js';
import {routeFailure,recoveredCause} from '../route-search.js';
import {FlightError,IdentityRequiredError,SignedOutError,type ErrorCode} from '../errors.js';
import {diagnosticRouteAttempts,startDiagnosticLog,diagnosticStep} from '../diagnostics.js';
import {flightTrace,closedLabel} from '../flight-trace.js';

// Library test seams only; no provider/runtime overrides are exposed by the CLI.
interface SessionDependencies {
 connection?:(directory:string,route:Route)=>AccountConnection;
 proofs?:typeof readAccountProofs;
 host?:typeof createAccountHost;
 step?:typeof diagnosticStep;
 record?:typeof diagnosticRouteAttempts;
}
// The read-only account check (`auth check`) resolves the same immutable provider routes as
// search. The check signs nothing in and reads no credential.
export function routedSession(source:AccountSource,store:Pick<ProfileStore,'require'|'withLock'>=profiles,dependencies:SessionDependencies={}) {
 const connectionFor=dependencies.connection??((directory,route)=>readAccountConnection(directory));
 const proofsFor=dependencies.proofs??readAccountProofs,hostFor=dependencies.host??createAccountHost;
 const step=dependencies.step??diagnosticStep,record=dependencies.record??diagnosticRouteAttempts;
 const provenance=(directory:string,profile:string,route:Route)=>proofsFor(directory,source,profile,connectionFor(directory,route)).cacheProvenance;
 const checkAuthentication=async(profile:string)=>{
  const directory=store.require(source,profile);
  startDiagnosticLog({operation:'check',source,profile});
  const controller=new AbortController(),cancel=()=>controller.abort();
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  // Only a confirmed Alaska signed-out check sets this status; a static Sign in
  // entry without a session proof remains unconfirmed.
  let alaskaSignedOut=false;
  const operation=async(route:Route,signal:AbortSignal,progress:{commandStarted:boolean})=>{
   await store.withLock(source,profile,async()=>{
     if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');
     const connection=connectionFor(directory,route),proofs=proofsFor(directory,source,profile,connection);
     // The check needs an identity to hold the account to. For Alaska the binding its
     // managed browser left is that identity until Chrome has its own; no binding is written here.
     if(!proofs.expected)throw new IdentityRequiredError();
     const before=proofs.cacheProvenance;
     let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
     try{
      host=await createScopedAccountHost(connection,{routed:true},hostFor);
      await host.wait(signal);
      progress.commandStarted=true;
      const result=await host.run({action:'check',source:source as WireSource,profile,expected:proofs.expected,...(proofs.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{})},signal);
      if(!validAccountCheck(result))throw new FlightError('UNEXPECTED_RESPONSE');
      if(result.status!=='authenticated'){
       if(source==='alaska'&&result.status==='signed-out')alaskaSignedOut=true;
       throw accountRouteFailure(result,false,source);
      }
      if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');
      if(!before||provenance(directory,profile,route)!==before)throw new FlightError('ACCOUNT_BINDING_INVALID');
      step('account-verified');
     }finally{await host?.close();}
   });
  };
  // The classified code of the latest failed session check; `routeFailure` publishes it only
  // for a provider failure whose cause is an unobserved source contract.
  let cause:ErrorCode|undefined;
  const candidates:FixedRouteCandidate<void>[]=routePolicy[source].map(route=>({route,searchSession:async({signal})=>{
   cause=undefined;
   const progress={commandStarted:false};
   try{
    await operation(route,signal,progress);
    return {kind:'success',value:undefined,cleanup:'confirmed',provenance:'verified',cache:'live'};
   }catch(error){const routed=classifyRouteError(error,progress.commandStarted);cause=routed.code;return routed.failure;}
  }}));
  try{
   const result=await coordinateRoutes(source,candidates,{signal:controller.signal});record(result.attempts);
   // The coordinator's decision, with the last attempt's own reason and phase.
   const final=result.attempts.at(-1);
   flightTrace('sign-in','route','point',{outcome:result.ok?'completed':'failed',...(result.ok?{}:{error:closedLabel(result.reason)}),
    ...(final?{cause:`${closedLabel(final.operation)}.${closedLabel(final.phase)}.${closedLabel(final.reason)}`}:{}),counts:{attempts:result.attempts.length}});
   // A read-only Alaska check that found the account signed out reports it as the
   // Alaska check always has: a signed-out page, not a missing verification. It is
   // decided here, after the coordinator, because the coordinator rebuilds the final
   // error from the attempt's reason and would report every session-required alike.
   // Only that exact outcome qualifies: the coordinator stopped because the one read
   // needed a session nobody may restore here, its cleanup was confirmed, and nothing
   // was cancelled. A cancellation, a failed cleanup or any other stop keeps its code.
   const read=result.attempts.at(-1);
   if(alaskaSignedOut&&!result.ok&&!controller.signal.aborted&&result.reason==='no-eligible-credential-path'&&result.attempts.length===1&&
    read?.operation==='session-search'&&read.reason==='session-required'&&read.eligibility==='credentials'&&read.cleanup==='confirmed'){
    step('session-signed-out');throw new SignedOutError(true);
   }
   if(!result.ok){
    const last=result.attempts.at(-1),reason=result.reason==='no-eligible-credential-path'&&last&&last.reason!=='none'?last.reason:result.reason;
    // The check's own cause only when the coordinator stopped on that failed check.
    const checked=last?.operation!=='recovery'&&last?.outcome==='failure'&&last.reason===reason?cause:recoveredCause(last);
    throw routeFailure(reason,checked);
   }
   step('saved-session-reused');
  }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
 };
 return {checkAuthentication};
}
