import {HotelError} from './errors.js';
import {loyaltyPrograms,validateRooms} from './quotes.js';
import {validateOccupancy} from './request.js';
import type {CashQuote,FeeInformation,HotelOffer,HotelOption,HotelQuery,PaymentCoverage,SearchCriteria} from './types.js';

function cashComponent(quote:CashQuote,fullStay:boolean):NonNullable<HotelOffer['cash']>{
 const amount=quote.stayTotalWithTaxes??quote.stayTotal;
 // Included stay charges are never added again. Excluded amounts need explicit
 // all-room stay scope and unique provider identifiers, not inferred fee rules.
 const excluded=quote.charges.filter(charge=>charge.includedInStayTotal===false);
 const excludedComplete=quote.excludedChargeCoverage==='complete'&&excluded.length>0&&excluded.every(charge=>charge.id&&charge.amountScope==='all_rooms_stay'&&charge.stayAmount!==undefined)&&new Set(excluded.map(charge=>charge.id)).size===excluded.length;
 const taxesKnown=quote.taxesIncluded==='included'||quote.taxesIncluded==='excluded'&&excludedComplete&&excluded.some(charge=>charge.kind==='TAX');
 const feesKnown=quote.feesIncluded==='included'||quote.feesIncluded==='excluded'&&excludedComplete&&excluded.some(charge=>charge.kind==='FEE');
 const verified=fullStay&&amount!==undefined&&taxesKnown&&feesKnown&&!quote.charges.some(charge=>charge.includedInStayTotal==='unverified')&&(!excluded.length||excludedComplete)&&!excluded.some(charge=>charge.kind==='TAX'&&quote.taxesIncluded==='included'||charge.kind==='FEE'&&quote.feesIncluded==='included');
 return {currency:quote.currency,amount:amount??quote.averageNightlyWithTaxes??quote.averageNightlyWithFees??quote.averageNightly??quote.averageNightlyBase,
  total:verified?Math.round((amount!+excluded.reduce((sum,charge)=>sum+charge.stayAmount!,0))*100)/100:undefined,
  taxesIncluded:quote.taxesIncluded,feesIncluded:quote.feesIncluded,mandatoryCharges:verified?'verified':'unverified',charges:quote.charges,feeInformation:quote.feeInformation};
}
export function offerEligibility(offer:HotelOffer,criteria:SearchCriteria):HotelOffer['eligibility'] {
 const cash=criteria.budgets?.cash,points=criteria.budgets?.points;
 // An irrelevant component contributes zero only when this native payment kind
 // actually establishes its absence. Reward fees are not assumed to be zero.
 const checks:{amount:number|undefined;min?:number;max?:number}[]=[];
 if(cash)checks.push({amount:offer.cash?.mandatoryCharges==='verified'?offer.cash.total:undefined,...cash});
 if(points&&offer.payment!=='cash')checks.push({amount:offer.points?.program===points.program&&offer.scope.unit==='all_rooms_stay'?offer.points.amount:undefined,min:points.min,max:points.max});
 if(checks.some(check=>check.amount===undefined))return 'budget-unverified';
 if(checks.some(check=>check.max!==undefined&&check.amount!>check.max))return 'over-budget';
 if(checks.some(check=>check.min!==undefined&&check.amount!<check.min))return 'under-budget';
 return 'eligible';
}
export function validateOffer(offer:HotelOffer,query:HotelQuery):void {
 const changed=()=>{throw new HotelError('SITE_CHANGED','normalized-offer');};
 if(!offer||!['cash','points','cash_points'].includes(offer.payment)||!offer.id||!offer.rateCode||!offer.rateName||!offer.productLabel||!Number.isFinite(Date.parse(offer.capturedAt))||!Array.isArray(offer.rooms)||!offer.rooms.length||offer.rooms.some(room=>!room.code||!room.name||!Number.isSafeInteger(room.quantity)||room.quantity<1))changed();
 validateOccupancy(offer.scope?.occupancy);
 if(offer.scope.checkIn!==query.checkIn||offer.scope.checkOut!==query.checkOut||JSON.stringify(offer.scope.occupancy)!==JSON.stringify(query.occupancy)||!['all_rooms_stay','per_room_night','unverified'].includes(offer.scope.unit))changed();
 if(offer.scope.unit==='all_rooms_stay'&&offer.rooms.reduce((sum,room)=>sum+room.quantity,0)!==query.occupancy.length)changed();
 if(offer.payment==='cash'&&!offer.cash||offer.payment==='points'&&!offer.points||offer.payment==='cash_points'&&(!offer.cash||!offer.points||!offer.mixed?.mechanism||!offer.mixed.cashRefundRules||!offer.mixed.pointsRefundRules||!['one-of-multiple','complete'].includes(offer.mixed.splitCoverage)))changed();
 if(offer.cash&&(offer.cash.currency!==query.currency||[offer.cash.amount,offer.cash.total].some(value=>value!==undefined&&(!Number.isFinite(value)||value<0))||offer.cash.total!==undefined&&(offer.scope.unit!=='all_rooms_stay'||offer.cash.mandatoryCharges!=='verified')))changed();
 if(offer.points&&(offer.points.program!==loyaltyPrograms[query.source]||!Number.isSafeInteger(offer.points.amount)||offer.points.amount<0))changed();
}
export function normalizeHotelOffers(query:HotelQuery,hotel:HotelOption,criteria:SearchCriteria={}):HotelOffer[] {
 validateRooms(hotel.rooms??[]);
 const result:HotelOffer[]=[];
 for(const room of hotel.rooms??[]){
  if(room.currency!==query.currency)throw new HotelError('SITE_CHANGED','quote-currency');
  // The legacy IHG native parser verifies product quantity, guest counts, dates
  // and native stay totals. Other sparse captures have no all-room scope proof.
  const fullStay=query.source==='ihg'&&query.occupancy.length===1&&query.occupancy[0]!.childAges.length===0;
  const common={rooms:[{code:room.code,name:room.name,quantity:1}],sourceLink:hotel.roomLink,capturedAt:hotel.roomsCapturedAt!,eligibility:'eligible' as const};
  const scope=(stay:boolean):HotelOffer['scope']=>({unit:fullStay&&stay?'all_rooms_stay':'unverified',occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut});
  if(query.payments.includes('cash'))for(const quote of [room.cashRefundable,room.cashNonRefundable])if(quote){
   const offer:HotelOffer={...common,id:`${hotel.code}:${room.code}:cash:${quote.rateCode}`,payment:'cash',rateCode:quote.rateCode,rateName:quote.rateName,productLabel:quote.rateName,
    scope:scope(quote.stayTotalWithTaxes!==undefined||quote.stayTotal!==undefined),cancellation:{refundable:quote.refundable,description:quote.cancellation,deadline:quote.cancellationDeadline},cash:cashComponent(quote,fullStay)};
   validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);result.push(offer);
  }
  if(query.payments.includes('points')&&room.points){const quote=room.points;
   const offer:HotelOffer={...common,id:`${hotel.code}:${room.code}:points:${quote.rateCode}`,payment:'points',rateCode:quote.rateCode,rateName:quote.rateName,productLabel:quote.rateName,scope:scope(true),
    cancellation:{refundable:quote.refundable,description:quote.cancellation,deadline:quote.cancellationDeadline},points:{program:loyaltyPrograms[query.source],amount:quote.totalPoints},
    cash:{currency:query.currency,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:quote.feeInformation}};
   validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);result.push(offer);
  }
 }
 return result;
}
export function paymentCoverage(query:HotelQuery,hotel:HotelOption):PaymentCoverage {
 const coverage={} as PaymentCoverage;
 for(const payment of ['cash','points','cash_points'] as const){
  if(!query.payments.includes(payment))coverage[payment]={status:'not-requested'};
  else if(payment==='cash_points')coverage[payment]={status:'unsupported',detail:'Native mixed-payment offers are not implemented; separate cash and points rates are not combinations.'};
  else if(hotel.offers?.some(offer=>offer.payment===payment))coverage[payment]={status:'available'};
  else if(hotel.roomsError||payment==='points'&&hotel.pointsError)coverage[payment]={status:'error',detail:hotel.roomsError??hotel.pointsError};
  else if(payment==='points'&&hotel.pointsChecked)coverage[payment]={status:'checked-unavailable'};
  else coverage[payment]={status:'unverified',detail:hotel.scanned?'No verified eligible quote returned; omitted cancellation or rate data is not proof of no availability.':'Room prices were not scanned.'};
 }
 return coverage;
}
export function aggregatePaymentCoverage(query:HotelQuery,hotels:HotelOption[]):PaymentCoverage {
 const coverage={} as PaymentCoverage;
 for(const payment of ['cash','points','cash_points'] as const){
  const statuses=hotels.map(hotel=>hotel.paymentCoverage?.[payment].status??'unverified');
  const status=!query.payments.includes(payment)?'not-requested':payment==='cash_points'?'unsupported':statuses.includes('available')?'available':statuses.includes('error')?'error':statuses.length&&statuses.every(status=>status==='checked-unavailable')?'checked-unavailable':'unverified';
  coverage[payment]={status,detail:statuses.includes('error')&&status==='available'?'Some hotels failed; available quotes cover only successful reads.':undefined};
 }
 return coverage;
}
function objectiveAmount(offer:HotelOffer,query:HotelQuery):number {
 if(query.payments.length===1&&query.payments[0]==='points')return offer.payment==='points'&&offer.points?.program===loyaltyPrograms[query.source]&&offer.scope.unit==='all_rooms_stay'?offer.points.amount:Infinity;
 // A mixed offer's smaller cash component is not cheaper than a cash-only stay.
 // Never compare points from another program or manufacture a conversion value.
 return query.payments.includes('cash')&&offer.payment==='cash'?offer.cash?.total??Infinity:Infinity;
}
export function rankEligibleOffers(offers:HotelOffer[],query:HotelQuery):HotelOffer[]{
 return offers.filter(offer=>offer.eligibility==='eligible'&&query.payments.includes(offer.payment))
  .sort((a,b)=>objectiveAmount(a,query)-objectiveAmount(b,query));
}
export function projectOffers(offers:HotelOffer[],query:HotelQuery,roomLimit:number):HotelOffer[]{
 const eligible=rankEligibleOffers(offers,query);
 // Keep each provider-quoted room selection intact. Rates for the same selection
 // remain independent alternatives; the projection neither joins nor splits them.
 const selection=(offer:HotelOffer)=>JSON.stringify(offer.rooms.map(room=>[room.code,room.quantity] as const).sort(([a],[b])=>a.localeCompare(b)));
 const selections=new Set([...new Set(eligible.map(selection))].slice(0,roomLimit));
 return eligible.filter(offer=>selections.has(selection(offer)));
}
export function rankHotels(hotels:HotelOption[],query:HotelQuery):HotelOption[]{
 const price=(hotel:HotelOption)=>Math.min(...rankEligibleOffers(hotel.offers??[],query).map(offer=>objectiveAmount(offer,query)));
 return [...hotels].sort((a,b)=>price(a)-price(b)||(a.distanceKm??Infinity)-(b.distanceKm??Infinity)||a.name.localeCompare(b.name));
}
function feeKey(fee:FeeInformation):string {
 return JSON.stringify([fee.name,fee.description,fee.frequency,fee.unit,fee.computation,fee.values,fee.currency,fee.paidAtHotel]);
}
function renderFeeRule(fee:FeeInformation):string {
 return [fee.name,fee.description!==fee.name?fee.description:undefined,
  fee.values.length?`values: ${fee.values.join(', ')}${fee.currency?' '+fee.currency:''}`:fee.currency?`currency: ${fee.currency}`:undefined,
  fee.frequency?`frequency: ${fee.frequency}`:undefined,fee.unit?`unit: ${fee.unit}`:undefined,
  fee.computation?`calculation: ${fee.computation}`:undefined,
  fee.paidAtHotel===true?'paid at hotel':fee.paidAtHotel===false?'not paid at hotel':undefined].filter(Boolean).join('; ');
}
function renderOfferFees(offer:HotelOffer):string[]{
 const cash=offer.cash;if(!cash)return [];
 const lines:string[]=[],represented=new Set<string>();
 for(const charge of cash.charges.filter(charge=>charge.kind==='FEE'||charge.rules.some(rule=>/on fee/i.test(rule.description??'')))){
  const amount=charge.stayAmount===undefined?'amount unverified':`${cash.currency} ${charge.stayAmount.toFixed(2)} per stay`;
  const inclusion=charge.includedInStayTotal===true?'already included in total':charge.includedInStayTotal===false?
   `excluded from provider stay amount${cash.total!==undefined?'; included in displayed total':''}`:'total inclusion unverified';
  lines.push(`${charge.name}: ${amount}; ${inclusion}.`);
  const rules=new Set<string>();
  for(const rule of charge.rules){const key=feeKey(rule);represented.add(key);if(rules.has(key))continue;rules.add(key);lines.push('Rule: '+renderFeeRule(rule));}
 }
 for(const fee of cash.feeInformation){const key=feeKey(fee);if(represented.has(key))continue;represented.add(key);
  lines.push(`Hotel fee information${offer.payment==='points'?' (reward applicability unverified)':''}: ${renderFeeRule(fee)}`);
 }
 return lines;
}
export function renderOffer(offer:HotelOffer,indent=''):string {
 const cash=offer.cash?.total!==undefined?`${offer.cash.currency} ${offer.cash.total.toFixed(2)} total with taxes/fees`:offer.cash?.amount!==undefined?`${offer.cash.currency} ${offer.cash.amount.toFixed(2)} as quoted; final total unverified`:offer.cash?'additional cash charges unverified':'';
 const points=offer.points?`${offer.points.amount.toLocaleString('en-US')} ${offer.points.program} points`:'';
 const summary=`${offer.rooms.map(room=>room.name).join(' + ')} | ${offer.payment} | ${[points,cash].filter(Boolean).join(' + ')} | ${offer.cancellation.refundable===true?'refundable':offer.cancellation.refundable===false?'non-refundable':'cancellation unverified'} | ${offer.rateName}${offer.cancellation.deadline?' | cancel by '+offer.cancellation.deadline:''}${offer.mixed?' | '+offer.mixed.mechanism+'; '+offer.mixed.splitCoverage+'; cash: '+offer.mixed.cashRefundRules+'; points: '+offer.mixed.pointsRefundRules:''}`;
 return [indent+summary,...renderOfferFees(offer).map(line=>indent+'  '+line)].join('\n');
}
