import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseAlaskaResponse} from '../src/providers/alaska-response.js';
import {withFlightTrace} from '../src/flight-trace.js';
import type {TraceRecord} from '../../domain_api/request-trace.js';
import type {FlightSearch} from '../src/types.js';

// C2 (2026-12-19): three live one-way searches ended in UNEXPECTED_RESPONSE with no
// trace evidence of which parse check refused. Each refusal now names its check.
const raw=fs.readFileSync(new URL('./fixtures/alaska-roundtrip.ndjson',import.meta.url),'utf8');
const q:FlightSearch={provider:'alaska',profile:'test',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false};
function refusal(text:string,query:FlightSearch):string|undefined {
 const records:TraceRecord[]=[];
 withFlightTrace(()=>assert.throws(()=>parseAlaskaResponse(text,query),{code:'UNEXPECTED_RESPONSE'}),record=>records.push(record));
 const checks=records.filter(r=>r.step==='parse-check');
 assert.equal(checks.length,1);assert.equal(checks[0]!.stage,'read');assert.equal(checks[0]!.outcome,'failed');
 return checks[0]!.cause;
}
const [first,...rest]=raw.trim().split('\n');
const page=JSON.parse(first!);
test('Alaska parse refusals name the check: missing tables, echoed options and rows',()=>{
 // The options node dropped before parsing (the extension filter's exact-key test).
 assert.equal(refusal(JSON.stringify({...page,nodes:[{type:'skip'}]})+'\n'+rest.join('\n'),q),'options-table');
 assert.equal(refusal(first!,q),'rows-table');
 assert.equal(refusal(raw,{...q,depart:'2026-09-07'}),'options-depart-other-date');
 assert.equal(refusal(raw,{...q,returnDate:'2026-09-11'}),'options-return-other-date');
 assert.equal(refusal(raw,{...q,points:true}),'options-points');
 assert.equal(refusal(raw,{...q,adults:2}),'options-adults');
 // A one-way query against this round-trip echo: the echoed trip type, never a value.
 assert.equal(refusal(raw,{...q,returnDate:undefined}),'options-trip-2');
 assert.equal(refusal('{broken',q),'response-lines');
});
test('Alaska parse-check labels carry no echoed value',()=>{
 const records:TraceRecord[]=[];
 withFlightTrace(()=>assert.throws(()=>parseAlaskaResponse(raw,{...q,origin:'LAX'})),record=>records.push(record));
 assert.doesNotMatch(JSON.stringify(records),/SEA|SFO|LAX|2026/);
});
