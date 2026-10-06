import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAccountStages,hotelCapabilities,hotelFailures,hotelProtocolVersion,resultMatchesRequest,validHotelResult,validHiltonLoginObservation,type HotelAccountRequest} from '../src/hotel/protocol.js';

const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:HotelAccountRequest={source:'hilton',profile:'synthetic',action:'check',expected:proof};
const emptyObservation={version:1 as const,rows:[],truncated:false};
const authenticated={status:'authenticated',proof,confirmation:null,loginObservation:emptyObservation};

test('hotel protocol declares the current account, observer and entry capabilities',()=>{
 assert.equal(hotelProtocolVersion,16);
 assert.deepEqual(hotelCapabilities,['hotel-account-v9','hotel-hilton-search-observation-v5','hotel-entry-discovery-v1','hotel-prices-v3','hotel-hilton-recovery-v11']);
});

test('Hilton login observations are closed, bounded and required for check and manual Hilton results',()=>{
 const observation={version:1 as const,rows:[
  {epoch:1,transition:'initial' as const,shape:'identifier-only' as const,submit:'continue' as const,settled:true,gap:'initial' as const},
  {epoch:2,transition:'replacement' as const,shape:'password-only' as const,submit:'sign-in' as const,settled:true,gap:'lt5s' as const},
 ],truncated:false};
 assert.equal(validHiltonLoginObservation(observation),true);
 const manual={...request,action:'manual' as const};
 assert.equal(resultMatchesRequest({status:'signed-out',loginObservation:observation},manual),true);
 assert.equal(resultMatchesRequest({status:'signed-out'},manual),false);
 assert.equal(resultMatchesRequest({status:'signed-out',loginObservation:observation},request),true);
 assert.equal(resultMatchesRequest({status:'signed-out'},request),false);
 for(const invalid of [
  {...observation,secret:'PRIVATE'},
  {...observation,rows:[...observation.rows,{...observation.rows[1],epoch:2,transition:'replacement'}]},
  {...observation,rows:Array.from({length:13},(_,index)=>({epoch:1,transition:index?'same-document':'initial',shape:'none',submit:'none',settled:false,gap:index?'lt1s':'initial'}))},
 ])assert.equal(validHiltonLoginObservation(invalid),false);
});

test('every fixed account stage is allowed only on an otherwise exact failure result',()=>{
 for(const status of hotelFailures){
  assert.equal(validHotelResult({status}),true);
  for(const stage of hotelAccountStages){
   const result={status,stage};
   assert.equal(validHotelResult(result),true);
   assert.equal(resultMatchesRequest({...result,loginObservation:emptyObservation},request),true);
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
