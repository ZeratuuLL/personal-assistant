import type {HotelQuery} from './search.js';
import {HotelError} from './session.js';

export interface FeeInformation {
  name: string; description?: string; frequency?: string; unit?: string;
  computation?: string; values: string[]; currency?: string; paidAtHotel?: boolean;
}
export interface Charge {
  name: string; kind: 'FEE'|'TAX'; stayAmount: number;
  includedInBase: boolean; includedInStayTotal: true; rules: FeeInformation[];
}
export interface CashQuote {
  rateCode: string; rateName: string; averageNightlyBase: number; averageNightlyWithFees: number;
  averageNightlyWithTaxes: number; stayTotalWithTaxes: number; refundable: boolean;
  memberRate: boolean; charges: Charge[]; cancellation?: string; cancellationDeadline?: string;
}
export interface PointsQuote {
  rateCode: string; rateName: string; totalPoints: number; averageNightlyPoints: number;
  refundable?: boolean; cancellation?: string; cancellationDeadline?: string;
  additionalCashCharges: 'unverified'; feeInformation: FeeInformation[];
}
export interface RoomOption {
  code: string; name: string; description: string; currency: string;
  cashRefundable?: CashQuote; cashNonRefundable?: CashQuote; points?: PointsQuote;
}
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
export function parseRooms(payload: any, hotelCode: string, query: HotelQuery): RoomOption[] {
  if (payload?.startDate !== query.checkIn || payload?.endDate !== query.checkOut || !Array.isArray(payload.hotels)) throw new HotelError('SITE_CHANGED');
  const hotels = payload.hotels.filter((h:any)=>h.hotelMnemonic === hotelCode);
  if (hotels.length !== 1) throw new HotelError('SITE_CHANGED');
  const hotel = hotels[0];
  if (!Array.isArray(hotel.productDefinitions) || !Array.isArray(hotel.rateDetails?.offers) || !Array.isArray(hotel.ratePlanDefinitions) || !/^[A-Z]{3}$/.test(hotel.propertyCurrency ?? '')) throw new HotelError('SITE_CHANGED');
  const products = new Map<string,any>(hotel.productDefinitions.map((p:any)=>[p.inventoryTypeCode,p]));
  const plans = new Map<string,any>(hotel.ratePlanDefinitions.map((p:any)=>[p.code,p]));
  const definitions:any[]=Array.isArray(hotel.rateDetails.feeTaxDefinitions)?hotel.rateDetails.feeTaxDefinitions:[];
  const rooms = new Map<string,RoomOption>();
  const nights = (Date.parse(query.checkOut)-Date.parse(query.checkIn))/86400000;
  for (const offer of hotel.rateDetails.offers) {
    const plan = plans.get(offer.ratePlanCode);
    if (!plan || offer.availableStatus !== 'AVAILABLE' || !roomOnly(plan,offer)) continue;
    const main = offer.productUses?.filter((p:any)=>p.isMainProduct);
    if (!Array.isArray(main) || main.length !== 1) continue;
    const product = main[0], definition = products.get(product.inventoryTypeCode);
    if (!definition?.isAvailable || !definition.isDisplayable || definition.productCode !== 'SR') continue;
    if (product.period?.start !== query.checkIn || product.period?.end !== query.checkOut || product.quantity !== 1 ||
        product.guestCounts?.filter((g:any)=>g.guestType==='ADULT').reduce((sum:number,g:any)=>sum+g.count,0) !== query.adults ||
        product.guestCounts?.some((g:any)=>g.guestType!=='ADULT' && g.count>0) || typeof definition.inventoryTypeName!=='string') throw new HotelError('SITE_CHANGED');
    const room: RoomOption = rooms.get(product.inventoryTypeCode) ?? {code:product.inventoryTypeCode,name:definition.inventoryTypeName.trim(),description:definition.description ?? '',currency:hotel.propertyCurrency};
    const rateName=plan.additionalDescriptions?.longRateName ?? plan.name ?? offer.ratePlanCode;
    const cancellation=typeof offer.policies?.cancellationNoShow?.description==='string'?offer.policies.cancellationNoShow.description:undefined;
    const cancellationDeadline=offer.policies?.cancellationNoShow?.deadline?.dateTime;
    const refundable=typeof offer.policies?.isRefundable==='boolean'?offer.policies.isRefundable:undefined;
    if (plan.isRewardNight || offer.rewardNights) {
      const points=offer.rewardNights?.pointsOnly;
      if (!points) continue;
      if (!Number.isInteger(points.totalPoints) || points.totalPoints<=0 || !Number.isFinite(points.averageDailyPoints) || Math.abs(points.averageDailyPoints*nights-points.totalPoints)>nights ||
          !Array.isArray(points.daily) || points.daily.length!==nights ||
          points.daily.some((d:any,i:number)=>d.stayDate!==new Date(Date.parse(query.checkIn)+i*86400000).toISOString().slice(0,10) || !Number.isInteger(d.points) || d.points<0) ||
          points.daily.reduce((sum:number,d:any)=>sum+d.points,0)!==points.totalPoints) throw new HotelError('SITE_CHANGED');
      if (!room.points || points.totalPoints<room.points.totalPoints) room.points={rateCode:offer.ratePlanCode,rateName,totalPoints:points.totalPoints,averageNightlyPoints:points.averageDailyPoints,refundable,cancellation,cancellationDeadline,additionalCashCharges:'unverified',feeInformation:definitions.filter(d=>d.otaCodeType==='FEE'||d.parentTaxIds?.length).map(feeInformation)};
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
      const quote:CashQuote={rateCode:offer.ratePlanCode,rateName,averageNightlyBase:base,averageNightlyWithFees:withFees,averageNightlyWithTaxes:afterTax,stayTotalWithTaxes:stay,charges:charges(total,definitions),memberRate:plan.isLoyaltyIdRequired===true,refundable,cancellation,cancellationDeadline};
      const key=refundable?'cashRefundable':'cashNonRefundable';
      if(!room[key]||stay<room[key]!.stayTotalWithTaxes)room[key]=quote;
    }
    rooms.set(room.code,room);
  }
  const cheapest=(room:RoomOption)=>Math.min(room.cashRefundable?.stayTotalWithTaxes??Infinity,room.cashNonRefundable?.stayTotalWithTaxes??Infinity);
  return [...rooms.values()].sort((a,b)=>Number(Boolean(b.points))-Number(Boolean(a.points)) || cheapest(a)-cheapest(b) || a.name.localeCompare(b.name));
}
