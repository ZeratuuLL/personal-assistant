import {accountBrowser,readAccountConnection,readAccountBinding,readAccountProofs,accountHostOptions,type AccountBrowser} from '../browser-transport.js';
import {accountRouteFailure,classifyRouteError,RouteSearchError} from '../route-errors.js';
import {validCaptureScope,serializeCaptureScope,effectiveCaptureScope,type CaptureScope} from '../../../browser-extension/src/capture-scope.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {createAccountHost} from '../../../credential-worker/src/extension-host.js';
import {validUnitedCapture,validUnitedExecution,type UnitedCapture} from '../../../browser-extension/src/united-search-protocol.js';
import {mapExtensionTransport,requireVerifiedAccount} from './extension-session.js';
import {diagnosticStep,startDiagnosticLog,diagnosticUnitedTimings,diagnosticUnitedCost,diagnosticUnitedResponseComparison,diagnosticUnitedList,diagnosticReadiness} from '../diagnostics.js';
import {unitedQuery,normalizeUnitedCapture} from './united-normalize.js';
import type {FlightSearch,SearchResult} from '../types.js';
export async function searchUnited(query:FlightSearch,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;host?:typeof createAccountHost;browser?:AccountBrowser;routed?:true;signal?:AbortSignal}={},capture?:CaptureScope):Promise<SearchResult> {
 const criteria=unitedQuery(query);
 if(capture!==undefined&&!validCaptureScope(capture))throw new FlightError('INVALID_INPUT');
 // Initial outbound results cannot honor return-leg windows yet.
 const scope=effectiveCaptureScope(capture,!!query.outboundFlight);
 startDiagnosticLog({operation:'search',source:'united',profile:query.profile});
 const progress=setTimeout(()=>console.error('United request is still running.'),30000);
 let commandStarted=false;
 try{return await store.withLock('united',query.profile,async directory=>{
  if(dependencies.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  diagnosticStep('united-lock-acquired');
  const connection=(dependencies.connection??(()=>readAccountConnection(directory,undefined,dependencies.browser)))();
  const proofs=dependencies.routed?readAccountProofs(directory,'united',query.profile,connection):undefined;
  const binding=proofs?.expected??readAccountBinding(directory,'united',query.profile,connection);
  if(!binding)throw new IdentityRequiredError();
  const controller=new AbortController(),cancel=()=>controller.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  dependencies.signal?.addEventListener('abort',cancel,{once:true});if(dependencies.signal?.aborted)controller.abort();
  let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
  try{
   diagnosticStep('united-connect-start');host=await(dependencies.host??createAccountHost)(connection,{...accountHostOptions(connection,'headed',controller.signal),...(dependencies.routed?{routed:true as const}:{})});await host.wait(controller.signal);diagnosticStep('united-connected');
   commandStarted=true;
   const result=await host.run({action:'united-search',source:'united',profile:query.profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest},...(proofs?.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{}),query:criteria,...(scope?{captureFilters:scope}:{})},controller.signal,accountBrowser(connection)==='firefox'?null:150000);
   if(result.status==='captured'||result.status==='search-error'){diagnosticUnitedTimings(result.timings,result.status==='search-error');diagnosticUnitedCost(result.cost);diagnosticUnitedResponseComparison(result.responseComparison);}
   diagnosticStep('united-browser-result');
   if(result.status==='account-required'){if(dependencies.routed)throw accountRouteFailure(result.account);requireVerifiedAccount(result.account);throw new FlightError('UNEXPECTED_RESPONSE');}
   if(result.status==='search-error'){
    diagnosticReadiness(result.readiness);diagnosticUnitedList(result.list);diagnosticStep(`united-search-${result.reason}`);
    if(validUnitedExecution(result.execution))diagnosticStep(`united-execution-${result.execution.stage}-${result.execution.cause}`);
    if(dependencies.routed){
     // The routed host rejects results without positive owned-tab cleanup;
     // only that validated envelope can reach these confirmed outcomes.
     if(result.reason==='no-results')return {query,outbound:[],searchedAt:new Date().toISOString(),warnings:[],coverage:query.outboundFlight?'return-results':'initial-results',...(scope?{captureFilters:scope}:{})};
     const code=result.reason==='timed-out'?'SEARCH_TIMEOUT':result.reason==='browser-required'?'BROWSER_CONNECTION_REQUIRED':result.reason==='cancelled'?'LOGIN_CANCELLED':result.reason==='network-error'?'NETWORK_ERROR':'UNEXPECTED_RESPONSE';
     const reason=result.reason==='cancelled'?'cancelled':result.reason==='browser-required'?'browser-unavailable':result.reason==='network-error'?'network-failure':'provider-failure';
     throw new RouteSearchError(code,{kind:'failure',phase:'search',reason,eligibility:reason==='cancelled'?'terminal':'next-route',cleanup:'confirmed'});
    }
    // Only the observed read-only injection failure uses the existing transient retry.
    // Parser rejections and selection/auth stages retain their original error handling.
    const transientStateRead=result.reason==='page-unrecognized'&&validUnitedExecution(result.execution)&&result.execution.stage==='outbound-state-run'&&result.execution.cause==='injection-failed';
    throw new FlightError(transientStateRead?'NETWORK_ERROR':result.reason==='timed-out'?'SEARCH_TIMEOUT':result.reason==='browser-required'?'BROWSER_CONNECTION_REQUIRED':result.reason==='cancelled'?'LOGIN_CANCELLED':result.reason==='network-error'?'NETWORK_ERROR':result.reason==='no-results'?'NO_RESULTS':'UNEXPECTED_RESPONSE');
   }
   if(!validUnitedCapture(result.data)||serializeCaptureScope(result.data.captureFilters)!==serializeCaptureScope(scope))throw new FlightError('UNEXPECTED_RESPONSE');
   const normalized=normalizeUnitedCapture(result.data,query);diagnosticStep('united-search-captured');return normalized;
  }finally{await host?.close();process.off('SIGINT',cancel);process.off('SIGTERM',cancel);dependencies.signal?.removeEventListener('abort',cancel);}
 });}catch(error){if(dependencies.routed)throw classifyRouteError(error,commandStarted);mapExtensionTransport(error);}finally{clearTimeout(progress);}
}
