import { offerEvidenceHooks } from '../src/provider-definitions.js';
import { marriottFixture } from './fixtures/marriott-public.js';
import {offerEligibility,validateOffer} from '../src/offers.js';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test,{ type TestContext } from 'node:test';
import { createHotelHost,HotelHostError,type HotelHost } from '../../browser-extension/src/hotel/host.js';
import { marriottPublicPriceLimit,marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPriceResult } from '../../browser-extension/src/hotel/providers/marriott/protocol.js';
import { HotelError } from '../src/errors.js';
import { renderOffer } from '../src/offers.js';
import { marriottPublicRouteName,readMarriottPublicRoute,setupMarriottPublicRoute } from '../src/providers/marriott/state.js';
import { validateMarriottOffer as validateProviderOffer } from '../src/providers/marriott/evidence.js';
import { marriottRoomCode } from '../src/providers/marriott/room-offers.js';
import { searchMarriottOrdinary } from '../src/providers/marriott/search.js';
import { normalizeMarriottPublicPrices } from '../src/providers/marriott/normalize.js';
import { marriottAccountBindingName,readMarriottAccountBinding } from '../src/providers/marriott/state.js';
import { validatePriceEvidence as validateCommonPriceEvidence } from '../src/result.js';
import { validateMarriottEvidence } from '../src/providers/marriott/evidence.js';
const validatePriceEvidence: typeof validateCommonPriceEvidence = (result, query) => { validateCommonPriceEvidence(result, query); validateMarriottEvidence(result, query); };
import { filterHotels,hotelJSON,renderHotels,validateHotelResult } from '../src/search.js';
import { Sessions } from '../src/session.js';
import type { HotelOffer,HotelQuery } from '../src/types.js';
import { authenticatedFixture } from './fixtures/result.js';
import { observedAloftOmitted,observedAloftRoomName,observedAloftRoomRows,observedRewardRoomName,observedRewardRoomRows,observedRoomName,observedRoomRows } from './marriott-room-rows.fixture.js';
function validateMarriottOffer(offer:HotelOffer,query:HotelQuery):void {validateOffer(offer,query);validateProviderOffer(offer,query);}
const q:HotelQuery={source:'marriott',profile:'personal',destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
// Every direct request (cash, points or both) carries the rate-landing step; card points
// are paused, so no ordinary request carries points. The main-site fallback keeps the
// rate landing and room points (v29) on its own verified cash document.
// The default query wants cash and points, so its direct request also asks for room points;
// a cash-only query never does.
const defaultMaxDistanceKm=48.28032,propertyCode='MIAJW';
const notesText=(value:{notes:{detail:string}[]})=>value.notes.map(note=>note.detail).join(' ');
const directRequest:MarriottPublicPriceRequest={source:'marriott',profile:q.profile,action:'search-public-prices-direct-v1',query:{destination:q.destination,checkIn:q.checkIn,checkOut:q.checkOut,adults:2},maxDistanceKm:defaultMaxDistanceKm,name:null,brand:null,rates:true,roomPoints:true};
const {rates:_rates,roomPoints:_roomPoints,...plainRequest}=directRequest,cashRequest:MarriottPublicPriceRequest={...plainRequest,rates:true},fallbackRequest:MarriottPublicPriceRequest={...directRequest,action:'search-public-prices-v1'};
// Serialized into the bundled CLI fixture below, so it stays self-contained.
function response(req:MarriottPublicPriceRequest):MarriottPublicPriceResult {return {kind:req.action==='search-public-prices-direct-v1'?'marriott-public-prices-direct-v1':'marriott-public-prices-v1',source:'marriott',profile:req.profile,query:req.query,status:'ready',diagnostic:null,resolvedDestination:req.action==='search-public-prices-direct-v1'?null:req.query.destination,choices:[],page:{status:'ready',destinationProof:'verified',ratesParsed:true,readiness:{destination:'visible',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1},properties:[{name:'JW Marriott Miami',amount:401,reference:'https://www.marriott.com/search/availabilityCalendar.mi',propertyCode:'MIAJW',distanceKm:2.4,sourcePage:1}],failures:[{reason:'name-ambiguous',count:1}],candidateCount:3,propertyCount:1,pagination:{from:1,to:3,total:3,page:1,terminal:true,firstDistanceKm:2.4,lastDistanceKm:2.4},coverage:{catalog:{hotels:3,matching:3,withinDistance:1,distanceUnknown:1,extent:'provider-pagination',stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:req.maxDistanceKm},observedAt:Date.now()},detailScope:{rates:req.rates===true,roomPoints:req.roomPoints===true},attempts:req.rates?{attempted:1,noVerifiedPrice:1,failed:0,stopReason:'completed'}:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'not-requested'},details:[{propertyCode:'MIAJW',...(req.rates?{rates:{status:'unverified' as const,reason:'link-not-found' as const,landing:null}}:{}),...(req.roomPoints?{roomPoints:{status:'unverified' as const,reason:'rates-not-reached' as const}}:{})}]};}
function withPrimaryDetail(out:MarriottPublicPriceResult,patch:Record<string,unknown>):MarriottPublicPriceResult{return {...out,details:out.details.map((detail,index)=>index===0?{...detail,...patch}:detail)};}
// A non-ready result can only carry the cash-not-ready rates and room points reasons.
const unready=(out:MarriottPublicPriceResult):MarriottPublicPriceResult=>({...out,page:null,attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed'},details:[]});
function proofFailure(out:MarriottPublicPriceResult,status:'query-unverified'|'pricing-unavailable'='query-unverified'):MarriottPublicPriceResult {
 const parsed=status==='pricing-unavailable';
 return {...out,status,diagnostic:{stage:'price-read',selection:null,directSettling:null,priceRead:null},attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed'},details:[],page:{...out.page!,status,destinationProof:parsed?'verified':'missing',ratesParsed:parsed,readiness:{destination:parsed?'visible':'absent',destinationHint:parsed,rateHint:false,wait:'expired',waitMs:30000,passes:2,window:'ordinary'},properties:[],failures:parsed?[{reason:'name-ambiguous',count:2}]:[],candidateCount:parsed?3:0,propertyCount:0,pagination:{from:0,to:parsed?3:0,total:parsed?3:0,page:parsed?1:0,terminal:true,firstDistanceKm:null,lastDistanceKm:null},coverage:{...out.page!.coverage,catalog:{...out.page!.coverage.catalog,hotels:parsed?3:0,matching:parsed?3:0,withinDistance:0,distanceUnknown:parsed?3:0},catalogPrices:{priced:0}}}};
}
function staticShell(req:MarriottPublicPriceRequest=directRequest):MarriottPublicPriceResult {
 const failed=proofFailure(response(req));
 return {...failed,page:{...failed.page!,initialResponseStatus:200,readiness:{...failed.page!.readiness,waitMs:8000,window:'short'},failures:[]},diagnostic:{stage:'price-read',selection:null,directSettling:null,priceRead:null}};
}
function readObservation(message:string,expected:MarriottPublicPriceResult,t:TestContext,freshTimestamp=false):string {
 const file=message.match(/Public-price diagnostic: (.+?\/observation\.json)(?: |$)/)?.[1];assert.ok(file,message);
 const raw=fs.readFileSync(file,'utf8'),saved=JSON.parse(raw);if(freshTimestamp){assert.ok(saved.page.observedAt<=Date.now()&&saved.page.observedAt>=Date.now()-60000);expected={...expected,page:{...expected.page!,observedAt:saved.page.observedAt}};}assert.deepEqual(saved,expected);assert.ok(marriottPublicPricesMatch(saved,directRequest));assert.equal(raw,JSON.stringify(expected));assert.ok(Buffer.byteLength(raw)<=marriottPublicPriceLimit);assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));return file;
}
function fixture(t:TestContext){
 const {root,sessions,bridge,connection}=marriottFixture(t);
 let calls=0,closed=0,waits=0;const controller=new AbortController(),hooks={response},requests:MarriottPublicPriceRequest[]=[];
 const impossible=async()=>{assert.fail('No credential, account, discovery, legacy price or developer operation allowed');};
 const host:HotelHost={wait:async()=>{waits++;},close:async()=>{closed++;},marriottPublicPrices:async req=>{calls++;requests.push(structuredClone(req));return hooks.response(req);},run:impossible,recover:impossible,search:impossible,};
 const accountEvents:string[]=[];
 const hostFactory:typeof createHotelHost=async c=>{
  assert.deepEqual(c,connection);let proof=false;
  return {...host,marriottAccountProof:async request=>{if(!proof){proof=true;waits--;accountEvents.push('wait');}accountEvents.push('proof');assert.equal(request.source,'marriott');assert.equal(request.profile,'personal');return {kind:'marriott-account-proof-v1',source:'marriott',profile:request.profile,outcome:'authenticated',stage:'complete',elapsedMs:0,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:'b'.repeat(64)},cleanupComplete:true,branch:null,unavailable:null};},close:async()=>{if(proof)accountEvents.push('close');else await host.close();}};
 };
 return {root,sessions,bridge,hooks,hostFactory,requests,accountEvents,controller,counts:()=>({calls,closed,waits}),route:()=>setupMarriottPublicRoute('personal','hilton','transport',sessions),search:async(query=q,criteria={})=>{try{return await searchMarriottOrdinary(query,criteria,{sessions,hostFactory,credentials:impossible,recover:impossible,signal:controller.signal});}catch(error){if(error instanceof HotelError){const file=error.message.match(/Public-price diagnostic: (.+)$/)?.[1];if(file)t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));}throw error;}}};
}
const denied=(p:Promise<unknown>,code:HotelError['code'])=>assert.rejects(p,e=>e instanceof HotelError&&e.code===code);
test('ordinary direct search proves selected account before and after retrieval, and returns nightly offers without invented location resolution',async t=>{
 const f=fixture(t);await denied(f.search(),'MARRIOTT_PUBLIC_ROUTE_REQUIRED');assert.match(await f.route(),/existing ordinary Chrome installation hilton\/transport/);assert.deepEqual(readMarriottPublicRoute('personal',f.sessions),{version:1,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'}});
 const binding=fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),result=await f.search();validateHotelResult(result,q);assert.deepEqual(f.requests,[directRequest]);assert.deepEqual(result.query,q);assert.equal(Object.hasOwn(result,'resolvedDestination'),false);assert.match(notesText(result),/Provider-reported straight-line distance from the resolved destination/);assert.equal(result.version,8);assert.equal(result.accountContext,'identity-verified');assert.equal(result.cached,false);assert.equal(result.scan.catalog.hotels,3);assert.equal(result.scan.catalog.withinDistance,1);assert.equal(result.scan.maxDistanceKm,defaultMaxDistanceKm);assert.match(notesText(result),/name-ambiguous 1/);assert.equal(result.hotels[0]!.offers![0]!.cash!.total,undefined);assert.equal(result.hotels[0]!.offers![0]!.cash!.amount,401);assert.equal(result.hotels[0]!.distanceKm,2.4);assert.deepEqual(result.hotels[0]!.offers![0]!.rooms,[]);assert.deepEqual(result.hotels[0]!.offers![0]!.cancellation,{});assert.match(result.paymentCoverage!.points.detail!,/reward-room points attempted for 1 of 1 selected hotel/);assert.equal(result.paymentCoverage!.points.status,'unverified');assert.deepEqual(f.counts(),{calls:1,closed:1,waits:1});assert.deepEqual(f.accountEvents,['wait','proof','proof','close','wait','proof','close']);assert.equal(readMarriottAccountBinding('personal',f.sessions).binding.identityDigest,'b'.repeat(64));assert.equal(result.accountProvenance!.profile,'personal');assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),binding);assert.deepEqual(fs.readdirSync(f.sessions.directory('marriott','personal')).sort(),['.harness-profile.json',marriottPublicRouteName,marriottAccountBindingName].sort());
});
test('unsupported occupancy/currency/payment are rejected before route, connection or browser work',async t=>{
 const f=fixture(t);for(const [query,code] of [[{...q,occupancy:[{adults:2,childAges:[7]}]},'INVALID_OCCUPANCY'],[{...q,occupancy:[{adults:2,childAges:[]},{adults:1,childAges:[]}]},'INVALID_OCCUPANCY'],[{...q,currency:'EUR'},'CURRENCY_UNSUPPORTED'],[{...q,payments:['cash_points']},'PAYMENT_UNSUPPORTED'],[{...q,payments:['cash','cash_points']},'PAYMENT_UNSUPPORTED']] as const)await denied(f.search(query as HotelQuery),code);assert.deepEqual(f.counts(),{calls:0,closed:0,waits:0});assert.deepEqual(f.requests,[]);
});
test('ordinary Marriott searches honor selected target and shared transport locks',async t=>{
 const f=fixture(t);await f.route();await f.sessions.locked('hilton','transport',async()=>{await denied(f.search(),'PROFILE_BUSY');});await f.sessions.locked('marriott','personal',async()=>{await denied(f.search(),'PROFILE_BUSY');});
});
test('routes reject forged context, recursive transport, invalid modes and symlinks; host failures close without recovery',async t=>{
 const f=fixture(t);await f.route();const file=path.join(f.sessions.directory('marriott','personal'),marriottPublicRouteName),original=fs.readFileSync(file,'utf8');
 for(const route of [{version:1,source:'marriott',profile:'other',transport:{source:'hilton',profile:'transport'}},{version:1,source:'marriott',profile:'personal',transport:{source:'marriott',profile:'personal'}},{version:2,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'}},{version:1,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'},account:{}}]){fs.writeFileSync(file,JSON.stringify(route));await denied(f.search(),'HOTEL_BROWSER_STATE_INVALID');}
 fs.writeFileSync(file,original);fs.chmodSync(file,0o644);await denied(f.search(),'HOTEL_BROWSER_STATE_INVALID');fs.chmodSync(file,0o600);fs.unlinkSync(file);fs.symlinkSync(path.join(f.bridge,'account.json'),file);await denied(f.search(),'HOTEL_BROWSER_STATE_INVALID');fs.unlinkSync(file);fs.writeFileSync(file,original,{mode:0o600});
 f.hooks.response=req=>({...response(req),status:'destination-ambiguous',resolvedDestination:null,page:null,choices:['MiamiFL, USA','Miami FL, United States']});await assert.rejects(f.search(),e=>e instanceof HotelError&&e.code==='UNEXPECTED_RESPONSE'&&e.step===undefined);assert.equal(f.counts().closed,1);
 f.hooks.response=req=>({...response(req),profile:'wrong'});await denied(f.search(),'UNEXPECTED_RESPONSE');assert.equal(f.counts().closed,2);
});
test('invalid Marriott provider evidence is rejected by the result validator used by search and compare',async t=>{
 const f=fixture(t);await f.route();const result=await f.search(),offer=result.hotels[0]!.offers![0]!;
 const bad={...offer,providerEvidence:{kind:'room-rate-total' as const,totalLabel:'Total',feeStatement:'x',audienceLabel:'y'}} as unknown as HotelOffer;
 const withOffer=(value:HotelOffer)=>({...result,hotels:[{...result.hotels[0]!,offers:[value]},...result.hotels.slice(1)]});
 assert.throws(()=>validateHotelResult(withOffer(bad),q),(e:unknown)=>e instanceof HotelError&&e.code==='SITE_CHANGED');
 // Providers without evidence also reject any providerEvidence.
 assert.throws(()=>validateHotelResult(withOffer(offer),{...q,source:'hilton'}),HotelError);
});
test('nightly renderer/validator preserve empty room/cancellation facts and hard stay budgets exclude unknown totals',async t=>{
 const f=fixture(t);await f.route();const result=await f.search(),offer=result.hotels[0]!.offers![0]!;validateMarriottOffer(offer,q);const text=renderHotels(authenticatedFixture(result),{});assert.match(text,/Marriott \| Miami, FL, USA \| 2026-11-23 → 2026-11-26/);assert.match(text,/Provider-reported straight-line distance from the resolved destination/);assert.equal(result.hotels[0]!.distanceKm,2.4);assert.doesNotMatch(text,/Matched location:|MiamiFL, USA/);assert.match(text,/USD 401.00 per room\/night, from; final stay total unverified/);assert.match(text,/cancellation unverified/);assert.match(text,/Reference: https:\/\/www.marriott.com/);assert.doesNotMatch(text,/USD 1203|refundable|per stay/);assert.match(renderOffer(offer),/^Public nightly-from cash \| cash/);
 const budget=await f.search(q,{budgets:{cash:{max:2000}}});assert.equal(budget.hotels.flatMap(h=>h.offers).filter(o=>offerEligibility(o,budget.criteria)==='budget-unverified').length,1);assert.equal(filterHotels(authenticatedFixture(budget),{}).length,0);assert.equal(hotelJSON(authenticatedFixture(budget),{}).hotels.length,0);assert.equal(filterHotels(authenticatedFixture(result),{brand:'Marriott'}).length,0);assert.equal(filterHotels(authenticatedFixture(result),{name:'JW Marriott'}).length,1);
 assert.throws(()=>validateHotelResult({...result,version:5},q),HotelError);assert.throws(()=>validateHotelResult({...result,accountContext:'verified' as any},q),HotelError);assert.throws(()=>validateMarriottOffer({...offer,scope:{...offer.scope,unit:'all_rooms_stay'}},q),HotelError);assert.throws(()=>validateMarriottOffer(offer,{...q,source:'hilton'}),HotelError);
 assert.throws(()=>validateHotelResult({version:5,query:{...q,source:'ihg'},capturedAt:result.capturedAt,hotels:[],coverage:'legacy',cached:false},{...q,source:'ihg'}),HotelError);assert.throws(()=>validateHotelResult({...result,query:{...q,source:'hilton'}},{...q,source:'hilton'}),HotelError);
});
test('actual ordinary bundled CLI configures explicit route and delivers search/compare nightly-from JSON and text',async t=>{
 const f=fixture(t),file=path.join(f.root,'cli.mjs'),cwd=process.cwd(),sessionModule=path.join(cwd,'packages/hotel-harness/src/session.ts');
 const bundle=await build({entryPoints:['packages/hotel-harness/src/cli.ts'],bundle:true,write:false,format:'esm',platform:'node',target:'node22',packages:'external',logLevel:'silent',plugins:[{name:'synthetic-transport',setup(builder){
  builder.onResolve({filter:/config\.js$/},args=>path.resolve(path.dirname(args.importer),args.path)===path.join(cwd,'packages/flight-harness/src/config.js')?{path:'fixture-config',namespace:'fixture'}:undefined);
  builder.onResolve({filter:/(?:^|\/)session\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(cwd,'packages/hotel-harness/src/session.js')?{path:'fixture-sessions',namespace:'fixture'}:undefined);
  builder.onResolve({filter:/hotel\/host\.js$/},()=>({path:'fixture-host',namespace:'fixture'}));
  builder.onLoad({filter:/.*/,namespace:'fixture'},args=>args.path==='fixture-config'?{contents:`export const projectRoot=${JSON.stringify(cwd)},profilesDir=${JSON.stringify(f.sessions.root)},legacyProfilesDir=${JSON.stringify(path.join(cwd,'.data/browser-profiles'))},chromeExecutable='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';`,loader:'js'}:args.path==='fixture-sessions'?{contents:`export * from ${JSON.stringify(sessionModule)};import {Sessions as Base} from ${JSON.stringify(sessionModule)};export class Sessions extends Base {constructor(root=${JSON.stringify(f.sessions.root)}){super(root);}}`,loader:'ts',resolveDir:cwd}:{contents:`export class HotelHostError extends Error {constructor(reason){super(reason);this.reason=reason;}} export async function createHotelHost(){return {wait:async()=>{},close:async()=>{},marriottAccountProof:async req=>({kind:'marriott-account-proof-v1',source:'marriott',profile:req.profile,outcome:'authenticated',stage:'complete',elapsedMs:0,settleObservation:'exact-ready',proof:{salt:req.salt,identityDigest:'b'.repeat(64)},cleanupComplete:true,branch:null,unavailable:null}),marriottPublicPrices:async req=>{if(req.action!=='search-public-prices-direct-v1')throw new HotelHostError('invalid-response');const out=(${response.toString()})(req),status=process.env.MARRIOTT_FIXTURE_STATUS;if(status==='query-unverified'||status==='pricing-unavailable'||status==='invalid-proof'){const failed=(${proofFailure.toString()})(out,status==='pricing-unavailable'?status:'query-unverified');return status==='invalid-proof'?{...failed,page:{...failed.page,raw:'UNVALIDATED PRIVATE DATA'}}:failed;}if(status==='native-kind')return {...out,kind:'marriott-public-prices-v1',resolvedDestination:'MiamiFL, USA'};if(status==='destination-ambiguous')return {...out,kind:'marriott-public-prices-v1',status,page:null,details:[],resolvedDestination:null,choices:['MiamiFL, USA','Miami FL, United States'],diagnostic:{stage:'select-execution',selection:null,directSettling:null,priceRead:null}};if(status==='timeout'||status==='cancelled')return {...out,status,page:null,attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed'},details:[],resolvedDestination:null,diagnostic:{stage:'direct-settle',selection:null,directSettling:{lastState:'pending-navigation'},priceRead:null}};return out;}}}`,loader:'js'});
 }}]});fs.writeFileSync(file,bundle.outputFiles[0]!.text,{mode:0o600});fs.symlinkSync(path.join(cwd,'node_modules'),path.join(f.root,'node_modules'),'dir');fs.writeFileSync(path.join(f.root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}),{mode:0o600});
 const temporary=path.join(f.root,'cli-tmp');fs.mkdirSync(temporary,{mode:0o700});
 const run=(args:string[],status?:string)=>spawnSync(process.execPath,[file,...args],{cwd,encoding:'utf8',env:{...process.env,TMPDIR:temporary,...(status?{MARRIOTT_FIXTURE_STATUS:status}:{})}}),flags=['--source','marriott','--profile','personal','--destination','Miami, FL, USA','--check-in','2026-11-23','--check-out','2026-11-26','--adults','2'];
 const setup=run(['browser','setup','--source','marriott','--profile','personal','--transport-source','hilton','--transport-profile','transport']);assert.equal(setup.status,0,setup.stderr);assert.match(setup.stdout,/auth attach/);assert.doesNotMatch(setup.stdout,/Hilton account/);
 const search=run(['search',...flags,'--json']);assert.equal(search.status,0,search.stderr);const result=JSON.parse(search.stdout);assert.equal(result.version,8);assert.deepEqual(result.query,q);assert.equal(Object.hasOwn(result,'resolvedDestination'),false);assert.equal(result.accountContext,'identity-verified');assert.equal(result.hotels[0].distanceKm,2.4);assert.equal(result.hotels[0].offers[0].cash.amount,401);assert.equal(result.hotels[0].offers[0].cash.total,undefined);assert.match(result.paymentCoverage.points.detail,/reward-room points attempted for 1 of 1 selected hotel/);
 const text=run(['search',...flags,'--payments','cash']);assert.equal(text.status,0,text.stderr);assert.match(text.stdout,/Marriott \| Miami, FL, USA \| 2026-11-23 → 2026-11-26/);assert.match(text.stdout,/Provider-reported straight-line distance from the resolved destination/);assert.doesNotMatch(text.stdout,/Matched location:|MiamiFL, USA/);assert.match(text.stdout,/per room\/night, from/);assert.match(text.stdout,/Reference:/);
 const compare=run(['compare',...flags,'--json']);assert.equal(compare.status,0,compare.stderr);const compared=JSON.parse(compare.stdout).outcomes[0].result;assert.equal(compared.version,8);assert.equal(Object.hasOwn(compared,'resolvedDestination'),false);assert.deepEqual(compared.query,q);const comparisonText=run(['compare',...flags]);assert.equal(comparisonText.status,0,comparisonText.stderr);assert.match(comparisonText.stdout,/Miami, FL, USA/);assert.match(comparisonText.stdout,/Provider-reported straight-line distance from the resolved destination/);assert.doesNotMatch(comparisonText.stdout,/Matched location:|MiamiFL, USA/);assert.match(comparisonText.stdout,/Account identity verified for personal before and after retrieval/);assert.match(comparisonText.stdout,/marriott-card-failures: name-ambiguous 1/);assert.match(comparisonText.stdout,/Room type, cancellation, taxes and fees unverified/);assert.match(comparisonText.stdout,/Reference:/);
 for(const status of ['timeout','cancelled']){const failed=run(['search',...flags],status);assert.equal(failed.status,1);assert.match(failed.stderr,new RegExp(status==='timeout'?'HOTEL_SEARCH_TIMEOUT':'HOTEL_SEARCH_CANCELLED'));assert.doesNotMatch(failed.stderr,/Login was|saved state|Browser state was preserved/);assert.match(failed.stderr,/Stage: direct-settle/);const artifact=failed.stderr.match(/Diagnostic: ([^\n]+)/);assert.ok(artifact);const saved=JSON.parse(fs.readFileSync(artifact[1]!.trim(),'utf8'));assert.match(saved.step,/stage=direct-settle/);}
 for(const status of ['native-kind','destination-ambiguous','invalid-proof']){const before=fs.readdirSync(temporary).filter(name=>name.startsWith('marriott-public-prices-')).sort();const stale=run(['search',...flags],status);assert.equal(stale.status,1);assert.match(stale.stderr,/UNEXPECTED_RESPONSE/);assert.doesNotMatch(stale.stderr,/DESTINATION_AMBIGUOUS|Offered choices:|Stage: select-execution|Public-price diagnostic|UNVALIDATED PRIVATE DATA/);assert.deepEqual(fs.readdirSync(temporary).filter(name=>name.startsWith('marriott-public-prices-')).sort(),before);const artifact=stale.stderr.match(/Diagnostic: ([^\n]+)/);assert.ok(artifact);assert.equal(JSON.parse(fs.readFileSync(artifact[1]!.trim(),'utf8')).step,undefined);}
 for(const status of ['query-unverified','pricing-unavailable'] as const){
  const failed=run(['search',...flags],status),expected=proofFailure(response(directRequest),status);assert.equal(failed.status,1);assert.equal(failed.stdout,'');assert.match(failed.stderr,new RegExp(status==='query-unverified'?'SITE_CHANGED':'PRICING_UNAVAILABLE'));assert.match(failed.stderr,/Stage: price-read/);assert.doesNotMatch(failed.stderr,/Failure context|Public-price diagnostic/);assert.doesNotMatch(failed.stderr,/Miami|401|https?:|5432|nativeControls|layout/);if(status==='query-unverified')assert.match(failed.stderr,/Proof: destination missing; readiness absent; wait expired; waitMs 30000; passes 2; window ordinary; destinationHint false; rateHint false/);else assert.match(failed.stderr,/Card failures: name-ambiguous 2/);
  assert.doesNotMatch(failed.stderr,/Public-price diagnostic/);
 }
 const bad=run(['search',...flags,'--transport-source','hilton']);assert.equal(bad.status,1);assert.match(bad.stderr,/INVALID_INPUT/);
 const unsupported=run(['search',...flags,'--payments','cash_points']);assert.equal(unsupported.status,1);assert.match(unsupported.stderr,/PAYMENT_UNSUPPORTED/);
});

test('r5 ordinary direct timeouts/cancellation retain realistic stage evidence without login or state-preservation claims',async t=>{
 const f=fixture(t);await f.route();
 for(const status of ['timeout','cancelled'] as const){f.hooks.response=req=>({...unready(response(req)),status,resolvedDestination:null,page:null,diagnostic:{stage:'direct-settle',selection:null,directSettling:{lastState:'pending-navigation'},priceRead:null}});await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.equal(e.code,status==='timeout'?'HOTEL_SEARCH_TIMEOUT':'HOTEL_SEARCH_CANCELLED');assert.match(e.step!,/stage=direct-settle/);assert.doesNotMatch(e.message,/login|preserved/i);return true;});}
 const cancelled=new AbortController();cancelled.abort();const before=f.counts();await denied(searchMarriottOrdinary(q,{}, {sessions:f.sessions,hostFactory:f.hostFactory,signal:cancelled.signal}),'HOTEL_SEARCH_CANCELLED');assert.deepEqual(f.counts(),before);
 for(const [reason,code] of [['timeout','HOTEL_SEARCH_TIMEOUT'],['cancelled','HOTEL_SEARCH_CANCELLED'],['busy','PROFILE_BUSY'],['connection-required','HOTEL_BROWSER_CONNECTION_REQUIRED'],['update-required','HOTEL_BROWSER_UPDATE_REQUIRED'],['invalid-response','UNEXPECTED_RESPONSE'],['cleanup-failed','HOTEL_CLEANUP_FAILED']] as const){f.hooks.response=()=>{throw new HotelHostError(reason);};await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.equal(e.code,code);if(reason==='timeout'||reason==='cancelled')assert.equal(e.step,'marriott-public-transport-'+reason);return true;});}
 assert.match(new HotelError('LOGIN_TIMEOUT').message,/Login was not verified/);assert.match(new HotelError('LOGIN_CANCELLED').message,/Login or enrollment/);
});

test('r5 normalizer accepts exact direct or main-site ready provenance and ordinary dispatch rejects mismatches',async t=>{
 const f=fixture(t);await f.route();const ready=response(directRequest),normal=normalizeMarriottPublicPrices(ready,q);
 assert.ok(marriottPublicPricesMatch(ready,directRequest));assert.deepEqual(normal.query,q);assert.notEqual(normal.query,q);assert.equal(Object.hasOwn(normal,'resolvedDestination'),false);assert.equal(normal.capturedAt,new Date(ready.page!.observedAt).toISOString());
 const native={...response(fallbackRequest),resolvedDestination:'MiamiFL, USA'},ambiguity={...unready(native),status:'destination-ambiguous' as const,resolvedDestination:null,choices:['MiamiFL, USA','Miami FL, United States'],page:null};
 assert.ok(marriottPublicPricesMatch(native,fallbackRequest));assert.ok(marriottPublicPricesMatch(ambiguity,fallbackRequest));
 assert.equal(normalizeMarriottPublicPrices(native,q).hotels[0]!.name,'JW Marriott Miami');
 const invalids:unknown[]=[ambiguity,{...ambiguity,kind:'marriott-public-prices-direct-v1'},{...ready,source:'hilton'},{...ready,profile:'different'},...Object.entries({destination:'Orlando, FL, USA',checkIn:'2026-11-22',checkOut:'2026-11-27',adults:1}).map(([key,value])=>({...ready,query:{...ready.query,[key]:value}})),{...ready,resolvedDestination:q.destination},{...ready,choices:[q.destination]},{...ready,extra:'unrecognized'},{...ready,page:null},{...ready,page:{...ready.page,destinationProof:'mismatch'}},{...ready,page:{...ready.page,properties:[{...ready.page!.properties[0],amount:0}]}},{...ready,page:{...ready.page,observedAt:0}},{...ready,diagnostic:{stage:'direct-navigation',selection:null,directSettling:null,priceRead:null}},{...ready,failureContext:{status:'pin-changed',page:null}}];
 for(const value of invalids){const invalid=value as MarriottPublicPriceResult;assert.equal(marriottPublicPricesMatch(invalid,directRequest),false);assert.throws(()=>normalizeMarriottPublicPrices(invalid,q),e=>e instanceof HotelError&&e.code==='UNEXPECTED_RESPONSE');f.hooks.response=()=>invalid;await denied(f.search(),'UNEXPECTED_RESPONSE');}
 assert.equal(f.counts().calls,invalids.length);assert.equal(f.counts().closed,invalids.length);assert.ok(f.requests.every(req=>JSON.stringify(req)===JSON.stringify(directRequest)));
});
test('ordinary search follows one hotel rate link with a finite unverified room status without routine page captures',async t=>{
 const f=fixture(t);await f.route();
 const contextPage={state:'ready' as const,evidence:{readyState:'complete' as const,controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:900,nativeControls:20,visibleNativeControls:12,authExcludedControls:0,openShadowHosts:0,frames:0}}};
 const rates={status:'unverified' as const,reason:'reader-pending' as const,landing:{pathClass:'reservation' as const}};
 f.hooks.response=req=>withPrimaryDetail(response(req),{rates});
 const result=await f.search();validateHotelResult(result,q);assert.deepEqual(f.requests,[directRequest]);assert.equal(Object.hasOwn(f.requests[0]!,'points'),false);
 assert.deepEqual(result.scan.catalog,{hotels:3,matching:3,withinDistance:1,distanceUnknown:1,extent:'provider-pagination',stopReason:'completed'});
 assert.deepEqual(result.hotels[0]!.offers!.map(offer=>offer.payment),['cash']);assert.equal(result.hotels[0]!.paymentCoverage!.points.status,'unverified');assert.match(result.hotels[0]!.paymentCoverage!.points.detail!,/the cash room step did not verify a room page/);
 // With room points requested, the one private file holds both parts.
 // Without a reached landing there is only the finite reason and nothing is saved.
 f.hooks.response=response;const plain=await f.search({...q,payments:['cash']});assert.deepEqual(f.requests.at(-1),cashRequest);
 assert.equal(plain.scan.attempts.attempted,1);assert.equal(plain.scan.catalogPrices?.priced,1);assert.doesNotMatch(notesText(plain),/Rate page capture/);
 // A reached landing never becomes an offer, and rates stay finite on the wire.
 for(const invalid of [{...rates,reason:'cash-not-ready'},{...rates,landing:{pathClass:'reservation',href:'https://www.marriott.com/reservation/x'}},{...rates,status:'captured'}]){f.hooks.response=req=>withPrimaryDetail(response(req),{rates:invalid});await denied(f.search(),'UNEXPECTED_RESPONSE');}
 // Card text the strict parser does not accept stays in the private capture only; no price
 // from it. Cash-only queries carry no room points, so the private file is the rates part.
 const cq={...q,payments:['cash'] as HotelQuery['payments']};
 const unparsedRoom={name:'Deluxe King',taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:['Deluxe King','Rate A','USD 999 total'],omitted:0};
 // Each response stamps the room read at its own cash page time (v25: never before it, never future).
 let sent:unknown=null;const withRoom=(base:object,room:object)=>(req:MarriottPublicPriceRequest)=>{const out=response(req);sent={...base,room:{...room,observedAt:out.page!.observedAt}};return withPrimaryDetail(out,{rates:sent});};
 const unparsed={...rates,reason:'rates-unparsed' as const};
 f.hooks.response=withRoom(unparsed,unparsedRoom);const expanded=await f.search(cq);validateHotelResult(expanded,cq);
 assert.equal(expanded.scan.attempts.attempted,1);assert.equal(expanded.scan.catalogPrices?.priced,1);
 assert.doesNotMatch(JSON.stringify({...expanded,coverage:notesText(expanded).replace(/Rate page capture: \S+/,'')}),/Deluxe King|Rate A|999/);
 assert.deepEqual(expanded.hotels[0]!.offers!.map(offer=>offer.productLabel),['Public nightly-from cash']);
 for(const [base,room] of [[{...unparsed,reason:'reader-pending'},unparsedRoom],[unparsed,{...unparsedRoom,cashTotal:999}],[unparsed,{...unparsedRoom,change:'unchanged'}]] as const){f.hooks.response=withRoom(base,room);await denied(f.search(cq),'UNEXPECTED_RESPONSE');}
 for(const invalid of [{...rates,reason:'rates-unparsed'},{...unparsed,room:unparsedRoom},{...unparsed,room:{...unparsedRoom,observedAt:Date.now()+60000}}]){f.hooks.response=req=>withPrimaryDetail(response(req),{rates:invalid});await denied(f.search(cq),'UNEXPECTED_RESPONSE');}
 // Unchanged card text after the click is kept privately on expand-unverified, still never an offer.
 const quiet={...rates,reason:'expand-unverified' as const};
 f.hooks.response=withRoom(quiet,{...unparsedRoom,name:null,change:'unchanged'});const unchanged=await f.search(cq);validateHotelResult(unchanged,cq);
 assert.equal(unchanged.scan.attempts.stopReason,'completed');
 assert.doesNotMatch(JSON.stringify({...unchanged,coverage:notesText(unchanged).replace(/Rate page capture: \S+/,'')}),/Rate A|999/);
});
test('the observed room card becomes two flexible stay-total offers ahead of the nightly headline, attested and unattested',async t=>{
 const f=fixture(t);await f.route();
 const rates={status:'unverified' as const,reason:'rates-unparsed' as const,landing:{pathClass:'reservation' as const}};
 let roomAt=0;f.hooks.response=req=>{const out=response(req);roomAt=out.page!.observedAt;return withPrimaryDetail(out,{rates:{...rates,room:{name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:roomAt}}});};
 const result=await f.search({...q,payments:['cash']},{budgets:{cash:{max:900}}});validateHotelResult(result,{...q,payments:['cash']});
 assert.equal(result.version,8);assert.equal(result.accountContext,'identity-verified');
 const hotel=result.hotels[0]!,offers=hotel.offers!;
 assert.deepEqual(offers.map(offer=>[offer.productLabel,offer.rateName,offer.cash?.total,offer.cash?.amount,offer.scope.unit]),[
  ['Room rate (Member Rate)','Flexible Rate',948,948,'all_rooms_stay'],['Room rate (Member Rate)','Stay Longer and Save',805,805,'all_rooms_stay'],['Public nightly-from cash','Displayed nightly-from',undefined,401,'per_room_night']]);
 assert.deepEqual(offers.slice(0,2).map(offer=>[offer.cancellation,offer.capturedAt,offer.rooms,offerEligibility(offer,result.criteria)]),[
  [{refundable:true,description:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'},new Date(roomAt).toISOString(),[{code:marriottRoomCode(observedRoomName),name:observedRoomName,quantity:1}],'over-budget'],
  [{refundable:true,description:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'},new Date(roomAt).toISOString(),[{code:marriottRoomCode(observedRoomName),name:observedRoomName,quantity:1}],'eligible']]);
 assert.equal(new Set(offers.map(offer=>offer.id)).size,3);assert.equal(offerEligibility(offers[2]!,result.criteria),'budget-unverified');
 assert.match(notesText(result),/JW Marriott Miami: 2 verified stay total\(s\)/);
 assert.match(hotel.roomsCoverage!,/^Room Guest room, 2 Double: 2 rate\(s\) with displayed stay totals; the provider states taxes and all fees are included \(no breakdown shown\)/);
 assert.match(hotel.roomsCoverage!,/time of day and time zone not stated/);assert.match(hotel.roomsCoverage!,/nightly-from headline is a separate per-night card figure, not a stay total/);
 assert.doesNotMatch(hotel.roomsCoverage!,/cancellation, taxes and fees unverified/);
 assert.match(hotel.paymentCoverage!.cash.detail!,/Room stay totals with taxes and all fees included as displayed/);
 const rendered=renderHotels(authenticatedFixture(result),{});assert.doesNotMatch(rendered,/USD 948\.00/);assert.match(rendered,/Guest room, 2 Double \| cash \| USD 805\.00 total with taxes\/fees \| refundable \| Stay Longer and Save \| cancel by 2026-11-21/);
 // The same response normalizes into a valid private price evidence too.
 const raw=f.hooks.response({...cashRequest});const plain=normalizeMarriottPublicPrices(raw,{...q,payments:['cash']});validatePriceEvidence(plain,{...q,payments:['cash']});
 assert.deepEqual(plain.hotels[0]!.offers!.map(offer=>offer.cash?.total),[948,805,undefined]);
 // A stamp before the cash page read is refused before any normalization.
 f.hooks.response=req=>{const out=response(req);return withPrimaryDetail(out,{rates:{...rates,room:{name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:out.page!.observedAt-1}}});};
 await denied(f.search({...q,payments:['cash']}),'UNEXPECTED_RESPONSE');
 // A four-adult query never yields room offers (the room contract covers 1-3 adults).
 f.hooks.response=req=>{const out=response(req);return withPrimaryDetail(out,{rates:{...rates,room:{name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:out.page!.observedAt}}});};
 await denied(f.search({...q,occupancy:[{adults:4,childAges:[]}]}),'INVALID_OCCUPANCY');
});
test('result validation keeps Marriott room offers to one room type on one hotel and leaves other providers unchanged',()=>{
 const query={...q,payments:['cash'] as HotelQuery['payments']};
 const out=response({...cashRequest});const room={name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:out.page!.observedAt};
 const result=normalizeMarriottPublicPrices(withPrimaryDetail(out,{rates:{status:'unverified',reason:'rates-unparsed',landing:{pathClass:'reservation'},room}}),query);validatePriceEvidence(result,query);
 const hotel=result.hotels[0]!,[a,b,card]=hotel.offers!;
 const broken=(offers:HotelOffer[],hotels:typeof result.hotels=[{...hotel,offers}])=>assert.throws(()=>validatePriceEvidence({...result,hotels},query),e=>e instanceof HotelError&&e.code==='SITE_CHANGED');
 broken([a!,b!,card!,{...card!,id:card!.id+'-2'}]);
 broken([a!,{...b!,id:a!.id}]);
 broken([a!,{...b!,rooms:[{code:marriottRoomCode('Other room'),name:'Other room',quantity:1}]},card!]);
 broken([a!,b!,card!],[{...hotel},{...hotel,code:hotel.code+'-2',name:'Other'}]);
 broken(Array.from({length:13},(_,i)=>({...a!,id:a!.id+':'+i})).concat([card!]));
});
test('hotel-local cancellation cutoffs are normalized and described as hotel local times, never as dates only',()=>{
 const query={...q,payments:['cash'] as HotelQuery['payments']};
 // The observed Aloft rows up to their last complete plan, synthetically treated as a whole card.
 const rows=observedAloftRoomRows.slice(0,observedAloftRoomRows.lastIndexOf('Select')+1);
 const out=response({...cashRequest}),room={name:observedAloftRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...rows],omitted:0,observedAt:out.page!.observedAt};
 const result=normalizeMarriottPublicPrices(withPrimaryDetail(out,{rates:{status:'unverified',reason:'rates-unparsed',landing:{pathClass:'reservation'},room}}),query);validatePriceEvidence(result,query);
 const hotel=result.hotels[0]!,rooms=hotel.offers!.filter(offer=>offer.providerEvidence);
 assert.deepEqual(rooms.map(offer=>[offer.rateName,offer.cash!.total,offer.cancellation]),[
  ['Stay 3 and Save',610,{refundable:true,description:'Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026',deadline:'2026-11-21T17:59'}],
  ['Flexible Rate',627,{refundable:true,description:'Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026',deadline:'2026-11-21T17:59'}]]);
 assert.match(hotel.roomsCoverage!,/cancellation cutoffs are hotel local times as displayed \(UTC offset not stated\)/);
 assert.match(hotel.roomsCoverage!,/and 4 other rate plan\(s\) \(prepay, package or other terms\) not normalized/);assert.doesNotMatch(hotel.roomsCoverage!,/time of day and time zone not stated/);
 // As captured under the former 60-row cap the card stays unnormalized.
 const truncated=normalizeMarriottPublicPrices(withPrimaryDetail(out,{rates:{status:'unverified',reason:'rates-unparsed',landing:{pathClass:'reservation'},room:{...room,rows:[...observedAloftRoomRows],omitted:observedAloftOmitted}}}),query);
 assert.equal(truncated.hotels[0]!.offers!.some(offer=>offer.providerEvidence),false);
});
test('room points stay unparsed evidence: cash room offers are unchanged, coverage is finite, without writing page captures',async t=>{
 const f=fixture(t);await f.route();
 const cq={...q,payments:['cash'] as HotelQuery['payments']};
 // One response shape: the observed cash room, then a room-points part built per case.
 const build=(req:MarriottPublicPriceRequest,points:(cashAt:number)=>unknown)=>{const out=response(req),cashAt=out.page!.observedAt;return withPrimaryDetail(out,{rates:{status:'unverified' as const,reason:'rates-unparsed' as const,landing:{pathClass:'reservation' as const},room:{name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:cashAt}},...(req.roomPoints?{roomPoints:points(cashAt)}:{})});};
 const evidence=(cashAt:number,over:object={})=>({name:observedRoomName,match:'cash-room',mode:'points-checked',open:'already-open',change:'changed',rows:['Guest room, 2 Double','Reward row'],omitted:0,observedAt:cashAt,...over});
 const cashOnly=normalizeMarriottPublicPrices(build(cashRequest,()=>null),cq);
 // Compared without per-response capture times.
 const cashOffers=(result:ReturnType<typeof normalizeMarriottPublicPrices>)=>result.hotels[0]!.offers!.filter(offer=>offer.payment==='cash').map(({capturedAt:_c,...offer})=>offer);
 for(const [points,detail] of [
  // Reward text that the strict reward parser does not accept stays unverified evidence.
  [(at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at)}),/^Reward card not normalized \(the reward room card text was incomplete\)$/],
  [(at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{name:'Guest room, 1 King',match:'other-room'})}),/^Reward card not normalized \(the reward room card text was incomplete\)$/],
  [(at:number)=>({status:'unverified',reason:'expand-unverified',room:evidence(at,{change:'unchanged'})}),/^Reward card not normalized \(the reward room card did not settle into new text\)$/],
  [()=>({status:'unverified',reason:'points-mode-unverified'}),/^the room page did not settle in the site's points mode$/],
  [()=>({status:'unverified',reason:'timeout'}),/^the room points step ran out of time$/]] as const){
  const result=normalizeMarriottPublicPrices(build(directRequest,points),q);validatePriceEvidence(result,q);
  // Every room-points outcome keeps the exact cash offers; none adds a points offer.
  assert.deepEqual(cashOffers(result),cashOffers(cashOnly));assert.ok(result.hotels[0]!.offers!.every(offer=>offer.payment==='cash'));
  assert.equal(result.hotels[0]!.paymentCoverage!.points.status,'unverified');assert.match(result.hotels[0]!.paymentCoverage!.points.detail!,detail);
  assert.doesNotMatch(JSON.stringify({...result,coverage:''}),/Reward row/);
 }
 // Incoherent room-points parts are refused before normalization.
 for(const points of [
  ()=>({status:'unverified',reason:'rates-not-reached'}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{match:'cash-room',name:'Other room'})}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{match:'other-room'})}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at-1)}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{change:'unchanged'})}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{mode:'cash'})}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{name:null})}),
  (at:number)=>({status:'unverified',reason:'points-unparsed',room:evidence(at,{points:60000})}),
  ()=>({status:'unverified',reason:'points-unparsed'})] as ((at:number)=>unknown)[])
  assert.throws(()=>normalizeMarriottPublicPrices(build(directRequest,points),q),e=>e instanceof HotelError&&e.code==='UNEXPECTED_RESPONSE',points.toString());
 // A room-points part on a cash-only answer is never accepted.
 assert.throws(()=>normalizeMarriottPublicPrices(build(directRequest,at=>({status:'unverified',reason:'points-unparsed',room:evidence(at)})),cq),e=>e instanceof HotelError&&e.code==='UNEXPECTED_RESPONSE');
 // Ordinary search: the one private landing file holds the cash rates part and the room-points part.
 const sent:{value:MarriottPublicPriceResult|null}={value:null};f.hooks.response=req=>(sent.value=build(req,at=>({status:'unverified',reason:'points-unparsed',room:evidence(at)})));
 const result=await f.search();validateHotelResult(result,q);assert.deepEqual(f.requests.at(-1),directRequest);
 assert.deepEqual(result.hotels[0]!.offers!.map(offer=>offer.cash?.total),[948,805,undefined]);
});
test('normalization rejects raw reward evidence whose room match is not a closed value',async t=>{
 const f=fixture(t);await f.route();
 const build=(req:MarriottPublicPriceRequest)=>{const out=response(req),cashAt=out.page!.observedAt;
  return withPrimaryDetail(out,{rates:{status:'unverified' as const,reason:'rates-unparsed' as const,landing:{pathClass:'reservation' as const},room:{name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:cashAt}},
   ...(req.roomPoints?{roomPoints:{status:'unverified' as const,reason:'points-unparsed' as const,room:{name:'Guest room, 1 King',match:['other-room'] as never,mode:'points-checked' as const,open:'expanded' as const,change:'changed' as const,rows:['Guest room, 1 King',...observedRewardRoomRows.slice(1)],omitted:0,observedAt:cashAt}}}:{})});};
 assert.throws(()=>normalizeMarriottPublicPrices(build(directRequest),q),(e:unknown)=>e instanceof HotelError&&e.code==='SITE_CHANGED'&&e.step==='normalized-offer');
});
test('the observed reward card becomes one stay-points offer next to byte-identical cash offers, with no cash part',async t=>{
 const f=fixture(t);await f.route();
 const build=(req:MarriottPublicPriceRequest,over:{name?:string;match?:'cash-room'|'other-room'}={})=>{const out=response(req),cashAt=out.page!.observedAt,name=over.name??observedRewardRoomName;
  return withPrimaryDetail(out,{rates:{status:'unverified' as const,reason:'rates-unparsed' as const,landing:{pathClass:'reservation' as const},room:{name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...observedRoomRows],omitted:0,observedAt:cashAt}},
   ...(req.roomPoints?{roomPoints:{status:'unverified' as const,reason:'points-unparsed' as const,room:{name,match:over.match??'cash-room',mode:'points-checked' as const,open:'expanded' as const,change:'changed' as const,rows:[name,...observedRewardRoomRows.slice(1)],omitted:0,observedAt:cashAt}}}:{})});};
 const strip=(offers:HotelOffer[])=>offers.filter(offer=>offer.payment==='cash').map(({capturedAt:_c,...offer})=>JSON.stringify(offer));
 const cashOnly=normalizeMarriottPublicPrices(build(cashRequest),{...q,payments:['cash']});
 const result=normalizeMarriottPublicPrices(build(directRequest),q);validatePriceEvidence(result,q);
 // Cash offers are byte-identical with and without the reward parser's output.
 assert.deepEqual(strip(result.hotels[0]!.offers!),strip(cashOnly.hotels[0]!.offers!));
 const rewards=result.hotels[0]!.offers!.filter(offer=>offer.providerEvidence?.kind==='reward-room-points');assert.equal(rewards.length,1);
 const reward=rewards[0]!;
 assert.deepEqual({payment:reward.payment,points:reward.points,cash:reward.cash,rooms:reward.rooms,unit:reward.scope.unit,cancellation:reward.cancellation,proof:reward.providerEvidence,rateName:reward.rateName},
  {payment:'points',points:{program:'Marriott Bonvoy',amount:151000},cash:undefined,rooms:[{code:marriottRoomCode(observedRewardRoomName),name:observedRewardRoomName,quantity:1}],unit:'all_rooms_stay',
   cancellation:{refundable:true,description:'Free cancellation before or on Nov 21, 2026',deadline:'2026-11-21'},proof:{kind:'reward-room-points',unitLabel:'Points / Stay',audienceLabel:'Member Rate',roomMatch:'cash-room'},rateName:'Redemption'});
 assert.equal(Object.hasOwn(reward,'cash'),false);
 assert.equal(result.hotels[0]!.paymentCoverage!.points.status,'available');assert.match(result.hotels[0]!.paymentCoverage!.points.detail!,/Reward room|points rate/);assert.match(result.hotels[0]!.paymentCoverage!.points.detail!,/additional cash taxes\/fees unverified/);
 assert.match(result.hotels[0]!.roomsCoverage!,/Reward room Guest room, 2 Double \(same room as the cash rates\)/);
 const text=renderHotels(authenticatedFixture(result),{});
 assert.match(text,/151,000 Marriott Bonvoy points for the stay \(as displayed "Points \/ Stay"\); additional cash taxes\/fees unverified \| refundable \| Redemption \| cancel by 2026-11-21/);
 assert.match(text,/USD 948\.00 total with taxes\/fees/);assert.match(text,/USD 805\.00 total with taxes\/fees/);
 // A different reward room stays its own room selection; the result still validates.
 const other=normalizeMarriottPublicPrices(build(directRequest,{name:'Guest room, 1 King',match:'other-room'}),q);validatePriceEvidence(other,q);
 const otherReward=other.hotels[0]!.offers!.find(offer=>offer.providerEvidence?.kind==='reward-room-points')!;
 assert.equal(otherReward.rooms[0]!.name,'Guest room, 1 King');assert.equal((otherReward.providerEvidence as {roomMatch:string}).roomMatch,'other-room');assert.deepEqual(strip(other.hotels[0]!.offers!),strip(cashOnly.hotels[0]!.offers!));
 assert.match(renderHotels(authenticatedFixture(other),{}),/A different room type from the cash room rates\./);
 // Points only: the reward offer alone, ranked within Marriott Bonvoy points.
 const pointsOnly={...q,payments:['points'] as HotelQuery['payments']};
 const onlyPoints=normalizeMarriottPublicPrices(build(directRequest),pointsOnly);validatePriceEvidence(onlyPoints,pointsOnly);
 assert.deepEqual(onlyPoints.hotels[0]!.offers!.map(offer=>[offer.payment,offer.points?.amount]),[['points',151000]]);
 // Strict result validation: reward offers on a non-room unit, mixed with cash proof, or over 12 are refused.
 const broken=(mutate:(offers:HotelOffer[])=>HotelOffer[])=>assert.throws(()=>validatePriceEvidence({...result,hotels:[{...result.hotels[0]!,offers:mutate(structuredClone(result.hotels[0]!.offers!))},...result.hotels.slice(1)]},q),e=>e instanceof HotelError&&e.code==='SITE_CHANGED');
 broken(offers=>offers.map(offer=>offer.providerEvidence?{...offer,scope:{...offer.scope,unit:'per_room_night'}}:offer));
 broken(offers=>offers.map(offer=>offer.providerEvidence?{...offer,cash:{currency:'USD',amount:0,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]}}:offer));
 broken(offers=>[...offers,...Array.from({length:12},(_,i)=>({...offers.find(offer=>offer.providerEvidence)!,id:'extra-'+i}))]);
 // The ordinary search returns the same reward offer through the account-verified path.
 f.hooks.response=req=>build(req);
 const live=await f.search();validateHotelResult(live,q);assert.equal(live.hotels[0]!.offers!.find(offer=>offer.providerEvidence?.kind==='reward-room-points')!.points!.amount,151000);
});
test('distance-only Marriott selection defaults to 30 miles and rejects more than 50 miles before browser work',async t=>{
 const f=fixture(t);await f.route();const result=await f.search();assert.equal(result.scan!.maxDistanceKm,defaultMaxDistanceKm);assert.equal(result.hotels[0]!.distanceKm,2.4);assert.deepEqual(f.requests,[directRequest]);
 const before=f.counts();
 await denied(f.search(q,{maxDistanceKm:80.46721}),'INVALID_SEARCH');await denied(f.search({...q,occupancy:[{adults:5,childAges:[]}]}),'INVALID_OCCUPANCY');assert.deepEqual(f.counts(),before);
 for(const [status,code] of [['pricing-unavailable','PRICING_UNAVAILABLE'],['permission-required','MARRIOTT_PUBLIC_PERMISSION_REQUIRED'],['access-denied','ACCESS_DENIED'],['challenge','VERIFICATION_REQUIRED'],['cleanup-failed','HOTEL_CLEANUP_FAILED']] as const){f.hooks.response=req=>({...unready(response(req)),status,page:null});await denied(f.search(),code);}
});
test('a distance-selected Marriott property without a catalog price is an explicit completed attempt',()=>{
 const req={...directRequest,maxDistanceKm:16.09344},out=response({...directRequest,maxDistanceKm:16.09344});
 const second={name:'Miami Marriott',amount:null,reference:null,propertyCode:'MIABB',distanceKm:9.6,sourcePage:2};
 const complete:MarriottPublicPriceResult={...out,attempts:{attempted:2,noVerifiedPrice:2,failed:0,stopReason:'completed'},page:{...out.page!,properties:[...out.page!.properties,second],propertyCount:2,pagination:{from:1,to:4,total:4,page:2,terminal:false,firstDistanceKm:2.4,lastDistanceKm:9.6},coverage:{catalog:{hotels:4,matching:4,withinDistance:2,distanceUnknown:1,extent:'provider-pagination',stopReason:'completed'},catalogPrices:{priced:1},maxDistanceKm:16.09344}},details:[out.details[0]!,{propertyCode:'MIABB',rates:{status:'unverified',reason:'catalog-price-missing',landing:null},roomPoints:{status:'unverified',reason:'rates-not-reached'}}]};
 assert.ok(marriottPublicPricesMatch(complete,req));
 const result=normalizeMarriottPublicPrices(complete,q,{maxDistanceKm:16.09344});validatePriceEvidence(result,q);
 assert.deepEqual(result.hotels.map(hotel=>[hotel.name,hotel.distanceKm]),[['JW Marriott Miami',2.4],['Miami Marriott',9.6]]);
 assert.equal(result.scan.catalog.withinDistance,2);assert.equal(result.scan.attempts.attempted,2);assert.equal(result.scan.catalog.withinDistance-result.scan.attempts.attempted,0);assert.equal(result.scan.attempts.stopReason,'completed');
 assert.equal(result.hotels[1]!.paymentCoverage!.cash.status,'unverified');assert.match(result.hotels[1]!.paymentCoverage!.cash.detail!,/no unique public nightly price/);assert.doesNotMatch(result.hotels[1]!.paymentCoverage!.cash.detail!,/budget expired/);
 for(const invalid of [{...complete,details:complete.details.slice(0,1)},{...complete,details:[complete.details[0]!,{...complete.details[1]!,propertyCode}]},{...complete,attempts:{...complete.attempts,attempted:1}}])assert.equal(marriottPublicPricesMatch(invalid,req),false);
});
test('an exact direct shell gets one identical immediate retry and a ready retry is used without fallback',async t=>{
 const f=fixture(t);await f.route();let reads=0;
 f.hooks.response=req=>++reads===1?staticShell(req):response(req);
 const result=await f.search();assert.equal(result.hotels[0]!.name,'JW Marriott Miami');
 assert.deepEqual(f.requests,[directRequest,directRequest]);assert.deepEqual(f.counts(),{calls:2,closed:1,waits:1});
 assert.deepEqual(f.accountEvents,['wait','proof','proof','close','wait','proof','close']);
});
test('a terminal direct retry is reported after exactly two reads and never enters the form fallback',async t=>{
 const cases:Array<[MarriottPublicPriceResult['status'],HotelError['code']]>=[
  ['cleanup-failed','HOTEL_CLEANUP_FAILED'],['challenge','VERIFICATION_REQUIRED'],['access-denied','ACCESS_DENIED'],['timeout','HOTEL_SEARCH_TIMEOUT'],['cancelled','HOTEL_SEARCH_CANCELLED'],['site-changed','SITE_CHANGED'],['network-error','NETWORK_ERROR'],
 ];
 for(const [status,code] of cases)await t.test(status,async t=>{
  const f=fixture(t);await f.route();let reads=0;
  f.hooks.response=req=>++reads===1?staticShell(req):{...unready(response(req)),status,page:null};
  await assert.rejects(f.search(),error=>error instanceof HotelError&&error.code===code&&error.step===`marriott-public-${status}|direct-retry:${status}`);
  assert.deepEqual(f.requests,[directRequest,directRequest]);assert.deepEqual(f.counts(),{calls:2,closed:1,waits:1});
 });
});
test('a verified pricing-unavailable retry remains unavailable evidence and does not fall back',async t=>{
 const f=fixture(t);await f.route();let reads=0;const unavailable=proofFailure(response(directRequest),'pricing-unavailable');
 f.hooks.response=req=>++reads===1?staticShell(req):unavailable;
 await assert.rejects(f.search(),error=>error instanceof HotelError&&error.code==='PRICING_UNAVAILABLE'&&error.step==='marriott-public-pricing-unavailable:stage=price-read|direct-retry:pricing-unavailable');
 assert.deepEqual(f.requests,[directRequest,directRequest]);assert.deepEqual(f.counts(),{calls:2,closed:1,waits:1});
});
test('cancellation after the shell prevents retry, while a malformed retry fails closed without fallback',async t=>{
 await t.test('cancelled before retry',async t=>{
  const f=fixture(t);await f.route();f.hooks.response=req=>{f.controller.abort();return staticShell(req);};
  await denied(f.search(),'HOTEL_SEARCH_CANCELLED');assert.deepEqual(f.requests,[directRequest]);assert.deepEqual(f.counts(),{calls:1,closed:1,waits:1});
 });
 await t.test('malformed retry',async t=>{
  const f=fixture(t);await f.route();let reads=0;f.hooks.response=req=>++reads===1?staticShell(req):{...response(req),profile:'wrong'};
  await denied(f.search(),'UNEXPECTED_RESPONSE');assert.deepEqual(f.requests,[directRequest,directRequest]);assert.deepEqual(f.counts(),{calls:2,closed:1,waits:1});
 });
});
test('ordinary Marriott falls back from a proven direct static shell to the main-site search contract',async t=>{
 const f=fixture(t);await f.route();const failed=staticShell();f.hooks.response=req=>req.action==='search-public-prices-direct-v1'?failed:response(req);
	 const result=await f.search();assert.equal(result.hotels[0]!.name,'JW Marriott Miami');assert.deepEqual(f.requests,[directRequest,directRequest,fallbackRequest]);assert.deepEqual(f.counts(),{calls:3,closed:1,waits:1});
 // v29: the fallback keeps rates and room points. A missing fallback rate link stays a
 // finite unverified outcome: nightly-from cash only, never a room total or points price.
 assert.equal(fallbackRequest.rates,true);assert.equal(fallbackRequest.roomPoints,true);assert.equal(Object.hasOwn(fallbackRequest,'points'),false);
 assert.equal(result.scan.attempts.attempted,1);assert.equal(result.scan.catalogPrices?.priced,1);
 assert.equal(result.hotels[0]!.offers!.some(offer=>offer.providerEvidence||offer.payment==='points'),false);
 assert.match(result.paymentCoverage!.points.detail!,/^Room points not read: the cash room step did not verify a room page$/);
 // A fallback that reached the room page normalizes the same room totals and room-points status.
 f.hooks.response=req=>{
  if(req.action==='search-public-prices-direct-v1')return failed;
  const out=response(req),cashAt=out.page!.observedAt;
  return withPrimaryDetail(out,{rates:{status:'unverified',reason:'rates-unparsed',landing:{pathClass:'reservation'},room:{name:observedRoomName,taxes:'shown',year:'cash-search',change:'changed',rows:[...observedRoomRows],omitted:0,observedAt:cashAt}},roomPoints:{status:'unverified',reason:'points-unparsed',room:{name:observedRoomName,match:'cash-room',mode:'points-checked',open:'already-open',change:'changed',rows:['Guest room, 2 Double','Reward row'],omitted:0,observedAt:cashAt}}});
 };
 const reached=await f.search();validateHotelResult(reached,q);assert.deepEqual(f.requests.slice(-3),[directRequest,directRequest,fallbackRequest]);
 assert.deepEqual(reached.hotels[0]!.offers!.map(offer=>offer.cash?.total),[948,805,undefined]);assert.ok(reached.hotels[0]!.offers!.every(offer=>offer.payment==='cash'));
 assert.equal(reached.hotels[0]!.paymentCoverage!.points.status,'unverified');assert.match(reached.hotels[0]!.paymentCoverage!.points.detail!,/reward rates were not normalized \(the reward room card text was incomplete\)$/);
});
test('ordinary Marriott reports a finite main-site failure after a suspended direct shell',async t=>{
 const f=fixture(t);await f.route();const failed=staticShell();
 f.hooks.response=req=>req.action==='search-public-prices-direct-v1'?failed:{...unready(response(req)),status:'site-changed',resolvedDestination:null,page:null};
	 await assert.rejects(f.search(),error=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step==='marriott-public-static-shell|direct-retry:static-shell|fallback:site-changed'&&!/unavailable/i.test(error.message));assert.deepEqual(f.requests,[directRequest,directRequest,fallbackRequest]);
});
test('ordinary Marriott retains the bounded fallback selection reason behind the direct static-shell classification',async t=>{
 const f=fixture(t);await f.route();const failed=staticShell();
 const fallback={...unready(response(fallbackRequest)),status:'site-changed' as const,resolvedDestination:null,page:null,diagnostic:{stage:'select-execution' as const,directSettling:null,priceRead:null,selection:{stage:'input-readiness' as const,reason:'input-missing' as const}}};
 f.hooks.response=req=>req.action==='search-public-prices-direct-v1'?failed:fallback;
 await assert.rejects(f.search(),error=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step==='marriott-public-static-shell|direct-retry:static-shell|fallback:select-execution:input-readiness:input-missing');assert.deepEqual(f.requests,[directRequest,directRequest,fallbackRequest]);
});
test('terminal Marriott fallback outcomes outrank an earlier direct static shell',async t=>{
 const f=fixture(t);await f.route();const direct=staticShell();
 const mainRequest=fallbackRequest,main=unready(response(mainRequest));
 const cases:Array<[MarriottPublicPriceResult,HotelError['code'],string,string|null]>=[
  [{...main,status:'cleanup-failed' as const,resolvedDestination:null,page:null,diagnostic:{stage:'cleanup' as const,directSettling:null,priceRead:null,selection:null}},'HOTEL_CLEANUP_FAILED','marriott-public-cleanup-failed:stage=cleanup|direct-retry:static-shell|direct:static-shell',null],
  [{...main,status:'challenge' as const,resolvedDestination:null,page:null,diagnostic:{stage:'select-execution' as const,directSettling:null,priceRead:null,selection:null}},'VERIFICATION_REQUIRED','marriott-public-challenge:stage=select-execution|direct-retry:static-shell|direct:static-shell',null],
  [{...main,status:'destination-ambiguous' as const,resolvedDestination:null,page:null,choices:['Miami, Florida','Miami Beach, Florida'],diagnostic:{stage:'select-execution' as const,directSettling:null,priceRead:null,selection:null}},'DESTINATION_AMBIGUOUS','marriott-public-destination-ambiguous:stage=select-execution|direct-retry:static-shell|direct:static-shell','Miami Beach, Florida'],
 ];
 for(const [fallback,code,step,detail] of cases){
  f.hooks.response=req=>req.action==='search-public-prices-direct-v1'?direct:fallback;
  await assert.rejects(f.search(),error=>error instanceof HotelError&&error.code===code&&error.step===step&&(detail===null||error.message.includes(detail)));
 }
});
test('r6 invalid responses, successful prices and transport errors never attempt an observation save',async t=>{
 const f=fixture(t);await f.route();const original=fs.mkdtempSync;let observations=0;
 t.mock.method(fs,'mkdtempSync',(...args:Parameters<typeof fs.mkdtempSync>)=>{if(String(args[0]).includes('marriott-public-prices-'))observations++;return Reflect.apply(original,fs,args);});
 await f.search();const failed=proofFailure(response(directRequest));
 for(const invalid of [{...failed,profile:'other'},{...failed,query:{...failed.query,adults:1}},{...failed,page:{...failed.page,raw:'UNVALIDATED'}},{...failed,page:{...failed.page,readiness:{...failed.page!.readiness,passes:3}}},{...failed,failureContext:{status:'unbounded',page:null}},{...failed,raw:'x'.repeat(marriottPublicPriceLimit)}]){assert.equal(marriottPublicPricesMatch(invalid,directRequest),false);f.hooks.response=()=>invalid as MarriottPublicPriceResult;await assert.rejects(f.search(),error=>{assert.ok(error instanceof HotelError);assert.equal(error.code,'UNEXPECTED_RESPONSE');assert.doesNotMatch(error.message,/Public-price diagnostic|UNVALIDATED/);return true;});}
 f.hooks.response=()=>{throw new HotelHostError('timeout');};await denied(f.search(),'HOTEL_SEARCH_TIMEOUT');assert.equal(observations,0);
});

test('replacement-r3 public coverage and failures disclose the new document without account claims or old evidence',async t=>{
 const f=fixture(t);await f.route();
 const ready=response(directRequest);ready.page={...ready.page!,documentRead:'replacement',initialResponseStatus:201};
 assert.ok(marriottPublicPricesMatch(ready,directRequest));
 f.hooks.response=()=>({...ready,page:{...ready.page!,observedAt:Date.now()}});const result=await f.search();assert.match(notesText(result),/one verified replacement results document/);assert.equal(result.accountContext,'identity-verified');assert.equal(result.hotels[0]!.offers![0]!.cash!.amount,401);
 const failed=proofFailure(ready);failed.page={...failed.page!,documentRead:'replacement',initialResponseStatus:202,readiness:{destination:'absent',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1}};
 f.hooks.response=()=>failed;await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.match(e.message,/Read attempt: replacement results document; previous document evidence discarded/);assert.match(e.message,/wait not-needed; waitMs 0; passes 1/);assert.doesNotMatch(e.message,/wait expired|30000|201|identity verified/);return true;});
 const diagnostic={...failed,page:null,status:'site-changed' as const,diagnostic:{stage:'price-read' as const,selection:null,directSettling:null,priceRead:{documentRead:'replacement' as const,phase:'execution' as const,executionPart:'final-snapshot' as const,initialRead:null,pageRead:null,urlChange:null,reason:'injection-failed' as const,injectionObservation:'replaced' as const}}};
 f.hooks.response=()=>diagnostic;await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.match(e.message,/Read attempt: replacement results document/);return true;});
 for(const invalid of [{...ready,page:{...ready.page!,documentRead:'original'}},{...ready,page:{...ready.page!,readiness:{...ready.page!.readiness,wait:'expired',waitMs:1000,passes:2,destinationHint:false,rateHint:false}}},{...ready,page:{...ready.page!,initialResponseStatus:undefined}},{...ready,kind:'marriott-public-prices-v1',resolvedDestination:'Miami, FL, USA'}]){
  f.hooks.response=()=>invalid as MarriottPublicPriceResult;await denied(f.search(),'UNEXPECTED_RESPONSE');
 }
});

test('cash stay totals survive absent cancellation without invented terms or rounded-nightly pricing',()=>{
 const query={...q,payments:['cash'] as HotelQuery['payments']},out=response({...cashRequest});
 const head=[observedRoomName,'Hide Rates'],tail=['Taxes and all fees included','Member Rate','630','USD Avg / Night','1,892 Total Per Room','Select'];
 const room={name:observedRoomName,taxes:'shown' as const,year:'cash-search' as const,change:'changed' as const,rows:[...head,'Flexible Rate','Most Popular',...tail],omitted:0,observedAt:out.page!.observedAt};
 const raw=withPrimaryDetail(out,{rates:{status:'unverified' as const,reason:'rates-unparsed' as const,landing:{pathClass:'reservation' as const},room}});
 for(const [max,eligibility] of [[1892,'eligible'],[1891,'over-budget']] as const){
  const result=normalizeMarriottPublicPrices(raw,query,{budgets:{cash:{max}}});validatePriceEvidence(result,query);
  const offer=result.hotels[0]!.offers.find(offer=>offer.providerEvidence)!;
  assert.equal(offer.cash!.amount,1892);assert.equal(offer.cash!.total,1892);assert.notEqual(offer.cash!.total,630*3);
  assert.deepEqual(offer.cancellation,{});assert.equal(offerEligibility(offer,{budgets:{cash:{max}}}),eligibility);
  assert.match(notesText(result),/0 with displayed free-cancellation terms; 1 with cancellation unverified/);
  assert.doesNotMatch(result.hotels[0]!.roomsCoverage!,/deadlines are dates|cutoffs are hotel local/);
  assert.doesNotMatch(renderOffer(offer,'',true,offerEvidenceHooks.marriott.present),/cancel by|date only|Cancellation policy:/);
 }
 const mixed=normalizeMarriottPublicPrices(withPrimaryDetail(raw,{rates:{...raw.details[0]!.rates!,room:{...room,rows:[...room.rows,'Known Rate','Free cancellation before or on Nov 21, 2026',...tail]}}}),query);
 validatePriceEvidence(mixed,query);
 assert.match(notesText(mixed),/1 with displayed free-cancellation terms; 1 with cancellation unverified/);
 assert.match(mixed.hotels[0]!.roomsCoverage!,/for the rates with terms, cancellation deadlines are dates as displayed/);
});
