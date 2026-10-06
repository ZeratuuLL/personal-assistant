import test from 'node:test';
import assert from 'node:assert/strict';
import {searchHotels} from '../src/search.js';
import {Sessions} from '../src/session.js';
import {validateQuery} from '../src/request.js';
import {validHiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {validIhgPriceRequest} from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import {validMarriottPublicQuery} from '../../browser-extension/src/hotel/providers/marriott/query.js';
import type {HotelQuery} from '../src/types.js';

const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
test('all supported providers reject excluded occupancy before profile or browser access',async t=>{
 t.mock.method(Sessions.prototype,'ensure',()=>{assert.fail('invalid input touched saved state');});
 for(const source of ['ihg','hilton','marriott'] as const){
  for(const adults of [1,2,3])assert.doesNotThrow(()=>validateQuery({...query,source,occupancy:[{adults,childAges:[]}]}));
  for(const occupancy of [[{adults:4,childAges:[]}],[{adults:2,childAges:[7]}],[{adults:2,childAges:[]},{adults:2,childAges:[]}]]){
   await assert.rejects(searchHotels({...query,source,occupancy}),{code:'INVALID_OCCUPANCY'});
  }
 }
 await assert.rejects(searchHotels({...query,source:'hyatt' as HotelQuery['source']}),{code:'INVALID_INPUT'});
});
test('extension protocols independently enforce one room and at most three adults',()=>{
 const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},base={profile:'synthetic',action:'search-prices-v1',expected,scanLimit:1,name:null,brand:null};
 const {source,profile,...q}=query;
 for(const adults of [1,2,3,4]){
  assert.equal(validHiltonPriceRequest({...base,source:'hilton',query:{...q,occupancy:[{adults,childAges:[]}]}}),adults<=3);
  const {occupancy,...ihgQuery}=q;
  assert.equal(validIhgPriceRequest({...base,source:'ihg',query:{...ihgQuery,adults}}),adults<=3);
  assert.equal(validMarriottPublicQuery({destination:q.destination,checkIn:q.checkIn,checkOut:q.checkOut,adults}),adults<=3);
 }
 for(const occupancy of [[{adults:2,childAges:[7]}],[{adults:2,childAges:[]},{adults:2,childAges:[]}]] )assert.equal(validHiltonPriceRequest({...base,source:'hilton',query:{...q,occupancy}}),false);
});
