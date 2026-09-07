import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseAlaskaResponse } from '../src/providers/alaska-response.js';
import type { FlightSearch } from '../src/types.js';
const raw=fs.readFileSync(new URL('./fixtures/alaska-roundtrip.ndjson',import.meta.url),'utf8');
const q:FlightSearch={provider:'alaska',profile:'test',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false};
test('real allowlisted response decodes fares, local timestamps and associated returns',()=>{
 const r=parseAlaskaResponse(raw,q,'2026-09-05T19:00:00Z');
 assert.equal(r.outbound.length,2);assert.equal(r.outbound[0]!.segments[0]!.flightNumber,'AS 725');
 assert.equal(r.outbound[0]!.returnSegments![0]!.flightNumber,'AS 580');
 const main=r.outbound[0]!.fares.find(f=>f.product==='Main')!;assert.equal(main.cash,736.8);assert.equal(main.priceBasis,'per-person');assert.equal(main.priceScope,'round-trip');assert.equal(main.currency,undefined);assert.equal(main.priceKind,'starting-from');
 assert.equal(r.coverage,'initial-results');assert.doesNotMatch(JSON.stringify(r),/qpxc|SessionID|SolutionID/);
});
test('response query mismatches and malformed reference tables fail instead of mislabeling prices',()=>{
 for(const change of [{origin:'LAX'},{returnDate:'2026-09-11'},{adults:2},{points:true}])assert.throws(()=>parseAlaskaResponse(raw,{...q,...change}),{code:'UNEXPECTED_RESPONSE'});
 assert.throws(()=>parseAlaskaResponse('{broken',q),{code:'UNEXPECTED_RESPONSE'});
});
