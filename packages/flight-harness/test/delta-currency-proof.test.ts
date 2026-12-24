import test from 'node:test';import assert from 'node:assert/strict';
import {deltaCurrencyRows} from '../src/providers/delta/currency-proof.js';
import {deltaQuery} from './delta-search-fixture.js';
test('USD evidence requires the exact response query, phase, currency and complete usable flight signatures',()=>{
 const leg={origin:'SEA',destination:'SFO',departure:'2026-11-09T17:54:00',arrival:'2026-11-09T20:17:00',marketingCarrier:'DL',operatingCarrier:null,durationMinutes:143};
 const data={context:{legs:[{origin:'SEA',destination:'SFO',departure:'2026-11-09T00:00:00'},{origin:'SFO',destination:'SEA',departure:'2026-11-11T00:00:00'}],adults:1,priceMode:'CURRENCY',tripIndex:0,page:1,pageSize:50},offers:[{trips:[{origin:'SEA',destination:'SFO',departure:leg.departure,arrival:leg.arrival,stops:0,durationMinutes:143,segments:[{...leg,flightNumber:'3991',legs:[leg]}]}],fares:[]}],currencyCodes:['USD'],tripType:'ROUND_TRIP',page:1,pageResultCount:1,resultsPerRequest:50};
 assert.deepEqual(deltaCurrencyRows(data,deltaQuery,'outbound'),[JSON.stringify(['SEA','SFO','2026-11-09','17:54','2026-11-09','20:17',143,0,['DL3991']])]);
 for(const currencies of [[],['CAD'],['USD','CAD'],['USD','INVALID']])assert.equal(deltaCurrencyRows({...data,currencyCodes:currencies},deltaQuery,'outbound'),undefined);
 for(const mutate of [(d:any)=>d.context.adults=2,(d:any)=>d.context.priceMode='MILES',(d:any)=>d.context.tripIndex=1,(d:any)=>d.context.legs[0].departure='2027-11-09T00:00:00',(d:any)=>d.offers=[],(d:any)=>d.offers[0].trips[0].stops=1,(d:any)=>d.offers[0].trips[0].segments[0].marketingCarrier=null,(d:any)=>d.offers[0].trips[0].destination='LAX']){const changed=structuredClone(data);mutate(changed);assert.equal(deltaCurrencyRows(changed,deltaQuery,'outbound'),undefined);}
 assert.equal(deltaCurrencyRows(data,deltaQuery,'return'),undefined);
 const oneWay=structuredClone(data);oneWay.context.legs=oneWay.context.legs.slice(0,1);oneWay.tripType='ONE_WAY';const oneWayQuery={...deltaQuery,returnDate:null};
 assert.equal(deltaCurrencyRows(oneWay,oneWayQuery,'outbound')?.length,1);
 for(const mutate of [(d:any)=>d.context.tripIndex=1,(d:any)=>d.context.legs[0].origin='LAX',(d:any)=>d.context.legs[0].departure='2026-11-10T00:00:00',(d:any)=>d.currencyCodes=['CAD'],(d:any)=>d.context.legs.push(data.context.legs[1])]){const changed=structuredClone(oneWay);mutate(changed);assert.equal(deltaCurrencyRows(changed,oneWayQuery,'outbound'),undefined);}
 assert.equal(deltaCurrencyRows(oneWay,oneWayQuery,'return'),undefined);
 const returning=structuredClone(data);returning.context.tripIndex=1;const t=returning.offers[0]!.trips[0]!;t.origin='SFO';t.destination='SEA';t.departure='2026-11-11T17:53:00';t.arrival='2026-11-11T20:16:00';t.segments[0]!.origin='SFO';t.segments[0]!.destination='SEA';assert.equal(deltaCurrencyRows(returning,deltaQuery,'return')?.length,1);
});
