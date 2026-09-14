import test from 'node:test';
import assert from 'node:assert/strict';
import {validObservationRequest,validObservationResult,observationMatchesRequest,jsonBytes} from '../src/hotel/observation-protocol.js';
import {validHotelRequest,validHotelResult} from '../src/hotel/protocol.js';
import {observationRequest as request,observationResult} from './hotel-observation-fixtures.js';

test('developer observation has its own exact data-only request and result types',()=>{
 assert.equal(validObservationRequest(request),true);assert.equal(validHotelRequest(request),false);
 assert.equal(validObservationResult(observationResult()),true);assert.equal(validHotelResult(observationResult()),false);
 for(const extra of [{url:'https://www.hilton.com'},{selector:'#query'},{script:'return document.cookie'},{tabId:1},{currency:'USD'},{occupancy:[{adults:2}]}])assert.equal(validObservationRequest({...request,...extra}),false);
 for(const stay of [{...request.stay,checkIn:'2000-01-01'},{...request.stay,checkIn:'2099-02-30'},{...request.stay,destination:'https://example.com/'},{...request.stay,destination:'x'.repeat(161)},{...request.stay,checkOut:request.stay.checkIn}])assert.equal(validObservationRequest({...request,stay}),false);
});
test('observation matching rejects wrong proof, date, destination and currency evidence',()=>{
 assert.equal(observationMatchesRequest(observationResult(),request),true);
 const cases=[(v:any)=>v.proof.identityDigest='d'.repeat(64),(v:any)=>v.stay.checkOut='2099-11-26',(v:any)=>{v.evidence.navigation.destination='Seattle, Washington, USA';v.evidence.dom.destinationText='Seattle, Washington, USA';},(v:any)=>v.evidence.response.nativePayloadSamples[0].currencyCode='EUR',(v:any)=>v.evidence.response.nativePayloadSamples[0].lengthOfStay=3];
 for(const mutate of cases){const value=observationResult();mutate(value);assert.equal(observationMatchesRequest(value,request),false);}
});
test('whitelists reject raw app/account fields, unsafe strings and oversized native samples',()=>{
 for(const mutate of [(v:any)=>v.evidence.request.guestId=12345678,(v:any)=>v.evidence.response.rawErrors=[{message:'secret'}],(v:any)=>v.evidence.dom.html='<body>secret</body>',(v:any)=>v.evidence.response.nativePayloadSamples[0].summary.lowest.ratePlan.rateCategoryToken='secret',(v:any)=>v.evidence.response.nativePayloadSamples[0].summary.lowest.ratePlan.ratePlanName='email@example.com',(v:any)=>v.evidence.response.nativePayloadSamples[0].summary.lowest.ratePlan.attributes=Array(13).fill('x')]){
  const value=observationResult();mutate(value);assert.equal(validObservationResult(value),false);
 }
 const value=observationResult();value.outcome='capture-unavailable';assert.equal(validObservationResult(value),false,'failure cannot retain pricing evidence');value.evidence=null;assert.equal(validObservationResult(value),true);
 assert.ok(jsonBytes(observationResult())<24*1024);
});
