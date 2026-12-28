import {SearchCache,cachedSearch} from './cache.js';
import {coordinateRoutes,type AccountSource,type CoordinatorReason,type Route,type FixedRouteCandidate,type SearchFailure,type Reason,type Attempt,type HumanPolicy} from './provider-routes.js';
import {classifyRouteError,recoveryRefusals,RouteSearchError} from './route-errors.js';
import {installationRecovery,type InstallationRecovery} from './lane-selection.js';
import {FlightError,IdentityRequiredError,ManualSignInRequiredError,PageRefusalError,type ErrorCode,type PageRefusalDetail} from './errors.js';
import {diagnosticRouteAttempts,startDiagnosticLog} from './diagnostics.js';
import type {CaptureScope} from './capture-scope.js';
import {labelled,type FlightOption,type FlightSearch,type SearchResult} from './types.js';
import {noProfile,sessionLost,sessionLostToOther,signedIn,signInFailed,savedLoginRefused,visitorRequested,type PricingSession,type SignInCause} from './pricing.js';
import {signedOutDir} from './config.js';
import {savedLoginHold} from './account/saved-login.js';
import path from 'node:path';
import type {SearchOptions} from './filters.js';
import {flightCacheDirectory,flightInstallation} from './installation.js';
import {flightTrace,closedLabel,errorSlug,elapsed} from './flight-trace.js';

/** `signedOut`: the search reads the site as a visitor would: no account proof, no account check
 * before or after, no sign-in and never a sign-out (signed-out spec). */
export interface SearchMode {signedOut:true}
export interface RoutedSearchAdapter {
 readonly route:Route;
 cacheProvenance(directory:string,profile:string):string|undefined;
 search(query:FlightSearch,capture?:CaptureScope,signal?:AbortSignal,mode?:SearchMode):Promise<SearchResult>;
}
/** The coordinator's stop as a sign-in that ended on the person's side (signed-out spec): the search
 * then goes on signed out with this cause. Undefined: the stop stays an error (a block page, a network
 * failure, a site that does not answer, the caller's cancellation, setup of the browser itself). */
export function signInFailureCause(reason:Reason|CoordinatorReason,last:Attempt|undefined):SignInCause|undefined {
 switch(reason){
  case 'sign-in-closed':return 'tab_closed';
  case 'login-timeout':case 'human-incomplete':return 'timed_out';
  case 'credential-rejected':return 'not_accepted';
  case 'credential-setup-required':case 'no-eligible-credential-path':case 'recovery-unavailable':return 'not_set_up';
  // Without a recovery, or lost again after one (`signedOutLabel` tells them apart): an unknown state.
  case 'session-required':return 'unknown';
  case 'identity-conflict':return 'other_account';
  // Every path was tried: the last one's own end decides (a network failure stays an error).
  case 'credential-paths-exhausted':return last&&last.reason!=='none'&&last.reason!=='session-required'?signInFailureCause(last.reason,last):'unknown';
  // A saved login this Mac cannot use (Keychain access refused or locked) or a binding the recovery
  // found invalid: the account's setup here, not the site.
  case 'credential-access-denied':case 'locked':return 'not_set_up';
  case 'trust-failure':return last?.operation==='recovery'?'not_set_up':undefined;
  case 'sign-in-required':case 'password-replay-blocked':case 'invalid-evidence':return 'unknown';
  // A recovery that ended on an unrecognized state; its block page (`cause`) stays an error.
  case 'provider-failure':case 'unknown-error':return last?.operation==='recovery'&&!last.cause?'unknown':undefined;
  default:return undefined;
 }
}
/** What the coordinator's stop was about. After a sign-in that worked, a stop that only says no further
 * sign-in may be tried stands for the failure of the search that followed it. */
export const stoppedOn=(reason:Reason|CoordinatorReason,last:Attempt|undefined):Reason|CoordinatorReason=>
 last?.operation==='recovered-search'&&last.reason!=='none'&&(reason==='password-replay-blocked'||reason==='credential-paths-exhausted')?last.reason:reason;
/** The label under which the search goes on signed out after the coordinator's stop, or undefined for a stop
 * that stays an error. When the last attempt is the search that follows a sign-in that worked, that sign-in
 * is never called failed (live 2026-12-27: its results could not be read, and the person was told the
 * sign-in had not completed): what is left is an account that is no longer confirmed. `otherAccount`: that
 * search ended because the site showed a different account (`RouteSearchError`). */
export function signedOutLabel(reason:Reason|CoordinatorReason,last:Attempt|undefined,otherAccount=false):PricingSession|undefined {
 const cause=signInFailureCause(reason,last);
 if(!cause)return undefined;
 if(last?.operation!=='recovered-search')return signInFailed(cause,cause==='other_account');
 return reason==='invalid-evidence'?undefined:cause==='other_account'||otherAccount?sessionLostToOther:sessionLost;
}
const traceLabel=(session:PricingSession)=>[session.reason,...(session.cause?[session.cause]:[])].join('.').replace(/_/g,'-');
/** A points request read signed out: a fare without points is never returned in its place. */
export function withoutCashForPoints(result:SearchResult):SearchResult {
 // No options at all: the result already says what the site showed (or that it showed nothing).
 if(!result.query.points||!result.outbound.length&&!result.inbound?.length)return result;
 let removed=0;
 const keep=(options:FlightOption[])=>options.map(o=>{const fares=o.fares.filter(f=>!f.available||f.points!==undefined);removed+=o.fares.length-fares.length;return {...o,fares};}).filter(o=>o.fares.length);
 const outbound=keep(result.outbound),inbound=result.inbound&&keep(result.inbound);
 const offered=[...outbound,...(inbound??[])].some(o=>o.fares.some(f=>f.available&&f.points!==undefined));
 if(!removed&&offered)return result;
 // Said only of results that were read (main's wording rule): what they showed, never more.
 return {...result,outbound,...(inbound?{inbound}:{}),warnings:[...result.warnings,offered?'Some fares in the results read without a confirmed sign-in had only cash prices; they are left out of this points search.':'The results read without a confirmed sign-in showed no points prices; cash prices are not given in their place.']};
}
/** The public code for the coordinator's stop. `cause`: the classified code of the failure it
 * stopped on, when known. A provider failure whose cause is an unobserved source contract
 * publishes SOURCE_CONTRACT_UNOBSERVED, as the account check classified it, and so do credential
 * paths exhausted by a recovery that ended so (see `recoveredCause`); every other provider
 * failure and exhausted path keeps its code. */
export function routeFailure(reason:CoordinatorReason,cause?:ErrorCode):FlightError {
 // A human-only recovery this installation cannot run (lane-selection.ts): manual sign-in wording.
 if(reason==='sign-in-required')return new ManualSignInRequiredError();
 // A missing binding (classifyRouteError): the typed error, whose report names the first setup.
 if(reason==='credential-setup-required'&&cause==='ACCOUNT_VERIFICATION_REQUIRED')return new IdentityRequiredError();
 if((reason==='provider-failure'||reason==='credential-paths-exhausted')&&(cause==='SOURCE_CONTRACT_UNOBSERVED'||cause==='ACCESS_CHALLENGE'))return new FlightError(cause);
 const codes:Partial<Record<CoordinatorReason,ErrorCode>>={
  'credential-access-denied':'KEYCHAIN_ACCESS_DENIED','credential-setup-required':'KEYCHAIN_SETUP_REQUIRED','session-required':'ACCOUNT_VERIFICATION_REQUIRED','identity-conflict':'IDENTITY_MISMATCH','trust-failure':'ACCOUNT_BINDING_INVALID',
  'busy':'PROFILE_BUSY','locked':'KEYCHAIN_LOCKED','cancelled':'LOGIN_CANCELLED','sign-in-closed':'LOGIN_CANCELLED','setup-missing':'EXTENSION_SETUP_REQUIRED',
  'browser-unavailable':'BROWSER_CONNECTION_REQUIRED','network-failure':'NETWORK_ERROR','provider-failure':'UNEXPECTED_RESPONSE',
  'credential-rejected':'CREDENTIAL_REJECTED','human-incomplete':'VERIFICATION_REQUIRED','recovery-unavailable':'KEYCHAIN_RECOVERY_UNAVAILABLE',
  'cache-provenance-changed':'ACCOUNT_BINDING_INVALID','password-replay-blocked':'RECOVERY_FAILED','credential-paths-exhausted':'RECOVERY_FAILED',
  'no-eligible-credential-path':'ACCOUNT_VERIFICATION_REQUIRED','login-timeout':'LOGIN_TIMEOUT',
 };
 return new FlightError(codes[reason]??'UNEXPECTED_RESPONSE');
}
/** SOURCE_CONTRACT_UNOBSERVED (ACCESS_CHALLENGE) when the coordinator's last attempt is a recovery that ended on an
 * unobserved source contract (a site block page, r35). */
export const recoveredCause=(last:Attempt|undefined):ErrorCode|undefined=>
 last?.operation!=='recovery'||last.outcome!=='failure'||last.reason!=='provider-failure'?undefined:
 last.cause==='contract-unobserved'?'SOURCE_CONTRACT_UNOBSERVED':last.cause==='access-blocked'?'ACCESS_CHALLENGE':undefined;
// Reasons whose public code stays the route's own: cancellation and trust failures.
const routeCoded=new Set<Reason|CoordinatorReason>(['cancelled','trust-failure','identity-conflict','cache-provenance-changed']);
/** The adapter's validated code when the coordinator stopped on that session-search failure: the
 * last attempt is that search, failed with the same reason, phase, eligibility and cleanup. A
 * recovery stop, a later attempt, cancellation and trust failures keep `routeFailure`. */
function selectedCode(reason:Reason|CoordinatorReason,last:Attempt|undefined,latest:{failure:SearchFailure;code:ErrorCode;detail?:PageRefusalDetail}|undefined):FlightError|undefined {
 if(!last||!latest||routeCoded.has(reason)||latest.code==='UNEXPECTED_RESPONSE')return undefined;
 if(last.operation==='recovery'||last.outcome!=='failure')return undefined;
 const f=latest.failure;
 if(last.reason!==reason||f.reason!==reason||f.phase!==last.phase||f.eligibility!==last.eligibility||f.cleanup!==last.cleanup)return undefined;
 return reason==='credential-setup-required'?routeFailure(reason,latest.code):latest.detail?new PageRefusalError(latest.detail):new FlightError(latest.code);
}
/** A signed-out run's failure for the caller: its own code, a page refusal's detail (a route error
 * carries one that only `PageRefusalError` reports), and the sign-in that ended before it. */
export function signedOutFailure(error:unknown,session:PricingSession):FlightError {
 const routed=error instanceof FlightError&&!(error instanceof RouteSearchError)?undefined:classifyRouteError(error);
 const failure=routed?.detail?new PageRefusalError(routed.detail):error instanceof FlightError?error:new FlightError(routed!.code);
 failure.pricingSession=session;return failure;
}
const provenanceChanged=()=>new RouteSearchError('ACCOUNT_BINDING_INVALID',{kind:'failure',phase:'cache-guard',reason:'cache-provenance-changed',eligibility:'terminal',cleanup:'confirmed'});

// Fixed adapters never recover internally. The same query and capture scope are
// reconstructed in each browser; no browser-native selection crosses routes.
export interface RoutedSearchDependencies {
 recover?:InstallationRecovery;record?:typeof diagnosticRouteAttempts;
 /** Where signed-out captures are kept, per source (default `signedOutDir`). */
 signedOutRoot?:string;
 /** The call's admission already ended the sign-in on the person's side (cli.ts): straight to signed out. */
 signInFailure?:SignInCause;
 /** With no profile: the caller asked for a visitor's prices, rather than having no saved profile. */
 visitorRequested?:boolean;
 /** Whether this call can read signed out: only a joint installation's flight lanes can (the legacy
  * port flows refuse a request without a proof). Default: the call's installation scope. */
 signedOutSupported?:boolean;
}
/** The search for `query`: with no profile straight away signed out; with one, the saved session,
 * then its one saved login, then the person (principle 1). Only a proven sign-in for that profile is
 * labelled signed in; a sign-in that ends on the person's side is one more run, signed out. */
export async function routedSearch(source:AccountSource,directory:string|undefined,query:FlightSearch,options:SearchOptions,
 adapters:readonly RoutedSearchAdapter[],dependencies:RoutedSearchDependencies={}):Promise<SearchResult> {
 startDiagnosticLog({operation:'search',source,profile:query.profile});
 const signedOutSupported=dependencies.signedOutSupported??flightInstallation()?.kind==='joint';
 const controller=new AbortController(),cancel=()=>controller.abort();
 process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 // One run as a visitor would see the site: its own cache, outside every profile directory.
 const signedOutSearch=async(session:PricingSession):Promise<SearchResult>=>{
  const adapter=adapters[0];
  if(!adapter)throw new FlightError('UNEXPECTED_RESPONSE');
  const started=performance.now();flightTrace('search','signed-out-search','start',{cause:traceLabel(session)});
  const cache=new SearchCache(flightCacheDirectory(path.join(dependencies.signedOutRoot??signedOutDir,source),adapter.route),Date.now,()=>'signed-out','signed_out');
  try{
   if(controller.signal.aborted)throw new FlightError('LOGIN_CANCELLED');
   const value=await cachedSearch(query,options,cache,(q,capture)=>adapter.search(q,capture,controller.signal,{signedOut:true}));
   flightTrace('search','signed-out-search','end',{outcome:'completed',cause:value.cache?.source??'live',dur:elapsed(started)});
   return labelled({...withoutCashForPoints(value),accessRoute:adapter.route},session);
  }catch(error){
   flightTrace('search','signed-out-search','end',{outcome:'failed',cause:errorSlug(error),dur:elapsed(started)});
   throw signedOutFailure(error,session);
  }
 };
 if(!query.profile||directory===undefined||dependencies.signInFailure){
  if(!signedOutSupported)throw new FlightError('EXTENSION_SETUP_REQUIRED');
  try{return await signedOutSearch(dependencies.signInFailure?signInFailed(dependencies.signInFailure,dependencies.signInFailure==='other_account'):dependencies.visitorRequested?visitorRequested:noProfile);}
  finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
 }
 const profileDirectory=directory;
 // The latest session search's classified failure with its validated code (for example the
 // adapter's SITE_CHANGED). The reason routes; the code is returned only if the coordinator
 // stops on exactly this failure (see `selectedCode`).
 let latest:{failure:SearchFailure;code:ErrorCode;detail?:PageRefusalDetail;otherAccount:boolean}|undefined;
 // The installation's recovery path, by the shared lane-selection rule (lane-selection.ts). A typed
 // refusal is terminal setup, never a reason to try another recovery route, and keeps its own code.
 const recover=dependencies.recover??installationRecovery(source);
 const refusals=recoveryRefusals((context:{signal:AbortSignal;humanPolicy:HumanPolicy;route:Route})=>
  recover(source,query.profile,{browser:context.route,humanPolicy:context.humanPolicy},{signal:context.signal,allowEnrollment:false}));
 const candidates:FixedRouteCandidate<SearchResult>[]=adapters.map(adapter=>{
  const provenance=()=>adapter.cacheProvenance(profileDirectory,query.profile);
  const cache=new SearchCache(flightCacheDirectory(profileDirectory,adapter.route),Date.now,provenance);
  return {route:adapter.route,searchSession:async({signal})=>{
   latest=undefined;
   const started=performance.now();flightTrace('search','session-search','start');
   if(signal.aborted){
    flightTrace('search','session-search','end',{outcome:'cancelled',error:'cancelled'});
    return {kind:'failure',phase:'setup',reason:'cancelled',eligibility:'terminal',cleanup:'not-owned'};
   }
   try{
    const before=provenance();
    const value=await cachedSearch(query,options,cache,async(q,capture)=>{
     const result=await adapter.search(q,capture,signal);
     const after=provenance();
     if(!before||after!==before)throw provenanceChanged();
     cache.expectedWriteProvenance=after;
     return result;
    });
    if(!before||provenance()!==before)throw provenanceChanged();
    const result={kind:'success',value,cleanup:'confirmed',provenance:'verified',cache:value.cache?.source??'live'} as const;
    flightTrace('search','session-search','end',{outcome:'completed',cause:result.cache,dur:elapsed(started)});
    return result;
   }catch(error){
    const routed=classifyRouteError(error),failure=routed.failure;
    latest={failure,code:routed.code,otherAccount:routed.otherAccount,...(routed.detail?{detail:routed.detail}:{})};
    let reason:unknown;
    try{const field=Object.getOwnPropertyDescriptor(failure,'reason');if(field&&'value' in field)reason=field.value;}catch{/* Observation cannot replace the route outcome. */}
    // Why the session search ended: its route reason, and the phase and code it was classified from.
    flightTrace('search','session-search','end',{outcome:reason==='cancelled'?'cancelled':reason==='login-timeout'?'timeout':'failed',error:closedLabel(reason),cause:`${closedLabel(failure.phase)}.${errorSlug(error)}`,dur:elapsed(started)});
    return failure;
   }
  },recover:context=>refusals.recover({...context,route:adapter.route})};
 });
 try{
  const result=await coordinateRoutes(source,candidates,{signal:controller.signal});
  (dependencies.record??diagnosticRouteAttempts)(result.attempts);
  if(!result.ok){
   // Preserve a concrete failure when all session routes failed before recovery.
   const last=result.attempts.at(-1);
   const reason=result.reason==='no-eligible-credential-path'&&last?last.reason==='none'?'unknown-error':last.reason:stoppedOn(result.reason,last);
   flightTrace('search','route','point',{outcome:'failed',error:closedLabel(reason),...(last?{cause:`${last.operation}.${last.phase}.${last.reason}`}:{}),counts:{attempts:result.attempts.length}});
   // The sign-in ended on the person's side: one more run, signed out, never an error.
   const label=controller.signal.aborted||!signedOutSupported?undefined:signedOutLabel(reason,last,latest?.otherAccount);
   // However the person's turn ended, the reason they were asked is the refused saved login.
   if(label)return await signedOutSearch(label.cause!=='other_account'&&label.cause!=='not_set_up'&&savedLoginHold(profileDirectory)==='rejected'?
    savedLoginRefused(label.reason==='session_lost'?label:signInFailed('not_accepted'),source,query.profile):label);
   throw selectedCode(reason,last,latest)??refusals.code(reason,last)??routeFailure(reason,recoveredCause(last));
  }
  // The coordinator's success is the session search's own proof: the profile's account, checked.
  // Also said when the person signed in: without it they are asked every time and never learn why.
  return labelled({...result.value,accessRoute:result.route},savedLoginHold(profileDirectory)==='rejected'?savedLoginRefused(signedIn,source,query.profile):signedIn);
 }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
}
