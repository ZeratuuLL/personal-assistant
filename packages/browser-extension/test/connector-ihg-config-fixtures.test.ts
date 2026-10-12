// Fresh counterparts of source callbacks #1/#4/#7-9/#12-17/#21-22.
// Original network/assertion coverage stays in fixture-requests; this file
// preserves the actual configuration, body and history mutation closures.
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {FixtureDriver} from './fixtures/hotel-provider-replay.js';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,salt} from './fixtures/hotel-primitives.js';
import {ihgOfferInput} from './fixtures/hotel-connector-wire.js';
const source=new URL('./ihg-public-contract-page.test.ts',import.meta.url),native:any={};
// Logical polling time: when set, every driver poll pause advances the mocked clock by exactly its delay,
// so poll counts and elapsed time never depend on machine load. The 400ms/3000ms deadlines still decide the result.
let logicalTick:((ms:number)=>void)|null=null,logicalRealm:((w:any)=>void)|null=null;
const useLogicalClock=(t:any)=>{t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});logicalTick=ms=>t.mock.timers.tick(ms);logicalRealm=w=>t.mock.method(w.Date,'now',()=>Date.now());t.after(()=>{logicalTick=null;logicalRealm=null})};
const configNames=['IHG_Page','APIGEE_ENDPOINT','APIGEE_APIKEY_VALUE'];const records:any[]=[];
const driver:FixtureDriver & {wrapFetch:(fn:Function,scope:any)=>Function}={names:['ihgCatalogPage','ihgDestinationRedirectPage','ihgOffersPage'],wrapFetch(fn,scope){return async function(this:unknown,...args:any[]){const original=await Reflect.apply(fn,this,args);if(original.body)return original;let ended=false;const body={getReader(){return {async read(){if(ended)return{done:true};ended=true;const text=await original.text();return{done:false,value:new TextEncoder().encode(text)}},async cancel(){ended=true}}},async cancel(){ended=true}};return new Proxy(original,{get(target,key){if(key==='body')return body;return Reflect.get(target,key,target)}})}},dispatch(name,args,ctx,dom){assert.ok(dom);const f=attachPrimitiveFixture(dom,{provider:'ihg'});logicalRealm?.(f.win);return(async()=>{
 const href=args[0],wait=name==='ihgCatalogPage'?args[5]:0,record:{name:string;observations:any[];config:any[];error?:string}={name,observations:[],config:[],error:undefined};records.push(record);
 if(name==='ihgCatalogPage'&&(!Number.isInteger(wait)||wait<0||wait>10000))return {kind:'invalid-input'};
 if(dom.window.location.href!==href)return {kind:'changed'};
 try{const document=await f.pin(),end=Date.now()+wait;while(true){const config=await f.execute('sdk.read',{document,operation:'ihg.configuration',salt});record.config.push(config);const fields=Object.fromEntries(config.public.map((v:any)=>[v.path.at(-1),v.value]));const fact=(id:string)=>config.facts.find((v:any)=>v.id===id)?.value;
 if(fact('config.readiness')==='invalid')return {kind:'invalid'};
 if(config.complete&&fact('config.readiness')==='ready')break;
 if(!config.complete)return {kind:'invalid'};if(Date.now()>=end)return {kind:'pending',lexical:fact('config.lexical-only')==='true'};const pause=Math.max(1,Math.min(250,end-Date.now()));await new Promise(r=>{setTimeout(r,pause);logicalTick?.(pause)});}
 if(name==='ihgOffersPage'){
  const input=structuredClone(ihgOfferInput);input.startDate=input.products[0]!.startDate=args[2].checkIn;input.endDate=input.products[0]!.endDate=args[2].checkOut;input.hotelMnemonics=['MIABC'];const r=await f.execute('fetch.read',{document,endpoint:'ihg.offers',input,salt});record.observations.push(r);return {kind:'ready'};
 }
 const q=args[1],config=record.config.at(-1),fields=Object.fromEntries(config.public.map((v:any)=>[v.path.at(-1),v.value]));const r=await f.execute('fetch.read',{document,endpoint:'ihg.destinations',input:{destination:q.destination,chainCode:fields.brand,'ihg-language':fields.locale},salt,...(name==='ihgCatalogPage'?{continuation:'ihg.destinations-catalog'}:{})});record.observations.push(r);
 if(name==='ihgDestinationRedirectPage')return {kind:r.facts.find((f:any)=>f.id==='document.root-same')?.value==='true'?'destination-observed':'root-changed'};
 const selected=r.public.filter((v:any)=>v.path.at(-1)==='clarifiedLocation'&&v.value===args[2]);assert.equal(selected.length,1);const index=selected[0].path[0];const input={detailsInput:{rebrandStartDate:q.checkIn,geoLocationDistance:{distanceType:'STRAIGHT_LINE',distanceUnit:'MI'},size:120,sortBy:'DISTANCE'}};
 const result=await f.execute('fetch.read',{document,endpoint:'ihg.catalog',input,salt,configurationSource:r.result,privateInputs:[{pair:'ihg.search-context',result:r.result,indices:[index]}]});record.observations.push(result);for(const v of record.observations){assert.equal(v.complete,true);assert.doesNotMatch(JSON.stringify(v),/KEY_|PRIVATE|public-doc/)}return{kind:'ready'};
 }catch(e:any){record.error=e.code;assert.ok(['document-changed','unauthorized-origin','network-error','unauthorized-endpoint'].includes(e.code),String(e));return{kind:'refused',code:e.code}}
 })()}};
assert.equal(createHash('sha256').update(readFileSync(source)).digest('hex'),'f0c57ca3948a97c7dcb50d46610b11376f89a1c297c7b033c36949fc3be71158');
await originalProviderCases(source,{names:['page','response','configRun','configNames','query','resolved','resultsHref','catalogPayload','offersPayload','routeSource','catalogSource','offersSource','property','keyCanary'],into:native},driver);
test('fresh delayed configuration and one private continuation preserve source closures',async t=>{
 // A busy host can run the 600ms configuration callback before a third real
 // 250ms poll. Advance only after the driver schedules each poll, so the source
 // callback, elapsed-time assertion and observation count share logical time.
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const schedule=setTimeout;
 t.mock.method(globalThis,'setTimeout',(callback:(...args:any[])=>void,ms?:number,...args:any[])=>{
  const timer=schedule(callback,ms,...args);
  if(ms===250)queueMicrotask(()=>t.mock.timers.tick(250));
  return timer;
 });
 const later='KEY_LATER_CHANGED_0123456789';const out=await native.configRun((f:any)=>{t.mock.method(f.w.Date,'now',()=>Date.now());for(const n of configNames)delete f.w[n];setTimeout(()=>{Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}},configurable:true});Object.defineProperty(f.w,'APIGEE_ENDPOINT',{value:'https://apis.ihg.com/',configurable:true});Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:native.keyCanary,configurable:true})},600)},3000,(call:number,f:any)=>{if(call===1){Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:later,configurable:true});Object.defineProperty(f.w,'APIGEE_ENDPOINT',{value:'https://other.example/',configurable:true});return native.response(200,[{clarifiedLocation:native.resolved,searchContext:{documentId:'public-doc'}}])}return native.response(200,native.catalogPayload())});assert.equal(out.result.kind,'ready');assert.ok(out.elapsed>=500);assert.equal(out.calls.length,2);for(const call of out.calls)assert.equal(call.init.headers['x-ihg-api-key'],native.keyCanary);assert.ok(records.at(-1).config.length>=3);
});
test('fresh lexical absence and configuration-wait href mutation preserve timing',async t=>{
 useLogicalClock(t);
 for(const lexical of [false,true]){const out=await native.configRun((f:any)=>{for(const n of configNames)delete f.w[n];if(lexical)vm.runInContext('let APIGEE_APIKEY_VALUE="PRIVATE_LEXICAL_VALUE"',f.dom.getInternalVMContext())},400);assert.deepEqual(out.result,{kind:'pending',lexical});assert.equal(out.calls.length,0);assert.ok(out.elapsed>=350&&out.elapsed<2500)}
 const out=await native.configRun((f:any)=>{delete f.w.IHG_Page;setTimeout(()=>f.w.history.replaceState(null,'','/hotels/us/en/reservation'),300)},3000);assert.deepEqual(out.result,{kind:'refused',code:'document-changed'});assert.equal(out.calls.length,0);
});
test('fresh root and query-equivalent catalog and offers mutations retain same Document',async()=>{
 for(const which of ['catalog','offers'])for(const kind of ['root','href']){const href=native.resultsHref(),f=native.page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:driver.wrapFetch(async()=>{calls++;if(calls===(which==='catalog'?2:1)){if(kind==='root')f.w.document.replaceChild(f.w.document.createElement('html'),f.w.document.documentElement);else{const u=new URL(href);u.searchParams.sort();u.searchParams.set('setPMCookies','true');f.w.history.replaceState(null,'',u.href)}}return which==='catalog'?(calls===1?native.response(200,[{clarifiedLocation:native.resolved,searchContext:{documentId:'public-doc'}}]):native.response(200,native.catalogPayload())):native.response(200,native.offersPayload())},f.w)});try{const r=which==='catalog'?await f.fn(native.catalogSource)(href,native.query,native.resolved,'Holiday Inn',null,0):await f.fn(native.offersSource)(href,href,native.query,native.resolved,native.property);assert.equal(r.kind,'ready');assert.equal(calls,which==='catalog'?2:1)}finally{f.w.close()}}
});
test('fresh catalog body callback drift and offers request drift fail closed',async()=>{
 for(const which of ['catalog','offers']){const href=native.resultsHref(),f=native.page('<main></main>',href);let calls=0;const change=()=>{const u=new URL(href);u.searchParams.set('qDest','Other City');f.w.history.replaceState(null,'',u.href)};Object.defineProperty(f.w,'fetch',{value:driver.wrapFetch(async()=>{calls++;if(which==='catalog'&&calls===1)return native.response(200,[{clarifiedLocation:native.resolved,searchContext:{documentId:'public-doc'}}]);if(which==='offers'){change();return native.response(200,native.offersPayload())}return {status:200,ok:true,headers:{get:()=>null},text:async()=>{change();return JSON.stringify(native.catalogPayload())}}},f.w)});try{const r=which==='catalog'?await f.fn(native.catalogSource)(href,native.query,native.resolved,'Holiday Inn',null,0):await f.fn(native.offersSource)(href,href,native.query,native.resolved,native.property);assert.deepEqual(r,{kind:'refused',code:'document-changed'})}finally{f.w.close()}}
});
test('fresh missing configuration waits while an own accessor is rejected without invocation',async()=>{
 const normalize=(r:any)=>({public:r.public,structure:r.structure,facts:r.facts});let getters=0;const absent=await native.configRun((f:any)=>{delete f.w.IHG_Page},0);const a=normalize(records.at(-1).config[0]);const accessor=await native.configRun((f:any)=>Object.defineProperty(f.w,'IHG_Page',{get(){getters++;throw Error('PRIVATE')},configurable:true}),0);const b=normalize(records.at(-1).config[0]);assert.equal(a.facts.find((f:any)=>f.id==='config.readiness').value,'pending');assert.equal(b.facts.find((f:any)=>f.id==='config.readiness').value,'invalid');assert.equal(accessor.result.kind,'invalid');assert.equal(getters,0);assert.equal(absent.calls.length,0);assert.equal(accessor.calls.length,0);
});

test('all six original missing configuration shapes wait without requests',async t=>{
 useLogicalClock(t);
 const setups=[
 [(f:any)=>{for(const n of configNames)delete f.w[n]},false],
 [(f:any)=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:'6c',language:' ',country:'us',locale:'us/en'}},configurable:true}),false],
 [(f:any)=>{delete f.w.APIGEE_ENDPOINT},false],
 [(f:any)=>Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:null,configurable:true}),false],
 [(f:any)=>{delete f.w.APIGEE_ENDPOINT;vm.runInContext('const APIGEE_ENDPOINT="PRIVATE_LEXICAL_VALUE"',f.dom.getInternalVMContext())},true],
 [(f:any)=>{for(const n of configNames)delete f.w[n];vm.runInContext('let APIGEE_APIKEY_VALUE="PRIVATE_LEXICAL_VALUE"',f.dom.getInternalVMContext())},true],
 ];
 for(const [setup,lexical]of setups){const out=await native.configRun(setup,400);assert.deepEqual(out.result,{kind:'pending',lexical});assert.equal(out.calls.length,0);assert.ok(out.elapsed>=350&&out.elapsed<2500);assert.doesNotMatch(JSON.stringify(records.at(-1).config),/PRIVATE|KEY_CANARY/)}
});
test('fresh route root replacement supplies fixed refusal evidence without changing Document identity',async()=>{
 const f=native.page('<main></main>','https://www.ihg.com/'),root=f.w.document.documentElement;let calls=0;
 Object.defineProperty(f.w,'fetch',{value:driver.wrapFetch(async()=>{calls++;f.w.document.replaceChild(f.w.document.createElement('html'),f.w.document.documentElement);return native.response(200,[{clarifiedLocation:native.resolved}])},f.w)});
 try{const out=await f.fn(native.routeSource)(f.w.location.href,native.query);assert.equal(out.kind,'root-changed');assert.equal(calls,1);assert.equal(root.isConnected,false);const result=records.at(-1).observations[0];assert.equal(result.complete,true);assert.equal(result.facts.find((f:any)=>f.id==='document.same').value,'true');assert.equal(result.facts.find((f:any)=>f.id==='document.root-same').value,'false')}finally{f.w.close()}
});

test('fresh source catalog and offers cover every request-time href drift variant',async()=>{
 for(const which of ['catalog','offers'])for(const kind of ['destination','date','path']){
  const href=native.resultsHref(),f=native.page('<main></main>',href);let calls=0;
  Object.defineProperty(f.w,'fetch',{value:driver.wrapFetch(async()=>{calls++;if(calls===(which==='catalog'?2:1)){const changed=new URL(href);if(kind==='destination')changed.searchParams.set('qDest','Other City');else if(kind==='date')changed.searchParams.set('qCoD','27');else changed.pathname='/hotels/us/en/reservation';f.w.history.replaceState(null,'',changed.href)}return which==='catalog'?(calls===1?native.response(200,[{clarifiedLocation:native.resolved,searchContext:{documentId:'public-doc'}}]):native.response(200,native.catalogPayload())):native.response(200,native.offersPayload())},f.w)});
  try{const out=which==='catalog'?await f.fn(native.catalogSource)(href,native.query,native.resolved,'Holiday Inn',null,0):await f.fn(native.offersSource)(href,href,native.query,native.resolved,native.property);assert.deepEqual(out,{kind:'refused',code:'document-changed'},which+' '+kind);assert.equal(calls,which==='catalog'?2:1)}finally{f.w.close()}
 }
});
test('fresh catalog rebases an equivalent href observed during the first destinations request',async()=>{
 const out=await native.configRun(()=>{},0,(call:number,f:any)=>{if(call===1){const u=new URL(f.w.location.href);u.searchParams.sort();u.searchParams.set('setPMCookies','true');f.w.history.replaceState(null,'',u.href);return native.response(200,[{clarifiedLocation:native.resolved,searchContext:{documentId:'public-doc'}}])}return native.response(200,native.catalogPayload())});assert.equal(out.result.kind,'ready');assert.equal(out.calls.length,2);assert.equal(records.at(-1).observations.length,2);
});
test('all five source invalid configuration-wait inputs refuse locally before any primitive or request',async()=>{
 for(const wait of [-1,10001,1.5,NaN,undefined]){const out=await native.configRun(()=>{},wait);assert.deepEqual(out.result,{kind:'invalid-input'});assert.equal(out.calls.length,0);assert.equal(records.at(-1).config.length,0);assert.equal(records.at(-1).observations.length,0)}
});


test('all source malformed configuration variants refuse immediately with no getters, requests or secret export',async()=>{
 let getters=0;
 const setups:((f:any)=>void)[]=[
  f=>{delete f.w.IHG_Page;Object.defineProperty(f.w,'APIGEE_ENDPOINT',{value:'https://apis.ihg.com/v2/',configurable:true})},
  f=>{delete f.w.IHG_Page;Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:'PRIVATE',configurable:true})},
  f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:7,language:'en',country:'us',locale:'us/en'}},configurable:true}),
  f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:'<b>PRIVATE</b>',language:'en',country:'us',locale:'us/en'}},configurable:true}),
  f=>Object.defineProperty(f.w,'IHG_Page',{value:{get Data(){getters++;throw Error('PRIVATE')}},configurable:true}),
  f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{get brand(){getters++;throw Error('PRIVATE')},language:'en',country:'us',locale:'us/en'}},configurable:true}),
  f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE')}})},configurable:true}),
 ];
 for(const key of configNames){
  setups.push(f=>Object.defineProperty(f.w,key,{get(){getters++;throw Error('PRIVATE')},configurable:true}));
  setups.push(f=>Object.defineProperty(f.w,key,{value:new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE')}}),configurable:true}));
 }
 for(const setup of setups){const out=await native.configRun(setup,5000);assert.ok(['invalid','refused'].includes(out.result.kind));if(out.result.kind==='refused')assert.equal(out.result.code,'network-error');assert.equal(out.calls.length,0);assert.ok(out.elapsed<1000);assert.doesNotMatch(JSON.stringify(records.at(-1).config),/PRIVATE|KEY_CANARY/)}
 assert.equal(getters,0);
});

test('IHG configuration facts retain exact bounds and private key reflection never becomes a public field',async()=>{
 for(const [key,expected]of [['k'.repeat(7),'invalid'],['k'.repeat(8),'ready'],['k'.repeat(512),'ready'],['k'.repeat(513),'invalid'],['k'.repeat(8)+'\n','invalid']] as const){
  const p=native.page('<main></main>',native.resultsHref()),f=attachPrimitiveFixture(p.dom,{provider:'ihg'});
  try{Object.defineProperty(p.w,'APIGEE_APIKEY_VALUE',{value:key,configurable:true});const r=await f.execute('sdk.read',{document:await f.pin(),operation:'ihg.configuration',salt});assert.equal(r.facts.find((f:any)=>f.id==='config.readiness').value,expected);assert.ok(!JSON.stringify(r).includes(key));}finally{f.close()}
 }
 const key='PRIVATE_REFLECTED_KEY_42',p=native.page('<main></main>',native.resultsHref()),f=attachPrimitiveFixture(p.dom,{provider:'ihg'});
 try{Object.defineProperty(p.w,'APIGEE_APIKEY_VALUE',{value:key,configurable:true});p.w.IHG_Page.Data.brand=key;const r=await f.execute('sdk.read',{document:await f.pin(),operation:'ihg.configuration',salt});assert.equal(r.complete,false);assert.ok(!JSON.stringify(r).includes(key));assert.ok(!r.public.some((v:any)=>v.path.at(-1)==='brand'));}finally{f.close()}
});

test('fixed root continuity is scoped to root-route IHG destination and redirect reads only',async()=>{
 const input={path:'hotelsearchresults',destination:'Miami',localeCode:'en',regionCode:'us',brandCode:'6c',checkInDate:'3',checkInMonthYear:'102026',checkOutDate:'5',checkOutMonthYear:'102026',numberOfAdults:'2',numberOfChildren:'0',numberOfRooms:'1',rateCode:'6CBARC',qRtP:'6CBARC',corporateNumber:'',_pmid:'',radius:'30',brands:'',sortOrder:''};
 for(const href of ['https://www.ihg.com/',native.resultsHref()])for(const endpoint of ['ihg.destinations','ihg.redirect'] as const)for(const change of [false,true]){
  const p=native.page('<main></main>',href),f=attachPrimitiveFixture(p.dom,{provider:'ihg'});let calls=0;
  try{f.win.fetch=async()=>{calls++;if(change)p.w.document.replaceChild(p.w.document.createElement('html'),p.w.document.documentElement);return new Response(JSON.stringify(endpoint==='ihg.redirect'?{redirectURL:native.resultsHref()}:[]),{headers:{'content-type':'application/json'}})};const r=await f.execute('fetch.read',{document:await f.pin(),endpoint,input:endpoint==='ihg.redirect'?input:{destination:'Miami',chainCode:'6c'},salt});assert.equal(calls,1);assert.equal(r.facts.find((v:any)=>v.id==='document.root-same')?.value,href==='https://www.ihg.com/'?change?'false':'true':undefined);assert.equal(r.facts.find((v:any)=>v.id==='document.same').value,'true');}finally{f.close()}
 }
});


test('malformed IHG keys suppress raw and canonical public configuration reflections',async()=>{
 for(const [key,brand] of [
  [' '.repeat(505)+'abcdefgh','abcdefgh'],
  [' '.repeat(505)+'abcdefgh',' '.repeat(505)+'abcdefgh'],
  [' '.repeat(505)+'ａｂｃｄｅｆｇｈ','abcdefgh'],
  [12345678,'12345678'],
  ['short','short'],
  ['abcdefgh\n','abcdefgh'],
 ] as const){
  const p=native.page('<main></main>',native.resultsHref()),f=attachPrimitiveFixture(p.dom,{provider:'ihg'});
  try{Object.defineProperty(p.w,'APIGEE_APIKEY_VALUE',{value:key,configurable:true});p.w.IHG_Page.Data.brand=brand;const r=await f.execute('sdk.read',{document:await f.pin(),operation:'ihg.configuration',salt});assert.equal(r.facts.find((v:any)=>v.id==='config.readiness').value,'invalid');assert.deepEqual(r.public,[]);assert.deepEqual(r.identities,[]);assert.ok(!JSON.stringify(r).includes(brand));}finally{f.close()}
 }
});
