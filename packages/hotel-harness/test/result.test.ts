import {validatePriceEvidence} from '../src/result.js';
import {resultFixture} from './fixtures/result.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { HotelError } from '../src/errors.js';
import { attestHotelResult,validHotelAccountAttestation } from '../src/providers/marriott/evidence.js';
import { renderHotels, validateHotelResult } from '../src/search.js';
import type { HotelAccountProvenance,HotelPriceEvidence } from '../src/types.js';
import { coverageFixture } from './fixtures/result.js';

const before='2026-10-02T18:00:00.000Z',capturedAt='2026-10-02T18:00:15.000Z',after='2026-10-02T18:01:00.000Z';
function fixture(source:'marriott'='marriott'):{raw:HotelPriceEvidence;provenance:HotelAccountProvenance}{
 const query={source,profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash' as const]};
 return {provenance:{method:'same-source-identity-proof',source,profile:'personal',transport:{source:'hilton',profile:'transport'},bindingEstablishedAt:Date.parse(before)-1000,provedBefore:before,provedAfter:after},raw:{
  query,capturedAt,cached:false,paymentCoverage:coverageFixture(),
  coverage:source==='marriott'?'Destination, dates and occupancy verified. Identity and rate audience unverified. Stay totals and cancellation unverified.':'Public nightly-from cash only; identity and rate audience unverified. Taxes and fees unverified.',
  hotels:[{code:source+'-miami',name:'Example Miami Hotel',brand:'',address:'',currency:'USD',availability:'nightly rate displayed',distanceKm:1,priceBasis:'unverified',paymentCoverage:coverageFixture(),roomsCapturedAt:capturedAt,roomsCached:false,offers:[{
   id:'miami:cash',payment:'cash',rateCode:'nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},eligibility:'eligible',
  }]}],scan:{candidateHotels:1,scannedHotels:1,pricedHotels:1,eligibleHotels:1,truncated:false,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:0,catalogHotels:1,matchingHotels:1,withinDistanceHotels:1,distanceUnknownHotels:0,selectedHotels:1,attemptedHotels:1,publicPricedHotels:1,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:0,stopReason:'completed',maxDistanceKm:48.28032,distanceBasis:'provider-straight-line-from-resolved-destination',distanceScope:'marriott-only',distanceCatalogExtent:'provider-pagination'},
 }};
}
for(const source of ['marriott'] as const)test(`${source} account attestation preserves quote limits and copies raw observations`,()=>{
 const {raw,provenance}=fixture(source),original=structuredClone(raw),result=attestHotelResult(raw,provenance);
 assert.equal(result.version,7);assert.equal(result.accountContext,'identity-verified');assert.equal(result.rateAudience,'unverified');assert.equal(validHotelAccountAttestation(result,raw.query),true);
 assert.deepEqual(raw,original);assert.deepEqual(result.hotels,raw.hotels);assert.notEqual(result.hotels,raw.hotels);assert.notEqual(result.accountProvenance,provenance);
 assert.match(result.coverage,/Account identity verified for personal before and after retrieval; member\/public rate audience unverified\./);
 assert.doesNotMatch(result.coverage,/[Ii]dentity and rate audience unverified/);assert.match(result.coverage,/[Rr]ate audience unverified/);
 assert.match(result.coverage,source==='marriott'?/Stay totals and cancellation unverified/:/Taxes and fees unverified/);
 assert.doesNotMatch(JSON.stringify(result),/identityDigest|salt/);
 provenance.transport.profile='changed';raw.hotels[0]!.offers![0]!.cash!.amount=1;
 assert.equal(result.accountProvenance!.transport.profile,'transport');assert.equal(result.hotels[0]!.offers![0]!.cash!.amount,179);
});

test('attestation retains unrelated identity warnings and all sequential capture caveats',()=>{
 const {raw,provenance}=fixture();raw.coverage+=' The guest identity is unverified. Cash and points were captured separately. Identity and rate audience unverified.';
 const result=attestHotelResult(raw,provenance);
 assert.match(result.coverage,/The guest identity is unverified/);assert.match(result.coverage,/Cash and points were captured separately/);
 assert.equal(result.coverage.match(/Rate audience unverified\./g)?.length,2);
});

test('attestation rejects unattested, cross-account, overclaimed and secret-bearing result shapes',()=>{
 const {raw,provenance}=fixture(),good=attestHotelResult(raw,provenance);
 const mutations:Array<[string,(result:any)=>void]>=[
  ['old version',r=>r.version=6],['unverified identity',r=>r.accountContext='identity-unverified'],['member audience',r=>r.rateAudience='member'],['cached prices',r=>r.cached=true],
  ['retired empty scan captures',r=>r.scan.captures=[]],['retired in-window scan captures',r=>r.scan.captures=[{payment:'cash',capturedAt}]],
  ['missing provenance',r=>delete r.accountProvenance],['wrong method',r=>r.accountProvenance.method='browser-signed-in'],['wrong source',r=>r.accountProvenance.source='ihg'],['wrong profile',r=>r.accountProvenance.profile='work'],
  ['wrong query profile',r=>r.query.profile='work'],['wrong query source',r=>r.query.source='ihg'],['transport source',r=>r.accountProvenance.transport.source='marriott'],['invalid transport profile',r=>r.accountProvenance.transport.profile='../other'],
  ['provenance digest',r=>r.accountProvenance.identityDigest='a'.repeat(64)],['provenance salt',r=>r.accountProvenance.salt='b'.repeat(64)],['connection token',r=>r.accountProvenance.transport.token='secret'],['top level account',r=>r.account={identityDigest:'secret'}],
  ['missing before proof',r=>delete r.accountProvenance.provedBefore],['native member audience',r=>r.hotels[0].offers[0].nativePrice={rateAudience:'member'}],['missing offers',r=>delete r.hotels[0].offers],['malformed offer',r=>r.hotels[0].offers=[null]],
 ];
 for(const [label,mutate] of mutations){const result=structuredClone(good);mutate(result);assert.equal(validHotelAccountAttestation(result,raw.query),false,label);}
 for(const value of [undefined,null,[],{},'ready'])assert.equal(validHotelAccountAttestation(value,raw.query),false);
 assert.equal(validHotelAccountAttestation(raw,raw.query),false);
});

test('all capture timestamps must lie inside ordered canonical proof times',()=>{
 const {raw,provenance}=fixture(),good=attestHotelResult(raw,provenance);
 const mutations:Array<[string,(result:any)=>void]>=[
  ['late binding',r=>r.accountProvenance.bindingEstablishedAt=Date.parse(before)+1],['fractional binding',r=>r.accountProvenance.bindingEstablishedAt=1.5],['zero binding',r=>r.accountProvenance.bindingEstablishedAt=0],['string binding',r=>r.accountProvenance.bindingEstablishedAt=before],
  ['reversed proof',r=>r.accountProvenance.provedBefore='2026-10-02T18:02:00.000Z'],['non-ISO proof',r=>r.accountProvenance.provedBefore='October 2, 2026'],['invalid proof day',r=>r.accountProvenance.provedAfter='2026-09-32T18:01:00.000Z'],
  ['stale result',r=>r.capturedAt='2026-10-02T17:59:59.999Z'],['future result',r=>r.capturedAt='2026-10-02T18:01:00.001Z'],['stale offer',r=>r.hotels[0].offers[0].capturedAt='2026-10-01T18:00:00.000Z'],['missing offer time',r=>delete r.hotels[0].offers[0].capturedAt],['stale room',r=>r.hotels[0].roomsCapturedAt='2026-10-01T18:00:00.000Z'],
  ['stale scan',r=>r.scan.captures=[{payment:'cash',capturedAt:'2026-10-01T18:00:00.000Z'}]],['malformed scan',r=>r.scan.captures=[null]],['missing scan time',r=>r.scan.captures=[{payment:'cash'}]],['non-array scans',r=>r.scan.captures={}],
 ];
 for(const [label,mutate] of mutations){const result=structuredClone(good);mutate(result);assert.equal(validHotelAccountAttestation(result,raw.query),false,label);}
});

test('inclusive proof boundaries cover offers and room enrichment',()=>{
 const {raw,provenance}=fixture();raw.query.payments=['cash','points'];raw.capturedAt=after;
 raw.hotels[0]!.offers![0]!.capturedAt=before;raw.hotels[0]!.roomsCapturedAt=after;

 provenance.bindingEstablishedAt=Date.parse(before);
 assert.equal(validHotelAccountAttestation(attestHotelResult(raw,provenance),raw.query),true);
 raw.hotels=[];Object.assign(raw.scan,{candidateHotels:0,scannedHotels:0,pricedHotels:0,eligibleHotels:0,catalogHotels:0,matchingHotels:0,withinDistanceHotels:0,selectedHotels:0,attemptedHotels:0,publicPricedHotels:0});assert.equal(validHotelAccountAttestation(attestHotelResult(raw,provenance),raw.query),true);
});

test('attestation builder refuses re-attestation and never repairs invalid raw evidence',()=>{
 const {raw,provenance}=fixture(),good=attestHotelResult(raw,provenance);
 for(const candidate of [good,{...raw,version:5},{...raw,cached:true},{...raw,rateAudience:'member'},{...raw,accountProvenance:undefined},{...raw,salt:'secret'},{...raw,capturedAt:'2026-10-01T00:00:00.000Z'}]){
  assert.throws(()=>attestHotelResult(candidate as HotelPriceEvidence,provenance),error=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step==='hotel-account-attestation');
 }
});

test('ordinary result validation rejects raw price evidence and invalid account provenance',()=>{
 const {raw,provenance}=fixture();
 assert.throws(()=>validateHotelResult(raw,raw.query),{code:'SITE_CHANGED'});
 const verified=attestHotelResult(raw,provenance);
 for(const result of [{...verified,accountProvenance:undefined},{...verified,accountProvenance:{...provenance,profile:'work'}}])assert.throws(()=>validateHotelResult(result,raw.query),{code:'SITE_CHANGED'});
});

for(const source of ['marriott'] as const){
 test(`${source} ordinary validation accepts valid attested quotes and refuses their valid anonymous originals`,()=>{
  const {raw,provenance}=fixture(source);
  // This must be valid price evidence: rejection cannot be explained by a bad fixture.
  assert.doesNotThrow(()=>validatePriceEvidence(raw,raw.query));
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

for(const source of ['ihg','hilton','marriott'] as const)test(`${source} common result boundary requires offers, scan, account and valid prices`,()=>{
 const query:import('../src/types.js').HotelQuery={source,profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const capturedAt='2026-10-02T18:00:15.000Z';
 const offer:import('../src/types.js').HotelOffer={id:'cash',payment:'cash',rateCode:'FLEX',rateName:'Flexible',productLabel:source==='marriott'?'Public nightly-from cash':'Flexible',rooms:source==='marriott'?[]:[{code:'KING',name:'King',quantity:1}],scope:{unit:source==='marriott'?'per_room_night':'all_rooms_stay',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,eligibility:'eligible',cash:{currency:'USD',amount:100,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}};
 const good=resultFixture(query,[{code:'SYNTH',name:'Synthetic hotel',brand:'',address:'',currency:'USD',availability:'OPEN',priceBasis:'unverified',...(source==='ihg'?{distanceKm:1}:{}),offers:[offer],paymentCoverage:coverageFixture()}],capturedAt);
 validateHotelResult(good,query);
 const {version,accountContext,accountProvenance,rateAudience,...evidence}=good;
 validatePriceEvidence(evidence,query);
 for(const key of ['version','accountContext','accountProvenance','rateAudience']){
  assert.throws(()=>validatePriceEvidence({...evidence,[key]:undefined},query),{code:'SITE_CHANGED',step:'hotel-price-evidence'});
 }
 assert.throws(()=>validatePriceEvidence(good,query),{code:'SITE_CHANGED',step:'hotel-price-evidence'});
 const missingScan={...good,scan:undefined},missingOffers={...good,hotels:[{...good.hotels[0],offers:undefined}]},missingProof={...good,accountProvenance:undefined};
 for(const candidate of [missingScan,missingOffers,missingProof])assert.throws(()=>validateHotelResult(candidate,query),{code:'SITE_CHANGED'});
 const mutations:((offer:import('../src/types.js').HotelOffer)=>void)[]=[
  o=>{o.cash!.amount=-1;},o=>{o.scope.checkOut='2099-11-27';},o=>{o.cash!.currency='EUR';},o=>{o.cash!.charges=[{name:'Fee',kind:'FEE',stayAmount:-1,includedInStayTotal:false,rules:[]}];},
 ];
 for(const mutate of mutations){const candidate=structuredClone(good);mutate(candidate.hotels[0]!.offers[0]!);assert.throws(()=>validateHotelResult(candidate,query),{code:'SITE_CHANGED'});}
 assert.throws(()=>validateHotelResult({...good,hotels:[{...good.hotels[0],rooms:[]}]},query),{code:'SITE_CHANGED'});
});

test('Hilton cached result provenance denotes account-bound history and cannot claim a fresh identity proof',()=>{
 const query:import('../src/types.js').HotelQuery={source:'hilton',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const result=resultFixture(query);result.cached=true;
 assert.throws(()=>validateHotelResult(result,query),{code:'SITE_CHANGED'});
 result.accountProvenance={method:'account-bound-historical-capture',source:'hilton',profile:query.profile,capturedAt:result.capturedAt};
 validateHotelResult(result,query);
 assert.match(renderHotels(result,{}), /previous capture verified for this account; no fresh identity check/);
 assert.doesNotMatch(renderHotels(result,{}), /account-bound-historical-capture/);
 assert.throws(()=>validateHotelResult({...result,accountProvenance:{...result.accountProvenance,profile:'different'}},query),{code:'SITE_CHANGED'});
});

for (const source of ['ihg', 'hilton'] as const) test(`${source} public provenance rejects private and unknown fields`, () => {
 const query: import('../src/types.js').HotelQuery = {source, profile:'synthetic', destination:'Synthetic City', checkIn:'2099-11-23', checkOut:'2099-11-26', occupancy:[{adults:2,childAges:[]}], currency:'USD', payments:['cash']};
 const result = resultFixture(query);
 validateHotelResult(result, query);
 for (const key of ['password','token','identityDigest','salt','binding']) {
  assert.throws(() => validateHotelResult({...result, accountProvenance:{...result.accountProvenance,[key]:'private'}},query), {code:'SITE_CHANGED',step:'hotel-account-attestation'});
 }
});

test('provider-specific scan coverage accepts complete count-free Hilton and IHG shapes', () => {
 const hiltonQuery:import('../src/types.js').HotelQuery={source:'hilton',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const hilton=resultFixture(hiltonQuery);
 assert.doesNotThrow(()=>validateHotelResult(hilton,hiltonQuery));
 const ihgQuery={...hiltonQuery,source:'ihg' as const},ihg=resultFixture(ihgQuery);
 assert.doesNotThrow(()=>validateHotelResult(ihg,ihgQuery));
});

test('provider-specific scan coverage rejects incomplete or contradictory IHG and Hilton counts', () => {
 const ihgQuery:import('../src/types.js').HotelQuery={source:'ihg',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const incomplete=resultFixture(ihgQuery);delete incomplete.scan.attemptedHotels;
 const contradictory=resultFixture(ihgQuery);contradictory.scan.failedHotels=1;
 const legacy=resultFixture(ihgQuery);(legacy.scan as any).unavailableHotels=0;
 const hiltonQuery={...ihgQuery,source:'hilton' as const},hilton=resultFixture(hiltonQuery);hilton.scan.catalogHotels=1;
 const hiltonCounts=resultFixture(hiltonQuery);hiltonCounts.scan.candidateHotels=0;hiltonCounts.scan.scannedHotels=1;
 for(const candidate of [incomplete,contradictory,legacy])assert.throws(()=>validateHotelResult(candidate,ihgQuery),{code:'SITE_CHANGED',step:'hotel-capture-counts'});
 for(const candidate of [hilton,hiltonCounts])assert.throws(()=>validateHotelResult(candidate,hiltonQuery),{code:'SITE_CHANGED',step:'hotel-capture-counts'});
});

test('IHG result validation binds unique finite hotel distances to the requested boundary and catalog cap', () => {
 const query:import('../src/types.js').HotelQuery={source:'ihg',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
 const capturedAt='2026-10-02T18:00:15.000Z',offer:import('../src/types.js').HotelOffer={id:'cash',payment:'cash',rateCode:'FLEX',rateName:'Flexible',productLabel:'Flexible',rooms:[{code:'KING',name:'King',quantity:1}],scope:{unit:'all_rooms_stay',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,eligibility:'eligible',cash:{currency:'USD',amount:100,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}};
 const hotel={code:'SYNTH',name:'Synthetic hotel',brand:'',address:'',currency:'USD' as const,availability:'OPEN',priceBasis:'unverified' as const,distanceKm:1,paymentCoverage:coverageFixture(),offers:[offer]};
 const good=resultFixture(query,[hotel],capturedAt);assert.doesNotThrow(()=>validateHotelResult(good,query));
 for(const mutate of [(value:any)=>value.hotels[0].distanceKm=Infinity,(value:any)=>value.hotels[0].distanceKm=48.28033,(value:any)=>delete value.hotels[0].distanceKm]){const copy=structuredClone(good);mutate(copy);assert.throws(()=>validateHotelResult(copy,query),{code:'SITE_CHANGED',step:'hotel-capture-counts'});}
 const duplicate=resultFixture(query,[hotel,{...hotel}],capturedAt);assert.throws(()=>validateHotelResult(duplicate,query),{code:'SITE_CHANGED'});
 const capped=structuredClone(good);Object.assign(capped.scan,{candidateHotels:120,catalogHotels:120,matchingHotels:1,truncated:true});assert.doesNotThrow(()=>validateHotelResult(capped,query));
 capped.scan.truncated=false;assert.throws(()=>validateHotelResult(capped,query),{code:'SITE_CHANGED',step:'hotel-capture-counts'});
});
