import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelFailures,hotelAccountStages,type HotelBrowserFailure,type HotelAccountStage} from './protocol.js';

// Credential-free IHG developer diagnostics over one request shape. The expected
// proof is the existing binding; it only scopes the context and identity match.
// - `ownership` (default, target omitted): read-only classification of the
//   durable ownership record, as saved-credential recovery would see it.
// - `recovery-preflight`: recovery's own opening path (owned tab beside any stale
//   anchor, the initial account inspection with the selected identity verified,
//   and the stale-anchor continuity check), then cleanup. It never reads
//   Keychain, never opens or clicks login and writes no marker.
export const ihgOwnershipTargets=['ownership','recovery-preflight'] as const;
export type IhgOwnershipTarget=typeof ihgOwnershipTargets[number];
export interface IhgOwnershipRequest {source:'ihg';profile:string;action:'inspect-ownership';expected:AccountProof;target?:IhgOwnershipTarget}

// Fixed classifications. Nothing else (no tab ID, URL, salt, digest, nonce or
// generation) ever leaves the extension.
export const ihgOwnershipClasses=[
 'none','context-mismatch','record-invalid','generation-invalid','storage-unavailable',
 'current-v1','current-v2-root-live','current-v2-root-absent',
 'overflow-current','overflow-stale',
 'stale-v2-live','stale-v2-absent','stale-v1-live','stale-v1-absent',
 'probe-error','changed-during-read',
] as const;
export type IhgOwnershipClass=typeof ihgOwnershipClasses[number];
// Preflight outcomes. `authenticated` means the selected account was verified;
// no proof or digest is ever returned.
export const ihgPreflightOutcomes=['authenticated','signed-out','identity-mismatch','challenge','access-denied','site-changed','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'] as const;
export type IhgPreflightOutcome=typeof ihgPreflightOutcomes[number];
export type IhgOwnershipResult=
 |{status:'ownership';ownership:IhgOwnershipClass}
 |{status:'preflight';outcome:IhgPreflightOutcome;stage?:HotelAccountStage}
 |{status:HotelBrowserFailure};

export function validIhgOwnershipRequest(value:unknown):value is IhgOwnershipRequest {
 const target=!!value&&typeof value==='object'&&Object.hasOwn(value,'target');
 return exactKeys(value,['source','profile','action','expected',...(target?['target']:[])])&&value.source==='ihg'&&value.action==='inspect-ownership'&&
  typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validProof(value.expected)&&(!target||ihgOwnershipTargets.includes(value.target as IhgOwnershipTarget));
}
// Bound to the request's target: an ownership class only for `ownership`, a
// preflight outcome only for `recovery-preflight`. Ordinary account results (and
// any other shape) are refused, as ordinary account validators refuse these.
export function validIhgOwnershipResult(value:unknown,request:IhgOwnershipRequest):value is IhgOwnershipResult {
 if(!validIhgOwnershipRequest(request)||!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,preflight=request.target==='recovery-preflight';
 if(v.status==='ownership')return !preflight&&exactKeys(v,['status','ownership'])&&ihgOwnershipClasses.includes(v.ownership as IhgOwnershipClass);
 if(v.status==='preflight'){
  const stage=Object.hasOwn(v,'stage');
  return preflight&&exactKeys(v,['status','outcome',...(stage?['stage']:[])])&&ihgPreflightOutcomes.includes(v.outcome as IhgPreflightOutcome)&&(!stage||hotelAccountStages.includes(v.stage as HotelAccountStage));
 }
 return exactKeys(v,['status'])&&hotelFailures.includes(v.status as HotelBrowserFailure);
}
