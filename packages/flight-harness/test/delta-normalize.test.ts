import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeDeltaDomCapture,deltaDomQuery} from '../src/providers/delta-normalize.js';
import {validDeltaDomCapture,validDeltaDomSearchRequest,validDeltaDomFare,type DeltaDomCapture,type DeltaDomOption} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {applyFilters,timeWindow,productFilter} from '../src/filters.js';
import type {FlightSearch} from '../src/types.js';
const query:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'JFK',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
const row=():DeltaDomOption=>({key:'synthetic-row',origin:'SEA',destination:'JFK',departureTime:'23:15',arrivalTime:'08:56',arrivalDate:'2026-11-10',durationMinutes:401,stops:1,flightNumbers:['DL810','DL5216'],cabins:['BMAIN'],segments:[
 {flightNumber:'DL810',origin:'SEA',destination:'DTW',departureDate:'2026-11-09',arrivalDate:'2026-11-10',departureTime:'23:15',arrivalTime:'06:27',durationMinutes:252,connectionMinutes:null,operatingAirline:null},
 {flightNumber:'DL5216',origin:'DTW',destination:'JFK',departureDate:'2026-11-10',arrivalDate:'2026-11-10',departureTime:'07:00',arrivalTime:'08:56',durationMinutes:116,connectionMinutes:33,operatingAirline:'Endeavor Air DBA Delta Connection'},
 ],fares:[{product:'Main Basic',available:true,amount:457,from:true},{product:'Main Classic',available:true,amount:567,from:true},{product:'First Basic',available:false,amount:null,from:true}]});
const capture=():DeltaDomCapture=>({phase:'outbound',options:[row()],selectedOutbound:null});
test('Delta explicit civil dates, provider durations, exact products and unavailable fares survive normalization',()=>{
 const result=normalizeDeltaDomCapture(capture(),query);const option=result.outbound[0]!;
 assert.equal(option.timeBasis,'airport-local');assert.equal(option.segments[1]!.departure,'2026-11-10T07:00:00');assert.equal(option.durationMinutes,401);assert.deepEqual(option.layoverMinutes,[33]);assert.equal(option.fares[0]!.priceKind,'starting-from');assert.equal(option.fares[2]!.available,false);assert.equal(option.fares[2]!.cash,undefined);
 assert.match(result.warnings!.join(' '),/including taxes and fees/);
 assert.equal(applyFilters(result,{outboundDeparture:timeWindow('23:14-23:16'),maxDuration:401,minLayover:33,maxLayover:33}).outbound.length,1);
 assert.equal(applyFilters(result,{maxDuration:400}).outbound.length,0);assert.equal(applyFilters(result,{maxLayover:32}).outbound.length,0);assert.deepEqual(applyFilters(result,{product:productFilter('>=Main')}).outbound[0]!.fares.map(f=>f.product),['Main Classic']);
});
test('Delta rejects inconsistent civil connection dates, row summaries, durations and flight identities',()=>{
 for(const mutate of [(d:DeltaDomCapture)=>{d.options[0]!.segments[1]!.departureDate='2026-11-09';},(d:DeltaDomCapture)=>{d.options[0]!.arrivalDate='2026-11-09';},(d:DeltaDomCapture)=>{d.options[0]!.durationMinutes++;},(d:DeltaDomCapture)=>{d.options[0]!.segments[1]!.flightNumber='DL999';},(d:DeltaDomCapture)=>{d.options[0]!.fares[0]!.from=false;}]){const data=capture();mutate(data);assert.throws(()=>normalizeDeltaDomCapture(data,query),{code:'UNEXPECTED_RESPONSE'});}
});
test('Delta request/projection validation rejects credentials, unknown products and ambiguous availability',()=>{
 assert.ok(validDeltaDomCapture(capture()));const request={action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:deltaDomQuery(query)};assert.ok(validDeltaDomSearchRequest(request));assert.equal(validDeltaDomSearchRequest({...request,password:'secret'}),false);
 assert.equal(validDeltaDomFare({product:'Main Basic',available:false,amount:0,from:false}),false);assert.equal(validDeltaDomFare({product:'Unknown',available:true,amount:100,from:false}),false);
 assert.throws(()=>deltaDomQuery({...query,adults:2}),{code:'UNSUPPORTED_SEARCH'});assert.throws(()=>deltaDomQuery({...query,outboundFlight:'DL810,DL5216',outboundFare:'Economy Basic'}),{code:'INVALID_INPUT'});
});
test('Delta selected-outbound return totals keep differing experiences and explain trip-wide uncertainty',()=>{
 const selected=row(),back=row();back.key='return';back.origin='JFK';back.destination='SEA';back.departureTime='17:53';back.arrivalTime='21:00';back.arrivalDate='2026-11-11';back.durationMinutes=367;back.stops=0;back.flightNumbers=['DL400'];back.cabins=['BMAIN','CMAIN'];back.segments=[{flightNumber:'DL400',origin:'JFK',destination:'SEA',departureDate:'2026-11-11',arrivalDate:'2026-11-11',departureTime:'17:53',arrivalTime:'21:00',durationMinutes:367,connectionMinutes:null,operatingAirline:null}];back.fares=[{product:'Main Basic',available:true,amount:457,from:false},{product:'Main Classic',available:true,amount:567,from:false}];
 const result=normalizeDeltaDomCapture({phase:'return',selectedOutbound:selected,options:[back]},{...query,outboundFlight:'DL810,DL5216',outboundFare:'Main Basic'});
 assert.deepEqual(result.outbound[0]!.fares.map(f=>f.cash),[457,567]);assert.equal(result.outbound[0]!.returnDurationMinutes,367);assert.match(result.warnings!.join(' '),/not a guarantee/);assert.match(result.warnings!.join(' '),/may change the outbound experience/);assert.ok(result.outbound[0]!.fares.every(f=>f.priceKind==='itinerary'));
});

test('Delta experimental scope is enforced by the public registry before profile, cache or login work',async()=>{
 const {createSearchService}=await import('../src/core.js');const {ProfileStore}=await import('../src/profile.js');const {adapterFor}=await import('../src/providers/registry.js');
 const adapter=adapterFor('delta');assert.equal(adapter.supportsSearch,true);assert.equal(adapter.validateSearch,deltaDomQuery);assert.equal(adapter.flow.roundTrip,'outbound-then-return');
 const store=new class extends ProfileStore {override require():string{throw Error('Must not resolve profile');}}('/tmp/delta-validation-no-profile');
 const search=createSearchService(store);
 // Validation refuses a past date before the source's scope check, so this case searches dates relative to today.
 const day=(ahead:number)=>new Date(Date.now()+ahead*86400000).toISOString().slice(0,10),upcoming={...query,depart:day(30),returnDate:day(32)};
 for(const change of [{adults:2},{children:1},{points:true}])await assert.rejects(search({...upcoming,...change}),{code:'UNSUPPORTED_SEARCH'});
});
