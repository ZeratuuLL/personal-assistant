import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../packages/browser-extension/src/account-protocol.js';
import {discoveryEntries} from '../../packages/browser-extension/src/hotel/discovery-protocol.js';

// Use the ordinary public entry page. Direct sign-in routes have produced edge
// denials on this device even when the same everyday Chrome profile can use the
// main site; account proof needs only same-origin access to the fixed endpoints.
export const marriottAccountIdentityUrl=discoveryEntries.marriott;
export interface MarriottAccountIdentityRequest {source:'marriott';profile:string;salt:string;nonce:string}
export type MarriottAccountIdentityOutcome='stable-unique'|'signed-out'|'access-denied'|'unavailable'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type MarriottAccountIdentityStage='initialize'|'navigation'|'settle'|'first-read'|'wait'|'second-read'|'cleanup'|'complete';
export type MarriottAccountIdentitySettleObservation='none'|'blank'|'pending'|'exact-loading'|'exact-ready'|'same-origin-other'|'other-origin'|'script-unavailable';
const outcomes:MarriottAccountIdentityOutcome[]=['stable-unique','signed-out','access-denied','unavailable','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:MarriottAccountIdentityStage[]=['initialize','navigation','settle','first-read','wait','second-read','cleanup','complete'];
const settleObservations:MarriottAccountIdentitySettleObservation[]=['none','blank','pending','exact-loading','exact-ready','same-origin-other','other-origin','script-unavailable'];
export interface MarriottAccountIdentityResult {
 kind:'marriott-account-identity-v1';source:'marriott';profile:string;outcome:MarriottAccountIdentityOutcome;stage:MarriottAccountIdentityStage;elapsedMs:number;
 settleObservation:MarriottAccountIdentitySettleObservation;proofs:AccountProof[];cleanupComplete:boolean;
}
export function validMarriottAccountIdentityRequest(value:unknown):value is MarriottAccountIdentityRequest {
 return exactKeys(value,['source','profile','salt','nonce'])&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&typeof value.salt==='string'&&/^[a-f0-9]{64}$/.test(value.salt)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validMarriottAccountIdentityResult(value:unknown,request:{source:'marriott';profile:string;salt?:string}):value is MarriottAccountIdentityResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','settleObservation','proofs','cleanupComplete'])||value.kind!=='marriott-account-identity-v1'||value.source!=='marriott'||value.source!==request.source||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile))return false;
 if(!outcomes.includes(value.outcome as MarriottAccountIdentityOutcome)||!stages.includes(value.stage as MarriottAccountIdentityStage)||!settleObservations.includes(value.settleObservation as MarriottAccountIdentitySettleObservation)||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>70000||typeof value.cleanupComplete!=='boolean')return false;
 if(!Array.isArray(value.proofs)||value.proofs.length>1||value.proofs.some(proof=>!validProof(proof)||request.salt!==undefined&&proof.salt!==request.salt))return false;
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 if(value.outcome==='stable-unique'){
  if(!value.cleanupComplete||value.stage!=='complete'||value.settleObservation!=='exact-ready'||value.proofs.length!==1)return false;
 } else {
  if(value.proofs.length!==0)return false;
  if(['signed-out','access-denied','unavailable'].includes(value.outcome)){if(!value.cleanupComplete||value.stage!=='complete')return false;}
  else if(value.stage==='complete')return false;
 }
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=8192;
}
