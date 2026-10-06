import {hotelDisplayOrder,matchesHotelDisplay} from './hotel-display.js';
import {hyattRoomQuotesAction,hyattRoomQuotesMatch,hyattRoomQuotesUrl,hyattUsdCents,validHyattRoomQuotesRequest,type HyattRoomQuotesRequest,type HyattRoomQuotesResult} from '../../browser-extension/src/hotel/hyatt-room-quotes-protocol.js';
import {HotelError} from './errors.js';
import {offerEligibility,validateOffer} from './offers.js';
import {hyattPublicPaymentCoverage} from './hyatt-initial-search.js';
import type {HotelOffer,HotelOption,HotelQuery,HotelResult,SearchCriteria} from './types.js';

export function hyattRoomRequest(query:HotelQuery,code:string):HyattRoomQuotesRequest {
 if(query.source!=='hyatt'||query.currency!=='USD'||query.occupancy.length<1||query.occupancy.length>2||query.occupancy.some(room=>room.adults<1||room.adults>4||room.adults!==query.occupancy[0]!.adults||room.childAges.length)||query.payments.length!==1||query.occupancy.length>1&&query.payments.includes('points')||query.payments.some(payment=>payment!=='cash'&&payment!=='points')||!/^hyatt-[a-z0-9]{3,10}$/.test(code))throw new HotelError('INVALID_SEARCH','hyatt-room-query');
 const request:HyattRoomQuotesRequest={action:hyattRoomQuotesAction,source:'hyatt',profile:query.profile,query:{spiritCode:code.slice(6),checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults,rooms:query.occupancy.length,payments:query.payments as ('cash'|'points')[]}};
 if(!validHyattRoomQuotesRequest(request))throw new HotelError('INVALID_SEARCH','hyatt-room-query');return request;
}

export function hyattRoomPaymentCoverage(query:HotelQuery,offers:HotelOffer[]){
 const coverage=hyattPublicPaymentCoverage(query,offers);
 for(const payment of ['cash','points'] as const){
  if(coverage[payment].status==='unsupported')continue;
  const native=offers.filter(offer=>offer.payment===payment&&offer.nativePrice);if(!native.length)continue;
  const summaries=native.some(offer=>offer.nativePrice!.surface==='room-summary');
  coverage[payment]={status:'available',detail:(payment==='cash'
   ?summaries?'Public room cash with reconciled stay summaries; ':'Public nightly room cash; stay summaries unverified; '
   :summaries?'Public room points with reconciled stay totals; ':'Public nightly room points; stay totals unverified; ')+
   'cancellation prose retained, '+(payment==='cash'?'mandatory-charge completeness':'additional cash fees')+' and rate eligibility unverified'};
 }
 return coverage;
}

// The caller builds safeCodes from independently validated initialData only.
// A DOM-name hash or room link never supplies a native property identifier.
export function selectHyattRoomCandidates(result:HotelResult,safeCodes:ReadonlySet<string>,criteria:SearchCriteria):HotelOption[]{
 const displayed=hotelDisplayOrder(result,{...criteria,limit:criteria.limit??3});
 const safe=(hotel:HotelOption)=>safeCodes.has(hotel.code)&&/^hyatt-[a-z0-9]{3,10}$/.test(hotel.code);
 // The display window comes first: an unsafe shown code cannot pull in an
 // undisplayed property. Keep the existing one-property request bound.
 if(displayed.length)return displayed.filter(safe).slice(0,1);
 // A room summary may establish a budget that card prices cannot verify. Only
 // unknown budget eligibility permits this provisional, non-display fallback.
 if(!criteria.budgets)return [];
 const pointsOnly=result.query.payments.length===1&&result.query.payments[0]==='points';
 const amount=(hotel:HotelOption)=>Math.min(...(hotel.offers??[]).filter(offer=>offer.publicPrice?.unitSource==='initial-props'&&offer.payment===(pointsOnly?'points':'cash')).map(offer=>pointsOnly?offer.points?.amount??Infinity:offer.cash?.amount??Infinity));
 const candidates=result.hotels.filter(hotel=>safe(hotel)&&matchesHotelDisplay(hotel,criteria)&&hotel.offers?.some(offer=>result.query.payments.includes(offer.payment)&&offer.eligibility==='budget-unverified'));
 candidates.sort((a,b)=>(result.query.occupancy.length===1?amount(a)-amount(b):0)||a.code.localeCompare(b.code));
 return candidates.slice(0,Math.min(1,criteria.limit??3,criteria.scanLimit??40));
}

export function normalizeHyattRoomQuotes(response:HyattRoomQuotesResult,query:HotelQuery,hotel:HotelOption,criteria:SearchCriteria={},capturedAt=new Date().toISOString()):{offers:HotelOffer[];coverage:string} {
 const request=hyattRoomRequest(query,hotel.code);
 // This shared host validator independently reconciles every night, sum and
 // itemized charge. A page-provided arithmetic/provenance assertion is not proof.
 if(!hyattRoomQuotesMatch(response,request)||response.status!=='ready'||!response.page)throw new HotelError('UNEXPECTED_RESPONSE','hyatt-room-response');
 const page=response.page,offers:HotelOffer[]=[],quantity=query.occupancy.length;
 const money=(value:number|null):number|undefined=>{const cents=hyattUsdCents(value);return cents===null?undefined:cents/100;};
 for(const quote of page.quotes){
  const room=page.list!.rooms.find(room=>room.code===quote.roomCode)!,plan=room.plans.find(plan=>plan.id===quote.planId)!;
  const description=plan.penaltyDescription;
  const cancellation:HotelOffer['cancellation']={...(description?{description}:{}),...(description?.trim()==='NO REFUND'?{refundable:false}:{})};
  const common={payment:quote.payment,rateCode:quote.planId,rateName:plan.name||quote.planId,productLabel:'Public room '+quote.payment,
   rooms:[{code:room.code,name:room.title||room.code,quantity}],cancellation,sourceLink:hyattRoomQuotesUrl(request.query),capturedAt,
   nativeTerms:{mealPlan:plan.mealPlan,paymentDescription:plan.paymentDescription,ratePlanDescription:plan.ratePlanDescription},eligibility:'eligible' as const};
  const scope=(unit:'per_room_night'|'all_rooms_stay'):HotelOffer['scope']=>({unit:unit==='per_room_night'&&quantity>1?'unverified':unit,occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut});
  const provenance=(surface:'room-list'|'room-summary',rateChanged:boolean|null):NonNullable<HotelOffer['nativePrice']>=>({source:'hyatt',surface,propertyCode:request.query.spiritCode,providerAmountBasis:surface==='room-list'?(quantity===1?'per_room_night':'unverified'):'per_room_stay',amountBasis:quantity===1?'provider-per-room':surface==='room-list'?'unverified':'derived-per-room-times-quantity',requestProvenance:'owned-request-matched-seed',responseQueryEcho:'unverified',rateAudience:'unverified',rateChanged});
  const cash=(amount:number|undefined,included:boolean,charges:NonNullable<HotelOffer['cash']>['charges']=[]):NonNullable<HotelOffer['cash']>=>({currency:'USD',...(amount===undefined?{}:{amount}),taxesIncluded:included?'included':'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges,feeInformation:[]});
  const add=(offer:HotelOffer)=>{validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);offers.push(offer);};
  const listAmount=money(plan.rate),listPoints=plan.points;
  if(quote.payment==='cash'&&listAmount!==undefined)add({...common,id:`${hotel.code}:${room.code}:${quote.planId}:cash:list`,scope:scope('per_room_night'),nativePrice:provenance('room-list',null),cash:cash(listAmount,false)});
  if(quote.payment==='points'&&listPoints!==null&&Number.isSafeInteger(listPoints)&&listPoints>=0)add({...common,id:`${hotel.code}:${room.code}:${quote.planId}:points:list`,scope:scope('per_room_night'),nativePrice:provenance('room-list',null),points:{program:'World of Hyatt',amount:listPoints},cash:cash(undefined,false)});
  if(quote.summaryStatus!=='observed'||!quote.summary)continue;
  const summary=quote.summary,perRoomCash=money(summary.totalAfterTax),perRoomTax=money(summary.totalTax);
  const scaleCash=(value:number)=>{const cents=hyattUsdCents(value),product=cents===null?NaN:cents*quantity;if(!Number.isSafeInteger(product)||product/100>2e10)throw new HotelError('UNEXPECTED_RESPONSE','hyatt-derived-amount');return product/100;};
  const afterTax=perRoomCash===undefined?undefined:scaleCash(perRoomCash);
  const points=summary.totalPoints===null?undefined:summary.totalPoints;
  if(points!==undefined&&!Number.isSafeInteger(points))throw new HotelError('UNEXPECTED_RESPONSE','hyatt-derived-points');
  const derived=quantity===1?{}:{providerPerRoomCash:perRoomCash!,providerPerRoomTaxTotal:perRoomTax!,providerPerRoomTaxes:summary.taxes.map(tax=>({name:tax.label,amount:money(tax.amount)!}))};
  const charges=summary.taxes.map(tax=>({name:tax.label,kind:'TAXES_AND_FEES' as const,stayAmount:scaleCash(money(tax.amount)!),amountScope:'all_rooms_stay' as const,includedInStayTotal:true as const,rules:[]}));
  add({...common,id:`${hotel.code}:${room.code}:${quote.planId}:${quote.payment}:summary`,scope:scope('all_rooms_stay'),nativePrice:{...provenance('room-summary',summary.rateChanged),...derived},cash:cash(afterTax,afterTax!==undefined,charges),...(quote.payment==='points'?{points:{program:'World of Hyatt',amount:points!}}:{})});
 }
 const c=page.coverage;
 const failures=page.quotes.filter(quote=>quote.summaryStatus!=='observed').reduce((counts,quote)=>{counts.set(quote.summaryStatus,(counts.get(quote.summaryStatus)??0)+1);return counts;},new Map<string,number>());
 return {offers,coverage:`Room enrichment: ${page.selectedRoom?1:0} selected room(s); ${page.quotes.length} public plan(s), ${c.summariesSucceeded}/${c.summariesSelected} summaries reconciled, ${c.summariesFailed} summary failure(s), ${c.summariesSelected-c.summariesAttempted} skipped for budget. `+
  (failures.size?'Summary outcomes: '+[...failures].map(([status,count])=>`${status} ${count}`).join('; ')+'. ':'')+
  (page.list?.truncated||c.truncated?'Room or plan coverage is truncated. ':'')+
  (page.quotes.length?'Failed summaries retain independently valid nightly list offers. ':'No supported selected room quote was returned; availability remains unverified. ')+
  (quantity===1?'List amounts are per room/night; summaries are per room/stay for the one requested room. ':'Two-room card/list price units are unverified and cannot establish a budget verdict. Summary amounts and included tax rows are derived from provider per-room stay amounts times two; no response field echoes room count. Selected hotel was chosen by identifier, not cheapest or best price. ')+
  'Mandatory-charge completeness and public rate eligibility remain unverified. Native mixed and other occupancy are unsupported.'};
}
