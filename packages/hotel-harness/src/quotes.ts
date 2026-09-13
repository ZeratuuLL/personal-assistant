import {HotelError} from './errors.js';
import type {CashQuote, RoomOption} from './types.js';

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
export function validateRooms(rooms:RoomOption[],currency?:string):void {
  if(!Array.isArray(rooms))throw new HotelError('SITE_CHANGED','rooms');
  const seen=new Set<string>();
  for(const room of rooms){
    if(!room||typeof room.code!=='string'||!room.code||seen.has(room.code)||typeof room.name!=='string'||!/^[A-Z]{3}$/.test(room.currency))throw new HotelError('SITE_CHANGED','rooms');
    seen.add(room.code);
    if(currency!==undefined&&room.currency!==currency)throw new HotelError('SITE_CHANGED','quote-currency');
    if(room.cashRefundable)validateCashQuote(room.cashRefundable,room.currency,true);
    if(room.cashNonRefundable)validateCashQuote(room.cashNonRefundable,room.currency,false);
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
export const loyaltyPrograms={ihg:'IHG One Rewards',hilton:'Hilton Honors',marriott:'Marriott Bonvoy'} as const;
