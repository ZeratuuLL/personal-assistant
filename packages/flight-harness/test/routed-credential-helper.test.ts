import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverRoutedCredentials,type callCredentialAccessor,type AccessorResult} from '../src/credential-accessor.js';
import type {RoutedRecoveryOutcome,RecoveryOutcome} from '../../credential-worker/src/outcome.js';
const route={browser:'chrome',humanPolicy:'allow'} as const;
const receipt=():RoutedRecoveryOutcome=>({version:2,helperPid:234,startedAt:123,result:'failed',events:['worker-started'],source:'delta',route,passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'provider-failure'});
const context=()=>({signal:new AbortController().signal});
async function attempt(value:unknown,result:AccessorResult='failed'){
 const invoke:typeof callCredentialAccessor=async(op,source,profile,_ready,_evidence,options)=>{
  assert.equal(op,'recover');assert.equal(source,'delta');assert.equal(profile,'fixture');assert.deepEqual(options?.route,route);
  if(value)options?.onOutcome?.(value as RecoveryOutcome);return result;
 };
 return recoverRoutedCredentials('delta','fixture',route,context(),invoke);
}
test('only matching valid v2 receipts authorize the next credential route',async()=>{
 const good=await attempt(receipt());assert.equal(good.evidence,'validated-v2');assert.equal(good.passwordSubmission,false);assert.equal(good.eligibility,'next-route');
 const r=receipt();
 for(const value of [undefined,{version:1,helperPid:r.helperPid,startedAt:r.startedAt,result:r.result,events:r.events},
  {...r,route:{browser:'chrome',humanPolicy:'after-password'}},{...r,route:{browser:'firefox',humanPolicy:'allow'}},{...r,source:'united'},
  {...r,events:['worker-started','password-form-action']},{...r,events:['worker-started','password-submitted']},
  {...r,events:['worker-started','verification-ready']},{...r,passwordSubmission:undefined},
 ]){
  const bad=await attempt(value);assert.equal(bad.evidence,'unverified');assert.equal(bad.eligibility,'terminal');assert.equal(bad.passwordSubmission,'unknown');
 }
});
test('terminal native results remain actionable without worker receipts',async()=>{
 for(const [result,reason]of [['vault-locked','locked'],['profile-busy','busy'],['cancelled','cancelled'],['access-denied','credential-access-denied'],['accessor-invalid','credential-setup-required'],['credential-rejected','credential-rejected']]as const){
  const value=await attempt(undefined,result);assert.equal(value.reason,reason);assert.equal(value.eligibility,'terminal');
 }
});
test('missing enrollment permits one secure enrollment, then the same explicit recovery route',async()=>{
 const calls:string[]=[];let recoveryCalls=0;
 const invoke:typeof callCredentialAccessor=async(op,_source,_profile,_ready,_events,options)=>{
  calls.push(op);if(op==='enroll'){assert.equal(options?.route,undefined);return 'enrolled';}
  assert.deepEqual(options?.route,route);if(!recoveryCalls++)return 'not-enrolled';options?.onOutcome?.(receipt());return 'failed';
 };
 const r=await recoverRoutedCredentials('delta','fixture',route,{...context(),allowEnrollment:true},invoke);assert.equal(r.evidence,'validated-v2');assert.deepEqual(calls,['recover','enroll','recover']);
 for(const allowEnrollment of [undefined,false]){calls.length=0;recoveryCalls=0;await recoverRoutedCredentials('delta','fixture',route,{...context(),allowEnrollment},invoke);assert.deepEqual(calls,['recover']);}
});
