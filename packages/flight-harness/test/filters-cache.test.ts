import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyFilters, timeWindow, productFilter, comparison } from '../src/filters.js';
import { SearchCache, cachedSearch, cacheKey, RETENTION_MS } from '../src/cache.js';
import { parseArgs as parseRawArgs } from '../src/args.js';
import type { SearchResult, FlightOption } from '../src/types.js';
// Scratch stays in the checkout's ignored .dev folder, never the system temp folder.
const scratchRoot=path.resolve(import.meta.dirname,'../../../.dev/flight-cache-tests');fs.mkdirSync(scratchRoot,{recursive:true});
const option=(time:string,product:'Saver'|'Main'|'First',cash:number):FlightOption=>({
  segments:[{marketingAirline:'Alaska',operatingCarrier:'AS',flightNumber:'AS '+time,origin:'SEA',destination:'SFO',departure:`2099-09-06T${time}:00-07:00`,arrival:`2099-09-06T23:59:00-07:00`}],duration:'2h',durationMinutes:120,stops:0,
  fares:[{product,tier:product,available:true,cash,currency:'USD',priceBasis:'per-person',priceScope:'one-way'}],
});
const sample=():SearchResult=>({query:{provider:'alaska',profile:'one',origin:'SEA',destination:'SFO',depart:'2099-09-06',adults:1,children:0,points:false},outbound:[option('17:02','Saver',100),option('17:03','Main',200),option('17:05','First',300),option('17:06','First',400),option('00:01','Main',150)],searchedAt:'2099-01-01T00:00:00Z',warnings:[],coverage:'initial-results'});
const parseArgs = (args: string[]) => parseRawArgs([...args, "--source", "alaska"]);
test('minute-inclusive, overnight, equal-minute and invalid windows',()=>{
  assert.equal(applyFilters(sample(),{outboundDeparture:timeWindow('17:03-17:05')}).outbound.length,2);
  assert.equal(applyFilters(sample(),{outboundDeparture:timeWindow('17:03-17:03')}).outbound.length,1);
  assert.equal(applyFilters(sample(),{outboundDeparture:timeWindow('23:30-01:00')}).outbound.length,1);
  for(const w of ['24:00-01:00','17:60-18:00','5:00-6:00'])assert.throws(()=>timeWindow(w));
});
test('tier comparisons, unknown tiers, price bounds and limits preserve raw results',()=>{
  const raw=sample();raw.outbound.push({...option('18:00','Main',50),fares:[{product:'Premium',available:true,cash:50}]});
  const filtered=applyFilters(raw,{product:productFilter('>=Main'),maxCash:200,limit:1});
  assert.equal(filtered.outbound.length,2);assert.equal(filtered.displayLimit,1);assert.equal(raw.outbound.length,6);
  assert.equal(applyFilters(raw,{product:productFilter('<=Saver')}).outbound.length,1);
  assert.throws(()=>productFilter('>=Premium'));
  const mixed=option('18:01','Main',100);mixed.fares[0]!.tier=undefined;raw.outbound.push(mixed);
  assert.equal(applyFilters(raw,{product:productFilter('>=Main'),maxCash:200}).outbound.length,2);
});
test('return leg windows, stops, connection and airline restrictions',()=>{
  const r=sample();r.query.returnDate='2099-09-10';r.outbound=r.outbound.slice(0,1);
  r.outbound[0]!.returnSegments=[{marketingAirline:'Alaska',operatingCarrier:'AS',flightNumber:'AS 1',origin:'SFO',destination:'SEA',departure:'2099-09-10T17:04:00-07:00',arrival:'2099-09-10T19:04:00-07:00'}];
  assert.equal(applyFilters(r,{returnDeparture:timeWindow('17:03-17:05'),stops:comparison('=0')}).outbound.length,1);
  assert.equal(applyFilters(r,{returnDeparture:timeWindow('18:00-19:00')}).outbound.length,0);
  assert.equal(applyFilters(r,{airlines:['AS']}).outbound.length,1);
  assert.equal(applyFilters(r,{airlines:['UA']}).outbound.length,0);
  assert.throws(()=>applyFilters(sample(),{returnDeparture:timeWindow('17:00-18:00')}));
});
test('CLI maps filters and rejects malformed comparisons or limits',()=>{
  const base=['search','--profile','one','--origin','SEA','--destination','SFO','--depart','2099-09-06'];
  const c=parseArgs([...base,'--stops','<=1','--cabin','>=Main','--outbound-departure','17:03-17:05','--refresh']);
  assert.equal(c.kind,'search');if(c.kind==='search'){assert.equal(c.options?.refresh,true);assert.deepEqual(c.options?.filters?.stops,{op:'<=',value:1});}
  for(const tail of [['--limit','0'],['--limit','2.5'],['--max-price','NaN'],['--return-arrival','17:00-18:00'],['--cabin','>=Business']])assert.throws(()=>parseArgs([...base,...tail]));
});
test('cache reuses broad raw results for narrower and broader local filters; isolates upstream inputs',async()=>{
  const dir=fs.mkdtempSync(path.join(scratchRoot,'flight-cache-'));let now=Date.parse(sample().searchedAt);const cache=new SearchCache(dir,()=>now,()=>'synthetic-account');let calls=0;
  const fetch=async()=>{calls++;return sample();};const q=sample().query;
  try{
    const first=await cachedSearch(q,{filters:{maxCash:100}},cache,fetch);assert.equal(first.outbound.length,1);
    const second=await cachedSearch(q,{filters:{maxCash:300}},cache,fetch);assert.equal(second.outbound.length,4);assert.equal(calls,1);assert.equal(second.cache?.source,'cache');assert.equal(second.coverage,'initial-results');
    for(const delta of [{profile:'two'},{adults:2},{children:1},{points:true},{returnDate:'2099-09-10'},{destination:'LAX'},{depart:'2099-09-07'}])assert.notEqual(cacheKey(q),cacheKey({...q,...delta}));
    await cachedSearch(q,{refresh:true},cache,fetch);assert.equal(calls,2);
    await assert.rejects(cachedSearch(q,{refresh:true},cache,async()=>{throw Error('offline');}));
    now+=RETENTION_MS;assert.equal(cache.read(q),undefined);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('price sorting orders uniformly unverified amounts with an explicit provisional warning',()=>{
 const raw=sample();for(const flight of raw.outbound)delete flight.fares[0]!.currency;
 const before=JSON.stringify(raw),sorted=applyFilters(raw,{sort:'price',limit:3});
 assert.deepEqual(sorted.outbound.map(o=>o.fares[0]!.cash),[100,150,200,300,400]);
 assert.match(sorted.warnings.join(' '),/currency is unverified.*provisional/);assert.equal(JSON.stringify(raw),before);
 assert.equal(applyFilters(raw,{maxCash:1000}).outbound.length,0);
 assert.doesNotMatch(applyFilters(raw,{sort:'departure'}).warnings.join(' '),/provisional/);
 assert.doesNotMatch(applyFilters(raw,{sort:'price',currency:'USD'}).warnings.join(' '),/provisional/);
 raw.outbound[3]!.fares[0]!.currency='USD';
 const mixed=applyFilters(raw,{sort:'price'});assert.equal(mixed.outbound[0]!.fares[0]!.cash,400);
 assert.doesNotMatch(mixed.warnings.join(' '),/provisional/);
});
