import { HotelError } from './errors.js';
import { validateOffer } from './offers.js';
import { distanceScanPolicies,unattemptedHotels,validDistanceScanFacts } from './distance-core.js';
import { validateCriteria } from './request.js';
import type { HotelPriceEvidence,HotelQuery,HotelResult,PaymentCoverage,ProviderNote,SearchCriteria } from './types.js';

export function queryIdentity(query:HotelQuery):string{return JSON.stringify([query.source,query.profile,query.destination,query.checkIn,query.checkOut,query.occupancy,query.currency,[...query.payments].sort()]);}
const fail=(step='hotel-result'):never=>{throw new HotelError('SITE_CHANGED',step);};
const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
function validateCoverage(coverage:PaymentCoverage):void{
 if(!coverage||!exact(coverage,['cash','points','cash_points']))fail();
 for(const kind of ['cash','points','cash_points'] as const){const row=coverage[kind];if(!row||Object.keys(row).some(key=>!['status','detail','failureCount'].includes(key))||!['available','checked-unavailable','unsupported','unverified','error','not-requested'].includes(row.status)||row.detail!==undefined&&typeof row.detail!=='string'||row.failureCount!==undefined&&(!Number.isSafeInteger(row.failureCount)||row.failureCount<0))fail();}
}
function validateNotes(notes:ProviderNote[]):void{if(!Array.isArray(notes)||notes.length>32)fail('hotel-notes');for(const note of notes)if(!note||!exact(note,['code','detail'])||!/^[a-z0-9-]{1,48}$/.test(note.code)||typeof note.detail!=='string'||!note.detail||note.detail.length>2048)fail('hotel-notes');}
function validateRetainedCriteria(criteria:SearchCriteria):void{
 if(!criteria||typeof criteria!=='object'||Array.isArray(criteria)||Object.keys(criteria).some(key=>!['name','brand','maxDistanceKm','limit','roomLimit','budgets'].includes(key)))fail('hotel-criteria');
 try{validateCriteria(criteria);}catch{fail('hotel-criteria');}
}
export function validatePriceEvidence(result:HotelPriceEvidence,query:HotelQuery):void{if(!result||['version','accountContext','accountProvenance','rateAudience','coverage'].some(key=>Object.hasOwn(result,key)))fail('hotel-price-evidence');validatePriceShape(result,query);}
function validatePriceShape(result:HotelPriceEvidence,query:HotelQuery):void{
 if(!result||Object.keys(result).some(key=>!['query','criteria','resolvedDestination','capturedAt','hotels','notes','cached','scan','paymentCoverage','version','accountContext','accountProvenance'].includes(key))||!result.query||!exact(result.query,['source','profile','destination','checkIn','checkOut','occupancy','currency','payments'])||!Array.isArray(result.query.payments)||queryIdentity(result.query)!==queryIdentity(query)||!Array.isArray(result.hotels)||typeof result.capturedAt!=='string'||!Number.isFinite(Date.parse(result.capturedAt))||typeof result.cached!=='boolean')fail();
 validateRetainedCriteria(result.criteria);validateNotes(result.notes);validateCoverage(result.paymentCoverage);
 const seen=new Set<string>();
 for(const hotel of result.hotels){if(!hotel||typeof hotel.code!=='string'||!hotel.code||seen.has(hotel.code)||typeof hotel.name!=='string'||typeof hotel.brand!=='string'||!/^(?:[A-Z]{3}|unknown)$/.test(hotel.currency)||!Array.isArray(hotel.offers)||hotel.offers.length>0&&isoTime(hotel.roomsCapturedAt)===undefined||Object.hasOwn(hotel,'rooms')||['availability','priceBasis','scanned','roomsCached','pointsChecked','pointsError'].some(key=>Object.hasOwn(hotel,key)))fail();seen.add(hotel.code);validateCoverage(hotel.paymentCoverage);const ids=new Set<string>();for(const offer of hotel.offers){validateOffer(offer,query);if(!query.payments.includes(offer.payment)||ids.has(offer.id))fail();ids.add(offer.id);}}
 if(!result.scan||!validDistanceScanFacts(result.scan,distanceScanPolicies[query.source])||result.criteria.maxDistanceKm!==undefined&&result.criteria.maxDistanceKm!==result.scan.maxDistanceKm||unattemptedHotels(result.scan)>0&&query.payments.some(payment=>!result.paymentCoverage[payment].detail?.startsWith('Partial coverage:'))||result.hotels.some(hotel=>typeof hotel.distanceKm!=='number'||!Number.isFinite(hotel.distanceKm)||hotel.distanceKm<0||hotel.distanceKm>result.scan.maxDistanceKm))fail('hotel-capture-counts');
 if(result.hotels.length>result.scan.catalog.withinDistance)fail('hotel-capture-counts');
}
export function validateCommonResult(value:unknown,query:HotelQuery):asserts value is HotelResult{
 const result=value as HotelResult;
 if(!result||result.version!==8||result.accountContext!=='identity-verified'||Object.hasOwn(result,'rateAudience'))fail('hotel-account-attestation');
 validateAccountProvenance(result,query);
 validatePriceShape(result,query);
}

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const profile=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9_-]{1,32}$/.test(value);
function isoTime(value:unknown):number|undefined{if(typeof value!=='string')return;const time=Date.parse(value);if(Number.isFinite(time)&&new Date(time).toISOString()===value)return time;}
function validateAccountProvenance(result:HotelResult,query:HotelQuery):void{
 const proof=result.accountProvenance as unknown;
 if(!record(proof)||proof.source!==query.source||proof.profile!==query.profile||!profile(proof.profile))return fail('hotel-account-attestation');
 if(query.source==='marriott'){
  if(result.cached||!exact(proof,['method','source','profile','transport','bindingEstablishedAt','provedBefore','provedAfter'])||proof.method!=='same-source-identity-proof'||!record(proof.transport)||!exact(proof.transport,['source','profile'])||proof.transport.source!=='hilton'||!profile(proof.transport.profile))return fail('hotel-account-attestation');
  const before=isoTime(proof.provedBefore),after=isoTime(proof.provedAfter),captured=isoTime(result.capturedAt),established=proof.bindingEstablishedAt;
  if(before===undefined||after===undefined||captured===undefined||!Number.isSafeInteger(established)||Number(established)<=0||Number(established)>before||before>captured||captured>after||!Array.isArray(result.hotels))return fail('hotel-account-attestation');
  const windowStart=before,windowEnd=after;
  for(const hotel of result.hotels){if(!record(hotel)||!Array.isArray(hotel.offers))return fail('hotel-account-attestation');if(hotel.offers.length>0&&hotel.roomsCapturedAt===undefined)return fail('hotel-account-attestation');if(hotel.roomsCapturedAt!==undefined){const time=isoTime(hotel.roomsCapturedAt);if(time===undefined||time<windowStart||time>windowEnd)return fail('hotel-account-attestation');}for(const offer of hotel.offers){if(!record(offer))return fail('hotel-account-attestation');const time=isoTime(offer.capturedAt);if(time===undefined||time<windowStart||time>windowEnd)return fail('hotel-account-attestation');}}
  return;
 }
 if(!exact(proof,['capturedAt','method','profile','source'])||isoTime(proof.capturedAt)===undefined||proof.capturedAt!==result.capturedAt)return fail('hotel-account-attestation');
 const method=result.cached&&query.source==='hilton'?'account-bound-historical-capture':'in-operation-identity-proof';
 if(proof.method!==method||result.cached&&query.source!=='hilton')fail('hotel-account-attestation');
 for(const hotel of result.hotels){
  if(hotel.offers.length>0&&hotel.roomsCapturedAt===undefined)fail('hotel-account-attestation');
  if(hotel.roomsCapturedAt!==undefined&&(isoTime(hotel.roomsCapturedAt)===undefined||hotel.roomsCapturedAt!==proof.capturedAt))fail('hotel-account-attestation');
  for(const offer of hotel.offers)if(isoTime(offer.capturedAt)===undefined||offer.capturedAt!==proof.capturedAt)fail('hotel-account-attestation');
 }
}
