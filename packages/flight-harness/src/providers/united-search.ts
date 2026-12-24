import {readAccountConnection,readAccountBinding} from '../browser-transport.js';
import {traceHostRequest,hostResultDetail,traceParsed} from '../flight-trace.js';
import {accountRouteFailure,classifyRouteError,pageSearchError} from '../route-errors.js';
import {validCaptureScope,serializeCaptureScope,effectiveCaptureScope,type CaptureScope} from '../capture-scope.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError,pageRefusalDetail} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {createAccountHost,createScopedAccountHost} from '../../../credential-worker/src/extension-host.js';
import {validUnitedExecution,type UnitedCapture} from './united/protocol.js';
import {diagnosticStep,startDiagnosticLog,diagnosticUnitedTimings,diagnosticUnitedCost,diagnosticUnitedResponseComparison,diagnosticUnitedList,diagnosticReadiness} from '../diagnostics.js';
import {unitedQuery,normalizeUnitedCapture} from './united-normalize.js';
import {noResults,searchScope,visitorProfile} from './signed-out.js';
import type {FlightSearch,SearchResult} from '../types.js';
// United failures that name a results page that did not load this search whole, and pages not recognised.
const unitedUnloaded:ReadonlySet<string>=new Set(['query-mismatch','incomplete-results','results-count-partial','results-changed']);
const unitedUnrecognized:ReadonlySet<string>=new Set(['page-unrecognized','date-unrecognized','fare-unrecognized','results-duplicate-rows']);
export async function searchUnited(query:FlightSearch,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;host?:typeof createAccountHost;signal?:AbortSignal;signedOut?:true}={},capture?:CaptureScope):Promise<SearchResult> {
 const criteria=unitedQuery(query);
 if(capture!==undefined&&!validCaptureScope(capture))throw new FlightError('INVALID_INPUT');
 // Initial outbound results cannot honor return-leg windows yet.
 const scope=effectiveCaptureScope(capture,!!query.outboundFlight);
 startDiagnosticLog({operation:'search',source:'united',profile:query.profile});
 const progress=setTimeout(()=>console.error('United request is still running.'),30000);
 let commandStarted=false;
 try{return await searchScope(store,'united',query.profile,dependencies.signedOut,async directory=>{
  if(dependencies.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  diagnosticStep('united-lock-acquired');
  const connection=(dependencies.connection??(()=>readAccountConnection(directory)))();
  // Signed out (route-search.ts): no binding is read and the page is never checked for an account.
  const binding=dependencies.signedOut?undefined:readAccountBinding(directory,'united',query.profile,connection);
  if(!binding&&!dependencies.signedOut)throw new IdentityRequiredError();
  const controller=new AbortController(),cancel=()=>controller.abort();
  dependencies.signal?.addEventListener('abort',cancel,{once:true});if(dependencies.signal?.aborted)controller.abort();
  let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
  try{
   diagnosticStep('united-connect-start');host=await createScopedAccountHost(connection,{routed:true},dependencies.host);await host.wait(controller.signal);diagnosticStep('united-connected');
   commandStarted=true;
   const result=await traceHostRequest(()=>host!.run({action:'united-search',source:'united',profile:query.profile||visitorProfile,expected:binding?{salt:binding.salt,identityDigest:binding.identityDigest}:null,query:criteria,...(scope?{captureFilters:scope}:{})},controller.signal,150000),
    // The extension's execution stage and cause of a failed search, when it reported a valid one.
    found=>hostResultDetail(found,found.status==='search-error'&&validUnitedExecution(found.execution)?`${found.execution.stage}.${found.execution.cause}`:undefined));
   if(result.status==='captured'||result.status==='search-error'){diagnosticUnitedTimings(result.timings,result.status==='search-error');diagnosticUnitedCost(result.cost);diagnosticUnitedResponseComparison(result.responseComparison);}
   diagnosticStep('united-browser-result');
   if(result.status==='account-required')throw accountRouteFailure(result.account);
   if(result.status==='search-error'){
    diagnosticReadiness(result.readiness);diagnosticUnitedList(result.list);diagnosticStep(`united-search-${result.reason}`);
    if(validUnitedExecution(result.execution))diagnosticStep(`united-execution-${result.execution.stage}-${result.execution.cause}`);
    if(result.reason==='no-results')return noResults(query,scope);
    const detail=pageRefusalDetail(result.reason);
    // A results page that never showed this search whole, or one not recognised, has its own code
    // (as Alaska's page-unrecognized does); only an invalid or oversized capture stays the catch-all.
    const code=result.reason==='provider-unavailable'?'RATE_LIMITED':detail||unitedUnrecognized.has(result.reason)?'SITE_CHANGED':result.reason==='selection-unavailable'?'SELECTION_UNAVAILABLE':unitedUnloaded.has(result.reason)?'RESULTS_NOT_LOADED':result.reason==='timed-out'?'SEARCH_TIMEOUT':result.reason==='browser-required'?'BROWSER_CONNECTION_REQUIRED':result.reason==='cancelled'?'LOGIN_CANCELLED':result.reason==='network-error'?'NETWORK_ERROR':'UNEXPECTED_RESPONSE';
    throw pageSearchError(code,result.reason,detail,result.reason==='provider-unavailable');
   }
   if(serializeCaptureScope(result.data.captureFilters)!==serializeCaptureScope(scope))throw new FlightError('UNEXPECTED_RESPONSE');
   const data=result.data,normalized=traceParsed(()=>normalizeUnitedCapture(data,query));
   // A signed-out read whose one page sample showed an account signed in (visitor-sample.ts).
   diagnosticStep('united-search-captured');return result.siteShowsSignedIn?{...normalized,siteShowsSignedIn:true}:normalized;
  }finally{try{await host?.close();}finally{dependencies.signal?.removeEventListener('abort',cancel);}}
 });}catch(error){throw classifyRouteError(error,commandStarted);}finally{clearTimeout(progress);}
}
