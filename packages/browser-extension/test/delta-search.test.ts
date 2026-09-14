import test from 'node:test';
import assert from 'node:assert/strict';
import {validDeltaSearchRequest,validDeltaSearchResult,deltaSearchUrl,validDeltaQuery} from '../src/delta-search-protocol.js';
import {binding} from '../src/protocol.js';
import {deltaQuery} from './delta-search-fixture.js';
const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
test('Delta search is a fixed source/profile/query/account contract with strict dates and no caller scripts',()=>{
 const valid={action:'delta-search',source:'delta',profile:'fixture',expected:proof,query:deltaQuery};assert.ok(validDeltaSearchRequest(valid));
 for(const mutation of [{expected:null},{source:'united'},{profile:'../other'},{script:'secret'},{url:'https://elsewhere.invalid/'},{query:{...deltaQuery,token:'secret'}},{query:{...deltaQuery,depart:'2026-02-30'}},{query:{...deltaQuery,adults:0}},{query:{...deltaQuery,returnDate:'2026-11-08'}}])assert.equal(validDeltaSearchRequest({...valid,...mutation}),false);
 assert.equal(validDeltaQuery({...deltaQuery,destination:'SEA'}),false);
 const url=new URL(deltaSearchUrl(deltaQuery));assert.equal(url.origin,'https://www.delta.com');assert.equal(url.searchParams.get('departureDate'),'11/09/2026');
 assert.equal(validDeltaSearchResult({status:'account-required',account:{status:'authenticated',verified:true}}),false);
 assert.equal(validDeltaSearchResult({status:'search-error',reason:'provider-error',private:'secret'}),false);
 assert.ok(binding().capabilities.includes('delta-flight-search-v16'));assert.ok(binding().capabilities.includes('united-flight-search-v15'));assert.ok(binding().capabilities.includes('delta-flight-search-v1'));assert.equal(binding().capabilities.includes('delta-flight-search-v2'),false);assert.ok(binding().capabilities.includes('account-delta-modal-v1'));assert.ok(binding().capabilities.includes('account-human-verification-v2'));
});
