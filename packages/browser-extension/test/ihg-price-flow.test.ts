import test from 'node:test';
import assert from 'node:assert/strict';
import { HotelFlowError } from '../src/hotel/runtime.js';
import {performIhgPriceSearch} from '../src/hotel/providers/ihg/search.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {ihgAccountDocument,ihgAccountPage} from '../src/hotel/providers/ihg/account-page.js';
import {ihgDestinationRedirectPage,type IhgPublicRoutePhase} from '../src/hotel/providers/ihg/search-page.js';
import {type IhgPropertyProjection} from '../src/hotel/providers/ihg/search-page.js';
import {ihgCatalogPage,type IhgCatalogPagePhase} from '../src/hotel/providers/ihg/search-page.js';
import {ihgOffersPage} from '../src/hotel/providers/ihg/search-page.js';
import {fallbackIhgPriceRewards,ihgPriceResultMatchesRequest,type IhgPriceRequest,type IhgPricedHotel,type IhgRewardSummary} from '../src/hotel/providers/ihg/protocol.js';

const member='1234567890';
const expected=await hotelAccountProof('a'.repeat(64),member);
const request:IhgPriceRequest={source:'ihg',profile:'example',action:'search-prices-v1',expected,query:{destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,currency:'USD',payments:['cash']},scanLimit:1,name:null,brand:null};
const resultUrl='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami%2C+Florida%2C+United+States&qCiD=23&qCoD=26&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
const rewrittenResultUrl=(()=>{const url=new URL(resultUrl);url.searchParams.sort();return url.href;})();
const roomUrl=resultUrl.replace('/hotel-search?','/select-roomrate?')+'&qSlH=MIABV';
const property:IhgPropertyProjection={code:'MIABV',name:'Holiday Inn Miami',address:'Miami, FL',brand:'Holiday Inn',availability:'AVAILABLE',distanceKm:null,rating:null,roomLink:roomUrl};
const hotel:IhgPricedHotel={...property,quotes:[{roomCode:'KNG',roomName:'King Room',description:'',rateCode:'FLEX',rateName:'Flexible Rate',refundable:true,memberRate:false,cancellation:'Cancel before the stated deadline.',cancellationDeadline:'2026-11-22T18:00:00',averageNightlyBase:100,averageNightlyWithFees:110,averageNightlyWithTaxes:120,stayTotalWithTaxes:360,charges:[]}],rewards:fallbackIhgPriceRewards(request)};

type ScriptCall={world:'MAIN'|'ISOLATED';func:Function;documentIds?:string[];frameIds?:number[];args:any[]};
function fixture({accountReply=undefined as undefined|((loginOpened:boolean)=>unknown),permission=true,signedOut=false,restoreSession=false,pendingAccount=false,cleanupFails=false,candidateCount=1,catalogProperty=property,rewriteResults=false,scriptFailure=false,routeMissing=false,routeDocumentMismatch=false,routeMalformed=false,routeStatus=null as null|'destination-ambiguous'|'access-denied'|'rate-limited'|'network-error'|'site-changed'|'query-unverified',routePhase='destination-selection' as IhgPublicRoutePhase,catalogStatus=null as null|'destination-ambiguous'|'access-denied'|'rate-limited'|'network-error'|'site-changed'|'query-unverified',catalogFailurePhase='property-projection' as IhgCatalogPagePhase,propertyUnavailable=false,offersUnavailable=false,offersFailurePhase=null as null|'offers-response-href'|'offers-response-5xx',routeRejects=[] as ('same'|'replace'|'move')[],offersResult=undefined as unknown}={}){
 // `routeRejects`: successive route injections rejected by Chrome, after optionally
 // replacing the document at the same href ('replace') or moving it ('move').
 const rejections=[...routeRejects];let routeCalls=0;
 let currentUrl='https://example.com/',document=0,next=2,created=0,focused=0,loginOpened=false,propertyReads=0,resultDocumentReads=0,localWrites=0;
 const rows=new Map<number,any>([[1,{id:1,windowId:7,url:currentUrl,status:'complete'}]]),updates:{url?:string;active?:true}[]=[],scripts:ScriptCall[]=[],removed:number[]=[];
 const local:Record<string,unknown>={},session:Record<string,unknown>={};
 const area=(data:Record<string,unknown>,isLocal=false)=>({get:async(key:string)=>structuredClone({[key]:data[key]}),set:async(value:Record<string,unknown>)=>{if(isLocal&&cleanupFails&&++localWrites>1)throw Error('PRIVATE cleanup failure');Object.assign(data,structuredClone(value));}});
 const api:any={
  storage:{local:area(local,true),session:area(session)},
  permissions:{contains:async()=>permission},
  windows:{getAll:async()=>[{id:7,type:'normal'}],update:async()=>{focused++;throw Error('focus forbidden');}},
  tabs:{
   onCreated:{addListener(){},removeListener(){}},
   create:async(options:any)=>{created++;assert.equal(options.active,false);assert.equal(options.url,'about:blank');const tab={id:next++,windowId:7,url:'about:blank',status:'complete'};rows.set(tab.id,tab);return tab;},
   update:async(id:number,options:any)=>{assert.equal(options.active,undefined,'flow must never activate a tab');updates.push({...options});currentUrl=rewriteResults&&options.url===resultUrl?rewrittenResultUrl:options.url;document++;const tab={...rows.get(id),url:currentUrl,status:'complete'};rows.set(id,tab);return tab;},
   query:async()=>[...rows.values()],
   get:async(id:number)=>{const tab=rows.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return tab;},
   remove:async(id:number)=>{removed.push(id);rows.delete(id);},
  },
  scripting:{executeScript:async(options:any)=>{
   scripts.push({world:options.world,func:options.func,documentIds:options.target.documentIds,frameIds:options.target.frameIds,args:options.args});
   const documentId='doc'+document;
   if(options.func===ihgAccountDocument){if(currentUrl.includes('/hotel-search'))resultDocumentReads++;return [{documentId,result:'ready'}];}
   if(options.func===ihgAccountPage){
    if(options.args[1]==='login'){loginOpened=true;return [{documentId,result:{state:'login-opened'}}];}
    if(pendingAccount)return [{documentId,result:{state:'pending',stage:'ihg-controls-unavailable'}}];
    if(accountReply)return [{documentId,result:accountReply(loginOpened)}];
    // A signed-out page answer names its fixed reason (v10); it is read twice.
    return [{documentId,result:signedOut&&!(restoreSession&&loginOpened)?{state:'signed-out',stage:'ihg-sdk-unauthorized'}:{state:'authenticated',identity:member}}];
   }
   if(options.func===ihgDestinationRedirectPage){
    routeCalls++;const rejection=rejections.shift();
    if(rejection){
     if(rejection!=='same')document++;
     if(rejection==='move'){currentUrl='https://www.ihg.com/hotels/us/en/reservation?moved=1';rows.set(options.target.tabId,{...rows.get(options.target.tabId),url:currentUrl});}
     throw Error('PRIVATE injection rejected');
    }
   }
   if(options.func===ihgDestinationRedirectPage)return routeMissing?[]:[{documentId:routeDocumentMismatch?'other-document':documentId,result:routeMalformed?{status:'ready',phase:'destination-response-json',resolvedDestination:null,redirectUrl:null}:routeStatus?{status:routeStatus,phase:routePhase,resolvedDestination:null,redirectUrl:null}:{status:'ready',phase:'ready',resolvedDestination:'Miami, Florida, United States',redirectUrl:resultUrl}}];
   if(options.func===ihgCatalogPage){if(scriptFailure)throw Error('PRIVATE script rejection');propertyReads++;const status=catalogStatus??(propertyUnavailable?'unavailable':'ready'),result=status==='ready'?{status,phase:'property-projection',resolvedDestination:'Miami, Florida, United States',resultsHref:resultUrl,candidateCount,property:catalogProperty}:{status,phase:catalogFailurePhase,resolvedDestination:null,resultsHref:null,candidateCount:0,property:null};return [{documentId,result}];}
   if(options.func===ihgOffersPage)return [{documentId,result:offersResult!==undefined?structuredClone(offersResult):offersFailurePhase?{status:'site-changed',phase:offersFailurePhase,hotel:null,rewardSummary:null}:offersUnavailable?{status:'unavailable',phase:'offers-projection',hotel:null,rewardSummary:null}:{status:'ready',phase:'offers-projection',hotel,rewardSummary:hotel.rewards.summary}}];
   throw Error('unexpected page function '+options.func.name);
  }},
  runtime:{id:'fixture',getURL:(path:string)=>'chrome-extension://fixture/'+path,onMessage:{addListener(){},removeListener(){}}},
 };
 return {api,local,rows,updates,scripts,removed,counts:()=>({created,focused,propertyReads,resultDocumentReads}),routeCalls:()=>routeCalls};
}

test('permission absence opens no tab and performs no page work',async()=>{
 const f=fixture({permission:false}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'permission-required');assert.equal(answer.result.phase,'initialization');assert.equal(answer.cleanupComplete,true);
 assert.deepEqual(f.counts(),{created:0,focused:0,propertyReads:0,resultDocumentReads:0});assert.deepEqual(f.updates,[]);assert.deepEqual(f.scripts,[]);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
});

test('signed-out account stops before route, property, and offers work',async()=>{
 const f=fixture({signedOut:true}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'signed-out');assert.equal(answer.result.phase,'initial-account');assert.equal(answer.cleanupComplete,true);
 assert.equal(f.scripts.some(call=>[ihgDestinationRedirectPage,ihgCatalogPage,ihgOffersPage].includes(call.func as any)),false);
 assert.equal(f.counts().focused,0);assert.deepEqual(f.removed,[2]);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
});

// v15: a Chrome-rejected route injection is retried once only after a pinned
// same-href document replacement; every other rejection is a fixed terminal phase.
test('a rejected destination route is retried once only after a same-href document replacement',async()=>{
 const replaced=fixture({routeRejects:['replace']}),ok=await performIhgPriceSearch(request,replaced.api,new AbortController().signal);
 assert.equal(ok.result.status,'complete');assert.equal(replaced.routeCalls(),2);assert.equal(ihgPriceResultMatchesRequest(ok.result,request),true);
 for(const [rejects,phase,calls] of [[['same'],'destination-injection-rejected',1],[['replace','same'],'destination-injection-replaced',2],[['replace','replace'],'destination-injection-replaced',2],[['move'],'destination-injection-moved',1]] as const){
  const f=fixture({routeRejects:[...rejects]}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(answer.result.status,'site-changed',phase);assert.equal(answer.result.phase,phase);assert.equal(f.routeCalls(),calls,phase);
  assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|injection rejected/);
  assert.equal(f.scripts.some(call=>call.func===ihgCatalogPage||call.func===ihgOffersPage),false,'no search after a failed route');assert.equal(answer.cleanupComplete,true);
 }
});

test('initial account performs one silent session restore before searching',async()=>{
 const f=fixture({signedOut:true,restoreSession:true}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'complete');assert.equal(answer.result.phase,'completed');assert.equal(answer.result.accountStage,null);
 // v10: the initial signed-out inspection adds one same-document confirmation read.
 assert.equal(f.scripts.filter(call=>call.func===ihgAccountPage).length,6);
 assert.deepEqual(f.updates.map(update=>update.url),['https://www.ihg.com/hotels/us/en/reservation','https://www.ihg.com/hotels/us/en/reservation',resultUrl,'https://www.ihg.com/hotels/us/en/reservation']);
 assert.equal(f.counts().focused,0);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
});

// v12 (price v20): SDK identity beside the site's visible Sign In is not a session.
test('an SDK-only bound identity takes one silent native Sign In; a persistent form stops signed-out before search',async()=>{
 const f=fixture({accountReply:opened=>opened?{state:'signed-out',stage:'ihg-password-visible'}:{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:member}});
 const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'signed-out');assert.equal(answer.result.phase,'initial-account');assert.equal(answer.result.accountStage,'ihg-password-visible');
 assert.equal(f.scripts.filter(call=>call.func===ihgAccountPage&&call.args[1]==='login').length,1,'exactly one native Sign In');
 assert.equal(f.scripts.some(call=>[ihgDestinationRedirectPage,ihgCatalogPage,ihgOffersPage].includes(call.func as any)),false);
 assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);assert.doesNotMatch(JSON.stringify(answer),new RegExp(member));
});
test('an SDK-only identity for a different account is a mismatch with no Sign In click',async()=>{
 const f=fixture({accountReply:()=>({state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'other-PRIVATE'})});
 const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'identity-mismatch');assert.equal(answer.result.phase,'initial-account');
 assert.equal(f.scripts.some(call=>call.func===ihgAccountPage&&call.args[1]==='login'),false);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
});

test('successful flow uses one inactive tab, exact execution worlds, and owned cleanup',async()=>{
 const f=fixture({candidateCount:7}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'complete');assert.equal(answer.result.phase,'completed');assert.equal(answer.cleanupComplete,true);
 assert.equal(answer.result.hotels[0]?.code,'MIABV');assert.equal(answer.result.candidateHotels,7);assert.equal(answer.result.scannedHotels,1);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
 assert.deepEqual(f.scripts.filter(call=>[ihgDestinationRedirectPage,ihgCatalogPage,ihgOffersPage].includes(call.func as any)).map(call=>[call.func,call.world]),[
  [ihgDestinationRedirectPage,'MAIN'],[ihgCatalogPage,'MAIN'],[ihgOffersPage,'MAIN'],
 ]);
 assert.ok(f.scripts.filter(call=>[ihgDestinationRedirectPage,ihgCatalogPage,ihgOffersPage].includes(call.func as any)).every(call=>call.documentIds?.length===1));
 assert.equal(f.scripts.find(call=>call.func===ihgOffersPage)?.args[0],resultUrl);assert.equal(f.scripts.find(call=>call.func===ihgOffersPage)?.args[1],resultUrl);
 assert.deepEqual(f.updates.map(update=>update.url),['https://www.ihg.com/hotels/us/en/reservation',resultUrl,'https://www.ihg.com/hotels/us/en/reservation']);
 assert.deepEqual(f.counts(),{created:1,focused:0,propertyReads:1,resultDocumentReads:3});assert.deepEqual(f.removed,[]);assert.equal(f.rows.size,2);assert.deepEqual((f.local.hotelIhgHumanOwnershipV1 as any).example.owned,[2]);
});

test('repeated searches keep one session anchor and remove only the transient search tab',async()=>{
 const f=fixture();const first=await performIhgPriceSearch(request,f.api,new AbortController().signal),root=(f.local.hotelIhgHumanOwnershipV1 as any).example.root;
 assert.equal(first.result.status,'complete');assert.equal(root,2);assert.deepEqual([...f.rows.keys()],[1,2]);
 const second=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(second.result.status,'complete');assert.equal(second.cleanupComplete,true);assert.equal((f.local.hotelIhgHumanOwnershipV1 as any).example.root,root);
 assert.deepEqual((f.local.hotelIhgHumanOwnershipV1 as any).example.owned,[2]);assert.deepEqual([...f.rows.keys()],[1,2]);assert.deepEqual(f.removed,[3]);assert.equal(f.counts().created,2);
});

// The first search leaves a v2 anchor on tab 2; clearing the session generation
// models a Hotels extension reload with that anchor tab still open.
async function staleSearch(){
 const f=fixture();assert.equal((await performIhgPriceSearch(request,f.api,new AbortController().signal)).result.status,'complete');
 const session=f.api.storage.session;await session.set({hotelIhgOwnershipSessionV1:undefined});
 assert.equal((await session.get('hotelIhgOwnershipSessionV1')).hotelIhgOwnershipSessionV1,undefined);
 // Record every later injection target; the stale anchor tab must never appear.
 const targets:number[]=[],execute=f.api.scripting.executeScript;f.api.scripting.executeScript=async(options:any)=>{targets.push(options.target.tabId);return execute(options);};
 return {f,session,targets,saved:structuredClone(f.local),tab:structuredClone(f.rows.get(2)),removed:f.removed.length};
}
// Byte-unchanged stale record, and tab 2 never updated, injected or removed.
function staleUntouched(s:Awaited<ReturnType<typeof staleSearch>>,local=true){
 if(local)assert.deepEqual(s.f.local,s.saved);assert.deepEqual(s.f.rows.get(2),s.tab);
 assert.equal(s.targets.includes(2),false);assert.equal(s.f.removed.slice(s.removed).includes(2),false);
}
test('authenticated search beside a stale-generation anchor uses one fresh tab and leaves the anchor untouched',async()=>{
 const s=await staleSearch(),answer=await performIhgPriceSearch(request,s.f.api,new AbortController().signal);
 assert.equal(answer.result.status,'complete');assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
 staleUntouched(s);assert.equal((await s.session.get('hotelIhgOwnershipSessionV1')).hotelIhgOwnershipSessionV1,undefined);
 assert.deepEqual(s.f.removed.slice(s.removed),[3]);assert.deepEqual([...s.f.rows.keys()],[1,2]);assert.ok(s.targets.length>0&&s.targets.every(id=>id===3));
});
test('stale-anchor search failures, cancellation, cleanup failure and continuity races close only the fresh tab',async()=>{
 for(const scenario of ['signed-out','mismatch','cancel','cleanup','record','generation'] as const){
  const s=await staleSearch(),controller=new AbortController(),api=s.f.api,execute=api.scripting.executeScript;
  if(scenario==='signed-out'||scenario==='mismatch')api.scripting.executeScript=async(options:any)=>{const rows=await execute(options);if(options.func===ihgAccountPage&&options.args[1]!=='login')rows[0].result=scenario==='signed-out'?{state:'signed-out',stage:'ihg-sdk-unauthorized'}:{state:'authenticated',identity:'other-PRIVATE'};return rows;};
  if(scenario==='cancel')api.scripting.executeScript=async(options:any)=>{if(options.func===ihgCatalogPage)controller.abort();return execute(options);};
  if(scenario==='cleanup')api.tabs.remove=async(id:number)=>{if(id===3)throw Error('PRIVATE blocked');s.f.removed.push(id);s.f.rows.delete(id);};
  // Change the stored anchor or ownership generation after the final account proof.
  if(scenario==='record'||scenario==='generation')api.scripting.executeScript=async(options:any)=>{const rows=await execute(options);if(options.func===ihgOffersPage){if(scenario==='record')(s.f.local.hotelIhgHumanOwnershipV1 as any).example.documentId='changed-document';else await s.session.set({hotelIhgOwnershipSessionV1:'e'.repeat(64)});}return rows;};
  const answer=await performIhgPriceSearch(request,api,controller.signal);
  const status={'signed-out':'signed-out',mismatch:'identity-mismatch',cancel:'cancelled',cleanup:'cleanup-failed',record:'site-changed',generation:'site-changed'}[scenario];
  assert.equal(answer.result.status,status,scenario);assert.deepEqual(answer.result.hotels,[],scenario);assert.equal(answer.cleanupComplete,scenario!=='cleanup',scenario);
  staleUntouched(s,scenario!=='record');assert.deepEqual([...s.f.rows.keys()],scenario==='cleanup'?[1,2,3]:[1,2],scenario);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
  if(scenario==='record')assert.equal((s.f.local.hotelIhgHumanOwnershipV1 as any).example.documentId,'changed-document');
  if(scenario==='generation')assert.equal((await s.session.get('hotelIhgOwnershipSessionV1')).hotelIhgOwnershipSessionV1,'e'.repeat(64));
 }
});

test('route failures propagate their closed phase without a results navigation or retry',async()=>{
 for(const [routeStatus,routePhase] of [['destination-ambiguous','destination-selection'],['site-changed','destination-response-json'],['query-unverified','redirect-proof']] as const){const f=fixture({routeStatus,routePhase}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);assert.equal(answer.result.status,routeStatus==='destination-ambiguous'?'query-unverified':routeStatus);assert.equal(answer.result.phase,routePhase);assert.equal(f.counts().propertyReads,0);assert.deepEqual(f.updates.map(update=>update.url),['https://www.ihg.com/hotels/us/en/reservation']);assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);}
});

test('route transport and invalid envelopes retain a value-free closed phase',async()=>{
 for(const [options,phase] of [[{routeMissing:true},'destination-shape'],[{routeDocumentMismatch:true},'destination-response-document'],[{routeMalformed:true},'destination-response-json']] as const){
  const answer=await performIhgPriceSearch(request,fixture(options).api,new AbortController().signal);
  assert.equal(answer.result.status,'site-changed');assert.equal(answer.result.phase,phase);assert.deepEqual(answer.result.hotels,[]);assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
 }
});

test('results pin accepts a query-equivalent provider rewrite',async()=>{
 const f=fixture({rewriteResults:true,candidateCount:4}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'complete');assert.equal(answer.result.candidateHotels,4);assert.equal(f.scripts.find(call=>call.func===ihgOffersPage)?.args[0],rewrittenResultUrl);
});

test('catalog projection receives the route-resolved destination on the pinned results document',async()=>{
 const f=fixture({candidateCount:4}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal),catalog=f.scripts.find(call=>call.func===ihgCatalogPage);
 assert.equal(answer.result.status,'complete');assert.equal(catalog?.args[0],resultUrl);assert.equal(catalog?.args[2],'Miami, Florida, United States');assert.deepEqual(catalog?.documentIds,['doc2']);
});

test('catalog destination mismatch is terminal before offers',async()=>{
 const f=fixture({catalogStatus:'destination-ambiguous'}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'query-unverified');assert.equal(answer.result.phase,'property-projection');assert.equal(f.scripts.some(call=>call.func===ihgOffersPage),false);
});

test('closed catalog href failures reach the ordinary result without running offers',async()=>{
 const f=fixture({catalogStatus:'site-changed',catalogFailurePhase:'results-response-href'}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'site-changed');assert.equal(answer.result.phase,'results-response-href');assert.deepEqual(answer.result.hotels,[]);
 assert.equal(f.scripts.some(call=>call.func===ihgOffersPage),false);assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
});

test('catalog destination lookup phases reach the ordinary result unchanged, once, without offers',async()=>{
 for(const [catalogStatus,catalogFailurePhase,status] of [['site-changed','catalog-input-config','site-changed'],['site-changed','catalog-config-timeout-absent','site-changed'],['site-changed','catalog-config-lexical','site-changed'],['site-changed','catalog-destination-response-5xx','site-changed'],['destination-ambiguous','catalog-destination-match','query-unverified']] as const){
  const f=fixture({catalogStatus,catalogFailurePhase}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(answer.result.status,status,catalogFailurePhase);assert.equal(answer.result.phase,catalogFailurePhase);assert.deepEqual(answer.result.hotels,[]);
  assert.equal(f.scripts.filter(call=>call.func===ihgCatalogPage).length,1,'no catalog retry');assert.equal(f.scripts.find(call=>call.func===ihgCatalogPage)!.args.at(-1),10000,'fixed configuration wait bound');assert.equal(f.scripts.some(call=>call.func===ihgOffersPage),false);
  assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
 }
});

test('unexpected scripting rejection fails closed as site-changed',async()=>{
 const f=fixture({scriptFailure:true}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'site-changed');assert.equal(answer.result.phase,'property-projection');assert.deepEqual(answer.result.hotels,[]);
 assert.equal(answer.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
});

test('missing requested property or admissible cash offers reports pricing unavailable',async()=>{
 for(const options of [{propertyUnavailable:true},{offersUnavailable:true}]){
  const answer=await performIhgPriceSearch(request,fixture(options).api,new AbortController().signal);
  assert.equal(answer.result.status,'pricing-unavailable');assert.ok(['property-projection','offers-projection'].includes(answer.result.phase));assert.deepEqual(answer.result.hotels,[]);assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
 }
});

test('closed offers response phases reach the ordinary result without response data',async()=>{
 for(const phase of ['offers-response-href','offers-response-5xx'] as const){
  const answer=await performIhgPriceSearch(request,fixture({offersFailurePhase:phase}).api,new AbortController().signal);
  assert.equal(answer.result.status,'site-changed');assert.equal(answer.result.phase,phase);assert.deepEqual(answer.result.hotels,[]);
  assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
 }
});

test('separated offers projection phases reach the ordinary result with their own status',async()=>{
 const lists=['products','rate-plans','offers'].flatMap(name=>['absent','type','limit'].map(kind=>'offers-projection-'+name+'-'+kind));
 for(const phase of lists){
  const answer=await performIhgPriceSearch(request,fixture({offersFailurePhase:phase as any}).api,new AbortController().signal);
  assert.equal(answer.result.status,'site-changed',phase);assert.equal(answer.result.phase,phase);assert.deepEqual(answer.result.hotels,[]);
  assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true,phase);
 }
 for(const phase of ['offers-projection-currency-absent','offers-projection-currency-unsupported'] as const){
  const answer=await performIhgPriceSearch(request,fixture({offersResult:{status:'query-unverified',phase,hotel:null,rewardSummary:null}}).api,new AbortController().signal);
  assert.equal(answer.result.status,'query-unverified',phase);assert.equal(answer.result.phase,phase);assert.deepEqual(answer.result.hotels,[]);
  assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true,phase);
 }
});

test('external cancellation during initial account is cancelled without account stage',async()=>{
 const f=fixture({pendingAccount:true}),controller=new AbortController();
 const pending=performIhgPriceSearch(request,f.api,controller.signal);setTimeout(()=>controller.abort(),10);
 const answer=await pending;
 assert.equal(answer.result.status,'cancelled');assert.equal(answer.result.phase,'initial-account');assert.equal(answer.result.accountStage,null);
 assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);
});

// v23: account diagnostics come only from inspections the check already made.
const searchCalls=(f:ReturnType<typeof fixture>)=>f.scripts.filter(call=>[ihgDestinationRedirectPage,ihgCatalogPage,ihgOffersPage].includes(call.func as any)).length;
const accountReads=(f:ReturnType<typeof fixture>)=>f.scripts.filter(call=>call.func===ihgAccountPage&&call.args[1]==='inspect').length;
test('initial account deadline reports the latest pending stage of that check, without extra reads',async()=>{
 const originalNow=Date.now;let now=0;Date.now=()=>now;
 try{
  let replies=0;const f=fixture({accountReply:()=>{now+=20000;return {state:'pending',stage:++replies===1?'ihg-sdk-missing-loading':'ihg-sdk-missing-complete'};}});
  const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(answer.result.status,'timeout');assert.equal(answer.result.phase,'initial-account');assert.equal(answer.result.accountStage,'ihg-sdk-missing-complete');
  assert.equal(accountReads(f),2,'the 35s check deadline is unchanged and no read is added');assert.equal(f.scripts.some(call=>call.func===ihgAccountPage&&call.args[1]==='login'),false);assert.equal(searchCalls(f),0);
  assert.equal(answer.cleanupComplete,true);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);assert.doesNotMatch(JSON.stringify(answer),new RegExp(member));
 }finally{Date.now=originalNow;}
});
test('a timeout thrown inside the account check keeps its last pending stage; other thrown failures do not',async()=>{
 for(const [reason,stage] of [['timeout','ihg-controls-unavailable'],['network-error',null],['site-changed',null]] as const){
  let replies=0;const f=fixture({accountReply:()=>{if(++replies===2)throw new HotelFlowError(reason);return {state:'pending',stage:'ihg-controls-unavailable'};}});
  const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(answer.result.status,reason,reason);assert.equal(answer.result.phase,'initial-account',reason);assert.equal(answer.result.accountStage,stage,reason);
  assert.equal(searchCalls(f),0,reason);assert.equal(answer.cleanupComplete,true,reason);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true,reason);
 }
});
test('terminal account states carry only their own current finite stage',async()=>{
 for(const [reply,status,stage] of [
  [{state:'site-changed',stage:'ihg-sdk-error'},'site-changed','ihg-sdk-error'],
  [{state:'network-error',stage:'ihg-identity-timeout'},'network-error','ihg-identity-timeout'],
  [{state:'access-denied',stage:'ihg-human-verification'},'challenge','ihg-human-verification'],
  [{state:'access-denied'},'access-denied',null],
 ] as const){
  // A pending stage first must not leak into the terminal answer.
  let replies=0;const f=fixture({accountReply:()=>++replies===1?{state:'pending',stage:'ihg-controls-unavailable'}:reply});
  const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(answer.result.status,status,status);assert.equal(answer.result.phase,'initial-account',status);assert.equal(answer.result.accountStage,stage,status);
  assert.equal(searchCalls(f),0,status);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true,status);
 }
});
test('the final account check never inherits an initial pending stage',async()=>{
 for(const finalPending of [false,true]){
  let f!:ReturnType<typeof fixture>,initial=0,final=0;
  f=fixture({accountReply:()=>{
   if(searchCalls(f)===0)return ++initial===1?{state:'pending',stage:'ihg-sdk-missing-loading'}:{state:'authenticated',identity:member};
   if(finalPending&&++final===1)return {state:'pending',stage:'ihg-sdk-missing-complete'};
   throw new HotelFlowError('timeout');
  }});
  const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.ok(searchCalls(f)>0,'the search ran between the checks');
  assert.equal(answer.result.status,'timeout');assert.equal(answer.result.phase,'final-account');assert.equal(answer.result.accountStage,finalPending?'ihg-sdk-missing-complete':null);
  assert.deepEqual(answer.result.hotels,[]);assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);assert.doesNotMatch(JSON.stringify(answer),/ihg-sdk-missing-loading/);
 }
});

test('cleanup failure overrides an otherwise successful result',async()=>{
 const f=fixture({cleanupFails:true}),answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(answer.cleanupComplete,false);assert.equal(answer.result.status,'cleanup-failed');assert.equal(answer.result.phase,'cleanup');assert.deepEqual(answer.result.hotels,[]);
 assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true);assert.deepEqual(f.counts(),{created:1,focused:0,propertyReads:1,resultDocumentReads:3});assert.deepEqual(f.removed,[]);
 assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
});

// Preserve the stage and original failure when recovery itself cannot pin.
test('destination injection failures identify the awaited operation without another attempt',async()=>{
 const cases=[
  ['repin-script','site-changed','destination-injection-repin',1],
  ['repin-origin','site-changed','destination-injection-repin-origin',1],
  ['repin-document','site-changed','destination-injection-repin-document',1],
  ['repin-timeout','timeout','destination-injection-repin',1],
  ['first-timeout','timeout','destination-injection',1],
  ['retry-timeout','timeout','destination-injection-retry',2],
 ] as const;
 for(const [scenario,status,phase,attempts] of cases){
  const f=fixture({routeRejects:['replace']}),execute=f.api.scripting.executeScript;let routeAttempts=0;
  f.api.scripting.executeScript=async(options:any)=>{
   if(options.func===ihgDestinationRedirectPage){
    routeAttempts++;
    if(scenario==='first-timeout'||scenario==='retry-timeout'&&routeAttempts===2)throw new HotelFlowError('timeout');
   }
   if(options.func===ihgAccountDocument&&routeAttempts>0&&scenario.startsWith('repin-')){
    if(scenario==='repin-origin')throw new HotelFlowError('site-changed','origin-mismatch');
    if(scenario==='repin-document')throw new HotelFlowError('site-changed','document-discovery');
    if(scenario==='repin-timeout')throw new HotelFlowError('timeout');
    throw Error('PRIVATE pin exception');
   }
   return execute(options);
  };
  const answer=await performIhgPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(answer.result.status,status,scenario);assert.equal(answer.result.phase,phase,scenario);
  assert.equal(routeAttempts,attempts,scenario);assert.equal(answer.cleanupComplete,true,scenario);
  assert.equal(ihgPriceResultMatchesRequest(answer.result,request),true,scenario);
  assert.equal(f.scripts.some(call=>call.func===ihgCatalogPage||call.func===ihgOffersPage),false);
  assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|pin exception/);
 }
});

// v19 reward projection through the flow: payment-only requests, reward-only
// hotels, invalid reward data and reward-explained unavailability.
const rewardRequest:IhgPriceRequest={...request,query:{...request.query,payments:['points','cash_points']}};
const daily=(points:number[])=>points.map((value,index)=>({stayDate:new Date(Date.parse('2026-11-23T00:00:00Z')+index*86400000).toISOString().slice(0,10),points:value}));
const rewardSummary=(patch:Partial<IhgRewardSummary>={}):IhgRewardSummary=>({status:'captured',rewardPlans:'1-9',rewardOffers:'1-9',correlated:'1-9',pointsOnly:'1-9',pointsCash:'1-9',options:'1-9',reasons:[],mixedDropped:false,...patch});
const rewardOffer={roomCode:'KNG',roomName:'King Room',description:'',rateCode:'IVANI',rateName:'Reward Night',refundable:true,cancellation:'Cancel before the stated deadline.',cancellationDeadline:'2026-11-22T18:00:00',
 pointsOnly:{totalPoints:60000,averageDailyPoints:20000,daily:daily([20000,20000,20000])},
 pointsCash:{nonRefundable:'This point purchase fee is non-refundable.',invalid:false,options:[{depositId:'PCVR02',currency:'USD' as const,totalPoints:54000,averageDailyPoints:18000,daily:daily([18000,18000,18000]),totalCash:57,averageDailyCash:19,totalPointsPurchased:6000,totalPointsRedeemed:60000,consent:'Purchase points toward this Reward Night.'}]}};
const rewardHotel:IhgPricedHotel={...property,quotes:[],rewards:{summary:rewardSummary(),offers:[rewardOffer],fees:[]}};

test('a points-only request returns a reward-only hotel as partial, never available, after both proofs',async()=>{
 const f=fixture({offersResult:{status:'ready',phase:'offers-definitions',hotel:rewardHotel,rewardSummary:rewardHotel.rewards.summary}}),answer=await performIhgPriceSearch(rewardRequest,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'partial');assert.equal(answer.result.phase,'completed');assert.equal(ihgPriceResultMatchesRequest(answer.result,rewardRequest),true);
 assert.deepEqual(answer.result.hotels[0]?.quotes,[]);assert.deepEqual(answer.result.rewardSummary,rewardHotel.rewards.summary);
 assert.equal(answer.result.paymentCoverage.cash.status,'not-requested');assert.equal(answer.result.paymentCoverage.points.status,'unverified');assert.equal(answer.result.paymentCoverage.cash_points.status,'unverified');
 assert.match(answer.result.paymentCoverage.points.detail??'',/captured; points are shown only after validation/);
});

test('invalid reward data keeps valid cash and never makes the result site-changed',async()=>{
 const both:IhgPriceRequest={...request,query:{...request.query,payments:['cash','points']}};
 const broken={...hotel,rewards:{summary:rewardSummary(),offers:[{...rewardOffer,pointsCash:null,pointsOnly:{...rewardOffer.pointsOnly,daily:[]},secret:'PRIVATE'}],fees:[]}};
 const f=fixture({offersResult:{status:'ready',phase:'offers-charges',hotel:broken,rewardSummary:broken.rewards.summary}}),answer=await performIhgPriceSearch(both,f.api,new AbortController().signal);
 assert.equal(answer.result.status,'partial');assert.equal(ihgPriceResultMatchesRequest(answer.result,both),true);
 assert.deepEqual(answer.result.hotels[0]?.quotes,hotel.quotes,'cash quote values and order are unchanged');
 assert.equal(answer.result.rewardSummary?.status,'error');assert.deepEqual(answer.result.hotels[0]?.rewards.offers,[]);
 assert.equal(answer.result.paymentCoverage.cash.status,'available');assert.match(answer.result.paymentCoverage.points.detail??'',/not captured \(error\)/);
 assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
});

test('an invalid reward-only hotel and a reward-explained unavailability return pricing-unavailable with the summary only after the final proof',async()=>{
 const broken={...rewardHotel,rewards:{...rewardHotel.rewards,offers:[{...rewardOffer,roomCode:''}]}};
 const uncorrelated=rewardSummary({status:'uncorrelated',correlated:'none',pointsOnly:'none',pointsCash:'none',options:'none',reasons:['occupancy']});
 for(const [offersResult,status] of [[{status:'ready',phase:'offers-definitions',hotel:broken,rewardSummary:broken.rewards.summary},'error'],[{status:'unavailable',phase:'offers-definitions',hotel:null,rewardSummary:uncorrelated},'uncorrelated']] as const){
  const f=fixture({offersResult}),answer=await performIhgPriceSearch(rewardRequest,f.api,new AbortController().signal);
  assert.equal(answer.result.status,'pricing-unavailable');assert.equal(answer.result.phase,status==='error'?'offers-validation-rewards':'offers-definitions');assert.equal(answer.result.rewardSummary?.status,status);assert.equal(answer.result.hotels.length,0);assert.equal(ihgPriceResultMatchesRequest(answer.result,rewardRequest),true);
  assert.equal(f.updates.filter(update=>update.url==='https://www.ihg.com/hotels/us/en/reservation').length,2,'the summary follows the final account navigation');
 }
 // Without a reward explanation, unavailability keeps its v18 path (no final account navigation).
 const plain=fixture({offersUnavailable:true}),answer=await performIhgPriceSearch(request,plain.api,new AbortController().signal);
 assert.equal(answer.result.status,'pricing-unavailable');assert.equal(answer.result.rewardSummary,null);assert.equal(plain.updates.filter(update=>update.url==='https://www.ihg.com/hotels/us/en/reservation').length,1);
});


test('completion preserves the full wire result for cash, reward and mixed payment subsets',async()=>{
 const originalNow=Date.now,observedAt=1800000000000;Date.now=()=>observedAt;
 try{
  const cases:[IhgPriceRequest['query']['payments'], 'cash'|'captured'|'absent'|'no-cash'|'dropped'][]=[
   [['cash'],'cash'],[['cash','points'],'absent'],[['cash','cash_points'],'captured'],[['cash','points','cash_points'],'captured'],
   [['points'],'captured'],[['cash_points'],'captured'],[['points','cash_points'],'captured'],[['cash','points'],'no-cash'],[['points','cash_points'],'dropped'],
  ];
  for(const [payments,mode] of cases){
   const q:IhgPriceRequest={...request,query:{...request.query,payments}},summary=mode==='absent'?rewardSummary({status:'absent',rewardPlans:'none',rewardOffers:'none',correlated:'none',pointsOnly:'none',pointsCash:'none',options:'none'}):rewardSummary({mixedDropped:mode==='dropped'});
   const rewards=mode==='cash'?fallbackIhgPriceRewards(q):{summary,offers:mode==='absent'?[]:[{...rewardOffer,pointsCash:payments.includes('cash_points')&&mode!=='dropped'?rewardOffer.pointsCash:null}],fees:[]};
   const offered:IhgPricedHotel={...hotel,quotes:payments.includes('cash')&&mode!=='no-cash'?hotel.quotes:[],rewards};
   const f=fixture({candidateCount:7,offersResult:{status:'ready',phase:'offers-definitions',hotel:offered,rewardSummary:rewards.summary}}),answer=await performIhgPriceSearch(q,f.api,new AbortController().signal);
   const rewardDetail=mode==='absent'?'IHG Reward Night data was not captured (absent).':'IHG Reward Night data was captured; points are shown only after validation.';
   assert.deepEqual(answer,{cleanupComplete:true,result:{kind:'hotel-ihg-prices-v1',status:mode==='cash'?'complete':'partial',phase:'completed',proof:expected,query:q.query,observedAt,resolvedDestination:'Miami, Florida, United States',hotels:[offered],candidateHotels:7,scannedHotels:1,scanLimit:1,paymentCoverage:{
    cash:{status:payments.includes('cash')?(mode==='no-cash'?'unverified':'available'):'not-requested',detail:mode==='no-cash'?'IHG returned no verified room-only cash quote for this property.':null},
    points:{status:payments.includes('points')?'unverified':'not-requested',detail:payments.includes('points')?rewardDetail:null},
    cash_points:{status:payments.includes('cash_points')?'unverified':'not-requested',detail:payments.includes('cash_points')?(mode==='dropped'?'IHG Points & Cash options exceeded the reward budget and were omitted. ':'')+rewardDetail:null},
   },accountStage:null,rewardSummary:rewards.summary}},payments.join()+':'+mode);
   assert.equal(ihgPriceResultMatchesRequest(answer.result,q),true);assert.equal(accountReads(f),2);assert.equal(searchCalls(f),3);
   assert.deepEqual(f.updates.map(update=>update.url),['https://www.ihg.com/hotels/us/en/reservation',resultUrl,'https://www.ihg.com/hotels/us/en/reservation']);
  }
 }finally{Date.now=originalNow;}
});

test('catalog filters match brand plus name without rewriting the returned property name',async()=>{
 for(const [name,brand,propertyName,success] of [[null,null,'Holiday Inn Miami',true],['hOlIdAy InN mIaMi','hOlIdAy','Holiday Inn Miami',true],['Holiday Inn Miami',null,'Miami',true],['Other',null,'Miami',false],[null,'Other','Miami',false]] as const){
  const q={...request,name,brand},projected={...property,name:propertyName},offered={...hotel,name:propertyName};
  const f=fixture({catalogProperty:projected,offersResult:{status:'ready',phase:'offers-projection',hotel:offered,rewardSummary:offered.rewards.summary}}),answer=await performIhgPriceSearch(q,f.api,new AbortController().signal);
  assert.equal(answer.result.status,success?'complete':'site-changed');assert.equal(answer.result.phase,success?'completed':'property-projection');
  assert.equal(answer.result.hotels[0]?.name,success?propertyName:undefined);assert.equal(f.scripts.some(call=>call.func===ihgOffersPage),success);assert.equal(ihgPriceResultMatchesRequest(answer.result,q),true);
 }
});

test('catalog counts and serialized proof order keep their completion failure precedence',async()=>{
 const reversed={...request,expected:{identityDigest:expected.identityDigest,salt:expected.salt}};
 for(const [q,candidateCount,status,phase,reads] of [[request,1,'complete','completed',2],[request,0,'site-changed','property',2],[request,1.5,'site-changed','property-projection',1],[reversed,1,'identity-mismatch','initial-account',2],[reversed,0,'site-changed','property',2]] as const){
  const f=fixture({candidateCount}),answer=await performIhgPriceSearch(q,f.api,new AbortController().signal);
  assert.equal(answer.result.status,status);assert.equal(answer.result.phase,phase);assert.equal(accountReads(f),reads);assert.equal(ihgPriceResultMatchesRequest(answer.result,q),true);
  assert.equal(JSON.stringify(answer.result.proof),JSON.stringify(q.expected));assert.equal(answer.cleanupComplete,true);
 }
});
