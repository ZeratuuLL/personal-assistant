import {hotelConnectionFixture,hotelHost,writePrivateJSON} from './fixtures/host.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test,{ type TestContext } from 'node:test';
import { createHotelHost,HotelHostError,type HotelHost } from '../../browser-extension/src/hotel/host.js';
import type { HiltonNativePriceQuote } from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { priceResultMatchesRequest,type HiltonPriceRequest,type HiltonPriceResult } from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import type { HotelAccountRequest,HotelAccountResult } from '../../browser-extension/src/hotel/protocol.js';
import { type Connection } from '../../browser-extension/src/install.js';
import { type HotelBrowserBinding } from '../src/browser-connection.js';
import {offerEligibility} from '../src/offers.js';
import { HotelError } from '../src/errors.js';
import { hiltonPriceFailureStep,searchHiltonOrdinary } from '../src/providers/hilton/search.js';
import {hiltonResult} from '../src/providers/hilton/normalize.js';
import { renderHotels } from '../src/search.js';
import type { HotelQuery,SearchCriteria } from '../src/types.js';
import { authenticatedFixture } from './fixtures/result.js';

// Synthetic private Sessions roots and injected hosts only. No install, listener,
// browser, provider, credential, or device-profile action occurs in this suite.
// Sessions retains its normal profile lock implementation against temporary data.
const query:HotelQuery={source:'hilton',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
const options={timeout:20000};
function fixture(t:TestContext,configured=true,bound=true){
 const {root,sessions,directory,bridge,connection}=hotelConnectionFixture(t,{profile:query.profile,port:32123,configured,legacySettings:true});
 const binding:HotelBrowserBinding={version:1,source:'hilton',profile:query.profile,extensionId:connection.extensionId,establishedAt:1,salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
 const bindingFile=path.join(bridge,'account.json'),cacheDirectory=path.join(directory,'.hotel-cache','hilton-native');
 if(configured&&bound)writePrivateJSON(bindingFile,binding);
 const cacheFiles=()=>fs.existsSync(cacheDirectory)?fs.readdirSync(cacheDirectory).map(name=>path.join(cacheDirectory,name)):[];
 return {root,sessions,directory,bridge,connection,binding,bindingFile,cacheDirectory,cacheFiles};
}
type Fixture=ReturnType<typeof fixture>;
function successful(request:HiltonPriceRequest,feesVerified=true):HiltonPriceResult {
 assert.deepEqual(request.query.payments,['cash'],'this service fixture only quotes its requested cash strategies');
 const quotes:HiltonNativePriceQuote[]=[true,false].map(refundable=>({payment:'cash',strategy:refundable?'cash-refundable':'cash-nonrefundable',ctyhocn:'SYNTHHX',
  checkIn:request.query.checkIn,checkOut:request.query.checkOut,occupancy:structuredClone(request.query.occupancy),scope:'all_rooms_stay',
  rooms:request.query.occupancy.map(room=>({roomTypeCode:'KING',roomTypeName:'Synthetic king room',ratePlanCode:refundable?'FLEX':'ADVANCE',ratePlanName:refundable?'Room-only flexible':'Room-only advance',adults:room.adults,childAges:[...room.childAges]})),
  cash:{currency:request.query.currency,totalMinor:refundable?34567:32000,totalMajor:refundable?345.67:320,currencyExponent:2,taxes:45,serviceCharges:0,mandatoryFees:feesVerified?'verified':'unverified',serviceChargeDetails:[]},
  points:0,cancellation:{refundable,descriptions:[refundable?'Selected flexible guarantee.':'Selected advance guarantee.']},
 }));
 const requestCount=2*(2*request.query.occupancy.length+1);
 const result:HiltonPriceResult={kind:'hotel-prices-v2',status:'complete',phase:'completed',proof:structuredClone(request.expected),query:structuredClone(request.query),observedAt:Date.now(),resolvedDestination:'Synthetic City, Test Region',
  hotels:[{code:'SYNTHHX',name:'Synthetic Hilton',brand:'Hampton',address:'1 Synthetic Street',open:true,reservationEnabled:true,distanceKm:1,
   prices:{status:'complete',phase:'completed',requestCount,cacheOrigin:'existing',quotes,coverage:[{strategy:'cash-refundable',status:'quoted'},{strategy:'cash-nonrefundable',status:'quoted'}]}}],
  scan:{catalog:{hotels:4,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-defined',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},maxDistanceKm:request.maxDistanceKm},requestCount,bounded:true,nativeFailure:null,accountStage:null};
 assert.equal(priceResultMatchesRequest(result,request),true,'the synthetic successful host result must satisfy the actual protocol');
 return result;
}
test('Hilton protocol accepts known-distance matches outside the requested radius',()=>{
 const request:HiltonPriceRequest={source:'hilton',profile:'synthetic',action:'search-prices-v2',expected:{salt:'b'.repeat(64),identityDigest:'c'.repeat(64)},query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,occupancy:query.occupancy,currency:query.currency,payments:['cash']},maxDistanceKm:10,name:null,brand:null};
 const result=successful(request);result.scan.catalog.hotels=2;result.scan.catalog.matching=2;
 assert.equal(result.scan.catalog.withinDistance,1,'the other known-distance match is outside the radius');
 assert.equal(priceResultMatchesRequest(result,request),true);
});
function refusal(request:HiltonPriceRequest,status:HiltonPriceResult['status']):HiltonPriceResult {
 const result:HiltonPriceResult={kind:'hotel-prices-v2',status,phase:status==='cleanup-failed'?'cleanup':status==='signed-out'?'initial-account':'pricing',proof:structuredClone(request.expected),query:structuredClone(request.query),observedAt:Date.now(),resolvedDestination:null,
  hotels:[],scan:{catalog:{hotels:0,matching:0,withinDistance:0,distanceUnknown:0,extent:'provider-defined',stopReason:'completed'},attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed'},maxDistanceKm:request.maxDistanceKm},requestCount:0,bounded:true,nativeFailure:null,accountStage:null};
 assert.equal(priceResultMatchesRequest(result,request),true,'the refusal fixture must reach the service status mapping');return result;
}
function hostDouble(behavior:{check?:(request:HotelAccountRequest,signal:AbortSignal)=>Promise<HotelAccountResult>|HotelAccountResult;search?:(request:HiltonPriceRequest,signal:AbortSignal)=>Promise<HiltonPriceResult>|HiltonPriceResult;wait?:()=>void|Promise<void>;close?:()=>void|Promise<void>}={}){
 const events:string[]=[],requests:HiltonPriceRequest[]=[],checks:HotelAccountRequest[]=[],connections:Pick<Connection,'port'|'token'|'extensionId'>[]=[],signals:AbortSignal[]=[];
 const host=hotelHost({
  async run(request,signal){events.push('check');checks.push(structuredClone(request));signals.push(signal);assert.equal(request.action,'check');const result=await (behavior.check?behavior.check(request,signal):{status:'signed-out'} as HotelAccountResult);return result.loginObservation?result:{...result,loginObservation:{version:1,rows:[],truncated:false}};},

  async wait(signal){events.push('wait');signals.push(signal);await behavior.wait?.();},
  async search(request,signal){events.push('search');requests.push(structuredClone(request));signals.push(signal);return behavior.search?behavior.search(request,signal):successful(request);},
  async close(){events.push('close');await behavior.close?.();},
 });
 const hostFactory:typeof createHotelHost=async connection=>{events.push('host');connections.push(structuredClone(connection));return host;};
 return {hostFactory,events,requests,checks,connections,signals};
}
const search=(f:Fixture,host:ReturnType<typeof hostDouble>,criteria:SearchCriteria&{refresh?:boolean;signal?:AbortSignal}={},q=query,recover:()=>Promise<void>=async()=>{assert.fail('Unexpected credential recovery');})=>searchHiltonOrdinary(q,criteria,{sessions:f.sessions,hostFactory:host.hostFactory,recover});
const denied=(promise:Promise<unknown>,code:HotelError['code'])=>assert.rejects(promise,error=>error instanceof HotelError&&error.code===code);

test('normal search dispatches one bound native host request, closes before publication and writes a private cache',options,async t=>{
 const f=fixture(t),bindingBefore=fs.readFileSync(f.bindingFile,'utf8'),signal=new AbortController().signal;
 const host=hostDouble({close(){assert.deepEqual(f.cacheFiles(),[],'cache publication must happen only after host close');}});
 const criteria={name:'Synthetic',brand:'Hampton',maxDistanceKm:48.28032,limit:1,roomLimit:1,budgets:{cash:{max:400}},signal};
 const output=await search(f,host,criteria);
 const {source,profile,...nativeQuery}=query;
 assert.deepEqual(host.requests,[{source:'hilton',profile,action:'search-prices-v2',expected:{salt:f.binding.salt,identityDigest:f.binding.identityDigest},query:nativeQuery,maxDistanceKm:48.28032,name:'Synthetic',brand:'Hampton'}]);
 assert.deepEqual(host.events,['host','wait','search','close']);assert.deepEqual(host.connections,[f.connection]);assert.ok(host.signals.every(value=>value===signal));
 assert.equal(output.cached,false);assert.equal(output.hotels[0]?.offers?.length,2);
 assert.deepEqual(output.hotels[0]?.offers?.map(offer=>offer.cash?.total),[345.67,320]);assert.equal(output.scan.attempts.attempted,1);assert.equal(output.scan.catalog.hotels,4);assert.equal(output.scan.catalog.extent,'provider-defined');
 assert.equal(output.paymentCoverage?.cash.status,'available');assert.equal(output.paymentCoverage?.points.status,'not-requested');assert.ok(output.notes.some(note=>note.code==='hilton-room-coverage'));
 const link=new URL(output.hotels[0]!.roomLink!);assert.equal(link.searchParams.get('arrivalDate'),query.checkIn);assert.equal(link.searchParams.get('displayCurrency'),'USD');
 for(const privateValue of [f.binding.salt,f.binding.identityDigest,f.connection.token])assert.equal(JSON.stringify(output).includes(privateValue),false);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),bindingBefore);assert.equal(f.cacheFiles().length,1);
 assert.match(path.basename(f.cacheFiles()[0]!),/^[a-f0-9]{64}\.json$/);assert.equal(fs.statSync(f.cacheDirectory).mode&0o777,0o700);assert.equal(fs.statSync(f.cacheFiles()[0]!).mode&0o777,0o600);
 assert.equal(JSON.parse(fs.readFileSync(f.cacheFiles()[0]!,'utf8')).kind,'hotel-prices-v2');
});

test('a valid cache avoids host creation while reevaluating current budgets and display limits',options,async t=>{
 const f=fixture(t),firstHost=hostDouble();await search(f,firstHost);
 assert.equal(firstHost.requests[0]?.maxDistanceKm,48.28032);assert.equal(firstHost.requests[0]?.name,null);assert.equal(firstHost.requests[0]?.brand,null);
 const file=f.cacheFiles()[0]!,before=fs.readFileSync(file,'utf8'),cachedHost=hostDouble();
 const output=await search(f,cachedHost,{limit:1,roomLimit:1,budgets:{cash:{max:300}}});
 assert.deepEqual(cachedHost.events,[]);assert.equal(output.cached,true);
 assert.ok(output.hotels[0]!.offers!.every(offer=>offerEligibility(offer,{budgets:{cash:{max:300}}})==='over-budget'));assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('changed binding and changed native request each invalidate cache rather than reusing another context',options,async t=>{
 const f=fixture(t),host=hostDouble();await search(f,host);const initial=f.cacheFiles()[0]!;
 const rebound={...f.binding,salt:'d'.repeat(64),identityDigest:'e'.repeat(64),establishedAt:2};writePrivateJSON(f.bindingFile,rebound);
 const afterBinding=await search(f,host);assert.equal(afterBinding.cached,false);assert.deepEqual(host.requests[1]?.expected,{salt:rebound.salt,identityDigest:rebound.identityDigest});assert.equal(f.cacheFiles().length,2);assert.ok(fs.existsSync(initial));
 const multiroom={...query,occupancy:[{adults:3,childAges:[]}]};const changed=await search(f,host,{},multiroom);
 assert.equal(changed.cached,false);assert.equal(host.requests[2]?.query.occupancy[0]?.adults,3);assert.equal(changed.hotels[0]?.offers?.[0]?.rooms[0]?.quantity,1);assert.equal(f.cacheFiles().length,3);
 const narrowed=await search(f,host,{name:'Synthetic',maxDistanceKm:16.09344});assert.equal(narrowed.cached,false);assert.equal(host.requests[3]?.name,'Synthetic');assert.equal(host.requests[3]?.maxDistanceKm,16.09344);assert.equal(f.cacheFiles().length,4);
 const cached=await search(f,host,{name:'Synthetic',maxDistanceKm:16.09344});assert.equal(cached.cached,true);assert.equal(host.requests.length,4);
});

test('expired, future-dated, malformed and mismatched cache records cause a fresh host read',options,async t=>{
 const f=fixture(t),host=hostDouble();await search(f,host);const file=f.cacheFiles()[0]!;
 for(const corrupt of [(raw:HiltonPriceResult)=>{raw.observedAt=Date.now()-900001;},(raw:HiltonPriceResult)=>{raw.observedAt=Date.now()+60000;},(raw:HiltonPriceResult)=>{raw.proof.identityDigest='f'.repeat(64);},(raw:HiltonPriceResult)=>{raw.query.destination='Other Synthetic City';}]){
  const raw=JSON.parse(fs.readFileSync(file,'utf8')) as HiltonPriceResult;corrupt(raw);writePrivateJSON(file,raw);
  const before=host.requests.length;assert.equal((await search(f,host)).cached,false);assert.equal(host.requests.length,before+1);assert.equal(f.cacheFiles().length,1);
 }
 fs.writeFileSync(file,'{ invalid synthetic cache');assert.equal((await search(f,host)).cached,false);
 assert.equal(host.requests.length,6);assert.equal(f.cacheFiles().length,1);
});

test('missing setup, missing binding and unsupported children are rejected before host creation',options,async t=>{
 const missing=fixture(t,false),host=hostDouble();await denied(search(missing,host),'HOTEL_BROWSER_SETUP_REQUIRED');assert.deepEqual(host.events,[]);assert.deepEqual(missing.cacheFiles(),[]);
 const unbound=fixture(t,true,false),unboundHost=hostDouble();await denied(search(unbound,unboundHost),'HOTEL_ACCOUNT_CONNECT_REQUIRED');assert.deepEqual(unboundHost.events,[]);assert.deepEqual(unbound.cacheFiles(),[]);
 const children={...query,occupancy:[{adults:2,childAges:[7]}]};await denied(search(missing,host,{},children),'INVALID_OCCUPANCY');assert.deepEqual(host.events,[]);assert.equal(fs.existsSync(path.join(missing.sessions.root,'.locks')),false,'children and missing setup fail before taking a profile lock');
});

test('cached prices cannot bypass a removed binding',options,async t=>{
 const f=fixture(t);await search(f,hostDouble());const saved=fs.readFileSync(f.cacheFiles()[0]!,'utf8');
 fs.rmSync(f.bindingFile);const host=hostDouble();await denied(search(f,host),'HOTEL_ACCOUNT_CONNECT_REQUIRED');assert.deepEqual(host.events,[]);assert.equal(fs.readFileSync(f.cacheFiles()[0]!,'utf8'),saved);
});

test('a binding changed while the host closes discards otherwise valid prices before cache publication',options,async t=>{
 const f=fixture(t),changed={...f.binding,identityDigest:'f'.repeat(64)};
 const host=hostDouble({close(){writePrivateJSON(f.bindingFile,changed);}});await denied(search(f,host),'PROFILE_MISMATCH');
 assert.deepEqual(host.events,['host','wait','search','close']);assert.deepEqual(f.cacheFiles(),[]);assert.deepEqual(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')),changed);
});

test('provider refusals close the host and retain their distinct errors without caching',options,async t=>{
 const f=fixture(t),before=fs.readFileSync(f.bindingFile,'utf8');
 for(const [status,code] of [['access-denied','ACCESS_DENIED'],['identity-mismatch','IDENTITY_MISMATCH'],['challenge','VERIFICATION_REQUIRED'],['rate-limited','ACCESS_DENIED'],['cleanup-failed','HOTEL_CLEANUP_FAILED']] as const){
  const host=hostDouble({search:request=>refusal(request,status)});await denied(search(f,host),code);assert.deepEqual(host.events,['host','wait','search','close']);assert.deepEqual(f.cacheFiles(),[]);assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 }
});

test('catalog network progress survives only as a closed diagnostic step',()=>{
 for(const catalogProgress of ['fetch-sent','response-received'] as const){
  const raw={...refusal({source:'hilton',profile:'fixture',action:'search-prices-v2',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash']},maxDistanceKm:48.28032,name:null,brand:null},'network-error'),phase:'catalog' as const,catalogProgress};
  assert.equal(hiltonPriceFailureStep(raw),`hilton-catalog-${catalogProgress}`);
 }
});

test('catalog failures survive only as a closed diagnostic step',()=>{
 const req:HiltonPriceRequest={source:'hilton',profile:'fixture',action:'search-prices-v2',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash']},maxDistanceKm:48.28032,name:null,brand:null};
 const raw={...refusal(req,'site-changed'),phase:'catalog' as const,catalogFailure:'environment-contract' as const};
 assert.equal(hiltonPriceFailureStep(raw),'hilton-catalog-environment-contract');
 const continuity={...raw,catalogProgress:'fetch-sent' as const,catalogFailure:'continuity-late-pending' as const,catalogLanding:'same-route-new-document' as const};
 assert.equal(hiltonPriceFailureStep(continuity),'hilton-catalog-fetch-sent-continuity-late-pending-landing-same-route-new-document');
});

test('malformed host results fail after close with no cache or binding mutation',options,async t=>{
 const f=fixture(t),before=fs.readFileSync(f.bindingFile,'utf8');
 const edits:((raw:any)=>void)[]=[raw=>{raw.proof.identityDigest='f'.repeat(64);},raw=>{raw.query.checkOut='2099-11-27';},raw=>{raw.hotels[0].prices.quotes[0].cash.currency='EUR';},raw=>{raw.requestCount++;},raw=>{raw.scan.catalog.extra=1;},raw=>{raw.scan.attempts.attempted=0;},raw=>{raw.plannedHotels=1;},raw=>{raw.privatePayload='PRIVATE_SYNTHETIC_RESPONSE';},raw=>{delete raw.accountStage;}];
 for(const edit of edits){const host=hostDouble({search(request){const raw=successful(request);edit(raw);return raw;}});
  await denied(search(f,host),'UNEXPECTED_RESPONSE');assert.deepEqual(host.events,['host','wait','search','close']);assert.deepEqual(f.cacheFiles(),[]);assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 }
});

test('host wait/search/close failures always clean up and prevent cache publication',options,async t=>{
 const f=fixture(t);
 for(const [phase,reason,code] of [['wait','connection-required','HOTEL_BROWSER_CONNECTION_REQUIRED'],['search','cancelled','LOGIN_CANCELLED'],['close','cleanup-failed','HOTEL_CLEANUP_FAILED']] as const){
  const host=hostDouble({[phase]:()=>{throw new HotelHostError(reason);}});await denied(search(f,host),code);
  assert.deepEqual(host.events,phase==='wait'?['host','wait','close']:['host','wait','search','close']);assert.deepEqual(f.cacheFiles(),[]);
 }
});

test('forced refresh never silently falls back to an earlier valid cached result after refusal',options,async t=>{
 const f=fixture(t);await search(f,hostDouble());const file=f.cacheFiles()[0]!,before=fs.readFileSync(file,'utf8');
 const rejected=hostDouble({search:request=>refusal(request,'access-denied')});await denied(search(f,rejected,{refresh:true}),'ACCESS_DENIED');
 assert.deepEqual(rejected.events,['host','wait','search','close']);assert.equal(fs.readFileSync(file,'utf8'),before);assert.equal(f.cacheFiles().length,1);
 const refreshed=hostDouble();assert.equal((await search(f,refreshed,{refresh:true})).cached,false);assert.equal(refreshed.requests.length,1);
});

test('uncertain mandatory fees stay budget-unverified on fresh and cached service results',options,async t=>{
 const f=fixture(t),host=hostDouble({search:request=>successful(request,false)});
 const first=await search(f,host,{budgets:{cash:{max:100}}});assert.equal(first.cached,false);
 assert.ok(first.hotels[0]!.offers!.every(offer=>offer.cash?.total===undefined&&offerEligibility(offer,{budgets:{cash:{max:100}}})==='budget-unverified'));assert.deepEqual(first.hotels[0]!.offers!.map(offer=>offer.cash?.amount),[345.67,320]);
 const second=await search(f,host,{budgets:{cash:{min:1000}}});assert.equal(second.cached,true);assert.equal(host.requests.length,1);assert.ok(second.hotels[0]!.offers!.every(offer=>offerEligibility(offer,{budgets:{cash:{min:1000}}})==='budget-unverified'));
});

test('positive signed-out session releases host and profile lock, recovers once and repeats the full request fresh',options,async t=>{
 const f=fixture(t);let recovered=0;
 const host=hostDouble({search:request=>recovered?successful(request):({...refusal(request,'signed-out'),phase:'initial-account'})});
 const criteria={name:'Synthetic',brand:'Hampton',maxDistanceKm:48.28032,limit:1,budgets:{cash:{max:400}}};
 const output=await search(f,host,criteria,query,async()=>{
  assert.deepEqual(host.events,['host','wait','search','check','close']);assert.deepEqual(f.cacheFiles(),[]);
  await f.sessions.locked('hilton',query.profile,async()=>{recovered++;});
  // A newly written valid cache cannot replace the required fresh original call.
  const cached=hostDouble();await search(f,cached,criteria);
 });
 assert.equal(recovered,1);assert.equal(output.cached,false);assert.equal(host.requests.length,2);
 assert.deepEqual(host.requests[1],host.requests[0]);assert.equal(host.checks.length,1);assert.deepEqual(host.events,['host','wait','search','check','close','host','wait','search','close']);
 for(const secret of [f.connection.token,f.binding.salt,f.binding.identityDigest])assert.equal(JSON.stringify(output).includes(secret),false);
});

test('a second signed-out result fails after one recovery and no further attempt',options,async t=>{
 const f=fixture(t);
 let recoveries=0;
 const host=hostDouble({search:request=>refusal(request,'signed-out')});
 await denied(search(f,host,{},query,async()=>{recoveries++;}),'RECOVERY_FAILED');
 assert.equal(recoveries,1);assert.equal(host.requests.length,2);assert.equal(host.checks.length,1);assert.deepEqual(f.cacheFiles(),[]);
});

test('unobservable native metadata never authorizes preflight, credentials or human fallback',options,async t=>{
 const f=fixture(t),host=hostDouble({search:request=>({...refusal(request,'timeout'),phase:'initial-account',accountStage:'native-session-missing'})});let recoveries=0;
 await denied(search(f,host,{},query,async()=>{recoveries++;}),'NETWORK_ERROR');
 assert.equal(recoveries,0);assert.equal(host.checks.length,0);assert.equal(host.requests.length,1);assert.deepEqual(f.cacheFiles(),[]);
});

test('changed connection or binding after recovery is PROFILE_MISMATCH before any resumed host',options,async t=>{
 for(const field of ['token','port','extensionDirectory','identityDigest','removed-binding'] as const)await t.test(field,async child=>{
  const f=fixture(child),host=hostDouble({search:request=>refusal(request,'signed-out')});let calls=0;
  await denied(search(f,host,{},query,async()=>{
   calls++;
   if(field==='removed-binding')fs.rmSync(f.bindingFile);
   else if(field==='identityDigest')writePrivateJSON(f.bindingFile,{...f.binding,identityDigest:'f'.repeat(64)});
   else {const next={...f.connection,[field]:field==='token'?'f'.repeat(64):field==='port'?32124:'other-extension'};
    if(field==='extensionDirectory')fs.mkdirSync(path.join(f.bridge,next.extensionDirectory),{mode:0o700});
    writePrivateJSON(path.join(f.bridge,'connection.json'),next);}
  }),'PROFILE_MISMATCH');
  assert.equal(calls,1);assert.equal(host.requests.length,1);assert.deepEqual(f.cacheFiles(),[]);
 });
});

test('general error codes and contradictory failures never create recovery context',options,async t=>{
 const f=fixture(t);let recoveries=0;
 for(const code of ['SIGNED_OUT','HOTEL_SESSION_UNAVAILABLE'] as const){
  const host=hostDouble({search:()=>{throw new HotelError(code,'native-session-missing');}});
  await denied(search(f,host,{},query,async()=>{recoveries++;}),code);
 }
 for(const status of ['access-denied','network-error','cleanup-failed','identity-mismatch','challenge'] as const){
  const host=hostDouble({search:request=>({...refusal(request,status),phase:'initial-account',accountStage:'native-session-missing'})});
  await assert.rejects(search(f,host,{},query,async()=>{recoveries++;}));
 }
 assert.equal(recoveries,0);
});

test('staged identifier and password pages stop before preflight or credential recovery',options,async t=>{
 for(const accountStage of ['sdk-missing-stable-identifier-form','sdk-missing-stable-password-form'] as const)await t.test(accountStage,async child=>{
  const f=fixture(child),host=hostDouble({search:request=>({...refusal(request,'signed-out'),phase:'initial-account',accountStage})});let recoveries=0;
  await denied(search(f,host,{},query,async()=>{recoveries++;}),'CREDENTIAL_RECOVERY_UNAVAILABLE');
  assert.equal(recoveries,0);assert.equal(host.checks.length,0);assert.deepEqual(host.events,['host','wait','search','close']);
 });
});

test('helper failure and cancellation do not resume search, and context stays out of errors',options,async t=>{
 const f=fixture(t),host=hostDouble({search:request=>refusal(request,'signed-out')});
 await denied(search(f,host,{},query,async()=>{throw new HotelError('CREDENTIAL_REJECTED');}),'CREDENTIAL_REJECTED');assert.equal(host.requests.length,1);
 const controller=new AbortController(),cancelled=hostDouble({search:request=>refusal(request,'signed-out')});
 await denied(search(f,cancelled,{signal:controller.signal},query,async()=>{controller.abort();}),'LOGIN_CANCELLED');assert.equal(cancelled.requests.length,1);
});

test('recovery failure retains its finite entry stage without exporting private context',options,async t=>{
 const f=fixture(t);
 for(const recoveryStep of [undefined,'hilton-recovery-response']){
  let attempts=0;
  const host=hostDouble({search:request=>({...refusal(request,'signed-out'),phase:'initial-account'})});
  await assert.rejects(search(f,host,{},query,async()=>{attempts++;throw new HotelError('CREDENTIAL_ACCESS_DENIED',recoveryStep);}),error=>{
   assert.ok(error instanceof HotelError);assert.equal(error.code,'CREDENTIAL_ACCESS_DENIED');
   assert.equal(error.step,recoveryStep??'hilton-initial-account');
   for(const secret of [f.connection.token,f.binding.salt,f.binding.identityDigest])assert.equal(JSON.stringify(error).includes(secret),false);
   return true;
  });
  assert.equal(attempts,1);assert.deepEqual(host.events,['host','wait','search','check','close']);assert.equal(host.requests.length,1);assert.deepEqual(f.cacheFiles(),[]);
 }
});

test('the resumed request preserves its original query and filters across caller mutations',options,async t=>{
 const f=fixture(t),q=structuredClone(query),criteria={name:'Synthetic',maxDistanceKm:48.28032,budgets:{cash:{max:400}}};let recovered=false;
 const host=hostDouble({search:request=>recovered?successful(request):refusal(request,'signed-out')});
 const result=await search(f,host,criteria,q,async()=>{recovered=true;q.destination='Changed';q.occupancy[0]!.adults=4;criteria.name='Changed';criteria.budgets.cash.max=1;});
 assert.deepEqual(host.requests[0],host.requests[1]);assert.equal(result.query.destination,query.destination);assert.ok(result.hotels[0]!.offers.some(offer=>offerEligibility(offer,result.criteria)==='eligible'));
});

function authenticatedCheck(request:HotelAccountRequest):HotelAccountResult {
 assert.equal(request.action,'check');
 return {status:'authenticated',proof:structuredClone(request.expected),confirmation:null};
}
test('session preflight reuses the held host and lock, skips credentials, and resumes the original search past a new cache',options,async t=>{
 const f=fixture(t),prior=fs.readFileSync(f.bindingFile,'utf8'),q=structuredClone(query),criteria={name:'Synthetic',maxDistanceKm:48.28032,budgets:{cash:{max:400}}};
 let searches=0,closed=0,recoveries=0;
 const host=hostDouble({
  search(request){return ++searches===1?{...refusal(request,'signed-out'),phase:'initial-account'}:successful(request);},
  async check(request){
   assert.deepEqual(host.events,['host','wait','search','check']);
   await denied(f.sessions.locked('hilton',query.profile,async()=>{}),'PROFILE_BUSY');
   assert.deepEqual(request,{source:'hilton',profile:query.profile,action:'check',expected:{salt:f.binding.salt,identityDigest:f.binding.identityDigest}});
   q.destination='Changed';q.occupancy[0]!.adults=4;criteria.name='Changed';criteria.budgets.cash.max=1;
   return authenticatedCheck(request);
  },
  close(){
   closed++;
   if(closed===1){
    assert.deepEqual(f.cacheFiles(),[]);
    // Simulate a concurrent valid cache publication after the initial failure.
    const request=host.requests[0]!,key=createHash('sha256').update(JSON.stringify([6,JSON.stringify(f.binding),request])).digest('hex');
    fs.mkdirSync(f.cacheDirectory,{recursive:true,mode:0o700});writePrivateJSON(path.join(f.cacheDirectory,key+'.json'),successful(request));
   }
  },
 });
 const output=await search(f,host,criteria,q,async()=>{recoveries++;throw new HotelError('CREDENTIAL_ACCESS_DENIED');});
 assert.equal(recoveries,0);assert.equal(closed,2);assert.equal(output.cached,false);assert.equal(output.query.destination,query.destination);assert.ok(output.hotels[0]!.offers.some(offer=>offerEligibility(offer,output.criteria)==='eligible'));
 assert.deepEqual(host.requests[1],host.requests[0]);assert.equal(host.checks.length,1);assert.deepEqual(host.connections,[f.connection,f.connection]);
 assert.deepEqual(host.events,['host','wait','search','check','close','host','wait','search','close']);assert.equal(fs.readFileSync(f.bindingFile,'utf8'),prior);
 for(const secret of [f.connection.token,f.binding.salt,f.binding.identityDigest])assert.equal(JSON.stringify(output).includes(secret),false);
});

test('a reused session lost before fresh prices reports session unavailable without recovery or another preflight',options,async t=>{
  const f=fixture(t);let recoveries=0;
  const host=hostDouble({search:request=>refusal(request,'signed-out'),check:authenticatedCheck});
  await assert.rejects(search(f,host,{},query,async()=>{recoveries++;}),error=>{
   assert.ok(error instanceof HotelError);assert.equal(error.code,'HOTEL_SESSION_UNAVAILABLE');assert.equal(error.step,'hilton-session-reuse-lost');
   for(const secret of [f.connection.token,f.binding.salt,f.binding.identityDigest])assert.equal(JSON.stringify(error).includes(secret),false);
   return true;
  });
  assert.equal(recoveries,0);assert.equal(host.requests.length,2);assert.equal(host.checks.length,1);assert.equal(host.events.filter(event=>event==='close').length,2);assert.deepEqual(f.cacheFiles(),[]);
});

test('preflight terminal failures and malformed authentication never reach credentials or fresh prices',options,async t=>{
 const cases:[string,(request:HotelAccountRequest)=>HotelAccountResult,HotelError['code']][]=[
  ['timeout',()=>({status:'timeout'}),'LOGIN_TIMEOUT'],
  ['timeout with missing stage',()=>({status:'timeout',stage:'native-session-missing'}),'LOGIN_TIMEOUT'],
  ['unknown page',()=>({status:'site-changed',stage:'sdk-missing'}),'SESSION_UNKNOWN'],
  ['identity mismatch',()=>({status:'identity-mismatch'}),'IDENTITY_MISMATCH'],
  ['access refusal',()=>({status:'access-denied'}),'ACCESS_DENIED'],
  ['network failure',()=>({status:'network-error'}),'NETWORK_ERROR'],
  ['cancelled',()=>({status:'cancelled'}),'LOGIN_CANCELLED'],
  ['cleanup failure',()=>({status:'cleanup-failed'}),'HOTEL_CLEANUP_FAILED'],
  ['browser missing',()=>({status:'browser-required'}),'HOTEL_BROWSER_CONNECTION_REQUIRED'],
  ['permission missing',()=>({status:'permission-required'}),'HOTEL_BROWSER_PERMISSION_REQUIRED'],
  ['wrong proof',request=>({...authenticatedCheck(request),proof:{salt:'d'.repeat(64),identityDigest:'f'.repeat(64)}}),'UNEXPECTED_RESPONSE'],
  ['attach confirmation',request=>({...authenticatedCheck(request),confirmation:'d'.repeat(64)}),'UNEXPECTED_RESPONSE'],
  ['extra payload',request=>({...authenticatedCheck(request),privatePayload:'synthetic'} as unknown as HotelAccountResult),'UNEXPECTED_RESPONSE'],
  ['missing proof',()=>({status:'authenticated',confirmation:null} as HotelAccountResult),'UNEXPECTED_RESPONSE'],
 ];
 for(const [name,check,code] of cases)await t.test(name,async child=>{
  const f=fixture(child),prior=fs.readFileSync(f.bindingFile,'utf8'),host=hostDouble({search:request=>refusal(request,'signed-out'),check});let recoveries=0;
  await denied(search(f,host,{},query,async()=>{recoveries++;}),code);
  assert.equal(recoveries,0);assert.deepEqual(host.events,['host','wait','search','check','close']);assert.deepEqual(f.cacheFiles(),[]);assert.equal(fs.readFileSync(f.bindingFile,'utf8'),prior);
 });
});

test('preflight continuity and cancellation are enforced on both sides of the held-host check',options,async t=>{
 for(const phase of ['before','after'] as const)for(const change of ['binding','connection','removed','cancel'] as const)await t.test(phase+' '+change,async child=>{
  const f=fixture(child),controller=new AbortController();let recoveries=0;
  const mutate=()=>{
   if(change==='binding')writePrivateJSON(f.bindingFile,{...f.binding,establishedAt:2});
   else if(change==='connection')writePrivateJSON(path.join(f.bridge,'connection.json'),{...f.connection,port:32124});
   else if(change==='removed')fs.rmSync(f.bindingFile);
   else controller.abort();
  };
  const host=hostDouble({search(request){if(phase==='before')mutate();return refusal(request,'signed-out');},check(request){if(phase==='after')mutate();return authenticatedCheck(request);}});
  await denied(search(f,host,{signal:controller.signal},query,async()=>{recoveries++;}),change==='cancel'?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
  assert.equal(recoveries,0);assert.equal(host.requests.length,1);assert.equal(host.checks.length,phase==='before'?0:1);assert.equal(host.events.at(-1),'close');assert.deepEqual(f.cacheFiles(),[]);
 });
});

test('preflight throws and close failures are terminal on both reused and still-missing paths',options,async t=>{
 for(const path of ['check-throw','reused-close','missing-close'] as const)await t.test(path,async child=>{
  const f=fixture(child);let recoveries=0;
  const host=hostDouble({search:request=>refusal(request,'signed-out'),check(request){if(path==='check-throw')throw new HotelHostError('timeout');return path==='reused-close'?authenticatedCheck(request):{status:'signed-out'};},close(){if(path!=='check-throw')throw new HotelHostError('cleanup-failed');}});
  await denied(search(f,host,{},query,async()=>{recoveries++;}),path==='check-throw'?'LOGIN_TIMEOUT':'HOTEL_CLEANUP_FAILED');
  assert.equal(recoveries,0);assert.deepEqual(host.events,['host','wait','search','check','close']);assert.deepEqual(f.cacheFiles(),[]);
 });
});

test('context changes and cancellation during close prevent reused continuation and missing-session credential handoff',options,async t=>{
 for(const reused of [true,false])for(const cancel of [true,false])await t.test((reused?'reused':'missing')+(cancel?' cancelled':' context changed'),async child=>{
  const f=fixture(child),controller=new AbortController();let recoveries=0;
  const host=hostDouble({search:request=>refusal(request,'signed-out'),check:request=>reused?authenticatedCheck(request):{status:'signed-out'},async close(){await Promise.resolve();if(cancel)controller.abort();else writePrivateJSON(f.bindingFile,{...f.binding,establishedAt:2});}});
  await denied(search(f,host,{signal:controller.signal},query,async()=>{recoveries++;}),cancel?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
  assert.equal(recoveries,0);assert.deepEqual(host.events,['host','wait','search','check','close']);assert.deepEqual(f.cacheFiles(),[]);
 });
});

test('optional mixed failure is cached with exact payment scope and useful component error prose',options,async t=>{
 const f=fixture(t),allPayments:HotelQuery={...query,payments:['cash','points','cash_points']};
 const host=hostDouble({search(request){
  const cashRequest:HiltonPriceRequest={...request,query:{...request.query,payments:['cash']}};
  const raw=successful(cashRequest),prices=raw.hotels[0]!.prices;
  raw.query=structuredClone(request.query);raw.status='partial';raw.scan.catalog.matching=3;raw.scan.catalog.withinDistance=3;raw.scan.attempts.stopReason='provider-failure';prices.status='partial';prices.requestCount=10;raw.requestCount=10;
  prices.quotes.push({...structuredClone(prices.quotes[0]!),payment:'points',strategy:'points',cash:{...prices.quotes[0]!.cash,totalMinor:0,totalMajor:0,taxes:0},points:90000});
  prices.coverage.push({strategy:'points',status:'quoted'},{strategy:'cash_points',status:'unverified',reason:'graphql-errors'});
  assert.equal(priceResultMatchesRequest(raw,request),true);return raw;
 }});
 const output=await search(f,host,{},allPayments);assert.equal(output.cached,false);assert.equal(output.hotels[0]!.offers!.length,3);assert.equal(output.hotels[0]!.roomsError,undefined);
 assert.equal(output.paymentCoverage!.cash_points.status,'unverified');assert.equal(output.paymentCoverage!.cash_points.failureCount,1);assert.match(output.paymentCoverage!.cash_points.detail!,/request could not be verified \(graphql-errors\)/);
 assert.equal(output.scan.catalog.withinDistance,3);assert.equal(f.cacheFiles().length,1);
 const cachedHost=hostDouble(),cached=await search(f,cachedHost,{},allPayments);assert.equal(cached.cached,true);assert.deepEqual(cachedHost.events,[]);assert.deepEqual(cached.paymentCoverage,output.paymentCoverage);
 const cashHost=hostDouble();assert.equal((await search(f,cashHost)).cached,false);assert.equal(cashHost.requests.length,1,'different requested payments cannot reuse partial scope');
});
test('structural availability reasons reach the CLI error step and create no cache',options,async t=>{
 for(const [phase,reason] of [['shop-availability','shop-avail-missing'],['shop-availability','shop-avail-type'],['shop-availability','currency-missing'],['shop-availability','currency-mismatch'],['shop-availability','room-types-missing'],['shop-availability','room-types-type'],['room-rates','room-types-count'],['room-rates','room-type-mismatch'],['room-rates','room-rates-type']] as const){
  const f=fixture(t),host=hostDouble({search(request){const raw=refusal(request,'site-changed');raw.nativeFailure={status:'query-unverified',phase,reason};return raw;}});
  await assert.rejects(search(f,host),error=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step===`hilton-pricing-query-unverified-${phase}-${reason}`);
  assert.deepEqual(f.cacheFiles(),[]);
 }
});
test('mixed-only contract failure keeps its finite reason in the normal actionable error and creates no cache',options,async t=>{
 const f=fixture(t),host=hostDouble({search(request){const raw=refusal(request,'site-changed');raw.nativeFailure={status:'query-unverified',phase:'mixed-totals',reason:'graphql-errors'};return raw;}});
 await assert.rejects(search(f,host,{}, {...query,payments:['cash_points']}),error=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step==='hilton-pricing-query-unverified-mixed-totals-graphql-errors');
 assert.deepEqual(host.events,['host','wait','search','close']);assert.deepEqual(f.cacheFiles(),[]);
});

test('validated normalization diagnostics survive partial caching with and without completed quotes',options,async t=>{
 for(const keepCash of [true,false]){
  const f=fixture(t),q:HotelQuery={...query,occupancy:[{adults:3,childAges:[]}],payments:['cash','points','cash_points']};
  const host=hostDouble({search(request){
   const raw=successful({...request,query:{...request.query,payments:['cash']}}),prices=raw.hotels[0]!.prices;
   raw.query=structuredClone(request.query);raw.status='partial';prices.status='partial';prices.requestCount=15;raw.requestCount=15;
   prices.quotes=keepCash?[prices.quotes[1]!]:[];prices.coverage=[{strategy:'cash-refundable',status:'unverified',validationReason:'cancellation'},keepCash?{strategy:'cash-nonrefundable',status:'quoted'}:{strategy:'cash-nonrefundable',status:'unverified',validationReason:'cancellation'},{strategy:'points',status:'unverified',validationReason:'room-metadata'},{strategy:'cash_points',status:'unverified',validationReason:'base-award-unverified'}];
   if(!keepCash)raw.scan.attempts.failed=1;
   assert.equal(priceResultMatchesRequest(raw,request),true);return raw;
  }});
  const live=await search(f,host,{},q);assert.equal(live.cached,false);assert.equal(live.hotels[0]!.offers!.length,keepCash?1:0);assert.equal(live.hotels[0]!.roomsError,keepCash?undefined:'partial at completed');
  assert.match(live.paymentCoverage!.points.detail!,/room-metadata/);assert.match(live.paymentCoverage!.cash_points.detail!,/base-award-unverified/);assert.equal(f.cacheFiles().length,1);
  const cacheHost=hostDouble(),cached=await search(f,cacheHost,{},q);assert.equal(cached.cached,true);assert.deepEqual(cacheHost.events,[]);assert.deepEqual(cached.paymentCoverage,live.paymentCoverage);assert.equal(cached.hotels[0]!.offers!.length,keepCash?1:0);
 }
});

test('bounded selection and cancellation evidence persists only in the normal validated private raw cache',options,async t=>{
 const f=fixture(t),q:HotelQuery={...query,occupancy:[{adults:3,childAges:[]}],payments:['cash','points','cash_points']};
 const cancellation={kind:'cancellation' as const,desiredRefundable:true,aggregateRefundable:false,selectedRefundable:[true],nonRefundable:true,isAfterCxlDeadline:false};
 const selection={kind:'room-selection' as const,failingIndex:0,selected:[{roomTypeCode:'KING',ratePlanCode:'AWARD'}],returned:[{roomTypeCode:'KING',ratePlanCode:'CHANGED',nestedRoomTypeCode:'KING',nestedRatePlanCode:'CHANGED'}]};
 const host=hostDouble({search(request){
  const raw=successful({...request,query:{...request.query,payments:['cash']}}),prices=raw.hotels[0]!.prices;raw.query=structuredClone(request.query);raw.status='partial';prices.status='partial';prices.quotes=[prices.quotes[1]!];
  prices.coverage=[{strategy:'cash-refundable',status:'unverified',validationReason:'cancellation',validationEvidence:cancellation},{strategy:'cash-nonrefundable',status:'quoted'},{strategy:'points',status:'unverified',validationReason:'room-selection',validationEvidence:selection},{strategy:'cash_points',status:'unverified',validationReason:'base-award-unverified'}];
  assert.equal(priceResultMatchesRequest(raw,request),true);return raw;
 }});
 const first=await search(f,host,{},q);assert.equal(first.hotels[0]!.offers!.length,1);assert.doesNotMatch(JSON.stringify(first),/validationEvidence|CHANGED|selectedRefundable/);assert.equal(f.cacheFiles().length,1);
 const cachedRaw=JSON.parse(fs.readFileSync(f.cacheFiles()[0]!,'utf8')) as HiltonPriceResult;assert.equal(fs.statSync(f.cacheFiles()[0]!).mode&0o777,0o600);assert.deepEqual(cachedRaw.hotels[0]!.prices.coverage[0]!.validationEvidence,cancellation);assert.deepEqual(cachedRaw.hotels[0]!.prices.coverage[2]!.validationEvidence,selection);
 const cacheHost=hostDouble(),cached=await search(f,cacheHost,{},q);assert.equal(cached.cached,true);assert.deepEqual(cacheHost.events,[]);assert.deepEqual(cached.paymentCoverage,first.paymentCoverage);assert.doesNotMatch(JSON.stringify(cached),/validationEvidence|CHANGED|selectedRefundable/);
});

test('revision-1 to revision-4 native captures cannot bypass the per-room allocation guarantee or room and cancellation fallbacks',options,async t=>{
 for(const revision of [1,2,3,4]){
 const f=fixture(t),first=hostDouble();await search(f,first);
 const currentFile=f.cacheFiles()[0]!,saved=fs.readFileSync(currentFile,'utf8');
 // Previously shipped native captures lack the current allocation guarantee.
 // Even structurally valid cash-only responses must be read again at revision3.
 const legacyKey=createHash('sha256').update(JSON.stringify([revision,JSON.stringify(f.binding),first.requests[0]])).digest('hex');
 const legacyFile=path.join(f.cacheDirectory,legacyKey+'.json');fs.renameSync(currentFile,legacyFile);
 const freshHost=hostDouble(),fresh=await search(f,freshHost);
 assert.equal(fresh.cached,false);assert.deepEqual(freshHost.events,['host','wait','search','close']);
 assert.equal(fs.readFileSync(legacyFile,'utf8'),saved,'old private state is preserved, not migrated into a trusted capture');
 assert.equal(f.cacheFiles().length,2);const cachedHost=hostDouble();
 assert.equal((await search(f,cachedHost)).cached,true);assert.deepEqual(cachedHost.events,[]);
 }
});

test('per-hotel payment lines expose a missing strategy beside an available payment, and aggregate detail names its hotel',()=>{
 const request:HiltonPriceRequest={source:'hilton',profile:query.profile,action:'search-prices-v2',expected:{salt:'b'.repeat(64),identityDigest:'c'.repeat(64)},query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,occupancy:structuredClone(query.occupancy),currency:query.currency,payments:['cash']},maxDistanceKm:48.28032,name:null,brand:null};
 const raw=successful(request),prices=raw.hotels[0]!.prices;
 prices.quotes=prices.quotes.filter(quote=>quote.strategy==='cash-nonrefundable');prices.coverage[0]!.status='unavailable';prices.status='partial';raw.status='partial';
 const result=hiltonResult(query,raw,{});
 assert.equal(result.paymentCoverage!.cash.status,'available');assert.match(result.paymentCoverage!.cash.detail!,/^Synthetic Hilton: /);
 assert.equal(result.hotels[0]!.offers!.length,1,'no refundable offer is synthesized');
 const text=renderHotels(authenticatedFixture(result),{});
 assert.match(text,/\n  Payments for this hotel: cash available \(.*cash-refundable: none in examined room types; cash-nonrefundable: quoted/);
 assert.doesNotMatch(text,/checked-unavailable/);
});

test('retrieval and final-account signed-out failures never initiate credential recovery',options,async t=>{
 for(const phase of ['pricing','final-account'] as const){
  const f=fixture(t),host=hostDouble({search:request=>({...refusal(request,'signed-out'),phase})});let recoveries=0;
  await assert.rejects(searchHiltonOrdinary(query,{refresh:true},{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),{code:'SIGNED_OUT'});
  assert.equal(recoveries,0);assert.equal(host.checks.length,0);assert.equal(f.cacheFiles().length,0);assert.equal(host.events.at(-1),'close');
 }
});
