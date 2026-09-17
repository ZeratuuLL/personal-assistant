import {createHash} from 'node:crypto';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPriceResult} from '../../browser-extension/src/hotel/marriott-public-price-protocol.js';
import {readMarriottPublicRoute} from './marriott-public-route.js';
import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions} from './session.js';
import {HotelError} from './errors.js';
import {validateQuery,validateCriteria} from './request.js';
import {validateOffer,offerEligibility} from './offers.js';
import type {HotelQuery,HotelResult,SearchCriteria,HotelOffer,PaymentCoverage} from './types.js';
export function assertMarriottPublicQuery(query:HotelQuery):void {
 validateQuery(query);if(query.source!=='marriott')throw new HotelError('INVALID_INPUT');
 if(query.occupancy.length!==1||query.occupancy[0]!.adults<1||query.occupancy[0]!.adults>4||query.occupancy[0]!.childAges.length)throw new HotelError('OCCUPANCY_UNSUPPORTED');
 if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED');
 if(!query.payments.includes('cash')||query.payments.includes('cash_points'))throw new HotelError('PAYMENT_UNSUPPORTED');
}
export function normalizeMarriottPublicPrices(response:MarriottPublicPriceResult,query:HotelQuery,criteria:SearchCriteria={}):HotelResult {
 assertMarriottPublicQuery(query);validateCriteria(criteria);
 const request:MarriottPublicPriceRequest={source:'marriott',profile:query.profile,action:'search-public-prices-v1',query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults},scanLimit:criteria.scanLimit??40};
 if(!marriottPublicPricesMatch(response,request)||response.status!=='ready')throw new HotelError('UNEXPECTED_RESPONSE');
 const capturedAt=new Date(response.page!.observedAt).toISOString();
 const payments:PaymentCoverage={cash:{status:'available',detail:'Public nightly-from cash; final stay total unverified'},points:query.payments.includes('points')?{status:'unverified',detail:'Not attempted in this public cash slice'}:{status:'not-requested'},cash_points:{status:'not-requested'}};
 const hotels=response.page!.properties.map(property=>{
  const code='marriott-'+createHash('sha256').update(property.name).digest('hex').slice(0,16);
  const offer:HotelOffer={id:code+':nightly-from',payment:'cash',rateCode:'public-nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},sourceLink:property.reference,capturedAt,cash:{currency:'USD',amount:property.amount,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},eligibility:'eligible'};
  validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);
  return {code,name:property.name,address:'',brand:'',currency:'USD',availability:'public nightly-from rate displayed',priceBasis:'unverified' as const,offers:[offer],paymentCoverage:payments,scanned:true,rooms:[],roomsCapturedAt:capturedAt,roomsCached:false,roomsCoverage:'Room type, cancellation, taxes and fees unverified. Reference links are not booking links or reproducible quote guarantees.',roomLink:property.reference};
 });
 const budgetUnverifiedOffers=hotels.filter(h=>h.offers[0]!.eligibility==='budget-unverified').length;
 return {version:6,accountContext:'identity-unverified',rateAudience:'unverified',query:structuredClone(query),resolvedDestination:response.resolvedDestination!,capturedAt,hotels,cached:false,paymentCoverage:payments,coverage:`Captured ${response.page!.propertyCount} distinct paired properties from ${response.page!.candidateCount} public rate anchors. `+'Requested dates and occupancy verified in URL and rendered header. Public nightly-from cash only; identity and rate audience unverified.'+(response.page!.failures.length?' Partial card failures: '+response.page!.failures.map(f=>`${f.reason} ${f.count}`).join('; ')+'.':''),scan:{candidateHotels:response.page!.propertyCount,scannedHotels:hotels.length,pricedHotels:hotels.length,eligibleHotels:hotels.filter(h=>h.offers[0]!.eligibility==='eligible').length,scanLimit:criteria.scanLimit??40,truncated:response.page!.truncated,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers}};
}
export async function searchMarriottOrdinary(query:HotelQuery,criteria:SearchCriteria={},dependencies:{sessions?:Sessions;hostFactory?:typeof createHotelHost;signal?:AbortSignal}={}):Promise<HotelResult>{
 assertMarriottPublicQuery(query);validateCriteria(criteria);query=structuredClone(query);
 const sessions=dependencies.sessions??new Sessions(),route=readMarriottPublicRoute(query.profile,sessions),controller=new AbortController(),interrupt=()=>controller.abort();
 const signal=dependencies.signal??controller.signal;if(!dependencies.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{return await sessions.locked(route.transport.source,route.transport.profile,async directory=>{
  if(signal.aborted)throw new HotelError('HOTEL_SEARCH_CANCELLED','marriott-public-preflight-cancelled');
  if(JSON.stringify(readMarriottPublicRoute(query.profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  const connection=readHotelDevelopmentConnection(directory,route.transport.source,route.transport.profile);
  const request:MarriottPublicPriceRequest={source:'marriott',profile:query.profile,action:'search-public-prices-v1',query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults},scanLimit:criteria.scanLimit??40};
  let host:HotelHost|undefined,response:MarriottPublicPriceResult;
  try{host=await (dependencies.hostFactory??createHotelHost)(connection);await host.wait(signal);response=await host.marriottPublicPrices(request,signal);}finally{await host?.close();}
  if(!marriottPublicPricesMatch(response!,request))throw new HotelError('UNEXPECTED_RESPONSE');
  if(response!.status!=='ready'){
   const codes={'destination-ambiguous':'DESTINATION_AMBIGUOUS','selection-unverified':'SITE_CHANGED','query-unverified':'SITE_CHANGED','pricing-unavailable':'PRICING_UNAVAILABLE','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'MARRIOTT_PUBLIC_PERMISSION_REQUIRED',cancelled:'HOTEL_SEARCH_CANCELLED',timeout:'HOTEL_SEARCH_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
   const d=response!.diagnostic,step='marriott-public-'+response!.status+(d?`:stage=${d.stage}:elapsedMs=${d.elapsedMs}:stageElapsedMs=${d.stageElapsedMs}`:'');
   throw new HotelError(codes[response!.status],response!.choices.length?'Offered choices: '+response!.choices.join(' | ')+' | '+step:step);
  }
  return normalizeMarriottPublicPrices(response!,query,criteria);
 });}catch(e){if(e instanceof HotelHostError&&(e.reason==='timeout'||e.reason==='cancelled'))throw new HotelError(e.reason==='timeout'?'HOTEL_SEARCH_TIMEOUT':'HOTEL_SEARCH_CANCELLED','marriott-public-transport-'+e.reason);throw hotelBrowserError(e);}finally{if(!dependencies.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
