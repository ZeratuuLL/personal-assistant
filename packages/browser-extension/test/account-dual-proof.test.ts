import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyAccountProofs,validAccountRequest,validAccountResult,validAccountCheck,validRoutedAccountResult,type AccountProof,type AccountRequest,type PageState} from '../src/account-protocol.js';
import {runAccountFlow,waitForHumanVerification,type AccountDriver} from '../src/account-flow.js';
import {AccountTabError} from '../src/account-tabs.js';

// All identities, proofs and browser effects are synthetic and in memory.
// Only Alaska has a second expected identity: its managed-browser proof.
const intended='SYNTHETIC_INTENDED',other='SYNTHETIC_OTHER',third='SYNTHETIC_THIRD';
const proof=(identity:string,letter:string):AccountProof=>({salt:letter.repeat(64),identityDigest:createHash('sha256').update(letter.repeat(64)+'\0'+identity).digest('hex')});
const primary=proof(intended,'a'),secondary=proof(intended,'b'),conflicting=proof(other,'c');
const credential=()=>({username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'});
const check=(second:AccountProof=secondary):Extract<AccountRequest,{action:'check'}>=>({action:'check',source:'alaska',profile:'synthetic',expected:primary,secondaryExpected:second});
const recover=(second:AccountProof=secondary):Extract<AccountRequest,{action:'recover'}>=>({action:'recover',source:'alaska',profile:'synthetic',expected:primary,secondaryExpected:second,humanPolicy:'allow',credential:credential()});

test('proof classification hashes independently salted proofs and does not compare their digests',async()=>{
 assert.notEqual(primary.identityDigest,secondary.identityDigest);
 assert.equal(await classifyAccountProofs(primary,secondary,intended),'match');
 assert.equal(await classifyAccountProofs(primary,conflicting,intended),'binding-conflict');
 assert.equal(await classifyAccountProofs(primary,conflicting,other),'binding-conflict');
 assert.equal(await classifyAccountProofs(primary,conflicting,third),'identity-mismatch');
 assert.equal(await classifyAccountProofs(primary,undefined,intended),'match');
 assert.equal(await classifyAccountProofs(primary,undefined,other),'identity-mismatch');
});

test('a secondary proof is allowed only on Alaska checks and explicit recovery with a primary proof',()=>{
 assert.equal(validAccountRequest(check()),true);assert.equal(validAccountRequest(recover()),true);
 for(const secondaryExpected of [undefined,null,{},[],[secondary],{...secondary,identityDigest:'bad'},{...secondary,salt:['b'.repeat(64)]},{...secondary,extra:true}]){
  assert.equal(validAccountRequest({...check(),secondaryExpected}),false);
  assert.equal(validAccountRequest({...recover(),secondaryExpected}),false);
 }
 for(const expected of [undefined,null,{},[primary]]){
  assert.equal(validAccountRequest({...check(),expected}),false);
  assert.equal(validAccountRequest({...recover(),expected}),false);
 }
 for(const source of ['delta','united'] as const){
  assert.equal(validAccountRequest({...check(),source}),false);assert.equal(validAccountRequest({...recover(),source}),false);
  const single=check();delete single.secondaryExpected;assert.equal(validAccountRequest({...single,source}),true);
 }
 const legacy=recover();delete legacy.humanPolicy;
 assert.equal(validAccountRequest(legacy),false);
 delete legacy.secondaryExpected;assert.equal(validAccountRequest(legacy),true);
 const manual={action:'manual',source:'alaska',profile:'synthetic',expected:primary};
 assert.equal(validAccountRequest(manual),true);assert.equal(validAccountRequest({...manual,secondaryExpected:secondary}),false);
 assert.equal(validAccountRequest({action:'diagnose',source:'alaska',profile:'synthetic',secondaryExpected:secondary}),false);
 const failure={status:'binding-conflict',stage:'session',lastPageState:'unobserved'};
 assert.equal(validAccountCheck(failure),true);assert.equal(validAccountResult({...failure,passwordAttempted:false}),true);
});

function readOnlyDriver(identity:string) {
 const calls:string[]=[];
 const driver:AccountDriver={identity:async()=>{calls.push('identity');return {state:'authenticated',identity};},
  page:async action=>{calls.push(action);throw Error('No mutation or inspection expected');},
  beforePassword:async()=>{throw Error('No password preparation expected');},wait:async()=>{throw Error('No wait expected');},
 };
 return {driver,calls};
}
for(const action of ['check','recover'] as const)for(const observed of [intended,other])test(`${action} refuses a one-proof match before sign-out, identifier or password: ${observed}`,async()=>{
 const f=readOnlyDriver(observed),r=await runAccountFlow(action==='check'?check(conflicting):recover(conflicting),f.driver,new AbortController().signal);
 assert.equal(r.status,'binding-conflict');assert.equal(r.passwordAttempted,false);assert.deepEqual(f.calls,['identity']);
 if(action==='recover'){assert.ok(validRoutedAccountResult(r));assert.equal(r.passwordSubmission,false);assert.equal(r.human,'none');}
});
for(const action of ['check','recover'] as const)test(`${action} reuses a current identity matching both proofs without mutation`,async()=>{
 const f=readOnlyDriver(intended),r=await runAccountFlow(action==='check'?check():recover(),f.driver,new AbortController().signal);
 assert.equal(r.status,'authenticated');assert.equal(r.passwordAttempted,false);assert.deepEqual(f.calls,['identity']);
});

test('a different Delta account permits intended-profile sign-out and one credential flow',async()=>{
 let state:PageState='signed-in',current=third,passwords=0;
 const actions:string[]=[];
 const driver:AccountDriver={
  identity:async()=>state==='identifier'||state==='password'?{state:'signed-out'}:{state:'authenticated',identity:current},
  page:async action=>{
   if(action==='inspect')return state;actions.push(action);
   if(action==='sign-out')state='identifier';
   else if(action==='identifier')state='password';
   else if(action==='password'){passwords++;current=intended;state='signed-in';}
   else throw Error('Unexpected action');
   return 'submitted';
  },beforePassword:async()=>{},wait:async()=>{},
 };
 const r=await runAccountFlow({action:'recover',source:'delta',profile:'synthetic',expected:primary,humanPolicy:'after-password',credential:credential()},driver,new AbortController().signal);
 assert.equal(r.status,'authenticated');assert.deepEqual(actions,['sign-out','identifier','password']);assert.equal(passwords,1);
 assert.ok(validRoutedAccountResult(r));assert.equal(r.passwordSubmission,true);
});

for(const observed of [intended,other,third])test(`signed-out entry proceeds once and checks both proofs after password: ${observed}`,async()=>{
 let passwords=0;
 const driver:AccountDriver={identity:async()=>passwords?{state:'authenticated',identity:observed}:{state:'signed-out'},
  page:async action=>{if(action==='inspect')return passwords?'signed-in':'credentials';assert.equal(action,'password');passwords++;return 'submitted';},
  beforePassword:async()=>{},wait:async()=>{},
 };
 const r=await runAccountFlow(recover(observed===intended?secondary:conflicting),driver,new AbortController().signal);
 assert.equal(r.status,observed===intended?'authenticated':observed===other?'binding-conflict':'identity-mismatch');
 assert.equal(passwords,1);assert.ok(validRoutedAccountResult(r));assert.equal(r.passwordSubmission,true);
});

for(const submission of ['submitted','unknown'] as const)for(const observed of [intended,other,third])test(`post-${submission} human identity must satisfy both proofs: ${observed}`,async()=>{
 let passwords=0,handoffs=0;
 const driver:AccountDriver={identity:async()=>({state:'signed-out'}),beforePassword:async()=>{},wait:async()=>{},
  page:async action=>{if(action==='inspect')return passwords?'verification-required':'credentials';assert.equal(action,'password');passwords++;if(submission==='unknown')throw new AccountTabError('injection-failed');return 'submitted';},
  verifyWithHuman:async(_proof,onReady)=>{handoffs++;onReady?.();return {state:'authenticated',identity:observed};},
 };
 const r=await runAccountFlow(recover(observed===intended?secondary:conflicting),driver,new AbortController().signal);
 assert.equal(r.status,observed===intended?'authenticated':observed===other?'binding-conflict':'identity-mismatch');
 assert.ok(validRoutedAccountResult(r));assert.equal(r.passwordSubmission,submission==='submitted'?true:'unknown');
 assert.equal(r.human,observed===intended?'completed':'incomplete');assert.equal(passwords,1);assert.equal(handoffs,1);
});

for(const observed of [intended,other])test(`human polling immediately propagates a one-proof conflict: ${observed}`,async()=>{
 let reads=0;
 await assert.rejects(waitForHumanVerification({ready:async()=>true,inspect:async()=> 'signed-in',identity:async()=>{reads++;return {state:'authenticated',identity:observed};},wait:async()=>{throw Error('Conflict must not poll again');}},new AbortController().signal,1000,primary,conflicting),{reason:'binding-conflict'});
 assert.equal(reads,1);
});
test('human polling preserves legacy wrong-account correction and accepts two matching salts',async()=>{
 let reads=0;
 const driver={ready:async()=>true,inspect:async()=> 'signed-in' as const,identity:async()=>({state:'authenticated' as const,identity:++reads===1?other:intended}),wait:async()=>{}};
 assert.equal((await waitForHumanVerification(driver,new AbortController().signal,1000,primary)).identity,intended);
 reads=1;assert.equal((await waitForHumanVerification(driver,new AbortController().signal,1000,primary,secondary)).identity,intended);
});
