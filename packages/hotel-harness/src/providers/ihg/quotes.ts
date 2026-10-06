import { HotelError } from '../../errors.js';
import type { HotelQuery, FeeInformation } from '../../types.js';
import type { IhgRewardPoints, IhgRewardMixedOption, IhgRewardOffer } from '../../../../browser-extension/src/hotel/providers/ihg/protocol.js';

export function validateRewardPoints(points:IhgRewardPoints,query:Pick<HotelQuery,'checkIn'|'checkOut'>):void {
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
// Wire validation establishes the bounded native shapes. These checks establish
// reward arithmetic and terms before any canonical price is published.
export function validateMixedOption(option: IhgRewardMixedOption, reward: IhgRewardOffer, query: HotelQuery, fees: FeeInformation[]): void {
 const changed=()=>{throw new HotelError('SITE_CHANGED','mixed-quote');};
 if(!option||typeof option!=='object'||Array.isArray(option))throw new HotelError('SITE_CHANGED','mixed-option');
 if(typeof reward.rateCode!=='string'||!reward.rateCode.trim()||reward.rateCode.length>128||typeof reward.rateName!=='string'||!reward.rateName.trim()||reward.rateName.length>512||
  typeof option.depositId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(option.depositId)||option.currency!==query.currency||!/^[A-Z]{3}$/.test(query.currency)||
  !mixedTerms(option.consent)||!mixedTerms(reward.pointsCash?.nonRefundable)||!mixedTerms(reward.cancellation)||
  !Number.isSafeInteger(option.totalPointsPurchased)||option.totalPointsPurchased<=0||!Number.isSafeInteger(option.totalPointsRedeemed)||option.totalPointsRedeemed<=0||
  !Number.isSafeInteger(option.totalPoints)||option.totalPoints<=0||option.totalPoints+option.totalPointsPurchased!==option.totalPointsRedeemed||reward.pointsOnly?.totalPoints!==option.totalPointsRedeemed||
  !Number.isFinite(option.totalCash)||option.totalCash<0||!Number.isFinite(option.averageDailyCash)||option.averageDailyCash<0||!validMixedFees(fees)||
  reward.refundable!=null&&typeof reward.refundable!=='boolean'||reward.cancellationDeadline!=null&&(typeof reward.cancellationDeadline!=='string'||reward.cancellationDeadline.length>128))changed();
 validateRewardPoints(option,query);
 const nights=(Date.parse(query.checkOut)-Date.parse(query.checkIn))/86400000;
 if(Math.abs(option.averageDailyCash*nights-option.totalCash)>0.02*nights)changed();
}
