// Fresh dynamic complements to all 15 original callbacks / 79 calls / 126
// requests in fixture-requests: #8 preflight and history, #9 budgets, #10-12
// controlled timers, #13 body and digest clock boundaries, #4 digest failure.
// Fine legacy diagnostics remain the unchanged source assertions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {FixtureDriver} from './fixtures/hotel-provider-replay.js';
import type {EndpointId} from '../src/hotel/connector/security-registry.js';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture} from './fixtures/hotel-primitives.js';
const file=new URL('./marriott-account-page.test.ts',import.meta.url);
const legacy:any={};let issued=0,signalStarted:()=>void,started:Promise<void>,activePhase='',hashes=0,observations:any[]=[];
const driver:FixtureDriver={names:['marriottAccountPage'],dispatch(_name,args,_context,dom){
 assert.ok(dom);const win=dom.window,sourceDigest=win.crypto.subtle.digest.bind(win.crypto.subtle),sourceNow=win.Date.now.bind(win.Date),sourceFetch=win.fetch.bind(win);
 const savedNow=Object.getOwnPropertyDescriptor(Date,'now')!,savedCrypto=Object.getOwnPropertyDescriptor(globalThis,'crypto')!;
 Object.defineProperty(Date,'now',{value:sourceNow,configurable:true,writable:true});
 Object.defineProperty(globalThis,'crypto',{configurable:true,value:{getRandomValues:webcrypto.getRandomValues.bind(webcrypto),randomUUID:webcrypto.randomUUID.bind(webcrypto),subtle:{digest:async(algorithm:AlgorithmIdentifier,data:BufferSource)=>{hashes++;return activePhase==='session-2'?sourceDigest(algorithm,data):webcrypto.subtle.digest(algorithm,data)}}}});
 const f=attachPrimitiveFixture(dom,{provider:'marriott'});f.context.deadline=Date.now()+args[2];
 Object.defineProperty(win,'fetch',{configurable:true,value:(raw:string,init:RequestInit)=>{
  const url=new URL(raw);assert.equal(url.origin,'https://www.marriott.com');assert.ok(['/mi/phoenix-gateway/session','/mi/phoenix-account-auth/v2/userDetails'].includes(url.pathname));assert.equal(url.search,'');assert.equal(url.hash,'');assert.equal(init.method,'GET');assert.equal(init.credentials,'include');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');assert.deepEqual(JSON.parse(JSON.stringify(init.headers)),{accept:'application/json','content-type':'application/json'});issued++;signalStarted?.();return sourceFetch(url.pathname,init);
 }});
 return (async()=>{const empty=(state:string)=>({state,candidate:null});try{
  if(!Number.isSafeInteger(args[2])||args[2]<1000||args[2]>60000||!/^[a-f0-9]{64}$/.test(args[1])||win.location.href!==args[0])return empty('context-changed');
  const document=await f.pin();let firstDigest;
  for(const [index,endpoint]of ['marriott.session','marriott.identity','marriott.session'].entries()){
   activePhase=['session-1','identity','session-2'][index]!;let r;
   try{r=await f.execute('fetch.read',{document,endpoint:endpoint as EndpointId,input:{},salt:args[1]});}catch(e:any){if(e.code==='timeout')return empty(Date.now()>=f.context.deadline?'timeout':'unavailable');if(['document-changed','unauthorized-origin'].includes(e.code))return empty('context-changed');assert.ok(['oversized','redirect-refused','network-error','internal-error'].includes(e.code),e.code);return empty('unavailable')}
   observations.push(r);assert.equal(r.complete,true);assert.deepEqual(r.public,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
   const fact=(id:string)=>r.facts.find((f:any)=>f.id===id)?.value;const status=fact('http.status');if(status===401)return {...empty('signed-out'),reason:activePhase+'-401'};if(status===403||status===429)return empty('access-denied');if(status!==200||fact('response.json')!=='true')return empty('unavailable');
   if(endpoint==='marriott.identity'){if(fact('identity.status')!=='success')return empty('unavailable');continue}
   if(fact('session.authenticated')==='false')return {...empty('signed-out'),reason:activePhase+'-false'};if(fact('session.authenticated')!=='true')return empty('unavailable');if(['session.cache-mem-state-exact','session.data-mem-state-exact'].some(id=>fact(id)==='unauthenticated'))return empty('unavailable');const proof=r.identities.find((i:any)=>i.id==='marriott.consumer');if(proof.shape!=='valid')return empty('unavailable');if(index===0)firstDigest=proof.digest;else if(firstDigest!==proof.digest)return empty('unavailable');
  }
  // The capture is a past snapshot. This final existing primitive establishes
  // current document/pin continuity after the worker completed its digest.
  try{await f.execute('document.probe',{document,facts:['document.same']})}catch(e:any){if(e.code==='timeout')return empty('timeout');assert.ok(['document-changed','unauthorized-origin'].includes(e.code),e.code);return empty('context-changed')}
  return {state:'ready',candidate:firstDigest};
 }finally{Object.defineProperty(Date,'now',savedNow);Object.defineProperty(globalThis,'crypto',savedCrypto)}})();
 }};
assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),'3d6ab982c5cd06ebf0ff1e5f95a6684a47f022f1bd8e588ce6b6278c4e2dfde5');
await originalProviderCases(file,{names:['fixture','session','member','href','salt','consumer'],into:legacy},driver);
function prepare(){issued=0;hashes=0;observations=[];started=new Promise(r=>signalStarted=r)}
test('fresh original body and worker-digest mutation boundaries',async()=>{
 for(const index of [0,1,2]){prepare();const clock={at:1000000},replies=[legacy.session(true),legacy.member(),legacy.session(true)];replies[index]={...replies[index],after:()=>{clock.at+=2500}};const f=legacy.fixture(replies,legacy.href,{clock});try{assert.deepEqual(await f.run(legacy.href,legacy.salt,2000),{state:'timeout',candidate:null})}finally{f.close()}}
 for(const kind of ['late','within','throw','href']){prepare();const clock={at:1000000};let triggered=0;const f=legacy.fixture([legacy.session(true),legacy.member(),legacy.session(true)],legacy.href,{clock,onDigest(){triggered++;if(kind==='late')clock.at+=2500;if(kind==='within')clock.at+=500;if(kind==='throw')throw Error('PRIVATE');if(kind==='href')f.w.history.replaceState({},'',legacy.href+'changed')}});try{const r=await f.run(legacy.href,legacy.salt,2000);assert.equal(triggered,1);assert.equal(issued,3);assert.equal(r.state,kind==='late'?'timeout':kind==='within'?'ready':kind==='href'?'context-changed':'unavailable');assert.equal(hashes,2)}finally{f.close()}}
 prepare();let changed=false;const f=legacy.fixture([{...legacy.session(true),after(){if(!changed){changed=true;f.w.history.replaceState({},'',legacy.href+'changed')}}}]);try{assert.deepEqual(await f.run(),{state:'context-changed',candidate:null});assert.equal(issued,1)}finally{f.close()}
});
test('fresh original controlled 9 second response keeps 20 second fixed read bound',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});prepare();const f=legacy.fixture([{...legacy.session(true),delayMs:9000},legacy.member(),legacy.session(true)],legacy.href,{controlledTimers:true});try{const pending=f.run(legacy.href,legacy.salt,30000);await started;t.mock.timers.tick(9000);assert.equal((await pending).state,'ready');assert.equal(issued,3)}finally{f.close()}
});
test('fresh original hanging reply stops at fixed or operation budget',async t=>{
 for(const [budget,tick,expected]of [[30000,20000,'unavailable'],[9000,9000,'timeout']] as const)await t.test(String(budget),async child=>{child.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});prepare();const f=legacy.fixture([{status:200,body:{},hang:true}],legacy.href,{controlledTimers:true});try{const pending=f.run(legacy.href,legacy.salt,budget);await started;child.mock.timers.tick(tick);assert.deepEqual(await pending,{state:expected,candidate:null});assert.equal(issued,1)}finally{f.close()}})
});

test('fresh original preflight and remaining-budget negatives',async t=>{
 // Logical clock: Date and setTimeout are mocked, so the remaining-budget deadlines fire only when this test ticks them.
 // The hanging second read still ends at the 1500ms budget, after exactly two requests, regardless of machine load.
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 for(const args of [[legacy.href+'other',legacy.salt,24000],[legacy.href,'bad',24000],...[999,60001,1500.5,undefined,'24000'].map(b=>[legacy.href,legacy.salt,b])]){prepare();const f=legacy.fixture([]);try{assert.deepEqual(await f.run(...args),{state:'context-changed',candidate:null});assert.equal(issued,0)}finally{f.close()}}
 {prepare();const clock={at:1000000},f=legacy.fixture([{...legacy.session(false),after(){clock.at+=2500}}],legacy.href,{clock,controlledTimers:true});try{assert.deepEqual(await f.run(legacy.href,legacy.salt,2000),{state:'timeout',candidate:null})}finally{f.close()}}
 {prepare();const f=legacy.fixture([legacy.session(true),{status:200,body:{},hang:true}],legacy.href,{controlledTimers:true});try{const pending=f.run(legacy.href,legacy.salt,1500);while(issued<2)await new Promise(r=>setImmediate(r));t.mock.timers.tick(1500);assert.deepEqual(await pending,{state:'timeout',candidate:null});assert.equal(issued,2)}finally{f.close()}}
});
