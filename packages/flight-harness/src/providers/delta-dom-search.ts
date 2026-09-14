import {accountBrowser,readAccountConnection,readAccountBinding,accountHostOptions} from '../browser-transport.js';
import {validCaptureScope,serializeCaptureScope,effectiveCaptureScope,type CaptureScope} from '../../../browser-extension/src/capture-scope.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {createAccountHost} from '../../../credential-worker/src/extension-host.js';
import {validDeltaDomCapture} from '../../../browser-extension/src/delta-dom-search-protocol.js';
import {mapExtensionTransport,requireVerifiedAccount} from './extension-session.js';
import {startDiagnosticLog,diagnosticDeltaLayout,diagnosticDeltaTimings,diagnosticStep,diagnosticDeltaQuery,diagnosticDeltaCurrency,diagnosticDeltaFarePanel,diagnosticDeltaList} from '../diagnostics.js';
import {deltaDomQuery,normalizeDeltaDomCapture} from './delta-normalize.js';
import type {FlightSearch,SearchResult} from '../types.js';
export async function searchDeltaDom(query:FlightSearch,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;host?:typeof createAccountHost}={},capture?:CaptureScope):Promise<SearchResult> {
 const criteria=deltaDomQuery(query);
 startDiagnosticLog({operation:'search',source:'delta',profile:query.profile});
 if(capture!==undefined&&!validCaptureScope(capture))throw new FlightError('INVALID_INPUT');
 const scope=effectiveCaptureScope(capture,!!query.outboundFlight);
 try{return await store.withLock('delta',query.profile,async directory=>{
  const connection=(dependencies.connection??(()=>readAccountConnection(directory)))();
  const binding=readAccountBinding(directory,'delta',query.profile,connection);
  if(!binding)throw new IdentityRequiredError();
  const controller=new AbortController(),cancel=()=>controller.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
  try{
   host=await(dependencies.host??createAccountHost)(connection,accountHostOptions(connection,'headless',controller.signal));await host.wait(controller.signal);
   const result=await host.run({action:'delta-dom-search',source:'delta',profile:query.profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest},query:criteria,...(scope?{captureFilters:scope}:{})},controller.signal,accountBrowser(connection)==='firefox'?null:150000);
   diagnosticDeltaTimings(result.timings);
   if(result.status==='account-required'){requireVerifiedAccount(result.account);throw new FlightError('UNEXPECTED_RESPONSE');}
   if(result.status==='search-error'){
    diagnosticDeltaLayout(result.layout);diagnosticDeltaQuery(result.query);diagnosticDeltaList(result.list);diagnosticDeltaCurrency(result.currency);diagnosticDeltaFarePanel(result.farePanel);
    diagnosticStep(`delta-dom-search-${result.reason}`);
    throw new FlightError(result.reason==='timed-out'?'SEARCH_TIMEOUT':result.reason==='fare-panel-skeleton'?'FARE_DATA_UNAVAILABLE':result.reason==='browser-required'?'BROWSER_CONNECTION_REQUIRED':result.reason==='cancelled'?'LOGIN_CANCELLED':result.reason==='network-error'?'NETWORK_ERROR':result.reason==='no-results'?'NO_RESULTS':'UNEXPECTED_RESPONSE');
   }
   if(!validDeltaDomCapture(result.data)||serializeCaptureScope(result.data.captureFilters)!==serializeCaptureScope(scope))throw new FlightError('UNEXPECTED_RESPONSE');
   const normalized=normalizeDeltaDomCapture(result.data,query);diagnosticStep('delta-dom-search-captured');return normalized;
  }finally{await host?.close();process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
 });}catch(error){mapExtensionTransport(error);}
}
