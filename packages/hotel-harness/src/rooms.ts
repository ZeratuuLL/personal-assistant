import {assertProviderQuerySupported} from './provider-query.js';
import type {HotelQuery} from './types.js';
import {HotelError} from './errors.js';
import {validateRewardPoints,validateCashPointsQuote} from './quotes.js';

export type {FeeInformation, Charge, CashQuote, PointsQuote, RoomOption} from './types.js';
import type {FeeInformation,Charge,CashQuote,CashPointsQuote,RewardPointsAmount,RoomOption} from './types.js';
function money(value: unknown): number {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d+(?:\.\d+)?$/.test(String(value)) || !Number.isFinite(Number(value))) throw new HotelError('SITE_CHANGED');
  return Number(value);
}
export function roomOnly(plan: any, offer:any): boolean {
  const text=[plan.name,plan.providerDescription,plan.additionalDescriptions?.longRateName].filter(Boolean).join(' ').replace(/no breakfast|without breakfast|breakfast not included/gi,'');
  return !plan.isPackage && !/breakfast|dinner|meal|parking package|bonus points/i.test(text) &&
    !offer.productUses?.some((p:any)=>!p.isMainProduct && p.quantity>0);
}
function feeInformation(definition:any): FeeInformation {
  return {name:definition.name ?? 'Hotel charge',description:definition.formattedDescription,
    frequency:definition.chargeFrequency,unit:definition.chargeUnit,computation:definition.computationType,
    values:Array.isArray(definition.values)?definition.values.map((v:any)=>String(v.value)):[],
    currency:definition.currency,paidAtHotel:definition.isPaidAtHotel};
}
function charges(total:any, definitions:any[]): Charge[] {
  if (!Array.isArray(total.feeTaxSubTotals)) return [];
  return total.feeTaxSubTotals.flatMap((subtotal:any)=>{
    if(!['FEE','TAX'].includes(subtotal.otaCodeType) || typeof subtotal.isIncludedInRate!=='boolean')throw new HotelError('SITE_CHANGED');
    const groups=Array.isArray(subtotal.feeTaxGroups)&&subtotal.feeTaxGroups.length?subtotal.feeTaxGroups:[{amount:subtotal.amount,feeTaxDefIds:[]}];
    if(Math.abs(groups.reduce((sum:number,g:any)=>sum+money(g.amount),0)-money(subtotal.amount))>0.02)throw new HotelError('SITE_CHANGED');
    return groups.map((group:any)=>{
      const rules=definitions.filter(d=>group.feeTaxDefIds?.includes(d.id)).map(feeInformation);
      return {name:rules.map(r=>r.name).join(' + ') || (subtotal.otaCodeType==='FEE'?'Hotel fees':'Taxes'),
        kind:subtotal.otaCodeType,stayAmount:money(group.amount),includedInBase:subtotal.isIncludedInRate,
        includedInStayTotal:true as const,rules};
    });
  });
}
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
// One native IHG Reward Night offer, shared by the room-page parser and the
// ordinary extension projection. Pure points must pass the reward arithmetic;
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
export function parseRooms(payload: any, hotelCode: string, query: HotelQuery): RoomOption[] {
  assertProviderQuerySupported(query);
  if (payload?.startDate !== query.checkIn || payload?.endDate !== query.checkOut || !Array.isArray(payload.hotels)) throw new HotelError('SITE_CHANGED');
  const hotels = payload.hotels.filter((h:any)=>h.hotelMnemonic === hotelCode);
  if (hotels.length !== 1) throw new HotelError('SITE_CHANGED');
  const hotel = hotels[0];
  if(hotel.propertyCurrency!==query.currency)throw new HotelError('SITE_CHANGED','quote-currency');
  if (!Array.isArray(hotel.productDefinitions) || !Array.isArray(hotel.rateDetails?.offers) || !Array.isArray(hotel.ratePlanDefinitions) || !/^[A-Z]{3}$/.test(hotel.propertyCurrency ?? '')) throw new HotelError('SITE_CHANGED');
  const products = new Map<string,any>(hotel.productDefinitions.map((p:any)=>[p.inventoryTypeCode,p]));
  const plans = new Map<string,any>(hotel.ratePlanDefinitions.map((p:any)=>[p.code,p]));
  const definitions:any[]=Array.isArray(hotel.rateDetails.feeTaxDefinitions)?hotel.rateDetails.feeTaxDefinitions:[];
  const rooms = new Map<string,RoomOption>();
  const nights = (Date.parse(query.checkOut)-Date.parse(query.checkIn))/86400000;
  for (const [rewardOfferIndex,offer] of hotel.rateDetails.offers.entries()) {
    const plan = plans.get(offer.ratePlanCode);
    if (!plan || offer.availableStatus !== 'AVAILABLE' || !roomOnly(plan,offer)) continue;
    const main = offer.productUses?.filter((p:any)=>p.isMainProduct);
    if (!Array.isArray(main) || main.length !== 1) continue;
    const product = main[0], definition = products.get(product.inventoryTypeCode);
    if (!definition?.isAvailable || !definition.isDisplayable || definition.productCode !== 'SR') continue;
    if (product.period?.start !== query.checkIn || product.period?.end !== query.checkOut || product.quantity !== 1 ||
        product.guestCounts?.filter((g:any)=>g.guestType==='ADULT').reduce((sum:number,g:any)=>sum+g.count,0) !== query.occupancy[0]!.adults ||
        product.guestCounts?.some((g:any)=>g.guestType!=='ADULT' && g.count>0) || typeof definition.inventoryTypeName!=='string') throw new HotelError('SITE_CHANGED');
    const room: RoomOption = rooms.get(product.inventoryTypeCode) ?? {code:product.inventoryTypeCode,name:definition.inventoryTypeName.trim(),description:definition.description ?? '',currency:hotel.propertyCurrency};
    const rateName=plan.additionalDescriptions?.longRateName ?? plan.name ?? offer.ratePlanCode;
    const cancellation=typeof offer.policies?.cancellationNoShow?.description==='string'?offer.policies.cancellationNoShow.description:undefined;
    const cancellationDeadline=offer.policies?.cancellationNoShow?.deadline?.dateTime;
    const refundable=typeof offer.policies?.isRefundable==='boolean'?offer.policies.isRefundable:undefined;
    if (plan.isRewardNight || offer.rewardNights) {
      if(!applyIhgRewardOffer(room,{rateCode:offer.ratePlanCode,rateName,refundable,cancellation,cancellationDeadline,rewardOfferIndex,pointsOnly:offer.rewardNights?.pointsOnly,pointsCash:offer.rewardNights?.pointsCash},query,definitions.filter(d=>d.otaCodeType==='FEE'||d.parentTaxIds?.length).map(feeInformation)))continue;
    } else {
      if (plan.areAmountsConfidential || refundable===undefined) continue;
      if (product.rates?.pricingFrequency !== 'PER_NIGHT' || product.rates?.pricingMethod !== 'PER_PRODUCT') throw new HotelError('SITE_CHANGED');
      const total=offer.totalRate;
      const base=money(total?.average?.baseAmount),afterTax=money(total?.average?.amountAfterTax),stay=money(total?.amountAfterTax);
      let withFees:number;
      if(total?.average?.basePlusExcludedFeesAmount!==undefined)withFees=money(total.average.basePlusExcludedFeesAmount);
      else {
        if(!Array.isArray(total?.feeTaxSubTotals))throw new HotelError('SITE_CHANGED');
        const fees=total.feeTaxSubTotals.filter((f:any)=>f.otaCodeType==='FEE'&&f.isIncludedInRate===false).reduce((sum:number,f:any)=>sum+money(f.amount),0);
        withFees=Math.round((base+fees/nights)*100)/100;
      }
      if(Math.abs(stay-afterTax*nights)>0.02*nights||withFees<base||afterTax+0.02<withFees)throw new HotelError('SITE_CHANGED');
      const quote:CashQuote={currency:hotel.propertyCurrency,taxesIncluded:'included',feesIncluded:'included',feeInformation:definitions.filter(d=>d.otaCodeType==='FEE'||d.parentTaxIds?.length).map(feeInformation),rateCode:offer.ratePlanCode,rateName,averageNightlyBase:base,averageNightlyWithFees:withFees,averageNightlyWithTaxes:afterTax,stayTotalWithTaxes:stay,charges:charges(total,definitions),memberRate:plan.isLoyaltyIdRequired===true,refundable,cancellation,cancellationDeadline};
      const key=refundable?'cashRefundable':'cashNonRefundable';
      if(!room[key]||stay<(room[key]!.stayTotalWithTaxes??Infinity))room[key]=quote;
    }
    rooms.set(room.code,room);
  }
  const cheapest=(room:RoomOption)=>Math.min(room.cashRefundable?.stayTotalWithTaxes??Infinity,room.cashNonRefundable?.stayTotalWithTaxes??Infinity);
  return [...rooms.values()].sort((a,b)=>Number(Boolean(b.points))-Number(Boolean(a.points)) || cheapest(a)-cheapest(b) || a.name.localeCompare(b.name));
}
