import assert from 'node:assert/strict';
import test from 'node:test';
import {validatePriceEvidence} from '../src/result.js';
import {attestHotelResult} from '../src/providers/marriott/evidence.js';
import {renderHotels,validateHotelResult} from '../src/search.js';
import type {HotelAccountProvenance,HotelPriceEvidence,HotelQuery} from '../src/types.js';
import {coverageFixture,resultFixture} from './fixtures/result.js';

const query:HotelQuery={source:'marriott',profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
const before='2026-10-02T18:00:00.000Z',capturedAt='2026-10-02T18:00:15.000Z',after='2026-10-02T18:01:00.000Z';
function fixture():{raw:HotelPriceEvidence;provenance:HotelAccountProvenance}{
 const raw:HotelPriceEvidence={query,criteria:{maxDistanceKm:48.28032},capturedAt,cached:false,notes:[{code:'marriott-query-proof',detail:'Destination, dates and occupancy verified.'}],paymentCoverage:coverageFixture(),hotels:[{code:'marriott-miami',name:'Example Miami Hotel',brand:'',address:'',currency:'USD',distanceKm:1,paymentCoverage:coverageFixture(),roomsCapturedAt:capturedAt,offers:[{id:'miami:cash',payment:'cash',rateCode:'nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}}]}],scan:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-pagination',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:48.28032}};
 const provenance:HotelAccountProvenance={method:'same-source-session-proof',source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'},provedBefore:before,provedAfter:after};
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
 const q={...query,source:'ihg' as const,profile:'synthetic'},empty=resultFixture(q,[{code:'EMPTY',name:'Unverified Hotel',brand:'',address:'',currency:'USD',paymentCoverage:coverageFixture(),offers:[]}],capturedAt);
 empty.scan.attempts.noVerifiedPrice=1;
 delete empty.hotels[0]!.roomsCapturedAt;
 assert.doesNotThrow(()=>validateHotelResult(empty,q));
 const rendered=renderHotels(empty,{});
 assert.match(rendered,/No verified offers meet the requested criteria within this scan; this is not proof of no hotel availability/);
 assert.doesNotMatch(rendered,/quotes undefined/);
});
test('retained criteria reject nulls, extra keys and malformed nested budgets',()=>{
 const q={...query,source:'ihg' as const},good=resultFixture(q);
 const invalid=[
  {limit:null},
  {roomLimit:null},
  {budgets:null},
  {budgets:{cash:null}},
  {budgets:{cash:{max:100,privateAmount:1}}},
  {budgets:{points:{program:'IHG One Rewards',max:1.5}}},
  {budgets:{points:{program:null,max:1000}}},
  {budgets:{points:{program:'IHG One Rewards'}}}
 ];
 for(const criteria of invalid)assert.throws(()=>validateHotelResult({...good,criteria} as any,q),{step:'hotel-criteria'});
 assert.doesNotThrow(()=>validateHotelResult({...good,criteria:{name:'Airport',brand:'Holiday Inn',maxDistanceKm:48.28032,limit:2,roomLimit:1,budgets:{cash:{min:0,max:200},points:{program:'IHG One Rewards',min:1000,max:20000}}}},q));
});
test('scan algebra and hotel distances are validated while derived presentation remains available',()=>{
 const q={...query,source:'ihg' as const,profile:'synthetic'},good=resultFixture(q);assert.match(renderHotels(good,{}),/selected 0; attempted 0/);
 const bad=structuredClone(good);bad.scan.catalog.withinDistance=1;assert.throws(()=>validateHotelResult(bad,q),{step:'hotel-capture-counts'});
 const hotel=resultFixture(q,[{code:'SYNTH',name:'Synthetic',brand:'',address:'',currency:'USD',distanceKm:1,paymentCoverage:coverageFixture(),offers:[]}]);assert.doesNotThrow(()=>validateHotelResult(hotel,q));
 const far=structuredClone(hotel);far.hotels[0]!.distanceKm=99;assert.throws(()=>validateHotelResult(far,q),{step:'hotel-capture-counts'});
});
test('attestation rejects empty or unknown Marriott provider evidence with normalized-offer',()=>{
 for(const providerEvidence of [{},{kind:'unknown'}]){
  const {raw,provenance}=fixture();
  raw.hotels[0]!.offers[0]!.providerEvidence=providerEvidence as never;
  assert.throws(()=>attestHotelResult(raw,provenance),(e:unknown)=>(e as {code?:string;step?:string}).code==='SITE_CHANGED'&&(e as {step?:string}).step==='normalized-offer');
 }
});
