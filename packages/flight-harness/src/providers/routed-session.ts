import {profiles,type ProfileStore} from '../profile.js';
import {readAccountConnection,readAccountProofs,type AccountConnection} from '../browser-transport.js';
import {coordinateRoutes,routePolicy,type Route,type AccountSource,type FixedRouteCandidate} from '../provider-routes.js';
import {recoverRoutedCredentials} from '../credential-accessor.js';
import {createAccountHost} from '../../../credential-worker/src/extension-host.js';
import {validAccountCheck,type AccountSource as WireSource} from '../../../browser-extension/src/account-protocol.js';
import {accountRouteFailure,classifyRouteError} from '../route-errors.js';
import {routeFailure} from '../route-search.js';
import {FlightError,IdentityRequiredError,SignedOutError} from '../errors.js';
import {diagnosticRouteAttempts,startDiagnosticLog,diagnosticStep} from '../diagnostics.js';
import type {LoginOptions} from './airline-session.js';

// Library test seams only; no provider/runtime overrides are exposed by the CLI.
interface SessionDependencies {
 connection?:(directory:string,route:Route)=>AccountConnection;
 proofs?:typeof readAccountProofs;
 host?:typeof createAccountHost;
 recover?:typeof recoverRoutedCredentials;
 step?:typeof diagnosticStep;
 record?:typeof diagnosticRouteAttempts;
}
// Authentication and retrieval resolve the same immutable provider routes.
export function routedSession(source:AccountSource,store:Pick<ProfileStore,'require'|'withLock'>=profiles,dependencies:SessionDependencies={}) {
 const connectionFor=dependencies.connection??((directory,route)=>readAccountConnection(directory));
 const proofsFor=dependencies.proofs??readAccountProofs,hostFor=dependencies.host??createAccountHost;
 const step=dependencies.step??diagnosticStep,record=dependencies.record??diagnosticRouteAttempts;
 const provenance=(directory:string,profile:string,route:Route)=>proofsFor(directory,source,profile,connectionFor(directory,route)).cacheProvenance;
 const cacheProvenance=(directory:string,profile:string):string|undefined=>{
  let last:unknown,available=false;
  for(const route of routePolicy[source]){
   try{const value=provenance(directory,profile,route);available=true;if(value)return value;}
   catch(error){const failure=classifyRouteError(error);if(failure.failure.eligibility==='terminal')throw failure;last=failure;}
  }
  if(last&&!available)throw last;
 };
 const run=async(profile:string,recover:boolean,options:LoginOptions={})=>{
  const directory=store.require(source,profile);
  startDiagnosticLog({operation:recover?'login':'check',source,profile});
  const controller=new AbortController(),cancel=()=>controller.abort();
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  const onReady=options.onVerificationReady??options.onManualLoginReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
  // Set when the extension's read found Alaska signed out, or showing its Sign in
  // control: the Alaska check has always classified a visible Sign in control as
  // signed out. No other status and no other source sets it.
  let alaskaSignedOut=false;
  const operation=async(route:Route,signal:AbortSignal,manual:boolean,progress:{commandStarted:boolean;manualDispatched:boolean})=>{
   await store.withLock(source,profile,async()=>{
     if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');
     const connection=connectionFor(directory,route),proofs=proofsFor(directory,source,profile,connection);
     // A deliberate sign-in needs an identity to hold the person to. For Alaska the
     // binding its managed browser left is that identity until Chrome has its own;
     // the sign-in is checked against it and no binding is written here.
     if(!proofs.expected||manual&&!proofs.binding&&source!=='alaska')throw new IdentityRequiredError();
     const before=proofs.cacheProvenance;
     let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
     try{
      host=await hostFor(connection,{routed:true});
      await host.wait(signal);
      const check=async()=>{
       progress.commandStarted=true;
       const result=await host!.run({action:'check',source:source as WireSource,profile,expected:proofs.expected!,...(proofs.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{})},signal);
       if(!validAccountCheck(result))throw new FlightError('UNEXPECTED_RESPONSE');
       return result;
      };
      const initial=await check();
      if(initial.status!=='authenticated'){
       if(source==='alaska'&&(initial.status==='signed-out'||initial.status==='login-required'))alaskaSignedOut=true;
       const failure=accountRouteFailure(initial,false,source);
       // A known signed-out/wrong account can enter deliberate manual login.
       // A trusted proof conflict or unknown page failure cannot authorize it.
       if(!manual||failure.failure.eligibility!=='credentials')throw failure;
      }
      if(manual){
       if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');
       progress.manualDispatched=true;let prompted=false;
       const result=await host.run({action:'manual',source:source as WireSource,profile,expected:proofs.expected},signal,undefined,()=>{prompted=true;step('manual-browser-ready');onReady();});
       if(!validAccountCheck(result))throw new FlightError('UNEXPECTED_RESPONSE');
       if(result.status!=='authenticated')throw accountRouteFailure(result,prompted,source);
       const final=await check();
       if(final.status!=='authenticated')throw accountRouteFailure(final,false,source);
      }
      if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');
      if(!before||provenance(directory,profile,route)!==before)throw new FlightError('ACCOUNT_BINDING_INVALID');
      step('account-verified');
     }finally{await host?.close();}
   });
  };
  const candidates:FixedRouteCandidate<void>[]=routePolicy[source].map(route=>({route,searchSession:async({signal})=>{
   const progress={commandStarted:false,manualDispatched:false};
   try{
    await operation(route,signal,false,progress);
    return {kind:'success',value:undefined,cleanup:'confirmed',provenance:'verified',cache:'live'};
   }catch(error){return classifyRouteError(error,progress.commandStarted).failure;}
  },...(recover?{recover:(context:{signal:AbortSignal;humanPolicy:'allow'|'after-password'})=>(dependencies.recover??recoverRoutedCredentials)(source,profile,{browser:route,humanPolicy:context.humanPolicy},{...context,onVerificationReady:onReady,onRecoveryEvidence:options.onRecoveryEvidence,allowEnrollment:options.allowEnrollment??false})}:{})}));
  try{
   if(options.interactive){
    // Human interaction never enters the unattended session-search coordinator.
    // Only positively unavailable setup may move to another route, and nothing
    // may do so after manual dispatch (even if readiness/reply was lost).
    let last:ReturnType<typeof classifyRouteError>|undefined;
    for(const route of routePolicy[source]){
     const progress={commandStarted:false,manualDispatched:false};
     try{await operation(route,controller.signal,true,progress);step('manual-login-confirmed');return;}
     catch(error){
      last=classifyRouteError(error,progress.commandStarted);
      const failure=last.failure;
      if(controller.signal.aborted)throw new FlightError('LOGIN_CANCELLED');
      if(progress.manualDispatched||failure.eligibility!=='next-route'||failure.cleanup==='unknown'||!['browser-unavailable','setup-missing'].includes(failure.reason))throw routeFailure(failure.reason);
     }
    }
    throw routeFailure(last?.failure.reason??'unknown-error');
   }
   const result=await coordinateRoutes(source,candidates,{signal:controller.signal});record(result.attempts);
   // A read-only Alaska check that found the account signed out reports it as the
   // Alaska check always has: a signed-out page, not a missing verification. It is
   // decided here, after the coordinator, because the coordinator rebuilds the final
   // error from the attempt's reason and would report every session-required alike.
   // The recorded attempt, and what login, setup and search do with it, are unchanged.
   // Only that exact outcome qualifies: the coordinator stopped because the one read
   // needed a session nobody may restore here, its cleanup was confirmed, and nothing
   // was cancelled. A cancellation, a failed cleanup or any other stop keeps its code.
   const read=result.attempts.at(-1);
   if(!recover&&alaskaSignedOut&&!result.ok&&!controller.signal.aborted&&result.reason==='no-eligible-credential-path'&&result.attempts.length===1&&
    read?.operation==='session-search'&&read.reason==='session-required'&&read.eligibility==='credentials'&&read.cleanup==='confirmed'){
    step('session-signed-out');throw new SignedOutError(true);
   }
   if(!result.ok){const last=result.attempts.at(-1);throw routeFailure(result.reason==='no-eligible-credential-path'&&last&&last.reason!=='none'?last.reason:result.reason);}
   if(!result.attempts.some(a=>a.operation==='recovery'))step('saved-session-reused');
  }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
 };
 return {cacheProvenance,checkAuthentication:(profile:string)=>run(profile,false),login:(profile:string,options?:LoginOptions)=>run(profile,true,options)};
}
