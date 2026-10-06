import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {ihgPriceResultMatchesRequest,type IhgPriceRequest,type IhgPriceResult,type IhgPriceCashQuote,type IhgPriceRule,type IhgRewardSummary} from '../../browser-extension/src/hotel/ihg-price-protocol.js';
import {applyIhgRewardOffer} from './rooms.js';
import {hotelBrowserError} from './browser-connection.js';
import {assertIhgOrdinaryContext,type IhgOrdinaryContext,readBoundIhgOrdinaryConnection,readIhgOrdinaryRoute} from './ihg-browser-account.js';
import {HotelError} from './errors.js';
import {normalizeHotelOffers,paymentCoverage,aggregatePaymentCoverage} from './offers.js';
import {validateRewardPoints,validateRooms} from './quotes.js';
import {validateQuery,validateCriteria,assertProviderQuerySupported} from './request.js';
import {Sessions} from './session.js';
import type {CashQuote,FeeInformation,HotelOption,HotelQuery,HotelResult,RoomOption,SearchCriteria} from './types.js';

export interface IhgPriceHost extends Pick<HotelHost,'wait'|'close'> {
 installation?:HotelHost['installation'];
 ihgPrices?: (request:IhgPriceRequest,signal:AbortSignal,timeout?:number)=>Promise<IhgPriceResult>;
}
export interface IhgOrdinaryDependencies {sessions?:Sessions;expectedContext?:IhgOrdinaryContext;hostFactory?:(connection:Parameters<typeof createHotelHost>[0],options?:Parameters<typeof createHotelHost>[1])=>Promise<IhgPriceHost>}

function feeInformation(quote:IhgPriceCashQuote):FeeInformation[] {
 const rows:FeeInformation[]=[];
 for(const charge of quote.charges)for(const rule of charge.rules)rows.push({name:rule.name,...(rule.description===null?{}:{description:rule.description}),...(rule.frequency===null?{}:{frequency:rule.frequency}),...(rule.unit===null?{}:{unit:rule.unit}),...(rule.computation===null?{}:{computation:rule.computation}),values:[...rule.values],...(rule.currency===null?{}:{currency:rule.currency}),...(rule.paidAtHotel===null?{}:{paidAtHotel:rule.paidAtHotel})});
 return rows;
}
// The stay total is trusted to include the listed charges only when the actual
// base plus the charges explicitly not included in the base reproduces it;
// otherwise fee inclusion is downgraded to unverified rather than asserted, and the
// amounts move to the generic fields because the named *WithTaxes/*WithFees fields
// carry verified-inclusion semantics.
function feeArithmeticProven(quote:IhgPriceCashQuote,nights:number):boolean {
 const excluded=quote.charges.reduce((sum,charge)=>charge.includedInBase?sum:sum+charge.stayAmount,0);
 return Number.isSafeInteger(nights)&&nights>=1&&Math.abs(quote.averageNightlyBase*nights+excluded-quote.stayTotalWithTaxes)<=0.02*nights+0.01;
}
function cashQuote(quote:IhgPriceCashQuote,nights:number):CashQuote {
 const proven=feeArithmeticProven(quote,nights);
 return {
  currency:'USD',taxesIncluded:'included',feesIncluded:proven?'included':'unverified',feeInformation:feeInformation(quote),rateCode:quote.rateCode,rateName:quote.rateName,
  averageNightlyBase:quote.averageNightlyBase,
  ...(proven?{averageNightlyWithFees:quote.averageNightlyWithFees,averageNightlyWithTaxes:quote.averageNightlyWithTaxes,stayTotalWithTaxes:quote.stayTotalWithTaxes}:{averageNightly:quote.averageNightlyWithTaxes,stayTotal:quote.stayTotalWithTaxes}),
  refundable:quote.refundable,memberRate:quote.memberRate,
  charges:quote.charges.map(charge=>({
   name:charge.name,kind:charge.kind,stayAmount:charge.stayAmount,includedInBase:charge.includedInBase,includedInStayTotal:proven?true:'unverified' as const,
   rules:charge.rules.map(rule=>({name:rule.name,...(rule.description===null?{}:{description:rule.description}),...(rule.frequency===null?{}:{frequency:rule.frequency}),...(rule.unit===null?{}:{unit:rule.unit}),...(rule.computation===null?{}:{computation:rule.computation}),values:[...rule.values],...(rule.currency===null?{}:{currency:rule.currency}),...(rule.paidAtHotel===null?{}:{paidAtHotel:rule.paidAtHotel})})),
  })),
  ...(quote.cancellation===null?{}:{cancellation:quote.cancellation}),...(quote.cancellationDeadline===null?{}:{cancellationDeadline:quote.cancellationDeadline}),
 };
}
function ruleInformation(rule:IhgPriceRule):FeeInformation {
 return {name:rule.name,...(rule.description===null||rule.description.trim()===''?{}:{description:rule.description}),...(rule.frequency===null?{}:{frequency:rule.frequency}),...(rule.unit===null?{}:{unit:rule.unit}),...(rule.computation===null?{}:{computation:rule.computation}),values:[...rule.values],...(rule.currency===null?{}:{currency:rule.currency}),...(rule.paidAtHotel===null?{}:{paidAtHotel:rule.paidAtHotel})};
}
const optional=<T>(value:T|null):T|undefined=>value===null?undefined:value;
// Within a refundability bucket, a quote with observed cancellation terms beats one
// without; price breaks ties. No rate eligibility is inferred from plan names.
function preferCash(candidate:CashQuote,current:CashQuote|undefined):boolean {
 if(!current)return true;
 const known=(quote:CashQuote)=>quote.cancellation!==undefined&&quote.cancellation.trim()!=='';
 if(known(candidate)!==known(current))return known(candidate);
 const total=(quote:CashQuote)=>quote.stayTotalWithTaxes??quote.stayTotal??Infinity;
 return total(candidate)<total(current);
}
// Pure points prefer a validated refundable reward rate, then fewer points. Only
// validated points ever reach `room.points`, so an invalid refundable rate cannot
// mask a valid non-refundable one.
function preferPoints(candidate:NonNullable<RoomOption['points']>,current:RoomOption['points']):boolean {
 if(!current)return true;
 if((candidate.refundable===true)!==(current.refundable===true))return candidate.refundable===true;
 return candidate.totalPoints<current.totalPoints;
}
// Cash quotes are grouped as before. v19 reward offers then go through the shared
// IHG reward parser, so points become available only after its arithmetic
// validation. Invalid pure points never discard cash: they set `pointsError`.
function rooms(result:IhgPriceResult,query:HotelQuery):{rooms:RoomOption[];pointsError?:string} {
 const grouped=new Map<string,RoomOption>(),native=result.hotels[0]!,nights=Math.round((Date.parse(query.checkOut)-Date.parse(query.checkIn))/86400000);
 for(const quote of native.quotes){const room=grouped.get(quote.roomCode)??{code:quote.roomCode,name:quote.roomName,description:quote.description,currency:'USD'};const value=cashQuote(quote,nights),key=quote.refundable?'cashRefundable':'cashNonRefundable';if(preferCash(value,room[key]))room[key]=value;grouped.set(quote.roomCode,room);}
 const fees=native.rewards.fees.map(ruleInformation);let pointsError:string|undefined;
 for(const [rewardOfferIndex,offer] of native.rewards.offers.entries()){
  const room=grouped.get(offer.roomCode)??{code:offer.roomCode,name:offer.roomName,description:offer.description,currency:'USD'};
  const pointsCash=offer.pointsCash===null?undefined:offer.pointsCash.invalid?'invalid':{nonRefundable:optional(offer.pointsCash.nonRefundable),options:offer.pointsCash.options};
  // Invalid pure points are a points error even when they only mark mixed capture.
  if(offer.pointsOnly)try{validateRewardPoints(offer.pointsOnly,query);}catch(error){if(!(error instanceof HotelError))throw error;pointsError=`IHG returned Reward Night data that failed validation (${error.step??'reward-points'}); no points are shown for that rate.`;}
  // The shared parser validates and keeps the lowest points; selection is applied here.
  const prior=room.points;delete room.points;
  try{if(applyIhgRewardOffer(room,{rateCode:offer.rateCode,rateName:offer.rateName,refundable:optional(offer.refundable),cancellation:optional(offer.cancellation),cancellationDeadline:optional(offer.cancellationDeadline),rewardOfferIndex,pointsOnly:optional(offer.pointsOnly),pointsCash},query,fees))grouped.set(room.code,room);}
  catch(error){if(!(error instanceof HotelError))throw error;pointsError=`IHG returned Reward Night data that failed validation (${error.step??'reward-points'}); no points are shown for that rate.`;}
  finally{const next=room.points;if(next&&preferPoints(next,prior))room.points=next;else if(prior)room.points=prior;else delete room.points;}
 }
 const projected=[...grouped.values()];validateRooms(projected,'USD',query);return {rooms:projected,...(pointsError?{pointsError}:{})};
}
// A fixed explanation when requested points were not published.
function pointsDetail(summary:IhgRewardSummary|null):string|undefined {
 if(!summary||summary.status==='captured'||summary.status==='not-requested')return;
 return `IHG returned no usable Reward Night data for this search (${summary.status}${summary.reasons.length?': '+summary.reasons.join(', '):''}); points are unverified, not unavailable.`;
}
export function projectIhgPriceResult(query:HotelQuery,result:IhgPriceResult,criteria:SearchCriteria={}):HotelResult {
 if(!result.hotels.length||!result.resolvedDestination)throw new HotelError('SITE_CHANGED','ihg-price-empty');
 const native=result.hotels[0]!,projected=rooms(result,query),hotel:HotelOption={code:native.code,name:native.name,address:native.address,brand:native.brand,currency:'USD',availability:native.availability,priceBasis:'unverified',...(native.distanceKm===null?{}:{distanceKm:native.distanceKm}),...(native.rating===null?{}:{rating:native.rating}),roomLink:native.roomLink,scanned:true,rooms:projected.rooms,roomsCapturedAt:new Date(result.observedAt).toISOString(),roomsCached:false,pointsChecked:false,...(projected.pointsError?{pointsError:projected.pointsError}:{})};
 hotel.offers=normalizeHotelOffers(query,hotel,criteria);
 // Missing reward data stays unverified with its closed reason, never unavailable.
 const coverage=paymentCoverage(query,hotel),missing=pointsDetail(result.rewardSummary);
 for(const payment of ['points','cash_points'] as const){const row=coverage[payment];if(missing&&row.status==='unverified')coverage[payment]={...row,detail:missing};}
 hotel.paymentCoverage=coverage;
 // A property with no usable requested offers must preserve its validation failure,
 // including when cash was requested but the provider returned only rewards.
 if(!hotel.offers.length)throw new HotelError('PRICING_UNAVAILABLE','ihg-rewards-invalid');
 const hotels=hotel.offers.length?[hotel]:[];
 return {
  version:5,query,capturedAt:new Date(result.observedAt).toISOString(),resolvedDestination:result.resolvedDestination,hotels,cached:false,
  coverage:'Ordinary Chrome IHG cash totals are the provider after-tax stay amount; listed hotel fees are marked included only when the base rate plus the listed charges not in the base reproduces that total, otherwise fee inclusion is unverified. Parking fees are not separately verified. Points and Points & Cash come from the same IHG offers response and are shown only after reward arithmetic validation; hotel fees on reward stays have unverified applicability.',
  paymentCoverage:aggregatePaymentCoverage(query,hotels),
  scan:{candidateHotels:result.candidateHotels,scannedHotels:result.scannedHotels,pricedHotels:hotels.length,eligibleHotels:hotels.filter(value=>value.offers?.some(offer=>offer.eligibility==='eligible')).length,scanLimit:1,truncated:result.candidateHotels===null||result.candidateHotels>result.scannedHotels,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:hotels.reduce((sum,value)=>sum+(value.offers??[]).filter(offer=>offer.eligibility==='budget-unverified').length,0)},
 };
}

export function validateIhgOrdinarySearch(query:HotelQuery,criteria:SearchCriteria={}):void {
 validateQuery(query);validateCriteria(criteria);assertProviderQuerySupported(query);
 if(query.source!=='ihg'||query.destination.replace(/\s+/g,' ').trim()!==query.destination||criteria.scanLimit!==undefined&&criteria.scanLimit!==1)throw new HotelError('INVALID_SEARCH','ihg-scan-one');
}

export async function searchIhgOrdinary(query:HotelQuery,criteria:SearchCriteria&{signal?:AbortSignal}={},dependencies:IhgOrdinaryDependencies={}):Promise<HotelResult> {
 validateIhgOrdinarySearch(query,criteria);
 const sessions=dependencies.sessions??new Sessions(),route=readIhgOrdinaryRoute(query.profile,sessions);
 const controller=new AbortController(),interrupt=()=>controller.abort(),signal=criteria.signal??controller.signal;
 if(!criteria.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{return await sessions.locked('hilton',route.transport.profile,async()=>sessions.locked('ihg',query.profile,async()=>{
  if(dependencies.expectedContext)assertIhgOrdinaryContext(query.profile,dependencies.expectedContext,sessions);
  if(JSON.stringify(readIhgOrdinaryRoute(query.profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  const bound=readBoundIhgOrdinaryConnection(query.profile,sessions),request:IhgPriceRequest={source:'ihg',profile:query.profile,action:'search-prices-v1',expected:{salt:bound.binding.salt,identityDigest:bound.binding.identityDigest},query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults,currency:'USD',payments:[...query.payments]},scanLimit:1,name:criteria.name??null,brand:criteria.brand??null};
  let host:IhgPriceHost|undefined,result:IhgPriceResult;
  try{host=await (dependencies.hostFactory??(async (connection,options)=>await createHotelHost(connection,options) as IhgPriceHost))(bound.connection,{expectedInstallationId:bound.binding.installationId});await host.wait(signal);if(typeof host.ihgPrices!=='function'||typeof host.installation!=='function')throw new HotelError('HOTEL_BROWSER_UPDATE_REQUIRED','hotel-ihg-search-v1');if(await host.installation(signal,bound.binding.installationId)!==bound.binding.installationId)throw new HotelError('PROFILE_MISMATCH');result=await host.ihgPrices(request,signal);if(!ihgPriceResultMatchesRequest(result,request))throw new HotelError('UNEXPECTED_RESPONSE');if(await host.installation(signal,bound.binding.installationId)!==bound.binding.installationId)throw new HotelError('PROFILE_MISMATCH');}
  finally{await host?.close();}
  if(JSON.stringify(readBoundIhgOrdinaryConnection(query.profile,sessions))!==JSON.stringify(bound)||JSON.stringify(readIhgOrdinaryRoute(query.profile,sessions))!==JSON.stringify(route))throw new HotelError('PROFILE_MISMATCH');
  if(!['complete','partial'].includes(result!.status)){const destinationFailure=result!.status==='query-unverified'&&['destination-clarify','catalog-destination-shape','catalog-destination-match','redirect','destination-proof'].includes(result!.phase);const code:{[key:string]:ConstructorParameters<typeof HotelError>[0]}={ 'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'HOTEL_SEARCH_CANCELLED',timeout:'HOTEL_SEARCH_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED','query-unverified':destinationFailure?'DESTINATION_AMBIGUOUS':'SITE_CHANGED','pricing-unavailable':'PRICING_UNAVAILABLE','migration-pending':'HOTEL_BROWSER_UPDATE_REQUIRED'};throw new HotelError(code[result!.status]??'SITE_CHANGED','ihg-'+result!.phase+(result!.accountStage?'-'+result!.accountStage:'')+(result!.rewardSummary?'-rewards-'+result!.rewardSummary.status:''));}
  return projectIhgPriceResult(query,result!,criteria);
 }));}catch(error){const mapped=hotelBrowserError(error);if(mapped.code==='LOGIN_TIMEOUT')throw new HotelError('HOTEL_SEARCH_TIMEOUT','ihg-host-timeout');if(mapped.code==='LOGIN_CANCELLED')throw new HotelError('HOTEL_SEARCH_CANCELLED','ihg-host-cancelled');throw mapped;}
 finally{if(!criteria.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
