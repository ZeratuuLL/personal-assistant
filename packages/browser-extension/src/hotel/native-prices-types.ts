export type HiltonNativePayment = 'cash'|'points'|'cash_points';
export type HiltonNativePriceStrategy = 'cash-refundable'|'cash-nonrefundable'|'points'|'cash_points';
export interface HiltonNativePriceInput {
 ctyhocn:string;
 checkIn:string;
 checkOut:string;
 occupancy:{adults:number;childAges:number[]}[];
 currency:string;
 payments:HiltonNativePayment[];
 timeoutMs?:number;
}
export type HiltonNativePricePhase = 'validation'|'configuration'|'session'|'shop-availability'|'room-rates'|'payment-totals'|'mixed-totals'|'completed';
export type HiltonNativePriceStatus = 'complete'|'partial'|'unavailable'|'unsupported'|'invalid-input'|'config-unsupported'|'session-required'|'account-changed'|'access-denied'|'rate-limited'|'challenge'|'site-changed'|'timeout'|'network-error'|'query-unverified'|'oversized';
export const hiltonNativePriceReasons=['response-metadata','malformed-json','malformed-envelope','graphql-errors','property-echo'] as const;
export type HiltonNativePriceReason=typeof hiltonNativePriceReasons[number];
export const hiltonNativeValidationReasons=['totals-shape','room-count','currency','cash-total','cash-reconciliation','points-total','add-ons','room-selection','room-metadata','occupancy','confidential-cash','retail-rate','cancellation','payment-amounts','policy-text','fee-details','room-name','base-award-unverified'] as const;
export type HiltonNativeValidationReason=typeof hiltonNativeValidationReasons[number];
export type HiltonNativeRedemptionKind='missing'|'null'|'empty'|'string'|'other';
export type HiltonNativeValidationEvidence={
 kind:'room-selection';failingIndex:number;
 selected:{roomTypeCode:string|null;ratePlanCode:string|null}[];
 returned:{roomTypeCode:string|null;ratePlanCode:string|null;nestedRoomTypeCode:string|null;nestedRatePlanCode:string|null;nativeLinkage?:{currentRedemptionKind:HiltonNativeRedemptionKind;counterpartPresent:boolean;counterpartRatePlanCode:string|null;counterpartRedemptionKind:HiltonNativeRedemptionKind}}[];
}|{
 kind:'cancellation';desiredRefundable:boolean;aggregateRefundable:boolean|null;
 selectedRefundable:(boolean|null)[];nonRefundable:boolean|null;isAfterCxlDeadline:boolean|null;
};
export interface HiltonNativePriceRoom {
 roomTypeCode:string;roomTypeName:string;ratePlanCode:string;ratePlanName:string;
 adults:number;childAges:number[];
}
export interface HiltonNativePriceQuote {
 payment:HiltonNativePayment;
 strategy:HiltonNativePriceStrategy;
 ctyhocn:string;checkIn:string;checkOut:string;
 occupancy:{adults:number;childAges:number[]}[];
 scope:'all_rooms_stay';
 rooms:HiltonNativePriceRoom[];
 cash:{currency:string;totalMinor:number;totalMajor:number;currencyExponent:number;taxes:number|null;serviceCharges:number|null;mandatoryFees:'verified'|'unverified';serviceChargeDetails:{description:string;amount:number}[];
  /** Present only when every selected rate plan explicitly flags service charges and taxes as included. Absent means unverified, never excluded. */
  serviceChargesIncluded?:'included'};
 points:number;
 cancellation:{refundable:boolean|null;descriptions:string[]};
 mixed?:{mechanism:'hilton-points-and-money';splitCoverage:'one-of-multiple';roomAllocations:('points-and-money'|'cash')[]};
}
export interface HiltonNativePriceResult {
 status:HiltonNativePriceStatus;
 reason?:HiltonNativePriceReason;
 phase:HiltonNativePricePhase;
 requestCount:number;
 cacheOrigin:'existing'|'ephemeral'|null;
 quotes:HiltonNativePriceQuote[];
 coverage:{strategy:HiltonNativePriceStrategy;status:'quoted'|'unavailable'|'unverified'|'unsupported';reason?:HiltonNativePriceReason;validationReason?:HiltonNativeValidationReason;validationEvidence?:HiltonNativeValidationEvidence}[];
}

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,required:string[],optional:string[]=[]):boolean=>required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const integer=(v:unknown,min:number,max=Number.MAX_SAFE_INTEGER):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const code=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(v)&&!/[0-9]{8,}/.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const occupancy=(v:unknown):v is HiltonNativePriceInput['occupancy']=>Array.isArray(v)&&v.length>=1&&v.length<=9&&v.every(r=>object(r)&&exact(r,['adults','childAges'])&&integer(r.adults,1,8)&&Array.isArray(r.childAges)&&r.childAges.length<=6&&r.childAges.every(a=>integer(a,0,17)));
const strategies=['cash-refundable','cash-nonrefundable','points','cash_points'];
const payments=['cash','points','cash_points'];

function validValidationEvidence(e:unknown,reason:unknown,strategy:string,expectedRooms?:number):boolean {
 if(reason!=='room-selection'&&reason!=='cancellation'||reason==='cancellation'&&!['cash-refundable','cash-nonrefundable'].includes(strategy))return false;
 if(!object(e)||e.kind!==reason)return false;
 const tri=(v:unknown):v is boolean|null=>v===null||typeof v==='boolean';
 const safe=(v:unknown)=>v===null||code(v);
 const linkage=(v:unknown)=>object(v)&&exact(v,['currentRedemptionKind','counterpartPresent','counterpartRatePlanCode','counterpartRedemptionKind'])&&typeof v.currentRedemptionKind==='string'&&['missing','null','empty','string','other'].includes(v.currentRedemptionKind)&&typeof v.counterpartPresent==='boolean'&&safe(v.counterpartRatePlanCode)&&typeof v.counterpartRedemptionKind==='string'&&['missing','null','empty','string','other'].includes(v.counterpartRedemptionKind);
 if(e.kind==='room-selection'){
  if(!exact(e,['kind','failingIndex','selected','returned'])||!Array.isArray(e.selected)||e.selected.length<1||e.selected.length>9||!Array.isArray(e.returned)||e.returned.length!==e.selected.length||expectedRooms!==undefined&&e.selected.length!==expectedRooms||!integer(e.failingIndex,0,e.selected.length-1))return false;
  return e.selected.every(r=>object(r)&&exact(r,['roomTypeCode','ratePlanCode'])&&safe(r.roomTypeCode)&&safe(r.ratePlanCode))&&e.returned.every(r=>object(r)&&exact(r,['roomTypeCode','ratePlanCode','nestedRoomTypeCode','nestedRatePlanCode'],['nativeLinkage'])&&safe(r.roomTypeCode)&&safe(r.ratePlanCode)&&safe(r.nestedRoomTypeCode)&&safe(r.nestedRatePlanCode)&&(!Object.hasOwn(r,'nativeLinkage')||linkage(r.nativeLinkage)));
 }
 if(!exact(e,['kind','desiredRefundable','aggregateRefundable','selectedRefundable','nonRefundable','isAfterCxlDeadline'])||e.desiredRefundable!==(strategy==='cash-refundable')||!tri(e.aggregateRefundable)||!tri(e.nonRefundable)||!tri(e.isAfterCxlDeadline)||!Array.isArray(e.selectedRefundable)||e.selectedRefundable.length<1||e.selectedRefundable.length>9||expectedRooms!==undefined&&e.selectedRefundable.length!==expectedRooms||!e.selectedRefundable.every(tri))return false;
 const derived=e.nonRefundable===true||e.isAfterCxlDeadline===true?false:e.nonRefundable===false&&e.isAfterCxlDeadline===false?true:null;
 return e.aggregateRefundable===derived&&e.aggregateRefundable!==e.desiredRefundable;
}

export function validHiltonNativePriceInput(value:unknown):value is HiltonNativePriceInput {
 if(!object(value)||!exact(value,['ctyhocn','checkIn','checkOut','occupancy','currency','payments'],['timeoutMs']))return false;
 return typeof value.ctyhocn==='string'&&/^[A-Z0-9]{5,12}$/.test(value.ctyhocn)&&date(value.checkIn)&&date(value.checkOut)&&value.checkOut>value.checkIn&&occupancy(value.occupancy)&&typeof value.currency==='string'&&/^[A-Z]{3}$/.test(value.currency)&&Array.isArray(value.payments)&&value.payments.length>=1&&value.payments.length<=3&&new Set(value.payments).size===value.payments.length&&value.payments.every(p=>typeof p==='string'&&payments.includes(p))&&(!Object.hasOwn(value,'timeoutMs')||integer(value.timeoutMs,1,240000));
}

/** Validates the untrusted MAIN-world boundary, including complete-room scope. */
export function validHiltonNativePriceResult(value:unknown,expected?:HiltonNativePriceInput):value is HiltonNativePriceResult {
 if(expected!==undefined&&!validHiltonNativePriceInput(expected))return false;
 if(!object(value)||!exact(value,['status','phase','requestCount','cacheOrigin','quotes','coverage'],['reason']))return false;
 const statuses=['complete','partial','unavailable','unsupported','invalid-input','config-unsupported','session-required','account-changed','access-denied','rate-limited','challenge','site-changed','timeout','network-error','query-unverified','oversized'];
 const phases=['validation','configuration','session','shop-availability','room-rates','payment-totals','mixed-totals','completed'];
 if(typeof value.status!=='string'||!statuses.includes(value.status)||typeof value.phase!=='string'||!phases.includes(value.phase)||!integer(value.requestCount,0,60)||![null,'existing','ephemeral'].includes(value.cacheOrigin as null|string)||!Array.isArray(value.quotes)||value.quotes.length>4||!Array.isArray(value.coverage)||value.coverage.length>4)return false;
 try{if(JSON.stringify(value).length>65536)return false;}catch{return false;}
 if(!['complete','partial','timeout'].includes(value.status)&&value.quotes.length!==0)return false;
 if(['complete','partial','unavailable','unsupported'].includes(value.status)&&value.phase!=='completed')return false;
 if(value.status==='complete'&&value.quotes.length===0)return false;
 if(Object.hasOwn(value,'reason')&&(value.status!=='query-unverified'||!['shop-availability','room-rates','payment-totals','mixed-totals'].includes(value.phase)||!hiltonNativePriceReasons.includes(value.reason as HiltonNativePriceReason)))return false;
 const seen=new Set<string>();
 for(const entry of value.coverage){
  if(!object(entry)||!exact(entry,['strategy','status'],['reason','validationReason','validationEvidence'])||typeof entry.strategy!=='string'||!strategies.includes(entry.strategy)||seen.has(entry.strategy)||!['quoted','unavailable','unverified','unsupported'].includes(String(entry.status)))return false;
  if(Object.hasOwn(entry,'reason')&&Object.hasOwn(entry,'validationReason'))return false;
  if(Object.hasOwn(entry,'reason')&&(!['points','cash_points'].includes(entry.strategy)||entry.status!=='unverified'||!['partial','timeout'].includes(value.status)||value.quotes.length===0||!hiltonNativePriceReasons.includes(entry.reason as HiltonNativePriceReason)))return false;
  if(Object.hasOwn(entry,'validationReason')&&(entry.status!=='unverified'||!['partial','timeout'].includes(value.status)||!hiltonNativeValidationReasons.includes(entry.validationReason as HiltonNativeValidationReason)||entry.validationReason==='base-award-unverified'&&entry.strategy!=='cash_points'))return false;
  if(Object.hasOwn(entry,'validationEvidence')&&(entry.status!=='unverified'||!['partial','timeout'].includes(value.status)||!validValidationEvidence(entry.validationEvidence,entry.validationReason,entry.strategy,expected?.occupancy.length)))return false;
  seen.add(entry.strategy);
 }
 if(value.coverage.some(e=>object(e)&&e.validationReason==='base-award-unverified')&&value.coverage.some(e=>object(e)&&e.strategy==='points'&&e.status==='quoted'))return false;
 if(expected){const requested=[...expected.payments.includes('cash')?['cash-refundable','cash-nonrefundable']:[],...expected.payments.includes('points')?['points']:[],...expected.payments.includes('cash_points')?['cash_points']:[]];if(requested.length!==seen.size||requested.some(s=>!seen.has(s)))return false;}
 const quoteStrategies=new Set<string>();
 for(const q of value.quotes){
  if(!object(q)||!exact(q,['payment','strategy','ctyhocn','checkIn','checkOut','occupancy','scope','rooms','cash','points','cancellation'],['mixed'])||!payments.includes(String(q.payment))||!strategies.includes(String(q.strategy))||typeof q.strategy!=='string'||quoteStrategies.has(q.strategy)||q.scope!=='all_rooms_stay'||!occupancy(q.occupancy)||!date(q.checkIn)||!date(q.checkOut)||q.checkOut<=q.checkIn||typeof q.ctyhocn!=='string'||!/^[A-Z0-9]{5,12}$/.test(q.ctyhocn))return false;
  quoteStrategies.add(q.strategy);
  if(q.payment!==(q.strategy.startsWith('cash-')?'cash':q.strategy))return false;
  if(!Array.isArray(q.rooms)||q.rooms.length!==q.occupancy.length)return false;
  for(let i=0;i<q.rooms.length;i++){
   const r=q.rooms[i],o=q.occupancy[i];
   if(!object(r)||!o||!exact(r,['roomTypeCode','roomTypeName','ratePlanCode','ratePlanName','adults','childAges'])||!code(r.roomTypeCode)||!code(r.ratePlanCode)||!text(r.roomTypeName,180)||!text(r.ratePlanName,180)||r.adults!==o.adults||JSON.stringify(r.childAges)!==JSON.stringify(o.childAges))return false;
  }
  const c=q.cash;
  if(!object(c)||!exact(c,['currency','totalMinor','totalMajor','currencyExponent','taxes','serviceCharges','mandatoryFees','serviceChargeDetails'],['serviceChargesIncluded'])||Object.hasOwn(c,'serviceChargesIncluded')&&c.serviceChargesIncluded!=='included'||typeof c.currency!=='string'||!/^[A-Z]{3}$/.test(c.currency)||!integer(c.currencyExponent,0,4)||!integer(c.totalMinor,0)||!amount(c.totalMajor)||Math.abs(c.totalMajor*10**c.currencyExponent-c.totalMinor)>1.000001||!(c.taxes===null||amount(c.taxes))||!(c.serviceCharges===null||amount(c.serviceCharges))||!['verified','unverified'].includes(String(c.mandatoryFees))||!Array.isArray(c.serviceChargeDetails)||c.serviceChargeDetails.length>40||!c.serviceChargeDetails.every(d=>object(d)&&exact(d,['description','amount'])&&text(d.description,512)&&amount(d.amount)))return false;
  try{if(new Intl.NumberFormat('en',{style:'currency',currency:c.currency}).resolvedOptions().maximumFractionDigits!==c.currencyExponent)return false;}catch{return false;}
  if(!integer(q.points,0)||q.payment==='cash'&&q.points!==0||q.payment==='points'&&q.points===0||q.payment==='cash_points'&&(q.points===0||c.totalMinor===0))return false;
  const cancel=q.cancellation;
  if(!object(cancel)||!exact(cancel,['refundable','descriptions'])||![true,false,null].includes(cancel.refundable as boolean|null)||!Array.isArray(cancel.descriptions)||cancel.descriptions.length>20||!cancel.descriptions.every(d=>text(d,512)))return false;
  if(q.strategy==='cash-refundable'&&cancel.refundable!==true||q.strategy==='cash-nonrefundable'&&cancel.refundable!==false)return false;
  if(q.payment==='cash_points'){
   if(!object(q.mixed)||!exact(q.mixed,['mechanism','splitCoverage','roomAllocations'])||q.mixed.mechanism!=='hilton-points-and-money'||q.mixed.splitCoverage!=='one-of-multiple'||!Array.isArray(q.mixed.roomAllocations)||q.mixed.roomAllocations.length!==q.rooms.length||!Array.from(q.mixed.roomAllocations).every(a=>a==='points-and-money'||a==='cash')||!q.mixed.roomAllocations.includes('points-and-money'))return false;
  }else if(Object.hasOwn(q,'mixed'))return false;
  if(!value.coverage.some(e=>object(e)&&e.strategy===q.strategy&&e.status==='quoted'))return false;
  if(expected&&(q.ctyhocn!==expected.ctyhocn||q.checkIn!==expected.checkIn||q.checkOut!==expected.checkOut||c.currency!==expected.currency||JSON.stringify(q.occupancy)!==JSON.stringify(expected.occupancy)||!expected.payments.includes(q.payment as HiltonNativePayment)))return false;
 }
 if(value.coverage.some(e=>object(e)&&e.status==='quoted'&&!quoteStrategies.has(String(e.strategy))))return false;
 if(value.status==='complete'&&value.coverage.some(e=>object(e)&&e.status!=='quoted'))return false;
 return true;
}
