import {hotelAccountStages,type HotelAccountStage} from './protocol.js';
import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {validHiltonNativePriceInput,validHiltonNativePriceResult,type HiltonNativePriceInput,type HiltonNativePriceResult,type HiltonNativePriceReason} from './native-prices-types.js';
import {hiltonCatalogFailureReasons,hiltonCatalogContinuityReasons,hiltonCatalogLandings,type HiltonCatalogLanding,type HiltonCatalogFailureReason,type HiltonCatalogHotel,type HiltonCatalogProgress} from './native-catalog.js';
export type HiltonPriceQuery=Omit<HiltonNativePriceInput,'ctyhocn'|'timeoutMs'>&{destination:string};
export interface HiltonPriceRequest {source:'hilton';profile:string;action:'search-prices-v1';expected:AccountProof;query:HiltonPriceQuery;scanLimit:number;name:string|null;brand:string|null}
export interface HiltonPricedHotel extends HiltonCatalogHotel {prices:HiltonNativePriceResult}
export const pricePhases=['initialization','initial-account','catalog','booking','pricing','final-account','completed','cleanup'] as const;
export const priceStatuses=['complete','partial','signed-out','identity-mismatch','access-denied','rate-limited','challenge','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed','destination-unverified'] as const;
export interface HiltonPriceResult {kind:'hotel-prices-v1';status:typeof priceStatuses[number];phase:typeof pricePhases[number];proof:AccountProof;query:HiltonPriceQuery;observedAt:number;resolvedDestination:string|null;hotels:HiltonPricedHotel[];catalogCount:number;plannedHotels:number;requestCount:number;bounded:true;nativeFailure:{status:string;phase:string;reason?:HiltonNativePriceReason}|null;accountStage:HotelAccountStage|null;catalogProgress?:HiltonCatalogProgress|null;catalogFailure?:HiltonCatalogFailureReason|null;catalogLanding?:HiltonCatalogLanding|null}
export const priceResponseLimit=256*1024;
const text=(v:unknown,n:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=n&&!/[\x00-\x1f\x7f]/.test(v);
// One-room strategies may read up to two further fit room types after an empty one,
// and each one-room cash strategy may make two further payment-total reads after a
// final guarantee rejects a candidate of unknown refundability.
export function nativeRequestBound(q:HiltonPriceQuery):number{const one=q.occupancy.length===1,cash=q.payments.includes('cash')?2:0,strategies=cash+(q.payments.some(p=>p==='points'||p==='cash_points')?1:0);return strategies*(2*q.occupancy.length+1+(one?2:0))+(one?cash*2:0)+(q.payments.includes('cash_points')?1:0)+(q.payments.includes('points')?1:0);}
export function validHiltonPriceRequest(v:unknown):v is HiltonPriceRequest {
 if(!exactKeys(v,['source','profile','action','expected','query','scanLimit','name','brand'])||v.source!=='hilton'||v.action!=='search-prices-v1'||typeof v.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(v.profile)||!validProof(v.expected)||!Number.isInteger(v.scanLimit)||Number(v.scanLimit)<1||Number(v.scanLimit)>30||v.name!==null&&!text(v.name,128)||v.brand!==null&&!text(v.brand,128))return false;
 const q=v.query;if(!exactKeys(q,['destination','checkIn','checkOut','occupancy','currency','payments'])||!text(q.destination,75))return false;
 const {destination,...native}=q;
 return validHiltonNativePriceInput({...native,ctyhocn:'MIABVHX'})&&nativeRequestBound(q as HiltonPriceQuery)<=60;
}
export function priceResultMatchesRequest(v:unknown,req:HiltonPriceRequest):v is HiltonPriceResult {
 const base=['kind','status','phase','proof','query','observedAt','resolvedDestination','hotels','catalogCount','plannedHotels','requestCount','bounded','nativeFailure','accountStage'];
 if(!validHiltonPriceRequest(req)||!exactKeys(v,[...base,...v&&typeof v==='object'&&'catalogProgress'in v?['catalogProgress']:[],...v&&typeof v==='object'&&'catalogFailure'in v?['catalogFailure']:[],...v&&typeof v==='object'&&'catalogLanding'in v?['catalogLanding']:[]])||v.kind!=='hotel-prices-v1'||!priceStatuses.includes(v.status as any)||!pricePhases.includes(v.phase as any)||JSON.stringify(v.proof)!==JSON.stringify(req.expected)||JSON.stringify(v.query)!==JSON.stringify(req.query)||!Number.isSafeInteger(v.observedAt)||Number(v.observedAt)<=0||v.bounded!==true||v.resolvedDestination!==null&&!text(v.resolvedDestination,256)||!Array.isArray(v.hotels)||v.hotels.length>10||[v.catalogCount,v.plannedHotels,v.requestCount].some(n=>!Number.isSafeInteger(n)||Number(n)<0)||Number(v.catalogCount)>20||Number(v.plannedHotels)>Math.min(10,req.scanLimit,Number(v.catalogCount),Math.floor(120/nativeRequestBound(req.query)))||v.hotels.length>Number(v.plannedHotels)||Number(v.requestCount)>120||v.catalogProgress!==undefined&&v.catalogProgress!==null&&(!['fetch-sent','response-received'].includes(String(v.catalogProgress))||v.phase!=='catalog'||['complete','partial'].includes(String(v.status)))||v.catalogFailure!==undefined&&v.catalogFailure!==null&&(!hiltonCatalogFailureReasons.includes(v.catalogFailure as any)||v.phase!=='catalog'||['complete','partial'].includes(String(v.status))))return false;
 if(v.accountStage!==null&&(!hotelAccountStages.includes(v.accountStage as any)||!['initial-account','final-account'].includes(String(v.phase))||['complete','partial'].includes(String(v.status))))return false;
 if(v.phase==='catalog'&&!['complete','partial'].includes(String(v.status))&&(v.catalogFailure===undefined||v.catalogFailure===null))return false;
 // Optional (absent in older results): a landing class only beside a finite continuity reason.
 if(v.catalogLanding!==undefined&&v.catalogLanding!==null&&(!hiltonCatalogLandings.includes(v.catalogLanding as any)||v.phase!=='catalog'||['complete','partial'].includes(String(v.status))||!hiltonCatalogContinuityReasons.includes(v.catalogFailure as any)))return false;
 if(v.nativeFailure!==null&&(!(exactKeys(v.nativeFailure,['status','phase'])||exactKeys(v.nativeFailure,['status','phase','reason']))||['complete','partial','unavailable','unsupported'].includes(String(v.nativeFailure.status))||!validHiltonNativePriceResult({...v.nativeFailure,requestCount:0,cacheOrigin:null,quotes:[],coverage:[]})))return false;
 if(!['complete','partial'].includes(String(v.status))&&(v.hotels.length||v.resolvedDestination!==null&&v.status!=='destination-unverified'))return false;
 if(['complete','partial'].includes(String(v.status))&&v.phase!=='completed')return false;
 let total=0;const seen=new Set<string>();
 for(const h of v.hotels){
  if(!exactKeys(h,['code','name','brand','address','open','reservationEnabled','prices'])||typeof h.code!=='string'||!/^[A-Z0-9]{5,8}$/.test(h.code)||seen.has(h.code)||!text(h.name,256)||!text(h.brand,128)||typeof h.address!=='string'||h.address.length>1024||h.open!==null&&typeof h.open!=='boolean'||h.reservationEnabled!==null&&typeof h.reservationEnabled!=='boolean'||!validHiltonNativePriceResult(h.prices,{ctyhocn:h.code,checkIn:req.query.checkIn,checkOut:req.query.checkOut,occupancy:req.query.occupancy,currency:req.query.currency,payments:req.query.payments}))return false;
  seen.add(h.code);total+=h.prices.requestCount;
  for(const quote of h.prices.quotes)if(quote.ctyhocn!==h.code||quote.checkIn!==req.query.checkIn||quote.checkOut!==req.query.checkOut||quote.cash.currency!==req.query.currency||JSON.stringify(quote.occupancy)!==JSON.stringify(req.query.occupancy)||!req.query.payments.includes(quote.payment))return false;
 }
 return total===v.requestCount&&new TextEncoder().encode(JSON.stringify(v)).byteLength<=priceResponseLimit;
}
