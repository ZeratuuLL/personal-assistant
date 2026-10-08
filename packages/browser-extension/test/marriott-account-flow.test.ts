import test from 'node:test';
import assert from 'node:assert/strict';
import {performMarriottAccountProof} from '../src/hotel/providers/marriott/account.js';
import {marriottAccountEntryURL,marriottAccountProofAction,marriottAccountProofCleanupMs,validMarriottAccountProofResult,type MarriottAccountProofCommand} from '../src/hotel/providers/marriott/account-protocol.js';
import {marriottAccountPage} from '../src/hotel/providers/marriott/account-page.js';
import { HotelFlowError, type HotelBrowserApi, type HotelTab } from '../src/hotel/runtime.js';
import { hotelEntryDocument } from '../src/hotel/providers/marriott/tab-adapter.js';

const salt='a'.repeat(64),digest='c'.repeat(64),request:MarriottAccountProofCommand={source:'marriott',profile:'proof_test',action:marriottAccountProofAction,salt,budgetMs:68500};

function fixture(command:MarriottAccountProofCommand=request){
 const calls:string[]=[],owned=new Map<number,HotelTab>(),user={id:91,url:'https://example.invalid/private'};let documentId='original',state='ready',candidate:string|null=digest,identityCalls=0;
 // Page budgets and start times of each identity read, as actually dispatched.
 const budgets:number[]=[],readTimes:number[]=[];
 const hooks={
  permission:async()=>true,
  windows:async()=>[{id:3,type:'normal'}],
  remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);},
  identity:async():Promise<any[]>=>{identityCalls++;return [{documentId,result:{state,candidate}}];},
  pin:async():Promise<any[]>=>[{documentId,result:'ready'}],
  navigate:async()=>{},
 };
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.marriott.com/*']});calls.push('permission');return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('must not focus');}},
  tabs:{
   onCreated:{addListener:()=>calls.push('listen'),removeListener:()=>calls.push('unlisten')},
   create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});const value={id:37,url:'about:blank',status:'complete'};owned.set(37,value);calls.push('create');return value;},
   update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:marriottAccountEntryURL});await hooks.navigate();Object.assign(owned.get(id)!,options);calls.push('navigate');return {...owned.get(id)!};},
   get:async id=>{assert.equal(id,37);calls.push('get');const value=owned.get(id);if(!value)throw Error(`No tab with id: ${id}.`);return {...value};},
   query:async()=>[user,...owned.values()],
   remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);},
  },
  scripting:{executeScript:async(options:any)=>{
   assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);
   if(options.func===hotelEntryDocument){assert.deepEqual(options.args,['marriott']);calls.push('pin');return hooks.pin() as any;}
   assert.equal(options.func,marriottAccountPage);assert.deepEqual(options.args.slice(0,2),[marriottAccountEntryURL,salt]);assert.equal(options.args.length,3);assert.ok(Number.isSafeInteger(options.args[2])&&options.args[2]>=1000);budgets.push(options.args[2]);readTimes.push(Date.now());assert.deepEqual(options.target.documentIds,['original']);calls.push('identity');return hooks.identity() as any;
  }},
  runtime:{id:'extension',getURL:()=>{throw Error('no extension page');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,user,owned,budgets,readTimes,command,identityCalls:()=>identityCalls,setState:(value:string)=>{state=value;candidate=value==='ready'?digest:null;},setCandidate:(value:string|null)=>{candidate=value;},setDocument:(value:string)=>{documentId=value;},run:(signal=new AbortController().signal)=>performMarriottAccountProof(command,api,signal)};
}

async function flush(){for(let i=0;i<200;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<285&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow must remain bounded');const result=await pending;assert.ok(validMarriottAccountProofResult(result,f.command),JSON.stringify(result));return result;}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const flowMs=(budget:number)=>budget-marriottAccountProofCleanupMs(budget);

test('a 4s navigation under the default budget still yields two equal proofs 3s apart',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture();f.hooks.navigate=()=>sleep(4000);
 const result=await drive(t,f);assert.equal(result.outcome,'authenticated');assert.deepEqual(result.proof,{salt,identityDigest:digest});assert.equal(f.identityCalls(),2);
 assert.ok(f.readTimes[1]!-f.readTimes[0]!>=3000,'reads stay at least 3s apart');
 // The first page budget fits inside its half; every budget inside the flow deadline.
 assert.ok(f.budgets[0]!<=flowMs(68500)/2&&f.budgets.every(budget=>budget<=flowMs(68500)),JSON.stringify(f.budgets));
});

test('the worker 22s allocation (20.5s command) proves after 4s setup with cleanup inside the budget',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture({...request,budgetMs:20500});f.hooks.navigate=()=>sleep(4000);
 const result=await drive(t,f);assert.equal(result.outcome,'authenticated');assert.ok(result.elapsedMs<=20500,String(result.elapsedMs));
 assert.equal(marriottAccountProofCleanupMs(20500),4000);assert.ok(f.readTimes[1]!-f.readTimes[0]!>=3000);assert.ok(f.budgets.every(budget=>budget>=1000&&budget<=flowMs(20500)));
});

test('a stalled first read times out within its half and never consumes the second read window',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture();f.hooks.identity=()=>new Promise<any[]>(()=>{});
 const result=await drive(t,f);assert.equal(result.outcome,'timeout');assert.equal(result.stage,'first-read');assert.equal(result.proof,null);assert.equal(f.identityCalls(),0);assert.equal(f.budgets.length,1);
 assert.ok(result.elapsedMs<flowMs(68500)/2+1000,String(result.elapsedMs));assert.equal(result.cleanupComplete,true);
});

test('too little window refuses the page read and a hung second read never returns a proof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 // Minimum command: 15000 - 4000 cleanup = 11s flow; 7s navigation (inside its
 // 8s cap) leaves no room for a 3s gap plus two page reads.
 const short=fixture({...request,budgetMs:15000});short.hooks.navigate=()=>sleep(7000);
 const refused=await drive(t,short);assert.equal(refused.outcome,'timeout');assert.equal(refused.proof,null);assert.equal(short.budgets.length,0);assert.equal(refused.cleanupComplete,true);
 const hung=fixture({...request,budgetMs:20500}),identity=hung.hooks.identity;let reads=0;hung.hooks.identity=()=>++reads===1?identity():new Promise<any[]>(()=>{});
 const expired=await drive(t,hung);assert.equal(expired.outcome,'timeout');assert.equal(expired.stage,'second-read');assert.equal(expired.proof,null);assert.ok(expired.elapsedMs<=20500);
});

test('a slow closing pin is a timeout and never a proof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture({...request,budgetMs:20500}),pin=f.hooks.pin;
 f.hooks.pin=async()=>{if(f.identityCalls()===2)await sleep(7000);return pin();};
 const result=await drive(t,f);assert.equal(result.outcome,'timeout');assert.equal(result.proof,null);assert.equal(result.cleanupComplete,true);
});

test('invalid command budgets are refused before any browser work',async()=>{
 for(const budgetMs of [14999,68501,20000.5,undefined]){
  const f=fixture({...request,budgetMs} as MarriottAccountProofCommand);
  await assert.rejects(f.run(),(error:unknown)=>error instanceof HotelFlowError&&error.reason==='site-changed');assert.deepEqual(f.calls,[]);
 }
});

test('two matching proof reads on one pinned document return one proof after owned-tab cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture(),result=await drive(t,f);
 assert.equal(result.outcome,'authenticated');assert.deepEqual(result.proof,{salt,identityDigest:digest});assert.equal(f.identityCalls(),2);assert.ok(f.calls.includes('remove-37'));assert.equal(f.calls.includes('remove-'+f.user.id),false);assert.equal(f.owned.size,0);
});

test('permission and ordinary-window checks happen before creating any provider tab',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 for(const mode of ['permission','browser'] as const){const f=fixture();if(mode==='permission')f.hooks.permission=async()=>false;else f.hooks.windows=async()=>[];const result=await drive(t,f);assert.equal(result.outcome,mode==='permission'?'permission-required':'browser-required');assert.equal(f.calls.includes('create'),false);assert.equal(result.proof,null);}
});

test('account blank-create refusal is finite and never attempts provider navigation or focus',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture();let attempts=0;f.api.tabs.create=async options=>{attempts++;assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});throw Error('synthetic create refusal');};
 const result=await drive(t,f);assert.equal(result.outcome,'network-error');assert.equal(result.stage,'navigation');assert.equal(result.proof,null);assert.equal(result.cleanupComplete,true);assert.equal(attempts,1);assert.equal(f.calls.includes('navigate'),false);assert.equal(f.owned.size,0);
});

test('signed-out, access-denied and unavailable page states remain finite and proof-free',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 for(const state of ['signed-out','access-denied','unavailable'] as const){const f=fixture();f.setState(state);const result=await drive(t,f);assert.equal(result.outcome,state);assert.equal(result.proof,null);assert.equal(result.cleanupComplete,true);}
});

test('a signed-out page reason becomes the validated branch of its proof read; other outcomes carry none',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 // First proof read signed-out.
 const first=fixture();first.hooks.identity=async()=>[{documentId:'original',result:{state:'signed-out',candidate:null,reason:'session-1-401'}}];
 const a=await drive(t,first);assert.equal(a.outcome,'signed-out');assert.equal(a.stage,'complete');assert.equal(a.branch,'first-read:session-1-401');assert.ok(validMarriottAccountProofResult(a,request));
 // Second proof read signed-out after a ready first read.
 const second=fixture();let reads=0;second.hooks.identity=async()=>[{documentId:'original',result:++reads===1?{state:'ready',candidate:digest}:{state:'signed-out',candidate:null,reason:'identity-401'}}];
 const b=await drive(t,second);assert.equal(b.outcome,'signed-out');assert.equal(b.branch,'second-read:identity-401');assert.ok(validMarriottAccountProofResult(b,request));
 // No reason, or any non-signed-out outcome, leaves the branch null.
 const plain=fixture();plain.setState('signed-out');assert.equal((await drive(t,plain)).branch,null);
 const ok=fixture();assert.equal((await drive(t,ok)).branch,null);
 // The validator rejects a branch on another outcome or outside the fixed list.
 assert.equal(validMarriottAccountProofResult({...a,branch:'first-read:PRIVATE'},request),false);
 assert.equal(validMarriottAccountProofResult({...a,outcome:'unavailable',branch:'first-read:session-1-401'},request),false);
});

// v8: an unavailable page detail becomes the validated `unavailable` of its proof read.
test('an unavailable page detail is carried with its proof read; other outcomes carry none',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 // v9: the page's finite read shape travels unchanged with the detail.
 const none={cacheConsumer:'absent',dataConsumer:'absent',cacheMemState:'absent',dataMemState:'absent'},shape={session1:{...none,cacheConsumer:'string',cacheMemState:'authenticated'},identityStatus:'success',session2:'unobserved'};
 const first=fixture();first.hooks.identity=async()=>[{documentId:'original',result:{state:'unavailable',candidate:null,failure:{read:'identity',failure:'http-5xx',shape}}}];
 const a=await drive(t,first);assert.equal(a.outcome,'unavailable');assert.equal(a.stage,'complete');assert.equal(a.branch,null);
 assert.deepEqual(a.unavailable,{proofRead:'first-read',read:'identity',failure:'http-5xx',shape});assert.ok(validMarriottAccountProofResult(a,request));
 const later={session1:none,identityStatus:'absent',session2:{...none,dataConsumer:'null'}};
 const second=fixture();let reads=0;second.hooks.identity=async()=>[{documentId:'original',result:++reads===1?{state:'ready',candidate:digest}:{state:'unavailable',candidate:null,failure:{read:'session-2',failure:'authenticated-field',shape:later}}}];
 const b=await drive(t,second);assert.equal(b.outcome,'unavailable');assert.deepEqual(b.unavailable,{proofRead:'second-read',read:'session-2',failure:'authenticated-field',shape:later});assert.ok(validMarriottAccountProofResult(b,request));
 // A detail without the v9 shape is refused as an invalid page answer.
 const old=fixture();old.hooks.identity=async()=>[{documentId:'original',result:{state:'unavailable',candidate:null,failure:{read:'identity',failure:'http-5xx'}}}];
 assert.equal((await drive(t,old)).outcome,'invalid-response');
 // An older page answer without a detail stays unavailable with a null detail.
 const plain=fixture();plain.setState('unavailable');const c=await drive(t,plain);assert.equal(c.outcome,'unavailable');assert.equal(c.unavailable,null);
 assert.equal((await drive(t,fixture())).unavailable,null);
 // The validator rejects a detail on another outcome or outside the fixed lists.
 for(const bad of [{...a,outcome:'signed-out'},{...a,unavailable:{...a.unavailable!,failure:'PRIVATE'}},{...a,unavailable:{...a.unavailable!,proofRead:'third-read'}},{...a,unavailable:{...a.unavailable!,extra:true}},{...a,unavailable:{...a.unavailable!,shape:{...shape,identityStatus:'PRIVATE'}}}])
  assert.equal(validMarriottAccountProofResult(bad,request),false,JSON.stringify(bad.unavailable));
});

test('digest, URL or document drift between reads cannot produce proof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 const digestDrift=fixture(),originalIdentity=digestDrift.hooks.identity;let first=true;digestDrift.hooks.identity=async()=>{const rows=await originalIdentity();if(!first)rows[0].result={state:'ready',candidate:'d'.repeat(64)};first=false;return rows;};
 assert.equal((await drive(t,digestDrift)).outcome,'context-changed');
 const documentDrift=fixture(),originalPin=documentDrift.hooks.pin;let pins=0;documentDrift.hooks.pin=async()=>{const rows=await originalPin();if(++pins>4)rows[0].documentId='replacement';return rows;};
 assert.equal((await drive(t,documentDrift)).outcome,'context-changed');
 const urlDrift=fixture(),original=urlDrift.hooks.identity;urlDrift.hooks.identity=async()=>{const rows=await original();urlDrift.owned.set(37,{id:37,url:'https://www.marriott.com/sign-in.mi',status:'complete'});return rows;};
 assert.equal((await drive(t,urlDrift)).outcome,'context-changed');
});

test('cleanup failure discards a completed proof and does not expose the underlying error',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture();f.hooks.remove=async()=>{throw Error('PRIVATE CLEANUP ERROR');};const result=await drive(t,f);
 assert.equal(result.outcome,'cleanup-failed');assert.equal(result.stage,'cleanup');assert.equal(result.cleanupComplete,false);assert.equal(result.proof,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});

test('cancellation after the first read prevents the second read and still closes the owned tab',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture(),controller=new AbortController(),original=f.hooks.identity;f.hooks.identity=async()=>{const rows=await original();controller.abort();return rows;};const result=await drive(t,f,controller.signal);
 assert.equal(result.outcome,'cancelled');assert.equal(result.proof,null);assert.equal(f.identityCalls(),1);assert.equal(result.cleanupComplete,true);assert.ok(f.calls.includes('remove-37'));
});

test('malformed page reply is invalid-response and never releases its private fields',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});const f=fixture();f.hooks.identity=async()=>[{documentId:'original',result:{state:'ready',candidate:digest,memberNumber:'PRIVATE'}}];const result=await drive(t,f);
 assert.equal(result.outcome,'invalid-response');assert.equal(result.proof,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});
