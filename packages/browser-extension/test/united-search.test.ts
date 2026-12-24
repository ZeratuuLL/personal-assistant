import test from 'node:test';
import assert from 'node:assert/strict';
import {validUnitedQuery,validUnitedSearchRequest,validUnitedPageResult,unitedSearchUrl} from '../src/united-search-protocol.js';
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
const request={action:'united-search',source:'united',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query};
test('United search validates its query and builds the search URL',()=>{
 assert.ok(validUnitedQuery(query));assert.ok(validUnitedSearchRequest(request));const u=new URL(unitedSearchUrl(query));assert.equal(u.origin,'https://www.united.com');assert.equal(u.searchParams.get('f'),'SEA');assert.equal(u.searchParams.get('tqp'),'R');
 for(const change of [{depart:'2026-02-30'},{returnDate:'2026-11-08'},{origin:'SEA&f=LAX'},{outboundFlight:'UA1'},{outboundFare:'Main'},{adults:1}])assert.equal(validUnitedQuery({...query,...change}),false);
 for(const change of [{source:'delta'},{expected:null},{profile:'../fixture'}])assert.equal(validUnitedSearchRequest({...request,...change}),false);
 assert.equal(validUnitedQuery({...query,outboundFlight:'UA5955,UA1853',outboundFare:'Economy Standard'}),true);
});
test('every displayed row is validated as a row, independent of its array index',()=>{
 const row={key:'one',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:'2026-11-09',durationMinutes:135,stops:0,cabins:['ECO-BASIC']};
 assert.ok(validUnitedPageResult({state:'rows',rows:[row,{...row,key:'two'},{...row,key:'three'}]}));
 assert.equal(validUnitedPageResult({state:'rows',rows:[row,{...row,departureTime:'25:00'}]}),false);
});

 