import path from 'node:path';
import {SearchCache,cachedSearch} from './cache.js';
import {coordinateRoutes,type AccountSource,type CoordinatorReason,type Route,type FixedRouteCandidate} from './provider-routes.js';
import {recoverRoutedCredentials} from './credential-accessor.js';
import {classifyRouteError,RouteSearchError} from './route-errors.js';
import {FlightError,type ErrorCode} from './errors.js';
import {diagnosticRouteAttempts,startDiagnosticLog} from './diagnostics.js';
import type {CaptureScope} from '../../browser-extension/src/capture-scope.js';
import type {FlightSearch,SearchResult} from './types.js';
import type {SearchOptions} from './filters.js';

export interface RoutedSearchAdapter {
 readonly route:Route;
 cacheProvenance(directory:string,profile:string):string|undefined;
 search(query:FlightSearch,capture?:CaptureScope,signal?:AbortSignal):Promise<SearchResult>;
}
export function routeFailure(reason:CoordinatorReason):FlightError {
 const codes:Partial<Record<CoordinatorReason,ErrorCode>>={
  'credential-access-denied':'KEYCHAIN_ACCESS_DENIED','credential-setup-required':'KEYCHAIN_SETUP_REQUIRED','session-required':'ACCOUNT_VERIFICATION_REQUIRED','identity-conflict':'IDENTITY_MISMATCH','trust-failure':'ACCOUNT_BINDING_INVALID',
  'busy':'PROFILE_BUSY','locked':'KEYCHAIN_LOCKED','cancelled':'LOGIN_CANCELLED','setup-missing':'EXTENSION_SETUP_REQUIRED',
  'browser-unavailable':'BROWSER_CONNECTION_REQUIRED','network-failure':'NETWORK_ERROR','provider-failure':'UNEXPECTED_RESPONSE',
  'credential-rejected':'CREDENTIAL_REJECTED','human-incomplete':'VERIFICATION_REQUIRED','recovery-unavailable':'KEYCHAIN_RECOVERY_UNAVAILABLE',
  'cache-provenance-changed':'ACCOUNT_BINDING_INVALID','password-replay-blocked':'RECOVERY_FAILED','credential-paths-exhausted':'RECOVERY_FAILED',
  'no-eligible-credential-path':'ACCOUNT_VERIFICATION_REQUIRED','login-timeout':'LOGIN_TIMEOUT',
 };
 return new FlightError(codes[reason]??'UNEXPECTED_RESPONSE');
}
const provenanceChanged=()=>new RouteSearchError('ACCOUNT_BINDING_INVALID',{kind:'failure',phase:'cache-guard',reason:'cache-provenance-changed',eligibility:'terminal',cleanup:'confirmed'});

// Fixed adapters never recover internally. The same query and capture scope are
// reconstructed in each browser; no browser-native selection crosses routes.
export async function routedSearch(source:AccountSource,directory:string,query:FlightSearch,options:SearchOptions,
 adapters:readonly RoutedSearchAdapter[],dependencies:{recover?:typeof recoverRoutedCredentials;record?:typeof diagnosticRouteAttempts}={}):Promise<SearchResult> {
 startDiagnosticLog({operation:'search',source,profile:query.profile});
 const controller=new AbortController(),cancel=()=>controller.abort();
 process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 const candidates:FixedRouteCandidate<SearchResult>[]=adapters.map(adapter=>{
  const provenance=()=>adapter.cacheProvenance(directory,query.profile);
  const cache=new SearchCache(path.join(directory,'.flight-cache',adapter.route),Date.now,provenance);
  return {route:adapter.route,searchSession:async({signal})=>{
   if(signal.aborted)return {kind:'failure',phase:'setup',reason:'cancelled',eligibility:'terminal',cleanup:'not-owned'};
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
    return {kind:'success',value,cleanup:'confirmed',provenance:'verified',cache:value.cache?.source??'live'};
   }catch(error){return classifyRouteError(error).failure;}
  },recover:context=>(dependencies.recover??recoverRoutedCredentials)(source,query.profile,{browser:adapter.route,humanPolicy:context.humanPolicy},{...context,allowEnrollment:false})};
 });
 try{
  const result=await coordinateRoutes(source,candidates,{signal:controller.signal});
  (dependencies.record??diagnosticRouteAttempts)(result.attempts);
  if(!result.ok){
   // Preserve a concrete failure when all session routes failed before recovery.
   const last=result.attempts.at(-1);
   throw routeFailure(result.reason==='no-eligible-credential-path'&&last?last.reason==='none'?'unknown-error':last.reason:result.reason);
  }
  return {...result.value,accessRoute:result.route};
 }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
}
