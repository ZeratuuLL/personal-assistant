import {validAlaskaSearchFailureDiagnostic,type AlaskaSearchFailureDiagnostic} from '../extension-runtime/alaska-search-diagnostic.js';
import {traceParsed,flightTrace,errorSlug,elapsed} from '../flight-trace.js';
import {readAccountConnection,readAccountProofs} from '../browser-transport.js';
import {accountRouteFailure,classifyRouteError,RouteSearchError} from '../route-errors.js';
import type {CaptureScope} from '../capture-scope.js';
import {profiles,type ProfileStore} from '../profile.js';
import {FlightError,IdentityRequiredError,type ErrorCode} from '../errors.js';
import {type Connection} from '../../../browser-extension/src/install.js';
import {diagnosticStep,diagnosticAlaskaFailure,startDiagnosticLog} from '../diagnostics.js';
import {parseAlaskaResponse,parseAlaskaReturns} from './alaska-response.js';
import {performAlaskaPrimitiveSearch} from './alaska/search.js';
import {pricesNotShownSignedOut,searchScope,visitorProfile} from './signed-out.js';
import type {PrimitiveClient} from '../../../browser-extension/src/primitives/client.js';
import {validAlaskaSearchQuery,validAlaskaSearchResult,type AlaskaSearchQuery,type AlaskaSearchFailure} from './alaska/protocol.js';
import type {Reason} from '../provider-routes.js';
import type {FlightSearch,SearchResult} from '../types.js';

export function alaskaQuery(query:FlightSearch):AlaskaSearchQuery {
 const criteria:AlaskaSearchQuery={origin:query.origin,destination:query.destination,depart:query.depart,returnDate:query.returnDate??null,
  adults:query.adults,children:query.children,points:query.points,outboundFlight:query.outboundFlight??null,outboundFare:query.outboundFare??null};
 if(!validAlaskaSearchQuery(criteria))throw new FlightError('INVALID_INPUT');
 return criteria;
}
// One admission step with its duration and, on failure, its closed error label.
async function timedAdmission<T>(step:string,work:()=>Promise<T>):Promise<T> {
 const started=performance.now();flightTrace('admission',step,'start');
 try{const value=await work();flightTrace('admission',step,'end',{outcome:'completed',dur:elapsed(started)});return value;}
 catch(error){const cause=errorSlug(error);flightTrace('admission',step,'end',{outcome:cause==='cancelled'?'cancelled':'failed',cause,dur:elapsed(started)});throw error;}
}
const failures:Record<AlaskaSearchFailure,[ErrorCode,Reason]>={
 'timed-out':['SEARCH_TIMEOUT','provider-failure'],'browser-required':['BROWSER_CONNECTION_REQUIRED','browser-unavailable'],'cancelled':['LOGIN_CANCELLED','cancelled'],
 'network-error':['NETWORK_ERROR','network-failure'],'rate-limited':['RATE_LIMITED','provider-failure'],'forbidden':['AUTH_INTERACTION_REQUIRED','provider-failure'],
 'page-unrecognized':['SITE_CHANGED','provider-failure'],'selection-unavailable':['SELECTION_UNAVAILABLE','provider-failure'],
 // Only reached on a signed-in search, where a 401 is a session lost mid-read (handled below).
 'prices-signed-out':['ACCOUNT_VERIFICATION_REQUIRED','session-required'],
};
// Alaska through the everyday Chrome, on its one fixed route: the local flow (alaska/search.ts) drives
// the page over the joint installation's Alaska lane, and its result is parsed here.
export async function searchAlaska(query:FlightSearch,store:ProfileStore=profiles,dependencies:{connection?:()=>Connection;signal?:AbortSignal;
 primitives:(connection:Connection)=>Promise<PrimitiveClient|undefined>;signedOut?:true},_capture?:CaptureScope):Promise<SearchResult> {
 const criteria=alaskaQuery(query);
 startDiagnosticLog({operation:'search',source:'alaska',profile:query.profile});
 let commandStarted=false;
 try{return await searchScope(store,'alaska',query.profile,dependencies.signedOut,async directory=>{
  if(dependencies.signal?.aborted)throw new FlightError('LOGIN_CANCELLED');
  const connection=(dependencies.connection??(()=>readAccountConnection(directory)))();
  // Signed out (route-search.ts): no proof is read and the page is never checked for an account.
  const proofs:Pick<ReturnType<typeof readAccountProofs>,'expected'|'secondaryExpected'>=dependencies.signedOut?{}:readAccountProofs(directory,'alaska',query.profile,connection);
  if(!proofs.expected&&!dependencies.signedOut)throw new IdentityRequiredError();
  const expected=proofs.expected??null;
  const controller=new AbortController(),cancel=()=>controller.abort();
  dependencies.signal?.addEventListener('abort',cancel,{once:true});if(dependencies.signal?.aborted)controller.abort();
  try{
   let failureDiagnostic:AlaskaSearchFailureDiagnostic|undefined;
   let result:unknown;
   // An installation without the Alaska lane (no flight-lanes.json entry) needs the extension updated.
   const client=await timedAdmission('primitive-client',()=>dependencies.primitives(connection));
   if(!client)throw new FlightError('EXTENSION_UPDATE_REQUIRED');
   commandStarted=true;diagnosticStep('search-submit');
   const grant=await client.open({classes:['tab','read','act','observe','request'],ttlMs:180000});
   try{
    result=await performAlaskaPrimitiveSearch({action:'alaska-search',source:'alaska',profile:query.profile||visitorProfile,expected,...(proofs.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{}),query:criteria},grant,controller.signal,150000,
     value=>{if(validAlaskaSearchFailureDiagnostic(value))failureDiagnostic=value;});
   }finally{await grant.close().catch(()=>{});}
   // The local flow's reduced texts are bounded per response, not by the old host frame's combined
   // limit (live real-as4: a 45 x 45 round trip exceeded it).
   if(!validAlaskaSearchResult(result,false))throw new FlightError('UNEXPECTED_RESPONSE');
   if(result.status==='captured')flightTrace('search','alaska-capture-size','point',{source:'alaska',cause:'local',
    counts:{'results-bytes':Buffer.byteLength(result.data.results),'returns-bytes':result.data.returns===null?0:Buffer.byteLength(result.data.returns)}});
   if(result.status==='account-required')throw accountRouteFailure(result.account,false,'alaska');
   if(result.status==='search-error'){
    diagnosticStep(`alaska-search-${result.reason}`);
    if(failureDiagnostic?.reason===result.reason)diagnosticAlaskaFailure(failureDiagnostic);
    // The site refused these prices with a 401 (signed-out spec). Signed out, that is what the site
    // shows a visitor: an empty result, said plainly. Signed in, the session was lost mid-read: the
    // route's own recovery, then a signed-out run (route-search.ts).
    if(result.reason==='prices-signed-out'){
     if(dependencies.signedOut)return pricesNotShownSignedOut(query);
     throw accountRouteFailure({status:'signed-out',stage:'identity',lastPageState:'unobserved'},false,'alaska');
    }
    const [code,reason]=failures[result.reason];
    throw new RouteSearchError(code,{kind:'failure',phase:'search',reason,eligibility:reason==='cancelled'?'terminal':'next-route',cleanup:'confirmed'});
   }
   diagnosticStep('response-parse');
   // A signed-out read whose one page sample showed an account signed in (visitor-sample.ts).
   const shown=result.siteShowsSignedIn===true;
   const found=traceParsed(()=>{
   const initial=parseAlaskaResponse(result.data.results,query);
   if(!query.outboundFlight){if(result.data.returns!==null)throw new FlightError('UNEXPECTED_RESPONSE');return initial;}
   // The chosen outbound must be one unambiguous flight offering the chosen fare.
   const key=(option:SearchResult['outbound'][number])=>option.segments.map(s=>s.flightNumber.replace(/\s+/g,'')).join(',');
   const matches=initial.outbound.filter(option=>key(option)===query.outboundFlight);
   if(!matches.length)throw new FlightError('SELECTION_UNAVAILABLE');
   const selected=matches[0]!;
   if(matches.some(option=>JSON.stringify(option.segments)!==JSON.stringify(selected.segments)))throw new FlightError('INVALID_INPUT');
   if(!selected.fares.some(fare=>fare.available&&fare.product===query.outboundFare))throw new FlightError('SELECTION_UNAVAILABLE');
   if(result.data.returns===null)throw new FlightError('UNEXPECTED_RESPONSE');
   return parseAlaskaReturns(result.data.returns,query,selected);
   });
   return shown?{...found,siteShowsSignedIn:true as const}:found;
  }finally{dependencies.signal?.removeEventListener('abort',cancel);}
 });}catch(error){throw classifyRouteError(error,commandStarted);}
}
