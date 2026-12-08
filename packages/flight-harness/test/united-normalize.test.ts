import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeUnitedCapture,unitedQuery} from '../src/providers/united-normalize.js';
import {applyFilters,timeWindow,productFilter} from '../src/filters.js';
import {validateSearch} from '../src/validation.js';
import type {FlightSearch} from '../src/types.js';
import type {UnitedCapture,UnitedOption} from '../../browser-extension/src/united-search-protocol.js';
const q:FlightSearch={provider:'united',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
const row:UnitedOption={key:'observed-overnight',origin:'SEA',destination:'SFO',departureTime:'18:30',arrivalTime:'00:06',arrivalDate:'2026-11-10',durationMinutes:336,stops:1,cabins:['ECO-BASIC'],segments:[
 {origin:'SEA',destination:'LAX',departureTime:'18:30',arrivalTime:'21:28',arrivalDayOffset:0,durationMinutes:178,connectionMinutes:null,flightNumber:'UA5955',operatingAirline:'SkyWest dba United Express'},
 {origin:'LAX',destination:'SFO',departureTime:'22:35',arrivalTime:'00:06',arrivalDayOffset:1,durationMinutes:91,connectionMinutes:67,flightNumber:'UA1853',operatingAirline:null},
],fares:[{product:'Economy Basic',amount:306,from:true},{product:'Economy Standard',amount:386,from:true},{product:'Economy Flexible',amount:456,from:true}]};
const capture=():UnitedCapture=>({phase:'outbound',options:[structuredClone(row)],selectedOutbound:null});
// Validation refuses a past date before it checks a fare name or the source's scope. The two
// cases that reach it use dates relative to today; every captured fixture keeps its fixed dates.
const day=(ahead:number)=>new Date(Date.now()+ahead*86400000).toISOString().slice(0,10);
const upcoming:FlightSearch={...q,depart:day(30),returnDate:day(32)};
test('United preserves displayed local clocks, supplied durations, per-person round-trip fare meanings',()=>{
 const r=normalizeUnitedCapture(capture(),q),o=r.outbound[0]!;
 assert.equal(o.segments[1]!.arrival,'2026-11-10T00:06:00');assert.equal(o.durationMinutes,336);assert.deepEqual(o.layoverMinutes,[67]);assert.equal(o.segments[0]!.operatingAirline,'SkyWest dba United Express');
 assert.deepEqual(o.fares[0],{product:'Economy Basic',available:true,cash:306,currency:'USD',tier:'Saver',priceBasis:'per-person',priceScope:'round-trip',priceKind:'starting-from'});
 assert.equal(applyFilters(r,{outboundDeparture:timeWindow('18:29-18:31'),outboundArrival:timeWindow('23:59-00:07'),maxDuration:336,minLayover:67,maxLayover:67}).outbound.length,1);
 assert.equal(applyFilters(r,{maxDuration:335}).outbound.length,0);assert.equal(applyFilters(r,{maxLayover:66}).outbound.length,0);assert.equal(applyFilters(r,{minLayover:68}).outbound.length,0);
 assert.deepEqual(applyFilters(r,{product:productFilter('>=Main')}).outbound[0]!.fares.map(f=>f.product),['Economy Standard','Economy Flexible']);
});
test('successive overnight advisories are relative to each segment departure across year rollover',()=>{
 const d=capture(),o=d.options[0]!;o.destination='DUB';o.departureTime='23:15';o.arrivalTime='07:30';o.arrivalDate='2027-01-02';o.durationMinutes=1455;
 o.segments=[{origin:'SEA',destination:'EWR',departureTime:'23:15',arrivalTime:'07:21',arrivalDayOffset:1,durationMinutes:306,connectionMinutes:null,flightNumber:'UA1538',operatingAirline:null},{origin:'EWR',destination:'DUB',departureTime:'20:05',arrivalTime:'07:30',arrivalDayOffset:1,durationMinutes:385,connectionMinutes:764,flightNumber:'UA23',operatingAirline:null}];
 const r=normalizeUnitedCapture(d,{...q,destination:'DUB',depart:'2026-12-31',returnDate:'2027-01-08'});
 assert.equal(r.outbound[0]!.segments[1]!.departure,'2027-01-01T20:05:00');assert.equal(r.outbound[0]!.segments[1]!.arrival,'2027-01-02T07:30:00');assert.equal(r.outbound[0]!.durationMinutes,1455);
});
test('contradictory clocks/dates/durations/routes and fare semantics never yield flights',()=>{
 const mutations=[(o:UnitedOption)=>{o.segments[1]!.departureTime='22:36';},(o:UnitedOption)=>{o.arrivalDate='2026-11-09';},(o:UnitedOption)=>{o.durationMinutes++;},(o:UnitedOption)=>{o.segments[1]!.origin='PDX';},(o:UnitedOption)=>{o.fares[0]!.from=false;},(o:UnitedOption)=>{o.segments[1]!.arrivalDayOffset=0;},(o:UnitedOption)=>{o.segments[0]!.connectionMinutes=0;}];
 for(const change of mutations){const d=capture();change(d.options[0]!);assert.throws(()=>normalizeUnitedCapture(d,q),{code:'UNEXPECTED_RESPONSE'});}
});
test('return choices keep selected outbound, actual return clocks, and itinerary total price',()=>{
 const back:UnitedOption={...structuredClone(row),key:'return',origin:'SFO',destination:'SEA',departureTime:'16:17',arrivalTime:'18:33',arrivalDate:'2026-11-11',durationMinutes:136,stops:0,segments:[{origin:'SFO',destination:'SEA',departureTime:'16:17',arrivalTime:'18:33',arrivalDayOffset:0,durationMinutes:136,connectionMinutes:null,flightNumber:'UA2279',operatingAirline:null}],fares:[{product:'Economy Standard',amount:386,from:false}]};
 const query={...q,outboundFlight:'UA5955,UA1853',outboundFare:'Economy Standard'};
 const r=normalizeUnitedCapture({phase:'return',options:[back],selectedOutbound:structuredClone(row)},query);
 assert.equal(r.outbound[0]!.returnSegments?.[0]!.flightNumber,'UA2279');assert.equal(r.outbound[0]!.fares[0]!.cash,386);assert.equal(r.outbound[0]!.fares[0]!.priceKind,'itinerary');
 assert.equal(applyFilters(r,{returnDeparture:timeWindow('16:16-16:18')}).outbound.length,1);
 assert.throws(()=>normalizeUnitedCapture({phase:'return',options:[back],selectedOutbound:structuredClone(row)},{...query,outboundFlight:'UA1'}),{code:'UNEXPECTED_RESPONSE'});
});
test('source fare names and United v1 scope are explicit',()=>{
 for(const outboundFare of ['Economy Basic','Economy Standard','Economy Flexible','Economy Plus Standard','Economy Plus Flexible','First Standard','First Flexible'])assert.doesNotThrow(()=>validateSearch({...upcoming,outboundFlight:'UA677',outboundFare}));
 assert.throws(()=>validateSearch({...upcoming,outboundFlight:'UA677',outboundFare:'Main'}),{code:'INVALID_INPUT'});
 for(const change of [{adults:2},{children:1},{points:true}])assert.throws(()=>unitedQuery({...q,...change}),{code:'UNSUPPORTED_SEARCH'});
});
test('United unsupported criteria fail before profile, cache or login work in the ordinary service',async()=>{
 const {createSearchService}=await import('../src/core.js');const {ProfileStore}=await import('../src/profile.js');
 const store=new class extends ProfileStore {override require():string{throw Error('Must not resolve profile');}}('/tmp/united-validation-no-profile');
 const search=createSearchService(store);
 for(const change of [{adults:2},{children:1},{points:true}])await assert.rejects(search({...upcoming,...change}),{code:'UNSUPPORTED_SEARCH'});
});

test('empty scoped returns still validate the selected outbound and preserve capture coverage',()=>{
 const scope={outboundDeparture:[[0,1]] as [number,number][]},query={...q,outboundFlight:'UA5955,UA1853',outboundFare:'Economy Standard'};
 const data:UnitedCapture={phase:'return',options:[],selectedOutbound:structuredClone(row),captureFilters:scope};
 const r=normalizeUnitedCapture(data,query);assert.deepEqual(r.outbound,[]);assert.deepEqual(r.captureFilters,scope);
 assert.throws(()=>normalizeUnitedCapture({...data,selectedOutbound:null},query),{code:'UNEXPECTED_RESPONSE'});
 assert.throws(()=>normalizeUnitedCapture(data,{...query,outboundFlight:'UA1'}),{code:'UNEXPECTED_RESPONSE'});
});
