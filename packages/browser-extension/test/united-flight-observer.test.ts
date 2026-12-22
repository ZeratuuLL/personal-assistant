import {matchUnitedResponse} from '../src/united-flight-candidate.js';
import {unitedAuxiliaryEvents} from '../src/united-flight-observer.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {unitedStreamEvents} from './united-stream-fixture.js';
import {compareUnitedFlightObservation,validUnitedResponseComparisons,type UnitedComparisonRow} from '../src/united-flight-comparison.js';
import {unitedProducts} from '../src/united-search-protocol.js';
import type {UnitedObservation} from '../src/united-flight-observer.js';
const compiled=await transform(fs.readFileSync(new URL('../src/united-flight-observer.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
function environment(body:string,options:{wire?:string;scripts?:string[]}={}){
 const events=new EventTarget(),timers=new Set<ReturnType<typeof setTimeout>>(),url='https://www.united.com/api/flight/FetchSSENestedFlights';
 const original=async()=>{const bytes=new TextEncoder().encode(body);let index=0;
  const stream=new ReadableStream<Uint8Array>({pull(controller){if(index>=bytes.length){controller.close();return;}controller.enqueue(bytes.slice(index,index+=137));}});
  const response=new Response(stream,{headers:{'content-type':options.wire??'text/event-stream'}});Object.defineProperty(response,'url',{value:url});return response;
 };
 const window={fetch:original,addEventListener:events.addEventListener.bind(events)};
 const context=vm.createContext({window,document:{scripts:(options.scripts??[]).map(src=>({src}))},location:{origin:'https://www.united.com',pathname:'/en/us/fsr/choose-flights',href:'https://www.united.com/en/us/fsr/choose-flights'},exports:{},module:{exports:{}},URL,Request,Response,TextDecoder,structuredClone,
  setTimeout:(fn:()=>void,ms:number)=>{const id=setTimeout(fn,ms);timers.add(id);return id;},clearTimeout:(id:ReturnType<typeof setTimeout>)=>{clearTimeout(id);timers.delete(id);}});
 vm.runInContext(compiled.code,context);
 const invoke=(action:'install'|'read')=>vm.runInContext(`module.exports.unitedFlightObserver('united',${JSON.stringify(action)},'outbound')`,context);
 const cleanup=()=>{events.dispatchEvent(new Event('pagehide'));for(const timer of timers)clearTimeout(timer);};
 return {invoke,window,url,cleanup};
}
const wire=(events:unknown[],type='sse')=>type==='ndjson'?events.map(e=>JSON.stringify(e)).join('\n'):'event: message\n: comment\ndata: '+JSON.stringify(events[0])+'\n\ndata: '+JSON.stringify(events.slice(1,3))+'\n\ndata: '+JSON.stringify({items:events.slice(3)})+'\n\n';
async function observe(events:unknown[],options:Parameters<typeof environment>[1]={}):Promise<UnitedObservation>{
 const text=wire(events,options.wire==='application/x-ndjson'?'ndjson':'sse'),e=environment(text,options);try{
  e.invoke('install');const response=await (e.window.fetch as typeof fetch)(e.url,{method:'POST'});assert.equal(await response.text(),text,'Original response is returned unchanged and remains consumable');
  await new Promise(resolve=>setTimeout(resolve,50));return JSON.parse(JSON.stringify(e.invoke('read')));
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

const reviewedScripts=['https://www.united.com/main.13abc244ae654c5d84e3.js','https://www.united.com/runtime.a70473fcd79962e34b8d.js'];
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

const keyedRows=()=>domRows().map(({segments,fares,...r})=>({...r,key:JSON.stringify([r.origin,r.destination,r.departureTime,r.arrivalTime,r.arrivalDate,r.durationMinutes,r.stops,'Flight Number UA '+segments[0]!.flightNumber.slice(2)+'. Aircraft Observed aircraft',[...r.cabins].sort()])}));
test('response candidate needs exact complete DOM row keys and cabins for every flight',async()=>{
 const observation=await observe(unitedStreamEvents(),{scripts:reviewedScripts});const rows=keyedRows();
 const expected=rows.map((r,i)=>({...r,segments:domRows()[i]!.segments,fares:domRows()[i]!.fares}));
 assert.deepEqual(matchUnitedResponse(observation,query,'outbound',rows),expected);
 assert.deepEqual(matchUnitedResponse(observation,query,'outbound',[...rows].reverse()),[...expected].reverse());
 for(const mutate of [
  ...[null,[],['UNKNOWN']].map(raw=>(o:any,r:any[])=>{const key=JSON.parse(r[0].key);if(raw===null)key.pop();else key[8]=raw;r[0].key=JSON.stringify(key);}),
  // Internally matching response/DOM data still must match the requested airport.
  (o:any,r:any[])=>{o.responses[0].flights[0].segments[0].origin='PDX';r[0].origin='PDX';const key=JSON.parse(r[0].key);key[0]='PDX';r[0].key=JSON.stringify(key);},
  (o:any,r:any[])=>{r[0].departureTime='17:24';},
  (o:any,r:any[])=>{r[0].key=r[0].key.replace('UA 677','UA 999');},
  (o:any,r:any[])=>{r[0].cabins.pop();},
  (o:any,r:any[])=>{r[0].stops=1;},
  (o:any,r:any[])=>{r[1].stops=2;const key=JSON.parse(r[1].key);key[6]=2;key[7]='';key.push([['ORD',85],['DEN',57]]);r[1].key=JSON.stringify(key);},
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
