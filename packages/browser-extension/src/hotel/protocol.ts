import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelProtocolVersion} from './protocol-version.js';
export type {AccountProof};
export {hotelProtocolVersion};
// Additive negotiation: v4 includes IHG account proof, saved-credential
// recovery and durable inactive session anchors. Never infer these from the
// shared global capability list. v7: credential-free checks and price search
// prove the account in a fresh tab beside a stale-generation session anchor.
// v8: adds the credential-free, read-only `inspect-ownership` operation.
// v9: recovery opens beside a stale anchor (ephemeral, continuity-checked) and
// the same operation offers a credential-free `recovery-preflight` target.
// v10: a missing SDK is pending with a fixed stage, never signed-out; every
// signed-out names its reason and needs a second same-document read.
// v11: an authenticated recovery result carries `passwordSubmission` and `human`.
// v12: a registered SDK identity alone is not a site session. `authenticated`
// needs the site's own visible sign-out (and no Sign In or password) before and
// after the SDK read; SDK identity beside a stable visible Sign In is signed-out
// `ihg-sdk-site-inactive`; missing or changing controls are pending.
// v13: those header controls are only the site's own visible hooked anchors
// inside a visible header/banner (`a.login-signout` / `a.login-signin` with the
// exact names); controls elsewhere on the page are ignored.
// v14: a rendered fallback Sign In (the hooked header anchor named exactly
// "Account Home" whose rendered text is exactly the Sign In wording) may
// corroborate the SDK's anonymous answer and be opened by the login operation;
// it never proves a session or makes a registered identity SDK-only.
// v15: a stable fallback-only header beside a registered SDK identity is SDK-only
// signed-out (`ihg-sdk-site-inactive`), like a strict Sign In; never authenticated.
export {ihgAccountVersion} from './compatibility.mjs';
// The shared protocol version gates wire-breaking additions before any operation
// dispatch; capabilities name operation families, not every result-shape revision.
export const hotelCapabilities=['hotel-account-v9','hotel-prices-v3','hotel-hilton-recovery-v11'] as const;
export type HotelBrowserSource='hilton'|'ihg';
export type HotelAccountRequest={source:HotelBrowserSource;profile:string}&(
 {action:'attach';salt:string;nonce:string}|{action:'check'|'manual';expected:AccountProof});
export const hotelFailures=['signed-out','identity-mismatch','access-denied','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'] as const;
export type HotelBrowserFailure=typeof hotelFailures[number];
export type HotelAccountFailure=HotelBrowserFailure|'challenge';
export const hotelAccountStages=['site-permission-denied','site-permission-page-closed','ihg-owned-tab-unavailable','ihg-ownership-storage-failed','ihg-ownership-context-mismatch','ihg-anchor-stale-live','ihg-handoff-stale-live','ihg-ownership-stale-probe-error','ihg-ownership-stale-changed','ihg-ownership-generation-invalid','ihg-anchor-overflow-stale','ihg-anchor-stale-changed','ihg-human-verification','ihg-controls-unavailable','ihg-controls-changed','ihg-identity-timeout','ihg-sdk-error','ihg-login-control-unavailable','ihg-sdk-missing-loading','ihg-sdk-missing-complete','ihg-sdk-accounts-missing','ihg-signin-signout-conflict','ihg-password-visible','ihg-sdk-unregistered','ihg-sdk-unauthorized','ihg-sdk-site-inactive','ihg-site-session-unverified','ihg-signed-out-unconfirmed','ihg-pending-navigation','ihg-document-blank','ihg-document-parsing','ihg-document-replacement-repeated','ihg-same-document-href-churn','sdk-missing','sdk-missing-reference-page','sdk-missing-login-app','sdk-missing-login-page','sdk-missing-app-shell','sdk-missing-stable-identifier-form','sdk-missing-stable-login-form','sdk-missing-stable-password-form','sdk-missing-login-challenge','sdk-false-password-field','sdk-false-signin-control','sdk-false-stable-password-field','sdk-false-stable-signin-control','sdk-false-unconfirmed','sdk-false-document-incomplete','sdk-false-branch-changed','login-state-unavailable','login-state-error','sdk-pending','sdk-changed','guest-promise-missing','guest-promise-accessor','guest-promise-non-native','guest-promise-pending','guest-promise-error','guest-promise-changed','member-identity-missing','member-identity-invalid','origin-mismatch','document-discovery','document-changing','scripting-failure','native-config-pending','native-config-unsupported','native-metadata-invalid','native-legacy-unsupported','native-session-missing','native-session-unsupported','native-request-failed','native-response-invalid','native-session-changed','native-awaiting-login','native-human-check-limit'] as const;
export type HotelAccountStage=typeof hotelAccountStages[number];
export const hiltonLoginShapes=['identifier-only','combined','password-only','challenge','access-denied','ambiguous','none'] as const;
export type HiltonLoginShape=typeof hiltonLoginShapes[number];
export const hiltonLoginSubmits=['sign-in','continue','next','other','none','multiple','disabled'] as const;
export type HiltonLoginSubmit=typeof hiltonLoginSubmits[number];
export const hiltonLoginTransitions=['initial','same-document','replacement'] as const;
export type HiltonLoginTransition=typeof hiltonLoginTransitions[number];
export const hiltonLoginGaps=['initial','lt1s','lt5s','gte5s'] as const;
export type HiltonLoginGap=typeof hiltonLoginGaps[number];
export interface HiltonLoginObservationRow {epoch:number;transition:HiltonLoginTransition;shape:HiltonLoginShape;submit:HiltonLoginSubmit;settled:boolean;gap:HiltonLoginGap}
export interface HiltonLoginObservation {version:1;rows:HiltonLoginObservationRow[];truncated:boolean}
type HotelAccountResultCore={status:'authenticated';proof:AccountProof;confirmation:string|null}|{status:HotelAccountFailure;stage?:HotelAccountStage};
export type HotelAccountResult=HotelAccountResultCore&{loginObservation?:HiltonLoginObservation};
export interface HotelOperationOutcome {result:HotelAccountResult;cleanupComplete:boolean;humanTabRetained?:true}
export type HotelProgress='login-required'|'account-confirmation';
export const hex64=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function validHotelRequest(value:unknown):value is HotelAccountRequest {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if((v.source!=='hilton'&&v.source!=='ihg')||typeof v.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(v.profile))return false;
 if(v.action==='attach')return exactKeys(v,['source','profile','action','salt','nonce'])&&hex64(v.salt)&&hex64(v.nonce);
 return (v.action==='check'||v.action==='manual')&&exactKeys(v,['source','profile','action','expected'])&&validProof(v.expected);
}
export function validHotelResult(value:unknown):value is HotelAccountResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 const observation=Object.hasOwn(v,'loginObservation');
 if(observation&&!validHiltonLoginObservation(v.loginObservation))return false;
 if(v.status==='authenticated')return exactKeys(v,['status','proof','confirmation',...(observation?['loginObservation']:[])])&&validProof(v.proof)&&(v.confirmation===null||hex64(v.confirmation));
 return [...hotelFailures,'challenge'].includes(v.status as HotelAccountFailure)&&(Object.hasOwn(v,'stage')?
  exactKeys(v,['status','stage',...(observation?['loginObservation']:[])])&&hotelAccountStages.includes(v.stage as HotelAccountStage):exactKeys(v,['status',...(observation?['loginObservation']:[])]));
}
export function resultMatchesRequest(result:HotelAccountResult,request:HotelAccountRequest):boolean {
 if(!validHotelResult(result)||!validHotelRequest(request))return false;
 const expectedObservation=request.source==='hilton'&&(request.action==='manual'||request.action==='check');
 if(Object.hasOwn(result,'loginObservation')!==expectedObservation)return false;
 if(result.status!=='authenticated')return true;
 return request.action==='attach'?result.proof.salt===request.salt&&result.confirmation===request.nonce:
  result.confirmation===null&&result.proof.salt===request.expected.salt&&result.proof.identityDigest===request.expected.identityDigest;
}
export function validHiltonLoginObservation(value:unknown):value is HiltonLoginObservation {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if(!exactKeys(v,['version','rows','truncated'])||v.version!==1||typeof v.truncated!=='boolean'||!Array.isArray(v.rows)||v.rows.length>12)return false;
 let previousEpoch=0;
 return v.rows.every((row,index)=>{
  if(!row||typeof row!=='object'||Array.isArray(row))return false;
  const r=row as Record<string,unknown>;
  if(!exactKeys(r,['epoch','transition','shape','submit','settled','gap'])||!Number.isSafeInteger(r.epoch)||Number(r.epoch)<1||Number(r.epoch)>12||typeof r.settled!=='boolean'||
   !hiltonLoginTransitions.includes(r.transition as HiltonLoginTransition)||!hiltonLoginShapes.includes(r.shape as HiltonLoginShape)||!hiltonLoginSubmits.includes(r.submit as HiltonLoginSubmit)||!hiltonLoginGaps.includes(r.gap as HiltonLoginGap))return false;
  const epoch=Number(r.epoch);if(index===0&&(r.transition!=='initial'||r.gap!=='initial'||epoch!==1))return false;
  if(index>0&&(r.transition==='initial'||r.gap==='initial'||epoch<previousEpoch||epoch>previousEpoch+1||((r.transition==='replacement')!==(epoch===previousEpoch+1))))return false;
  previousEpoch=epoch;return true;
 });
}

// Future connector wire types only. The current provider protocol stays unchanged.
export type {Request as HotelConnectorCommand, Reply as HotelConnectorReply, OperationOwner as HotelConnectorOwner, Handle as HotelConnectorHandle} from './connector/contract.js';
export type {CredentialTicket, EndpointPin, PairingOffer, PairingAcceptance, SubmissionReceipt} from './connector/pairing.js';
