import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {type FixtureDriver,originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,salt} from './fixtures/hotel-primitives.js';
const base=new URL('./',import.meta.url);
const inventory=JSON.parse(readFileSync(new URL('fixtures/hotel-provider-inventory.json',base),'utf8')).browser;
const file=new URL('hotel-native-account.test.ts',base);const native:any={},records:any[]=[];
const fact=(r:any,id:string)=>r.facts.find((v:any)=>v.id===id)?.value;
const digest=(v:string)=>createHash('sha256').update(salt+'\0'+v).digest('hex');
const driver:FixtureDriver={names:['hiltonNativeAccount'],async dispatch(_name,args,context){
 const originalOrigin=context.location.origin,dom=new JSDOM('<main></main>',{url:originalOrigin+context.location.pathname,runScripts:'outside-only'}),f=attachPrimitiveFixture(dom,{provider:'hilton'}),record:any={result:undefined,error:undefined};records.push(record);
 Object.defineProperty(f.win.document,'cookie',Object.getOwnPropertyDescriptor(context.document,'cookie')!);Object.defineProperty(f.win,'authClient',Object.getOwnPropertyDescriptor(context.window,'authClient')!);for(const key of ['localStorage','sessionStorage'])Object.defineProperty(f.win,key,Object.getOwnPropertyDescriptor(context,key)!);
 f.win.eval(args[0]==='search'?native.searchConfig:"__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',APP_NAME:'dx_auth2_app',DX_AUTH_APP_ID_OHW:'PUBLIC_SYNTHETIC_APP_ID'};");
 f.win.fetch=async(...args)=>{const r=await Reflect.apply(context.fetch,context,args);if(context.location.origin!==originalOrigin)dom.reconfigure({url:context.location.origin+context.location.pathname});return r as Response};
 try{const r=record.result=await f.execute('fetch.read',{document:await f.pin(),endpoint:'hilton.guest',input:{language:'en'},salt});assert.deepEqual(r.public,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_SYNTHETIC_VALUE|CHANGED_SYNTHETIC_VALUE|"123456789"|"987654321"/);return r}
 catch(e:any){record.error=e.code;assert.ok(['document-changed','network-error','oversized','unauthorized-origin','unauthorized-endpoint'].includes(e.code),String(e));return {error:e.code}}
 finally{f.close()}
}};
const cases=await originalProviderCases(file,{names:['environment','user','cookie','guestId','memberId','searchConfig'],into:native},driver);
assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),inventory['hotel-native-account.test.ts'].sha256);assert.deepEqual(cases.map((c:any)=>c.name),inventory['hotel-native-account.test.ts'].cases.map((c:any)=>c.name));
const sourceOptions=new Map<number,any[]>();
test('unchanged original account mutation callbacks preserve their exact source producer closures',async t=>{
 let inputs:any[]=[];const legacy=await originalProviderCases(file,undefined,{names:[],dispatch(){assert.fail('No replacement')},fixtureInput(binding,args){if(binding==='native-environment')inputs.push(args[0]??{})}});
 for(const [index,count]of [[24,9],[25,1],[14,8]]as const){inputs=[];const c=legacy[index]!;await t.test(index+' '+c.name,c.options,async ctx=>{await c.run(ctx)});assert.equal(inputs.length,count);sourceOptions.set(index,inputs)}
});
test('fresh original account after callbacks preserve all nine invalid metadata and origin transitions',async()=>{
 const options=sourceOptions.get(24)!;assert.equal(options.length,9);const result:any[]=[];
 for(let i=0;i<options.length;i++){assert.equal(typeof options[i].after,'function');const env=native.environment(options[i]),r=await env.invoke();env.assertPassive();assert.equal(env.requests.length,1);assert.equal(env.counts().cookieReads,2);assert.equal(env.counts().readerOpens,1);assert.equal(env.counts().readerReads,2);assert.ok(env.counts().readerCancels>=1);result.push(r);if(r.error)assert.ok(['document-changed','network-error'].includes(r.error));else{assert.equal(r.complete,true);assert.equal(fact(r,'metadata.before-after-equal'),'different');assert.ok(fact(r,'metadata.user-token')==='false'||fact(r,'metadata.non-corporate')==='false'||r.identities.find((v:any)=>v.id==='hilton.guest').shape!=='valid'||i===5)}}
 assert.equal(result.length,9);
});
test('registered normalized metadata equality separates valid numeric ID coercion from invalid noncorporate realm change',async()=>{
 const run=async (options:any)=>{const env=native.environment(options),r=await env.invoke();env.assertPassive();assert.equal(env.requests.length,1);assert.equal(env.counts().cookieReads,2);return r};
 const accepted=await run(sourceOptions.get(25)![0]),rejected=await run(sourceOptions.get(24)![5]);
 const normalize=(r:any)=>({public:r.public,structure:r.structure,identities:r.identities,facts:r.facts,complete:r.complete,limit:r.limit});assert.notDeepEqual(normalize(accepted),normalize(rejected));assert.equal(fact(accepted,'metadata.before-after-equal'),'equal');assert.equal(fact(rejected,'metadata.before-after-equal'),'different');assert.deepEqual(accepted.identities,rejected.identities);assert.equal(accepted.identities.find((v:any)=>v.id==='hilton.guest').digest,digest(native.guestId));assert.equal(accepted.identities.find((v:any)=>v.id==='hilton.member-native').digest,digest(native.memberId));
});
test('fresh search-profile account change retains the original fixed request and continuity conflict',async()=>{
 const options=sourceOptions.get(14)![7];assert.equal(typeof options.after,'function');const env=native.environment(options),r=await env.invoke();env.assertPassive();assert.equal(env.requests.length,1);assert.equal(new URL(env.requests[0].url).searchParams.get('appName'),'dx_shop_search_app');assert.equal(env.counts().cookieReads,2);assert.equal(fact(r,'metadata.before-after-equal'),'different');assert.equal(r.identities.find((v:any)=>v.id==='hilton.guest').shape,'conflict');
});

async function catalogInput(waitForAbort=false){
 const name='hotel-native-catalog.test.ts',file=new URL(name,base),bindings:any={},legacy=await originalProviderCases(file,{names:['fixture'],into:bindings});assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),inventory[name].sha256);assert.deepEqual(legacy.map((c:any)=>c.name),inventory[name].cases.map((c:any)=>c.name));
 const original=bindings.fixture({waitForAbort}),context=original.sandbox,dom=new JSDOM('<main></main>',{url:context.location.href,runScripts:'outside-only'}),f=attachPrimitiveFixture(dom,{provider:'hilton'});let cookieReads=0,started!:()=>void;const start=new Promise<void>(r=>started=r);
 Object.defineProperty(f.win.document,'cookie',{get(){cookieReads++;const d=Object.getOwnPropertyDescriptor(context.document,'cookie');assert.ok(d&&Object.hasOwn(d,'value'));return d.value},set(){assert.fail('No cookie write')}});
 const env=Object.getOwnPropertyDescriptor(context,'__ENV')!;assert.ok(Object.hasOwn(env,'value'));assert.equal(Object.getPrototypeOf(env.value),Object.prototype);assert.ok(Object.values(Object.getOwnPropertyDescriptors(env.value)).every((d:any)=>Object.hasOwn(d,'value')));const sameRealm=f.win.Object.create(f.win.Object.prototype);Object.defineProperties(sameRealm,Object.getOwnPropertyDescriptors(env.value));Object.defineProperty(f.win,'__ENV',{value:sameRealm});
 f.win.fetch=(...args)=>{const p=Reflect.apply(context.fetch,context,args);started();return p as Promise<Response>};
 return {f,legacy,original,cookieReads:()=>cookieReads,start,input:{address:'Miami, FL, United States',language:'en',placeId:null,queryLimit:150}};
}
test('original staged catalog key polling caching and repeated-stop assertions remain inherited local behavior',async t=>{
 const x=await catalogInput();try{for(const i of [11,12])await t.test(i+' '+x.legacy[i]!.name,x.legacy[i]!.options,async ctx=>{await x.legacy[i]!.run(ctx)})}finally{x.f.close()}
});
test('staged catalog evidence is one fixed read with passive promise polling and immutable private proof rereads',async()=>{
 const {f,original,start,input,cookieReads}=await catalogInput();try{
  const document=await f.pin();let status='pending',observed:any;const pending=f.execute('fetch.read',{document,endpoint:'hilton.catalog',input,salt}).then(r=>{observed=r;status='ready';return r});await start;assert.equal(original.calls.length,1);
  const localPoll=()=>({status,...(observed?{observation:observed}:{})});localPoll();localPoll();assert.equal(original.calls.length,1);const r=await pending;assert.equal(localPoll().status,'ready');assert.equal(r.complete,true);assert.equal(cookieReads(),2);assert.equal(r.identities[0].shape,'valid');assert.equal(r.identities[0].digest,digest('12345'));
  const injections=f.injections;for(let i=0;i<2;i++)assert.deepEqual(await f.execute('private.prove',{result:r.result}),r);assert.equal(f.injections,injections);assert.equal(original.calls.length,1);
  const command=f.command('fetch.read',{document,endpoint:'hilton.catalog',input,salt}),wrong={...command,owner:{...command.owner,operationId:'9'.repeat(32)}};await assert.rejects(f.primitive.execute(wrong,f.context),(e:any)=>e.code==='ownership-mismatch');assert.equal(original.calls.length,1);
  assert.equal(await f.primitive.settle(f.context.owner,Date.now()+1000),true);assert.equal((f.win as any).__hotelConnectorDocumentsV1.size,0);assert.equal(original.calls.length,1);
 }finally{f.close()}
});
test('staged catalog cancellation rejects local evidence and refuses quiescence until the fixed page read aborts',async()=>{
 const {f,original,start,input}=await catalogInput(true);try{
  const document=await f.pin(),pending=f.execute('fetch.read',{document,endpoint:'hilton.catalog',input,salt}),rejected=assert.rejects(pending,(e:any)=>e.code==='cancelled');await start;assert.equal(original.calls.length,1);const signal=original.calls[0].options.signal;assert.equal(signal.aborted,false);
  f.controller.abort();await rejected;assert.equal(await f.primitive.settle(f.context.owner,Date.now()+30),false);assert.equal(original.calls.length,1);
  // A real pagehide is the fixed read's browser abort boundary. Cancellation
  // alone is NOT claimed to have synchronously aborted the page fetch.
  f.win.dispatchEvent(new f.win.Event('pagehide'));assert.equal(await f.primitive.settle(f.context.owner,Date.now()+1000),true);assert.equal(signal.aborted,true);assert.equal(original.calls.length,1);assert.equal((f.win as any).__hotelConnectorDocumentsV1.size,0);
 }finally{f.close()}
});

test('closed actual account mutation invocation inventory',()=>{assert.equal(records.length,12);assert.deepEqual(records.slice(0,9).map(r=>r.error??[fact(r.result,'metadata.before-after-equal'),r.result.identities.find((v:any)=>v.id==='hilton.guest').shape,fact(r.result,'metadata.user-token'),fact(r.result,'metadata.non-corporate')]),['document-changed',['different','valid','false','true'],['different','conflict','true','true'],['different','valid','false','true'],['different','valid','true','false'],['different','valid','true','true'],['different','invalid','true','true'],'network-error',['different','valid','false','true']]);});
