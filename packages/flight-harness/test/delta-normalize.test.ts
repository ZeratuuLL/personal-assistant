import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeDeltaDomCapture} from '../src/providers/delta-normalize.js';
import type {DeltaDomCapture,DeltaDomOption} from '../src/providers/delta/dom-protocol.js';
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
test('Delta selected-outbound return totals keep differing experiences and explain trip-wide uncertainty',()=>{
 const selected=row(),back=row();back.key='return';back.origin='JFK';back.destination='SEA';back.departureTime='17:53';back.arrivalTime='21:00';back.arrivalDate='2026-11-11';back.durationMinutes=367;back.stops=0;back.flightNumbers=['DL400'];back.cabins=['BMAIN','CMAIN'];back.segments=[{flightNumber:'DL400',origin:'JFK',destination:'SEA',departureDate:'2026-11-11',arrivalDate:'2026-11-11',departureTime:'17:53',arrivalTime:'21:00',durationMinutes:367,connectionMinutes:null,operatingAirline:null}];back.fares=[{product:'Main Basic',available:true,amount:457,from:false},{product:'Main Classic',available:true,amount:567,from:false}];
 const result=normalizeDeltaDomCapture({phase:'return',selectedOutbound:selected,options:[back]},{...query,outboundFlight:'DL810,DL5216',outboundFare:'Main Basic'});
 assert.deepEqual(result.outbound[0]!.fares.map(f=>f.cash),[457,567]);assert.equal(result.outbound[0]!.returnDurationMinutes,367);assert.match(result.warnings!.join(' '),/not a guarantee/);assert.match(result.warnings!.join(' '),/may change the outbound experience/);assert.ok(result.outbound[0]!.fares.every(f=>f.priceKind==='itinerary'));
});
test('a malformed Delta capture is refused as unreadable results',()=>{
 assert.throws(()=>normalizeDeltaDomCapture({...capture(),options:[{...row(),fares:[]}]},query),{code:'SITE_CHANGED',detail:'RESULTS_UNREADABLE'});
 assert.throws(()=>normalizeDeltaDomCapture({...capture(),options:[{...row(),price:1} as DeltaDomOption]},query),{code:'SITE_CHANGED',detail:'RESULTS_UNREADABLE'});
});
