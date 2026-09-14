import test from 'node:test';
import assert from 'node:assert/strict';
import {validObservationRequest,validObservationResult,validObservationPageResult,observationMatchesRequest,jsonBytes,observationPhases,observationControls,observationOutcomes} from '../src/hotel/observation-protocol.js';
import {validHotelRequest,validHotelResult} from '../src/hotel/protocol.js';
import {emptyObservation} from '../src/hotel/observation-flow.js';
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
 const value=observationResult();value.outcome='capture-unavailable';value.phase='controls-capture';assert.equal(validObservationResult(value),false,'failure cannot retain pricing evidence');value.evidence=null;assert.equal(validObservationResult(value),true);
 assert.ok(jsonBytes(observationResult())<24*1024);
});
test('finite phases and existing account stages are exact and enforce terminal semantics',()=>{
 const failed=emptyObservation(request,'site-changed','entry-account','native-config-unsupported');
 assert.equal(validObservationResult(failed),true);assert.equal(observationMatchesRequest(failed,request),true);
 for(const phase of observationPhases)assert.equal(validObservationResult({...failed,phase}),!['completed','cleanup'].includes(phase));
 for(const phase of [undefined,null,'raw error with member 123456789','entry-account ','x'.repeat(100)])assert.equal(validObservationResult({...failed,phase}),false);
 const missing={...failed} as any;delete missing.phase;assert.equal(validObservationResult(missing),false);
 for(const stage of [undefined,null,'RAW_MEMBER_123456789','native-config-unsupported\n'])assert.equal(validObservationResult({...failed,stage}),false);
 assert.equal(validObservationResult({...failed,account:{member:'123456789'}}),false);
 assert.equal(validObservationResult({...observationResult(),stage:'sdk-pending'}),false,'completed capture has no failure stage');
 assert.equal(validObservationResult({...observationResult(),phase:'final-proof'}),false,'only completed can release evidence');
 assert.equal(validObservationResult(emptyObservation(request,'cleanup-failed')),true);
 assert.equal(validObservationResult({...failed,outcome:'cleanup-failed'}),false,'cleanup failure requires its own phase');
 assert.equal(validObservationResult({...failed,phase:'cleanup'}),false,'cleanup phase requires cleanup failure');
});
test('page result validation rejects unexpected diagnostics and failure evidence before final proof',()=>{
 assert.equal(validObservationPageResult({outcome:'captured',evidence:observationResult().evidence}),true);
 assert.equal(validObservationPageResult({outcome:'site-changed',evidence:null}),true);
 for(const value of [{outcome:'new-outcome',evidence:null},{outcome:'site-changed',evidence:observationResult().evidence},{outcome:'site-changed',evidence:null,identity:'123456789'},{outcome:'site-changed'}])assert.equal(validObservationPageResult(value),false);
});
test('finite controls are allowed only for interaction failures or their outer cleanup failures',()=>{
 const failed=emptyObservation(request,'interaction-unavailable','controls-capture');
 for(const control of observationControls){
  assert.equal(validObservationPageResult({outcome:'interaction-unavailable',evidence:null,control}),true);
  assert.equal(observationMatchesRequest({...failed,control},request),true);
  assert.equal(observationMatchesRequest({...emptyObservation(request,'cleanup-failed'),control},request),true);
  for(const outcome of observationOutcomes){
   assert.equal(validObservationPageResult({outcome,evidence:outcome==='captured'?observationResult().evidence:null,control}),outcome==='interaction-unavailable');
   assert.equal(validObservationResult({...failed,outcome,control}),outcome==='interaction-unavailable');
  }
  for(const phase of observationPhases){
   assert.equal(validObservationResult({...failed,phase,control}),phase==='controls-capture');
   assert.equal(validObservationResult({...emptyObservation(request,'cleanup-failed'),phase,control}),phase==='cleanup');
  }
 }
 for(const control of [undefined,null,'','RAW_MEMBER_123456789','destination-input ','dates-open\n',0,{},['dates-open']]){
  assert.equal(validObservationPageResult({outcome:'interaction-unavailable',evidence:null,control}),false);
  assert.equal(validObservationResult({...failed,control}),false);
  assert.equal(validObservationResult({...emptyObservation(request,'cleanup-failed'),control}),false);
 }
 assert.equal(validObservationResult({...observationResult(),control:'submit-control'}),false);
 assert.equal(validObservationResult({...failed,control:'dates-open',evidence:observationResult().evidence}),false);
 for(const value of [failed,emptyObservation(request,'cleanup-failed')])assert.equal(validObservationResult({...value,control:'dates-open',stage:'sdk-pending'}),false);
 assert.equal(validObservationPageResult({outcome:'interaction-unavailable',evidence:null,control:'dates-open',stage:'sdk-pending'}),false);
});
