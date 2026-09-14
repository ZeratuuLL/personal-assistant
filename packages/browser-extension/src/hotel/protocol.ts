import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
export type {AccountProof};
export const hotelProtocolVersion=11;
export const hotelCapabilities=['hotel-account-v6','hotel-hilton-search-observation-v4','hotel-entry-discovery-v1','hotel-prices-v1','hotel-hilton-recovery-v1'] as const;
export type HotelBrowserSource='hilton';
export type HotelAccountRequest={source:HotelBrowserSource;profile:string}&(
 {action:'attach';salt:string;nonce:string}|{action:'check'|'manual';expected:AccountProof});
export const hotelFailures=['signed-out','identity-mismatch','access-denied','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'] as const;
export type HotelBrowserFailure=typeof hotelFailures[number];
export const hotelAccountStages=['sdk-missing','sdk-missing-reference-page','sdk-missing-login-app','sdk-missing-login-page','sdk-missing-app-shell','login-state-unavailable','login-state-error','sdk-pending','sdk-changed','guest-promise-missing','guest-promise-accessor','guest-promise-non-native','guest-promise-pending','guest-promise-error','guest-promise-changed','member-identity-missing','member-identity-invalid','origin-mismatch','document-discovery','document-changing','scripting-failure','native-config-pending','native-config-unsupported','native-metadata-invalid','native-legacy-unsupported','native-session-missing','native-session-unsupported','native-request-failed','native-response-invalid','native-session-changed','native-awaiting-login','native-human-check-limit'] as const;
export type HotelAccountStage=typeof hotelAccountStages[number];
export type HotelAccountResult={status:'authenticated';proof:AccountProof;confirmation:string|null}|{status:HotelBrowserFailure;stage?:HotelAccountStage};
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
 return hotelFailures.includes(v.status as HotelBrowserFailure)&&(Object.hasOwn(v,'stage')?
  exactKeys(v,['status','stage'])&&hotelAccountStages.includes(v.stage as HotelAccountStage):exactKeys(v,['status']));
}
export function resultMatchesRequest(result:HotelAccountResult,request:HotelAccountRequest):boolean {
 if(!validHotelResult(result)||!validHotelRequest(request))return false;
 if(result.status!=='authenticated')return true;
 return request.action==='attach'?result.proof.salt===request.salt&&result.confirmation===request.nonce:
  result.confirmation===null&&result.proof.salt===request.expected.salt&&result.proof.identityDigest===request.expected.identityDigest;
}
