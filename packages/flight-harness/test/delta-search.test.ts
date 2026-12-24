import test from 'node:test';
import assert from 'node:assert/strict';
import {validDeltaSearchRequest,deltaSearchUrl,validDeltaQuery} from '../src/providers/delta/search-protocol.js';
import {deltaQuery} from './delta-search-fixture.js';
const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
test('Delta search validates source, profile, account and dates, and builds the search URL',()=>{
 const valid={action:'delta-search',source:'delta',profile:'fixture',expected:proof,query:deltaQuery};assert.ok(validDeltaSearchRequest(valid));
 for(const mutation of [{expected:null},{source:'united'},{profile:'../other'},{query:{...deltaQuery,depart:'2026-02-30'}},{query:{...deltaQuery,adults:0}},{query:{...deltaQuery,returnDate:'2026-11-08'}}])assert.equal(validDeltaSearchRequest({...valid,...mutation}),false);
 assert.equal(validDeltaQuery({...deltaQuery,destination:'SEA'}),false);
 const url=new URL(deltaSearchUrl(deltaQuery));assert.equal(url.origin,'https://www.delta.com');assert.equal(url.searchParams.get('departureDate'),'11/09/2026');
});
