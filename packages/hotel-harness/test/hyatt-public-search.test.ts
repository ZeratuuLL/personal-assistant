import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {HotelHostError} from '../../browser-extension/src/hotel/host.js';
import {hyattPublicPricesMatch,type HyattPublicPriceRequest} from '../../browser-extension/src/hotel/hyatt-public-price-protocol.js';
import {hyattAccountBindingName,readHyattAccountBinding} from '../src/hyatt-account-state.js';
import {readHyattPublicRoute,hyattPublicRouteName} from '../src/hyatt-public-route.js';
import {searchHyattOrdinary,normalizeHyattPublicPrices} from '../src/hyatt-public-search.js';
import {validateHotelResult,renderHotels,filterHotels,hotelJSON} from '../src/search.js';
import {validateOffer,renderOffer} from '../src/offers.js';
import {withHotelRecovery} from '../src/recovery.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {hyattQuery as q,readyHyattResponse,readyHyattInitialResponse,hyattFixture} from './fixtures/hyatt-public.js';
const denied=(value:Promise<unknown>,code:HotelError['code'])=>assert.rejects(value,e=>e instanceof HotelError&&e.code===code);
test('Hyatt ordinary search verifies selected account around uncached nightly offers',async t=>{
 const f=hyattFixture(t);await denied(f.search(),'HYATT_PUBLIC_ROUTE_REQUIRED');assert.match(await f.route(),/existing ordinary Chrome installation hilton\/transport/);assert.deepEqual(readHyattPublicRoute('personal',f.sessions),{version:1,source:'hyatt',profile:'personal',transport:{source:'hilton',profile:'transport'}});
 const result=await f.search();validateHotelResult(result,q);assert.equal(result.version,7);assert.equal(result.accountContext,'identity-verified');assert.equal(result.rateAudience,'unverified');assert.equal(result.cached,false);assert.deepEqual(f.events,['wait','public','close']);assert.deepEqual(f.accountEvents,['wait','proof','close','wait','proof','close']);assert.equal(readHyattAccountBinding('personal',f.sessions).binding.identityDigest,'b'.repeat(64));assert.equal(result.accountProvenance!.profile,'personal');assert.equal(result.hotels[0]!.offers![0]!.cash!.amount,179);assert.equal(result.hotels[0]!.offers![0]!.cash!.total,undefined);assert.deepEqual(result.hotels[0]!.offers![0]!.publicPrice,{source:'hyatt',payment:'cash',currencyProof:'verified',unitSource:'card',modifier:'none'});assert.equal(result.paymentCoverage!.points.status,'not-requested');assert.match(result.coverage,/Partial card failures: unit-missing 1/);assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),'not-an-account');assert.deepEqual(fs.readdirSync(f.sessions.directory('hyatt','personal')).sort(),['.harness-profile.json',hyattPublicRouteName,hyattAccountBindingName].sort());
});
test('Hyatt validates finite ordinary inputs before route/cache/credentials and gates only browser recovery',async t=>{
 const f=hyattFixture(t);
 for(const [query,code] of [[{...q,occupancy:[{adults:2,childAges:[7]}]},'OCCUPANCY_UNSUPPORTED'],[{...q,occupancy:[{adults:5,childAges:[]}]},'OCCUPANCY_UNSUPPORTED'],[{...q,occupancy:[...q.occupancy,...q.occupancy,...q.occupancy]},'OCCUPANCY_UNSUPPORTED'],[{...q,currency:'EUR'},'CURRENCY_UNSUPPORTED'],[{...q,payments:['cash_points']},'PAYMENT_UNSUPPORTED'],[{...q,payments:['cash','cash_points']},'PAYMENT_UNSUPPORTED'],[{...q,destination:'person@example.com'},'INVALID_SEARCH'],[{...q,checkIn:'2026-11-31'},'INVALID_SEARCH']] as const)await denied(f.search(query as HotelQuery),code);
 await denied(f.search(q,{scanLimit:41}),'INVALID_SEARCH');assert.deepEqual(f.events,[]);
 let recovery=false,calls=0;assert.equal(await withHotelRecovery('hyatt','personal',async()=>{calls++;if(calls===1)throw new HotelError('SIGNED_OUT');return 'ok';},async()=>{recovery=true;}),'ok');assert.equal(recovery,true);assert.equal(calls,2);
});
test('Hyatt source route revalidates transport locking and rejects forged or unsafe route state',async t=>{
 const f=hyattFixture(t);await f.route();await f.sessions.locked('hilton','transport',async()=>denied(f.search(),'PROFILE_BUSY'));await f.sessions.locked('hyatt','personal',async()=>denied(f.search(),'PROFILE_BUSY'));
 const file=path.join(f.sessions.directory('hyatt','personal'),hyattPublicRouteName),original=fs.readFileSync(file,'utf8');
 for(const route of [{version:1,source:'hyatt',profile:'other',transport:{source:'hilton',profile:'transport'}},{version:1,source:'hyatt',profile:'personal',transport:{source:'hyatt',profile:'personal'}},{version:1,source:'hyatt',profile:'personal',transport:{source:'hilton',profile:'transport'},account:{}}]){fs.writeFileSync(file,JSON.stringify(route));await denied(f.search(),'HOTEL_BROWSER_STATE_INVALID');}
 fs.writeFileSync(file,original);fs.chmodSync(file,0o644);await denied(f.search(),'HOTEL_BROWSER_STATE_INVALID');fs.chmodSync(file,0o600);fs.unlinkSync(file);fs.symlinkSync(path.join(f.bridge,'account.json'),file);await denied(f.search(),'HOTEL_BROWSER_STATE_INVALID');
});
test('Hyatt proof failures save bounded private evidence with no offers and no login claim',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=req=>{const r=readyHyattResponse(req);return {...r,status:'query-unverified',diagnostic:{stage:'price-read',reason:'query-proof',elapsedMs:600,stageElapsedMs:2,settlingState:null,read:null},page:{...r.page!,status:'query-unverified',properties:[],proof:{...r.page!.proof,currency:'missing'},currencyLabel:null}};};
 await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.equal(e.code,'HYATT_PUBLIC_PROOF_UNVERIFIED');assert.match(e.message,/currency missing/);assert.match(e.message,/Stage: price-read; reason: query-proof/);assert.doesNotMatch(e.message,/auth login|saved password/);const file=e.message.match(/Public-price diagnostic: (.+)$/)?.[1];assert.ok(file);const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(fs.statSync(file).mode&0o077,0);assert.equal(fs.statSync(path.dirname(file)).mode&0o077,0);assert.equal(saved.page.properties.length,0);assert.deepEqual(saved.page.cardEvidence,['Hyatt Centric, Miami $205']);assert.deepEqual(saved.page.structure.occupancy,{header:'verified',kids:'zero'});assert.deepEqual(saved.page.structure.samples,[]);t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));return true;});
 assert.deepEqual(f.events,['wait','public','close']);
 f.hooks.response=req=>({...readyHyattResponse(req),inspection:'existing-tab'});await denied(f.search(),'UNEXPECTED_RESPONSE');
 f.hooks.response=req=>{const r=readyHyattResponse(req);r.page!.properties[0]!.currency='CAD' as never;return r;};await denied(f.search(),'UNEXPECTED_RESPONSE');
});
test('Hyatt stays nightly, preserves observed modifiers and unknown fees cannot satisfy hard stay budgets',async t=>{
 const f=hyattFixture(t);await f.route();const result=await f.search(),offer=result.hotels[0]!.offers![0]!;validateOffer(offer,q);assert.match(renderHotels(result,{}),/USD 179.00 per room\/night; final stay total unverified/);assert.doesNotMatch(renderOffer(offer),/, from|USD 537|refundable/);assert.match(renderHotels(result,{}),/Reference: https:\/\/www.hyatt.com/);assert.equal(offer.publicPrice!.payment,'cash');if(offer.publicPrice?.payment!=='cash')throw Error('fixture');assert.match(renderOffer({...offer,publicPrice:{...offer.publicPrice,modifier:'average'}}),/per room\/night, average/);
 const budget=await f.search(q,{budgets:{cash:{max:2000}}});assert.equal(budget.scan!.budgetUnverifiedOffers,1);assert.equal(filterHotels(budget,{}).length,0);assert.equal(hotelJSON(budget,{}).hotels.length,0);assert.equal(filterHotels(result,{brand:'Hyatt'}).length,0);assert.equal(filterHotels(result,{name:'Regency'}).length,1);
 for(const mutated of [{...offer,publicPrice:undefined},{...offer,cash:{...offer.cash!,currency:'unknown'}},{...offer,cash:{...offer.cash!,amount:0}},{...offer,scope:{...offer.scope,unit:'all_rooms_stay'}},{...offer,publicPrice:{...offer.publicPrice!,unitSource:'guess'}}])assert.throws(()=>validateOffer(mutated as typeof offer,q),HotelError);
 assert.throws(()=>validateHotelResult({...result,version:5},q),HotelError);assert.throws(()=>validateOffer(offer,{...q,source:'hilton'}),HotelError);
 const req:HyattPublicPriceRequest={source:'hyatt',profile:q.profile,action:'search-hyatt-public-prices-v1',query:{destination:q.destination,checkIn:q.checkIn,checkOut:q.checkOut,adults:2},scanLimit:40};assert.ok(hyattPublicPricesMatch(readyHyattResponse(req),req));assert.equal(normalizeHyattPublicPrices(readyHyattResponse(req),q,{scanLimit:40}).scan!.scanLimit,40);
});
test('Hyatt host failures and cancellation always close transport and never recover an account',async t=>{
 const f=hyattFixture(t);await f.route();
 for(const [reason,code] of [['timeout','HOTEL_SEARCH_TIMEOUT'],['cancelled','HOTEL_SEARCH_CANCELLED'],['busy','PROFILE_BUSY'],['connection-required','HOTEL_BROWSER_CONNECTION_REQUIRED'],['update-required','HOTEL_BROWSER_UPDATE_REQUIRED'],['invalid-response','UNEXPECTED_RESPONSE'],['cleanup-failed','HOTEL_CLEANUP_FAILED']] as const){f.hooks.response=()=>{throw new HotelHostError(reason);};await denied(f.search(),code);}
 assert.equal(f.events.filter(event=>event==='close').length,7);delete f.host.hyattPublicPrices;await denied(f.search(),'HOTEL_BROWSER_UPDATE_REQUIRED');
 const signal=new AbortController();signal.abort();const count=f.events.length;await denied(searchHyattOrdinary(q,{}, {sessions:f.sessions,hostFactory:f.hostFactory,signal:signal.signal}),'HOTEL_SEARCH_CANCELLED');assert.equal(f.events.length,count);
});
test('actual ordinary CLI exposes setup, source capability, search and comparison with explicit proof',async t=>{
 const f=hyattFixture(t),entry=path.join(f.root,'cli.mjs'),cwd=process.cwd(),session=path.join(cwd,'packages/hotel-harness/src/session.ts'),fixture=path.join(cwd,'packages/hotel-harness/test/fixtures/hyatt-public.ts');
 await build({entryPoints:['packages/hotel-harness/src/cli.ts'],outfile:entry,bundle:true,format:'esm',platform:'node',target:'node22',packages:'external',logLevel:'silent',plugins:[{name:'synthetic-public-transport',setup(builder){
  builder.onResolve({filter:/config\.js$/},args=>path.resolve(path.dirname(args.importer),args.path)===path.join(cwd,'packages/flight-harness/src/config.js')?{path:'config',namespace:'fixture'}:undefined);
  builder.onResolve({filter:/(?:^|\/)session\.js$/},()=>({path:'sessions',namespace:'fixture'}));builder.onResolve({filter:/hotel\/host\.js$/},()=>({path:'host',namespace:'fixture'}));
  builder.onLoad({filter:/.*/,namespace:'fixture'},args=>args.path==='config'?{contents:`export const projectRoot=${JSON.stringify(cwd)},profilesDir=${JSON.stringify(f.sessions.root)},legacyProfilesDir=${JSON.stringify(path.join(cwd,'.data/browser-profiles'))},chromeExecutable='/unused';`,loader:'js'}:args.path==='sessions'?{contents:`export * from ${JSON.stringify(session)};import {Sessions as Base} from ${JSON.stringify(session)};export class Sessions extends Base {constructor(root=${JSON.stringify(f.sessions.root)}){super(root);}}`,loader:'ts',resolveDir:cwd}:{contents:`import {readyHyattInitialResponse} from ${JSON.stringify(fixture)};export class HotelHostError extends Error {constructor(reason){super(reason);this.reason=reason;}} export async function createHotelHost(){return {wait:async()=>{},close:async()=>{},checkHyatt:async req=>({status:'authenticated',proof:{salt:req.action==='attach'?req.salt:req.expected.salt,identityDigest:'b'.repeat(64)}}),hyattPublicPrices:async req=>{if(req.tabId!==undefined)throw Error('Ordinary mode must own its tab');return readyHyattInitialResponse(req);}}}`,loader:'js',resolveDir:cwd});
 }}]});fs.symlinkSync(path.join(cwd,'node_modules'),path.join(f.root,'node_modules'),'dir');fs.writeFileSync(path.join(f.root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}),{mode:0o600});
 const run=(args:string[])=>spawnSync(process.execPath,[entry,...args],{cwd,encoding:'utf8',timeout:10000}),flags=['--source','hyatt','--profile','personal','--destination','Miami, FL, USA','--check-in','2026-11-23','--check-out','2026-11-26','--adults','2'];
 const sources=run(['sources']);assert.equal(sources.status,0,sources.stderr);assert.match(sources.stdout,/hyatt — Hyatt; .*session-first saved-credential recovery/);
 const setup=run(['browser','setup','--source','hyatt','--profile','personal','--transport-source','hilton','--transport-profile','transport']);assert.equal(setup.status,0,setup.stderr);assert.match(setup.stdout,/reusable account verification and saved-credential fallback/);
 const search=run(['search',...flags,'--json','--scan-limit','40']);assert.equal(search.status,0,search.stderr);const result=JSON.parse(search.stdout);assert.equal(result.version,7);assert.equal(result.hotels[0].offers[0].cash.amount,155.17);assert.equal(result.hotels[0].offers[1].points.amount,21000);assert.equal(result.scan.candidateHotels,null);assert.equal(result.scan.captures.length,2);assert.equal(result.hotels[0].offers[0].cash.total,undefined);assert.equal(result.paymentCoverage.points.status,'available');
 const text=run(['search',...flags,'--payments','cash']);assert.equal(text.status,0,text.stderr);assert.match(text.stdout,/per room\/night, from average; final stay total unverified/);assert.doesNotMatch(text.stdout,/World of Hyatt points/);
 const compare=run(['compare',...flags,'--scan-limit','40']);assert.equal(compare.status,0,compare.stderr);assert.match(compare.stdout,/Account identity verified for personal before and after retrieval/);assert.match(compare.stdout,/Room type, cancellation/);assert.match(compare.stdout,/21,000 World of Hyatt points per room\/night/);assert.match(compare.stdout,/sequential/);assert.match(compare.stdout,/Reference:/);
 const points=run(['search',...flags,'--payments','points','--json']);assert.equal(points.status,0,points.stderr);const award=JSON.parse(points.stdout);assert.equal(award.hotels[0].offers.length,1);assert.equal(award.hotels[0].offers[0].points.amount,21000);assert.equal(award.paymentCoverage.cash.status,'not-requested');
 const unsupported=run(['search',...flags,'--payments','cash_points']);assert.equal(unsupported.status,1);assert.match(unsupported.stderr,/PAYMENT_UNSUPPORTED/);
});

test('Hyatt reports a possibly persisted currency choice after success and failed confirmation',async t=>{
 const f=hyattFixture(t);await f.route();
 f.hooks.response=req=>{const r=readyHyattResponse(req);r.operations.currency={outcome:'selected',reason:null,displayed:'USD',options:['US Dollar'],preferenceMayPersist:true,opened:true,selected:true};return r;};
 const result=await f.search();assert.match(result.coverage,/currency preference may persist for later browsing/);
 f.hooks.response=req=>{const r=readyHyattResponse(req);return {...r,status:'query-unverified',page:null,diagnostic:{stage:'currency',reason:'query-proof',elapsedMs:300,stageElapsedMs:40,settlingState:null,read:null},operations:{currency:{outcome:'unverified',reason:'selection-unconfirmed',displayed:'Hotel Currency',options:['US Dollar'],preferenceMayPersist:true,opened:true,selected:true},guests:null}};};
 await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.equal(e.code,'HYATT_PUBLIC_PROOF_UNVERIFIED');assert.match(e.message,/Currency: unverified \(selection-unconfirmed\)/);assert.match(e.message,/currency preference may persist for later browsing/);const file=e.message.match(/Public-price diagnostic: (.+)$/)?.[1];assert.ok(file);const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(saved.page,null);assert.equal(saved.operations.currency.selected,true);t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));return true;});
});

test('ordinary Hyatt failure displays only finite same-read capture evidence and preserves null prices',async t=>{
 const f=hyattFixture(t);await f.route();
 const counters={scripts:2,flightScripts:1,channel1Scripts:1,metadataScripts:0,skippedScripts:1,inputBytes:80,rows:1,nodes:1,candidates:0,unresolvedReferences:0,totalSummaries:0,cappedSummaries:0,cappedTaxes:0};
 for(const initialCapture of [{outcome:'schema-invalid' as const},{outcome:'reader-rejected' as const,state:'ready' as const,status:'not-found' as const,counters}]){
  f.hooks.response=req=>({...readyHyattInitialResponse(req),status:'site-changed',initialData:null,diagnostic:{stage:'price-read',reason:'page-invalid',elapsedMs:3032,stageElapsedMs:100,settlingState:null,read:{operation:'price-page',settlement:'resolved',elapsedMs:48,budgetMs:8000},initialCapture}});
  await assert.rejects(f.search(),e=>{
   assert.ok(e instanceof HotelError);assert.equal(e.code,'SITE_CHANGED');assert.match(e.message,new RegExp('Initial capture: '+initialCapture.outcome));
   if(initialCapture.outcome==='reader-rejected')assert.match(e.message,/\(not-found\); scripts 2; flight scripts 1; rows 1; candidates 0/);
   assert.doesNotMatch(e.message,/auth login|saved password|Hyatt South Beach|155\.17|hotelSummaries|props|account/);
   const file=e.message.match(/Public-price diagnostic: (.+)$/)?.[1];assert.ok(file);const saved=JSON.parse(fs.readFileSync(file,'utf8'));
   assert.equal(saved.initialData,null);assert.equal(saved.page,null);assert.deepEqual(saved.diagnostic.initialCapture,initialCapture);assert.equal(fs.statSync(file).mode&0o077,0);t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));return true;
  });
 }
 assert.deepEqual(f.events,['wait','public','close','wait','public','close']);
});

test('ordinary initial-data refusals use existing error codes and finite evidence with no recovery',async t=>{
 const f=hyattFixture(t);await f.route();const counters={scripts:2,flightScripts:0,channel1Scripts:0,metadataScripts:0,skippedScripts:2,inputBytes:0,rows:0,nodes:0,candidates:0,unresolvedReferences:0,totalSummaries:0,cappedSummaries:0,cappedTaxes:0};
 for(const [status,navigationStatus,headings,code] of [['access-denied',403,'none','ACCESS_DENIED'],['rate-limited',429,'none','ACCESS_DENIED'],['challenge',200,'challenge','HYATT_PUBLIC_VERIFICATION_REQUIRED']] as const){
  f.hooks.response=req=>({...readyHyattInitialResponse(req),status,initialData:null,diagnostic:{stage:'price-read',reason:'refusal',elapsedMs:3032,stageElapsedMs:100,settlingState:null,read:{operation:'price-page',settlement:'resolved',elapsedMs:48,budgetMs:8000},initialCapture:{outcome:'reader-rejected',state:'ready',status:'not-found',counters,publicPage:{navigationStatus,headings}}}});
  await assert.rejects(f.search(),e=>{assert.ok(e instanceof HotelError);assert.equal(e.code,code);assert.match(e.message,new RegExp('navigation status '+navigationStatus+'; headings '+headings+'; refusal '+status));assert.match(e.message,/reader-rejected \(not-found\)/);assert.doesNotMatch(e.message,/auth login|saved password|155\.17|hotelSummaries/);const file=e.message.match(/Public-price diagnostic: (.+)$/)?.[1];assert.ok(file);const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(saved.initialData,null);assert.equal(saved.page,null);assert.equal(saved.status,status);t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));return true;});
 }
 assert.deepEqual(f.events,['wait','public','close','wait','public','close','wait','public','close']);
});
