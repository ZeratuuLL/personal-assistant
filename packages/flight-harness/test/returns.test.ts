import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseAlaskaResponse, parseAlaskaReturns } from '../src/providers/alaska-response.js';
import { applyFilters, timeWindow } from '../src/filters.js';
import { cacheKey } from '../src/cache.js';
import { parseArgs } from '../src/args.js';
import type { FlightSearch } from '../src/types.js';
const query:FlightSearch={provider:'alaska',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false,outboundFlight:'AS725',outboundFare:'Main'};
const initialRaw=fs.readFileSync(new URL('./fixtures/alaska-roundtrip.ndjson',import.meta.url),'utf8');
const returnRaw=fs.readFileSync(new URL('./fixtures/alaska-return-results.json',import.meta.url),'utf8');
const selected=parseAlaskaResponse(initialRaw,query).outbound[0]!;
test('real return fixture yields morning and evening alternatives tied to the selected outbound',()=>{
 const result=parseAlaskaReturns(returnRaw,query,selected);
 assert.equal(result.coverage,'return-results');assert.equal(result.outbound[0]!.fares.find(f=>f.product==='Main')!.priceKind,'itinerary');assert.equal(result.outbound.length,4);
 assert.deepEqual(result.outbound.map(o=>o.returnSegments![0]!.flightNumber),['AS 580','AS 620','AS 758','AS 591']);
 for(const o of result.outbound)assert.deepEqual(o.segments,selected.segments);
 const evening=applyFilters(result,{returnDeparture:timeWindow('18:20-18:22')});
 assert.equal(evening.outbound.length,1);assert.equal(evening.outbound[0]!.returnSegments![0]!.flightNumber,'AS 758');
 const sorted=applyFilters(result,{sort:'departure'});assert.equal(sorted.outbound[0]!.returnSegments![0]!.flightNumber,'AS 580');
 assert.doesNotMatch(JSON.stringify(result),/qpxc|sessionID|SolutionID/);
});
test('return parser rejects wrong directions, outbound context, dates and absent selection',()=>{
 for(const patch of [{departureStation:'SEA'},{rows:[{...JSON.parse(returnRaw).rows[0],allSegments:[]}]}])assert.throws(()=>parseAlaskaReturns(JSON.stringify({...JSON.parse(returnRaw),...patch}),query,selected));
 assert.throws(()=>parseAlaskaReturns(returnRaw,{...query,returnDate:'2026-09-11'},selected));
 assert.throws(()=>parseAlaskaReturns(returnRaw,{...query,outboundFlight:undefined},selected));
 const wrong={...selected,segments:selected.segments.map(s=>({...s,flightNumber:'AS 999'}))};assert.throws(()=>parseAlaskaReturns(returnRaw,query,wrong));
});
test('cache key distinguishes outbound selections and original initial results',()=>{
 assert.notEqual(cacheKey(query),cacheKey({...query,outboundFlight:undefined,outboundFare:undefined}));
 assert.notEqual(cacheKey(query),cacheKey({...query,outboundFlight:'AS528'}));
 assert.notEqual(cacheKey(query),cacheKey({...query,outboundFare:'First'}));
});
test('CLI requires a round trip and both selection fields',()=>{
 const base=['search','--source','alaska','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2099-09-06'];
 for(const extra of [['--outbound-flight','AS725'],['--outbound-fare','Main'],['--outbound-flight','AS725','--outbound-fare','Main'],['--return','2099-09-10','--outbound-flight','AS725','--outbound-fare','Business']])assert.throws(()=>parseArgs([...base,...extra]));
 const parsed=parseArgs([...base,'--return','2099-09-10','--outbound-flight','AS 725','--outbound-fare','Main']);
 assert.equal(parsed.kind,'search');if(parsed.kind==='search')assert.equal(parsed.query.outboundFlight,'AS725');
});

test('HTML challenges and error pages are distinguished from invalid flight JSON',()=>{
 const challenge='<html><script>const challenge = "PRIVATE_TOKEN";</script><noscript>Please enable JavaScript</noscript></html>';
 for(const parse of [(raw:string)=>parseAlaskaReturns(raw,query,selected),(raw:string)=>parseAlaskaResponse(raw,query)]) {
  assert.throws(()=>parse(challenge),{code:'ACCESS_CHALLENGE'});
  assert.throws(()=>parse('<html><body>Temporarily unavailable</body></html>'),{code:'NON_JSON_RESPONSE'});
  assert.throws(()=>parse('{broken'),{code:'UNEXPECTED_RESPONSE'});
 }
 const response=JSON.parse(returnRaw);response.ignoredNote='enable JavaScript challenge';
 assert.equal(parseAlaskaReturns(JSON.stringify(response),query,selected).outbound.length,4);
});
