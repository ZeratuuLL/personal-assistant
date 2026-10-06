import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {emptyHyattRoomQuotes,hyattRoomQuotesAction,hyattRoomQuotesMatch,hyattRoomQuotesUrl,hyattRoomQuotesVersion,hyattUsdCents,validHyattRoomQuotesPage,validHyattRoomQuotesQuery} from '../src/hotel/hyatt-room-quotes-protocol.js';
import {validHyattRoomSeedResult} from '../src/hotel/hyatt-room-seed-protocol.js';
import type {HyattRoomQuotesPage,HyattRoomQuotesQuery,HyattRoomQuotesRequest} from '../src/hotel/hyatt-room-quotes-protocol.js';

const q:HyattRoomQuotesQuery={spiritCode:'abcd1',checkIn:'2027-02-03',checkOut:'2027-02-05',adults:3,payments:['cash']};
const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/hyatt-room-seed-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const moduleContext=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(compiled.code,moduleContext);
const source=vm.runInContext('module.exports.hyattRoomSeedPage.toString()',moduleContext) as string;
const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x));
const plan=(id:string,rate:number,extra:Record<string,unknown>={})=>({id,name:'Public room',ratePlanCategory:'CASH',rateFlags:['PUBLIC'],rate,penaltyDescription:'Cancel before arrival',mealPlan:'ROOM_ONLY',...extra});
const room=(plans:unknown[])=>({currencyCode:'USD',roomType:{title:'King'},ratePlans:plans});
function cashList(){
 return {KING:room([plan('C1',100),plan('C2',105,{penaltyDescription:'NO REFUND'}),plan('DUP',110),plan('COND',90,{rateFlags:['MEMBER_DISCOUNT']})]),DBLE:room([plan('MORE',200)])};
}
function list(filter:'standard'|'woh'){return filter==='woh'?{TWIN:room([plan('P1',0,{ratePlanCategory:'POINTS',points:10000}),plan('MIX',50,{ratePlanCategory:'POINTS_CASH',points:5000})])}:cashList();}
// Deliberately impossible filtered shape, used only for adversarial selection
// and the three-summary ceiling. It must never stand in for a normal response.
function adversarialMixedList(){const cash=cashList();return {...cash,KING:room([...cash.KING.ratePlans,plan('P1',0,{ratePlanCategory:'POINTS',points:10000})])};}
function summary(payment='cash'){return {rateDetail:{currencyCode:'USD',hotelCurrencyCode:'USD',ratePlanCategory:payment==='cash'?'CASH':'POINTS',rateFlags:{PUBLIC:true},rateChanged:true,roomRates:[{date:q.checkIn,rate:payment==='cash'?100:null,points:payment==='points'?10000:null},{date:'2027-02-04',rate:payment==='cash'?100:null,points:payment==='points'?10000:null}],totalBeforeTax:payment==='cash'?200:null,totalTax:payment==='cash'?20:null,totalAfterTax:payment==='cash'?220:null,totalPoints:payment==='points'?20000:null,taxes:payment==='cash'?[{taxDescription:'Source taxes and fees',taxAmount:20}]:[]}};}
interface Fixture {calls:{url:string;init:RequestInit}[];store:Record<string,any>;cancelled:number;released:number;timers:Map<number,()=>void>;time:number;promise:Promise<HyattRoomQuotesPage>}
function start(options:{query?:HyattRoomQuotesQuery;budget?:number;rooms?:unknown;parsed?:(value:any)=>unknown;setup?:(f:Fixture)=>void;response?:(url:string,f:Fixture)=>{payload?:unknown;rawText?:string;error?:unknown;status?:number;redirected?:boolean;url?:string;mime?:string;read?:()=>Promise<ReadableStreamReadResult<Uint8Array>>};fetch?:(f:Fixture,url:string)=>Promise<Response>}={}):Fixture {
 const query=options.query??clone(q),filter=query.payments.includes('points')?'woh':'standard';
 const f:Fixture={calls:[],store:{hotelDetail:{info:{spiritCode:query.spiritCode,isFuelProperty:false}},isFuelProperty:false,quickbook:{quickbook:{checkinDate:query.checkIn,checkoutDate:query.checkOut,numRooms:query.rooms??1,numAdults:query.adults,numChildren:0,rateFilter:filter},queryString:new URLSearchParams({checkinDate:query.checkIn,checkoutDate:query.checkOut,rooms:String(query.rooms??1),adults:String(query.adults),currency:'USD',rateFilter:filter}).toString()},currency:{currencyCode:'USD',hotelCurrencyCode:'USD'}},cancelled:0,released:0,timers:new Map(),time:1000,promise:undefined!};let timer=0;
 options.setup?.(f);
 class Clock extends Date {static now(){return f.time;}}
 const context=vm.createContext({window:{STORE:f.store},document:{readyState:'complete'},location:new URL(hyattRoomQuotesUrl(query)),Date:Clock,TextEncoder,TextDecoder,Uint8Array,URLSearchParams,AbortController,setTimeout:(cb:()=>void)=>{f.timers.set(++timer,cb);return timer;},clearTimeout:(id:number)=>f.timers.delete(id),fetch:async(url:string,init:RequestInit)=>{
  f.calls.push({url,init});if(options.fetch)return options.fetch(f,url);const spec=options.response?.(url,f)??{};
  if(Object.hasOwn(spec,'error'))throw spec.error;const payload=spec.payload??(url.includes('/roomrates/')?{roomRates:options.rooms??list(filter)}:summary(url.includes('/P1?')?'points':'cash'));const bytes=new TextEncoder().encode(spec.rawText??JSON.stringify(payload));let emitted=false;
  return {url:spec.url??url,status:spec.status??200,redirected:spec.redirected??false,headers:{get:()=>spec.mime??'application/json'},body:{getReader:()=>({read:async()=>spec.read?spec.read():emitted?{done:true,value:undefined}:(emitted=true,{done:false,value:bytes}),cancel:async()=>{f.cancelled++;},releaseLock:()=>{f.released++;}})}} as unknown as Response;
 }});
 vm.runInContext("for(const k of ['localStorage','sessionStorage','navigator','performance'])Object.defineProperty(globalThis,k,{get(){throw Error('Forbidden '+k)}})",context);
 if(options.parsed){context.interceptParsed=options.parsed;vm.runInContext('const originalParse=JSON.parse;JSON.parse=function(text){return interceptParsed(originalParse(text));}',context);}
 f.promise=Promise.resolve(vm.runInContext('('+source+')("quotes",'+JSON.stringify(query)+','+String(options.budget)+')',context)).then(x=>{const result=clone(x) as HyattRoomQuotesPage;assert.ok(validHyattRoomQuotesPage(result,query),'independent validator rejects '+JSON.stringify(result));return result;});return f;
}
test('serialized cash reader uses arbitrary query, source-shaped standard list and two exact summary GETs',async()=>{
 const f=start(),r=await f.promise;assert.equal(r.state,'ready');assert.equal(r.selectedRoom,'KING');assert.deepEqual(r.quotes.map(x=>[x.planId,x.payment,x.summaryStatus]),[['C1','cash','observed'],['C2','cash','observed']]);
 assert.equal(f.calls.length,3);assert.match(f.calls[0]!.url,/en-US\/shop\/service\/rooms\/roomrates\/abcd1\?spiritCode=abcd1/);assert.ok(f.calls[0]!.url.endsWith('&suiteUpgrade=true'));
 for(const call of f.calls.slice(1)){assert.match(call.url,/^https:\/\/www.hyatt.com\/shop\/rooms\/summaryofcharges\/abcd1\/KING\//);const params=new URL(call.url).searchParams;assert.equal(params.get('rateFlags'),'PUBLIC');assert.equal(params.has('suiteUpgrade'),false);assert.equal(params.get('adults'),'3');assert.equal(params.get('rateFilter'),'standard');}
 for(const call of f.calls){assert.deepEqual(Object.keys(call.init).sort(),['credentials','method','redirect','signal']);assert.equal(call.init.method,'GET');assert.equal(call.init.credentials,'same-origin');assert.equal(call.init.redirect,'error');assert.ok(call.init.signal!.aborted);}
 assert.equal(f.cancelled,3);assert.equal(f.released,3);assert.equal(f.timers.size,0);assert.equal(r.quotes[0]!.summary!.totalAfterTax,220);assert.equal(r.quotes[0]!.summary!.mandatoryChargeCompleteness,'unknown');assert.equal(JSON.stringify(r).includes('PUBLIC'),false);
});
test('adversarial selection: member, restricted and mixed plans cannot substitute; cash ties are deterministic',async()=>{
 const rooms={ZZZZ:room([plan('Z',100)]),AAAA:room([plan('A',100)]),KING:room([plan('GROUP',1,{rateFlags:['GROUP_RATE']}),plan('STAFF',1,{rateFlags:['EMPLOYEE_COMP']}),plan('OWNER',1,{rateFlags:['OWNER']}),plan('FAMILY',1,{rateFlags:['FRIENDS_AND_FAMILY']}),plan('MEMBER',1,{rateFlags:['MEMBER_DISCOUNT']}),plan('MIX',1,{ratePlanCategory:'CASH_POINTS'})])};
 const r=await start({query:{...q,payments:['cash']},rooms}).promise;assert.equal(r.selectedRoom,'AAAA');assert.equal(r.quotes[0]!.planId,'A');
 const p=await start({query:{...q,payments:['points']}}).promise;assert.deepEqual(p.quotes.map(x=>x.planId),['P1']);
});
test('adversarial mixed selection: payment permutation preserves cash cancellation diversity and selected points',async()=>{
 const a=await start({query:{...q,payments:['cash','points']},rooms:adversarialMixedList()}).promise,b=await start({query:{...q,payments:['points','cash']},rooms:adversarialMixedList()}).promise;
 assert.deepEqual(b.quotes.map(x=>x.planId).sort(),a.quotes.map(x=>x.planId).sort());assert.equal(b.quotes.filter(x=>x.payment==='cash').length,2);assert.equal(b.quotes.filter(x=>x.payment==='points').length,1);
});
test('source-shaped filtered captures select independently; combined woh query cannot supply a cash candidate',async()=>{
 const cash=start(),points=start({query:{...q,payments:['points']}}),combined=start({query:{...q,payments:['cash','points']}});
 const c=await cash.promise,p=await points.promise,b=await combined.promise;
 assert.equal(new URL(cash.calls[0]!.url).searchParams.get('rateFilter'),'standard');assert.equal(new URL(points.calls[0]!.url).searchParams.get('rateFilter'),'woh');
 assert.equal(c.selectedRoom,'KING');assert.deepEqual(c.quotes.map(x=>x.payment),['cash','cash']);assert.ok(c.list!.rooms.flatMap(x=>x.plans).every(x=>x.ratePlanCategory==='CASH'));
 assert.equal(p.selectedRoom,'TWIN');assert.deepEqual(p.quotes.map(x=>[x.planId,x.payment,x.summaryStatus]),[['P1','points','observed']]);assert.equal(p.quotes[0]!.summary!.totalPoints,20000);assert.equal(points.calls.length,2);assert.equal(points.cancelled,2);assert.equal(points.released,2);assert.equal(points.timers.size,0);
 assert.ok(p.list!.rooms.flatMap(x=>x.plans).every(x=>x.ratePlanCategory==='POINTS'||x.ratePlanCategory==='POINTS_CASH'));
 assert.equal(b.state,'ready');assert.equal(b.selectedRoom,null);assert.deepEqual(b.quotes,[]);assert.deepEqual(b.coverage,{summariesSelected:0,summariesAttempted:0,summariesSucceeded:0,summariesFailed:0,truncated:false});assert.equal(combined.calls.length,1);
});
test('pure confidential points survive without cash descriptor reads; screened flags are retained once for summary',async()=>{
 let monetaryReads=0,flagFieldReads=0,flagElementReads=0;
 const forbid=(x:any,names:string[])=>new Proxy(x,{getOwnPropertyDescriptor(target,key){if(typeof key==='string'&&names.includes(key)){monetaryReads++;throw Error('Forbidden monetary descriptor '+key);}return Reflect.getOwnPropertyDescriptor(target,key);}});
 const f=start({query:{...q,payments:['points']},parsed:value=>{
  if(value.roomRates){const plans=value.roomRates.TWIN.ratePlans;plans[0].rateFlags=new Proxy(['CONFIDENTIAL','PUBLIC'],{getOwnPropertyDescriptor(target,key){if(key==='0'||key==='1')flagElementReads++;return Reflect.getOwnPropertyDescriptor(target,key);}});plans[0].rate=912345.67;plans[0].rateAfterTax=987654.32;plans[0].rateFee={value:654321.09};
   plans[0]=new Proxy(forbid(plans[0],['rate','rateAfterTax','rateFee']),{getOwnPropertyDescriptor(target,key){if(key==='rateFlags')flagFieldReads++;return Reflect.getOwnPropertyDescriptor(target,key);}});
  }else{const d=value.rateDetail;d.rateFlags={CONFIDENTIAL:true,PUBLIC:true};d.allConfidential=true;d.stayConfidential=true;for(let i=0;i<d.roomRates.length;i++){d.roomRates[i].rateFlags={CONFIDENTIAL:true};d.roomRates[i].rate=765432.1;d.roomRates[i]=forbid(d.roomRates[i],['rate']);}value.rateDetail=forbid(d,['totalBeforeTax','totalTax','totalAfterTax','taxes','currencyCode','hotelCurrencyCode']);}
  return value;
 }}),r=await f.promise;
 assert.equal(r.state,'ready');assert.equal(r.quotes[0]!.summaryStatus,'observed');assert.equal(r.quotes[0]!.summary!.totalPoints,20000);assert.equal(monetaryReads,0);assert.equal(flagFieldReads,1);assert.equal(flagElementReads,2);assert.equal(new URL(f.calls[1]!.url).searchParams.get('rateFlags'),'CONFIDENTIAL,PUBLIC');
 const p=r.list!.rooms[0]!.plans[0]!;assert.deepEqual(p.rateFlags,['CONFIDENTIAL']);assert.equal(p.rate,null);assert.equal(p.rateAfterTax,null);assert.equal(p.rateFee,null);const s=r.quotes[0]!.summary!;assert.equal(s.totalBeforeTax,null);assert.equal(s.totalTax,null);assert.equal(s.totalAfterTax,null);assert.equal(s.currencyCode,null);assert.equal(s.hotelCurrencyCode,null);assert.deepEqual(s.taxes,[]);assert.ok(s.nightly.every(x=>x.rate===null));assert.ok(!/912345|987654|654321|765432/.test(JSON.stringify(r)));assert.equal(hyattRoomQuotesVersion,18);
});
test('points ignore monetary sentinels but restricted list flags, category accessors and malformed flags still reject',async()=>{
 for(const mutation of ['qualified','group','employee','owner','family','member','mixed','category-accessor','flags-accessor','element-accessor','flags-object']){
  let invoked=0;const f=start({query:{...q,payments:['points']},rooms:{TWIN:room([plan('P1',0,{ratePlanCategory:'POINTS',points:10000,rateFlags:['CONFIDENTIAL']})])},parsed:value=>{if(!value.roomRates)return value;const p=value.roomRates.TWIN.ratePlans[0];const restrictions:Record<string,string>={qualified:'QUALIFIED_RATE',group:'GROUP_RATE',employee:'EMPLOYEE_COMP',owner:'OWNER',family:'FRIENDS_AND_FAMILY',member:'MEMBER_DISCOUNT'};
   if(restrictions[mutation])p.rateFlags.push(restrictions[mutation]);if(mutation==='mixed')p.ratePlanCategory='POINTS_CASH';if(mutation==='category-accessor')Object.defineProperty(p,'ratePlanCategory',{get(){invoked++;throw Error('getter');}});if(mutation==='flags-accessor')Object.defineProperty(p,'rateFlags',{get(){invoked++;throw Error('getter');}});if(mutation==='element-accessor')Object.defineProperty(p.rateFlags,'0',{get(){invoked++;throw Error('getter');}});if(mutation==='flags-object')p.rateFlags={CONFIDENTIAL:true};return value;}}),r=await f.promise;
  assert.equal(invoked,0);assert.equal(r.selectedRoom,null);assert.deepEqual(r.quotes,[]);assert.equal(f.calls.length,1);
 }
});
test('summary category/flag/control failures reject points before amounts; boolean confidential controls remain points-only',async()=>{
 for(const mutation of ['cash-category','mixed-category','category-accessor','flag-accessor','qualified','bad-control','control-accessor']){
  let invoked=0;const f=start({query:{...q,payments:['points']},parsed:value=>{if(!value.rateDetail)return value;const d=value.rateDetail;if(mutation==='cash-category')d.ratePlanCategory='CASH';if(mutation==='mixed-category')d.ratePlanCategory='POINTS_CASH';if(mutation==='category-accessor')Object.defineProperty(d,'ratePlanCategory',{get(){invoked++;throw Error('getter');}});if(mutation==='flag-accessor')Object.defineProperty(d,'rateFlags',{get(){invoked++;throw Error('getter');}});if(mutation==='qualified')d.rateFlags.QUALIFIED_RATE=true;if(mutation==='bad-control')d.allConfidential='true';if(mutation==='control-accessor')Object.defineProperty(d,'stayConfidential',{get(){invoked++;throw Error('getter');}});return value;}}),r=await f.promise;assert.equal(invoked,0);assert.equal(r.quotes[0]!.summaryStatus,mutation.includes('category')?'invalid-category':'invalid-flags');assert.equal(r.quotes[0]!.summary,null);
 }
 for(const key of ['allConfidential','stayConfidential']){const r=await start({parsed:value=>{if(value.rateDetail)value.rateDetail[key]=true;return value;}}).promise;assert.equal(r.coverage.summariesSucceeded,0);assert.ok(r.quotes.every(x=>x.summaryStatus==='invalid-flags'));}
});
test('POINTS nightly categories inherit only absent/null or match explicitly; cash/award/accessor rows reject',async()=>{
 for(const category of [undefined,null,'POINTS','CASH','AWARD','POINTS_CASH','accessor']){let invoked=0;const r=await start({query:{...q,payments:['points']},parsed:value=>{if(value.rateDetail){const row=value.rateDetail.roomRates[0];if(category==='accessor')Object.defineProperty(row,'ratePlanCategory',{get(){invoked++;throw Error('Getter');}});else if(category!==undefined)row.ratePlanCategory=category;}return value;}}).promise;assert.equal(invoked,0);assert.equal(r.quotes[0]!.summaryStatus,category===undefined||category===null||category==='POINTS'?'observed':'invalid-category');}
});
test('independent validators reject points cash injection on selected and unselected plans and every summary monetary field',async()=>{
 const query:HyattRoomQuotesQuery={...q,payments:['points']},r=await start({query,rooms:{TWIN:room([plan('P1',12,{ratePlanCategory:'POINTS',points:10000}),plan('P2',13,{ratePlanCategory:'POINTS',points:12000})])}}).promise;
 for(const index of [0,1])for(const key of ['rate','rateAfterTax','rateFee']){const x=clone(r),p=x.list!.rooms[0]!.plans[index]!;if(key==='rateFee')p.rateFee={value:0,transKey:null};else p[key as 'rate'|'rateAfterTax']=0;assert.equal(validHyattRoomQuotesPage(x,query),false);}
 for(const key of ['totalBeforeTax','totalTax','totalAfterTax','taxes','nightly']){const x=clone(r),s=x.quotes[0]!.summary!;if(key==='taxes')s.taxes=[{label:'Source fee',amount:0}];else if(key==='nightly')s.nightly[0]!.rate=0;else s[key as 'totalTax']=0;assert.equal(validHyattRoomQuotesPage(x,query),false);}
 const seed=clone(r.list!);seed.rooms[0]!.plans[0]!.rateFlags=['CONFIDENTIAL'];const expected={spiritCode:q.spiritCode,checkIn:q.checkIn,checkOut:q.checkOut,adults:q.adults,rateFilter:'woh' as const};assert.ok(validHyattRoomSeedResult(seed,expected));for(const category of ['CASH','POINTS_CASH','CASH_POINTS'] as const){const x=clone(seed);x.rooms[0]!.plans[0]!.ratePlanCategory=category;assert.equal(validHyattRoomSeedResult(x,expected),false);}const invalid=clone(seed);invalid.rooms[0]!.plans[0]!.rate=0;assert.equal(validHyattRoomSeedResult(invalid,expected),false);
});
test('summary preserves screened source query rather than native-list synthesized or stripped parameters',async()=>{
 const f=start({setup:f=>{f.store.quickbook.queryString+='&roomTypeCode=DBLE';}});await f.promise;
 const listParams=new URL(f.calls[0]!.url).searchParams;assert.equal(listParams.get('spiritCode'),q.spiritCode);assert.equal(listParams.has('roomTypeCode'),false);
 for(const call of f.calls.slice(1)){const params=new URL(call.url).searchParams;assert.equal(params.has('spiritCode'),false);assert.equal(params.get('roomTypeCode'),'DBLE');assert.equal(params.has('suiteUpgrade'),false);assert.equal(params.get('rateFlags'),'PUBLIC');}
 const explicit=start({setup:f=>{f.store.quickbook.queryString+='&spiritCode='+q.spiritCode;}});await explicit.promise;assert.ok(explicit.calls.slice(1).every(call=>new URL(call.url).searchParams.get('spiritCode')===q.spiritCode));
});
test('production points absent/null/accessor filter suppresses rates consistently',async()=>{
 for(const kind of ['absent','null','accessor']){const f=start({query:{...q,payments:['points']},setup:f=>{if(kind==='absent')delete f.store.quickbook.quickbook.rateFilter;else if(kind==='null')f.store.quickbook.quickbook.rateFilter=null;else Object.defineProperty(f.store.quickbook.quickbook,'rateFilter',{get(){throw Error('Getter invoked');}});}}),r=await f.promise;assert.equal(r.state,'unavailable');assert.equal(r.list,null);assert.equal(f.calls.length,0);}
});
test('summary denial, malformed arithmetic and flags preserve room-list quotes with finite failure coverage',async()=>{
 for(const payment of ['cash','points'] as const)for(const mutation of ['denied','flags','sum','date',...(payment==='cash'?['tax']:[]),'fraction','array-flags']){
  const f=start({query:{...q,payments:[payment]},response:url=>{if(url.includes('/roomrates/'))return {};if(mutation==='denied')return {status:403};const data=summary(payment) as any;if(mutation==='flags')data.rateDetail.rateFlags[payment==='cash'?'CONFIDENTIAL':'QUALIFIED_RATE']=true;if(mutation==='array-flags')data.rateDetail.rateFlags=[];if(mutation==='sum'){if(payment==='cash')data.rateDetail.totalAfterTax=999;else data.rateDetail.totalPoints=999;}if(mutation==='date')data.rateDetail.roomRates[1].date=q.checkIn;if(mutation==='tax')data.rateDetail.taxes=[{taxDescription:'Tax',taxAmount:21}];if(mutation==='fraction')data.rateDetail.roomRates[0][payment==='cash'?'rate':'points']=100.001;return {payload:data};}}),r=await f.promise;
  assert.equal(r.state,'ready');assert.ok(r.list!.rooms.length);assert.equal(r.coverage.summariesSucceeded,0);assert.equal(r.coverage.summariesFailed,payment==='cash'?2:1);assert.ok(r.quotes.every(x=>x.summary===null));assert.ok(r.quotes.every(x=>x.summaryStatus===(mutation==='denied'?'denied':mutation==='flags'||mutation==='array-flags'?'invalid-flags':mutation==='date'?'invalid-dates':mutation==='fraction'?(payment==='cash'?'invalid-shape':'invalid-points'):'invalid-sums')));
 }
});
test('missing/mismatched context and wrong list envelope cannot produce ready',async()=>{
 for(const setup of [(f:Fixture)=>{delete f.store.quickbook.quickbook.numChildren;},(f:Fixture)=>{f.store.currency.currencyCode='EUR';},(f:Fixture)=>{Object.defineProperty(f.store.quickbook.quickbook,'rateFilter',{get(){throw Error('Getter');}});}]){const f=start({setup});const r=await f.promise;assert.equal(r.state,'unavailable');assert.equal(r.list,null);assert.equal(f.calls.length,0);}
 const f=start({response:()=>({status:403})});assert.equal((await f.promise).state,'unavailable');assert.equal(f.calls.length,1);
 assert.equal(validHyattRoomQuotesPage({state:'ready',list:null,selectedRoom:null,quotes:[],coverage:{summariesSelected:0,summariesAttempted:0,summariesSucceeded:0,summariesFailed:0,truncated:false},unsupported:{multiroom:'untested',mixed:'untested'},eligibility:'unverified'},q),false);
});
test('nightly keyed flags are screened independently before emitting any summary prices',async()=>{
 for(const payment of ['cash','points'] as const)for(const flags of [{CONFIDENTIAL:true},{GROUP_RATE:true},{QUALIFIED_RATE:true},['PUBLIC'],null,{CONFIDENTIAL:'false'}]){
  if(payment==='points'&&flags!==null&&!Array.isArray(flags)&&flags.CONFIDENTIAL===true)continue;
  const r=await start({query:{...q,payments:[payment]},response:url=>{if(url.includes('/roomrates/'))return {};const payload=summary(payment) as any;payload.rateDetail.roomRates[0].rateFlags=flags;return {payload};}}).promise;
  assert.equal(r.coverage.summariesSucceeded,0);assert.ok(r.quotes.every(x=>x.summaryStatus==='invalid-flags'&&x.summary===null));assert.ok(r.list!.rooms.length);
 }
 const r=await start({response:url=>{if(url.includes('/roomrates/'))return {};const payload=summary() as any;payload.rateDetail.roomRates[0].rateFlags={CONFIDENTIAL:false};return {payload};}}).promise;assert.equal(r.coverage.summariesSucceeded,2);
});
test('caller execution lease is bounded and reduced budgets skip summaries while retaining native list',async()=>{
 for(const budget of [0,3999,32001,4500.5,NaN]){const f=start({budget});assert.equal((await f.promise).state,'unavailable');assert.equal(f.calls.length,0);}
 const f=start({budget:8000}),r=await f.promise;assert.equal(r.state,'ready');assert.equal(f.calls.length,1);assert.equal(r.coverage.summariesAttempted,0);assert.equal(r.coverage.truncated,true);assert.ok(r.quotes.every(x=>x.summaryStatus==='budget-skipped'));
});
test('summary context drift discards rates; adversarial mixed list degrades its three-summary budget',async()=>{
 const f=start({response:(url,f)=>{if(url.includes('/summaryofcharges/'))f.store.quickbook.quickbook.numAdults=4;return {};}});const r=await f.promise;assert.equal(r.state,'site-changed');assert.equal(r.list,null);assert.equal(f.cancelled,1);
 const delayed=start({query:{...q,payments:['cash','points']},rooms:adversarialMixedList(),response:(url,f)=>{if(url.includes('/summaryofcharges/'))f.time=25000;return {};}});const p=await delayed.promise;assert.equal(p.state,'ready');assert.equal(delayed.calls.length,2);assert.equal(p.coverage.summariesAttempted,1);assert.equal(p.coverage.summariesFailed,1);assert.equal(p.coverage.truncated,true);assert.deepEqual(p.quotes.map(x=>x.summaryStatus),['timeout','budget-skipped','budget-skipped']);
});
test('adversarial mixed list: three hung summaries abort/release without retries while list survives',async()=>{
 const f=start({query:{...q,payments:['cash','points']},rooms:adversarialMixedList(),response:url=>url.includes('/summaryofcharges/')?{read:()=>new Promise(()=>{})}:{}});
 for(let i=0;i<60;i++)await Promise.resolve();assert.equal(f.calls.length,2);for(const cb of [...f.timers.values()])cb();
 for(let i=0;i<60;i++)await Promise.resolve();for(const cb of [...f.timers.values()])cb();
 for(let i=0;i<60;i++)await Promise.resolve();for(const cb of [...f.timers.values()])cb();
 const r=await f.promise;assert.equal(r.state,'ready');assert.equal(r.coverage.summariesFailed,3);assert.equal(f.cancelled,4);assert.equal(f.released,4);assert.equal(f.timers.size,0);
});
test('independent wire validation closes query/summary/counters and recomputes cents arithmetic',async()=>{
 const r=await start().promise;for(const mutate of [(x:any)=>x.quotes[0].summary.totalTax=21,(x:any)=>x.quotes[0].summary.nightly[1].date=q.checkIn,(x:any)=>x.quotes[0].summary.flagsScreened=false,(x:any)=>x.coverage.summariesSucceeded=0,(x:any)=>x.quotes[0].summary.extra=true,(x:any)=>x.list.context.numAdults=2]){const x=clone(r);mutate(x);assert.equal(validHyattRoomQuotesPage(x,q),false);}
 assert.equal(hyattUsdCents(0.1+0.2),30);assert.equal(hyattUsdCents(0.301),null);assert.equal(hyattUsdCents(Infinity),null);assert.equal(validHyattRoomQuotesQuery({...q,checkIn:'2027-02-30'}),false);assert.equal(validHyattRoomQuotesQuery({...q,payments:['cash','cash']}),false);
 const pointQuery:HyattRoomQuotesQuery={...q,payments:['points']},pointResult=await start({query:pointQuery}).promise;const badPoints=clone(pointResult);badPoints.quotes[0]!.summary!.totalPoints=1;assert.equal(validHyattRoomQuotesPage(badPoints,pointQuery),false);
 const request:HyattRoomQuotesRequest={action:hyattRoomQuotesAction,source:'hyatt',profile:'test',query:clone(q)};const result={...emptyHyattRoomQuotes(request,'ready'),page:r};assert.ok(hyattRoomQuotesMatch(result,request));const empty=emptyHyattRoomQuotes(request,'unavailable');request.query.payments.push('points');assert.deepEqual(empty.query.payments,['cash']);
});
test('summary guards expose only their finite rejection bucket, with no acceptance relaxation',async()=>{
 const cases:{payment:'cash'|'points';expected:string;change:(x:any)=>unknown}[]=[
  {payment:'cash',expected:'invalid-shape',change:()=>null},
  {payment:'cash',expected:'invalid-shape',change:x=>{x.rateDetail=[];return x;}},
  {payment:'cash',expected:'invalid-shape',change:x=>{x.rateDetail.roomRates={};return x;}},
  {payment:'cash',expected:'invalid-shape',change:x=>{x.rateDetail.roomRates[0]=null;return x;}},
  {payment:'cash',expected:'invalid-shape',change:x=>{x.rateDetail.totalBeforeTax=null;return x;}},
  {payment:'cash',expected:'invalid-shape',change:x=>{x.rateDetail.roomRates[0].rate=null;return x;}},
  {payment:'cash',expected:'invalid-shape',change:x=>{x.rateDetail.taxes[0].taxAmount='20';return x;}},
  {payment:'cash',expected:'invalid-category',change:x=>{x.rateDetail.ratePlanCategory='POINTS';return x;}},
  {payment:'cash',expected:'invalid-flags',change:x=>{x.rateDetail.rateFlags.CONFIDENTIAL=true;return x;}},
  {payment:'cash',expected:'invalid-currency',change:x=>{x.rateDetail.currencyCode='EUR';return x;}},
  {payment:'points',expected:'invalid-points',change:x=>{x.rateDetail.totalPoints=null;return x;}},
  {payment:'points',expected:'invalid-points',change:x=>{x.rateDetail.roomRates[0].points=null;return x;}},
  {payment:'points',expected:'invalid-points',change:x=>{x.rateDetail.totalPoints='20000';return x;}},
  {payment:'points',expected:'invalid-dates',change:x=>{x.rateDetail.roomRates.pop();return x;}},
  {payment:'points',expected:'invalid-dates',change:x=>{x.rateDetail.roomRates[0].date='2027-02-30';return x;}},
  {payment:'points',expected:'invalid-dates',change:x=>{x.rateDetail.roomRates[0].date='2027-02-05';return x;}},
  {payment:'points',expected:'invalid-sums',change:x=>{x.rateDetail.totalPoints++;return x;}},
  {payment:'cash',expected:'invalid-sums',change:x=>{x.rateDetail.totalAfterTax++;return x;}},
 ];
 for(const c of cases){const query:HyattRoomQuotesQuery={...q,payments:[c.payment]},f=start({query,parsed:value=>value.rateDetail?c.change(value):value}),r=await f.promise;assert.equal(r.state,'ready');assert.ok(r.list!.rooms.length);assert.equal(r.coverage.summariesFailed,c.payment==='cash'?2:1);assert.ok(r.quotes.every(x=>x.summaryStatus===c.expected&&x.summary===null),c.expected);}
});
test('summary catch preserves known outcomes, generic malformed/unknown errors, and fatal context/deadline first',async()=>{
 const query:HyattRoomQuotesQuery={...q,payments:['points']};
 for(const [error,expected] of [['denied','denied'],['summary-timeout','timeout'],['invalid-points','invalid-points'],['unavailable','unavailable'],['arbitrary raw error','invalid-response'],[new Error('private arbitrary error'),'invalid-response'],[['denied'],'invalid-response']] as [unknown,string][]){const r=await start({query,response:url=>url.includes('/summaryofcharges/')?{error}:{}}).promise;assert.equal(r.quotes[0]!.summaryStatus,expected);assert.equal(r.quotes[0]!.summary,null);assert.equal(r.coverage.summariesFailed,1);assert.ok(!JSON.stringify(r).includes('arbitrary'));}
 for(const spec of [{rawText:'{'},{status:500},{mime:'text/html'},{url:'https://www.hyatt.com/other'}]){const r=await start({query,response:url=>url.includes('/summaryofcharges/')?spec:{}}).promise;assert.equal(r.quotes[0]!.summaryStatus,Object.hasOwn(spec,'rawText')?'invalid-response':'unavailable');}
 for(const fatal of ['context','deadline']){const r=await start({query,response:(url,f)=>{if(!url.includes('/summaryofcharges/'))return {};if(fatal==='context')f.store.quickbook.quickbook.numAdults=4;else f.time=33000;return {error:new Error('arbitrary')};}}).promise;assert.equal(r.state,fatal==='context'?'site-changed':'timeout');assert.equal(r.list,null);assert.deepEqual(r.quotes,[]);}
 const r=await start({query,response:url=>url.includes('/summaryofcharges/')?{error:'invalid-flags'}:{}}).promise;for(const value of ['invented',['invalid-flags']]){const invalid=clone(r);invalid.quotes[0]!.summaryStatus=value as any;assert.equal(validHyattRoomQuotesPage(invalid,query),false);}
});
test('pure POINTS currency metadata is unused: absent/null/nonUSD/malformed/getters project null without coercion',async()=>{
 const query:HyattRoomQuotesQuery={...q,payments:['points']};
 for(const metadata of ['absent',null,'EUR',{unexpected:true},42,'accessor']){let invoked=0;const r=await start({query,parsed:value=>{if(value.rateDetail)for(const key of ['currencyCode','hotelCurrencyCode']){if(metadata==='absent')delete value.rateDetail[key];else if(metadata==='accessor')Object.defineProperty(value.rateDetail,key,{get(){invoked++;throw Error('Forbidden currency getter');}});else value.rateDetail[key]=metadata;}return value;}}).promise;
  assert.equal(invoked,0);assert.equal(r.quotes[0]!.summaryStatus,'observed');assert.equal(r.quotes[0]!.summary!.currencyCode,null);assert.equal(r.quotes[0]!.summary!.hotelCurrencyCode,null);assert.equal(r.quotes[0]!.summary!.totalPoints,20000);assert.equal(r.list!.context.currencyCode,'USD');
 }
 for(const metadata of ['absent',null,'EUR',{unexpected:true},42,'accessor']){let invoked=0;const r=await start({parsed:value=>{if(value.rateDetail){if(metadata==='absent')delete value.rateDetail.currencyCode;else if(metadata==='accessor')Object.defineProperty(value.rateDetail,'currencyCode',{get(){invoked++;throw Error('Forbidden currency getter');}});else value.rateDetail.currencyCode=metadata;}return value;}}).promise;assert.equal(invoked,0);assert.ok(r.quotes.every(x=>x.summaryStatus==='invalid-currency'&&x.summary===null));}
});
test('wire validator requires null/null for POINTS and explicit USD plus existing hotel identity rule for CASH',async()=>{
 const query:HyattRoomQuotesQuery={...q,payments:['points']},points=await start({query}).promise,cash=await start().promise;
 for(const key of ['currencyCode','hotelCurrencyCode'] as const)for(const currency of ['USD','EUR']){const injected=clone(points);injected.quotes[0]!.summary![key]=currency as 'USD';assert.equal(validHyattRoomQuotesPage(injected,query),false);}
 for(const currency of [null,'EUR',42]){const injected=clone(cash);injected.quotes[0]!.summary!.currencyCode=currency as 'USD'|null;assert.equal(validHyattRoomQuotesPage(injected,q),false);}
 for(const currency of [null,'USD','EUR']){const valid=clone(cash);valid.quotes[0]!.summary!.hotelCurrencyCode=currency;assert.ok(validHyattRoomQuotesPage(valid,q));}
 const invalidHotel=clone(cash);invalidHotel.quotes[0]!.summary!.hotelCurrencyCode='usd';assert.equal(validHyattRoomQuotesPage(invalidHotel,q),false);
 const categoryInjection=clone(points);categoryInjection.quotes[0]!.payment='cash';categoryInjection.quotes[0]!.summary!.ratePlanCategory='CASH';assert.equal(validHyattRoomQuotesPage(categoryInjection,query),false);
});

test('two-room serialized requests preserve per-room adults and raw summary totals through all native GETs',async()=>{
 const query={...q,rooms:2};const f=start({query}),r=await f.promise;assert.equal(r.state,'ready');assert.equal(r.list!.context.numRooms,2);assert.equal(r.quotes[0]!.summary!.totalAfterTax,220);assert.equal(r.quotes[0]!.summary!.taxes[0]!.amount,20);
 for(const call of f.calls){const params=new URL(call.url).searchParams;assert.equal(params.get('rooms'),'2');assert.equal(params.get('adults'),'3');}assert.equal(f.calls.length,3);assert.equal(f.timers.size,0);
 for(const setup of [(f:Fixture)=>{f.store.quickbook.quickbook.numRooms=1;},(f:Fixture)=>{f.store.quickbook.quickbook.numAdults=6;},(f:Fixture)=>{f.store.quickbook.queryString=f.store.quickbook.queryString.replace('rooms=2','rooms=1');}]){const bad=start({query,setup});const result=await bad.promise;assert.notEqual(result.list?.native?.outcome,'observed');assert.equal(bad.calls.length,0);}
 for(const rooms of [0,3,'2',null,undefined,1.5])assert.equal(validHyattRoomQuotesQuery({...q,rooms}),false);assert.equal(validHyattRoomQuotesQuery({...q,rooms:1}),true);assert.equal(validHyattRoomQuotesQuery(query),true);
});

test('two-room awards and combined native queries are refused before any browser access',async()=>{
 for(const payments of [['points'],['cash','points'],['points','cash']] as ('cash'|'points')[][]){
  const query={...q,rooms:2,payments};assert.equal(validHyattRoomQuotesQuery(query),false);assert.throws(()=>hyattRoomQuotesUrl(query));
  let accesses=0;const context=vm.createContext({Date,TextEncoder,query,access:()=>{accesses++;throw Error('No browser access permitted');}});
  vm.runInContext("for(const name of ['window','document','location','fetch'])Object.defineProperty(globalThis,name,{get:access})",context);
  const result=await vm.runInContext('('+source+')("quotes",query)',context);
  assert.equal(result.state,'unavailable');assert.equal(result.list,null);assert.equal(result.quotes.length,0);assert.equal(accesses,0);
 }
 assert.equal(validHyattRoomQuotesQuery({...q,rooms:2}),true);assert.equal(validHyattRoomQuotesQuery({...q,rooms:1,payments:['points']}),true);
});
