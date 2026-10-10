import assert from 'node:assert/strict';
import test from 'node:test';
import {validatePriceEvidence} from '../src/result.js';
import {attestHotelResult,validHotelAccountAttestation} from '../src/providers/marriott/evidence.js';
import {renderHotels,validateHotelResult} from '../src/search.js';
import type {HotelAccountProvenance,HotelPriceEvidence,HotelQuery} from '../src/types.js';
import {coverageFixture,resultFixture} from './fixtures/result.js';

const query:HotelQuery={source:'marriott',profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
const before='2026-10-02T18:00:00.000Z',capturedAt='2026-10-02T18:00:15.000Z',after='2026-10-02T18:01:00.000Z';
function fixture():{raw:HotelPriceEvidence;provenance:HotelAccountProvenance}{
 const raw:HotelPriceEvidence={query,criteria:{maxDistanceKm:48.28032},capturedAt,cached:false,notes:[{code:'marriott-query-proof',detail:'Destination, dates and occupancy verified.'}],paymentCoverage:coverageFixture(),hotels:[{code:'marriott-miami',name:'Example Miami Hotel',brand:'',address:'',currency:'USD',distanceKm:1,paymentCoverage:coverageFixture(),roomsCapturedAt:capturedAt,offers:[{id:'miami:cash',payment:'cash',rateCode:'nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}}]}],scan:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-pagination'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:48.28032}};
 const provenance:HotelAccountProvenance={method:'same-source-identity-proof',source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'},bindingEstablishedAt:Date.parse(before)-1000,provedBefore:before,provedAfter:after};
 return {raw,provenance};
}
test('v8 attestation preserves independent evidence and adds a structured account note',()=>{
 const {raw,provenance}=fixture(),original=structuredClone(raw),result=attestHotelResult(raw,provenance);
 assert.equal(result.version,8);assert.equal(validHotelAccountAttestation(result,query),true);assert.deepEqual(raw,original);assert.notEqual(result.hotels,raw.hotels);
 assert.match(result.notes.find(note=>note.code==='account-proof')!.detail,/identity verified/);assert.doesNotMatch(JSON.stringify(result),/identityDigest|salt|rateAudience|"coverage"/);
 provenance.transport.profile='changed';raw.hotels[0]!.offers[0]!.cash!.amount=1;assert.equal(result.accountProvenance.transport.profile,'transport');assert.equal(result.hotels[0]!.offers[0]!.cash!.amount,179);
});
test('attestation rejects invalid proof windows and secret-bearing shapes',()=>{
 const {raw,provenance}=fixture(),good=attestHotelResult(raw,provenance);
 for(const mutate of [(r:any)=>r.version=7,(r:any)=>r.cached=true,(r:any)=>r.accountProvenance.profile='work',(r:any)=>r.accountProvenance.transport.token='secret',(r:any)=>r.accountProvenance.provedBefore='2026-10-02T18:02:00.000Z',(r:any)=>r.hotels[0].offers[0].capturedAt='2026-10-01T00:00:00.000Z']){const copy=structuredClone(good);mutate(copy);assert.equal(validHotelAccountAttestation(copy,query),false);}
});
test('common v8 boundary rejects derived legacy scan fields and free-form coverage',()=>{
 for(const source of ['ihg','hilton','marriott'] as const){const q={...query,source,profile:'synthetic'},good=resultFixture(q);assert.doesNotThrow(()=>validateHotelResult(good,q));const {version,accountContext,accountProvenance,...evidence}=good;assert.doesNotThrow(()=>validatePriceEvidence(evidence,q));for(const patch of [{coverage:'legacy'},{scan:{...good.scan,selectedHotels:0}},{scan:{...good.scan,attempts:{...good.scan.attempts,attempted:1}}}])assert.throws(()=>validateHotelResult({...good,...patch} as any,q));}
 const withHotel=resultFixture(query,[fixture().raw.hotels[0]!]);const legacy=structuredClone(withHotel) as any;legacy.hotels[0].offers[0].eligibility='eligible';assert.throws(()=>validatePriceEvidence(legacy,query));
});
test('scan algebra and hotel distances are validated while derived presentation remains available',()=>{
 const q={...query,source:'ihg' as const,profile:'synthetic'},good=resultFixture(q);assert.match(renderHotels(good,{}),/selected 0; attempted 0/);
 const bad=structuredClone(good);bad.scan.catalog.withinDistance=1;assert.throws(()=>validateHotelResult(bad,q),{step:'hotel-capture-counts'});
 const hotel=resultFixture(q,[{code:'SYNTH',name:'Synthetic',brand:'',address:'',currency:'USD',distanceKm:1,paymentCoverage:coverageFixture(),offers:[]}]);assert.doesNotThrow(()=>validateHotelResult(hotel,q));
 const far=structuredClone(hotel);far.hotels[0]!.distanceKm=99;assert.throws(()=>validateHotelResult(far,q),{step:'hotel-capture-counts'});
});
