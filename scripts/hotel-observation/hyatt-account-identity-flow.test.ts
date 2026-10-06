import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattAccountIdentity} from './hyatt-account-identity-flow.js';
import {hyattAccountIdentityUrl,validHyattAccountIdentityRequest,validHyattAccountIdentityResult,type HyattAccountIdentityRequest} from './hyatt-account-identity-protocol.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import {hyattAccountIdentityPage} from './hyatt-account-identity-page.js';
import type {HotelBrowserApi,HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
const salt='a'.repeat(64);
const request:HyattAccountIdentityRequest={source:'hyatt',profile:'probe_test',salt,nonce:'b'.repeat(32)};
const digest='c'.repeat(64);
function fixture(){
 const calls:string[]=[],owned=new Map<number,HotelTab>(),user={id:91,url:'https://example.invalid/private'};let doc='original',reads=0,candidates=[digest],identityState='ready';
 const hooks={permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],create:async()=>{const value={id:37,url:'about:blank'};owned.set(37,value);return value;},update:async()=>{const value={id:37,url:hyattAccountIdentityUrl,status:'complete'};owned.set(37,value);return value;},get:async(id:number)=>({...owned.get(id)!}),pin:async():Promise<any[]>=>[{documentId:doc,result:'ready'}],identity:async():Promise<any[]>=>{reads++;return [{documentId:doc,result:{state:identityState,candidates}}];},query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);}};
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});calls.push('permission');return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No focus');}},
  tabs:{onCreated:{addListener:()=>{calls.push('listen');},removeListener:()=>{calls.push('unlisten');}},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:hyattAccountIdentityUrl});calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>{calls.push('query');return hooks.query();},remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);if(options.func===hyattNativeResultDocument){assert.deepEqual(options.args,[hyattAccountIdentityUrl]);calls.push('pin');return hooks.pin() as any;}assert.equal(options.func,hyattAccountIdentityPage);assert.deepEqual(options.args,[hyattAccountIdentityUrl,salt]);assert.deepEqual(options.target.documentIds,['original']);calls.push('identity');return hooks.identity() as any;}},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,owned,setState:(state:string)=>{identityState=state;if(state!=='ready')candidates=[];},setCandidates:(value:string[])=>{candidates=value;},run:(signal=new AbortController().signal)=>performHyattAccountIdentity(request,api,signal)};
}
async function flush(){for(let i=0;i<200;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<285&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow must be bounded');const result=await pending;assert.ok(validHyattAccountIdentityResult(result,request),JSON.stringify(result));return result;}
test('two matching single-candidate reads on the pinned document yield exactly one AccountProof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const f=fixture();const result=await drive(t,f);
 assert.equal(result.outcome,'stable-unique');assert.equal(result.stage,'complete');assert.deepEqual(result.proofs,[{salt,identityDigest:digest}]);assert.equal(result.firstCandidateCount,1);assert.equal(result.secondCandidateCount,1);assert.equal(f.calls.filter(v=>v==='identity').length,2);assert.ok(f.calls.includes('remove-37'));
});
test('digest drift between the two reads on the same pinned document is reported as ambiguous, never a proof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const f=fixture(),identity=f.hooks.identity;let first=true;
 f.hooks.identity=async()=>{const rows=await identity();if(!first)rows[0].result={state:'ready',candidates:['d'.repeat(64)]};first=false;return rows;};
 const result=await drive(t,f);assert.equal(result.outcome,'ambiguous');assert.deepEqual(result.proofs,[]);assert.equal(result.firstCandidateCount,1);assert.equal(result.secondCandidateCount,1);
});
test('multiple candidates in a single read cannot be resolved to one identity',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const f=fixture();f.setCandidates([digest,'d'.repeat(64)]);const result=await drive(t,f);
 assert.equal(result.outcome,'ambiguous');assert.deepEqual(result.proofs,[]);assert.equal(result.firstCandidateCount,2);
});
test('signed-out, challenge, access-denied and zero-candidate unavailable are distinct finite outcomes',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 for(const [state,outcome] of [['signed-out','signed-out'],['challenge','challenge'],['access-denied','access-denied']] as const){
  const f=fixture();f.setState(state);const result=await drive(t,f);assert.equal(result.outcome,outcome);assert.deepEqual(result.proofs,[]);assert.equal(f.calls.filter(v=>v==='identity').length,1);
 }
 const f=fixture();f.setCandidates([]);const result=await drive(t,f);assert.equal(result.outcome,'unavailable');assert.deepEqual(result.proofs,[]);
});
test('cleanup failure discards any observed proof and never reports stable-unique',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const f=fixture();f.hooks.remove=async()=>{throw Error('PRIVATE');};const result=await drive(t,f);
 assert.equal(result.outcome,'cleanup-failed');assert.equal(result.cleanupComplete,false);assert.deepEqual(result.proofs,[]);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});
test('cancellation during the wait between reads never resolves to a proof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const f=fixture(),controller=new AbortController(),identity=f.hooks.identity;let calls=0;
 f.hooks.identity=async()=>{calls++;if(calls===1)controller.abort();return identity();};
 const result=await drive(t,f,controller.signal);assert.equal(result.outcome,'cancelled');assert.deepEqual(result.proofs,[]);assert.ok(result.cleanupComplete);
});
test('settling timeout reports only a finite state classification',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const f=fixture();f.hooks.pin=async()=>[{documentId:'original',result:'loading'}];const result=await drive(t,f);
 assert.equal(result.outcome,'timeout');assert.equal(result.stage,'settle');assert.equal(result.settleObservation,'exact-loading');assert.deepEqual(result.proofs,[]);assert.ok(result.cleanupComplete);
});
test('invalid requests cannot start and the flow never navigates before permission/browser checks pass',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 for(const mode of ['permission','browser']){const f=fixture();if(mode==='permission')f.hooks.permission=async()=>false;else f.hooks.windows=async()=>[];const result=await drive(t,f);assert.equal(result.outcome,mode==='permission'?'permission-required':'browser-required');assert.equal(f.calls.includes('create'),false);}
 const f=fixture();for(const invalid of [{...request,salt:'bad'},{...request,salt:salt.toUpperCase()},{...request,profile:'../private'},{...request,nonce:'bad'},{...request,extra:'x'}])
  {assert.equal(validHyattAccountIdentityRequest(invalid),false);await assert.rejects(performHyattAccountIdentity(invalid as any,f.api,new AbortController().signal));}
 assert.deepEqual(f.calls,[]);
});
test('result schema rejects corrupted envelopes and enforces the mutual proof/count/stage invariants',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-17T00:00:00Z')});
 const good=await drive(t,fixture());
 for(const patch of [{proofs:[{salt,identityDigest:digest},{salt,identityDigest:digest}]},{firstCandidateCount:2},{secondCandidateCount:0},{stage:'settle'},{settleObservation:'pending'},{outcome:'ambiguous'},{cleanupComplete:false},{profile:'other'},{proofs:[{salt:'bad',identityDigest:digest}]}])
  assert.equal(validHyattAccountIdentityResult({...good,...patch},request),false);
 const unavailable={...good,outcome:'unavailable',proofs:[],firstCandidateCount:0,secondCandidateCount:0};assert.ok(validHyattAccountIdentityResult(unavailable,request));
 assert.equal(validHyattAccountIdentityResult({...unavailable,proofs:[{salt,identityDigest:digest}]},request),false);
});
