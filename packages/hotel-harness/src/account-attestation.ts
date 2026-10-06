import {HotelError} from './errors.js';
import type {HotelAccountProvenance,HotelQuery,HotelResult} from './types.js';

const resultKeys=new Set(['version','accountContext','accountProvenance','rateAudience','query','resolvedDestination','capturedAt','hotels','coverage','cached','scan','paymentCoverage']);
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function exact(value:unknown,keys:string[]):value is Record<string,unknown>{
 return record(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function isoTime(value:unknown):number|undefined {
 if(typeof value!=='string')return;
 const time=Date.parse(value);
 if(Number.isFinite(time)&&new Date(time).toISOString()===value)return time;
}
function profile(value:unknown):value is string{return typeof value==='string'&&/^[a-z0-9_-]{1,32}$/.test(value);}

// This validates the account boundary, not the independent provider offer/query
// contract. Callers still validate the complete result before returning prices.
export function validHotelAccountAttestation(result:unknown,query:HotelQuery):boolean {
 if(!record(result)||Object.keys(result).some(key=>!resultKeys.has(key))||result.version!==7||result.accountContext!=='identity-verified'||result.rateAudience!=='unverified'||result.cached!==false)return false;
 if(!query||!['hyatt','marriott'].includes(query.source)||!profile(query.profile)||!record(result.query)||result.query.source!==query.source||result.query.profile!==query.profile)return false;
 const provenance=result.accountProvenance;
 if(!exact(provenance,['method','source','profile','transport','bindingEstablishedAt','provedBefore','provedAfter'])||provenance.method!=='same-source-identity-proof'||provenance.source!==query.source||provenance.profile!==query.profile||!exact(provenance.transport,['source','profile'])||provenance.transport.source!=='hilton'||!profile(provenance.transport.profile))return false;
 const before=isoTime(provenance.provedBefore),after=isoTime(provenance.provedAfter),established=provenance.bindingEstablishedAt;
 if(before===undefined||after===undefined||typeof established!=='number'||!Number.isSafeInteger(established)||established<=0||established>before||before>after)return false;
 const captured=(value:unknown)=>{const time=isoTime(value);return time!==undefined&&time>=before&&time<=after;};
 if(!captured(result.capturedAt)||!Array.isArray(result.hotels))return false;
 for(const hotel of result.hotels){
  if(!record(hotel)||Object.hasOwn(hotel,'roomsCapturedAt')&&!captured(hotel.roomsCapturedAt)||!Array.isArray(hotel.offers))return false;
  for(const offer of hotel.offers){
   if(!record(offer)||!captured(offer.capturedAt))return false;
   if(Object.hasOwn(offer,'nativePrice')&&(!record(offer.nativePrice)||offer.nativePrice.rateAudience!=='unverified'))return false;
  }
 }
 if(Object.hasOwn(result,'scan')){
  if(!record(result.scan))return false;
  if(Object.hasOwn(result.scan,'captures')&&(!Array.isArray(result.scan.captures)||result.scan.captures.some(capture=>!record(capture)||!captured(capture.capturedAt))))return false;
 }
 return true;
}

function accountAttestationError():HotelError {
 const error=new HotelError('SITE_CHANGED','hotel-account-attestation');
 error.message='The result did not match the completed account-proof window. No prices are released; inspect the account-attestation diagnostic.';
 return error;
}

// Only the connector's completed before/after proof may supply provenance.
// Pure price normalization deliberately retains its unattested v6 contract.
export function attestHotelResult(raw:HotelResult,provenance:HotelAccountProvenance):HotelResult {
 if(!raw||raw.version!==6||raw.accountContext!=='identity-unverified'||Object.hasOwn(raw,'accountProvenance')||typeof raw.coverage!=='string')throw accountAttestationError();
 const result:HotelResult={...structuredClone(raw),version:7,accountContext:'identity-verified',accountProvenance:structuredClone(provenance)};
 if(!validHotelAccountAttestation(result,raw.query))throw accountAttestationError();
 result.coverage=result.coverage.replaceAll('Identity and rate audience unverified.','Rate audience unverified.').replaceAll('identity and rate audience unverified.','rate audience unverified.')+
  ` Account identity verified for ${provenance.profile} before and after retrieval; member/public rate audience unverified.`;
 return result;
}
