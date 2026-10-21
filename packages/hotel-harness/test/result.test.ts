import assert from 'node:assert/strict';
import test from 'node:test';
import {validatePriceEvidence} from '../src/result.js';
import type {HotelAccountProvenance,HotelPriceEvidence,HotelQuery} from '../src/types.js';
import {coverageFixture,resultFixture} from './fixtures/result.js';

const query:HotelQuery={source:'marriott',profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
const before='2026-10-02T18:00:00.000Z',capturedAt='2026-10-02T18:00:15.000Z',after='2026-10-02T18:01:00.000Z';
function fixture():{raw:HotelPriceEvidence;provenance:HotelAccountProvenance}{
 const raw:HotelPriceEvidence={query,criteria:{maxDistanceKm:48.28032},capturedAt,cached:false,notes:[{code:'marriott-query-proof',detail:'Destination, dates and occupancy verified.'}],paymentCoverage:coverageFixture(),hotels:[{code:'marriott-miami',name:'Example Miami Hotel',brand:'',address:'',currency:'USD',distanceKm:1,paymentCoverage:coverageFixture(),roomsCapturedAt:capturedAt,offers:[{id:'miami:cash',payment:'cash',rateCode:'nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}}]}],scan:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-pagination',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:48.28032}};
 const provenance:HotelAccountProvenance={method:'same-source-session-proof',source:'marriott',profile:'personal',provedBefore:before,provedAfter:after};
 return {raw,provenance};
}
test('hotels with offers require a canonical capture while empty offer rows do not overclaim',()=>{
 for(const source of ['ihg','hilton','marriott'] as const){
  const q={...query,source,profile:'synthetic'},good=resultFixture(q,[fixture().raw.hotels[0]!],capturedAt);
  const missing=structuredClone(good);delete missing.hotels[0]!.roomsCapturedAt;
  assert.throws(()=>validatePriceEvidence(missing,q));
  const noncanonical=structuredClone(good);noncanonical.hotels[0]!.roomsCapturedAt='2026-10-02T18:00:15Z';
  assert.throws(()=>validatePriceEvidence(noncanonical,q));
 }
});
