import {readAccountConnection,readAccountBinding} from '../browser-transport.js';
import {traceHostRequest,traceParsed} from '../flight-trace.js';
import {accountRouteFailure,classifyRouteError,pageSearchError} from '../route-errors.js';
import {validCaptureScope,serializeCaptureScope,effectiveCaptureScope,type CaptureScope} from '../capture-scope.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError,PageRefusalError,pageRefusalDetail,type ErrorCode,type PageRefusalDetail} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {createAccountHost,createScopedAccountHost} from '../../../credential-worker/src/extension-host.js';
import {diagnosticDeltaInjection,startDiagnosticLog,diagnosticDeltaLayout,diagnosticDeltaTimings,diagnosticStep,diagnosticDeltaQuery,diagnosticDeltaCurrency,diagnosticDeltaFarePanel,diagnosticDeltaList} from '../diagnostics.js';
import {deltaDomQuery,normalizeDeltaDomCapture} from './delta-normalize.js';
import {noResults,searchScope,visitorProfile} from './signed-out.js';
import type {FlightSearch,SearchResult} from '../types.js';
// The search form, or the search page under it, was not recognised (live so-int1 ended as the catch-all):
// SITE_CHANGED, as United's unrecognised pages are. A form that did not load in time keeps its own code.
export const deltaFormUnrecognized=(reason:string):boolean=>reason.startsWith('form-')||reason==='execution-form-page-unrecognized'||reason==='execution-open-search-page-unrecognized';
// Failures with a meaning of their own. A page that showed Delta's service error, or did not settle, has no results to read.
const named:Readonly<Record<string,ErrorCode>>={'selection-unavailable':'SELECTION_UNAVAILABLE','results-not-loaded':'RESULTS_NOT_LOADED','provider-error':'RESULTS_NOT_LOADED','timed-out':'SEARCH_TIMEOUT',
 'fare-panel-skeleton':'FARE_DATA_UNAVAILABLE','browser-required':'BROWSER_CONNECTION_REQUIRED',cancelled:'LOGIN_CANCELLED','network-error':'NETWORK_ERROR'};
/** A failed search's public code. Every other rule that refused the page means its results could not be
 * read, and says so: a live one (2026-12-24, `fare-price-disclaimer`) reached the person as an unknown error. */
export function deltaSearchFailure(reason:string):{code:ErrorCode;detail?:PageRefusalDetail} {
 const code=Object.hasOwn(named,reason)?named[reason]!:/^execution-.*-(?:ready|flow)-timeout/.test(reason)?'RESULTS_NOT_LOADED':undefined;
 if(code)return {code};
 if(deltaFormUnrecognized(reason))return {code:'SITE_CHANGED'};
 return {code:'SITE_CHANGED',detail:pageRefusalDetail(reason)??'RESULTS_UNREADABLE'};
}
export async function searchDeltaDom(query:FlightSearch,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;host?:typeof createAccountHost;signal?:AbortSignal;signedOut?:true}={},capture?:CaptureScope):Promise<SearchResult> {
 const criteria=deltaDomQuery(query);
 startDiagnosticLog({operation:'search',source:'delta',profile:query.profile});
 if(capture!==undefined&&!validCaptureScope(capture))throw new FlightError('INVALID_INPUT');
 const scope=effectiveCaptureScope(capture,!!query.outboundFlight);
 let commandStarted=false;
 try{return await searchScope(store,'delta',query.profile,dependencies.signedOut,async directory=>{
  if(dependencies.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  const connection=(dependencies.connection??(()=>readAccountConnection(directory)))();
  // Signed out (route-search.ts): no binding is read and the page is never checked for an account.
  const binding=dependencies.signedOut?undefined:readAccountBinding(directory,'delta',query.profile,connection);
  if(!binding&&!dependencies.signedOut)throw new IdentityRequiredError();
  const controller=new AbortController(),cancel=()=>controller.abort();
  dependencies.signal?.addEventListener('abort',cancel,{once:true});if(dependencies.signal?.aborted)controller.abort();
  let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
  try{
   host=await createScopedAccountHost(connection,{routed:true},dependencies.host);await host.wait(controller.signal);
   commandStarted=true;
   const result=await traceHostRequest(()=>host!.run({action:'delta-dom-search',source:'delta',profile:query.profile||visitorProfile,expected:binding?{salt:binding.salt,identityDigest:binding.identityDigest}:null,query:criteria,...(scope?{captureFilters:scope}:{})},controller.signal,150000));
   diagnosticDeltaTimings(result.timings);
   if(result.status==='account-required')throw accountRouteFailure(result.account);
   if(result.status==='search-error'){
    diagnosticDeltaInjection(result.injection);
    diagnosticDeltaLayout(result.layout);diagnosticDeltaQuery(result.query);diagnosticDeltaList(result.list);diagnosticDeltaCurrency(result.currency);diagnosticDeltaFarePanel(result.farePanel);
    diagnosticStep(`delta-dom-search-${result.reason}`);
    if(result.reason==='no-results')return noResults(query,scope);
    const {code,detail}=deltaSearchFailure(result.reason);
    throw pageSearchError(code,result.reason,detail);
   }
   if(serializeCaptureScope(result.data.captureFilters)!==serializeCaptureScope(scope))throw new PageRefusalError('RESULTS_UNREADABLE');
   const data=result.data,normalized=traceParsed(()=>normalizeDeltaDomCapture(data,query));
   // A signed-out read whose one page sample showed an account signed in (visitor-sample.ts).
   diagnosticStep('delta-dom-search-captured');return result.siteShowsSignedIn?{...normalized,siteShowsSignedIn:true}:normalized;
  }finally{try{await host?.close();}finally{dependencies.signal?.removeEventListener('abort',cancel);}}
 });}catch(error){throw classifyRouteError(error,commandStarted);}
}
