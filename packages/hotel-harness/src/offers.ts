import {exactKeys} from '../../browser-extension/src/protocol.js';
import {HotelError} from './errors.js';
import {loyaltyPrograms,validateRooms} from './quotes.js';
import {marriottCancellationLabel,marriottCancellationText,marriottRestrictedRateTitle,marriottRoomCode,marriottTimedDeadline} from './providers/marriott/room-offers.js';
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
export const budgetUnverifiedLine=(count:number)=>String(count)+' offer(s) excluded because their complete cash or points cost could not be verified against the supplied budgets; this is not proof of unavailability.';
export function offerEligibility(offer:HotelOffer,criteria:SearchCriteria):HotelOffer['eligibility'] {
 const cash=criteria.budgets?.cash,points=criteria.budgets?.points;
 if(offer.scope.unit==='unverified'&&(cash||points))return 'budget-unverified';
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
 const quantity=query.occupancy.length;
 if(offer?.nativePrice||offer?.nativeTerms||offer?.publicPrice)changed();
 const roomPrice=offer?.marriottRoomPrice;
 if(roomPrice!==undefined){
  // One Marriott room, 1-3 adults, USD: the displayed stay total under the provider's
  // own all-fees statement, with its dated or hotel-local timed free-cancellation line.
  // Nothing else.
  const room=query.occupancy[0],cash=offer.cash,cancel=offer.cancellation,booked=offer.rooms?.[0];
  const cents=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=100000&&Math.abs(value*100-Math.round(value*100))<1e-6;
  if(query.source!=='marriott'||query.currency!=='USD'||quantity!==1||!room||!Number.isInteger(room.adults)||room.adults<1||room.adults>3||room.childAges.length||
   !exactKeys(roomPrice,['source','surface','totalLabel','feeStatement','audienceLabel'])||roomPrice.source!=='marriott'||roomPrice.surface!=='room-rate-list'||roomPrice.totalLabel!=='Total Per Room'||roomPrice.feeStatement!=='Taxes and all fees included'||!['Member Rate','Non-Member Rate'].includes(roomPrice.audienceLabel)||
   offer.payment!=='cash'||offer.points||offer.mixed||offer.nativePrice||offer.nativeTerms||offer.publicPrice||offer.productLabel!==`Room rate (${roomPrice.audienceLabel})`||offer.scope?.unit!=='all_rooms_stay'||
   !Array.isArray(offer.rooms)||offer.rooms.length!==1||!exactKeys(booked,['code','name','quantity'])||booked.quantity!==1||typeof booked.name!=='string'||!booked.name||booked.name.length>160||booked.code!==marriottRoomCode(booked.name)||typeof offer.rateName!=='string'||!offer.rateName||offer.rateName.length>160||
   !exactKeys(cash,['currency','amount','total','taxesIncluded','feesIncluded','mandatoryCharges','charges','feeInformation'])||cash.currency!=='USD'||!cents(cash.amount)||cash.total!==cash.amount||cash.taxesIncluded!=='included'||cash.feesIncluded!=='included'||cash.mandatoryCharges!=='verified'||!Array.isArray(cash.charges)||cash.charges.length||!Array.isArray(cash.feeInformation)||cash.feeInformation.length||
   marriottRestrictedRateTitle(offer.rateName)||
   !exactKeys(cancel,['refundable','description','deadline'])||cancel.refundable!==true||typeof cancel.deadline!=='string'||cancel.deadline.slice(0,10)>query.checkIn||marriottCancellationText(cancel.deadline)!==cancel.description)changed();
 }
 const roomPoints=offer?.marriottRoomPoints;
 if(roomPoints!==undefined){
  // One Marriott room, 1-3 adults: the displayed "Points / Stay" of one reward room with its
  // dated or hotel-local timed free-cancellation line. No cash part at all: additional cash
  // taxes and fees stay unverified and are never taken from a cash rate.
  const room=query.occupancy[0],cancel=offer.cancellation,booked=offer.rooms?.[0];
  if(query.source!=='marriott'||query.currency!=='USD'||quantity!==1||!room||!Number.isInteger(room.adults)||room.adults<1||room.adults>3||room.childAges.length||
   !exactKeys(roomPoints,['source','surface','unitLabel','audienceLabel','roomMatch'])||roomPoints.source!=='marriott'||roomPoints.surface!=='room-rate-list'||roomPoints.unitLabel!=='Points / Stay'||roomPoints.audienceLabel!=='Member Rate'||!['cash-room','other-room'].includes(roomPoints.roomMatch)||
   offer.payment!=='points'||offer.cash!==undefined||offer.mixed||offer.marriottRoomPrice||offer.nativePrice||offer.nativeTerms||offer.publicPrice||offer.productLabel!==`Reward room rate (${roomPoints.audienceLabel})`||offer.scope?.unit!=='all_rooms_stay'||
   !exactKeys(offer.points,['program','amount'])||offer.points.program!==loyaltyPrograms.marriott||!Number.isSafeInteger(offer.points.amount)||offer.points.amount<1||offer.points.amount>10_000_000||
   !Array.isArray(offer.rooms)||offer.rooms.length!==1||!exactKeys(booked,['code','name','quantity'])||booked.quantity!==1||typeof booked.name!=='string'||!booked.name||booked.name.length>160||booked.code!==marriottRoomCode(booked.name)||typeof offer.rateName!=='string'||!offer.rateName||offer.rateName.length>160||
   marriottRestrictedRateTitle(offer.rateName)||
   !exactKeys(cancel,['refundable','description','deadline'])||cancel.refundable!==true||typeof cancel.deadline!=='string'||cancel.deadline.slice(0,10)>query.checkIn||marriottCancellationText(cancel.deadline)!==cancel.description)changed();
 }
 const publicScope='per_room_night';
 const publicSource=query.source==='marriott'&&offer?.productLabel==='Public nightly-from cash';
 const publicNightly=publicSource&&offer?.payment==='cash'&&offer.scope?.unit===publicScope&&offer.cash?.currency==='USD'&&Number.isFinite(offer.cash.amount)&&offer.cash.amount!>0&&offer.cash.total===undefined&&offer.cash.taxesIncluded==='unverified'&&offer.cash.feesIncluded==='unverified'&&offer.cash.mandatoryCharges==='unverified'&&Array.isArray(offer.cash.charges)&&offer.cash.charges.length===0&&Array.isArray(offer.cash.feeInformation)&&offer.cash.feeInformation.length===0&&Object.keys(offer.cancellation??{}).length===0;
 // Marriott displayed points: one room, per night only when the label says so,
 // otherwise unverified; never a stay total, cash part or room selection.
 if(offer?.productLabel==='Displayed points')changed();
 if(!offer||!['cash','points','cash_points'].includes(offer.payment)||!offer.id||!offer.rateCode||!offer.rateName||!offer.productLabel||!Number.isFinite(Date.parse(offer.capturedAt))||!Array.isArray(offer.rooms)||!offer.rooms.length&&!publicNightly||offer.rooms.some(room=>!room.code||!room.name||!Number.isSafeInteger(room.quantity)||room.quantity<1))changed();
 validateOccupancy(offer.scope?.occupancy);
 if(offer.scope.checkIn!==query.checkIn||offer.scope.checkOut!==query.checkOut||JSON.stringify(offer.scope.occupancy)!==JSON.stringify(query.occupancy)||!['all_rooms_stay','per_room_night','unverified'].includes(offer.scope.unit))changed();
 if(offer.scope.unit==='all_rooms_stay'&&offer.rooms.reduce((sum,room)=>sum+room.quantity,0)!==query.occupancy.length)changed();
 if(offer.payment==='cash'&&!offer.cash||offer.payment==='points'&&!offer.points||offer.payment==='cash_points'&&(!offer.cash||!offer.points||!offer.mixed?.mechanism||!offer.mixed.cashRefundRules||!offer.mixed.pointsRefundRules||!['one-of-multiple','complete'].includes(offer.mixed.splitCoverage)))changed();
 if(offer.cash&&(offer.cash.currency!==query.currency||[offer.cash.amount,offer.cash.total].some(value=>value!==undefined&&(!Number.isFinite(value)||value<0))||offer.cash.total!==undefined&&(offer.scope.unit!=='all_rooms_stay'||offer.cash.mandatoryCharges!=='verified')))changed();
 if(offer.points&&(offer.points.program!==loyaltyPrograms[query.source]||!Number.isSafeInteger(offer.points.amount)||offer.points.amount<0))changed();
}
export function normalizeHotelOffers(query:HotelQuery,hotel:HotelOption,criteria:SearchCriteria={}):HotelOffer[] {
 validateRooms(hotel.rooms??[],query.currency,query);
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
  if(query.payments.includes('cash_points'))for(const quote of room.cashPoints??[]){
   if(query.source!=='ihg'||!fullStay)throw new HotelError('SITE_CHANGED','mixed-scope');
   const offer:HotelOffer={...common,id:JSON.stringify([hotel.code,room.code,'cash_points',quote.rateCode,quote.depositId]),payment:'cash_points',rateCode:quote.rateCode,rateName:quote.rateName,productLabel:quote.productLabel,scope:scope(true),
    cancellation:{description:quote.pointsRefundRules,deadline:quote.cancellationDeadline},points:{program:loyaltyPrograms.ihg,amount:quote.totalPoints},
    cash:{currency:quote.currency,amount:quote.totalCash,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:quote.feeInformation},
    mixed:{mechanism:'Purchase IHG One Rewards points for a Reward Night',cashRefundRules:quote.cashRefundRules,pointsRefundRules:quote.pointsRefundRules,splitCoverage:'one-of-multiple',depositId:quote.depositId,purchaseConsent:quote.consent,pointsPurchased:quote.totalPointsPurchased,pointsRedeemed:quote.totalPointsRedeemed,reservationRefundable:quote.reservationRefundable,cashPurchaseRefundable:false}};
   validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);result.push(offer);
  }
 }
 return result;
}
export function paymentCoverage(query:HotelQuery,hotel:HotelOption):PaymentCoverage {
 const coverage={} as PaymentCoverage;
 for(const payment of ['cash','points','cash_points'] as const){
  if(!query.payments.includes(payment))coverage[payment]={status:'not-requested'};
  else if(payment==='cash_points'){
   if(query.source!=='ihg'){coverage[payment]={status:'unsupported',detail:'Native mixed-payment offers are not implemented for this provider.'};continue;}
   const failed=(hotel.rooms??[]).filter(room=>room.cashPointsCoverage?.status==='error');
   const available=hotel.offers?.some(offer=>offer.payment==='cash_points');
   const uncertain=(hotel.rooms??[]).some(room=>!room.cashPointsCoverage||room.cashPointsCoverage.status==='unverified'||room.cashPointsCoverage.status==='available'&&room.cashPointsCoverage.detail);
   coverage[payment]={status:available?'available':failed.length||hotel.roomsError?'error':'unverified',failureCount:failed.length||(hotel.roomsError?1:undefined),
    detail:failed.length?`${failed.length} room mixed capture(s) failed. ${failed[0]!.name}: ${failed[0]!.cashPointsCoverage!.detail}`:
     hotel.roomsError??(!available||uncertain?'Some mixed-payment availability remains unverified; pure-points availability does not establish mixed availability.':undefined)};
  }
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
  const status=!query.payments.includes(payment)?'not-requested':payment==='cash_points'&&query.source!=='ihg'&&query.source!=='hilton'?'unsupported':statuses.includes('available')?'available':statuses.includes('error')?'error':statuses.length&&statuses.every(status=>status==='checked-unavailable')?'checked-unavailable':statuses.length&&statuses.every(status=>status==='unsupported')?'unsupported':'unverified';
  const failureCount=hotels.reduce((sum,hotel)=>sum+(hotel.paymentCoverage?.[payment].failureCount??(hotel.paymentCoverage?.[payment].status==='error'?1:0)),0);
  // A borrowed per-hotel detail names its hotel; it never describes the whole result.
  const source=hotels.find(hotel=>hotel.paymentCoverage?.[payment].failureCount&&hotel.paymentCoverage[payment].detail)??hotels.find(hotel=>hotel.paymentCoverage?.[payment].detail);
  const detail=source?`${source.name}: ${source.paymentCoverage![payment].detail}`:undefined;
  coverage[payment]={status,failureCount:failureCount||undefined,detail:failureCount&&status==='available'?`Partial failure: ${failureCount} capture(s) failed; available quotes cover only successful reads. ${detail??''}`:detail};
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
 let eligible=rankEligibleOffers(offers,query);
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
function renderMoney(amount:number,currency:string):string {
 const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
 return `${currency} ${amount.toFixed(digits)}`;
}
function renderOfferFees(offer:HotelOffer):string[]{
 const cash=offer.cash;if(!cash)return [];
 const lines:string[]=[],represented=new Set<string>();
 for(const charge of cash.charges.filter(charge=>charge.kind==='FEE'||charge.kind==='TAX'||charge.kind==='TAXES_AND_FEES'||charge.rules.some(rule=>/on fee/i.test(rule.description??'')))){
  const amount=charge.stayAmount===undefined?'amount unverified':`${renderMoney(charge.stayAmount,cash.currency)} per stay`;
  const inclusion=charge.includedInStayTotal===true?(charge.kind==='TAXES_AND_FEES'?'included in quoted after-tax stay amount; mandatory-charge completeness unverified':'already included in total'):charge.includedInStayTotal===false?
   `excluded from provider stay amount${cash.total!==undefined?'; included in displayed total':''}`:'total inclusion unverified';
  lines.push(`${charge.kind==='TAXES_AND_FEES'?'Source taxes-and-fees — ':''}${charge.name}: ${amount}; ${inclusion}.`);
  const rules=new Set<string>();
  for(const rule of charge.rules){const key=feeKey(rule);represented.add(key);if(rules.has(key))continue;rules.add(key);lines.push('Rule: '+renderFeeRule(rule));}
 }
 for(const fee of cash.feeInformation){const key=feeKey(fee);if(represented.has(key))continue;represented.add(key);
  lines.push(`Hotel fee information${offer.payment==='points'||offer.payment==='cash_points'?' (reward applicability unverified)':''}: ${renderFeeRule(fee)}`);
 }
 return lines;
}
export function renderOffer(offer:HotelOffer,indent='',includeMixedRules=true):string {
 const cashPurchase=offer.payment==='cash_points'&&offer.mixed?.cashPurchaseRefundable===false;
 const cashComponent=offer.payment==='points'||offer.payment==='cash_points';
 const nightlyModifier=', from';
 const cash=cashPurchase&&offer.cash?.amount!==undefined?`${renderMoney(offer.cash.amount,offer.cash.currency)} cash purchase; additional reward-stay cash fees unverified`:offer.cash?.total!==undefined?`${renderMoney(offer.cash.total,offer.cash.currency)} ${cashComponent?'cash component':'total'} with taxes/fees`:offer.cash?.amount!==undefined?`${renderMoney(offer.cash.amount,offer.cash.currency)} ${offer.scope.unit==='per_room_night'?'per room/night'+nightlyModifier+'; final stay total unverified':offer.scope.unit==='unverified'?'price unit unverified; final stay total unverified':(cashComponent?'cash component ':'')+'as quoted; final total unverified'}`:offer.cash?'additional cash charges unverified':'';
 const points=offer.points?`${offer.points.amount.toLocaleString('en-US')} ${offer.points.program} points${offer.marriottRoomPoints?' for the stay (as displayed "'+offer.marriottRoomPoints.unitLabel+'"); additional cash taxes/fees unverified':offer.scope.unit==='unverified'?' (price unit unverified); stay total and additional cash fees unverified':''}`:'';
 const cancellation=offer.payment==='cash_points'?`reservation cancellation: ${offer.mixed?.reservationRefundable===true?'refundable subject to terms':offer.mixed?.reservationRefundable===false?'non-refundable':'see provider terms'}${cashPurchase?'; cash purchase non-refundable':offer.cancellation.description?'; '+offer.cancellation.description:''}`:
  offer.cancellation.refundable===true?'refundable':offer.cancellation.refundable===false?'non-refundable':'cancellation unverified';
 const mixed=offer.mixed?' | '+offer.productLabel+'; '+offer.mixed.mechanism+'; '+offer.mixed.splitCoverage+(includeMixedRules?'; cash: '+offer.mixed.cashRefundRules+'; points: '+offer.mixed.pointsRefundRules:'; refund terms as above for this room/rate'):'';
 const summary=`${offer.rooms.length?offer.rooms.map(room=>room.quantity>1?`${room.quantity} × ${room.name}`:room.name).join(' + '):offer.productLabel} | ${offer.payment} | ${[points,cash].filter(Boolean).join(' + ')} | ${cancellation} | ${offer.rateName}${offer.cancellation.deadline?' | '+((offer.marriottRoomPrice||offer.marriottRoomPoints)&&marriottCancellationLabel(offer.cancellation.deadline)||'cancel by '+offer.cancellation.deadline):''}${mixed}`;
 const reportedNightly:string[]=[];
 if(offer.scope.unit==='all_rooms_stay'&&offer.cash?.amount!==undefined&&offer.cash.total===undefined&&offer.cash.taxesIncluded==='included'&&!cashPurchase)reportedNightly.push('Quoted cash '+(cashComponent?'component ':'')+'covers all requested rooms for the full stay and includes tax; additional hotel charges remain unverified.');
 if(offer.cancellation.description)reportedNightly.push('Cancellation policy: '+offer.cancellation.description);
 if(offer.marriottRoomPrice){
  reportedNightly.push('Displayed Marriott "Total Per Room" for the full stay; the provider states "'+offer.marriottRoomPrice.feeStatement+'". No tax or fee breakdown was shown.');
  reportedNightly.push(offer.cancellation.deadline&&marriottTimedDeadline(offer.cancellation.deadline)?'Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated.':'Cancellation deadline is a date only as displayed; time of day and time zone are not stated.');
  reportedNightly.push(offer.marriottRoomPrice.audienceLabel+' as displayed; rate audience and eligibility unverified.');
 }
 if(offer.marriottRoomPoints){
  reportedNightly.push('Displayed Marriott points for the full stay of one room ("'+offer.marriottRoomPoints.unitLabel+'"), read in the site\'s points mode. Any additional cash taxes or fees for this reward stay are unverified; none are taken from the cash rates.');
  reportedNightly.push(offer.marriottRoomPoints.roomMatch==='cash-room'?'Same room type as the cash room rates.':'A different room type from the cash room rates.');
  reportedNightly.push(offer.cancellation.deadline&&marriottTimedDeadline(offer.cancellation.deadline)?'Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated.':'Cancellation deadline is a date only as displayed; time of day and time zone are not stated.');
  reportedNightly.push(offer.marriottRoomPoints.audienceLabel+' as displayed; award eligibility and availability at booking unverified.');
 }
 return [indent+summary,...reportedNightly.map(line=>indent+'  '+line),...renderOfferFees(offer).map(line=>indent+'  '+line)].join('\n');
}

// Repeated native splits share refund terms. Show those terms once per quoted
// room/rate while retaining each alternative's cash/refund description.
export function renderOffers(offers:HotelOffer[],indent=''):string[]{
 const seen=new Set<string>();
 return offers.map(offer=>{
  const key=offer.mixed?JSON.stringify([offer.rooms,offer.rateCode,offer.mixed.cashRefundRules,offer.mixed.pointsRefundRules]):undefined;
  const text=renderOffer(offer,indent,key===undefined||!seen.has(key));if(key!==undefined)seen.add(key);return text;
 });
}
