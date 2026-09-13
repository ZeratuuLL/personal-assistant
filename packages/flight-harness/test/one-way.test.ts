import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {unitedQuery,normalizeUnitedCapture} from '../src/providers/united-normalize.js';
import {deltaDomQuery,normalizeDeltaDomCapture} from '../src/providers/delta-normalize.js';
import {validUnitedQuery,unitedSearchUrl} from '../../browser-extension/src/united-search-protocol.js';
import {validDeltaDomQuery} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {deltaSearchUrl,deltaCaptureMatches,validDeltaCapture,type DeltaOffersCapture} from '../../browser-extension/src/delta-search-protocol.js';
import {deltaCurrencyRows} from '../../browser-extension/src/delta-currency-proof.js';
import {parseArgs} from '../src/args.js';
import {createSearchService} from '../src/core.js';
import {ProfileStore} from '../src/profile.js';
import {SearchCache} from '../src/cache.js';
import {timeWindow} from '../src/filters.js';
const base={profile:'fixture',origin:'SEA',destination:'MCO',depart:'2026-11-02',adults:1,children:0,points:false};
const row={key:'one-way-overnight',origin:'SEA',destination:'MCO',departureTime:'23:20',arrivalTime:'07:45',arrivalDate:'2026-11-03',durationMinutes:325,stops:0};
const segment={origin:'SEA',destination:'MCO',departureTime:'23:20',arrivalTime:'07:45',durationMinutes:325,connectionMinutes:null,operatingAirline:null};
test('one-way criteria use a real native trip type and cannot carry return selections',()=>{
 for(const [provider,toQuery,valid] of [['delta',deltaDomQuery,validDeltaDomQuery],['united',unitedQuery,validUnitedQuery]] as const){
  const q=toQuery({...base,provider});assert.equal(q.returnDate,null);assert.ok(valid(q));
  assert.equal(valid({...q,returnDate:undefined}),false);assert.equal(valid({...q,returnDate:''}),false);
  assert.throws(()=>toQuery({...base,provider,outboundFlight:provider==='delta'?'DL328':'UA499',outboundFare:provider==='delta'?'Main Classic':'Economy Standard'}),{code:'INVALID_INPUT'});
 }
 const delta=new URL(deltaSearchUrl({origin:base.origin,destination:base.destination,depart:base.depart,adults:1,returnDate:null}));assert.equal(delta.searchParams.get('tripType'),'ONE_WAY');assert.equal(delta.searchParams.has('returnDate'),false);
 const united=new URL(unitedSearchUrl(unitedQuery({...base,provider:'united'})));assert.equal(united.searchParams.get('tt'),'1');assert.equal(united.searchParams.has('r'),false);assert.equal(united.searchParams.get('tqp'),'R');assert.equal(united.searchParams.get('sc'),'7');
});
test('one-way normalization preserves arrival date, exact product and ticket scope; rejects RT fares',()=>{
 const delta={phase:'outbound' as const,selectedOutbound:null,options:[{...row,flightNumbers:['DL448'],cabins:['BMAIN' as const],segments:[{...segment,departureDate:'2026-11-02',arrivalDate:'2026-11-03',flightNumber:'DL448'}],fares:[{product:'Main Classic' as const,available:true,amount:289,from:false}]}]};
 const united={phase:'outbound' as const,selectedOutbound:null,options:[{...row,cabins:['ECO-BASIC' as const],segments:[{...segment,arrivalDayOffset:1,flightNumber:'UA448'}],fares:[{product:'Economy Standard' as const,amount:289,from:false}]}]};
 for(const result of [normalizeDeltaDomCapture(delta,{...base,provider:'delta'}),normalizeUnitedCapture(united,{...base,provider:'united'})]){
  assert.equal(result.coverage,'complete');assert.equal(result.outbound[0]!.segments[0]!.arrival,'2026-11-03T07:45:00');assert.equal(result.outbound[0]!.returnSegments,undefined);
  assert.equal(result.outbound[0]!.fares[0]!.priceScope,'one-way');assert.equal(result.outbound[0]!.fares[0]!.priceKind,'itinerary');assert.equal(result.outbound[0]!.fares[0]!.currency,'USD');
  assert.doesNotMatch(result.warnings.join(' '),/round-trip|compatible return|Select outbound|return experience/i);
 }
 delta.options[0]!.fares[0]!.from=true;united.options[0]!.fares[0]!.from=true;
 assert.throws(()=>normalizeDeltaDomCapture(delta,{...base,provider:'delta'}),{code:'UNEXPECTED_RESPONSE'});
 assert.throws(()=>normalizeUnitedCapture(united,{...base,provider:'united'}),{code:'UNEXPECTED_RESPONSE'});
});
test('one-way rejects return filters and flags before profile or auth work in both interfaces',async()=>{
 const store=new class extends ProfileStore{override require():string{throw Error('Profile must not be touched');}}('/tmp/one-way-no-profile');
 for(const provider of ['alaska','delta','united'] as const){
  for(const filter of ['--return-departure','--return-arrival'])assert.throws(()=>parseArgs(['search','--source',provider,'--profile','fixture','--origin','SEA','--destination','MCO','--depart','2026-11-02',filter,'16:00-18:00']),{code:'INVALID_INPUT'});
  await assert.rejects(createSearchService(store)({...base,provider},{filters:{returnDeparture:timeWindow('16:00-18:00')}}),{code:'INVALID_INPUT'});
 }
});
test('one-way and round-trip caches cannot serve each other, including narrowed captures',()=>{
 for(const provider of ['alaska','delta','united'] as const){const root=fs.mkdtempSync(path.join(os.tmpdir(),'one-way-cache-'));try{
  const cache=new SearchCache(root,Date.now,()=> 'same-account'),q={...base,provider},r={...q,returnDate:'2026-11-10'};
  cache.write({query:q,outbound:[],coverage:'complete',warnings:[],searchedAt:new Date().toISOString(),captureFilters:{outboundDeparture:[[960,1080]]}});
  assert.ok(cache.read(q,{outboundDeparture:timeWindow('16:15-16:17')}));assert.equal(cache.read(q),undefined);assert.equal(cache.read(r,{outboundDeparture:timeWindow('16:15-16:17')}),undefined);
  cache.clear();cache.write({query:r,outbound:[],coverage:'initial-results',warnings:[],searchedAt:new Date().toISOString()});assert.ok(cache.read(r));assert.equal(cache.read(q),undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}}
});
test('Delta one-way currency response must match exactly one requested leg and outbound phase',()=>{
 const q={origin:'SEA',destination:'MCO',depart:'2026-11-02',returnDate:null,adults:1};
 const data:DeltaOffersCapture={context:{legs:[{origin:'SEA',destination:'MCO',departure:'2026-11-02T00:00:00'}],adults:1,priceMode:'CURRENCY',tripIndex:0,page:1,pageSize:50},offers:[],currencyCodes:['USD'],tripType:'ONE_WAY',page:1,pageResultCount:0,resultsPerRequest:50};
 assert.ok(validDeltaCapture(data));assert.ok(deltaCaptureMatches(data,q));assert.equal(deltaCaptureMatches(data,q,1),false);
 assert.equal(deltaCurrencyRows(data,q,'return'),undefined);
 data.context.legs.push({origin:'MCO',destination:'SEA',departure:'2026-11-10T00:00:00'});assert.equal(deltaCaptureMatches(data,q),false);
 assert.ok(deltaCaptureMatches(data,{...q,returnDate:'2026-11-10'}));data.context.legs.pop();assert.equal(deltaCaptureMatches(data,{...q,returnDate:'2026-11-10'}),false);
});
