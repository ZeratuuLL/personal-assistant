import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validMarriottPublicQuery,type MarriottPublicQuery} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {validMarriottLifecyclePage,validMarriottPriceProjection,type MarriottLifecyclePageResult,type MarriottPriceProjection} from './marriott-lifecycle-protocol.js';

export interface MarriottT1LifecycleRequest {source:'marriott';profile:string;query:MarriottPublicQuery;nonce:string}
export type MarriottT1LifecyclePhase='plus-30s'|'plus-60s'|'plus-90s'|'plus-120s';
export interface MarriottT1LifecycleSample {phase:MarriottT1LifecyclePhase;elapsedMs:number;tabActive:false;page:MarriottLifecyclePageResult;price:MarriottPriceProjection}
export type MarriottT1LifecycleOutcome='observed'|'focus-or-activation'|'refusal'|'url-changed'|'document-replaced'|'context-changed'|'invalid-response'|'insufficient-reserve'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type MarriottT1LifecycleStage='initialize'|'open'|'settle'|'sample'|'cleanup'|'complete';
export interface MarriottT1LifecycleResult {kind:'marriott-t1-lifecycle-v1';source:'marriott';profile:string;outcome:MarriottT1LifecycleOutcome;stage:MarriottT1LifecycleStage;elapsedMs:number;samples:MarriottT1LifecycleSample[];documentReplacements:0|1;cleanupComplete:boolean}

const outcomes:MarriottT1LifecycleOutcome[]=['observed','focus-or-activation','refusal','url-changed','document-replaced','context-changed','invalid-response','insufficient-reserve','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'];
const stages:MarriottT1LifecycleStage[]=['initialize','open','settle','sample','cleanup','complete'];
const phases:MarriottT1LifecyclePhase[]=['plus-30s','plus-60s','plus-90s','plus-120s'];

export function validMarriottT1LifecycleRequest(value:unknown):value is MarriottT1LifecycleRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&exactKeys(value.query,['destination','checkIn','checkOut','adults'])&&validMarriottPublicQuery(value.query as MarriottPublicQuery)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}

export function validMarriottT1LifecycleResult(value:unknown,request:{source:'marriott';profile:string}):value is MarriottT1LifecycleResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','samples','documentReplacements','cleanupComplete'])||value.kind!=='marriott-t1-lifecycle-v1'||value.source!=='marriott'||value.source!==request.source||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!outcomes.includes(value.outcome as MarriottT1LifecycleOutcome)||!stages.includes(value.stage as MarriottT1LifecycleStage)||!Number.isSafeInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>150000||!Array.isArray(value.samples)||value.samples.length>4||![0,1].includes(value.documentReplacements)||typeof value.cleanupComplete!=='boolean')return false;
 let previous=0;
 for(let index=0;index<value.samples.length;index++){
  const sample=value.samples[index];
  if(!exactKeys(sample,['phase','elapsedMs','tabActive','page','price'])||sample.phase!==phases[index]||!Number.isSafeInteger(sample.elapsedMs)||Number(sample.elapsedMs)<previous||Number(sample.elapsedMs)>Math.min(145000,Number(value.elapsedMs))||sample.tabActive!==false||!validMarriottLifecyclePage(sample.page)||sample.page.state!=='ready'||sample.page.focused!==false||!validMarriottPriceProjection(sample.price))return false;
  previous=Number(sample.elapsedMs);
 }
 if(new TextEncoder().encode(JSON.stringify(value)).byteLength>32768)return false;
 if(!value.cleanupComplete)return value.outcome==='cleanup-failed'&&value.stage==='cleanup'&&value.samples.length===0;
 if(value.outcome==='cleanup-failed')return false;
 if(value.outcome==='observed')return value.stage==='complete'&&value.samples.length===4;
 if(value.stage==='complete')return false;
 if(['cancelled','permission-required','browser-required'].includes(value.outcome)&&value.samples.length!==0)return false;
 return true;
}
