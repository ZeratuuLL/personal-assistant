import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {SearchCache,cachedSearch,RETENTION_MS} from '../src/cache.js';
import {timeWindow,productFilter} from '../src/filters.js';import {captureScope} from '../src/capture-scope.js';import type {SearchResult} from '../src/types.js';
// Scratch stays in the checkout's ignored .dev folder, never the system temp folder.
const scratchRoot=path.resolve(import.meta.dirname,'../../../.dev/flight-cache-tests');fs.mkdirSync(scratchRoot,{recursive:true});
const query={provider:'united' as const,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-11-09',returnDate:'2099-11-11',adults:1,children:0,points:false};
const window=(s:string)=>({outboundDeparture:timeWindow(s)});
test('scoped cache reuses supersets, preserves full snapshots, chooses newest and isolates account/query',async()=>{
 const root=fs.mkdtempSync(path.join(scratchRoot,'scope-cache-'));let now=Date.parse('2099-01-01T00:00:00Z'),account='one';const cache=new SearchCache(root,()=>now,()=>account);
 const result=(filters?:Parameters<typeof captureScope>[0]):SearchResult=>({query,outbound:[],coverage:'initial-results',warnings:[],searchedAt:new Date(now).toISOString(),...(captureScope(filters)?{captureFilters:captureScope(filters)}:{})});
 try{
  cache.write(result(window('16:00-18:00')));
  assert.ok(cache.read(query,window('17:00-17:02')));assert.equal(cache.read(query),undefined);assert.equal(cache.read(query,window('15:00-17:00')),undefined);
  now+=1000;cache.write(result());const full=cache.read(query)!.searchedAt;
  now+=1000;cache.write(result({...window('17:00-17:02'),product:productFilter('=Saver')}));
  assert.equal(fs.readdirSync(root).length,3);assert.equal(cache.read(query,window('17:01-17:01'))!.searchedAt,full);
  assert.equal(cache.read(query,{...window('17:01-17:01'),product:productFilter('=Saver')})!.searchedAt,new Date(now).toISOString());
  assert.equal(cache.read({...query,profile:'two'}),undefined);assert.equal(cache.read({...query,outboundFlight:'UA677',outboundFare:'Economy Basic'}),undefined);
  account='two';assert.equal(cache.read(query),undefined);account='one';
  let called=false;await assert.rejects(cachedSearch(query,{refresh:true},cache,async()=>{called=true;throw Error('offline');}));assert.ok(called);
  assert.equal(cache.read(query)!.searchedAt,full,'Failure cannot overwrite an earlier successful capture');
  now+=RETENTION_MS;assert.equal(cache.read(query,window('17:01-17:01')),undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
