import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,salt} from './fixtures/hotel-primitives.js';
import {PrimitiveError} from '../src/hotel/connector/primitives/common.js';

// Original hotel-native-prices.test.ts invoke(): one storage read per flow,
// memory-only fallback; 27d525f search-page:421–428,565,597.
const input={ctyhocn:'MIABVHX',arrivalDate:'2026-11-23',departureDate:'2026-11-26',language:'en',displayCurrency:'USD'};
const json=(v:unknown)=>new Response(JSON.stringify(v),{headers:{'content-type':'application/json'}});
function fixture(stored:unknown=null){
 const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX',html:''});
 f.win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}");
 f.win.document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'12345678',webGuestTokenType:'user',userRealm:'guest'}));
 let reads=0,uuids=0;const sent:string[]=[];
 Object.defineProperty(f.win,'sessionStorage',{value:{getItem(key:string){assert.equal(key,'ohwCacheId');reads++;if(reads>1)throw Error('must not reread');if(stored instanceof Error)throw stored;return stored},setItem(){assert.fail('no storage write')}}});
 Object.defineProperty(f.win.crypto,'randomUUID',{value:()=>`fresh-cache-${++uuids}`});
 f.win.fetch=async(_url,init)=>{sent.push(JSON.parse(String(init?.body)).variables.cacheId);return json({})};
 return Object.assign(f,{sent,getReads:()=>reads,getUUIDs:()=>uuids});
}
const read=(f:ReturnType<typeof fixture>,document:any,endpoint:'hilton.availability'|'hilton.rooms'|'hilton.payment'='hilton.availability',overrides={})=>f.execute('fetch.read',{document,endpoint,input:{...input,...overrides},salt});

test('R2 Hilton pricing selects one private cache across all three fixed sinks and exposes only its origin',async()=>{
 for(const stored of [null,'native-cache-01']){
  const f=fixture(stored);try{
   const document=await f.pin();const observations=[];
   for(const endpoint of ['hilton.availability','hilton.rooms','hilton.payment'] as const)observations.push(await read(f,document,endpoint));
   assert.equal(f.getReads(),1);assert.equal(f.getUUIDs(),stored===null?1:0);assert.deepEqual(f.sent,Array(3).fill(stored??'fresh-cache-1'));
   for(const r of observations){assert.equal(r.facts.find((v:any)=>v.id==='cache.origin').value,stored===null?'ephemeral':'existing');assert.doesNotMatch(JSON.stringify(r),/fresh-cache|native-cache|pricingCache|selection/);assert.deepEqual(await f.execute('private.prove',{result:r.result}),r);}
  }finally{f.close();}
 }
});

test('R2 Hilton known cache selection survives fixed HTTP and transport failures without rereads',async()=>{
 for(const kind of ['403','500','fetch','json','oversized'] as const){
  const f=fixture();try{
   const document=await f.pin();let count=0;
   f.win.fetch=async(_url,init)=>{f.sent.push(JSON.parse(String(init?.body)).variables.cacheId);if(++count===1){if(kind==='fetch')throw Error('PRIVATE');if(kind==='403'||kind==='500')return new Response('',{status:Number(kind)});if(kind==='json')return new Response('{invalid',{headers:{'content-type':'application/json'}});return new Response('',{headers:{'content-length':'2097153','content-type':'application/json'}});}return json({});};
   if(kind==='fetch'||kind==='oversized')await assert.rejects(read(f,document),(e:any)=>e.code===(kind==='fetch'?'network-error':'oversized'));else await read(f,document);
   await read(f,document,'hilton.rooms');assert.deepEqual(f.sent,['fresh-cache-1','fresh-cache-1']);assert.equal(f.getReads(),1);assert.equal(f.getUUIDs(),1);
  }finally{f.close();}
 }
});

test('R2 Hilton pricing cache preserves private source grammar and never writes or retries invalid initialization',async()=>{
 for(const value of ['', 'x'.repeat(129), 'bad value', 'private_token',42,new Error('storage denied')]){
  const f=fixture(value);try{const document=await f.pin();await assert.rejects(read(f,document));await assert.rejects(read(f,document));assert.equal(f.getReads(),1);assert.equal(f.getUUIDs(),0);assert.equal(f.sent.length,0);}finally{f.close();}
 }
 for(const value of ['x','x'.repeat(128)]){const f=fixture(value);try{await read(f,await f.pin());assert.deepEqual(f.sent,[value]);}finally{f.close();}}
});

test('R2 Hilton pricing cache refuses property stay currency href owner and document changes',async()=>{
 for(const kind of ['property','arrival','departure','currency','conflicting-currency','href','epoch','document'] as const){
  const f=fixture();try{
   const document=await f.pin();await read(f,document);
   const changed=kind==='property'?{ctyhocn:'MIAXXXX'}:kind==='arrival'?{arrivalDate:'2026-11-22'}:kind==='departure'?{departureDate:'2026-11-27'}:kind==='currency'?{displayCurrency:'EUR'}:kind==='conflicting-currency'?{displayInCurrencyCode:'EUR'}:{};
   if(kind==='href')f.dom.reconfigure({url:f.win.location.href+'&arrivalDate=2026-11-23'});
   if(kind==='epoch')f.setEpoch('8'.repeat(32));if(kind==='document')f.replaceDocument();
   await assert.rejects(read(f,document,'hilton.rooms',changed),(e:any)=>['unauthorized-endpoint','ownership-mismatch','document-changed','stale-handle'].includes(e.code));assert.equal(f.sent.length,1);assert.equal(f.getUUIDs(),1);
  }finally{f.close();}
 }
});

test('R2 Hilton lost first Chrome reply poisons initialization and cannot regenerate the cache',async()=>{
 const f=fixture();try{
  const document=await f.pin(),execute=f.api.scripting.executeScript.bind(f.api.scripting);let captures=0;
  f.api.scripting.executeScript=(async(script:any)=>{const reply=await execute(script);if(script.func.name==='captureHotelRead'&&++captures===1)throw Error('lost reply');return reply}) as typeof execute;
  await assert.rejects(read(f,document));await assert.rejects(read(f,document),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(f.sent.length,1);assert.equal(f.getReads(),1);assert.equal(f.getUUIDs(),1);
 }finally{f.close();}
});

test('R2 Hilton pricing cache: only the first, selection-establishing fetch is exclusive; concurrent later fetches share the selection',async()=>{
 const f=fixture();try{
  const document=await f.pin();
  // Two first fetches at once: the second finds the slot pending without a selection and is refused before dispatch.
  const first=await Promise.allSettled([read(f,document),read(f,document,'hilton.rooms')]);
  assert.deepEqual(first.map(r=>r.status),['fulfilled','rejected']);assert.equal((first[1] as PromiseRejectedResult).reason.code,'unauthorized-endpoint');assert.equal(f.sent.length,1);
  // With the selection established, later fetches on the document run together.
  const later=await Promise.all([read(f,document),read(f,document,'hilton.rooms'),read(f,document)]);
  assert.equal(later.length,3);assert.equal(f.sent.length,4);assert.equal(f.getReads(),1);assert.equal(f.getUUIDs(),1);
 }finally{f.close();}
});

test('R2 Hilton pricing cache counts serialized initializers and refuses dispatch 61',async()=>{
 const f=fixture();try{
  const document=await f.pin();await read(f,document);await Promise.all([read(f,document),read(f,document,'hilton.rooms')]);
  for(let i=3;i<60;i++)await read(f,document);
  await assert.rejects(read(f,document),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(f.sent.length,60);assert.equal(f.getReads(),1);assert.equal(f.getUUIDs(),1);
 }finally{f.close();}
});

test('R2 Hilton pricing cache reservation fails before dispatch and its value cannot reflect through public leaves',async()=>{
 const denied=fixture();try{const document=await denied.pin();denied.context.retainPrivateBytes=()=>{throw new PrimitiveError('buffer-exhausted')};await assert.rejects(read(denied,document),(e:any)=>e.code==='buffer-exhausted');assert.equal(denied.sent.length,0);assert.equal(denied.getReads(),0);}finally{denied.close();}
 const f=fixture('Ordinary-Room');try{
  f.win.fetch=async()=>json({data:{hotel:{ctyhocn:'MIABVHX',shopAvail:{roomTypes:[{roomTypeCode:'K1',roomTypeName:'Ordinary-Room'}]}}}});
  const r=await read(f,await f.pin());assert.equal(r.complete,false);assert.doesNotMatch(JSON.stringify(r),/Ordinary-Room/);assert.ok(r.public.some((v:any)=>v.value==='K1'));
 }finally{f.close();}
});

test('R2 Hilton pricing cache expiry never renews and other registered endpoints have no cache origin',async t=>{
 const f=fixture();try{
  // The cache origin is the executor's Date.now() when it creates the slot, not a
  // value captured by the test. Freeze the clock so both are the same instant.
  const document=await f.pin();const origin=Date.now();let now=origin;t.mock.method(Date,'now',()=>now);f.context.deadline=origin+600000;await read(f,document);
  now=origin+240001;await assert.rejects(read(f,document),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(f.sent.length,1);assert.equal(f.getReads(),1);
 }finally{t.mock.restoreAll();f.close();}
 for(const endpoint of ['hilton.guest','hilton.catalog'] as const){const f=fixture();try{
  f.win.eval("window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}");f.win.fetch=async()=>json({});
  const r=await f.execute('fetch.read',{document:await f.pin(),endpoint,input:endpoint==='hilton.guest'?{language:'en'}:{address:'Miami',language:'en',placeId:null,queryLimit:150},salt});assert.ok(!r.facts.some((v:any)=>v.id==='cache.origin'));assert.equal(f.getReads(),0);
 }finally{f.close();}}
});
