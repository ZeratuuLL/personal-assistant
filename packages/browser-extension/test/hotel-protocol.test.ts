import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAccountStages,hotelCapabilities,hotelFailures,hotelProtocolVersion,resultMatchesRequest,validHotelResult,type HotelAccountRequest} from '../src/hotel/protocol.js';

const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:HotelAccountRequest={source:'hilton',profile:'synthetic',action:'check',expected:proof};
const authenticated={status:'authenticated',proof,confirmation:null};

test('hotel protocol declares the current account, observer and entry capabilities',()=>{
 assert.equal(hotelProtocolVersion,11);
 assert.deepEqual(hotelCapabilities,['hotel-account-v6','hotel-hilton-search-observation-v4','hotel-entry-discovery-v1','hotel-prices-v1','hotel-hilton-recovery-v1']);
});

test('every fixed account stage is allowed only on an otherwise exact failure result',()=>{
 for(const status of hotelFailures){
  assert.equal(validHotelResult({status}),true);
  for(const stage of hotelAccountStages){
   const result={status,stage};
   assert.equal(validHotelResult(result),true);
   assert.equal(resultMatchesRequest(result,request),true);
   assert.equal(validHotelResult({...result,detail:'private'}),false);
  }
 }
 for(const stage of ['',undefined,null,1,{},['sdk-missing'],'SDK_MISSING','private account text']){
  assert.equal(validHotelResult({status:'site-changed',stage}),false);
 }
 assert.equal(validHotelResult({status:'pending',stage:'sdk-pending'}),false);
 assert.equal(validHotelResult({status:'site-changed',identity:'123456789'}),false);
});

test('successful account proofs retain their exact shape and cannot contain a stage',()=>{
 assert.equal(validHotelResult(authenticated),true);
 for(const stage of hotelAccountStages)assert.equal(validHotelResult({...authenticated,stage}),false);
 assert.equal(resultMatchesRequest({...authenticated,stage:'sdk-missing'} as any,request),false);
 assert.equal(validHotelResult({...authenticated,confirmation:undefined}),false);
 assert.equal(validHotelResult({...authenticated,proof:{...proof,identity:'123456789'}}),false);
});
