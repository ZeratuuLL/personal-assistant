import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {deltaResultsLocation,type DeltaResultsLocation} from '../src/delta-results-location.js';

function pageState(path:string,phase:'outbound'|'return'='outbound',readyState='complete',providerError=false):DeltaResultsLocation {
  return runInNewContext(`(${deltaResultsLocation.toString()})(${JSON.stringify(phase)})`,{
    location:new URL(path,'https://www.delta.com'),
    document:{readyState,querySelectorAll:()=>providerError?[{children:[],textContent:'SFAF1234',getClientRects:()=>[{}]}]:[]},
    getComputedStyle:()=>({visibility:'visible'}),
  });
}
test('location predicate uses existing result paths, supports SPA/query changes and exits unknown pages',()=>{
  assert.equal(pageState('/flightsearch/book-a-flight'),'waiting');
  assert.equal(pageState('/flightsearch/search-results?unrelated=value'),'ready');
  assert.equal(pageState('/flightsearch/search-results','return'),'waiting');
  assert.equal(pageState('/flightsearch/search-results/return?x=1','return'),'ready');
  assert.equal(pageState('/flightsearch/search-results/return'),'unrecognized');
  assert.equal(pageState('/unexpected'),'unrecognized');
  assert.equal(pageState('/unexpected','outbound','loading'),'waiting');
  assert.equal(pageState('/flightsearch/book-a-flight','outbound','complete',true),'provider-error');
  assert.equal(pageState('https://example.test/flightsearch/search-results'),'untrusted');
});

