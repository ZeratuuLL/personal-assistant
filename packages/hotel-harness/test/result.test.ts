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
 const raw:HotelPriceEvidence={query,criteria:{maxDistanceKm:48.28032},capturedAt,cached:false,notes:[{code:'marriott-query-proof',detail:'Destination, dates and occupancy verified.'}],paymentCoverage:coverageFixture(),hotels:[{code:'marriott-miami',name:'Example Miami Hotel',brand:'',address:'',currency:'USD',distanceKm:1,paymentCoverage:coverageFixture(),roomsCapturedAt:capturedAt,offers:[{id:'miami:cash',payment:'cash',rateCode:'nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:{unit:'per_room_night',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{},capturedAt,cash:{currency:'USD',amount:179,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}}]}],scan:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-pagination',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:48.28032}};
 const provenance:HotelAccountProvenance={method:'same-source-session-proof',source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'},provedBefore:before,provedAfter:after};
 return {raw,provenance};
}
test('v9 attestation preserves independent evidence and adds a structured session note',()=>{
 const {raw,provenance}=fixture(),original=structuredClone(raw),result=attestHotelResult(raw,provenance);
 assert.equal(result.version,9);assert.equal(result.accountContext,'session-verified');assert.equal(validHotelAccountAttestation(result,query),true);assert.deepEqual(raw,original);assert.notEqual(result.hotels,raw.hotels);
 assert.match(result.notes.find(note=>note.code==='account-proof')!.detail,/session verified/);assert.doesNotMatch(JSON.stringify(result),/identityDigest|salt|rateAudience|"coverage"|identity|bindingEstablishedAt/);
 provenance.transport.profile='changed';raw.hotels[0]!.offers[0]!.cash!.amount=1;assert.equal(result.accountProvenance.transport.profile,'transport');assert.equal(result.hotels[0]!.offers[0]!.cash!.amount,179);
});
test('attestation rejects invalid proof windows and secret-bearing shapes',()=>{
 const {raw,provenance}=fixture(),good=attestHotelResult(raw,provenance);
 for(const mutate of [(r:any)=>r.version=8,(r:any)=>r.accountContext='identity-verified',(r:any)=>r.accountProvenance.bindingEstablishedAt=1,(r:any)=>r.accountProvenance.method='same-source-identity-proof',(r:any)=>r.cached=true,(r:any)=>r.accountProvenance.profile='work',(r:any)=>r.accountProvenance.transport.token='secret',(r:any)=>r.accountProvenance.provedBefore='2026-10-02T18:02:00.000Z',(r:any)=>delete r.hotels[0].roomsCapturedAt,(r:any)=>r.hotels[0].offers[0].capturedAt='2026-10-01T00:00:00.000Z']){const copy=structuredClone(good);mutate(copy);assert.equal(validHotelAccountAttestation(copy,query),false);}
});
test('common v9 session provenance is closed by provider, cache state and exact shape; v8 identity results are refused',()=>{
 const marriott=resultFixture(query),ihgQuery={...query,source:'ihg' as const},hiltonQuery={...query,source:'hilton' as const};
 const ihg=resultFixture(ihgQuery),hiltonLive=resultFixture(hiltonQuery),hiltonCached={...resultFixture(hiltonQuery),cached:true,accountProvenance:{method:'profile-historical-capture' as const,source:'hilton' as const,profile:query.profile,capturedAt:'2026-10-02T00:00:00.000Z'}};
 for(const [result,q] of [[marriott,query],[ihg,ihgQuery],[hiltonLive,hiltonQuery],[hiltonCached,hiltonQuery]] as const)assert.doesNotThrow(()=>validateHotelResult(result,q));
 const invalid=[
  {...ihg,accountProvenance:{...marriott.accountProvenance,source:'ihg',profile:query.profile}},
  {...marriott,accountProvenance:{method:'in-operation-session-proof',source:'marriott',profile:query.profile,capturedAt:marriott.capturedAt}},
  {...ihg,cached:true,accountProvenance:{method:'profile-historical-capture',source:'ihg',profile:query.profile,capturedAt:ihg.capturedAt}},
  {...hiltonLive,accountProvenance:{...hiltonLive.accountProvenance,privateIdentity:'secret'}},
  {...hiltonCached,accountProvenance:{...hiltonCached.accountProvenance,capturedAt:'2026-10-02'}},
  {...marriott,accountProvenance:{...marriott.accountProvenance,transport:{source:'hilton',profile:null}}},
  {...marriott,accountProvenance:{...marriott.accountProvenance,provedAfter:'2026-10-01T23:59:59.000Z'}}
 ];
 for(const [index,result] of invalid.entries())assert.throws(()=>validateHotelResult(result as any,index===0||index===2?ihgQuery:index===3||index===4?hiltonQuery:query),{step:'hotel-account-attestation'});
 // An old version-8 identity-labelled result is never accepted as a new one.
 for(const [result,q] of [[hiltonLive,hiltonQuery],[ihg,ihgQuery]] as const)assert.throws(()=>validateHotelResult({...result,version:8,accountContext:'identity-verified',accountProvenance:{...result.accountProvenance,method:'in-operation-identity-proof'}} as any,q),{step:'hotel-account-attestation'});
});
test('IHG and Hilton child captures are canonical and bound to their account provenance capture',()=>{
 const at='2026-10-02T00:00:00.000Z';
 for(const [source,cached] of [['ihg',false],['hilton',false],['hilton',true]] as const){
  const q={...query,source,profile:'synthetic'},property:HotelPriceEvidence['hotels'][number]={code:'SYNTH',name:'Synthetic',brand:'',address:'',currency:'USD',roomsCapturedAt:at,paymentCoverage:coverageFixture(),offers:[{id:'cash',payment:'cash',rateCode:'FLEX',rateName:'Flexible',productLabel:'Flexible',rooms:[{code:'KING',name:'King room',quantity:1}],scope:{unit:'all_rooms_stay',occupancy:q.occupancy,checkIn:q.checkIn,checkOut:q.checkOut},cancellation:{},capturedAt:at,cash:{currency:'USD',amount:100,total:100,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified',charges:[],feeInformation:[]}}]};
  const live=resultFixture(q,[property],at),result=cached?{...live,cached:true,accountProvenance:{method:'profile-historical-capture' as const,source:'hilton' as const,profile:q.profile,capturedAt:at}}:live;
  assert.doesNotThrow(()=>validateHotelResult(result,q));
  for(const mutate of [(r:any)=>r.hotels[0].roomsCapturedAt='2026-10-02T00:00:01.000Z',(r:any)=>r.hotels[0].roomsCapturedAt='2026-10-02T00:00:00Z',(r:any)=>r.hotels[0].offers[0].capturedAt='2026-10-02T00:00:01.000Z',(r:any)=>r.hotels[0].offers[0].capturedAt='2026-10-02T00:00:00Z']){
   const copy=structuredClone(result);mutate(copy);assert.throws(()=>validateHotelResult(copy,q),{step:'hotel-account-attestation'});
  }
 }
});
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
test('attestation rejects empty or unknown Marriott provider evidence with normalized-offer',()=>{
 for(const providerEvidence of [{},{kind:'unknown'}]){
  const {raw,provenance}=fixture();
  raw.hotels[0]!.offers[0]!.providerEvidence=providerEvidence as never;
  assert.throws(()=>attestHotelResult(raw,provenance),(e:unknown)=>(e as {code?:string;step?:string}).code==='SITE_CHANGED'&&(e as {step?:string}).step==='normalized-offer');
 }
});
