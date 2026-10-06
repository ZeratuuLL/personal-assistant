import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';

// v4: a non-recognized account document reports a fixed reason stage.
// v5: a uniquely matched, collapsed account menu may be opened once.
// v6: signed-out requires the unique header account menu's canonical wording.
// v7: an observed banner + navigation "Sign In or Join" button is a second,
// negative-only signed-out variant.
// v8: the account proof is the site's own read-only member-profile endpoint, read
// from the owned account-overview document (`profile.full.accountNumber`); the
// loyalty page and its header controls are no longer used for proof.
// v9: a non-JSON profile response names a fixed response-shape reason.
// v10: an untyped profile response is read under the same strict checks; only a
// validated account yields proof, and its `profile:null` is never signed-out.
// v11: the member-profile reader runs in the page's MAIN world, so its one GET
// uses the site's ordinary fetch context; every document pin stays ISOLATED.
// v12: bounded member-profile requests per pinned document: an explicit HTTP
// refusal (including the new 429 reason) stops after one GET, and a response
// anomaly gets at most one more GET at least 3 s later.
export const hyattAccountVersion=12;
export const hyattAccountUrl='https://www.hyatt.com/profile/en-US/account-overview';
// The exact URL the overview layout navigates to when the profile response has no
// profile. The route alone is never signed-out evidence: only an explicit
// `profile: null` from the same endpoint, read twice in that document, is.
export const hyattAccountSignInUrl='https://www.hyatt.com/en-US/member/sign-in?returnUrl='+encodeURIComponent(hyattAccountUrl);
// Fixed, read-only, same-origin endpoint the overview layout itself calls.
export const hyattAccountProfileUrl='https://www.hyatt.com/profile/api/member/profile';
// Developer `account-structure` probe only (legacy loyalty page).
export const hyattLoyaltyUrl='https://www.hyatt.com/loyalty/en-US';
export type HyattAccountRoute='account'|'sign-in';
export function hyattAccountRoute(url:unknown):HyattAccountRoute|undefined {return url===hyattAccountUrl?'account':url===hyattAccountSignInUrl?'sign-in':undefined;}
export interface HyattAccountCheckRequest {source:'hyatt';profile:string;action:'check';expected:AccountProof}
export interface HyattAccountAttachRequest {source:'hyatt';profile:string;action:'attach';salt:string}
export interface HyattAccountManualCheckRequest {source:'hyatt';profile:string;action:'manual-check';expected:AccountProof}
export interface HyattAccountManualAttachRequest {source:'hyatt';profile:string;action:'manual-attach';salt:string}
export type HyattAccountManualRequest=HyattAccountManualCheckRequest|HyattAccountManualAttachRequest;
export type HyattAccountRequest=HyattAccountCheckRequest|HyattAccountAttachRequest|HyattAccountManualRequest;
export type HyattAccountProgress='login-required';
export const hyattAccountHumanTimeoutMs=15*60*1000;
export function manualHyattAccountRequest(request:HyattAccountRequest):request is HyattAccountManualRequest{return request.action==='manual-check'||request.action==='manual-attach';}
export type HyattAccountCheckResult=
 |{status:'authenticated';proof:AccountProof}
 |{status:'signed-out'|'identity-mismatch'|'challenge'|'access-denied'|'site-changed'|'browser-required'|'permission-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';stage?:string};

export function validHyattAccountCheckRequest(value:unknown):value is HyattAccountCheckRequest {
 return exactKeys(value,['source','profile','action','expected'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action==='check'&&validProof(value.expected);
}
export function validHyattAccountAttachRequest(value:unknown):value is HyattAccountAttachRequest {
 return exactKeys(value,['source','profile','action','salt'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action==='attach'&&typeof value.salt==='string'&&/^[a-f0-9]{64}$/.test(value.salt);
}
export function validHyattAccountRequest(value:unknown):value is HyattAccountRequest {
 if(validHyattAccountCheckRequest(value)||validHyattAccountAttachRequest(value))return true;
 if(!value||typeof value!=='object')return false;const v=value as Record<string,unknown>;
 if(v.action==='manual-check')return validHyattAccountCheckRequest({...v,action:'check'});
 if(v.action==='manual-attach')return validHyattAccountAttachRequest({...v,action:'attach'});
 return false;
}
export function validHyattAccountCheckResult(value:unknown):value is HyattAccountCheckResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;const v=value as Record<string,unknown>;
 if(v.status==='authenticated')return exactKeys(v,['status','proof'])&&validProof(v.proof);
 const statuses=['signed-out','identity-mismatch','challenge','access-denied','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'];
 const stage=Object.hasOwn(v,'stage');return exactKeys(v,['status',...(stage?['stage']:[])])&&statuses.includes(String(v.status))&&(!stage||typeof v.stage==='string'&&/^[a-z0-9-]{1,64}$/.test(v.stage));
}
export function hyattAccountCheckMatches(value:unknown,request:HyattAccountRequest):value is HyattAccountCheckResult {
 if(!validHyattAccountRequest(request)||!validHyattAccountCheckResult(value))return false;
 if(value.status!=='authenticated')return true;
 if(request.action==='attach'||request.action==='manual-attach')return value.proof.salt===request.salt;
 return value.proof.salt===request.expected.salt&&value.proof.identityDigest===request.expected.identityDigest;
}
