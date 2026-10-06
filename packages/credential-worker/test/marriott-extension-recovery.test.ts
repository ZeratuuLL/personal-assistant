import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {recoverMarriottExtensionAccount,type MarriottRecoveryHost} from '../src/marriott-extension-recovery.js';
import type {MarriottWorkerState,MarriottWorkerStateAccess} from '../src/marriott-state.js';
import type {Credential} from '../src/recovery.js';
import {recoveryEvents} from '../src/outcome.js';

function fixture(options:{initial?:'authenticated'|'signed-out';fresh?:'authenticated'|'signed-out'|'invalid';suppressed?:boolean;accountSuppressed?:boolean;closeFails?:boolean;bound?:boolean;mismatch?:boolean;recovered?:'authenticated'|{status:string;phase?:string};waitMs?:number;recoverMs?:number;branch?:string;freshProof?:{outcome:string;stage:string;unavailable?:unknown};initialProof?:{outcome:string;stage:string;unavailable?:unknown}}={}){
 // A controllable worker clock: startedAt 0, so the automatic deadline is 80s.
 const clock={at:0},timeouts:number[]=[];
 const profile='personal',directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','marriott',profile),proof={salt:'unused',identityDigest:'b'.repeat(64)},order:string[]=[],events:string[]=[];
 let marker=options.suppressed===true,checks=0,recoveries=0,established=0,clears=0;
 const state:MarriottWorkerState={connection:{version:2,token:'c'.repeat(64),port:12345,publicKey:'synthetic',extensionId:'a'.repeat(32),extensionDirectory:'extension'},route:{version:1,source:'marriott',profile,transport:{source:'hilton',profile:'personal'}},...(options.bound?{binding:{version:1,source:'marriott' as const,profile,transport:{source:'hilton' as const,profile:'personal',extensionId:'a'.repeat(32)},salt:'d'.repeat(64),identityDigest:'b'.repeat(64),establishedAt:1}}:{})};
 const access:MarriottWorkerStateAccess={read:()=>state,suppressed:()=>marker,accountSuppressed:()=>options.accountSuppressed===true,suppress:()=>{order.push('suppress');marker=true;},clear:()=>{order.push('clear');marker=false;clears++;return true;},reauthorize:()=>{marker=false;return true;},clearVerified:()=>{marker=false;clears++;return true;},establish:(_directory,_profile,_state,value)=>{order.push('establish');proof.salt=value.salt;proof.identityDigest=value.identityDigest;established++;}};
 const account=(request:any,outcome:'authenticated'|'signed-out')=>({kind:'marriott-account-proof-v1',source:'marriott',profile,outcome,stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:outcome==='authenticated'?{salt:request.salt,identityDigest:(options.mismatch?'e':'b').repeat(64)}:null,cleanupComplete:true,branch:outcome==='signed-out'?options.branch??null:null,unavailable:null});
 const host:MarriottRecoveryHost={wait:async()=>{order.push('wait');clock.at+=options.waitMs??0;},marriottAccountProof:async(request,_signal,timeout)=>{timeouts.push(timeout);checks++;order.push(checks===1?'initial-proof':'fresh-proof');if(checks>1&&options.fresh==='invalid')return {kind:'PRIVATE_INVALID'} as any;const scripted=checks===1?options.initialProof:options.freshProof;if(scripted)return {kind:'marriott-account-proof-v1',source:'marriott',profile,elapsedMs:1,settleObservation:'none',proof:null,cleanupComplete:true,branch:null,unavailable:null,...scripted} as any;return account(request,checks===1?(options.initial??'signed-out'):(options.fresh as 'authenticated'|'signed-out'|undefined??'authenticated')) as any;},recoverMarriott:async request=>{clock.at+=options.recoverMs??0;recoveries++;order.push('recover');assert.equal(marker,true);assert.deepEqual(request.credential,{username:'SYNTHETIC_USERNAME',password:'SYNTHETIC_SECRET'});if(options.recovered==='authenticated')return {status:'authenticated',proof:{salt:request.salt,identityDigest:'b'.repeat(64)}};return (options.recovered??{status:'password-effect-unknown',phase:'response'}) as any;},close:async()=>{order.push('close');if(options.closeFails)throw Error('close');}};
 const credential:Credential={username:'SYNTHETIC_USERNAME',password:'SYNTHETIC_SECRET'},hostOptions:unknown[]=[];
 const runtime={signal:new AbortController().signal,startedAt:0,now:()=>clock.at,onEvent:(event:any)=>events.push(event),onVerificationReady:()=>{},hostFactory:async(_connection:any,value:any)=>{hostOptions.push(value);return host;},state:access};
 return {directory,profile,credential,runtime,order,events,hostOptions,timeouts,counts:()=>({marker,checks,recoveries,established,clears})};
}

test('Marriott bootstrap proves signed-out before one credential dispatch and binds only after fresh proof and host close',async()=>{const f=fixture(),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.equal(answer,'authenticated');assert.deepEqual(f.order,['wait','initial-proof','suppress','recover','fresh-proof','close','establish','clear']);assert.deepEqual(f.hostOptions,[{cleanupTimeoutMs:8000}]);assert.deepEqual(f.credential,{username:'',password:''});assert.deepEqual(f.counts(),{marker:false,checks:2,recoveries:1,established:1,clears:1});assert.deepEqual(f.events.slice(-3),['account-bound','account-verified','session-authenticated']);});
test('Marriott reuses an already authenticated ordinary session without credential dispatch',async()=>{const f=fixture({initial:'authenticated'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.equal(answer,'authenticated');assert.deepEqual(f.order,['wait','initial-proof','close','establish']);assert.deepEqual(f.counts(),{marker:false,checks:1,recoveries:0,established:1,clears:0});});
test('Marriott unknown password effect remains suppressed and cannot bind without independent proof',async()=>{const f=fixture({fresh:'signed-out'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.equal(answer,'unknown-page');assert.deepEqual(f.order,['wait','initial-proof','suppress','recover','fresh-proof','close']);assert.deepEqual(f.counts(),{marker:true,checks:2,recoveries:1,established:0,clears:0});});
test('Marriott prior suppression blocks another password attempt and failed cleanup cannot bind',async()=>{const suppressed=fixture({suppressed:true});assert.equal(await recoverMarriottExtensionAccount(suppressed.directory,suppressed.profile,suppressed.credential,suppressed.runtime),'unknown-page');assert.equal(suppressed.counts().recoveries,0);const close=fixture({initial:'authenticated',closeFails:true});assert.equal(await recoverMarriottExtensionAccount(close.directory,close.profile,close.credential,close.runtime),'failed');assert.equal(close.counts().established,0);});
test('Marriott bound recovery reuses the binding salt, verifies its identity and never replaces the binding',async()=>{const f=fixture({bound:true}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.equal(answer,'authenticated');assert.deepEqual(f.order,['wait','initial-proof','suppress','recover','fresh-proof','close','clear']);assert.deepEqual(f.counts(),{marker:false,checks:2,recoveries:1,established:0,clears:1});assert.deepEqual(f.events.slice(-2),['account-verified','session-authenticated']);assert.ok(!f.events.includes('account-bound'));});
test('Marriott bound recovery retains suppression when the fresh account differs from the binding',async()=>{const f=fixture({bound:true,mismatch:true}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.equal(answer,'failed');assert.equal(f.counts().marker,true);assert.equal(f.counts().established,0);assert.ok(f.events.includes('account-mismatch'));});
test('Marriott bound recovery honors the harness suppression marker before password dispatch',async()=>{const f=fixture({bound:true,accountSuppressed:true}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);assert.equal(answer,'unknown-page');assert.equal(f.counts().recoveries,0);assert.ok(f.events.includes('password-effect-unknown'));});

// Evidence only: every non-authenticated branch names itself and keeps the marker.
function finite(events:string[]){
 assert.ok(new Set(events).size<=23);for(const event of events)assert.ok((recoveryEvents as readonly string[]).includes(event),event);
 assert.doesNotMatch(JSON.stringify(events),/SYNTHETIC_SECRET|SYNTHETIC_USERNAME|PRIVATE/);
}
test('Marriott receipts distinguish suppression before dispatch from a post-dispatch signed-out proof',async()=>{
 const before=fixture({suppressed:true});assert.equal(await recoverMarriottExtensionAccount(before.directory,before.profile,before.credential,before.runtime),'unknown-page');
 assert.deepEqual(before.events,['marriott-proof-suppressed-before-dispatch','password-effect-unknown']);assert.equal(before.counts().recoveries,0);assert.equal(before.counts().marker,true);finite(before.events);
 const after=fixture({fresh:'signed-out'});assert.equal(await recoverMarriottExtensionAccount(after.directory,after.profile,after.credential,after.runtime),'unknown-page');
 assert.deepEqual(after.events,['marriott-recovery-armed','marriott-recovery-response','marriott-proof-fresh-outcome-signed-out','marriott-proof-fresh-stage-complete','marriott-proof-fresh-signed-out','password-effect-unknown']);assert.equal(after.counts().marker,true);finite(after.events);
});
test('Marriott records the extension phase without treating pre-submission phases as no attempt',async()=>{
 const f=fixture({recovered:{status:'unknown-page',phase:'form'},fresh:'signed-out'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'unknown-page');assert.deepEqual(f.events,['marriott-recovery-armed','marriott-recovery-form','marriott-proof-fresh-outcome-signed-out','marriott-proof-fresh-stage-complete','marriott-proof-fresh-signed-out','password-effect-unknown']);
 assert.equal(f.counts().marker,true);assert.equal(f.counts().clears,0);finite(f.events);
});
test('Marriott fresh signed-out proof records its fixed branch and keeps the marker and result',async()=>{
 for(const [branch,event] of [['first-read:session-1-401','marriott-proof-branch-first-read-session-1-401'],['second-read:identity-401','marriott-proof-branch-second-read-identity-401'],['first-read:session-2-false','marriott-proof-branch-first-read-session-2-false']] as const){
  const f=fixture({fresh:'signed-out',branch}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.equal(answer,'unknown-page');assert.deepEqual(f.events,['marriott-recovery-armed','marriott-recovery-response','marriott-proof-fresh-outcome-signed-out','marriott-proof-fresh-stage-complete','marriott-proof-fresh-signed-out',event,'password-effect-unknown']);
  assert.equal(f.counts().marker,true);assert.equal(f.counts().recoveries,1);finite(f.events);
 }
 // Every branch event is a fixed outcome event.
 for(const read of ['first-read','second-read'])for(const reason of ['session-1-false','session-1-401','identity-401','session-2-false','session-2-401'])assert.ok((recoveryEvents as readonly string[]).includes(`marriott-proof-branch-${read}-${reason}`));
});
// v6: the validated fresh proof's fixed outcome and stage are recorded; the
// result follows the unchanged branches (unknown effect, transient, or failed).
test('Marriott records every non-authenticated fresh proof outcome and stage with unchanged results',async()=>{
 const unknownEffect={status:'password-effect-unknown',phase:'response'};
 const cases:[{status:string;phase?:string},{outcome:string;stage:string},string][]=[
  [unknownEffect,{outcome:'timeout',stage:'second-read'},'unknown-page'],
  [unknownEffect,{outcome:'context-changed',stage:'settle'},'unknown-page'],
  [unknownEffect,{outcome:'unavailable',stage:'complete'},'unknown-page'],
  [{status:'unknown-page',phase:'form'},{outcome:'timeout',stage:'second-read'},'network-error'],
  [{status:'unknown-page',phase:'form'},{outcome:'network-error',stage:'navigation'},'network-error'],
  [{status:'unknown-page',phase:'form'},{outcome:'context-changed',stage:'settle'},'failed'],
  [{status:'unknown-page',phase:'form'},{outcome:'unavailable',stage:'complete'},'failed'],
 ];
 for(const [recovered,freshProof,expected] of cases){
  const f=fixture({recovered,freshProof}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime),label=JSON.stringify([recovered,freshProof]);
  assert.equal(answer,expected,label);
  assert.deepEqual(f.events,['marriott-recovery-armed',`marriott-recovery-${recovered.phase}`,`marriott-proof-fresh-outcome-${freshProof.outcome}`,`marriott-proof-fresh-stage-${freshProof.stage}`,...(expected==='unknown-page'?['password-effect-unknown']:[])],label);
  assert.equal(f.counts().marker,true,label);assert.equal(f.counts().established,0,label);finite(f.events);
 }
 // Every fixed outcome and stage event is allowlisted.
 for(const outcome of ['authenticated','signed-out','access-denied','unavailable','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'])assert.ok((recoveryEvents as readonly string[]).includes(`marriott-proof-fresh-outcome-${outcome}`),outcome);
 for(const stage of ['initialize','navigation','settle','first-read','wait','second-read','cleanup','complete'])assert.ok((recoveryEvents as readonly string[]).includes(`marriott-proof-fresh-stage-${stage}`),stage);
});
// v8: an unavailable proof's fixed detail is recorded for the initial and fresh proof; results unchanged.
test('Marriott records unavailable proof details with unchanged results',async()=>{
 const none={cacheConsumer:'absent',dataConsumer:'absent',cacheMemState:'absent',dataMemState:'absent'};
 const early={session1:{...none,cacheConsumer:'string',cacheMemState:'authenticated'},identityStatus:'success',session2:'unobserved'};
 const detail={proofRead:'second-read',read:'identity',failure:'member-number',shape:early};
 const initial=fixture({initialProof:{outcome:'unavailable',stage:'complete',unavailable:detail}}),before=await recoverMarriottExtensionAccount(initial.directory,initial.profile,initial.credential,initial.runtime);
 assert.equal(before,'failed');
 assert.deepEqual(initial.events,['marriott-proof-unavailable-proof-second-read','marriott-proof-unavailable-read-identity','marriott-proof-unavailable-failure-member-number',
  'marriott-proof-shape-s1-cache-consumer-string','marriott-proof-shape-s1-data-consumer-absent','marriott-proof-shape-s1-cache-memstate-authenticated','marriott-proof-shape-s1-data-memstate-absent','marriott-proof-shape-s2-unobserved','marriott-proof-shape-status-success']);
 assert.equal(initial.counts().recoveries,0,'no credential dispatch');assert.equal(initial.counts().marker,false);finite(initial.events);
 const late={session1:none,identityStatus:'absent',session2:{...none,dataConsumer:'null'}};
 const fresh=fixture({freshProof:{outcome:'unavailable',stage:'complete',unavailable:{proofRead:'first-read',read:'session-2',failure:'authenticated-field',shape:late}}}),after=await recoverMarriottExtensionAccount(fresh.directory,fresh.profile,fresh.credential,fresh.runtime);
 assert.equal(after,'unknown-page');
 assert.deepEqual(fresh.events,['marriott-recovery-armed','marriott-recovery-response','marriott-proof-fresh-outcome-unavailable','marriott-proof-fresh-stage-complete','marriott-proof-unavailable-proof-first-read','marriott-proof-unavailable-read-session-2','marriott-proof-unavailable-failure-authenticated-field',
  'marriott-proof-shape-s1-cache-consumer-absent','marriott-proof-shape-s1-data-consumer-absent','marriott-proof-shape-s1-cache-memstate-absent','marriott-proof-shape-s1-data-memstate-absent',
  'marriott-proof-shape-s2-cache-consumer-absent','marriott-proof-shape-s2-data-consumer-null','marriott-proof-shape-s2-cache-memstate-absent','marriott-proof-shape-s2-data-memstate-absent','marriott-proof-shape-status-absent','password-effect-unknown']);
 // A detail without the v9 shape is an invalid proof: no evidence events from it.
 const old=fixture({freshProof:{outcome:'unavailable',stage:'complete',unavailable:{proofRead:'first-read',read:'session-2',failure:'authenticated-field'}}});
 assert.equal(await recoverMarriottExtensionAccount(old.directory,old.profile,old.credential,old.runtime),'failed');assert.ok(old.events.includes('marriott-proof-fresh-invalid'));
 assert.equal(fresh.counts().marker,true);finite(fresh.events);
 // Without a detail no unavailable events are added.
 const plain=fixture({freshProof:{outcome:'unavailable',stage:'complete'}});await recoverMarriottExtensionAccount(plain.directory,plain.profile,plain.credential,plain.runtime);
 assert.equal(plain.events.some(event=>event.startsWith('marriott-proof-unavailable-')),false);
});
test('Marriott records the fixed response observation exit before the fresh proof',async()=>{
 for(const reason of ['pending','path','origin','document','pin-error','page-unknown','deadline']){
  const f=fixture({recovered:{status:'password-effect-unknown',phase:'response',stage:`marriott-response-${reason}`} as never,fresh:'signed-out'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
  assert.equal(answer,'unknown-page',reason);
  assert.deepEqual(f.events,['marriott-recovery-armed','marriott-recovery-response',`marriott-response-${reason}`,'marriott-proof-fresh-outcome-signed-out','marriott-proof-fresh-stage-complete','marriott-proof-fresh-signed-out','password-effect-unknown'],reason);
  assert.equal(f.counts().marker,true,reason);finite(f.events);
 }
 // A response stage proven by the fresh proof still binds normally.
 const ok=fixture({recovered:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-path'} as never}),answer=await recoverMarriottExtensionAccount(ok.directory,ok.profile,ok.credential,ok.runtime);
 assert.equal(answer,'authenticated');assert.deepEqual(ok.events,['marriott-recovery-armed','marriott-recovery-response','marriott-response-path','account-bound','account-verified','session-authenticated']);
});
test('Marriott invalid fresh proof is named and keeps the marker',async()=>{
 const f=fixture({fresh:'invalid'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'failed');assert.deepEqual(f.events,['marriott-recovery-armed','marriott-recovery-response','marriott-proof-fresh-invalid']);assert.equal(f.counts().marker,true);finite(f.events);
});
test('Marriott authenticated recovery records only the armed stage before success',async()=>{
 const f=fixture({recovered:'authenticated'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'authenticated');assert.deepEqual(f.events,['marriott-recovery-armed','account-bound','account-verified','session-authenticated']);finite(f.events);
});

// A pre-fill form refusal records its one fixed reason; the marker is unchanged.
test('Marriott records the fixed pre-fill form stage and keeps the marker',async()=>{
 const f=fixture({recovered:{status:'unknown-page',phase:'form',stage:'marriott-form-submit-disabled'} as never,fresh:'signed-out'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'unknown-page');assert.ok(f.events.includes('marriott-recovery-form'));assert.ok(f.events.includes('marriott-form-submit-disabled'));
 assert.equal(f.counts().marker,true);assert.equal(f.counts().established,0);finite(f.events);
});

// v4: filled but the site never enabled its submit; no click, marker kept.
test('Marriott records a no-click submit-not-ready attempt and keeps the marker',async()=>{
 const f=fixture({recovered:{status:'password-submit-not-ready',phase:'submission'},fresh:'signed-out'}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'unknown-page');assert.ok(f.events.includes('marriott-recovery-submission'));
 assert.equal(f.counts().marker,true);assert.equal(f.counts().established,0);finite(f.events);
});

// Unchanged 22s proof allocation; the minimum command budget (15s + 1.5s
// margin) is checked before each proof so it is never dispatched to be refused.
test('Marriott proofs keep the 22s allocation and pass it to the host unchanged',async()=>{
 const f=fixture(),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'authenticated');assert.deepEqual(f.timeouts,[22000,22000]);
});
test('Marriott refuses an initial proof below the minimum budget before any proof or suppression',async()=>{
 // 64s of reconnect wait leaves 16s of the 80s automatic deadline.
 const f=fixture({waitMs:64000}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'network-error');assert.deepEqual(f.events,['hotel-budget-insufficient']);assert.deepEqual(f.timeouts,[]);
 assert.deepEqual(f.counts(),{marker:false,checks:0,recoveries:0,established:0,clears:0});finite(f.events);
});
test('Marriott refuses a fresh proof below the minimum budget after dispatch and keeps the marker',async()=>{
 // Recovery ends at 64s, leaving 16s: no fresh proof is requested or claimed.
 const f=fixture({recoverMs:64000,recovered:{status:'unknown-page',phase:'response'}}),answer=await recoverMarriottExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'network-error');assert.deepEqual(f.timeouts,[22000]);assert.ok(f.events.includes('hotel-budget-insufficient'));
 assert.deepEqual(f.counts(),{marker:true,checks:1,recoveries:1,established:0,clears:0});assert.equal(f.events.includes('session-authenticated'),false);finite(f.events);
});
