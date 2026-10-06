import test from 'node:test';
import assert from 'node:assert/strict';
import {attestHotelResult,validHotelAccountAttestation} from '../src/account-attestation.js';
import {validateHotelResult,validateUnattestedHotelResult} from '../src/search.js';
import type {HotelAccountProvenance,HotelResult} from '../src/types.js';

function fixture(source:'hyatt'|'marriott'){
 const capturedAt='2026-10-02T18:00:15.000Z';
 const query={source,profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash' as const]};
 const provenance:HotelAccountProvenance={method:'same-source-identity-proof',source,profile:query.profile,transport:{source:'hilton',profile:'transport'},bindingEstablishedAt:Date.parse('2026-10-02T17:00:00.000Z'),provedBefore:'2026-10-02T18:00:00.000Z',provedAfter:'2026-10-02T18:01:00.000Z'};
 const raw:HotelResult={version:6,accountContext:'identity-unverified',rateAudience:'unverified',query,capturedAt,cached:false,coverage:'Identity and rate audience unverified. Taxes and fees unverified.',hotels:[{
  code:source+'-example',name:'Example Hotel',brand:'',address:'',currency:'USD',availability:'nightly rate displayed',priceBasis:'unverified',rooms:[],roomsCapturedAt:capturedAt,roomsCached:false,offers:[{
   id:'example:cash',payment:'cash',rateCode:'nightly',rateName:'Displayed nightly cash',productLabel:source==='hyatt'?'Public nightly cash':'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,
   ...(source==='hyatt'?{publicPrice:{source:'hyatt' as const,payment:'cash' as const,currencyProof:'verified' as const,unitSource:'card' as const,modifier:'none' as const}}:{}),
   cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},eligibility:'eligible',
  }],
 }]};
 return {raw,provenance};
}

for(const source of ['hyatt','marriott'] as const){
 test(`${source} ordinary validation accepts valid attested quotes and refuses their valid anonymous originals`,()=>{
  const {raw,provenance}=fixture(source);
  // This must be valid price evidence: rejection cannot be explained by a bad fixture.
  assert.doesNotThrow(()=>validateUnattestedHotelResult(raw,raw.query));
  assert.throws(()=>validateHotelResult(raw,raw.query),{code:'SITE_CHANGED',step:'hotel-account-attestation'});
  const verified=attestHotelResult(raw,provenance);
  assert.doesNotThrow(()=>validateHotelResult(verified,raw.query));
  const corrupted=structuredClone(verified);corrupted.accountProvenance!.profile='different';
  assert.throws(()=>validateHotelResult(corrupted,raw.query),{code:'SITE_CHANGED',step:'hotel-account-attestation'});
 });
 test(`${source} valid account provenance never replaces quote and query validation`,()=>{
  const {raw,provenance}=fixture(source),verified=attestHotelResult(raw,provenance);
  const invalidPrice=structuredClone(verified);invalidPrice.hotels[0]!.offers![0]!.cash!.amount=-1;
  const invalidScope=structuredClone(verified);invalidScope.hotels[0]!.offers![0]!.scope.checkOut='2026-11-27';
  const invalidQuery=structuredClone(verified);invalidQuery.query.destination='Different destination';
  for(const candidate of [invalidPrice,invalidScope,invalidQuery]){
   // The account proof remains valid, so the ordinary validator must also run its
   // existing price/scope/query checks after accepting that independent proof.
   assert.equal(validHotelAccountAttestation(candidate,raw.query),true);
   assert.throws(()=>validateHotelResult(candidate,raw.query),{code:'SITE_CHANGED'});
  }
 });
}
