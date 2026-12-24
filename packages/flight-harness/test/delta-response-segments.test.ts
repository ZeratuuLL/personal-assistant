import test from 'node:test';
import assert from 'node:assert/strict';
import {deltaResponseSegments} from '../src/providers/delta/response-segments.js';
import type {DeltaOffersCapture,DeltaSearchSegment} from '../src/providers/delta/search-protocol.js';
import type {DeltaDomRow} from '../src/providers/delta/dom-protocol.js';
import {deltaQuery} from './delta-search-fixture.js';
function fixture(){
 const segment=(origin:string,destination:string,departure:string,arrival:string,durationMinutes:number,flightNumber:string):DeltaSearchSegment=>{
  const leg={origin,destination,departure,arrival,durationMinutes,marketingCarrier:'DL',operatingCarrier:'OO'};
  return {...leg,flightNumber,legs:[{...leg}]};
 };
 const direct=segment('SEA','SFO','2026-11-09T17:54:00','2026-11-09T20:17:00',143,'3991');
 const connecting=[segment('SEA','DTW','2026-11-09T23:15:00','2026-11-10T06:27:00',252,'810'),segment('DTW','SFO','2026-11-10T07:00:00','2026-11-10T09:00:00',300,'5216')];
 const rows:DeltaDomRow[]=[
  {key:'direct',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:['BMAIN']},
  {key:'connection',origin:'SEA',destination:'SFO',departureTime:'23:15',arrivalTime:'09:00',arrivalDate:'2026-11-10',durationMinutes:585,stops:1,flightNumbers:['DL810','DL5216'],cabins:['BMAIN']},
 ];
 const data:DeltaOffersCapture={context:{legs:[{origin:'SEA',destination:'SFO',departure:'2026-11-09T00:00:00'},{origin:'SFO',destination:'SEA',departure:'2026-11-11T00:00:00'}],adults:1,priceMode:'CURRENCY',tripIndex:0,page:1,pageSize:50},currencyCodes:['USD'],tripType:'ROUND_TRIP',page:1,pageResultCount:2,resultsPerRequest:50,
  offers:rows.map((row,i)=>({fares:[],trips:[{origin:row.origin,destination:row.destination,departure:'2026-11-09T'+row.departureTime+':00',arrival:row.arrivalDate+'T'+row.arrivalTime+':00',durationMinutes:row.durationMinutes,stops:row.stops,segments:i?connecting:[direct]}]}))};
 return {data,rows};
}
test('matched response supplies complete nonstop and connecting details without invented operating names',()=>{
 const {data,rows}=fixture(),result=deltaResponseSegments(data,deltaQuery,'outbound',rows)!;
 assert.equal(result.size,2);
 assert.deepEqual(result.get('direct'),[{origin:'SEA',destination:'SFO',departureDate:'2026-11-09',departureTime:'17:54',arrivalDate:'2026-11-09',arrivalTime:'20:17',durationMinutes:143,connectionMinutes:null,flightNumber:'DL3991',operatingAirline:null}]);
 assert.deepEqual(result.get('connection')!.map(s=>s.connectionMinutes),[null,33]);
 assert.equal(result.get('connection')!.reduce((n,s)=>n+s.durationMinutes+(s.connectionMinutes??0),0),585);
 data.offers.push(structuredClone(data.offers[0]!));assert.deepEqual(deltaResponseSegments(data,deltaQuery,'outbound',rows),result);
});
test('observed absent parent duration uses the matching sole leg and preserves contradictions',()=>{
 const {data,rows}=fixture(),expected=deltaResponseSegments(data,deltaQuery,'outbound',rows);
 for(const offer of data.offers)for(const trip of offer.trips)for(const segment of trip.segments)segment.durationMinutes=null;
 const before=structuredClone(data);assert.deepEqual(deltaResponseSegments(data,deltaQuery,'outbound',rows),expected);assert.deepEqual(data,before);
 data.offers[0]!.trips[0]!.segments[0]!.durationMinutes=144;
 assert.equal(deltaResponseSegments(data,deltaQuery,'outbound',rows)?.has('direct'),false);
});

test('retained subset uses exact response details despite discarded rows and duration differences',()=>{const {data,rows}=fixture();data.offers[1]!.trips[0]!.durationMinutes!++;const result=deltaResponseSegments(data,deltaQuery,'outbound',[rows[0]!]);assert.equal(result?.size,1);assert.ok(result?.has('direct'));data.offers[0]!.trips[0]!.durationMinutes!++;assert.equal(deltaResponseSegments(data,deltaQuery,'outbound',[rows[0]!]),undefined);});


test('response refusal is attributed to its actual retained row',()=>{
 const {data,rows}=fixture(),refusals:[string,string|undefined][]=[];
 data.offers[0]!.trips[0]!.segments[0]!.legs[0]!.durationMinutes=null;
 data.offers[1]!.trips[0]!.segments[0]!.departure+='Z';
 assert.equal(deltaResponseSegments(data,deltaQuery,'outbound',rows,(reason,key)=>refusals.push([reason,key])),undefined);
 assert.deepEqual(refusals,[['details-response-leg-duration-missing',rows[0]!.key],['details-response-segment-time',rows[1]!.key]]);
});
