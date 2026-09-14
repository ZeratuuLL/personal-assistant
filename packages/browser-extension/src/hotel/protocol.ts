import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
export type {AccountProof};
export const hotelProtocolVersion=2;
export const hotelCapabilities=['hotel-account-v1','hotel-hilton-search-observation-v1'] as const;
export type HotelBrowserSource='hilton';
export type HotelAccountRequest={source:HotelBrowserSource;profile:string}&(
 {action:'attach';salt:string;nonce:string}|{action:'check'|'manual';expected:AccountProof});
export const hotelFailures=['signed-out','identity-mismatch','access-denied','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'] as const;
export type HotelBrowserFailure=typeof hotelFailures[number];
export type HotelAccountResult={status:'authenticated';proof:AccountProof;confirmation:string|null}|{status:HotelBrowserFailure};
export interface HotelOperationOutcome {result:HotelAccountResult;cleanupComplete:boolean}
export type HotelProgress='login-required'|'account-confirmation';
export const hex64=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function validHotelRequest(value:unknown):value is HotelAccountRequest {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if(v.source!=='hilton'||typeof v.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(v.profile))return false;
 if(v.action==='attach')return exactKeys(v,['source','profile','action','salt','nonce'])&&hex64(v.salt)&&hex64(v.nonce);
 return (v.action==='check'||v.action==='manual')&&exactKeys(v,['source','profile','action','expected'])&&validProof(v.expected);
}
export function validHotelResult(value:unknown):value is HotelAccountResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if(v.status==='authenticated')return exactKeys(v,['status','proof','confirmation'])&&validProof(v.proof)&&(v.confirmation===null||hex64(v.confirmation));
 return exactKeys(v,['status'])&&hotelFailures.includes(v.status as HotelBrowserFailure);
}
export function resultMatchesRequest(result:HotelAccountResult,request:HotelAccountRequest):boolean {
 if(!validHotelResult(result)||!validHotelRequest(request))return false;
 if(result.status!=='authenticated')return true;
 return request.action==='attach'?result.proof.salt===request.salt&&result.confirmation===request.nonce:
  result.confirmation===null&&result.proof.salt===request.expected.salt&&result.proof.identityDigest===request.expected.identityDigest;
}
