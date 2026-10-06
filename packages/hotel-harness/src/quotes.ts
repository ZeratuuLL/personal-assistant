import {HotelError} from './errors.js';
import type {CashQuote,CashPointsQuote,HotelQuery,RewardPointsAmount,RoomOption} from './types.js';

const amountFields=['averageNightly','stayTotal','averageNightlyBase','averageNightlyWithFees','averageNightlyWithTaxes','stayTotalWithTaxes'] as const;
const inclusion=['included','excluded','unverified'];
const allIncluded=(quote:CashQuote)=>quote.taxesIncluded==='included'&&quote.feesIncluded==='included';
// Absence is not zero. Reject missing cancellation classification, invalid
// currencies and amounts, and empty quotes before caching/rendering.
// The provider is responsible for establishing the evidence behind each amount.
export function validateCashQuote(quote:CashQuote,currency:string,refundable:boolean):void {
  if(!quote || !/^[A-Z]{3}$/.test(currency) || quote.currency!==currency || quote.refundable!==refundable ||
     !inclusion.includes(quote.taxesIncluded) || !inclusion.includes(quote.feesIncluded) ||
     !Array.isArray(quote.charges) || !Array.isArray(quote.feeInformation) ||
     !amountFields.some(field=>quote[field]!==undefined) ||
     amountFields.some(field=>quote[field]!==undefined && (typeof quote[field]!=='number'||!Number.isFinite(quote[field])||(quote[field] as number)<0)))throw new HotelError('SITE_CHANGED','cash-quote');
  if((quote.stayTotalWithTaxes!==undefined||quote.averageNightlyWithTaxes!==undefined)&&!allIncluded(quote)||
     quote.averageNightlyWithFees!==undefined&&quote.feesIncluded!=='included')throw new HotelError('SITE_CHANGED','cash-inclusion');
  if(quote.charges.some(charge=>!['FEE','TAX'].includes(charge.kind)||!Array.isArray(charge.rules)||
     ![true,false,'unverified'].includes(charge.includedInStayTotal)||
     charge.stayAmount!==undefined && (!Number.isFinite(charge.stayAmount)||charge.stayAmount<0)))throw new HotelError('SITE_CHANGED','cash-charges');
}
export function validateRewardPoints(points:RewardPointsAmount,query:Pick<HotelQuery,'checkIn'|'checkOut'>):void {
 const nights=(Date.parse(query.checkOut)-Date.parse(query.checkIn))/86400000;
 if(!Number.isSafeInteger(nights)||nights<1||!points||!Number.isSafeInteger(points.totalPoints)||points.totalPoints<=0||
  !Number.isFinite(points.averageDailyPoints)||points.averageDailyPoints<0||Math.abs(points.averageDailyPoints*nights-points.totalPoints)>nights||
  !Array.isArray(points.daily)||points.daily.length!==nights||points.daily.some((day,i)=>!day||day.stayDate!==new Date(Date.parse(query.checkIn)+i*86400000).toISOString().slice(0,10)||!Number.isSafeInteger(day.points)||day.points<0)||
  points.daily.reduce((sum,day)=>sum+day.points,0)!==points.totalPoints)throw new HotelError('SITE_CHANGED','reward-points');
}
export const mixedTerms=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=8192&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
function validMixedFees(value:unknown):boolean {
 return Array.isArray(value)&&value.every(fee=>fee&&typeof fee==='object'&&typeof fee.name==='string'&&fee.name.trim().length>0&&fee.name.length<=512&&
  (fee.description===undefined||mixedTerms(fee.description))&&
  ['frequency','unit','computation'].every(field=>fee[field]===undefined||typeof fee[field]==='string'&&fee[field].length<=128)&&
  Array.isArray(fee.values)&&fee.values.every((amount:unknown)=>typeof amount==='string'&&amount.length<=1024)&&
  (fee.currency===undefined||typeof fee.currency==='string'&&/^[A-Z]{3}$/.test(fee.currency))&&
  (fee.paidAtHotel===undefined||typeof fee.paidAtHotel==='boolean'));
}
export function validateCashPointsQuote(quote:CashPointsQuote,currency:string,query?:Pick<HotelQuery,'checkIn'|'checkOut'>):void {
 const changed=()=>{throw new HotelError('SITE_CHANGED','mixed-quote');};
 if(!quote||typeof quote.rateCode!=='string'||!quote.rateCode.trim()||quote.rateCode.length>128||typeof quote.rateName!=='string'||!quote.rateName.trim()||quote.rateName.length>512||
  !Number.isSafeInteger(quote.rewardOfferIndex)||quote.rewardOfferIndex<0||typeof quote.depositId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(quote.depositId)||quote.productLabel!=='Points + Cash'||quote.currency!==currency||!/^[A-Z]{3}$/.test(currency)||
  !mixedTerms(quote.consent)||!mixedTerms(quote.cashRefundRules)||!mixedTerms(quote.pointsRefundRules)||
  !Number.isSafeInteger(quote.totalPointsPurchased)||quote.totalPointsPurchased<=0||!Number.isSafeInteger(quote.totalPointsRedeemed)||quote.totalPointsRedeemed<=0||
  !Number.isSafeInteger(quote.totalPoints)||quote.totalPoints<=0||quote.totalPoints+quote.totalPointsPurchased!==quote.totalPointsRedeemed||quote.redemption?.totalPoints!==quote.totalPointsRedeemed||
  !Number.isFinite(quote.totalCash)||quote.totalCash<0||!Number.isFinite(quote.averageDailyCash)||quote.averageDailyCash<0||
  quote.additionalCashCharges!=='unverified'||!validMixedFees(quote.feeInformation)||quote.reservationRefundable!==undefined&&typeof quote.reservationRefundable!=='boolean'||
  quote.cancellationDeadline!==undefined&&(typeof quote.cancellationDeadline!=='string'||quote.cancellationDeadline.length>128))changed();
 const start=query?.checkIn??quote.daily?.[0]?.stayDate;
 const startTime=typeof start==='string'?Date.parse(start):NaN;
 if(!Number.isFinite(startTime)||!Array.isArray(quote.daily)||!quote.daily.length)changed();
 const stay=query??{checkIn:start!,checkOut:new Date(startTime+quote.daily.length*86400000).toISOString().slice(0,10)};
 validateRewardPoints(quote,stay);validateRewardPoints(quote.redemption,stay);
 const nights=(Date.parse(stay.checkOut)-Date.parse(stay.checkIn))/86400000;
 if(Math.abs(quote.averageDailyCash*nights-quote.totalCash)>0.02*nights)changed();
}
export function validateRooms(rooms:RoomOption[],currency?:string,query?:HotelQuery):void {
  if(!Array.isArray(rooms))throw new HotelError('SITE_CHANGED','rooms');
  const seen=new Set<string>();
  for(const room of rooms){
    if(!room||typeof room.code!=='string'||!room.code||seen.has(room.code)||typeof room.name!=='string'||!/^[A-Z]{3}$/.test(room.currency))throw new HotelError('SITE_CHANGED','rooms');
    seen.add(room.code);
    if(currency!==undefined&&room.currency!==currency)throw new HotelError('SITE_CHANGED','quote-currency');
    if(room.cashRefundable)validateCashQuote(room.cashRefundable,room.currency,true);
    if(room.cashNonRefundable)validateCashQuote(room.cashNonRefundable,room.currency,false);
    if(room.cashPointsCoverage!==undefined&&(!room.cashPointsCoverage||!['available','unverified','error'].includes(room.cashPointsCoverage.status)||room.cashPointsCoverage.detail!==undefined&&!mixedTerms(room.cashPointsCoverage.detail)))throw new HotelError('SITE_CHANGED','mixed-coverage');
    if(room.cashPoints!==undefined){
      if(!Array.isArray(room.cashPoints)||room.cashPoints.length<1||room.cashPoints.length>100||room.cashPointsCoverage?.status!=='available')throw new HotelError('SITE_CHANGED','mixed-coverage');
      const identities=new Set<string>(),perOffer=new Map<number,{count:number;evidence:string}>();
      for(const quote of room.cashPoints){
        validateCashPointsQuote(quote,room.currency,query);
        const key=JSON.stringify([quote.rateCode,quote.depositId]);
        if(identities.has(key))throw new HotelError('SITE_CHANGED','mixed-identity');identities.add(key);
        const evidence=JSON.stringify([quote.rateCode,quote.redemption,quote.cashRefundRules,quote.pointsRefundRules,quote.reservationRefundable,quote.cancellationDeadline]);
        const group=perOffer.get(quote.rewardOfferIndex);
        if(group&&group.evidence!==evidence)throw new HotelError('SITE_CHANGED','mixed-offer-evidence');
        const count=(group?.count??0)+1;if(count>20)throw new HotelError('SITE_CHANGED','mixed-count');
        perOffer.set(quote.rewardOfferIndex,{count,evidence});
      }
    }else if(room.cashPointsCoverage?.status==='available')throw new HotelError('SITE_CHANGED','mixed-coverage');
    if(room.points && (!Number.isSafeInteger(room.points.totalPoints)||room.points.totalPoints<=0||!Number.isFinite(room.points.averageNightlyPoints)||room.points.averageNightlyPoints<0||!Array.isArray(room.points.feeInformation)))throw new HotelError('SITE_CHANGED','points-quote');
  }
}
export function renderCashQuote(quote:CashQuote):string {
  const prices:string[]=[];
  if(quote.averageNightlyWithFees!==undefined)prices.push(`${quote.currency} ${quote.averageNightlyWithFees.toFixed(2)}/night including fees before taxes`);
  else if(quote.averageNightlyWithTaxes!==undefined)prices.push(`${quote.currency} ${quote.averageNightlyWithTaxes.toFixed(2)}/night with taxes/fees`);
  else if(quote.averageNightlyBase!==undefined)prices.push(`${quote.currency} ${quote.averageNightlyBase.toFixed(2)}/night base rate; taxes/fees additional or unverified`);
  if(quote.stayTotalWithTaxes!==undefined)prices.push(`${prices.length?'':quote.currency+' '}${quote.stayTotalWithTaxes.toFixed(2)} total with taxes/fees`);
  if(quote.averageNightly!==undefined)prices.push(`${quote.currency} ${quote.averageNightly.toFixed(2)}/night as displayed`);
  if(quote.stayTotal!==undefined)prices.push(`${quote.currency} ${quote.stayTotal.toFixed(2)} ${allIncluded(quote)?'total with taxes/fees':'per stay as displayed'}`);
  if(quote.averageNightly!==undefined||quote.stayTotal!==undefined)prices.push(`taxes ${quote.taxesIncluded}; fees ${quote.feesIncluded}`);
  if(quote.stayTotalWithTaxes===undefined&&!(quote.stayTotal!==undefined&&allIncluded(quote)))prices.push('final total with taxes/fees unverified');
  return prices.join('; ')+`.${quote.memberRate?' Member rate.':''}${quote.refundable&&quote.cancellationDeadline?` Cancel by ${quote.cancellationDeadline} hotel local time.`:''}`;
}

// These adapters do not establish exchange values between loyalty programs.
export const loyaltyPrograms={ihg:'IHG One Rewards',hilton:'Hilton Honors',marriott:'Marriott Bonvoy',hyatt:'World of Hyatt'} as const;
