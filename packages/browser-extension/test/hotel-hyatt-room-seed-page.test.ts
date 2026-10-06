import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {validHyattRoomSeedResult} from '../src/hotel/hyatt-room-seed-protocol.js';
import type {HyattRoomSeedResult,HyattRoomSeedQuery} from '../src/hotel/hyatt-room-seed-protocol.js';

const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/hyatt-room-seed-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const moduleContext=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(compiled.code,moduleContext);
const source=vm.runInContext('module.exports.hyattRoomSeedPage.toString()',moduleContext) as string;
const fixed='https://www.hyatt.com/shop/rooms/miarm?checkinDate=2026-11-23&checkoutDate=2026-11-26&adults=2&rooms=1';
const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x));
function plan(extra:Record<string,unknown>={}){return {id:'STND',name:'Standard rate',ratePlanCategory:'CASH',rateFlags:[],rate:240.25,points:null,rateAfterTax:275,paymentDescription:'Pay at hotel',penaltyDescription:'Cancel before the stated arrival deadline.',ratePlanDescription:'Room only',guaranteeType:'CREDIT_CARD',ratePlanType:'STANDARD',mealPlan:'ROOM_ONLY',rateFee:{value:275,transKey:'label.includesAllTaxesAndFees'},...extra};}
function seed(){return {hotelDetail:{info:{spiritCode:'miarm',name:'Hyatt Regency Miami',isFuelProperty:false}},isFuelProperty:false,quickbook:{quickbook:{checkinDate:'2026-11-23',checkoutDate:'2026-11-26',numRooms:1,numAdults:2,numChildren:0,rateFilter:'standard'}},currency:{currencyCode:'EUR',hotelCurrencyCode:'USD'},allInPricing:true,includeAllTaxesAndFees:false,roomRatesService:{KING:{currencyCode:'USD',roomType:{title:'King room'},ratePlans:[plan()]}}} as Record<string,any>;}
async function run(store:unknown=seed(),options:{now?:()=>number;href?:string;readyState?:string;setup?:(context:vm.Context)=>void;window?:object;encoder?:typeof TextEncoder}={}):Promise<HyattRoomSeedResult> {
 const win=options.window??{STORE:store};
 const context=vm.createContext({window:win,document:{readyState:options.readyState??'complete'},location:new URL(options.href??fixed),Date:{now:options.now??(()=>1000)},TextEncoder:options.encoder??TextEncoder});
 vm.runInContext("for(const k of ['fetch','localStorage','sessionStorage','navigator','performance'])Object.defineProperty(globalThis,k,{get(){throw Error('Forbidden '+k)}})",context);
 options.setup?.(context);
 const result=clone(await vm.runInContext('('+source+')()',context)) as HyattRoomSeedResult;
 assert.ok(validHyattRoomSeedResult(result),'page result must satisfy independent wire validator: '+JSON.stringify(result));return result;
}
function poison(x:object,key:string){Object.defineProperty(x,key,{enumerable:true,get(){throw Error('Forbidden getter '+key);}});}

const baseQuery='checkinDate=2026-11-23&checkoutDate=2026-11-26&rooms=1&adults=2';
const bytes=(text:string)=>new TextEncoder().encode(text);
interface NativeFixture {context:vm.Context;calls:{url:string;request:RequestInit}[];timers:Map<number,()=>void>;timerDelays:number[];cancelled:number;released:number;reads:number;promise:Promise<HyattRoomSeedResult>}
function nativeResponse(f:NativeFixture,url:string,options:{status?:number;url?:string;mime?:string|null;redirected?:boolean;body?:boolean;chunks?:Uint8Array[];read?:()=>Promise<ReadableStreamReadResult<Uint8Array>>}={}):Response {
 const chunks=options.chunks??[bytes(JSON.stringify({roomRates:seed().roomRatesService}))];let index=0;
 return {url:options.url??url,status:options.status??200,redirected:options.redirected??false,headers:{get:()=>options.mime===undefined?'application/json; charset=utf-8':options.mime},body:options.body===false?null:{getReader:()=>({read:async()=>{f.reads++;return options.read?options.read():index<chunks.length?{done:false,value:chunks[index++]!}:{done:true,value:undefined};},cancel:async()=>{f.cancelled++;},releaseLock:()=>{f.released++;}})}} as unknown as Response;
}
function nativeStart(options:{store?:Record<string,any>;query?:string;queryInput?:HyattRoomSeedQuery;mode?:unknown;now?:()=>number;decoder?:typeof TextDecoder;encoder?:typeof TextEncoder;fetch?:(url:string,request:RequestInit,f:NativeFixture)=>Promise<Response>;setup?:(context:vm.Context)=>void}={}):NativeFixture {
 const store=options.store??seed();store.quickbook.queryString=options.query??baseQuery;
 for(const key of ['profile','reservation','csrfToken','savedCreditCards','fullReservationToken','vault'])if(!Object.hasOwn(store,key))poison(store,key);
 const timers=new Map<number,()=>void>(),calls:{url:string;request:RequestInit}[]=[],timerDelays:number[]=[];let id=0;
 const f:NativeFixture={context:undefined as unknown as vm.Context,calls,timers,timerDelays,cancelled:0,released:0,reads:0,promise:undefined as unknown as Promise<HyattRoomSeedResult>};
 class Clock extends Date {static now(){return options.now?.()??1000;}}
 const input=options.queryInput,href=input?'https://www.hyatt.com/shop/rooms/'+input.spiritCode+'?'+new URLSearchParams({checkinDate:input.checkIn,checkoutDate:input.checkOut,adults:String(input.adults),rooms:'1',currency:'USD',rateFilter:input.rateFilter??'standard'}).toString():fixed;
 f.context=vm.createContext({window:{STORE:store},document:{readyState:'complete'},location:new URL(href),Date:Clock,TextEncoder:options.encoder??TextEncoder,TextDecoder:options.decoder??TextDecoder,Uint8Array,URLSearchParams,AbortController,
  setTimeout:(callback:()=>void,delay:number)=>{timerDelays.push(delay);timers.set(++id,callback);return id;},clearTimeout:(key:number)=>timers.delete(key),fetch:async(url:string,request:RequestInit)=>{calls.push({url,request});return options.fetch?options.fetch(url,request,f):nativeResponse(f,url);}});
 vm.runInContext("for(const k of ['localStorage','sessionStorage','navigator','performance'])Object.defineProperty(globalThis,k,{get(){throw Error('Forbidden '+k)}})",f.context);
 options.setup?.(f.context);
 f.promise=Promise.resolve(vm.runInContext('('+source+')('+JSON.stringify(options.mode??'native')+','+JSON.stringify(input)+')',f.context)).then(value=>{const r=clone(value) as HyattRoomSeedResult;assert.ok(validHyattRoomSeedResult(r,input),'native output must satisfy independent validator: '+JSON.stringify(r));return r;});return f;
}

test('parameterized points native reports absent/null/accessor rateFilter as missing without getter or request',async()=>{
 for(const kind of ['absent','null','accessor']){const store=seed();if(kind==='absent')delete store.quickbook.quickbook.rateFilter;else if(kind==='null')store.quickbook.quickbook.rateFilter=null;else poison(store.quickbook.quickbook,'rateFilter');const f=nativeStart({store,queryInput:{spiritCode:'miarm',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rateFilter:'woh'}}),r=await f.promise;assert.equal(r.contextStatus,'missing');assert.equal(r.native!.outcome,'context-missing');assert.equal(f.calls.length,0);}
});
test('seed/native diagnostics retain ordinary POINTS cash projection and still exclude CONFIDENTIAL points',async()=>{
 const s=seed();s.roomRatesService.KING.ratePlans=[plan({id:'PUBLIC',ratePlanCategory:'POINTS',points:8000,rate:123.45}),plan({id:'HIDDEN',ratePlanCategory:'POINTS',rateFlags:['CONFIDENTIAL'],points:8000})];
 const a=await run(s),f=nativeStart({store:s,fetch:async(url,_,fixture)=>nativeResponse(fixture,url,{chunks:[bytes(JSON.stringify({roomRates:s.roomRatesService}))]})}),b=await f.promise;
 for(const r of [a,b]){assert.equal(r.rooms[0]!.plans.length,1);assert.equal(r.rooms[0]!.plans[0]!.rate,123.45);assert.equal(r.rooms[0]!.plans[0]!.rateAfterTax,275);assert.equal(r.rooms[0]!.plans[0]!.rateFee!.value,275);assert.equal(r.counts.rejectedPlans,1);}
});

test('native reconstructs exact source-grounded GET once and never exports/falls back to bootstrap',async()=>{
 const s=seed();poison(s,'roomRatesService');
 const f=nativeStart({store:s,query:'adults=2&rooms=1&checkoutDate=2026-11-26&checkinDate=2026-11-23&currency=EUR&rate=Standard&rateFilter=standard&kids=0&spiritCode=miarm&roomTypeCode=KING&accessibilityCheck=false'});const r=await f.promise;
 assert.equal(f.calls.length,1);const call=f.calls[0]!;assert.equal(call.url,'https://www.hyatt.com/en-US/shop/service/rooms/roomrates/miarm?spiritCode=miarm&checkinDate=2026-11-23&checkoutDate=2026-11-26&rooms=1&adults=2&kids=0&currency=EUR&rateFilter=standard&rate=Standard&accessibilityCheck=false&suiteUpgrade=true');
 assert.deepEqual(Object.keys(call.request).sort(),['credentials','method','redirect','signal']);assert.equal(call.request.method,'GET');assert.equal(call.request.credentials,'same-origin');assert.equal(call.request.redirect,'error');assert.ok(call.request.signal instanceof AbortSignal);assert.ok(call.request.signal.aborted);
 assert.equal(r.native!.outcome,'observed');assert.equal(r.native!.requestCorrelation,'matched');assert.equal(r.native!.responseQueryEcho,'unverified');assert.equal(r.rooms[0]!.plans[0]!.rate,240.25);assert.equal(f.cancelled,1);assert.equal(f.released,1);assert.equal(f.timers.size,0);assert.deepEqual(f.timerDelays,[20000]);
 const encoded=JSON.stringify(r);assert.equal(encoded.includes('/shop/service/'),false);assert.equal(encoded.includes('queryString'),false);
});
test('native optional source defaults retain observed omissions and public empty rate',async()=>{
 for(const locale of [undefined,null,'','en-US']){const s=seed();s.locale=locale;s.isRightToLeft=null;s.roomRateFilters={accessible:null};const f=nativeStart({store:s,query:baseQuery+'&rate='});assert.equal((await f.promise).native!.outcome,'observed');assert.ok(!f.calls[0]!.url.includes('kids='));assert.ok(!f.calls[0]!.url.includes('accessibilityCheck='));assert.ok(f.calls[0]!.url.includes('&rate=&suiteUpgrade=true'));}
});
test('native context, locale, RTL and accessible failures never request or read fallback rates',async()=>{
 const missing=seed();delete missing.quickbook.quickbook.numChildren;poison(missing,'roomRatesService');const a=nativeStart({store:missing});assert.equal((await a.promise).native!.outcome,'context-missing');assert.equal(a.calls.length,0);
 const mismatched=seed();mismatched.quickbook.quickbook.numAdults=3;const b=nativeStart({store:mismatched});assert.equal((await b.promise).native!.outcome,'context-mismatch');assert.equal(b.calls.length,0);
 for(const [key,value] of [['locale','fr-FR'],['locale',true],['isRightToLeft',true],['isRightToLeft','false']]){const s=seed();s[key as string]=value;const f=nativeStart({store:s});assert.equal((await f.promise).native!.outcome,'locale-unsupported');assert.equal(f.calls.length,0);}
 for(const key of ['locale','isRightToLeft']){const s=seed();poison(s,key);const f=nativeStart({store:s});assert.equal((await f.promise).native!.outcome,'locale-unsupported');assert.equal(f.calls.length,0);}
 for(const value of [true,'false',{}]){const s=seed();s.roomRateFilters={accessible:value};const f=nativeStart({store:s});assert.equal((await f.promise).native!.outcome,'query-unsupported');assert.equal(f.calls.length,0);}
 const s=seed();s.roomRateFilters={};poison(s.roomRateFilters,'accessible');const f=nativeStart({store:s});assert.equal((await f.promise).native!.outcome,'query-unsupported');assert.equal(f.calls.length,0);
});
test('native rejects duplicate, unknown, private and mismatched query fields before requesting',async()=>{
 const invalid=[baseQuery+'&adults=2',baseQuery+'&corp_id=X',baseQuery+'&offercode=X',baseQuery+'&confirmationNumber=X',baseQuery+'&meetingPlanner=false',baseQuery+'&requestType=ALL',baseQuery+'&showTaxes=true',baseQuery+'&ratePlanCode=STND',baseQuery+'&childAge1=5',baseQuery+'&unknown=1',baseQuery+'&kids=1',baseQuery+'&currency=USD',baseQuery+'&rateFilter=woh',baseQuery+'&rate=Member',baseQuery+'&spiritCode=other',baseQuery+'&roomTypeCode=ABCDE',baseQuery+'&accessibilityCheck=true',baseQuery.replace('adults=2','adults=02'),baseQuery.replace('rooms=1','rooms=2'),baseQuery.replace('2026-11-23','2026-11-24'),'rooms=1&adults=2',baseQuery+'&x='+ 'a'.repeat(4096)];
 for(const query of invalid){const f=nativeStart({query});const r=await f.promise;assert.equal(r.native!.outcome,'query-unsupported',query);assert.equal(r.native!.attempted,false);assert.equal(f.calls.length,0);assert.deepEqual(r.rooms,[]);}
 const f=nativeStart({setup:context=>vm.runInContext("Object.defineProperty(window.STORE.quickbook,'queryString',{get(){throw Error('Getter invoked')}})",context)});assert.equal((await f.promise).native!.outcome,'query-unsupported');assert.equal(f.calls.length,0);
});
test('native HTTP/redirect/URL/MIME/body envelope failures are uncorrelated request failures',async()=>{
 for(const response of [{status:403},{status:500},{status:204},{redirected:true},{url:'https://www.hyatt.com/other'},{mime:'text/html'},{mime:null},{mime:'application/jsonx'},{body:false}]){const f=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,response)});const r=await f.promise;assert.equal(r.native!.outcome,'request-failed');assert.equal(r.native!.requestCorrelation,'unverified');assert.equal(r.native!.receivedBytes,0);assert.deepEqual(r.rooms,[]);assert.equal(f.reads,0);assert.equal(f.calls.length,1);assert.ok(f.calls[0]!.request.signal!.aborted);assert.equal(f.timers.size,0);}
 const f=nativeStart({fetch:async()=>{throw Error('Private error text must not escape');}});const r=await f.promise;assert.equal(r.native!.outcome,'request-failed');assert.equal(r.native!.httpStatus,null);assert.ok(!JSON.stringify(r).includes('Private error'));assert.equal(f.calls.length,1);
});
test('native decode/parse/root/room-map failures carry finite shapes with no fallback',async()=>{
 for(const content of [bytes('not JSON'),new Uint8Array([255]),bytes('[]'),bytes('null'),bytes('{}'),bytes('{"roomRates":[]}'),bytes('{"roomRates":{"roomRates":{}}}')]){const f=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{chunks:[content]})});const r=await f.promise;assert.equal(r.native!.outcome,'invalid-response');assert.equal(r.native!.requestCorrelation,'matched');assert.deepEqual(r.rooms,[]);assert.ok(Object.values(r.counts).every(x=>x===0));assert.equal(f.cancelled,1);assert.equal(f.released,1);}
 const empty=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{chunks:[bytes('{"roomRates":{}}')]})});const r=await empty.promise;assert.equal(r.native!.outcome,'observed-empty');assert.equal(r.shape,'empty');assert.deepEqual(r.rooms,[]);
});
test('native stream accepts exact2MiB, rejects overflow and releases/cancels once',async()=>{
 const base='{"roomRates":{}}',exact=bytes(base+' '.repeat(2097152-base.length));const a=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{chunks:[exact]})});assert.equal((await a.promise).native!.outcome,'observed-empty');assert.equal((await a.promise).native!.receivedBytes,2097152);
 for(const chunks of [[new Uint8Array(2097153)],[exact,new Uint8Array([32])]]){const f=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{chunks})});const r=await f.promise;assert.equal(r.native!.outcome,'too-large');assert.equal(r.native!.receivedBytes,2097153);assert.deepEqual(r.rooms,[]);assert.equal(f.cancelled,1);assert.equal(f.released,1);assert.equal(f.timers.size,0);}
});
test('native hung fetch/read timeout aborts and surrenders pending operations without retries',async()=>{
 const fetchHung=nativeStart({fetch:async()=>new Promise<Response>(()=>{})});assert.equal(fetchHung.timers.size,1);fetchHung.timers.values().next().value!();const a=await fetchHung.promise;assert.equal(a.state,'timeout');assert.equal(a.native!.requestCorrelation,'unverified');assert.ok(fetchHung.calls[0]!.request.signal!.aborted);assert.equal(fetchHung.timers.size,0);
 const readHung=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{read:async()=>new Promise<ReadableStreamReadResult<Uint8Array>>(()=>{})})});for(let i=0;i<8&&readHung.reads===0;i++)await Promise.resolve();assert.equal(readHung.reads,1);readHung.timers.values().next().value!();const b=await readHung.promise;assert.equal(b.state,'timeout');assert.equal(b.native!.requestCorrelation,'matched');assert.equal(readHung.cancelled,1);assert.equal(readHung.released,1);assert.equal(readHung.calls.length,1);
});
test('native late fetch/decode/parse/projection respects absolute stage and total deadlines',async()=>{
 let now=1000;const late=nativeStart({now:()=>now,fetch:async(url,_request,f)=>{now=21000;return nativeResponse(f,url);}});assert.equal((await late.promise).state,'timeout');assert.equal(late.reads,0);
 now=1000;class SlowDecode extends TextDecoder {override decode(input?:AllowSharedBufferSource,options?:TextDecodeOptions){const text=super.decode(input,options);now=21000;return text;}}
 const decode=nativeStart({now:()=>now,decoder:SlowDecode});assert.equal((await decode.promise).state,'timeout');
 now=1000;const parse=nativeStart({now:()=>now,setup:context=>{context.advance=()=>{now=21000;};vm.runInContext("const originalParse=JSON.parse;JSON.parse=function(s){const value=originalParse(s);advance();return value}",context);}});assert.equal((await parse.promise).state,'timeout');
 now=1000;class SlowProjection extends TextEncoder {override encode(input?:string){const b=super.encode(input);now=5000;return b;}}
 const project=nativeStart({now:()=>now,encoder:SlowProjection});assert.equal((await project.promise).state,'timeout');assert.deepEqual((await project.promise).rooms,[]);
 now=1000;const total=nativeStart({now:()=>now,fetch:async(url,_request,f)=>{now=20999;return nativeResponse(f,url);},encoder:class extends TextEncoder {override encode(input?:string){const b=super.encode(input);now=25000;return b;}}});assert.equal((await total.promise).state,'timeout');
});
test('native context/query/document drift before commit discards all rates',async()=>{
 for(const change of ["window.STORE.quickbook.quickbook.numAdults=3","window.STORE.quickbook.queryString+='&kids=0'","window.STORE.locale='fr-FR'","location.hash='changed'","document={readyState:'complete'}"]){const f=nativeStart({fetch:async(url,_request,f)=>{vm.runInContext(change,f.context);return nativeResponse(f,url);}});const r=await f.promise;assert.equal(r.state,'site-changed');assert.deepEqual(r.rooms,[]);assert.equal(r.context.spiritCode,null);assert.equal(f.calls.length,1);}
 const during=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{read:async()=>{vm.runInContext('window.STORE.quickbook.quickbook.numChildren=1',f.context);return {done:false,value:bytes('{"roomRates":{}}')};}})});assert.equal((await during.promise).state,'site-changed');assert.equal(during.cancelled,1);
 const s=seed();class ChangedAfterProjection extends TextEncoder {override encode(input?:string){const b=super.encode(input);s.quickbook.quickbook.numAdults=3;return b;}}
 const after=nativeStart({store:s,encoder:ChangedAfterProjection});const r=await after.promise;assert.equal(r.state,'site-changed');assert.deepEqual(r.rooms,[]);assert.equal(r.context.spiritCode,null);assert.equal(after.cancelled,1);
});
test('native chunked UTF8 response shares concealed/category and malformed plan projection',async()=>{
 const s=seed();s.roomRatesService.KING.roomType.title='公共客房';s.roomRatesService.KING.ratePlans=[plan({ratePlanCategory:'CASH_POINTS',rate:150,points:6000}),plan({rateFlags:['CONFIDENTIAL']}),plan({ratePlanCategory:'AWARD'})];const body=bytes(JSON.stringify({roomRates:s.roomRatesService}));
 const f=nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{chunks:[body.subarray(0,80),body.subarray(80,81),body.subarray(81)]})});const r=await f.promise;assert.equal(r.native!.outcome,'observed');assert.equal(r.rooms[0]!.title,'公共客房');assert.equal(r.rooms[0]!.plans.length,1);assert.equal(r.rooms[0]!.plans[0]!.rate,150);assert.equal(r.rooms[0]!.plans[0]!.points,6000);assert.equal(r.counts.rejectedPlans,2);
});
test('native independent validator closes telemetry and prevents failure rates or fabricated correlation',async()=>{
 const base=await nativeStart().promise;const mutations:((r:any)=>void)[]=[r=>r.native.extra='secret',r=>r.native.outcome=['observed'],r=>r.native.httpStatus=201,r=>r.native.contentType='other',r=>r.native.requestCorrelation='unverified',r=>r.native.responseQueryEcho='matched',r=>r.native.receivedBytes=2097153,r=>r.native.outcome='request-failed',r=>r.native.attempted=false];for(const mutate of mutations){const r=clone(base);mutate(r);assert.equal(validHyattRoomSeedResult(r),false);}
 const failure=await nativeStart({fetch:async(url,_request,f)=>nativeResponse(f,url,{status:403})}).promise;failure.native!.requestCorrelation='matched';assert.equal(validHyattRoomSeedResult(failure),false);
 const invalid=nativeStart({mode:'other'});assert.equal((await invalid.promise).state,'unavailable');assert.equal((await invalid.promise).native,null);assert.equal(invalid.calls.length,0);
});

test('serialized MAIN projection returns only fixed public context and flattened map, without price proofs',async()=>{
 const s=seed();for(const key of ['profile','reservation','csrfToken','savedCreditCards','fullReservationToken','vault'])poison(s,key);
 poison(s.quickbook,'queryString');poison(s.roomRatesService.KING.ratePlans[0],'qualifiedRateData');
 const r=(await run(s));assert.equal(r.state,'ready');assert.equal(r.contextStatus,'matched');assert.equal(r.shape,'flattened-map');
 assert.deepEqual(r.context,{spiritCode:'miarm',name:'Hyatt Regency Miami',isFuelProperty:false,rootIsFuelProperty:false,checkinDate:'2026-11-23',checkoutDate:'2026-11-26',numRooms:1,numAdults:2,numChildren:0,rateFilter:'standard',currencyCode:'EUR',hotelCurrencyCode:'USD',allInPricing:true,includeAllTaxesAndFees:false});
 assert.equal(r.rooms[0]!.currencyCode,'USD');assert.equal(r.rooms[0]!.plansShape,'array');assert.equal(r.rooms[0]!.plans[0]!.rate,240.25);assert.equal(r.rooms[0]!.plans[0]!.rateFee!.value,275);
 assert.deepEqual(r.counts,{roomKeys:1,plansSeen:1,rejectedPlans:0,truncatedRooms:0,truncatedPlans:0});assert.ok(Object.values(r.interpretation).every(x=>x==='unverified'));
 assert.equal(JSON.stringify(r).includes('qualifiedRateData'),false);assert.equal(JSON.stringify(r).includes('queryString'),false);
});
test('own descriptors exclude inherited and accessor bootstrap/context fields without invoking getters',async()=>{
 const inherited=Object.create({STORE:seed()});assert.equal((await run(undefined,{window:inherited})).contextStatus,'missing');
 const accessor={};poison(accessor,'STORE');assert.equal((await run(undefined,{window:accessor})).contextStatus,'missing');
 for(const key of ['spiritCode','numChildren','rateFilter']){const s=seed(),target=key==='spiritCode'?s.hotelDetail.info:s.quickbook.quickbook;poison(target,key);poison(s,'roomRatesService');const r=(await run(s));assert.equal(r.contextStatus,'missing');assert.deepEqual(r.rooms,[]);}
});
test('missing context differs from mismatched context and neither reads room data',async()=>{
 for(const field of ['checkinDate','checkoutDate','numAdults','numRooms','numChildren']){const s=seed();delete s.quickbook.quickbook[field];poison(s,'roomRatesService');const r=(await run(s));assert.equal(r.contextStatus,'missing');assert.equal(r.shape,'missing');}
 for(const [field,value] of [['checkinDate','2026-11-24'],['numAdults',3],['numRooms',2],['numChildren',1],['rateFilter','woh']]){const s=seed();s.quickbook.quickbook[field as string]=value;poison(s,'roomRatesService');assert.equal((await run(s)).contextStatus,'mismatch');}
 const other=seed();other.hotelDetail.info.spiritCode='other';assert.equal((await run(other)).contextStatus,'mismatch');
});
test('canonical occupancy strings normalize; malformed counters and rate filters fail closed',async()=>{
 const s=seed();Object.assign(s.quickbook.quickbook,{numRooms:'1',numAdults:'2',numChildren:'0'});assert.equal((await run(s)).contextStatus,'matched');
 for(const value of ['02','2.0',' 2','+2','2e0',Infinity,NaN,2.1,100]){const x=seed();x.quickbook.quickbook.numAdults=value;assert.equal((await run(x)).contextStatus,'missing');}
 for(const value of [undefined,null,'standard']){const x=seed();x.quickbook.quickbook.rateFilter=value;assert.equal((await run(x)).contextStatus,'matched');}
 for(const value of [{},true,9,'x'.repeat(81)]){const x=seed();x.quickbook.quickbook.rateFilter=value;assert.notEqual((await run(x)).contextStatus,'matched');}
});
test('fuel, absent, empty, legacy and nested unsupported shapes remain finite without fallback',async()=>{
 for(const root of [true,false]){const s=seed();if(root)s.isFuelProperty=true;else s.hotelDetail.info.isFuelProperty=true;poison(s,'roomRatesService');assert.equal((await run(s)).shape,'unsupported');}
 for(const value of [undefined,null]){const s=seed();s.roomRatesService=value;assert.equal((await run(s)).shape,'missing');}
 const empty=seed();empty.roomRatesService={sourceInfo:{anything:'ignored'}};assert.equal((await run(empty)).shape,'empty');
 for(const value of [[],{roomRates:[]},{roomRates:{KING:{}}},'invalid']){const s=seed();s.roomRatesService=value;const r=(await run(s));assert.equal(r.shape,Array.isArray(value)||Array.isArray((value as any).roomRates)?'legacy-array':'unsupported');assert.deepEqual(r.rooms,[]);}
 const legacy=seed();const rows:any[]=[];poison(rows,'0');legacy.roomRatesService={roomRates:rows};assert.equal((await run(legacy)).shape,'legacy-array');
});
test('concealed, qualified, malformed flags and unsupported categories reject before amount/prose reads',async()=>{
 const cases=[{rateFlags:['CONFIDENTIAL']},{rateFlags:['QUALIFIED_RATE']},{rateFlags:undefined},{rateFlags:'MEMBER_DISCOUNT'},{rateFlags:[{}]},{rateFlags:Array(9).fill('X')},{ratePlanCategory:'AWARD'},{ratePlanCategory:'UNKNOWN'},{ratePlanCategory:'NEW_CATEGORY'}];
 for(const extra of cases){const s=seed(),p=plan(extra);for(const key of ['rate','points','rateAfterTax','paymentDescription','penaltyDescription','ratePlanDescription','rateFee'])poison(p,key);s.roomRatesService.KING.ratePlans=[p];const r=(await run(s));assert.equal(r.counts.rejectedPlans,1);assert.deepEqual(r.rooms[0]!.plans,[]);}
 const s=seed(),p=plan();poison(p,'rateFlags');poison(p,'rate');s.roomRatesService.KING.ratePlans=[p];assert.equal((await run(s)).counts.rejectedPlans,1);
});
test('empty plan arrays differ from missing and unsupported containers without invoking accessors',async()=>{
 const absent=seed();delete absent.roomRatesService.KING.ratePlans;assert.equal((await run(absent)).rooms[0]!.plansShape,'missing');
 for(const value of [null,undefined]){const s=seed();s.roomRatesService.KING.ratePlans=value;const r=(await run(s));assert.equal(r.rooms[0]!.plansShape,'missing');assert.deepEqual(r.rooms[0]!.plans,[]);}
 const empty=seed();empty.roomRatesService.KING.ratePlans=[];const e=(await run(empty));assert.equal(e.rooms[0]!.plansShape,'array');assert.deepEqual(e.rooms[0]!.plans,[]);
 for(const value of [{},'invalid',true]){const s=seed();s.roomRatesService.KING.ratePlans=value;const r=(await run(s));assert.equal(r.rooms[0]!.plansShape,'unsupported');assert.deepEqual(r.rooms[0]!.plans,[]);}
 const getter=seed();poison(getter.roomRatesService.KING,'ratePlans');const r=(await run(getter));assert.equal(r.rooms[0]!.plansShape,'unsupported');assert.deepEqual(r.rooms[0]!.plans,[]);
 const inherited=seed();const room=Object.create({ratePlans:[plan()]});Object.assign(room,{currencyCode:'USD',roomType:{title:'King room'}});inherited.roomRatesService.KING=room;assert.equal((await run(inherited)).rooms[0]!.plansShape,'missing');
 for(const shape of ['missing','unsupported']){const invalid=(await run());invalid.rooms[0]!.plansShape=shape as 'missing'|'unsupported';assert.equal(validHyattRoomSeedResult(invalid),false);}
 const invalid=(await run());(invalid.rooms[0] as any).plansShape=['array'];assert.equal(validHyattRoomSeedResult(invalid),false);
});
test('safe categories preserve cash and points separately; only known member flag exports',async()=>{
 const s=seed();s.roomRatesService.KING.ratePlans=['CASH','POINTS','POINTS_CASH','CASH_POINTS'].map(category=>plan({ratePlanCategory:category,rate:'150.5',points:'12000',rateFlags:['PUBLIC','MEMBER_DISCOUNT','MEMBER_DISCOUNT']}));
 const r=(await run(s));assert.equal(r.rooms[0]!.plans.length,4);for(const p of r.rooms[0]!.plans){assert.equal(p.rate,150.5);assert.equal(p.points,12000);assert.deepEqual(p.rateFlags,['MEMBER_DISCOUNT']);}
});
test('malformed amounts and private-looking or oversized public prose become null, never zero',async()=>{
 for(const value of [undefined,null,'','01','1e4','-1',-1,Infinity,NaN,1e13,{},true]){const s=seed();s.roomRatesService.KING.ratePlans=[plan({rate:value,points:value,rateAfterTax:value,rateFee:{value,transKey:'x'}})];const p=(await run(s)).rooms[0]!.plans[0]!;assert.equal(p.rate,null);assert.equal(p.points,null);assert.equal(p.rateFee!.value,null);}
 for(const value of ['Contact alice@example.com','id '+ 'a'.repeat(40),'number 123456789012345','x'.repeat(2049)]){const s=seed();s.roomRatesService.KING.ratePlans=[plan({paymentDescription:value,penaltyDescription:value,ratePlanDescription:value})];const p=(await run(s)).rooms[0]!.plans[0]!;assert.equal(p.paymentDescription,null);assert.equal(p.penaltyDescription,null);assert.equal(p.ratePlanDescription,null);}
 const s=seed();poison(s.roomRatesService.KING.roomType,'title');poison(s.roomRatesService.KING.ratePlans[0],'rate');assert.equal((await run(s)).rooms[0]!.plans[0]!.rate,null);
});
test('currency identities remain independent and absent or malformed values never become USD',async()=>{
 const s=seed();s.currency.currencyCode='usd';delete s.currency.hotelCurrencyCode;delete s.roomRatesService.KING.currencyCode;const r=(await run(s));assert.equal(r.context.currencyCode,null);assert.equal(r.context.hotelCurrencyCode,null);assert.equal(r.rooms[0]!.currencyCode,null);
});
test('room/key and global plan budgets count truncation without traversing omitted entries',async()=>{
 const s=seed();s.roomRatesService={};for(let i=0;i<15;i++)s.roomRatesService['R'+String(i).padStart(3,'0')]={currencyCode:'USD',roomType:{title:'Room'},ratePlans:[plan()]};poison(s.roomRatesService,'R012');const r=(await run(s));assert.equal(r.rooms.length,12);assert.equal(r.counts.roomKeys,15);assert.equal(r.counts.truncatedRooms,3);assert.ok(r.truncated);
 const x=seed();const plans=Array.from({length:60},()=>plan());poison(plans,'40');x.roomRatesService.KING.ratePlans=plans;const more=Array.from({length:10},()=>plan());poison(more,'0');x.roomRatesService.TWIN={currencyCode:'USD',ratePlans:more};const p=(await run(x));assert.equal(p.rooms[0]!.plans.length,40);assert.equal(p.counts.plansSeen,40);assert.equal(p.counts.truncatedPlans,30);
 const huge=seed();huge.roomRatesService=Object.fromEntries(Array.from({length:257},(_,i)=>['key'+i,{}]));poison(huge.roomRatesService,'key0');const h=(await run(huge));assert.equal(h.shape,'unsupported');assert.ok(h.truncated);assert.deepEqual(h.rooms,[]);
});
test('UTF8 byte budget retains bounded partial rooms and explicitly counts omitted plans',async()=>{
 const s=seed(),prose=('公共条款适用。').repeat(180);s.roomRatesService.KING.ratePlans=Array.from({length:40},()=>plan({paymentDescription:prose,penaltyDescription:prose,ratePlanDescription:prose}));
 const r=(await run(s));assert.ok(r.rooms[0]!.plans.length>0);assert.ok(r.rooms[0]!.plans.length<40);assert.ok(r.truncated);assert.ok(r.counts.truncatedPlans>0);assert.ok(new TextEncoder().encode(JSON.stringify(r)).byteLength<=95*1024);
});
test('absolute deadline is checked during reads and after serialization, discarding accumulated data',async()=>{
 let tick=1000;const r=(await run(seed(),{now:()=>{tick+=100;return tick;}}));assert.equal(r.state,'timeout');assert.deepEqual(r.rooms,[]);assert.equal(r.context.spiritCode,null);
 let now=1000;class SlowEncoder extends TextEncoder {override encode(input?:string){const bytes=super.encode(input);now=5000;return bytes;}}
 assert.equal((await run(seed(),{now:()=>now,encoder:SlowEncoder})).state,'timeout');
});
test('fixed route/readiness and document drift reject without reading or retaining the seed',async()=>{
 for(const options of [{href:fixed+'&kids=0'},{href:fixed+'#x'},{href:'http://www.hyatt.com/shop/rooms/miarm'},{readyState:'loading'}]){const win={};poison(win,'STORE');assert.equal((await run(undefined,{...options,window:win})).state,'site-changed');}
 const s=seed();assert.equal((await run(s,{setup:context=>{vm.runInContext("Object.defineProperty(window.STORE.hotelDetail,'info',{value:new Proxy({}, {getOwnPropertyDescriptor(){document={readyState:'complete'};return undefined}})})",context);}})).state,'site-changed');
});
test('independent wire validator rejects extra fields, nonstring enums, unsafe counts/context/flags/prose and false proofs',async()=>{
 const base=(await run());const mutations:((r:any)=>void)[]=[r=>r.extra=1,r=>r.state=['ready'],r=>r.shape=['flattened-map'],r=>r.contextStatus=['matched'],r=>r.interpretation.units='nightly',r=>r.context.numChildren=1,r=>r.context.currencyCode='usd',r=>r.counts.plansSeen=0,r=>r.counts.rejectedPlans=41,r=>r.rooms[0].plans[0].rateFlags=['CONFIDENTIAL'],r=>r.rooms[0].plans[0].ratePlanCategory='AWARD',r=>r.rooms[0].plans[0].paymentDescription='alice@example.com',r=>r.rooms[0].plans[0].rate=NaN,r=>r.rooms[0].plans[0].qualifiedRateData={},r=>r.rooms[0].plans[0].rateFee.additionalFee=1];
 for(const mutate of mutations){const r=clone(base);mutate(r);assert.equal(validHyattRoomSeedResult(r),false);}
 for(const shape of ['missing','empty','legacy-array','unsupported']){const r=clone(base);r.shape=shape as any;r.rooms=[];assert.equal(validHyattRoomSeedResult(r),false);}
 const accessor=clone(base);poison(accessor.context,'name');assert.equal(validHyattRoomSeedResult(accessor),false);
 const timeout=(await run(seed(),{now:(()=>{let n=0;return()=>n++?5000:1000;})()}));timeout.counts.plansSeen=1;assert.equal(validHyattRoomSeedResult(timeout),false);
});
