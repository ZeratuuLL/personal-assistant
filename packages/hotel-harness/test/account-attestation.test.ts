import test from 'node:test';
import assert from 'node:assert/strict';
import {attestHotelResult,validHotelAccountAttestation} from '../src/account-attestation.js';
import {validateHotelResult} from '../src/search.js';
import {HotelError} from '../src/errors.js';
import type {HotelAccountProvenance,HotelResult} from '../src/types.js';

const before='2026-10-02T18:00:00.000Z',capturedAt='2026-10-02T18:00:15.000Z',after='2026-10-02T18:01:00.000Z';
function fixture(source:'hyatt'|'marriott'='hyatt'):{raw:HotelResult;provenance:HotelAccountProvenance}{
 const query={source,profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash' as const]};
 return {provenance:{method:'same-source-identity-proof',source,profile:'personal',transport:{source:'hilton',profile:'transport'},bindingEstablishedAt:Date.parse(before)-1000,provedBefore:before,provedAfter:after},raw:{
  version:6,accountContext:'identity-unverified',rateAudience:'unverified',query,capturedAt,cached:false,
  coverage:source==='hyatt'?'Destination, dates and occupancy verified. Identity and rate audience unverified. Stay totals and cancellation unverified.':'Public nightly-from cash only; identity and rate audience unverified. Taxes and fees unverified.',
  hotels:[{code:source+'-miami',name:'Example Miami Hotel',brand:'',address:'',currency:'USD',availability:'nightly rate displayed',priceBasis:'unverified',rooms:[],roomsCapturedAt:capturedAt,roomsCached:false,offers:[{
   id:'miami:cash',payment:'cash',rateCode:'nightly-from',rateName:'Displayed nightly-from',productLabel:'Displayed nightly cash',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},eligibility:'eligible',
  }]}],scan:{candidateHotels:1,scannedHotels:1,pricedHotels:1,eligibleHotels:1,scanLimit:10,truncated:false,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:0},
 }};
}
for(const source of ['hyatt','marriott'] as const)test(`${source} account attestation preserves quote limits and copies raw observations`,()=>{
 const {raw,provenance}=fixture(source),original=structuredClone(raw),result=attestHotelResult(raw,provenance);
 assert.equal(result.version,7);assert.equal(result.accountContext,'identity-verified');assert.equal(result.rateAudience,'unverified');assert.equal(validHotelAccountAttestation(result,raw.query),true);
 assert.deepEqual(raw,original);assert.deepEqual(result.hotels,raw.hotels);assert.notEqual(result.hotels,raw.hotels);assert.notEqual(result.accountProvenance,provenance);
 assert.match(result.coverage,/Account identity verified for personal before and after retrieval; member\/public rate audience unverified\./);
 assert.doesNotMatch(result.coverage,/[Ii]dentity and rate audience unverified/);assert.match(result.coverage,/[Rr]ate audience unverified/);
 assert.match(result.coverage,source==='hyatt'?/Stay totals and cancellation unverified/:/Taxes and fees unverified/);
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
  ['missing provenance',r=>delete r.accountProvenance],['wrong method',r=>r.accountProvenance.method='browser-signed-in'],['wrong source',r=>r.accountProvenance.source='marriott'],['wrong profile',r=>r.accountProvenance.profile='work'],
  ['wrong query profile',r=>r.query.profile='work'],['wrong query source',r=>r.query.source='marriott'],['transport source',r=>r.accountProvenance.transport.source='hyatt'],['invalid transport profile',r=>r.accountProvenance.transport.profile='../other'],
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

test('inclusive proof boundaries cover separate cash and points captures and room enrichment',()=>{
 const {raw,provenance}=fixture();raw.query.payments=['cash','points'];raw.capturedAt=after;
 raw.hotels[0]!.offers![0]!.capturedAt=before;raw.hotels[0]!.roomsCapturedAt=after;
 raw.scan!.candidateHotels=null;raw.scan!.scannedHotels=null;raw.scan!.captures=[{payment:'cash',candidateHotels:1,scannedHotels:1,truncated:false,capturedAt:before},{payment:'points',candidateHotels:1,scannedHotels:1,truncated:false,capturedAt:after}];
 provenance.bindingEstablishedAt=Date.parse(before);
 assert.equal(validHotelAccountAttestation(attestHotelResult(raw,provenance),raw.query),true);
 raw.hotels=[];delete raw.scan;assert.equal(validHotelAccountAttestation(attestHotelResult(raw,provenance),raw.query),true);
});

test('attestation builder refuses re-attestation and never repairs invalid raw evidence',()=>{
 const {raw,provenance}=fixture(),good=attestHotelResult(raw,provenance);
 for(const candidate of [good,{...raw,version:5},{...raw,cached:true},{...raw,rateAudience:'member'},{...raw,accountProvenance:undefined},{...raw,salt:'secret'},{...raw,capturedAt:'2026-10-01T00:00:00.000Z'}]){
  assert.throws(()=>attestHotelResult(candidate as HotelResult,provenance),error=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step==='hotel-account-attestation');
 }
});

test('ordinary result validation rejects raw price evidence and invalid account provenance',()=>{
 const {raw,provenance}=fixture();
 assert.throws(()=>validateHotelResult(raw,raw.query),{code:'SITE_CHANGED'});
 const verified=attestHotelResult(raw,provenance);
 for(const result of [{...verified,accountProvenance:undefined},{...verified,accountProvenance:{...provenance,profile:'work'}}])assert.throws(()=>validateHotelResult(result,raw.query),{code:'SITE_CHANGED'});
});
