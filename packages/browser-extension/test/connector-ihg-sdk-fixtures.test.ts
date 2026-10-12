import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {originalProviderCases,type FixtureDriver} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,salt,actionId} from './fixtures/hotel-primitives.js';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {bounds} from '../src/hotel/connector/contract.js';

const source=serializeHotelPage(new URL('../src/hotel/connector/primitives/document-page.ts',import.meta.url),'hotelDocumentPrimitive');
const digest=(uid:string)=>createHash('sha256').update(salt+'\0'+uid).digest('hex');
const file=new URL('./ihg-account-page.test.ts',import.meta.url);
const witness=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8')).browser['ihg-account-page.test.ts'];

// Local interpretation only. Every browser datum below is an actual fixed
// primitive result from a fresh original live fixture, never a legacy result.
test('N3b all original IHG account SDK header and sign-in fixtures use one live primitive observation',async t=>{
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),witness.sha256);
 const marked=new WeakSet<object>(),markedDigests=new Set<string>(),attached=new WeakMap<object,ReturnType<typeof attachPrimitiveFixture>>();let accountCalls=0,documentCalls=0,sdkReads=0,loginCalls=0;
 const answer=(state:string,stage?:string,identity?:string)=>{const r={state,...(stage?{stage}:{}),...(identity?{identity}:{})};marked.add(r);if(identity)markedDigests.add(identity);return r;};
 const driver:FixtureDriver={names:['ihgAccountPage','ihgAccountDocument'],assertions:original=>new Proxy(original,{get(target,key){
  if(key==='deepEqual')return (actual:any,expected:any,...rest:any[])=>target.deepEqual(actual,marked.has(actual)&&expected?.identity?{...expected,identity:digest(expected.identity)}:expected,...rest);
  if(key==='equal')return(actual:any,expected:any,...rest:any[])=>target.equal(actual,markedDigests.has(actual)&&typeof expected==='string'?digest(expected):expected,...rest);
  return Reflect.get(target,key);
 }}),dispatch(name,args,_context,dom){
  assert.ok(dom,'the actual fresh source DOM is required');const win=dom.window;
  const kernel=win.eval('('+source+')') as (...args:any[])=>any,handle={kind:'document',id:'7'.repeat(32)};
  // Preserve the source expected-href guard without granting an arbitrary URL
  // comparison method. This is the actual synchronous fixed document kernel.
  const base={owner:'fixture-owner',document:handle,href:args[0],origin:'https://www.ihg.com',deadline:Date.now()+30000,maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
  const pin=kernel({...base,operation:'pin',params:{}});
  if(name==='ihgAccountDocument'){
   documentCalls++;if(!pin.ok){assert.ok(['unauthorized-origin','document-changed'].includes(pin.code));return 'untrusted';}
   const r=kernel({...base,operation:'document.probe',params:{facts:['document.ready']}});assert.equal(r.ok,true);assert.equal(r.result.complete,true);const ready=r.result.facts[0].value;assert.ok(['loading','interactive','complete'].includes(ready));return ready==='loading'?'loading':'ready';
  }
  accountCalls++;return (async()=>{
   if(!pin.ok){assert.ok(['unauthorized-origin','document-changed'].includes(pin.code));return answer('site-changed','origin-mismatch');}
   let f=attached.get(win);if(!f){f=attachPrimitiveFixture(dom,{provider:'ihg'});attached.set(win,f);}
   const document=await f.pin();
   if(args[1]==='login'){
    loginCalls++;const probe=await f.execute('document.probe',{document,facts:['page.refusal','page.challenge','page.password-visible','ihg.header']});assert.equal(probe.complete,true);
    const fact=(id:string)=>{const v=probe.facts.find((f:any)=>f.id===id);assert.ok(v,id);return v.value;};
    if(fact('page.refusal')==='true')return answer('access-denied');if(fact('page.challenge')==='true')return answer('access-denied','ihg-human-verification');
    if(fact('page.password-visible')==='true'||['sign-out','conflict'].includes(fact('ihg.header')))return answer('login-ready');
    const candidates=await f.execute('document.extract',{document,authority:'ihg.sign-in-entry',selectors:['a'],fields:['node']});assert.equal(candidates.complete,true);
    if(!candidates.rows.length)return answer('site-changed','ihg-login-control-unavailable');
    const clicked=await f.execute('public.click',{document,authority:'ihg.sign-in-entry',node:candidates.rows[0].node,actionId:actionId(),guards:[]});assert.equal(clicked.effect,'performed');return answer('login-opened');
   }
   sdkReads++;let r:any;try{r=await f.execute('sdk.read',{document,operation:'ihg.account',salt});}catch(e:any){assert.ok(['document-changed','unauthorized-origin'].includes(e.code),'unexpected primitive failure '+e.code);return answer('site-changed','origin-mismatch');}
   assert.equal(r.complete,true);assert.deepEqual(r.public,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|synthetic-opaque-uid|Jane/);
   const fact=(id:string,optional=false)=>{const v=r.facts.find((f:any)=>f.id===id);if(!optional)assert.ok(v,id);return v?.value;};
   if(fact('page.refusal')==='true')return answer('access-denied');if(fact('page.challenge')==='true')return answer('access-denied','ihg-human-verification');
   const before=fact('header.before'),phase=fact('sdk.error-phase');
   if(fact('page.password-before')==='true')return ['sign-out','conflict'].includes(before)?answer('pending','ihg-signin-signout-conflict'):answer('signed-out','ihg-password-visible');
   if(phase==='receiver-before'||phase==='receiver-after')return answer('site-changed','ihg-sdk-error');
   const method=fact('sdk.method-before-kind');if(['absent','null'].includes(method))return answer('pending',fact('sdk.present')==='true'?'ihg-sdk-accounts-missing':fact('document.ready')==='complete'?'ihg-sdk-missing-complete':'ihg-sdk-missing-loading');
   if(method!=='callable')return answer('site-changed','ihg-sdk-error');
   if(fact('page.password-after')==='true')return answer('pending','ihg-controls-changed');
   if(fact('sdk.receiver-same')!=='true'||fact('sdk.method-same')!=='true')return answer('pending','sdk-changed');
   if(fact('sdk.callback')==='callback-timeout')return answer('network-error','ihg-identity-timeout');
   const after=fact('header.after'),code=fact('sdk.error-code'),registered=fact('sdk.registered');
   if(code==='zero'&&registered==='false')return [before,after].some(h=>['sign-out','conflict'].includes(h))?answer('pending','ihg-signin-signout-conflict'):answer('signed-out','ihg-sdk-unregistered');
   if(code==='unauthorized')return [before,after].every(h=>['sign-in','fallback'].includes(h))?answer('signed-out','ihg-sdk-unauthorized'):answer('site-changed','member-identity-invalid');
   const uid=r.identities.find((i:any)=>i.id==='ihg.uid');assert.ok(uid);
   if(phase!=='none'||code!=='zero'||registered!=='true'||uid.shape!=='valid')return answer('site-changed','member-identity-invalid');
   if(before==='conflict'||after==='conflict')return answer('pending','ihg-signin-signout-conflict');if(before!==after)return answer('pending','ihg-controls-changed');
   if(after==='sign-out')return answer('authenticated',undefined,uid.digest);if(['sign-in','fallback'].includes(after))return answer('signed-out','ihg-sdk-site-inactive',uid.digest);return answer('pending','ihg-site-session-unverified');
  })();
 }};
 const legacy=await originalProviderCases(file),actual=await originalProviderCases(file,undefined,driver);assert.deepEqual(legacy.map(c=>c.name),witness.cases.map((c:any)=>c.name));assert.deepEqual(actual.map(c=>c.name),legacy.map(c=>c.name));
 for(let i=0;i<legacy.length;i++)await t.test(legacy[i]!.name,async child=>{await child.test('original assertions',legacy[i]!.options,async ctx=>{await legacy[i]!.run(ctx)});await child.test('fresh primitive interpreter',actual[i]!.options,async ctx=>{await actual[i]!.run(ctx)});legacy[i]!.traces.length=0;actual[i]!.traces.length=0;});
 assert.equal(accountCalls,129);assert.equal(documentCalls,2);assert.ok(sdkReads>0&&loginCalls>0);t.diagnostic(JSON.stringify({accountCalls,documentCalls,sdkReads,loginCalls}));
});
