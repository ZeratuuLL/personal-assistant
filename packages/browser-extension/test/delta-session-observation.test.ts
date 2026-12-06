import test from 'node:test';
import assert from 'node:assert/strict';
import {runAccountFlow,type AccountDriver} from '../src/account-flow.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';

const identity='SYNTHETIC_ACCOUNT',salt='a'.repeat(64),expected={salt,identityDigest:identityDigest(salt,identity)};
for(const state of ['unknown','signed-in','login-entry'] as const)for(const outcome of ['matching','wrong','unbound','signed-out','cancelled'] as const){
 test(`timed-observation Delta observes late account proof from ${state}: ${outcome}`,async t=>{
  let now=0,cold=0,passive=0,opened=0;const controller=new AbortController();t.mock.method(Date,'now',()=>now);
  const driver:AccountDriver={
   identity:async()=>{cold++;return {state:'unavailable'};},
   page:async action=>{if(action==='open-login'){assert.equal(state,'login-entry');opened++;return 'submitted';}assert.equal(action,'inspect');return state;},
   observeIdentity:async()=>{passive++;return now<30000||outcome==='cancelled'?{state:'unavailable'}:outcome==='signed-out'?{state:'signed-out'}:{state:'authenticated',identity:outcome==='wrong'?'SYNTHETIC_OTHER':identity};},
   recoveryEntryUnavailable:async()=>{assert.fail('An empty widget is not permission to log in during observation');},
   beforePassword:async()=>{assert.fail('Read-only observation must not attempt credentials');},
   wait:async()=>{now+=10000;if(outcome==='cancelled'&&now>=30000)controller.abort();},
  };
  const result=await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected:outcome==='unbound'?null:expected},driver,controller.signal,undefined,true);
  assert.equal(result.status,{matching:'authenticated',wrong:'identity-mismatch',unbound:'account-unbound','signed-out':'signed-out',cancelled:'cancelled'}[outcome]);
  assert.equal(cold,1,'No repeated direct reads while waiting for the page');assert.equal(passive,3);assert.equal(now,30000);assert.equal(result.passwordAttempted,false);assert.equal(opened,state==='login-entry'?1:0);
 });
}
for(const state of ['identifier','password','credentials','verification-required','credential-rejected','site-error'] as const)test('timed observation retains explicit terminal page state: '+state,async()=>{
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),page:async()=>state,beforePassword:async()=>assert.fail('No password'),wait:async()=>assert.fail('Must not wait past an explicit state'),observeIdentity:async()=>assert.fail('No passive wait needed')};
 const result=await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected},driver,new AbortController().signal,undefined,true);
 assert.equal(result.status,['identifier','password','credentials'].includes(state)?'signed-out':state);
});
test('ordinary Chrome Delta checks retain their existing bound and recoverable empty-entry result',async t=>{
 let now=0,probes=0;t.mock.method(Date,'now',()=>now);
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),page:async()=> 'unknown',observeIdentity:async()=>({state:'unavailable'}),wait:async()=>{now+=10000;},beforePassword:async()=>assert.fail('No password'),recoveryEntryUnavailable:async()=>{probes++;return true;}};
 const result=await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected},driver,new AbortController().signal);
 assert.equal(result.status,'login-required');assert.equal(now,20000);assert.equal(probes,1);
});

for(const outcome of ['form','matching','wrong','unbound','click-failed'] as const)test(`timed-observation Delta known login entry: ${outcome}`,async()=>{
 let opened=0,waits=0;const actions:string[]=[];
 const driver:AccountDriver={
  identity:async()=>({state:'unavailable'}),
  observeIdentity:async()=>['matching','wrong','unbound'].includes(outcome)?{state:'authenticated',identity:outcome==='wrong'?'OTHER_ACCOUNT':identity}:{state:'unavailable'},
  page:async action=>{actions.push(action);if(action==='open-login'){opened++;return outcome==='click-failed'?'unknown':'submitted';}assert.equal(action,'inspect');return opened?'password':'login-entry';},
  beforePassword:async()=>assert.fail('Session check must not access credentials'),
  wait:async()=>{assert.ok(++waits<=2,'Must stop at revealed form or guarded-click failure');},
 };
 const result=await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected:outcome==='unbound'?null:expected},driver,new AbortController().signal,undefined,true);
 assert.equal(result.status,{form:'signed-out',matching:'authenticated',wrong:'identity-mismatch',unbound:'account-unbound','click-failed':'contract-unobserved'}[outcome]);
 assert.equal(result.passwordAttempted,false);
 assert.equal(opened,['form','click-failed'].includes(outcome)?1:0,'Account proof must win before opening login');
 assert.ok(actions.every(action=>action==='inspect'||action==='open-login'));
});
