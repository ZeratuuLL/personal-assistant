import type {HotelQuery} from './types.js';
import {HotelError} from './errors.js';
import {validateRewardPoints,validateCashPointsQuote} from './quotes.js';

export type {FeeInformation, Charge, CashQuote, PointsQuote, RoomOption} from './types.js';
import type {FeeInformation,CashPointsQuote,RewardPointsAmount,RoomOption} from './types.js';
function mixedError(room:RoomOption,step:string):void {
 delete room.cashPoints;
 room.cashPointsCoverage={status:'error',detail:`IHG Points & Cash could not be verified (${step}). Use independently returned cash or pure-points rates; refresh if the provider updates its offers.`};
}
function appendMixed(room:RoomOption,block:any,redemption:RewardPointsAmount|undefined,query:HotelQuery,metadata:{rateCode:string;rateName:string;pointsRefundRules?:string;reservationRefundable?:boolean;cancellationDeadline?:string;feeInformation:FeeInformation[];rewardOfferIndex:number}):void {
 if(room.cashPointsCoverage?.status==='error')return;
 if(block===undefined||block===null||typeof block==='object'&&!Array.isArray(block)&&(block.options===undefined||Array.isArray(block.options)&&block.options.length===0)){
  room.cashPointsCoverage={status:room.cashPoints?.length?'available':'unverified',detail:'Mixed-payment availability is unverified for at least one returned reward rate; pure-points availability does not establish Points & Cash availability.'};return;
 }
 try{
  if(typeof block!=='object'||Array.isArray(block)||!Array.isArray(block.options)||block.options.length>20)throw new HotelError('SITE_CHANGED','mixed-options');
  // This refund condition is shared by every option in this native reward offer.
  const cashRefundRules=block.nonRefundable;
  const incoming:CashPointsQuote[]=block.options.map((option:any)=>{
   if(!option||typeof option!=='object'||Array.isArray(option))throw new HotelError('SITE_CHANGED','mixed-option');
   const quote:CashPointsQuote={...metadata,pointsRefundRules:metadata.pointsRefundRules!,productLabel:'Points + Cash',depositId:option.depositId,
    currency:option.currency,totalPoints:option.totalPoints,averageDailyPoints:option.averageDailyPoints,daily:option.daily,
    totalCash:option.totalCash,averageDailyCash:option.averageDailyCash,totalPointsPurchased:option.totalPointsPurchased,totalPointsRedeemed:option.totalPointsRedeemed,
    redemption:redemption!,consent:option.consent,cashRefundRules,additionalCashCharges:'unverified'};
   validateCashPointsQuote(quote,room.currency,query);
   // Persist only the validated daily proof fields, not unrelated provider data.
   quote.daily=quote.daily.map(day=>({stayDate:day.stayDate,points:day.points}));
   quote.redemption={totalPoints:quote.redemption.totalPoints,averageDailyPoints:quote.redemption.averageDailyPoints,daily:quote.redemption.daily.map(day=>({stayDate:day.stayDate,points:day.points}))};
   return quote;
  });
  const combined=[...room.cashPoints??[],...incoming],identities=new Set<string>();
  if(combined.length>100)throw new HotelError('SITE_CHANGED','mixed-room-limit');
  for(const quote of combined){const identity=JSON.stringify([quote.rateCode,quote.depositId]);if(identities.has(identity))throw new HotelError('SITE_CHANGED','mixed-identity');identities.add(identity);}
  room.cashPoints=combined;room.cashPointsCoverage={status:'available',detail:room.cashPointsCoverage?.detail};
 }catch(error){mixedError(room,error instanceof HotelError?error.step??'mixed-data':'mixed-data');}
}
// One native IHG Reward Night offer from the ordinary extension projection. Pure points must pass the reward arithmetic;
// Points & Cash is applied only when requested. Invalid pure points throw when
// mixed was not requested and otherwise mark only this room's mixed capture.
// Returns false when the offer contributed nothing to the room.
export interface IhgRewardOfferInput {rateCode:string;rateName:string;refundable?:boolean;cancellation?:string;cancellationDeadline?:string;rewardOfferIndex:number;pointsOnly?:RewardPointsAmount;pointsCash?:unknown}
export function applyIhgRewardOffer(room:RoomOption,offer:IhgRewardOfferInput,query:HotelQuery,fees:FeeInformation[]):boolean {
  const points=offer.pointsOnly;
  const mixedRequested=query.payments.includes('cash_points');
  if(points){
    try{validateRewardPoints(points,query);}catch(error){
      if(!mixedRequested)throw error;
      mixedError(room,'pure-points-prerequisite');return true;
    }
    if (!room.points || points.totalPoints<room.points.totalPoints) room.points={rateCode:offer.rateCode,rateName:offer.rateName,totalPoints:points.totalPoints,averageNightlyPoints:points.averageDailyPoints,refundable:offer.refundable,cancellation:offer.cancellation,cancellationDeadline:offer.cancellationDeadline,additionalCashCharges:'unverified',feeInformation:fees};
  }
  if(mixedRequested)appendMixed(room,offer.pointsCash,points,query,{rateCode:offer.rateCode,rateName:offer.rateName,pointsRefundRules:offer.cancellation,reservationRefundable:offer.refundable,cancellationDeadline:offer.cancellationDeadline,rewardOfferIndex:offer.rewardOfferIndex,feeInformation:fees});
  else if(!points)return false;
  return true;
}
