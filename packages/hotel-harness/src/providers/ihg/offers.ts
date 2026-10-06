import { HotelError } from '../../errors.js';
import { offerEligibility,validateOffer } from '../../offers.js';
import { loyaltyPrograms } from '../../sources.js';
import type { HotelOffer,HotelOption,HotelQuery,PaymentCoverage,SearchCriteria } from '../../types.js';
import { validateRooms } from './quotes.js';
import type { CashQuote,RoomOption } from './types.js';
export type IhgHotelEvidence = Omit<HotelOption,'offers'|'paymentCoverage'> & {rooms:RoomOption[];offers?:HotelOffer[];paymentCoverage?:PaymentCoverage};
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
export function normalizeHotelOffers(query:HotelQuery,hotel:IhgHotelEvidence,criteria:SearchCriteria={}):HotelOffer[] {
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
export function paymentCoverage(query:HotelQuery,hotel:IhgHotelEvidence):PaymentCoverage {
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
