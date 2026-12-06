import {readAccountConnection,readAccountProofs} from '../browser-transport.js';
import {accountRouteFailure,classifyRouteError,RouteSearchError} from '../route-errors.js';
import type {CaptureScope} from '../../../browser-extension/src/capture-scope.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError,type ErrorCode} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {createAccountHost} from '../../../credential-worker/src/extension-host.js';
import {diagnosticStep,startDiagnosticLog} from '../diagnostics.js';
import {parseAlaskaResponse,parseAlaskaReturns} from './alaska-response.js';
import {validAlaskaSearchQuery,validAlaskaSearchResult,type AlaskaSearchQuery,type AlaskaSearchFailure} from '../../../browser-extension/src/alaska-search-protocol.js';
import type {Reason} from '../provider-routes.js';
import type {FlightSearch,SearchResult} from '../types.js';

export function alaskaQuery(query:FlightSearch):AlaskaSearchQuery {
 const criteria:AlaskaSearchQuery={origin:query.origin,destination:query.destination,depart:query.depart,returnDate:query.returnDate??null,
  adults:query.adults,children:query.children,points:query.points,outboundFlight:query.outboundFlight??null,outboundFare:query.outboundFare??null};
 if(!validAlaskaSearchQuery(criteria))throw new FlightError('INVALID_INPUT');
 return criteria;
}
const failures:Record<AlaskaSearchFailure,[ErrorCode,Reason]>={
 'timed-out':['SEARCH_TIMEOUT','provider-failure'],'browser-required':['BROWSER_CONNECTION_REQUIRED','browser-unavailable'],'cancelled':['LOGIN_CANCELLED','cancelled'],
 'network-error':['NETWORK_ERROR','network-failure'],'rate-limited':['RATE_LIMITED','provider-failure'],'forbidden':['AUTH_INTERACTION_REQUIRED','provider-failure'],
 'page-unrecognized':['SITE_CHANGED','provider-failure'],'selection-unavailable':['NO_RESULTS','provider-failure'],
};
// Alaska through the everyday Chrome, on its one fixed route. The extension owns
// the tab and the form; this side verifies the identity proofs it sends and parses
// the returned responses exactly as before.
export async function searchAlaska(query:FlightSearch,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;host?:typeof createAccountHost;signal?:AbortSignal}={},_capture?:CaptureScope):Promise<SearchResult> {
 const criteria=alaskaQuery(query);
 startDiagnosticLog({operation:'search',source:'alaska',profile:query.profile});
 let commandStarted=false;
 try{return await store.withLock('alaska',query.profile,async directory=>{
  if(dependencies.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  const connection=(dependencies.connection??(()=>readAccountConnection(directory)))();
  const proofs=readAccountProofs(directory,'alaska',query.profile,connection);
  if(!proofs.expected)throw new IdentityRequiredError();
  const controller=new AbortController(),cancel=()=>controller.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  dependencies.signal?.addEventListener('abort',cancel,{once:true});if(dependencies.signal?.aborted)controller.abort();
  let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
  try{
   host=await(dependencies.host??createAccountHost)(connection,{routed:true});await host.wait(controller.signal);
   commandStarted=true;diagnosticStep('search-submit');
   const result=await host.run({action:'alaska-search',source:'alaska',profile:query.profile,expected:proofs.expected,...(proofs.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{}),query:criteria},controller.signal,150000);
   if(!validAlaskaSearchResult(result))throw new FlightError('UNEXPECTED_RESPONSE');
   if(result.status==='account-required')throw accountRouteFailure(result.account,false,'alaska');
   if(result.status==='search-error'){
    const [code,reason]=failures[result.reason];
    throw new RouteSearchError(code,{kind:'failure',phase:'search',reason,eligibility:reason==='cancelled'?'terminal':'next-route',cleanup:'confirmed'});
   }
   diagnosticStep('response-parse');
   const initial=parseAlaskaResponse(result.data.results,query);
   if(!query.outboundFlight){if(result.data.returns!==null)throw new FlightError('UNEXPECTED_RESPONSE');return initial;}
   // The chosen outbound must be one unambiguous flight offering the chosen fare.
   const key=(option:SearchResult['outbound'][number])=>option.segments.map(s=>s.flightNumber.replace(/\s+/g,'')).join(',');
   const matches=initial.outbound.filter(option=>key(option)===query.outboundFlight);
   if(!matches.length)throw new FlightError('NO_RESULTS');
   const selected=matches[0]!;
   if(matches.some(option=>JSON.stringify(option.segments)!==JSON.stringify(selected.segments)))throw new FlightError('INVALID_INPUT');
   if(!selected.fares.some(fare=>fare.available&&fare.product===query.outboundFare))throw new FlightError('NO_RESULTS');
   if(result.data.returns===null)throw new FlightError('UNEXPECTED_RESPONSE');
   return parseAlaskaReturns(result.data.returns,query,selected);
  }finally{await host?.close();process.off('SIGINT',cancel);process.off('SIGTERM',cancel);dependencies.signal?.removeEventListener('abort',cancel);}
 });}catch(error){throw classifyRouteError(error,commandStarted);}
}
