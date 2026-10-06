import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../packages/browser-extension/src/account-protocol.js';

export const hyattAccountIdentityUrl='https://www.hyatt.com/loyalty/en-US';
export interface HyattAccountIdentityRequest {source:'hyatt';profile:string;salt:string;nonce:string}
export type HyattAccountIdentityOutcome='stable-unique'|'ambiguous'|'signed-out'|'challenge'|'access-denied'|'unavailable'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type HyattAccountIdentityStage='initialize'|'navigation'|'settle'|'first-read'|'wait'|'second-read'|'cleanup'|'complete';
export type HyattAccountIdentitySettleObservation='none'|'blank'|'pending'|'exact-loading'|'exact-ready'|'same-origin-other'|'other-origin'|'script-unavailable';
const outcomes:HyattAccountIdentityOutcome[]=['stable-unique','ambiguous','signed-out','challenge','access-denied','unavailable','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:HyattAccountIdentityStage[]=['initialize','navigation','settle','first-read','wait','second-read','cleanup','complete'];
const settleObservations:HyattAccountIdentitySettleObservation[]=['none','blank','pending','exact-loading','exact-ready','same-origin-other','other-origin','script-unavailable'];
export interface HyattAccountIdentityResult {
 kind:'hyatt-account-identity-v1';source:'hyatt';profile:string;outcome:HyattAccountIdentityOutcome;stage:HyattAccountIdentityStage;elapsedMs:number;
 settleObservation:HyattAccountIdentitySettleObservation;firstCandidateCount:number;secondCandidateCount:number;proofs:AccountProof[];cleanupComplete:boolean;
}
export function validHyattAccountIdentityRequest(value:unknown):value is HyattAccountIdentityRequest {
 return exactKeys(value,['source','profile','salt','nonce'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&typeof value.salt==='string'&&/^[a-f0-9]{64}$/.test(value.salt)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validHyattAccountIdentityResult(value:unknown,request:{source:'hyatt';profile:string;salt?:string}):value is HyattAccountIdentityResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','settleObservation','firstCandidateCount','secondCandidateCount','proofs','cleanupComplete'])||value.kind!=='hyatt-account-identity-v1'||value.source!=='hyatt'||value.source!==request.source||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile))return false;
 if(!outcomes.includes(value.outcome as HyattAccountIdentityOutcome)||!stages.includes(value.stage as HyattAccountIdentityStage)||!settleObservations.includes(value.settleObservation as HyattAccountIdentitySettleObservation)||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>70000||typeof value.cleanupComplete!=='boolean')return false;
 if(!Number.isInteger(value.firstCandidateCount)||Number(value.firstCandidateCount)<0||Number(value.firstCandidateCount)>8||!Number.isInteger(value.secondCandidateCount)||Number(value.secondCandidateCount)<0||Number(value.secondCandidateCount)>8)return false;
 if(!Array.isArray(value.proofs)||value.proofs.length>1||value.proofs.some(proof=>!validProof(proof)||request.salt!==undefined&&proof.salt!==request.salt))return false;
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 if(value.outcome==='stable-unique'){
  if(!value.cleanupComplete||value.stage!=='complete'||value.settleObservation!=='exact-ready'||value.proofs.length!==1||value.firstCandidateCount!==1||value.secondCandidateCount!==1)return false;
 } else {
  if(value.proofs.length!==0)return false;
  if(['signed-out','access-denied','challenge','unavailable','ambiguous'].includes(value.outcome)){
   if(!value.cleanupComplete||value.stage!=='complete')return false;
  } else if(value.stage==='complete')return false;
 }
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=8192;
}
