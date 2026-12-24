// r33: fares below business/first, ranked by each flight's standard main fare.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {applyFilters,productFilter} from '../src/filters.js';
import {renderResults} from '../src/render.js';
import {SearchCache,cacheKey} from '../src/cache.js';
import {captureScope} from '../src/capture-scope.js';
import {parseAlaskaResponse,parseAlaskaReturns} from '../src/providers/alaska-response.js';
import {normalizeDeltaDomCapture} from '../src/providers/delta-normalize.js';
import {normalizeUnitedCapture} from '../src/providers/united-normalize.js';
import {unitedFirstExcluded} from '../src/page-policy/united-fares.js';
import {toRequest,unsupported} from '../src/providers/expedia-map.js';
import type {Fare,FlightOption,SearchResult} from '../src/types.js';
import type {DeltaDomOption} from '../src/providers/delta/dom-protocol.js';
// Scratch stays in the checkout's ignored .dev folder, never the system temp folder.
const scratchRoot=path.resolve(import.meta.dirname,'../../../.dev/flight-cache-tests');fs.mkdirSync(scratchRoot,{recursive:true});

const atMostMain=productFilter('<=Main');
const warning="Ordered by each flight's standard fare; lower Basic or Saver fares are listed with it.";
const fare=(product:string,tier:'Saver'|'Main'|'First',cash:number,extra:Partial<Fare>={}):Fare=>({product,tier,available:true,cash,currency:'USD',priceBasis:'per-person',priceScope:'one-way',...extra});
const flight=(number:string,time:string,fares:Fare[]):FlightOption=>({
 segments:[{marketingAirline:'Delta',operatingCarrier:'DL',flightNumber:number,origin:'SEA',destination:'SFO',departure:`2099-09-06T${time}:00-07:00`,arrival:'2099-09-06T23:59:00-07:00'}],
 duration:'2h',durationMinutes:120,stops:0,fares});
const result=(outbound:FlightOption[],points=false):SearchResult=>({query:{provider:'delta',profile:'one',origin:'SEA',destination:'SFO',depart:'2099-09-06',adults:1,children:0,points},outbound,searchedAt:'2099-01-01T00:00:00Z',warnings:[],coverage:'complete'});
const numbers=(r:SearchResult)=>r.outbound.map(o=>o.segments[0]!.flightNumber);
const standard={standard:true} as const;

test('a cheap Basic fare does not move a flight ahead of a cheaper standard fare or out of the first ten',()=>{
 // Ten flights with standard fares 200..290, and one whose Basic is 50 but whose standard is 400.
 const regular=Array.from({length:10},(_,i)=>flight('DL'+(100+i),'08:'+String(10+i),[fare('Main Basic','Saver',150+i*10),fare('Main Classic','Main',200+i*10,standard)]));
 const cheapBasic=flight('DL999','07:00',[fare('Main Basic','Saver',50),fare('Main Classic','Main',400,standard),fare('First Classic','First',900)]);
 const filtered=applyFilters(result([cheapBasic,...regular]),{product:atMostMain,limit:10});
 assert.deepEqual(numbers(filtered).slice(0,10),regular.map(o=>o.segments[0]!.flightNumber));
 assert.equal(numbers(filtered)[10],'DL999');
 // Every eligible fare stays listed with its flight; First is dropped.
 assert.deepEqual(filtered.outbound[10]!.fares.map(f=>f.product),['Main Basic','Main Classic']);
 assert.ok(filtered.warnings.includes(warning));
 // Other cabin filters keep ordering by the cheapest fare and add no warning.
 const exact=applyFilters(result([cheapBasic,...regular]),{product:productFilter('>=Saver')});
 assert.equal(numbers(exact)[0],'DL999');assert.ok(!exact.warnings.includes(warning));
 // Departure order is unchanged under <=Main.
 assert.equal(numbers(applyFilters(result([cheapBasic,...regular]),{product:atMostMain,sort:'departure'}))[0],'DL999');
});

test('flights without a standard fare follow, by departure, whatever their Basic price',()=>{
 const late=flight('DL3','12:00',[fare('Main Basic','Saver',60)]);
 const early=flight('DL2','09:00',[fare('Comfort Classic','Main',500)]);
 const withStandard=flight('DL1','18:00',[fare('Main Classic','Main',700,standard)]);
 assert.deepEqual(numbers(applyFilters(result([late,early,withStandard]),{product:atMostMain})),['DL1','DL2','DL3']);
});

test('Alaska points rank by the standard fare points',()=>{
 const points=(n:number,extra:Partial<Fare>={}):Partial<Fare>=>({cash:5.6,points:n,...extra});
 const a=flight('AS1','08:00',[fare('Saver','Saver',0,points(5000)),fare('Main','Main',0,points(20000,standard))]);
 const b=flight('AS2','09:00',[fare('Saver','Saver',0,points(9000)),fare('Main','Main',0,points(12500,standard))]);
 const r={...result([a,b],true),query:{...result([],true).query,provider:'alaska' as const}};
 assert.deepEqual(numbers(applyFilters(r,{product:atMostMain})),['AS2','AS1']);
});

test('Alaska Premium and Refundable Premium are Main, and only Main is marked standard',()=>{
 const fixture=(name:string)=>fs.readFileSync(new URL('./fixtures/'+name,import.meta.url),'utf8');
 const query={provider:'alaska' as const,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false};
 const chosen={...query,outboundFlight:'AS725',outboundFare:'Main'};
 const selected=parseAlaskaResponse(fixture('alaska-roundtrip.ndjson'),chosen,'2026-09-05T19:00:00Z').outbound[0]!;
 const returns=parseAlaskaReturns(fixture('alaska-return-results.json'),chosen,selected,'2026-09-05T19:00:00Z');
 const fares=returns.outbound.flatMap(o=>o.fares);
 for(const product of ['Premium','Refundable Premium']){const found=fares.filter(f=>f.product===product&&f.indicators?.includes('Mixed cabin')!==true);assert.ok(found.length,product);for(const f of found)assert.equal(f.tier,'Main',product);}
 assert.ok(fares.filter(f=>f.standard).length>0);
 assert.ok(fares.filter(f=>f.standard).every(f=>f.product==='Main'&&f.tier==='Main'));
 const kept=applyFilters(returns,{product:atMostMain}).outbound.flatMap(o=>o.fares.map(f=>f.product));
 assert.ok(kept.includes('Premium')&&!kept.some(p=>p.includes('First')));
});

test('Delta Main Classic and United Economy Standard carry the standard mark',()=>{
 const segment={origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',departureDate:'2026-11-09',arrivalDate:'2026-11-09',durationMinutes:143,connectionMinutes:null,flightNumber:'DL1412',operatingAirline:null};
 const row:DeltaDomOption={key:'k',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL1412'],cabins:['BMAIN'],segments:[segment],
  fares:[{product:'Main Basic',available:true,amount:173,from:false},{product:'Main Classic',available:true,amount:273,from:false},{product:'First Classic',available:true,amount:673,from:false}]};
 const delta=normalizeDeltaDomCapture({phase:'outbound',options:[row],selectedOutbound:null},{provider:'delta',profile:'p',origin:'SEA',destination:'SFO',depart:'2026-11-09',adults:1,children:0,points:false});
 assert.deepEqual(delta.outbound[0]!.fares.map(f=>[f.product,f.standard===true]),[['Main Basic',false],['Main Classic',true],['First Classic',false]]);
 const ordered=applyFilters(delta,{product:atMostMain});
 assert.deepEqual(ordered.outbound[0]!.fares.map(f=>f.product),['Main Basic','Main Classic']);
 const text=renderResults(ordered);
 assert.match(text,/Main Classic \(Standard main\): \$273\.00/);assert.match(text,/Main Basic: \$173\.00/);
 assert.ok(text.includes('Note: '+warning));
 const united=normalizeUnitedCapture({phase:'outbound',selectedOutbound:null,options:[{key:'u',origin:'SEA',destination:'SFO',departureTime:'08:00',arrivalTime:'10:10',arrivalDate:'2099-11-09',durationMinutes:130,stops:0,cabins:['ECO-BASIC'],
  segments:[{origin:'SEA',destination:'SFO',departureTime:'08:00',arrivalTime:'10:10',arrivalDayOffset:0,durationMinutes:130,connectionMinutes:null,flightNumber:'UA1189',operatingAirline:null}],
  fares:[{product:'Economy Basic',amount:150,from:false},{product:'Economy Standard',amount:210,from:false},{product:'Economy Flexible',amount:400,from:false}]}]},
  {provider:'united',profile:'p',origin:'SEA',destination:'SFO',depart:'2099-11-09',adults:1,children:0,points:false});
 assert.deepEqual(united.outbound[0]!.fares.filter(f=>f.standard).map(f=>f.product),['Economy Standard']);
});

test('United excludes First for <=Main in both steps, unless the selected outbound fare is First',()=>{
 const scope=captureScope({product:atMostMain});
 assert.deepEqual(scope?.tiers,['Saver','Main']);
 assert.equal(unitedFirstExcluded(scope,{outboundFare:null}),true);
 assert.equal(unitedFirstExcluded(scope,{outboundFare:'Economy Standard'}),true);
 assert.equal(unitedFirstExcluded(scope,{outboundFare:'Economy Basic'}),true);
 assert.equal(unitedFirstExcluded({tiers:['Main']},{outboundFare:'Economy Standard'}),true);
 assert.equal(unitedFirstExcluded(scope,{outboundFare:'First Standard'}),false);
 assert.equal(unitedFirstExcluded(undefined,{outboundFare:null}),false);
 assert.equal(unitedFirstExcluded(captureScope({product:productFilter('>=Main')}),{outboundFare:null}),false);
});

test('an old-version capture is not reused, and a Main-only capture does not answer <=Main',()=>{
 const dir=fs.mkdtempSync(path.join(scratchRoot,'flight-cache-r33-'));
 try{
  const r=result([flight('DL1','08:00',[fare('Main Classic','Main',200,standard)])]);const q=r.query;
  const cache=new SearchCache(dir,()=>Date.parse(r.searchedAt),()=>'synthetic-account');
  cache.write({...r,captureFilters:captureScope({product:productFilter('=Main')})});
  assert.equal(cache.read(q,{product:atMostMain}),undefined);
  assert.ok(cache.read(q,{product:productFilter('=Main')}));
  // An older entry written under today's name is ignored.
  for(const name of fs.readdirSync(dir)){const file=path.join(dir,name),e=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(e.version,7);fs.writeFileSync(file,JSON.stringify({...e,version:5}));}
  assert.equal(cache.read(q,{product:productFilter('=Main')}),undefined);
  assert.ok(fs.readdirSync(dir).every(n=>n.startsWith(cacheKey(q))));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('Expedia keeps cabin main and refuses <=Main',()=>{
 const query={profile:'p',origin:'SEA',destination:'SFO',depart:'2099-11-09',adults:1,children:0,points:false};
 const main=toRequest(query,{product:productFilter('=Main')});
 assert.equal(main.cabin_class,'ECONOMY');assert.equal(main.filters?.exclude_basic_economy,true);
 assert.equal(unsupported(query,{product:atMostMain}),'cabin');
});
