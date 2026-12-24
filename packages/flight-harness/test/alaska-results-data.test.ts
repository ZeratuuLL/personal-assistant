import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {alaskaResultsText,alaskaReturnsText} from '../src/providers/alaska/results-data.js';
import {parseAlaskaResponse,parseAlaskaReturns} from '../src/providers/alaska-response.js';
import type {FlightSearch} from '../src/types.js';

// Recorded inputs: the two committed website responses (account removed), plus the
// account additions seen on the website.
const fixture=(name:string)=>fs.readFileSync(new URL('./fixtures/'+name,import.meta.url),'utf8');
const results=fixture('alaska-roundtrip.ndjson'),returns=fixture('alaska-return-results.json');
const query:FlightSearch={provider:'alaska',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false};
const stamp='2026-09-05T19:00:00Z';
const [first,...rest]=results.trim().split('\n');
const page=JSON.parse(first!);
const website=[
 JSON.stringify({...page,uses:{},nodes:[{type:'data',data:[{user:1},{personId:2},'SYNTHETIC-ID']},...page.nodes,null]}),
 '{"type":"data","nodes":[{"type":"data","data":[{"\\u0075ser":1},"SYNTHETIC-ID"]}]}',
 JSON.stringify({type:'chunk',id:4,data:[{user:1},'SYNTHETIC-ID']}),
 JSON.stringify({user:{personId:'SYNTHETIC-ID'}}),
 ...rest,
].join('\n');

test('recorded input: local results and returns reduction keep the offers and amounts and drop the account',()=>{
 for(const text of [results,website]){
  const local=alaskaResultsText(text);
  assert.equal(local.includes('SYNTHETIC-ID'),false);
  assert.deepEqual(parseAlaskaResponse(local,query,stamp),parseAlaskaResponse(results,query,stamp));
 }
 const chosen={...query,outboundFlight:'AS725',outboundFare:'Main'};
 const selected=parseAlaskaResponse(results,chosen,stamp).outbound[0]!;
 const withAccount=JSON.stringify({...JSON.parse(returns),user:{personId:'SYNTHETIC-ID'}});
 assert.equal(alaskaReturnsText(withAccount).includes('SYNTHETIC-ID'),false);
 assert.deepEqual(parseAlaskaReturns(alaskaReturnsText(withAccount),chosen,selected,stamp),parseAlaskaReturns(returns,chosen,selected,stamp));
 for(const text of ['{"user":{"personId":"SYNTHETIC-ID"}}','<html>SYNTHETIC-ID</html>',first+'\n{"user":'])assert.equal(alaskaResultsText(text),'',text);
});

test('C2: an account or any other key beside the search options or rows keeps the flight data and drops the account',()=>{
 // The options root with the account beside it, and the rows root with an extra key:
 // the retired extension filter dropped both tables.
 const optionsNode=page.nodes[0].data as unknown[];
 const shared=[{...(optionsNode[0] as object),user:optionsNode.length},...optionsNode.slice(1),{personId:optionsNode.length+1},'SYNTHETIC-ID'];
 const rowsLine=JSON.parse(rest[0]!) as {type:string;data:unknown[]};
 const rowsTable=[{...(rowsLine.data[0] as object),banner:rowsLine.data.length},...rowsLine.data.slice(1),'SYNTHETIC-BANNER'];
 const live=[JSON.stringify({...page,nodes:[{type:'data',data:shared}]}),JSON.stringify({...rowsLine,data:rowsTable}),...rest.slice(1)].join('\n');
 const local=alaskaResultsText(live);
 assert.doesNotMatch(local,/SYNTHETIC-ID|SYNTHETIC-BANNER|personId|"user"/);
 assert.deepEqual(parseAlaskaResponse(local,query,stamp),parseAlaskaResponse(results,query,stamp));
});
