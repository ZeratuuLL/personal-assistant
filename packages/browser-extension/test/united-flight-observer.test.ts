import {matchUnitedResponse} from '../src/united-flight-candidate.js';
import {unitedAuxiliaryEvents} from '../src/united-flight-observer.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {unitedStreamEvents} from './united-stream-fixture.js';
import {compareUnitedFlightObservation,validUnitedResponseComparisons,type UnitedComparisonRow} from '../src/united-flight-comparison.js';
import {unitedProducts,validUnitedSearchResult} from '../src/united-search-protocol.js';
import type {UnitedObservation} from '../src/united-flight-observer.js';
import {AccountTab,type TabsApi} from '../src/account-tabs.js';
import {withDiagnostics,startDiagnosticLog,completeDiagnosticLog,diagnosticUnitedResponseComparison} from '../../flight-harness/src/diagnostics.js';
const compiled=await transform(fs.readFileSync(new URL('../src/united-flight-observer.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
function environment(body:string,options:{wire?:string;status?:number;url?:string;never?:boolean;hold?:boolean;wrongDocument?:boolean;scripts?:string[]}={}){
 const events=new EventTarget(),timers=new Set<ReturnType<typeof setTimeout>>();let requests=0,cancelled=0,release=()=>{};let held=options.hold===true;
 const url=options.url??'https://www.united.com/api/flight/FetchSSENestedFlights';
 const original=async()=>{requests++;const bytes=new TextEncoder().encode(body);let index=0;
  const stream=new ReadableStream<Uint8Array>({pull(controller){if(options.never)return;if(held)return new Promise(resolve=>{release=()=>{held=false;resolve();};});if(index>=bytes.length){controller.close();return;}const next=Math.min(bytes.length,index+(bytes.length>8000000?bytes.length:137));controller.enqueue(bytes.slice(index,next));index=next;},cancel(){cancelled++;}});
  const response=new Response(stream,{status:options.status??200,headers:{'content-type':options.wire??'text/event-stream'}});Object.defineProperty(response,'url',{value:url});return response;
 };
 const scripts=(options.scripts??[]).map(src=>({src}));
 const window={fetch:original,addEventListener:events.addEventListener.bind(events)};
 const context=vm.createContext({window,document:{scripts},location:{origin:'https://www.united.com',pathname:options.wrongDocument?'/en/us/myunited':'/en/us/fsr/choose-flights',href:'https://www.united.com/en/us/fsr/choose-flights'},exports:{},module:{exports:{}},URL,Request,Response,TextDecoder,structuredClone,
  setTimeout:(fn:()=>void,ms:number)=>{const id=setTimeout(fn,ms);timers.add(id);return id;},clearTimeout:(id:ReturnType<typeof setTimeout>)=>{clearTimeout(id);timers.delete(id);}});
 vm.runInContext(compiled.code,context);
 const invoke=(action:'install'|'read'|'snapshot',phase='outbound')=>vm.runInContext(`module.exports.unitedFlightObserver('united',${JSON.stringify(action)},${JSON.stringify(phase)})`,context);
 const cleanup=()=>{events.dispatchEvent(new Event('pagehide'));for(const timer of timers)clearTimeout(timer);};
 return {invoke,window,url,scripts,requests:()=>requests,release:()=>release(),cancelled:()=>cancelled,cleanup};
}
const wire=(events:unknown[],type='sse')=>type==='ndjson'?events.map(e=>JSON.stringify(e)).join('\n'):'event: message\n: comment\ndata: '+JSON.stringify(events[0])+'\n\ndata: '+JSON.stringify(events.slice(1,3))+'\n\ndata: '+JSON.stringify({items:events.slice(3)})+'\n\n';
async function observe(events:unknown[],options:Parameters<typeof environment>[1]={},raw?:string):Promise<UnitedObservation>{
 const text=raw??wire(events,options.wire==='application/x-ndjson'?'ndjson':'sse'),e=environment(text,options);try{
  e.invoke('install');const response=await (e.window.fetch as typeof fetch)(e.url,{method:'POST'});assert.equal(await response.text(),text,'Original response is returned unchanged and remains consumable');
  await new Promise(resolve=>setTimeout(resolve,50));const result=e.invoke('read');assert.equal(e.requests(),1);assert.equal(e.cancelled(),0,'Never cancel original stream');
  return JSON.parse(JSON.stringify(result));
 }finally{e.cleanup();}
}
const domRows=():UnitedComparisonRow[]=>[
 ['UA677','17:23','19:38',135,157],['UA1334','19:35','21:50',135,147],['UA5402','20:18','22:43',145,127],
].map(([flight,departure,arrival,minutes,base],i)=>({key:'row'+i,origin:'SEA',destination:'SFO',departureTime:String(departure),arrivalTime:String(arrival),arrivalDate:'2026-11-09',durationMinutes:Number(minutes),stops:0,cabins:['ECO-BASIC','ECONOMY-MERCH-EPLUS','MIN-BUSINESS-OR-FIRST'],segments:[{origin:'SEA',destination:'SFO',departureTime:String(departure),arrivalTime:String(arrival),durationMinutes:Number(minutes),flightNumber:String(flight),connectionMinutes:null,arrivalDayOffset:0,operatingAirline:null}],fares:['Economy Basic','Economy Standard','Economy Flexible','Economy Plus Standard','Economy Plus Flexible','First Standard','First Flexible'].map((product,j)=>({product:product as keyof typeof unitedProducts,amount:Number(base)+j*80,from:true}))}));
test('fragmented SSE/NDJSON and singleton/array/items envelopes preserve originals and project only finite flight fields',async()=>{
 for(const type of ['text/event-stream','application/x-ndjson']){
  const observation=await observe(unitedStreamEvents(),{wire:type});assert.equal(observation.responses[0]!.state,'complete');assert.equal(observation.responses[0]!.flights.length,3);assert.deepEqual(observation.responses[0]!.auxiliary,[...unitedAuxiliaryEvents]);assert.doesNotMatch(JSON.stringify(observation),/PRIVATE_SENTINEL|amountAllPax|cartId|hash/);
  const comparison=compareUnitedFlightObservation(observation,query,'outbound',domRows());assert.equal(comparison.state,'matched',JSON.stringify(comparison));assert.equal(comparison.comparedFares,21);assert.deepEqual(comparison.auxiliaryEvents,[...unitedAuxiliaryEvents]);assert.ok(validUnitedResponseComparisons([comparison]));
 }
});
test('price mismatch, unsupported decimals/currency, hidden fares and partial outbound coverage stay distinct',async()=>{
 const observed=await observe(unitedStreamEvents());
 const reordered=structuredClone(observed);reordered.responses[0]!.meta!.tripSummary=reordered.responses[0]!.meta!.tripSummary.map(v=>({departDate:v.departDate,destination:v.destination,origin:v.origin}));assert.equal(compareUnitedFlightObservation(reordered,query,'outbound',domRows()).state,'matched','Chrome result dictionary ordering is not metadata');
 for(const bad of [['PRIVATE'],['flags','flags'],null]){const malformed=structuredClone(observed);(malformed.responses[0] as any).auxiliary=bad;assert.equal(compareUnitedFlightObservation(malformed,query,'outbound',domRows()).state,'unobserved');}
 const partial=domRows();partial[1]!.fares=null;partial[2]!.fares=null;
 const a=compareUnitedFlightObservation(observed,query,'outbound',partial);assert.equal(a.state,'matched');assert.equal(a.comparedFares,7);assert.equal(a.skippedFareRows,2);
 for(const kind of ['amount','decimal','currency']){
  const changed=structuredClone(observed),price=changed.responses[0]!.flights[0]!.products[0]!.prices[0]!;
  if(kind==='currency')price.currency='CAD';else price.amount+=kind==='decimal'?.25:1;
  const c=compareUnitedFlightObservation(changed,query,'outbound',domRows());assert.equal(c.state,'mismatch');assert.equal(c.prices,false);assert.equal(c.rows,true);assert.equal(c.segments,true);assert.equal(c.families,true);
 }
 const hidden=structuredClone(observed);hidden.responses[0]!.flights[0]!.products[0]!.hidden=true;
 const fewer=domRows();fewer[0]!.fares!.shift();assert.equal(compareUnitedFlightObservation(hidden,query,'outbound',fewer).state,'matched');
 const duplicate=structuredClone(observed);duplicate.responses[0]!.flights.push(duplicate.responses[0]!.flights[0]!);assert.ok(compareUnitedFlightObservation(duplicate,query,'outbound',domRows()).reasons.includes('duplicate-flight'));
 const stale=structuredClone(observed);stale.responses[0]!.meta!.tripSummary[1]!.departDate='2026-11-12';assert.equal(compareUnitedFlightObservation(stale,query,'outbound',domRows()).metadata,false);
 const ambiguous=structuredClone(observed);ambiguous.requests=2;ambiguous.responses.push(ambiguous.responses[0]!);assert.equal(compareUnitedFlightObservation(ambiguous,query,'outbound',domRows()).state,'ambiguous');
});
test('bad HTTP, malformed, incomplete, overlarge and unknown events never become parity',async()=>{
 const events=unitedStreamEvents();
 for(const [options,raw,state] of [
  [{status:403},undefined,'http-error'],[{wire:'text/html'},undefined,'unsupported-wire'],[{},'data: {\n','malformed'],[{},'data: '+JSON.stringify(events[0])+'\n','complete'],[{},'data: '+JSON.stringify({type:'PRIVATE_SENTINEL'})+'\n','unknown-event'],[{},'x'.repeat(8*1024*1024+1),'oversize'],
 ] as const){
  const observation=await observe(events,options,raw);assert.equal(observation.responses[0]!.state,state);const c=compareUnitedFlightObservation(observation,query,'outbound',domRows());assert.notEqual(c.state,'matched');assert.ok(validUnitedResponseComparisons([c]));assert.doesNotMatch(JSON.stringify(c),/PRIVATE_SENTINEL|UA677|USD|SEA/);
 }
 const missingProgress=await observe(events.slice(0,-1));assert.equal(compareUnitedFlightObservation(missingProgress,query,'outbound',domRows()).state,'incomplete');
 const truncated=await observe(events,{},wire(events).slice(0,-12));assert.equal(truncated.responses[0]!.state,'malformed');
});
test('passive request scope, missing observations, pending snapshots and per-endpoint caps are finite',async()=>{
 const e=environment(wire(unitedStreamEvents()));try{
  e.invoke('install');await (e.window.fetch as typeof fetch)(e.url);assert.deepEqual(JSON.parse(JSON.stringify(e.invoke('read'))),{requests:0,responses:[]});
 }finally{e.cleanup();}
 const no=environment('',{wrongDocument:true});try{assert.equal(no.invoke('install'),null);assert.equal(no.invoke('read'),null);}finally{no.cleanup();}
 const pending=environment('',{never:true});try{
  pending.invoke('install');await (pending.window.fetch as typeof fetch)(pending.url,{method:'POST'});const c=pending.invoke('read') as UnitedObservation;assert.equal(c.responses[0]!.state,'incomplete');assert.equal(pending.cancelled(),0);
 }finally{pending.cleanup();}
 const capped=environment(wire(unitedStreamEvents()));try{
  capped.invoke('install');for(let i=0;i<3;i++)await (await (capped.window.fetch as typeof fetch)(capped.url,{method:'POST'})).text();
  await new Promise(resolve=>setTimeout(resolve,50));const c=capped.invoke('read');assert.equal(c.requests,3);assert.equal(c.responses.length,2);assert.equal(compareUnitedFlightObservation(c,query,'outbound',domRows()).state,'ambiguous');
 }finally{capped.cleanup();}
});
test('observation read is document pinned and nonfatal for timeout, rejection, replacement and another source',async()=>{
 for(const mode of ['timeout','rejection','replacement','success','delta']){
  let removed=0,observations=0;const controller=new AbortController();let resolveLate:(v:any)=>void=()=>{};
  const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},tabs:{create:async()=>({id:2}),update:async()=>({id:2}),get:async()=>({id:2,url:mode==='delta'?'https://www.delta.com/':'https://www.united.com/en/us/myunited'}),remove:async()=>{removed++;}},scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   if(o.func.name!=='unitedFlightObserver')return [{result:'ready' as T,documentId:'original'}];
   observations++;assert.deepEqual(o.target.documentIds,['original']);assert.equal(o.world,'MAIN');
   if(mode==='timeout')return new Promise(resolve=>{resolveLate=resolve;});if(mode==='rejection')throw Error('PRIVATE_SENTINEL');
   return [{result:{requests:0,responses:[]} as T,documentId:mode==='replacement'?'replacement':'original'}];
  }}};
  const tab=await AccountTab.open(api,mode==='delta'?'delta':'united',controller.signal);
  const result=await tab.readUnitedFlightObservation('outbound');assert.equal(removed,0);assert.equal(observations,mode==='delta'?0:1);
  if(mode==='success')assert.deepEqual(result,{requests:0,responses:[]});else assert.equal(result,null);
  resolveLate([{result:{requests:0,responses:[]},documentId:'replacement'}]);await new Promise(resolve=>setImmediate(resolve));assert.equal(removed,0);await tab.close();assert.equal(removed,1);
 }
});
test('diagnostics accept only finite comparison fields and never expose projected response values',async()=>{
 const c=compareUnitedFlightObservation(await observe(unitedStreamEvents()),query,'outbound',domRows());
 for(const invalid of [[{...c,auxiliaryEvents:['PRIVATE']}],[{...c,auxiliaryEvents:['flags','flags']}],[{...c,auxiliaryEvents:null}],[{...c,raw:'PRIVATE'}],[{...c,reasons:['PRIVATE']}],[{...c,wire:'PRIVATE'}],[{...c,events:4097}],[c,c]])assert.equal(validUnitedResponseComparisons(invalid),false);
 assert.ok(validUnitedSearchResult({status:'search-error',reason:'timed-out',responseComparison:[c]}));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'united-comparison-'));try{await withDiagnostics(async()=>{
  const file=startDiagnosticLog({source:'united',profile:'fixture'},dir)!;diagnosticUnitedResponseComparison([c]);diagnosticUnitedResponseComparison([{...c,raw:'PRIVATE_SENTINEL'}]);completeDiagnosticLog();
  const raw=fs.readFileSync(file,'utf8');assert.doesNotMatch(raw,/PRIVATE_SENTINEL|UA677|USD|SEA/);assert.deepEqual(JSON.parse(raw).unitedResponseComparison,[c]);
 });}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('comparison checks connected segments, layovers, overnight dates and explicit operators independently of price',async()=>{
 const observed=await observe(unitedStreamEvents()),dom=domRows(),flight=observed.responses[0]!.flights[0]!;
 const original=flight.segments[0]!;
 flight.segments=[{...original,destination:'PDX',arrival:'2026-11-09 18:23',minutes:60},{...original,origin:'PDX',departure:'2026-11-09 18:53',minutes:45,flightNumber:'UA678'}];
 dom[0]!.stops=1;dom[0]!.segments=[{...dom[0]!.segments[0]!,destination:'PDX',arrivalTime:'18:23',durationMinutes:60},{...dom[0]!.segments[0]!,origin:'PDX',departureTime:'18:53',durationMinutes:45,flightNumber:'UA678',connectionMinutes:30}];
 assert.equal(compareUnitedFlightObservation(observed,query,'outbound',dom).state,'matched');
 dom[0]!.segments[1]!.connectionMinutes=29;let c=compareUnitedFlightObservation(observed,query,'outbound',dom);assert.equal(c.segments,false);assert.equal(c.prices,true);dom[0]!.segments[1]!.connectionMinutes=30;
 flight.segments[0]!.operator='United Express';c=compareUnitedFlightObservation(observed,query,'outbound',dom);assert.ok(c.reasons.includes('operator'));dom[0]!.segments[0]!.operatingAirline='United Express';assert.equal(compareUnitedFlightObservation(observed,query,'outbound',dom).state,'matched');
 flight.segments=[{...original,departure:'2026-11-09 23:30',arrival:'2026-11-10 01:30',minutes:120}];flight.minutes=120;
 Object.assign(dom[0]!,{departureTime:'23:30',arrivalTime:'01:30',arrivalDate:'2026-11-10',durationMinutes:120,stops:0});
 dom[0]!.segments=[{origin:'SEA',destination:'SFO',departureTime:'23:30',arrivalTime:'01:30',durationMinutes:120,flightNumber:'UA677',connectionMinutes:null,arrivalDayOffset:1,operatingAirline:null}];
 assert.equal(compareUnitedFlightObservation(observed,query,'outbound',dom).state,'matched');
 dom[0]!.segments[0]!.arrivalDayOffset=0;assert.equal(compareUnitedFlightObservation(observed,query,'outbound',dom).segments,false);
});

test('fare schema diagnostics collect bounded known-field kinds without values or unknown keys',async()=>{
 const events=unitedStreamEvents(),flight=events.find(e=>e.type==='flightOption')!.flight as any;
 const product=flight.products[0];product.cabinGroupId=-1;product.isNestedHidden=null;
 product.prices[0].amount='PRIVATE_SENTINEL';product.prices[0].currency='PRIVATE_SENTINEL';
 product.prices[1].pricingType=null;product.nestedProducts={PRIVATE_SENTINEL:true};
 flight.products[1].nestedProducts=false;flight.products[1].PRIVATE_SENTINEL='PRIVATE_SENTINEL';
 const observed=await observe(events),r=observed.responses[0]!;
 assert.equal(r.state,'fares-invalid');assert.equal(r.flights.length,0);
 assert.deepEqual(r.schemaIssues,[
  {field:'flight.isNestedHidden',kind:'null'},{field:'flight.cabinGroupId',kind:'number'},
  {field:'flight.currency',kind:'string'},{field:'flight.amount',kind:'string'},
  {field:'flight.pricingType',kind:'null'},{field:'flight.nestedProducts',kind:'object'},
  {field:'flight.nestedProducts',kind:'boolean'},
 ]);
 const comparison=compareUnitedFlightObservation(observed,query,'outbound',domRows());
 assert.equal(comparison.state,'incomplete');assert.deepEqual(comparison.schemaIssues,r.schemaIssues);
 assert.ok(validUnitedResponseComparisons([comparison]));assert.doesNotMatch(JSON.stringify(observed),/PRIVATE_SENTINEL/);
 assert.doesNotMatch(JSON.stringify(comparison),/PRIVATE_SENTINEL|UA677|USD|SEA/);
 const families=unitedStreamEvents();families[1]!.farefamilies=[null,{name:null},{name:'ECO-BASIC'},{name:'ECO-BASIC'}];
 const fr=(await observe(families)).responses[0]!;
 assert.deepEqual(fr.schemaIssues,[{field:'farefamilies.item',kind:'null'},{field:'farefamilies.name',kind:'null'},{field:'farefamilies.duplicate',kind:'string'}]);
 for(const bad of [null,[{field:'PRIVATE_SENTINEL',kind:'string'}],[{field:'flight.amount',kind:'PRIVATE_SENTINEL'}],[{field:'flight.amount',kind:'number',value:'PRIVATE_SENTINEL'}],[r.schemaIssues[0],r.schemaIssues[0]],Array(65).fill({field:'flight.amount',kind:'number'})]){
  const changed=structuredClone(observed);(changed.responses[0] as any).schemaIssues=bad;
  assert.equal(compareUnitedFlightObservation(changed,query,'outbound',domRows()).state,'unobserved');
  assert.equal(validUnitedResponseComparisons([{...comparison,schemaIssues:bad}]),false);
 }
 const bounded=unitedStreamEvents(),bf=bounded.find(e=>e.type==='flightOption')!.flight as any;
 bf.products=Array.from({length:65},()=>({fareFamily:'ECO-BASIC',prices:[],nestedProducts:[]}));
 const br=(await observe(bounded)).responses[0]!;assert.equal(br.state,'fares-invalid');assert.deepEqual(br.schemaIssues,[{field:'flight.products',kind:'array'}]);
 const deep=unitedStreamEvents(),df=deep.find(e=>e.type==='flightOption')!.flight as any;
 let tail={fareFamily:'ECO-BASIC',prices:[],nestedProducts:[] as any[]};df.products=[tail];for(let i=0;i<9;i++){const next={fareFamily:'ECO-BASIC',prices:[],nestedProducts:[] as any[]};tail.nestedProducts=[next];tail=next;}
 assert.deepEqual((await observe(deep)).responses[0]!.schemaIssues,[{field:'flight.productDepth',kind:'array'}]);
});

test('observed numeric groups, optional nested lists and currency follow the first filtered cash component',async()=>{
 const events=unitedStreamEvents(),flight=events.find(e=>e.type==='flightOption')!.flight as any;
 const p=flight.products[0];p.cabinGroupId=7;delete p.nestedProducts[0].nestedProducts;p.nestedProducts[1].nestedProducts=null;
 delete p.prices[1].currency;p.prices[2].currency=null;
 const observed=await observe(events),r=observed.responses[0]!;
 assert.equal(r.state,'complete');assert.deepEqual(r.schemaIssues,[]);assert.equal(r.flights[0]!.products[0]!.group,true);
 assert.deepEqual(r.flights[0]!.products[0]!.nested.map(p=>p.nested),[[],[]]);
 assert.equal(compareUnitedFlightObservation(observed,query,'outbound',domRows()).state,'matched','Optional currency follows the first cash component');
 for(const currency of [null,'CAD']){
  const changed=structuredClone(observed);changed.responses[0]!.flights[0]!.products[0]!.prices[0]!.currency=currency;
  const c=compareUnitedFlightObservation(changed,query,'outbound',domRows());assert.equal(c.state,'mismatch');assert.equal(c.prices,false);assert.equal(c.rows,true);assert.equal(c.segments,true);assert.equal(c.families,true);assert.ok(c.reasons.includes('unsupported-price'));
 }
 const mixed=structuredClone(observed);mixed.responses[0]!.flights[0]!.products[0]!.prices[1]!.currency='CAD';assert.ok(compareUnitedFlightObservation(mixed,query,'outbound',domRows()).reasons.includes('unsupported-price'));
 p.cabinGroupId=0;assert.equal((await observe(events)).responses[0]!.flights[0]!.products[0]!.group,false);
 delete p.prices[0].currency;assert.equal((await observe(events)).responses[0]!.state,'complete','Missing currency is projected without guessing; the candidate then refuses it');
 const huge=unitedStreamEvents(),h=(huge.find(e=>e.type==='flightOption')!.flight as any).products[0];h.cabinGroupId=10000001;
 assert.deepEqual((await observe(huge)).responses[0]!.schemaIssues,[{field:'flight.cabinGroupId',kind:'number'}]);
 const untrusted=structuredClone(observed);(untrusted.responses[0]!.flights[0]!.products[0]!.prices[0] as any).currency='USDPRIVATE';assert.equal(compareUnitedFlightObservation(untrusted,query,'outbound',domRows()).state,'unobserved');
 const overflowing=wire(huge).replace('10000001','1e999');assert.deepEqual((await observe(huge,{},overflowing)).responses[0]!.schemaIssues,[{field:'flight.cabinGroupId',kind:'number'}]);
});

test('operator comparison uses the public displayed short label, not the full description',async()=>{
 const events=unitedStreamEvents(),flight=events.find(e=>e.type==='flightOption')!.flight as any;
 for(const short of [undefined,null,'']){
  flight.operatingCarrierShort=short;const observed=await observe(events);
  assert.equal(observed.responses[0]!.flights[0]!.segments[0]!.operator,null);
  assert.equal(compareUnitedFlightObservation(observed,query,'outbound',domRows()).state,'matched');
 }
 flight.operatingCarrierShort='United Express';let observed=await observe(events);const dom=domRows();dom[0]!.segments[0]!.operatingAirline='United Express';
 assert.equal(compareUnitedFlightObservation(observed,query,'outbound',dom).state,'matched');
 flight.operatingCarrierShort='Different operator';observed=await observe(events);assert.ok(compareUnitedFlightObservation(observed,query,'outbound',dom).reasons.includes('operator'));
 flight.operatingCarrierShort=17;assert.equal((await observe(events)).responses[0]!.state,'flight-invalid');
});

test('late unknown events are finitely classified and partial parity never asserts stream completion',async()=>{
 const {unitedUnhandledEvents}=await import('../src/united-flight-observer.js');
 for(const type of unitedUnhandledEvents.filter(t=>!['outside-registry','invalid-type'].includes(t))){
  const observation=await observe([...unitedStreamEvents(),{type,private:'PRIVATE_SENTINEL'}]);
  assert.equal(observation.responses[0]!.unhandledEvent,type);
  const c=compareUnitedFlightObservation(observation,query,'outbound',domRows());
  assert.equal(c.state,'incomplete');assert.deepEqual([c.rows,c.segments,c.families,c.prices],[true,true,true,true]);assert.deepEqual(c.unhandledEvents,[type]);assert.ok(validUnitedResponseComparisons([c]));assert.doesNotMatch(JSON.stringify(c),/PRIVATE_SENTINEL/);
 }
 for(const type of ['PRIVATE_SENTINEL',undefined,null,17]){
  const events=unitedStreamEvents(),observation=await observe([...events,{type,private:'PRIVATE_SENTINEL'}]);
  const expected=typeof type==='string'?'outside-registry':'invalid-type';assert.equal(observation.responses[0]!.unhandledEvent,expected);
  assert.doesNotMatch(JSON.stringify(observation),/PRIVATE_SENTINEL/);
 }
 const events=unitedStreamEvents();const full=await observe([...events,{type:'maxFlights'}]);
 const fewer=structuredClone(full);fewer.responses[0]!.flights.pop();const partial=compareUnitedFlightObservation(fewer,query,'outbound',domRows());assert.equal(partial.state,'incomplete');assert.equal(partial.rows,false);assert.equal(partial.prices,false);
 const empty=structuredClone(full);empty.responses[0]!.flights=[];assert.equal(compareUnitedFlightObservation(empty,query,'outbound',domRows()).rows,null);
 const missingFamily=structuredClone(full);missingFamily.responses[0]!.families=[];assert.equal(compareUnitedFlightObservation(missingFamily,query,'outbound',domRows()).families,false);
 const tampered=structuredClone(full);tampered.responses[0]!.state='complete';assert.equal(compareUnitedFlightObservation(tampered,query,'outbound',domRows()).state,'incomplete');
 const c=compareUnitedFlightObservation(full,query,'outbound',domRows());
 for(const value of [['PRIVATE_SENTINEL'],['maxFlights','maxFlights'],['maxFlights','showFlights','resetMeta'],null])assert.equal(validUnitedResponseComparisons([{...c,unhandledEvents:value}]),false);
 (full.responses[0] as any).unhandledEvent='PRIVATE_SENTINEL';assert.equal(compareUnitedFlightObservation(full,query,'outbound',domRows()).state,'unobserved');
});

const reviewedScripts=['https://www.united.com/main.13abc244ae654c5d84e3.js','https://www.united.com/runtime.a70473fcd79962e34b8d.js'];
test('the exact reviewed build ignores unknown events but keeps finite evidence and reaches full independent parity',async()=>{
 const events=[...unitedStreamEvents(),{type:'maxFlights',private:'PRIVATE_SENTINEL'},{type:'PRIVATE_SENTINEL',payload:'PRIVATE_SENTINEL'},{type:null},{type:'maxFlights'}];
 const observed=await observe(events,{scripts:reviewedScripts}),response=observed.responses[0]!;
 assert.equal(response.state,'complete');assert.equal(response.buildMatched,true);assert.equal(response.ignoredCount,4);
 assert.deepEqual(response.ignoredEvents,['maxFlights','outside-registry','invalid-type']);
 assert.doesNotMatch(JSON.stringify(observed),/PRIVATE_SENTINEL/);
 const compared=compareUnitedFlightObservation(observed,query,'outbound',domRows());
 assert.equal(compared.state,'matched');assert.equal(compared.candidateEligible,true);assert.equal(compared.eligibleRows,3);assert.equal(compared.ineligibleRows,0);
 assert.deepEqual(compared.candidateReasons,[]);assert.deepEqual(compared.ignoredEvents,response.ignoredEvents);assert.ok(validUnitedResponseComparisons([compared]));
 const wrong=domRows();wrong[0]!.fares![0]!.amount++;
 assert.equal(compareUnitedFlightObservation(observed,query,'outbound',wrong).candidateEligible,false,'Independent DOM price mismatch disqualifies candidate');
 for(const invalid of [{...compared,ignoredEvents:['PRIVATE_SENTINEL']},{...compared,ignoredCount:4097},{...compared,candidateReasons:['PRIVATE_SENTINEL']},{...compared,ineligibleRows:1},{...compared,buildMatched:false}])assert.equal(validUnitedResponseComparisons([invalid]),false);
});
test('missing, changed, foreign and query-suffixed builds cannot acquire candidate trust',async()=>{
 for(const scripts of [[],reviewedScripts.slice(0,1),[reviewedScripts[0]!.replace('13abc','13abd'),reviewedScripts[1]!],reviewedScripts.map(p=>p.replace('www.united.com','other.example')),reviewedScripts.map(p=>p+'?v=1')]){
  const observed=await observe([...unitedStreamEvents(),{type:'maxFlights'}],{scripts});
  assert.equal(observed.responses[0]!.state,'unknown-event');assert.equal(observed.responses[0]!.ignoredCount,0);
  const comparison=compareUnitedFlightObservation(observed,query,'outbound',domRows());assert.equal(comparison.candidateEligible,false);assert.ok(comparison.candidateReasons.includes('build'));
 }
 const e=environment(wire([...unitedStreamEvents(),{type:'maxFlights'}]),{scripts:reviewedScripts});try{
  e.invoke('install');await (await (e.window.fetch as typeof fetch)(e.url,{method:'POST'})).text();await new Promise(resolve=>setTimeout(resolve,50));
  e.scripts.pop();const observed=JSON.parse(JSON.stringify(e.invoke('read')));
  assert.equal(observed.responses[0].buildMatched,false);assert.equal(observed.responses[0].ignoredCount,1);
  const comparison=compareUnitedFlightObservation(observed,query,'outbound',domRows());assert.equal(comparison.state,'incomplete');assert.equal(comparison.candidateEligible,false);
 }finally{e.cleanup();}
});
test('pinned unknown handling never relaxes known errors, progress, EOF, metadata or row uniqueness',async()=>{
 for(const [extra,state] of [[{type:'error'},'provider-error'],[{type:'progress',category:'PRIVATE_SENTINEL',status:'Completed'},'progress-invalid'],[{type:'farefamilies',farefamilies:[]},'fares-invalid']] as const){
  const observed=await observe([...unitedStreamEvents(),{type:'maxFlights'},extra],{scripts:reviewedScripts});assert.equal(observed.responses[0]!.state,state);assert.equal(compareUnitedFlightObservation(observed,query,'outbound',domRows()).candidateEligible,false);
 }
 const incomplete=await observe([...unitedStreamEvents().slice(0,-1),{type:'maxFlights'}],{scripts:reviewedScripts});assert.equal(compareUnitedFlightObservation(incomplete,query,'outbound',domRows()).candidateEligible,false);
 const observed=await observe(unitedStreamEvents(),{scripts:reviewedScripts});
 const duplicate=structuredClone(observed);duplicate.responses.push(duplicate.responses[0]!);duplicate.requests=2;assert.equal(compareUnitedFlightObservation(duplicate,query,'outbound',domRows()).state,'ambiguous');
 const missing=structuredClone(observed);missing.responses[0]!.flights.pop();assert.equal(compareUnitedFlightObservation(missing,query,'outbound',domRows()).candidateEligible,false);
 assert.equal(compareUnitedFlightObservation(observed,{...query,returnDate:'2026-11-12'},'outbound',domRows()).candidateEligible,false);
});
test('raw stop information and unsupported payment features survive projection as finite ineligibility',async()=>{
 for(const value of [undefined,null,[]]){
  const events=unitedStreamEvents();(events.find(e=>e.type==='flightOption')!.flight as any).stopInfos=value;
  assert.equal(compareUnitedFlightObservation(await observe(events,{scripts:reviewedScripts}),query,'outbound',domRows()).candidateEligible,true);
 }
 for(const [mutate,reason] of [
  [(f:any)=>{f.stopInfos=[{private:'PRIVATE_SENTINEL'}];},'stop-info'],
  [(f:any)=>{f.stopInfos='PRIVATE_SENTINEL';},'stop-info'],
  [(f:any)=>{f.products[0].moneyAndMilesOptionId='PRIVATE_SENTINEL';},'money-and-miles'],
  [(f:any)=>{f.products[0].context={private:'PRIVATE_SENTINEL'};},'product-context'],
  [(f:any)=>{f.products[0].prices.push({pricingType:'Miles',currency:'USD',amount:10});},'price-component'],
  [(f:any)=>{f.products[0].prices=[];},'unavailable'],
  [(f:any)=>{f.products[0].prices[0].currency='CAD';},'currency'],
  [(f:any)=>{f.products[0].prices[0].amount=.25;},'amount'],
  [(f:any)=>{f.products[0].fareFamily='UNKNOWN';},'unknown-product'],
  [(f:any)=>{f.products[0].nestedProducts[0].fareFamily='MIN-BUSINESS-OR-FIRST';},'product-group'],
 ] as const){
  const events=unitedStreamEvents();mutate(events.find(e=>e.type==='flightOption')!.flight);
  const observed=await observe(events,{scripts:reviewedScripts});assert.doesNotMatch(JSON.stringify(observed),/PRIVATE_SENTINEL/);
  const compared=compareUnitedFlightObservation(observed,query,'outbound',domRows());assert.equal(compared.candidateEligible,false,reason);assert.equal(compared.ineligibleRows,1,reason);assert.ok(compared.candidateReasons.includes(reason),JSON.stringify(compared));assert.ok(validUnitedResponseComparisons([compared]));
 }
});

 test('candidate parity requires all fares needed for the requested output, never a vacuous price match',async()=>{
 const observed=await observe(unitedStreamEvents(),{scripts:reviewedScripts});
 const partial=domRows();partial[1]!.fares=null;partial[2]!.fares=null;
 const fullScope=compareUnitedFlightObservation(observed,query,'outbound',partial);assert.equal(fullScope.candidateEligible,false);assert.ok(fullScope.candidateReasons.includes('fare-coverage'));
 const selected={...query,outboundFlight:'UA677',outboundFare:'Economy Basic' as const};
 assert.equal(compareUnitedFlightObservation(observed,selected,'outbound',partial).candidateEligible,true);
 assert.equal(compareUnitedFlightObservation(observed,{...selected,outboundFlight:'UA999'},'outbound',partial).candidateEligible,false);
 partial[0]!.fares=null;const empty=compareUnitedFlightObservation(observed,selected,'outbound',partial);assert.equal(empty.prices,true,'Partial metric is not a coverage claim');assert.equal(empty.candidateEligible,false);assert.ok(empty.candidateReasons.includes('fare-coverage'));assert.ok(validUnitedResponseComparisons([empty]));
 });

const pinnedScripts=['https://www.united.com/main.13abc244ae654c5d84e3.js','https://www.united.com/runtime.a70473fcd79962e34b8d.js'];
const keyedRows=()=>domRows().map(({segments,fares,...r})=>({...r,key:JSON.stringify([r.origin,r.destination,r.departureTime,r.arrivalTime,r.arrivalDate,r.durationMinutes,r.stops,'Flight Number UA '+segments[0]!.flightNumber.slice(2)+'. Aircraft Observed aircraft',[...r.cabins].sort()])}));
test('snapshot is an isolated copy and keeps a pending stream usable for later final read',async()=>{
 const e=environment(wire(unitedStreamEvents()),{hold:true,scripts:pinnedScripts});try{
  e.invoke('install');const original=await (e.window.fetch as typeof fetch)(e.url,{method:'POST'});
  await new Promise(resolve=>setImmediate(resolve));
  const first=e.invoke('snapshot') as UnitedObservation;assert.equal(first.responses[0]!.state,'pending');
  first.responses[0]!.state='provider-error';first.responses.length=0;
  assert.equal(e.invoke('snapshot').responses[0].state,'pending');assert.equal(e.cancelled(),0);
  e.release();assert.equal(await original.text(),wire(unitedStreamEvents()));await new Promise(resolve=>setTimeout(resolve,50));
  const complete=e.invoke('snapshot');assert.equal(complete.responses[0].state,'complete');
  assert.ok(matchUnitedResponse(complete,query,'outbound',keyedRows()));
  assert.equal(JSON.stringify(e.invoke('read')),JSON.stringify(complete));assert.equal(e.requests(),1);assert.equal(e.cancelled(),0);
 }finally{e.release();e.cleanup();}
});
test('response candidate needs exact complete DOM row keys and cabins for every flight',async()=>{
 const observation=await observe(unitedStreamEvents(),{scripts:pinnedScripts});const rows=keyedRows();
 const expected=rows.map((r,i)=>({...r,segments:domRows()[i]!.segments,fares:domRows()[i]!.fares}));
 assert.deepEqual(matchUnitedResponse(observation,query,'outbound',rows),expected);
 assert.deepEqual(matchUnitedResponse(observation,query,'outbound',[...rows].reverse()),[...expected].reverse());
 for(const mutate of [
  ...[null,[],['UNKNOWN'],['ECO-BASIC','ECO-BASIC'],['ECONOMY','ECO-BASIC'],['MIN-BUSINESS-OR-FIRST-UNRESTRICTED'],['MIN-BUSINESS-OR-FIRST','ECO-BASIC']].map(raw=>(o:any,r:any[])=>{const key=JSON.parse(r[0].key);if(raw===null)key.pop();else key[8]=raw;r[0].key=JSON.stringify(key);}),
  // Internally matching response/DOM data still must match the requested airport.
  (o:any,r:any[])=>{o.responses[0].flights[0].segments[0].origin='PDX';r[0].origin='PDX';const key=JSON.parse(r[0].key);key[0]='PDX';r[0].key=JSON.stringify(key);},
  (o:any,r:any[])=>{r[0].key='API_SELECTION_TOKEN';},
  (o:any,r:any[])=>{r[0].departureTime='17:24';},
  (o:any,r:any[])=>{r[0].key=r[0].key.replace('UA 677','UA 999');},
  (o:any,r:any[])=>{r[0].key=r[0].key.replace('Flight Number','Flight');},
  (o:any,r:any[])=>{r[0].cabins.pop();},
  (o:any,r:any[])=>{r[0].stops=1;},
  (o:any,r:any[])=>{r[1].stops=2;const key=JSON.parse(r[1].key);key[6]=2;key[7]='';key.push([['ORD',85],['DEN',57]]);r[1].key=JSON.stringify(key);},
  (o:any,r:any[])=>{r[1]=r[0];},
  (o:any,r:any[])=>{r.pop();},
  (o:any)=>{o.responses[0].buildMatched=false;},
  (o:any)=>{o.responses[0].state='pending';},
  (o:any)=>{o.responses[0].completed.pop();},
  (o:any)=>{o.responses[0].meta.departDate='2026-11-10';},
  (o:any)=>{o.responses[0].flights[0].ineligible=['stop-info'];},
  (o:any)=>{o.responses[0].flights[0].products[0].prices[0].currency='CAD';},
  (o:any)=>{o.responses.push(structuredClone(o.responses[0]));o.requests=2;},
 ]){const o=structuredClone(observation),r=structuredClone(rows);mutate(o,r);assert.equal(matchUnitedResponse(o,query,'outbound',r),null);}
});
test('snapshot timeout uses the remaining budget, does not close the tab, and rejects a replaced document',async()=>{
 for(const mode of ['timeout','replacement','rejection'] as const){
  let removed=0;let late:(v:any)=>void=()=>{};
  const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},tabs:{create:async()=>({id:2}),update:async()=>({id:2}),get:async()=>({id:2,url:'https://www.united.com/en/us/myunited'}),remove:async()=>{removed++;}},scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   if(o.func.name!=='unitedFlightObserver')return [{result:'ready' as T,documentId:'original'}];
   assert.deepEqual(o.target.documentIds,['original']);assert.deepEqual(o.args,['united','snapshot','outbound']);
   if(mode==='timeout')return new Promise(resolve=>{late=resolve;});if(mode==='rejection')throw Error('PRIVATE_SENTINEL');
   return [{result:{requests:0,responses:[]} as T,documentId:'replacement'}];
  }}};
  const tab=await AccountTab.open(api,'united',new AbortController().signal),start=performance.now();
  assert.equal(await tab.snapshotUnitedFlightObservation('outbound',30),null);assert.ok(performance.now()-start<500);assert.equal(removed,0);
  late([{result:{requests:0,responses:[]},documentId:'original'}]);await new Promise(resolve=>setImmediate(resolve));assert.equal(removed,0);await tab.close();assert.equal(removed,1);
 }
});

test('an eligible response cannot hide an unfinished sibling, including after destructive finalization',async()=>{
 const observation=await observe(unitedStreamEvents(),{scripts:pinnedScripts});
 for(const state of ['pending','incomplete','http-error'] as const){
  const changed=structuredClone(observation);changed.requests=2;
  changed.responses.push({...structuredClone(changed.responses[0]!),state,meta:null,flights:[],families:[],completed:[]});
  // The old selector can identify the matching response; fast use must additionally
  // prove that no sibling can later replace its fares. A finalized incomplete
  // sibling is still a refusal, not a newly acceptable observation.
  assert.equal(compareUnitedFlightObservation(changed,query,'outbound',domRows()).state,'matched');
  assert.equal(matchUnitedResponse(changed,query,'outbound',keyedRows()),null);
 }
 const completed=structuredClone(observation);completed.requests=2;
 const other=structuredClone(completed.responses[0]!);other.meta!.departDate='2026-11-10';completed.responses.push(other);
 assert.ok(matchUnitedResponse(completed,query,'outbound',keyedRows()),'Known completed nonmatching response does not create an unfinished-response race');
});
