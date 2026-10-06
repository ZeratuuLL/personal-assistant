import {hotelDisplayOrder} from './hotel-display.js';
import {withVerifiedHyattAccount} from './hyatt-account-connect.js';
import {attestHotelResult} from './account-attestation.js';
import {normalizeHyattInitialPrices,hyattPublicPaymentCoverage} from './hyatt-initial-search.js';
import {hyattRoomRequest,normalizeHyattRoomQuotes,selectHyattRoomCandidates,hyattRoomPaymentCoverage} from './hyatt-room-quotes.js';
import {hyattRoomQuotesMatch} from '../../browser-extension/src/hotel/hyatt-room-quotes-protocol.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {hyattPublicPricesAction,validHyattPublicPriceRequest,hyattPublicPricesMatch,type HyattPublicPriceRequest,type HyattPublicPriceResult,type HyattPublicQuery} from '../../browser-extension/src/hotel/hyatt-public-price-protocol.js';
import {readHyattPublicRoute} from './hyatt-public-route.js';
import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
import {validateQuery,validateCriteria} from './request.js';
import {validateOffer,offerEligibility} from './offers.js';
import type {HotelQuery,HotelResult,HotelOption,SearchCriteria,HotelOffer} from './types.js';

function requestFor(query:HotelQuery,scanLimit=40):HyattPublicPriceRequest {
 return {source:'hyatt',profile:query.profile,action:hyattPublicPricesAction,query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults,...(query.occupancy.length===2?{rooms:2}:{}),...(query.payments[0]==='points'?{payment:'points' as const}:{})},scanLimit};
}
export function assertHyattPublicQuery(query:HotelQuery):void {
 validateQuery(query);if(query.source!=='hyatt')throw new HotelError('INVALID_INPUT');
 if(query.occupancy.length>2||query.occupancy.some(room=>room.adults>4||room.adults!==query.occupancy[0]!.adults||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED','hyatt-public-1-2-identical-rooms-1-4-adults-per-room-no-children');
 if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED','hyatt-public-usd-only');
 if(query.payments.includes('cash_points'))throw new HotelError('PAYMENT_UNSUPPORTED','hyatt-public-cash-or-points-only');
 if(!validHyattPublicPriceRequest(requestFor(query)))throw new HotelError('INVALID_SEARCH','hyatt-public-query');
}
// Public prices can scan 40 bounded cards; retain every other common criterion rule.
export function validateHyattPublicCriteria(criteria:SearchCriteria):void {
 validateCriteria({...criteria,scanLimit:undefined});
 if(criteria.scanLimit!==undefined&&(!Number.isInteger(criteria.scanLimit)||criteria.scanLimit<1||criteria.scanLimit>40))throw new HotelError('INVALID_SEARCH','hyatt-public-scan-limit');
}
export function normalizeHyattPublicPrices(response:HyattPublicPriceResult,query:HotelQuery,criteria:SearchCriteria={}):HotelResult {
 assertHyattPublicQuery(query);validateHyattPublicCriteria(criteria);
 if(query.payments.length!==1)throw new HotelError('UNEXPECTED_RESPONSE','hyatt-single-payment-capture');
 const request=requestFor(query,criteria.scanLimit??40);
 if(!hyattPublicPricesMatch(response,request)||response.status!=='ready')throw new HotelError('UNEXPECTED_RESPONSE');
 if('initialData' in response&&response.initialData)return normalizeHyattInitialPrices(response.initialData,query,criteria);
 const page=response.page!,capturedAt=new Date(page.observedAt).toISOString();
 const hotels=page.properties.map(property=>{
  const code='hyatt-'+createHash('sha256').update(property.name).digest('hex').slice(0,16);
  const rateName={none:'Displayed nightly rate',from:'Displayed nightly-from rate',average:'Displayed average nightly rate','from-average':'Displayed average nightly-from rate'}[property.modifier];
  const offer:HotelOffer={id:code+':public-nightly',payment:'cash',rateCode:'public-nightly',rateName,productLabel:'Public nightly cash',rooms:[],scope:{unit:property.unit,occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},sourceLink:property.reference,capturedAt,publicPrice:{source:'hyatt',payment:'cash',currencyProof:'verified',unitSource:property.unitSource,modifier:property.modifier},cash:{currency:property.currency,amount:property.amount,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},eligibility:'eligible'};
  validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);
  return {code,name:property.name,address:'',brand:'',currency:property.currency,availability:'public nightly rate displayed',priceBasis:'unverified' as const,offers:[offer],paymentCoverage:hyattPublicPaymentCoverage(query,[offer]),scanned:true,rooms:[],roomsCapturedAt:capturedAt,roomsCached:false,roomsCoverage:'Room type, cancellation, taxes and fees unverified. Reference links are not booking links or reproducible quote guarantees.',roomLink:property.reference};
 });
 return {version:6,accountContext:'identity-unverified',rateAudience:'unverified',query:structuredClone(query),resolvedDestination:query.destination,capturedAt,hotels,cached:false,paymentCoverage:hyattPublicPaymentCoverage(query,hotels.flatMap(hotel=>hotel.offers)),
  coverage:`Captured ${hotels.length} proved properties from ${page.candidateCount} priced public labels; ${page.unavailableCount} displayed Unavailable labels. Requested destination, dates, occupancy, cash mode and USD verified; nightly units proved by public cards or their scoped list legend. Identity and rate audience unverified. Displayed Unavailable is not proof of no booking options.`+(response.operations.currency?.preferenceMayPersist?' USD was selected; the currency preference may persist for later browsing.':'')+(page.failures.length?' Partial card failures: '+page.failures.map(f=>`${f.reason} ${f.count}`).join('; ')+'.':''),
  scan:{candidateHotels:page.candidateCount,scannedHotels:page.propertyCount,pricedHotels:hotels.length,eligibleHotels:hotels.filter(h=>h.offers[0]!.eligibility==='eligible').length,scanLimit:criteria.scanLimit??40,truncated:page.truncated,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:hotels.filter(h=>h.offers[0]!.eligibility==='budget-unverified').length}};
}
function mergeHyattPublicPrices(results:HotelResult[],query:HotelQuery):HotelResult {
 const capturedAt=results.reduce((latest,result)=>result.capturedAt>latest?result.capturedAt:latest,''),byCode=new Map<string,HotelOption>();
 const captures=results.map(result=>{
  const scan=result.scan!,payment=result.query.payments[0];
  if((payment!=='cash'&&payment!=='points')||scan.candidateHotels===null||scan.scannedHotels===null)throw new HotelError('UNEXPECTED_RESPONSE','hyatt-single-capture-counts');
  for(const hotel of result.hotels){
   const previous=byCode.get(hotel.code);
   byCode.set(hotel.code,{...hotel,offers:[...(previous?.offers??[]),...(hotel.offers??[])],
    roomsCoverage:[...new Set([previous?.roomsCoverage,hotel.roomsCoverage].filter(Boolean))].join(' ')});
  }
  return {payment,candidateHotels:scan.candidateHotels,scannedHotels:scan.scannedHotels,truncated:scan.truncated,capturedAt:result.capturedAt};
 });
 const hotels=[...byCode.values()].map(hotel=>({...hotel,roomsCapturedAt:(hotel.offers??[]).reduce((latest,offer)=>offer.capturedAt>latest?offer.capturedAt:latest,''),paymentCoverage:hyattPublicPaymentCoverage(query,hotel.offers??[])}));
 const offers=hotels.flatMap(hotel=>hotel.offers??[]);
 return {...results[0]!,query:structuredClone(query),capturedAt,hotels,paymentCoverage:hyattPublicPaymentCoverage(query,offers),
  coverage:`${hotels.length} unique priced hotels. Cash and points were captured sequentially, not simultaneously. Offers retain their own capture times. The deduplicated union of examined and rejected hotel candidates is unknown. `+results.map(result=>result.coverage).join(' '),
  scan:{candidateHotels:null,scannedHotels:null,captures,pricedHotels:hotels.length,eligibleHotels:hotels.filter(hotel=>hotel.offers?.some(offer=>offer.eligibility==='eligible')).length,
   scanLimit:results[0]!.scan!.scanLimit,truncated:captures.some(capture=>capture.truncated),ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:offers.filter(offer=>offer.eligibility==='budget-unverified').length}};
}
export function saveHyattPublicObservation(result:HyattPublicPriceResult):string {
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-public-prices-'));fs.chmodSync(directory,0o700);
 const file=path.join(directory,'observation-'+randomBytes(6).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});return file;
}
function publicFailure(response:HyattPublicPriceResult):HotelError {
 const codes={'query-unverified':'HYATT_PUBLIC_PROOF_UNVERIFIED','pricing-unavailable':'PRICING_UNAVAILABLE','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'HYATT_PUBLIC_VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HYATT_PUBLIC_PERMISSION_REQUIRED',cancelled:'HOTEL_SEARCH_CANCELLED',timeout:'HOTEL_SEARCH_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED',ready:'UNEXPECTED_RESPONSE'} as const;
 const d=response.diagnostic,error=new HotelError(codes[response.status],'hyatt-public-'+response.status+(d?`:stage=${d.stage}:reason=${d.reason}`:''));
 const proof='initialData' in response?response.initialData?.proof:response.page?.proof;
 const failed=proof?Object.entries(proof).filter(([,state])=>state!=='verified').map(([name,state])=>`${name} ${state}`):[];
 if(response.page?.failures.length)failed.push(...response.page.failures.map(f=>`${f.reason} ${f.count}`));
 if(d)error.message+=` Stage: ${d.stage}; reason: ${d.reason}.`;
 if(d?.initialCapture){const c=d.initialCapture;error.message+=` Initial capture: ${c.outcome}${c.outcome==='reader-rejected'?` (${c.status}); scripts ${c.counters.scripts}; flight scripts ${c.counters.flightScripts}; rows ${c.counters.rows}; candidates ${c.counters.candidates}`:''}.`;}
 if(d?.initialCapture?.outcome==='reader-rejected'&&d.initialCapture.publicPage){const p=d.initialCapture.publicPage;error.message+=` Public page: navigation status ${p.navigationStatus??'unknown'}; headings ${p.headings}; refusal ${['access-denied','challenge','rate-limited'].includes(response.status)?response.status:'unverified'}.`;}
 for(const [name,operation] of Object.entries(response.operations))if(operation)error.message+=` ${name==='currency'?'Currency':'Guests'}: ${operation.outcome}${operation.reason?' ('+operation.reason+')':''}.`;
 if(response.operations.currency?.preferenceMayPersist)error.message+=' USD selection was attempted; the currency preference may persist for later browsing.';
 else if(d?.stage==='currency'&&response.operations.currency===null)error.message+=' The currency step was interrupted; its preference may have changed.';
 if(failed.length)error.message+=' Proof: '+failed.join('; ')+'.';
 try{error.message+=' Public-price diagnostic: '+saveHyattPublicObservation(response);}catch{error.message+=' Public-price diagnostic could not be saved.';}
 return error;
}
function checkCancelled(signal:AbortSignal):void {
 if(signal.aborted)throw new HotelError('HOTEL_SEARCH_CANCELLED','hyatt-public-cancelled');
}
async function fetchPrices(request:HyattPublicPriceRequest,connection:Parameters<typeof createHotelHost>[0],signal:AbortSignal,hostFactory= createHotelHost,roomCapability?:(available:boolean)=>void):Promise<HyattPublicPriceResult>{
 let host:HotelHost|undefined;
 try{
  checkCancelled(signal);host=await hostFactory(connection);roomCapability?.(typeof host.hyattRoomQuotes==='function');checkCancelled(signal);await host.wait(signal);checkCancelled(signal);
  if(!host.hyattPublicPrices)throw new HotelHostError('update-required');
  const response=await host.hyattPublicPrices(request,signal);
  checkCancelled(signal);
  if(!hyattPublicPricesMatch(response,request))throw new HotelError('UNEXPECTED_RESPONSE');
  return response;
 }finally{await host?.close();}
}
function publicTransportError(error:unknown):Error {
 if(error instanceof HotelHostError&&(error.reason==='timeout'||error.reason==='cancelled'))return new HotelError(error.reason==='timeout'?'HOTEL_SEARCH_TIMEOUT':'HOTEL_SEARCH_CANCELLED','hyatt-public-transport-'+error.reason);
 return hotelBrowserError(error);
}
interface RoomModeOutcome {payment:'cash'|'points';offers:HotelOffer[];selectedRoom:string|null;coverage:string;error?:string;capturedAt?:string}
async function readRoomMode(query:HotelQuery,hotel:HotelOption,criteria:SearchCriteria,connection:Parameters<typeof createHotelHost>[0],signal:AbortSignal,hostFactory:typeof createHotelHost):Promise<RoomModeOutcome>{
 const request=hyattRoomRequest(query,hotel.code),payment=request.query.payments[0]!,controller=new AbortController(),cancel=()=>controller.abort();
 let expired=false,host:HotelHost|undefined,outcome:RoomModeOutcome;
 const failure=(reason:string):RoomModeOutcome=>({payment,offers:[],selectedRoom:null,error:'hyatt-room-'+reason,coverage:'Room capture unavailable (hyatt-room-'+reason+'); previously captured offers retained. Room availability and cancellation remain unverified.'});
 // Every payment mode owns a fresh 60-second work/cleanup deadline. Exceptional
 // cancellation allows at most 10 more seconds for cleanup acknowledgement.
 const timer=setTimeout(()=>{expired=true;controller.abort();},60000);
 signal.addEventListener('abort',cancel,{once:true});
 try{
  checkCancelled(signal);host=await hostFactory(connection,{cleanupTimeoutMs:10000});
  if(controller.signal.aborted)throw new HotelHostError('cancelled');
  await host.wait(controller.signal,35000);
  if(!host.hyattRoomQuotes)throw new HotelHostError('update-required');
  const response=await host.hyattRoomQuotes(request,controller.signal);
  checkCancelled(signal);
  if(!hyattRoomQuotesMatch(response,request))throw new HotelHostError('invalid-response');
  if(response.status==='cleanup-failed')throw new HotelHostError('cleanup-failed');
  if(response.status==='cancelled')throw new HotelHostError('cancelled');
  if(expired)throw new HotelHostError('timeout');
  if(response.status!=='ready')outcome=failure(response.status);
  else{
   const capturedAt=new Date().toISOString(),normalized=normalizeHyattRoomQuotes(response,query,hotel,criteria,capturedAt);
   outcome={payment,...normalized,selectedRoom:response.page!.selectedRoom,capturedAt};
  }
 }catch(error){
  if(error instanceof HotelHostError&&error.reason==='cleanup-failed'||error instanceof HotelError&&error.code==='HOTEL_CLEANUP_FAILED')throw new HotelError('HOTEL_CLEANUP_FAILED','hyatt-room-cleanup-failed');
  checkCancelled(signal);
  if(error instanceof HotelHostError&&error.reason==='cancelled'&&!expired)throw new HotelError('HOTEL_SEARCH_CANCELLED','hyatt-room-cancelled');
  outcome=failure(expired?'timeout':error instanceof HotelHostError?error.reason:'invalid-response');
 }finally{
  // No later mode can start, and no partial result can escape, before cleanup.
  try{await host?.close();}catch{throw new HotelError('HOTEL_CLEANUP_FAILED','hyatt-room-cleanup-failed');}
  finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);}
 }
 checkCancelled(signal);return outcome;
}
async function enrichRooms(result:HotelResult,safeCodes:ReadonlySet<string>,available:boolean,criteria:SearchCriteria,connection:Parameters<typeof createHotelHost>[0],signal:AbortSignal,hostFactory=createHotelHost):Promise<HotelResult>{
 const displayed=hotelDisplayOrder(result,{...criteria,limit:criteria.limit??3});
 const hotel=selectHyattRoomCandidates(result,safeCodes,criteria)[0];
 if(!hotel||!available){
  result.coverage+=' Room enrichment was not attempted: '+(!hotel?(displayed.length?'no displayed hotel with a verified provider code.':'no matching hotel with a verified provider code and unverified budget status.'):'room capability unavailable; update the Hotels extension for room quotes.')+' Hotel-card offers are retained; room and policy coverage remain unverified.';
  return result;
 }
 const outcomes:RoomModeOutcome[]=[];
 for(const payment of ['cash','points'] as const){
  if(!result.query.payments.includes(payment)||payment==='points'&&result.query.occupancy.length>1)continue;
  checkCancelled(signal);
  // Provider standard and woh lists contain different payment categories. Each
  // mode is a separate exact request; the chosen hotel stays fixed across modes.
  const outcome=await readRoomMode({...result.query,payments:[payment]},hotel,criteria,connection,signal,hostFactory);
  outcomes.push(outcome);hotel.offers=[...hotel.offers??[],...outcome.offers];
  if(outcome.capturedAt){hotel.roomsCapturedAt=outcome.capturedAt;hotel.roomsCached=false;result.capturedAt=outcome.capturedAt>result.capturedAt?outcome.capturedAt:result.capturedAt;}
 }
 checkCancelled(signal);
 const selectedRooms=new Set(outcomes.flatMap(outcome=>outcome.selectedRoom?[outcome.selectedRoom]:[])),native=outcomes.flatMap(outcome=>outcome.offers),failures=outcomes.filter(outcome=>outcome.error);
 if(!native.length&&failures.length)hotel.roomsError=failures.map(outcome=>outcome.payment+':'+outcome.error).join('; ');else delete hotel.roomsError;
 hotel.roomsCoverage=`Room captures: ${selectedRooms.size} distinct selected room(s). `+outcomes.map(outcome=>outcome.payment+(outcome.selectedRoom?' room '+outcome.selectedRoom:'')+': '+outcome.coverage).join(' ')+
  (outcomes.length>1?' Cash and points were captured separately; their room products may differ and equivalence is not established.':'');
 const offers=result.hotels.flatMap(hotel=>hotel.offers??[]);
 // Every normalized single-mode offer must also fit the original combined query.
 for(const offer of offers){if(!result.query.payments.includes(offer.payment))throw new HotelError('UNEXPECTED_RESPONSE','hyatt-room-payment');validateOffer(offer,result.query);}
 for(const option of result.hotels)option.paymentCoverage=hyattRoomPaymentCoverage(result.query,option.offers??[]);
 result.paymentCoverage=hyattRoomPaymentCoverage(result.query,offers);
 for(const outcome of outcomes){
  const detail=outcome.error?'Room capture '+outcome.error+'; previously captured offers retained.':!outcome.offers.length?'No supported room quote returned; availability remains unverified.':undefined;
  if(detail)for(const coverage of [hotel.paymentCoverage!,result.paymentCoverage]){
   coverage[outcome.payment].detail=[coverage[outcome.payment].detail,detail].filter(Boolean).join(' ');
   if(outcome.error)coverage[outcome.payment].failureCount=1;
  }
 }
 if(result.scan){result.scan.eligibleHotels=result.hotels.filter(hotel=>hotel.offers?.some(offer=>offer.eligibility==='eligible')).length;result.scan.budgetUnverifiedOffers=offers.filter(offer=>offer.eligibility==='budget-unverified').length;}
 result.coverage+=` Automatic room enrichment attempted for 1 of ${result.hotels.length} priced hotels after local name/brand filters; ${displayed.length?'selected as the first displayed hotel with a verified provider code; not a cheapest-price claim':result.query.occupancy.length===1?'provisional selection ordered by available initial nightly amounts then property code; budget eligibility remains unverified until supported by room quotes':'provisional selection by property identifier to investigate unverified budget eligibility'}; ${result.hotels.length-1} hotel(s) remain unenriched. `+hotel.roomsCoverage+' Cash budgets requiring complete mandatory charges remain unverified.';
 return result;
}
// Raw readers consume the connection already locked and verified by the account
// connector. They never acquire locks or substitute another browser profile.
async function readHyattPrices(query:HotelQuery,criteria:SearchCriteria,dependencies:{connection:Parameters<typeof createHotelHost>[0];signal:AbortSignal;hostFactory?:typeof createHotelHost}):Promise<HotelResult>{
 const {connection,signal}=dependencies;
 if(signal.aborted)throw new HotelError('HOTEL_SEARCH_CANCELLED');
 try{
  const results:HotelResult[]=[],safeCodes=new Set<string>();let roomCapability=false;
  for(const payment of ['cash','points'] as const){
   if(!query.payments.includes(payment))continue;
   checkCancelled(signal);
   const singleQuery={...query,payments:[payment]},response=await fetchPrices(requestFor(singleQuery,criteria.scanLimit??40),connection,signal,dependencies.hostFactory,available=>{roomCapability=available;});
   // fetchPrices has awaited this capture's host cleanup before another starts.
   checkCancelled(signal);if(response.status!=='ready')throw publicFailure(response);
   results.push(normalizeHyattPublicPrices(response,singleQuery,criteria));
   if('initialData' in response&&response.initialData)for(const property of response.initialData.properties)safeCodes.add(property.code);
  }
  checkCancelled(signal);return enrichRooms(results.length===1?results[0]!:mergeHyattPublicPrices(results,query),safeCodes,roomCapability,criteria,connection,signal,dependencies.hostFactory);
 }catch(error){throw publicTransportError(error);}
}
export async function searchHyattOrdinary(query:HotelQuery,criteria:SearchCriteria={},dependencies:NonNullable<Parameters<typeof withVerifiedHyattAccount>[2]>={}):Promise<HotelResult>{
 assertHyattPublicQuery(query);validateHyattPublicCriteria(criteria);query=structuredClone(query);criteria=structuredClone(criteria);
 try{
 const verified=await withVerifiedHyattAccount(query.profile,(context,signal)=>readHyattPrices(query,criteria,{connection:context.connection,signal,hostFactory:dependencies.hostFactory}),{...dependencies,onHumanLogin:dependencies.onHumanLogin??(message=>console.error(message))});
 return attestHotelResult(verified.value,verified.provenance);
 }catch(error){if(error instanceof HotelError&&error.code==='LOGIN_CANCELLED')throw new HotelError('HOTEL_SEARCH_CANCELLED');throw error;}
}

export async function investigateHyattPublicPrices(source:string,profile:string,query:HyattPublicQuery,selection:{source:string;profile:string},options:{existingTabId?:number;scanLimit?:number;sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal}={}):Promise<HyattPublicPriceResult>{
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('HYATT_PUBLIC_DEVELOPMENT_ONLY');
 const request={source,profile,action:hyattPublicPricesAction,query:structuredClone(query),scanLimit:options.scanLimit??40,...(options.existingTabId!==undefined?{tabId:options.existingTabId}:{})};
 if(!validHyattPublicPriceRequest(request)||selection.source!=='hilton')throw new HotelError('INVALID_HYATT_PUBLIC_INPUT');validate(selection.source,selection.profile);
 const sessions=options.sessions??new Sessions(),controller=new AbortController(),signal=options.signal??controller.signal,interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{return await sessions.locked(selection.source,selection.profile,async directory=>{
  if(signal.aborted)throw new HotelError('HOTEL_SEARCH_CANCELLED','hyatt-public-preflight-cancelled');
  return fetchPrices(request,readHotelDevelopmentConnection(directory,'hilton',selection.profile),signal,options.hostFactory);
 });}catch(error){throw publicTransportError(error);}finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
