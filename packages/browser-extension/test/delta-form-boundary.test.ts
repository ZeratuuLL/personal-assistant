import test from 'node:test';
import assert from 'node:assert/strict';
import {submitDeltaSearchForm} from '../src/delta-dom-search-flow.js';
import {deltaSearchForm,deltaSearchFormDiagnostic} from '../src/delta-search-page.js';
import type {AccountTab} from '../src/account-tabs.js';
import {deltaQuery} from './delta-search-fixture.js';

// Final airport preparation commits at the deadline. Count calls to the actual
// submitter independently from readonly diagnostics; no artificial time extension.
function fixture(diagnostic='form-ready',final='submitted',lost=false){
 let clock=0,ready=0,submissions=0,diagnostics=0;
 const tab={ready:async()=>{ready++;},run:async(_world:unknown,fn:unknown)=>{
  if(fn===deltaSearchFormDiagnostic){diagnostics++;return diagnostic;}
  assert.equal(fn,deltaSearchForm);submissions++;
  if(submissions===1){clock=20001;if(lost)throw Error('injection-lost');return 'waiting';}
  return final;
 }} as unknown as Pick<AccountTab,'ready'|'run'>;
 return {tab,now:()=>clock,counts:()=>({ready,submissions,diagnostics})};
}
test('Delta makes exactly one first submission after preparation completes at its deadline',async()=>{
 const f=fixture();await submitDeltaSearchForm(f.tab,deltaQuery,new AbortController().signal,f.now);
 assert.deepEqual(f.counts(),{ready:1,submissions:2,diagnostics:1});
});
test('Delta never submits an unresolved form at the deadline',async()=>{
 for(const reason of ['form-dates','form-unresolved-airport','form-airport-picker-pending']){
  const f=fixture(reason);await assert.rejects(submitDeltaSearchForm(f.tab,deltaQuery,new AbortController().signal,f.now),{reason});
  assert.deepEqual(f.counts(),{ready:1,submissions:1,diagnostics:1});
 }
});
test('Delta final validation refusal is terminal, without another readiness adoption or replay',async()=>{
 for(const final of ['unrecognized','waiting','provider-error']){
  const f=fixture('form-ready',final);await assert.rejects(submitDeltaSearchForm(f.tab,deltaQuery,new AbortController().signal,f.now),{reason:final==='provider-error'?final:'form-submit'});
  assert.deepEqual(f.counts(),{ready:1,submissions:2,diagnostics:1});
 }
});
test('Delta uncertain injection exits before diagnostic or retry',async()=>{
 const f=fixture('form-ready','submitted',true);await assert.rejects(submitDeltaSearchForm(f.tab,deltaQuery,new AbortController().signal,f.now),/injection-lost/);
 assert.deepEqual(f.counts(),{ready:1,submissions:1,diagnostics:0});
});

test('Firefox form observation continues beyond the old deadline without a second submission',async()=>{
 const f=fixture();await submitDeltaSearchForm(f.tab,deltaQuery,new AbortController().signal,()=>f.now()*100,true);
 assert.deepEqual(f.counts(),{ready:2,submissions:2,diagnostics:0});
});

test('Firefox form observation remains cancellable while airport options are pending',async()=>{
 const controller=new AbortController();let calls=0;
 const tab={ready:async()=>{},run:async()=>{calls++;controller.abort();return 'waiting';}} as unknown as Pick<AccountTab,'ready'|'run'>;
 await assert.rejects(submitDeltaSearchForm(tab,deltaQuery,controller.signal,Date.now,true),{reason:'cancelled'});
 assert.equal(calls,1);
});
