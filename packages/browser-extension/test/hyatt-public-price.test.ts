import test from 'node:test';
import assert from 'node:assert/strict';
import {hyattPublicResultsUrl,hyattPublicQueryUrl,validHyattPublicQuery} from '../src/hotel/hyatt-public-query.js';
import {performHyattDomPriceSearch as performHyattPublicPriceSearch} from '../src/hotel/hyatt-public-price-flow.js';
import {hyattPublicCurrencyPage} from '../src/hotel/hyatt-public-currency-page.js';
import {hyattPublicGuestsPage} from '../src/hotel/hyatt-public-guests-page.js';
import {hyattPublicPricePage} from '../src/hotel/hyatt-public-price-page.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import {hotelEntryDocument,type HotelBrowserApi} from '../src/hotel/tabs.js';
import {emptyHyattPublicStructure,hyattPublicPricesAction,hyattPublicPriceVersion,emptyHyattPublicPrices,hyattPublicPricesMatch,validHyattPublicPriceRequest,validHyattPublicPricePage,validHyattPublicPriceDiagnostic,type HyattPublicPriceRequest,type HyattPublicPricePage,type HyattCurrencyOperation,type HyattGuestOperation,type HyattPublicPriceReadiness} from '../src/hotel/hyatt-public-price-protocol.js';
import {projectHyattUrl} from '../src/hotel/hyatt-native-search-url.js';
const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
const request:HyattPublicPriceRequest={source:'hyatt',profile:'synthetic',action:hyattPublicPricesAction,query,scanLimit:40,tabId:37};
const readyPage=():HyattPublicPricePage=>({status:'ready',proof:{destination:'verified',dates:'verified',occupancy:'verified',cashMode:'verified',currency:'verified'},currencyLabel:'USD',pointsState:'off',properties:[{name:'Hyatt Example',amount:179,currency:'USD',unit:'per_room_night',unitSource:'card',modifier:'none',reference:hyattPublicResultsUrl(query)!}],failures:[],cardProofs:[{name:'Hyatt Example',card:'verified',unit:'verified',unitSource:'card',nameLevel:1,amountLevel:1,unitLevel:1}],cardEvidence:['Hyatt Example $179 per night'],candidateCount:1,unavailableCount:0,ratesLinkCount:0,propertyCount:1,truncated:false,observedAt:Date.now(),structure:{...emptyHyattPublicStructure(),occupancy:{header:'verified',kids:'zero'}},occupancyCounters:{rooms:1,adults:query.adults,children:0},priceBindings:[{name:'Hyatt Example',amount:179,unit:'per_room_night',unitSource:'card',modifier:'none',reference:hyattPublicResultsUrl(query)!}]});
function fixture(owned=false){const calls:string[]=[],targets:any[]=[],guestBudgets:number[]=[];let href='https://www.hyatt.com/loyalty/en-US?unknown=redacted#safe',doc='entry',navigation=false,removed=false,getCount=0,pins=0;const forbidden=(name:string)=>()=>{throw Error('forbidden '+name);};
 const hooks={get:async(_n:number)=>({id:37,url:href,status:navigation?'loading':'complete',pendingUrl:undefined as string|undefined}),pin:async(_n:number)=>[{documentId:doc,result:'ready'}],page:async()=>[{documentId:doc,result:readyPage()}],readiness:async():Promise<{documentId:string;result:HyattPublicPriceReadiness}[]>=>[{documentId:doc,result:{state:'sampled',pricedMapLabel:true,ratesLink:true}}],currency:async():Promise<{documentId:string;result:HyattCurrencyOperation}[]>=>[{documentId:doc,result:{outcome:'already-usd',reason:null,displayed:'USD',options:[],preferenceMayPersist:false,opened:false,selected:false}}],guests:async():Promise<{documentId:string;result:HyattGuestOperation}[]>=>[{documentId:doc,result:{outcome:'verified',reason:null,opened:true,rooms:1,adults:query.adults,children:0,rows:[{label:'Rooms',value:1,source:'number-input'},{label:'Adults',value:query.adults,source:'number-input'},{label:'Children',value:0,source:'number-input'}]}}],update:async(url:string)=>{href=url+'&kids=0';doc='result';navigation=true;return {id:37,url:href};},permission:async()=>true};
 const api:HotelBrowserApi={permissions:{contains:async()=>{calls.push('permission');return hooks.permission();}},windows:{getAll:owned?async()=>{calls.push('windows');return [{id:9,type:'normal'}];}:forbidden('windows'),update:forbidden('focus')},tabs:{get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(++getCount);},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(Object.keys(options),['url']);assert.equal(options.url,hyattPublicResultsUrl(query));calls.push('navigate');return hooks.update(options.url!);},create:owned?async options=>{assert.deepEqual(options,{windowId:9,url:'about:blank',active:false});calls.push('create');href='about:blank';return {id:37,url:href};}:forbidden('create'),query:owned?async()=>{calls.push('query');return removed?[{id:98}]:[{id:37},{id:98}];}:forbidden('query'),remove:owned?async id=>{assert.equal(id,37);calls.push('remove');removed=true;}:forbidden('remove'),onCreated:{addListener:owned?()=>{calls.push('listener-add');}:forbidden('listener-add'),removeListener:owned?()=>{calls.push('listener-remove');}:forbidden('listener-remove')}},runtime:{id:'synthetic',getURL:forbidden('getURL'),onMessage:{addListener:forbidden('message-add'),removeListener:forbidden('message-remove')}},scripting:{executeScript:async options=>{targets.push(options.target);assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);if(options.func===hotelEntryDocument){calls.push('entry-pin');return hooks.pin(++pins) as any;}if(options.func===hyattNativeResultDocument){calls.push('result-pin');assert.equal(options.args[0],href);return hooks.pin(++pins) as any;}if(options.func===hyattPublicCurrencyPage){calls.push('currency');return hooks.currency() as any;}if(options.func===hyattPublicGuestsPage){calls.push('guests');assert.deepEqual(options.args.slice(0,2),[href,query.adults]);guestBudgets.push(Number(options.args[2])-Date.now());return hooks.guests() as any;}assert.equal(options.func,hyattPublicPricePage);if(options.args[3]==='readiness'){calls.push('readiness');assert.deepEqual(options.args,[href,query,40,'readiness']);return hooks.readiness() as any;}calls.push('reader');assert.deepEqual(options.args,[href,query,40]);return hooks.page() as any;}}};
 const req=owned?(({tabId,...r})=>r)(request):request;
 return {hooks,calls,targets,guestBudgets,api,request:req,navigate:(url:string,identity=doc)=>{href=url;doc=identity;},run:async(signal=new AbortController().signal)=>{const r=await performHyattPublicPriceSearch(req,api,signal);assert.ok(hyattPublicPricesMatch(r.result,req),JSON.stringify(r));assert.ok(calls.filter(x=>x==='navigate').length<=1);assert.ok(calls.filter(x=>x==='reader').length<=2);assert.doesNotMatch(JSON.stringify(r),/"tabId"|"documentId"|redacted/);return r;}};
}
test('closed explicit query and observed fixed URL omit all unknown keys',()=>{assert.equal(hyattPublicPriceVersion,15);const href=hyattPublicResultsUrl(query)!;const url=new URL(href);assert.equal(url.pathname,'/search/hotels/en-US/Miami%2C%20FL%2C%20USA');assert.deepEqual([...url.searchParams.keys()],['checkinDate','checkoutDate','rooms','adults']);assert.ok(hyattPublicQueryUrl(href,query));assert.equal(hyattPublicQueryUrl(href,query,true),null);assert.ok(hyattPublicQueryUrl(href+'&kids=0',query,true));for(const suffix of ['&kids=1','&kids=0&kids=0','&adults=2'])assert.equal(hyattPublicQueryUrl(href+suffix,query,true),null);for(const extra of [{adults:0},{adults:5},{adults:1.5},{children:0},{destination:'person@example.com'},{destination:'Miami/FL'},{checkIn:'2026-02-29'},{checkOut:'2026-11-22'},{checkIn:'2020-01-01'}])assert.equal(validHyattPublicQuery({...query,...extra}),false);for(const adults of [1,2,3,4])assert.ok(validHyattPublicQuery({...query,adults}));});
test('native public projection classifies kids=0 as count without relaxing unsafe values',()=>{const p=projectHyattUrl('https://www.hyatt.com/search/hotels/en-US/MiamiFLUSA?kids=0&kids=secret',query.destination)!;assert.deepEqual(p.parameters.map(row=>[row.kind,row.value]),[['count','0'],['omitted',null]]);});
test('request and strict result protocol accept both modes and reject extra/malformed evidence',()=>{assert.ok(validHyattPublicPriceRequest(request));const {tabId,...owned}=request;assert.ok(validHyattPublicPriceRequest(owned));for(const extra of [{tabId:undefined},{tabId:0},{tabId:'37'},{url:'https://www.hyatt.com/'},{inspectionMode:'existing'},{scanLimit:41}])assert.equal(validHyattPublicPriceRequest({...request,...extra}),false);const page=readyPage(),r={...emptyHyattPublicPrices(request,'ready'),page,operations:{currency:{outcome:'already-usd',reason:null,displayed:'USD',options:[],preferenceMayPersist:false,opened:false,selected:false},guests:{outcome:'verified',reason:null,opened:true,rooms:1,adults:query.adults,children:0,rows:[]}}};assert.ok(hyattPublicPricesMatch(r,request));for(const extra of [{inspection:'owned-tab'},{accountContext:'authenticated'},{rateAudience:'public'},{diagnostic:{stage:'price-read',reason:'price-proof',elapsedMs:0,stageElapsedMs:0,settlingState:null,read:null}}])assert.equal(hyattPublicPricesMatch({...r,...extra},request),false);for(const extra of [{properties:[{...page.properties[0],unitSource:'guess'}]},{properties:[{...page.properties[0],modifier:'from'}],cardProofs:[]},{cardEvidence:['password: private']},{cardProofs:[{...page.cardProofs[0],unit:'missing'}]},{proof:{...page.proof,currency:'missing'}},{currencyLabel:'$'}])assert.equal(validHyattPublicPricePage({...page,...extra},query),false);assert.equal(validHyattPublicPriceDiagnostic({stage:'price-read',reason:'price-proof',elapsedMs:1,stageElapsedMs:1,settlingState:'document-loading',read:null}),false);assert.equal(validHyattPublicPriceDiagnostic({stage:'result-settle',reason:'deadline',elapsedMs:12000,stageElapsedMs:12000,settlingState:'pending-navigation',read:null}),true);});
test('supplied-entry mode pins exact entry then navigates once and uses two binding reads with no lifecycle APIs',async()=>{const f=fixture(),r=await f.run();assert.equal(r.result.status,'ready');assert.equal(r.cleanupComplete,true);assert.equal(f.calls.filter(x=>x==='entry-pin').length,2);assert.equal(f.calls.filter(x=>x==='reader').length,2);assert.equal(f.calls.filter(x=>x==='navigate').length,1);assert.ok(f.calls.filter(x=>x==='result-pin').length>=8);assert.deepEqual(f.targets.slice(-3).map(x=>x.documentIds),[['result'],['result'],['result']]);});
test('owned mode registers inactive blank and closes only owned tab without activation',async()=>{const f=fixture(true),r=await f.run();assert.equal(r.result.status,'ready');assert.equal(r.cleanupComplete,true);assert.equal(f.calls.includes('entry-pin'),false);assert.equal(f.calls.filter(x=>x==='create').length,1);assert.equal(f.calls.filter(x=>x==='remove').length,1);assert.ok(f.calls.indexOf('listener-add')<f.calls.indexOf('create'));assert.ok(f.calls.indexOf('create')<f.calls.indexOf('navigate'));assert.ok(f.calls.includes('listener-remove'));});
test('supplied original result routes/loading/pending and changed entry are refused before navigation',async()=>{for(const kind of ['result','loading','pending','identity']){const f=fixture(),get=f.hooks.get,pin=f.hooks.pin;if(kind==='result')f.navigate(hyattPublicResultsUrl(query)!+'&kids=0');if(kind==='loading'||kind==='pending')f.hooks.get=async n=>({...await get(n),...(kind==='loading'?{status:'loading'}:{pendingUrl:'https://www.hyatt.com/'})});if(kind==='identity')f.hooks.pin=async n=>{const r=await pin(n);if(n===1)f.navigate('https://www.hyatt.com/loyalty/en-US?changed=yes');return r;};const r=await f.run();assert.equal(r.result.status,'site-changed');assert.equal(f.calls.includes('navigate'),false);}});
test('pending aboutblank waits after navigation; committed document works with loading tab metadata',async()=>{const f=fixture(),get=f.hooks.get;let after=0;f.hooks.get=async n=>{const tab=await get(n);return f.calls.includes('navigate')&&++after===1?{...tab,url:'about:blank'}:tab;};const r=await f.run();assert.equal(r.result.status,'ready');assert.equal(f.calls.filter(x=>x==='reader').length,2);});
test('transient result identity disagreements reset two-sample stability, guards are terminal',async()=>{const f=fixture(),pin=f.hooks.pin;let resultPins=0;f.hooks.pin=async n=>{const r=await pin(n);if(f.calls.includes('navigate')&&++resultPins===2)r[0]!.result='untrusted';return r;};assert.equal((await f.run()).result.status,'ready');assert.ok(resultPins>=6);for(const guard of [3,4]){const x=fixture(),p=x.hooks.pin;let n=0;x.hooks.pin=async count=>{const r=await p(count);if(x.calls.includes('navigate')&&++n===guard)r[0]!.documentId='replacement';return r;};const r=await x.run();assert.equal(r.result.status,'site-changed');assert.equal(r.result.page,null);assert.equal(x.calls.filter(c=>c==='reader').length,guard===3?0:1);}});
test('reader query failure preserves bounded public evidence; invalid payload and late changed URL discard it',async()=>{for(const kind of ['query','payload','href']){const f=fixture();f.hooks.page=async()=>{const p=readyPage();if(kind==='query'){p.status='query-unverified';p.proof.dates='mismatch';p.properties=[];}if(kind==='payload')(p as any).rawHtml='private';if(kind==='href')f.navigate(hyattPublicResultsUrl(query)!+'&kids=0&changed=yes');return [{documentId:'result',result:p}];};const r=await f.run();assert.equal(r.result.status,kind==='query'?'query-unverified':'site-changed');assert.equal(r.result.page!==null,kind==='query');if(kind==='query')assert.deepEqual(r.result.page!.cardEvidence,['Hyatt Example $179 per night']);assert.equal(f.calls.filter(x=>x==='reader').length,kind==='query'?2:1);}});
test('permission absence, cancellation and invalid input avoid navigation',async()=>{const f=fixture();f.hooks.permission=async()=>false;assert.equal((await f.run()).result.status,'permission-required');assert.deepEqual(f.calls,['permission']);const a=fixture(),controller=new AbortController();controller.abort();assert.equal((await a.run(controller.signal)).result.status,'cancelled');assert.deepEqual(a.calls,[]);await assert.rejects(performHyattPublicPriceSearch({...request,query:{...query,adults:5}},a.api,controller.signal));});
test('settling deadline retains pending/document observation, pause expiry never becomes read-timeout',async t=>{let now=1000;t.mock.method(Date,'now',()=>now);for(const state of ['pending-navigation','document-loading','awaiting-stability']){now=1000;const f=fixture(),get=f.hooks.get,pin=f.hooks.pin;f.hooks.get=async n=>{const tab=await get(n);if(f.calls.includes('navigate')&&state==='pending-navigation'){now+=3000;return {...tab,pendingUrl:hyattPublicResultsUrl(query)!};}return tab;};f.hooks.pin=async n=>{const r=await pin(n);if(f.calls.includes('navigate')){now+=3000;if(state==='document-loading')r[0]!.result='loading';if(state==='awaiting-stability')r[0]!.documentId='doc-'+n;}return r;};const r=await f.run();assert.equal(r.result.status,'timeout');assert.equal(r.result.diagnostic!.stage,'result-settle');assert.equal(r.result.diagnostic!.settlingState,state);assert.equal(f.calls.includes('reader'),false);}});
test('actual hung read has finite read-timeout; API get rejection records tab-unavailable',async t=>{t.mock.timers.enable({apis:['setTimeout']});const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>f.calls.includes('navigate')?new Promise(()=>{}):get(n);const pending=f.run();for(let i=0;i<120;i++)await Promise.resolve();t.mock.timers.tick(2000);const r=await pending;assert.equal(r.result.status,'timeout');assert.equal(r.result.diagnostic!.settlingState,'read-timeout');const bad=fixture(),g=bad.hooks.get;bad.hooks.get=async n=>{if(bad.calls.includes('navigate'))throw Error('tab removed');return g(n);};const failure=await bad.run();assert.equal(failure.result.diagnostic!.settlingState,'tab-unavailable');assert.equal(bad.calls.includes('reader'),false);});
test('late owned blank creation is cleaned after cancellation with no fixed navigation',async()=>{const f=fixture(true),c=new AbortController();let resolve:any;f.api.tabs.create=()=>new Promise(r=>{resolve=r;});const pending=f.run(c.signal);for(let i=0;i<100;i++)await Promise.resolve();assert.ok(resolve);c.abort();for(let i=0;i<100;i++)await Promise.resolve();resolve({id:37,url:'about:blank'});const r=await pending;assert.equal(r.result.status,'cancelled');assert.equal(r.cleanupComplete,true);assert.equal(f.calls.includes('navigate'),false);assert.equal(f.calls.includes('remove'),true);});

test('exact original entry href waits only in settling; changed homepage and guarded old entry are terminal',async()=>{
 const original='https://www.hyatt.com/loyalty/en-US?unknown=redacted#safe';
 const f=fixture(),get=f.hooks.get;let after=0;f.hooks.get=async n=>{const tab=await get(n);return f.calls.includes('navigate')&&++after===1?{...tab,url:original,status:'complete'}:tab;};assert.equal((await f.run()).result.status,'ready');assert.equal(f.calls.filter(x=>x==='reader').length,2);
 const changed=fixture(),g=changed.hooks.get;changed.hooks.get=async n=>{const tab=await g(n);return changed.calls.includes('navigate')?{...tab,url:original+'&changed=yes'}:tab;};assert.equal((await changed.run()).result.status,'site-changed');assert.equal(changed.calls.includes('reader'),false);
 const guarded=fixture(),p=guarded.hooks.page;guarded.hooks.page=async()=>{const result=await p();guarded.navigate(original,'entry');return result;};const terminal=await guarded.run();assert.equal(terminal.result.status,'site-changed');assert.equal(terminal.result.page,null);assert.equal(guarded.calls.filter(x=>x==='reader').length,1);
});

test('r2 closed structure validator rejects stale/malformed/budget/provenance evidence while defaults support early failure',()=>{const p=readyPage(),s=p.structure;const {structure,...old}=p;assert.equal(validHyattPublicPricePage(old,query),false);for(const structure of [{...s,rawBody:'private'},{...s,work:{...s.work,candidateChecks:4097}},{...s,work:{...s.work,renderCalls:97}},{...s,work:{...s.work,fragmentNodes:257}},{...s,work:{...s.work,levels:37}},{...s,occupancy:{header:'verified',kids:'nonzero'}},{...s,currency:{tag:'button',role:'combobox',accessibleName:'Currency',renderedText:'secret: forbidden',nativeSelect:false,expanded:null,hasPopup:null,activeDescendant:'absent',activeText:null,listbox:{state:'absent',optionCount:0,hasUsd:false,truncated:false}}}])assert.equal(validHyattPublicPricePage({...p,structure},query),false);const early={...p,status:'site-changed',properties:[],proof:{destination:'missing',dates:'missing',occupancy:'missing',cashMode:'missing',currency:'missing'},currencyLabel:null,pointsState:'missing',structure:emptyHyattPublicStructure(),priceBindings:[],occupancyCounters:null};assert.ok(validHyattPublicPricePage(early,query));const unassociated={seed:'rates-link',propertyName:null,nameKind:'absent',reason:'associated',levels:[],tree:[],excerpt:null,nameLevel:null,amountLevel:null,unitLevel:null};assert.equal(validHyattPublicPricePage({...early,structure:{...emptyHyattPublicStructure(),samples:[unassociated]}},query),false);});
test('r3 currency failure retains independent passA binding evidence and no offers or guest action',async()=>{const f=fixture();f.hooks.currency=async()=>[{documentId:'result',result:{outcome:'unverified',reason:'selection-unconfirmed',displayed:'Hotel Currency',options:['United States Dollar'],preferenceMayPersist:true,opened:true,selected:true}}];const r=await f.run();assert.equal(r.result.status,'query-unverified');assert.equal(r.result.page,null);assert.equal(r.result.operations.currency!.preferenceMayPersist,true);assert.equal(r.result.bindingEvidence!.cardProofs[0]!.card,'verified');assert.equal(f.calls.filter(x=>x==='reader').length,1);assert.equal(f.calls.includes('guests'),false);});
test('r3 successful intended currency change settles query-preserving new pin B and offers only passB',async()=>{const f=fixture();f.hooks.currency=async()=>{f.navigate(hyattPublicResultsUrl(query)!+'&currency=USD','after-currency');return [{documentId:'result',result:{outcome:'selected',reason:null,displayed:'USD',options:['USD'],preferenceMayPersist:true,opened:true,selected:true}}];};let reads=0;f.hooks.page=async()=>{const p=readyPage();p.properties=[];p.status='query-unverified';p.proof.occupancy='missing';p.occupancyCounters=null;p.structure.occupancy.kids='missing';p.priceBindings[0]!.amount=++reads===1?179:189;return [{documentId:reads===1?'result':'after-currency',result:p}];};f.hooks.guests=async()=>[{documentId:'after-currency',result:{outcome:'verified',reason:null,opened:true,rooms:1,adults:2,children:0,rows:[]}}];const r=await f.run();assert.equal(r.result.status,'ready');assert.equal(r.result.page!.properties[0]!.amount,189);assert.equal(r.result.page!.occupancyCounters!.children,0);assert.equal(r.result.bindingEvidence,null);assert.equal(f.calls.filter(x=>x==='currency').length,1);assert.equal(f.calls.filter(x=>x==='guests').length,1);assert.ok(f.targets.some(t=>t.documentIds?.[0]==='after-currency'));});
test('r3 successful currency report cannot re-pin changed requested query; selection side effect remains visible',async()=>{const f=fixture();f.hooks.currency=async()=>{f.navigate(hyattPublicResultsUrl({...query,adults:1})!,'new');return [{documentId:'result',result:{outcome:'selected',reason:null,displayed:'USD',options:['USD'],preferenceMayPersist:true,opened:true,selected:true}}];};const r=await f.run();assert.equal(r.result.status,'site-changed');assert.equal(r.result.operations.currency!.selected,true);assert.equal(f.calls.filter(x=>x==='reader').length,1);assert.equal(f.calls.includes('guests'),false);});
test('r3 complete real counters required despite header guests/kids zero; conflicting explicit kids never passes',async()=>{for(const kind of ['missing','kids']){const f=fixture();if(kind==='missing')f.hooks.guests=async()=>[{documentId:'result',result:{outcome:'unverified',reason:'counters-missing',opened:true,rooms:1,adults:2,children:null,rows:[{label:'Children age limit',value:null,source:'missing'}]}}];else f.hooks.page=async()=>{const p=readyPage();p.properties=[];p.status='query-unverified';p.proof.occupancy='mismatch';p.occupancyCounters=null;p.structure.occupancy.kids='nonzero';return [{documentId:'result',result:p}];};const r=await f.run();assert.equal(r.result.status,'query-unverified');assert.equal(r.result.page!.properties.length,0);assert.equal(r.result.page!.occupancyCounters,null);assert.ok(r.result.page!.priceBindings.length);} });
test('r3 finite operation failures propagate actual stage and retain useful nonoffer evidence',async()=>{for(const outcome of ['timeout','site-changed','access-denied','challenge','rate-limited'] as const){const f=fixture();f.hooks.guests=async()=>[{documentId:'result',result:{outcome,reason:outcome==='timeout'?'deadline':outcome==='site-changed'?'context':'refusal',opened:true,rooms:null,adults:null,children:null,rows:[]}}];const r=await f.run();assert.equal(r.result.status,outcome);assert.equal(r.result.diagnostic!.stage,'guests');assert.equal(r.result.diagnostic!.reason,outcome==='timeout'?'deadline':outcome==='site-changed'?'page-invalid':'refusal');assert.equal(r.result.page,null);assert.ok(r.result.bindingEvidence);assert.equal(r.result.operations.guests!.outcome,outcome);}});
test('r3 owned failure after open guest disclosure closes only owned page',async()=>{const f=fixture(true);f.hooks.guests=async()=>[{documentId:'result',result:{outcome:'unverified',reason:'counters-ambiguous',opened:true,rooms:null,adults:null,children:null,rows:[]}}];const r=await f.run();assert.equal(r.result.status,'query-unverified');assert.equal(r.cleanupComplete,true);assert.equal(f.calls.filter(x=>x==='remove').length,1);assert.equal(f.calls.filter(x=>x==='create').length,1);});


test('r4 guest document errors are not provider refusals, and failed post-disclosure pins clear proof',async()=>{
 for(const outer of [false,true]){
  const f=fixture();
  if(outer){const prior=f.hooks.guests;f.hooks.guests=async()=>{const result=await prior();f.navigate(hyattPublicResultsUrl(query)!+'&changed=yes','replacement');return result;};}
  else f.hooks.guests=async()=>[{documentId:'result',result:{outcome:'site-changed',reason:'document',opened:true,rooms:null,adults:null,children:null,rows:[]}}];
  const {result}=await f.run();assert.equal(result.status,'site-changed');assert.equal(result.diagnostic!.reason,'document-changed');assert.equal(result.page,null);assert.equal(result.operations.guests!.opened,true);assert.deepEqual(result.operations.guests!.rows,[]);assert.equal(result.operations.guests!.children,null);assert.equal(f.calls.filter(x=>x==='guests').length,1);
 }
});


test('r6 supplies twelve seconds once and keeps ready, finite and outer-timeout guest replies distinct',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const flush=async()=>{for(let i=0;i<200;i++)await Promise.resolve();};
 for(const mode of ['ready','finite','outer']){
  const f=fixture();const prior=f.hooks.guests;f.hooks.guests=async()=>{await new Promise(resolve=>setTimeout(resolve,mode==='ready'?8000:mode==='finite'?11000:12100));const values=await prior();if(mode==='finite')values[0]!.result={outcome:'timeout',reason:'deadline',opened:true,rooms:1,adults:2,children:null,rows:[{label:'Rooms',value:1,source:'number-input'},{label:'Adults',value:2,source:'number-input'},{label:'Children',value:null,source:'missing'}]};return values;};
  const pending=f.run();await flush();for(let i=0;i<8&&!f.calls.includes('guests');i++){t.mock.timers.tick(250);await flush();}assert.ok(f.calls.includes('guests'),f.calls.join(','));assert.deepEqual(f.guestBudgets,[12000]);
  t.mock.timers.tick(mode==='ready'?8000:mode==='finite'?11000:12000);await flush();const {result}=await pending;assert.equal(result.status,mode==='ready'?'ready':'timeout');assert.equal(f.calls.filter(x=>x==='guests').length,1);assert.equal(f.calls.filter(x=>x==='navigate').length,1);
  if(mode==='finite'){assert.equal(result.operations.guests!.opened,true);assert.deepEqual([result.operations.guests!.rooms,result.operations.guests!.adults,result.operations.guests!.children],[1,2,null]);assert.equal(result.operations.guests!.rows.length,3);assert.equal(result.diagnostic!.stage,'guests');assert.ok(result.diagnostic!.stageElapsedMs>=11000&&result.diagnostic!.stageElapsedMs<12000);}
  if(mode==='outer'){assert.equal(result.operations.guests,null);t.mock.timers.tick(100);await flush();}
 }
});
test('r6 guest deadline is clipped to the remaining sixty-second global budget without retry',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});const start=Date.now();
 const flush=async()=>{for(let i=0;i<200;i++)await Promise.resolve();};const f=fixture(),prior=f.hooks.page;let pages=0;
 f.hooks.page=async()=>{if(++pages===2)t.mock.timers.tick(57000);return prior();};f.hooks.guests=async()=>new Promise(()=>{});
 const pending=f.run();await flush();for(let i=0;i<8&&!f.calls.includes('guests');i++){t.mock.timers.tick(250);await flush();}assert.ok(f.calls.includes('guests'),f.calls.join(','));assert.equal(f.guestBudgets.length,1);const remaining=f.guestBudgets[0]!;assert.ok(remaining>0&&remaining<12000);assert.equal(Date.now()+remaining,start+60000);
 t.mock.timers.tick(remaining);await flush();const {result}=await pending;assert.equal(result.status,'timeout');assert.equal(result.operations.guests,null);assert.equal(result.diagnostic!.elapsedMs,60000);assert.equal(f.calls.filter(x=>x==='guests').length,1);assert.equal(f.calls.filter(x=>x==='navigate').length,1);
});

async function driveClock(t:any,f:ReturnType<typeof fixture>){
 let done=false;const pending=f.run().finally(()=>{done=true;});
 for(let i=0;i<280&&!done;i++){for(let j=0;j<200;j++)await Promise.resolve();if(!done)t.mock.timers.tick(250);}
 assert.ok(done,'bounded flow must settle');return pending;
}

test('r8 retains only pass-B nonoffer evidence through guest guard and outer injection deadlines',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 for(const phase of ['pre-guard','injection','post-guard']){
  const f=fixture(),page=f.hooks.page,get=f.hooks.get,guests=f.hooks.guests;let pages=0,getsAfterPage=0,guestReturned=false;
  f.hooks.page=async()=>{const value=await page();if(++pages===2)value[0]!.result.cardEvidence=['Hyatt Example $179 per night, pass B'];return value;};
  f.hooks.get=async n=>{if(pages===2&&++getsAfterPage===3&&phase==='pre-guard'||phase==='post-guard'&&guestReturned)return new Promise(()=>{});return get(n);};
  f.hooks.guests=async()=>{if(phase==='injection')return new Promise(()=>{});const value=await guests();guestReturned=true;return value;};
  const r=await driveClock(t,f);assert.equal(r.result.status,'timeout');assert.equal(r.result.diagnostic!.stage,'guests');assert.equal(r.result.page,null);assert.deepEqual(r.result.bindingEvidence!.cardEvidence,['Hyatt Example $179 per night, pass B']);assert.equal(Object.hasOwn(r.result.bindingEvidence!,'properties'),false);assert.equal(r.result.operations.guests===null,phase!=='post-guard');
 }
});

test('r8 clears historical diagnostic evidence on final-page, proved post-disclosure stale document, or cleanup failure',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 for(const mode of ['ready','unverified','reported-stale','outer-stale','wrong-document','cleanup']){
  const f=fixture(mode==='cleanup'),guests=f.hooks.guests;
  f.hooks.guests=async()=>{if(mode==='cleanup')return new Promise(()=>{});const value=await guests();if(mode==='unverified')value[0]!.result={outcome:'unverified',reason:'counters-missing',opened:true,rooms:null,adults:null,children:null,rows:[]};if(mode==='reported-stale')value[0]!.result={outcome:'site-changed',reason:'document',opened:true,rooms:null,adults:null,children:null,rows:[]};if(mode==='outer-stale')f.navigate(hyattPublicResultsUrl(query)!+'&kids=0&changed=yes','replacement');if(mode==='wrong-document')value[0]!.documentId='replacement';return value;};
  if(mode==='cleanup')f.api.tabs.remove=async()=>{throw Error('remove failed');};
  const r=await driveClock(t,f);assert.equal(r.result.bindingEvidence,null);assert.equal(r.result.status,mode==='ready'?'ready':mode==='unverified'?'query-unverified':mode==='cleanup'?'cleanup-failed':'site-changed');if(mode!=='ready'&&mode!=='unverified')assert.equal(r.result.page,null);
 }
});

test('r9 closed read evidence admits only finite callsite, settlement and timing fields',()=>{
 const diagnostic={stage:'guests',reason:'deadline',elapsedMs:12000,stageElapsedMs:12000,settlingState:null,read:null};
 assert.ok(validHyattPublicPriceDiagnostic(diagnostic));const {read,...old}=diagnostic;assert.equal(validHyattPublicPriceDiagnostic(old),false);
 const observation={operation:'guest-page',settlement:'pending',elapsedMs:12000,budgetMs:12000};
 for(const operation of ['permissions','initialize','navigation','entry-tab','entry-document','result-tab','result-document','price-page','price-readiness','currency-page','guest-page','pause'])for(const settlement of ['pending','resolved','rejected'])assert.ok(validHyattPublicPriceDiagnostic({...diagnostic,read:{...observation,operation,settlement}}));
 for(const invalid of [undefined,{},'pending',{...observation,url:'private'},{...observation,operation:'script'},{...observation,settlement:'timeout'},{...observation,elapsedMs:-1},{...observation,elapsedMs:60001},{...observation,elapsedMs:1.5},{...observation,elapsedMs:NaN},{...observation,budgetMs:0},{...observation,budgetMs:60001},{...observation,budgetMs:1.5},{...observation,budgetMs:Infinity}])assert.equal(validHyattPublicPriceDiagnostic({...diagnostic,read:invalid}),false);
 for(const bound of [{elapsedMs:0,budgetMs:1},{elapsedMs:60000,budgetMs:60000}])assert.ok(validHyattPublicPriceDiagnostic({...diagnostic,read:{...observation,...bound}}));
 assert.equal(validHyattPublicPriceDiagnostic({...diagnostic,stage:'cleanup',read:observation}),false);assert.ok(validHyattPublicPriceDiagnostic({...diagnostic,stage:'cleanup'}));
 assert.equal(emptyHyattPublicPrices(request,'timeout').diagnostic!.read,null);assert.equal(emptyHyattPublicPrices(request,'ready').diagnostic,null);
});

test('r9 callsite labels and original promise settlements retain the existing effective budgets',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const cases=[['permissions',2000],['initialize',6000],['navigation',5000],['entry-tab',2000],['entry-document',2500],['result-tab',2000],['result-document',2500],['price-page',4000],['currency-page',4000],['guest-page',12000]] as const;
 for(const [operation,budgetMs] of cases){
  const f=fixture(operation==='initialize'),get=f.hooks.get,pin=f.hooks.pin;
  if(operation==='permissions')f.hooks.permission=()=>new Promise(()=>{});
  if(operation==='initialize')f.api.windows.getAll=()=>new Promise(()=>{});
  if(operation==='navigation')f.hooks.update=()=>new Promise(()=>{});
  if(operation==='entry-tab'||operation==='result-tab')f.hooks.get=n=>(f.calls.includes('navigate')===(operation==='result-tab'))?new Promise(()=>{}):get(n);
  if(operation==='entry-document'||operation==='result-document')f.hooks.pin=n=>(f.calls.includes('navigate')===(operation==='result-document'))?new Promise(()=>{}):pin(n);
  if(operation==='price-page')f.hooks.page=()=>new Promise(()=>{});
  if(operation==='currency-page')f.hooks.currency=()=>new Promise(()=>{});
  if(operation==='guest-page')f.hooks.guests=()=>new Promise(()=>{});
  const r=await driveClock(t,f);assert.equal(r.result.status,'timeout',operation);assert.deepEqual(r.result.diagnostic!.read,{operation,budgetMs,elapsedMs:operation==='initialize'?5000:budgetMs,settlement:operation==='initialize'?'rejected':'pending'});assert.ok(f.calls.filter(x=>x==='navigate').length<=1);assert.equal(f.calls.filter(x=>x==='reader').length,operation==='guest-page'?2:operation==='price-page'||operation==='currency-page'?1:0);
 }
});

test('r9 pause evidence observes the aggregate pause promise without calling it a raw timer result',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});const schedule=setTimeout;let pauses=0;
 t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>{if(ms===250){pauses++;return schedule(callback,13000,...args);}return schedule(callback,ms,...args);}) as typeof setTimeout);
 const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>{const tab=await get(n);return f.calls.includes('navigate')?{...tab,pendingUrl:hyattPublicResultsUrl(query)!}:tab;};
 const r=await driveClock(t,f);assert.equal(r.result.status,'timeout');assert.equal(r.result.diagnostic!.settlingState,'pending-navigation');assert.deepEqual(r.result.diagnostic!.read,{operation:'pause',settlement:'pending',elapsedMs:1000,budgetMs:1000});assert.equal(pauses,1);assert.equal(f.calls.includes('reader'),false);
});

test('r9 a late resolved read keeps its pre-invocation budget and fails the post-await deadline',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});const clockNow=Date.now;let offset=0;t.mock.method(Date,'now',()=>clockNow()+offset);
 for(const lateMs of [13000,70000]){
  const f=fixture(),get=f.hooks.get;f.hooks.get=async n=>{const tab=await get(n);if(f.calls.includes('navigate'))offset+=lateMs;return tab;};
  const r=await driveClock(t,f);assert.equal(r.result.status,'timeout');assert.equal(r.result.diagnostic!.stage,'result-settle');assert.deepEqual(r.result.diagnostic!.read,{operation:'result-tab',settlement:'resolved',elapsedMs:Math.min(60000,lateMs),budgetMs:2000});assert.equal(f.calls.filter(x=>x==='navigate').length,1);assert.equal(f.calls.includes('reader'),false);
 }
});

test('r9 rejection and a resolved negative permission answer have distinct settlements without error text',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 for(const synchronous of [false,true]){
  const f=fixture();f.hooks.get=synchronous?()=>{throw Error('private failed read');}:()=>Promise.reject(Error('private failed read'));
  const r=await driveClock(t,f);assert.equal(r.result.status,'network-error');assert.deepEqual(r.result.diagnostic!.read,{operation:'entry-tab',settlement:'rejected',elapsedMs:0,budgetMs:2000});assert.doesNotMatch(JSON.stringify(r),/private failed read/);
 }
 const denied=fixture();denied.hooks.permission=async()=>false;const r=await driveClock(t,denied);assert.equal(r.result.status,'permission-required');assert.deepEqual(r.result.diagnostic!.read,{operation:'permissions',settlement:'resolved',elapsedMs:0,budgetMs:2000});assert.deepEqual(denied.calls,['permission']);
});

test('r9 precheck and new-stage expiry clear prior read evidence before another operation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});const clockNow=Date.now;let offset=0,navigationReturned=false,afterNavigation=0;
 t.mock.method(Date,'now',()=>{if(navigationReturned&&++afterNavigation===3)offset+=60000;return clockNow()+offset;});
 const precheck=fixture(),get=precheck.hooks.get;let expired=false;
 precheck.hooks.get=async n=>{const tab=await get(n);return {...tab,get url(){if(!expired){expired=true;offset+=60000;}return tab.url;}};};
 const a=await driveClock(t,precheck);assert.equal(a.result.status,'timeout');assert.equal(a.result.diagnostic!.stage,'entry-pin');assert.equal(a.result.diagnostic!.read,null);assert.equal(precheck.calls.includes('entry-pin'),false);
 const stage=fixture(),update=stage.hooks.update;stage.hooks.update=async url=>{const value=await update(url);navigationReturned=true;return value;};
 const b=await driveClock(t,stage);assert.equal(b.result.status,'timeout');assert.equal(b.result.diagnostic!.stage,'result-settle');assert.equal(b.result.diagnostic!.read,null);assert.equal(stage.calls.includes('result-pin'),false);
});

test('r9 a returned pending snapshot is immutable when the original page promise later settles',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 for(const settlement of ['resolve','reject']){
  const f=fixture(),guests=f.hooks.guests;let resolve!:(value:any)=>void,reject!:(error:Error)=>void;
  f.hooks.guests=()=>new Promise((yes,no)=>{resolve=yes;reject=no;});
  const r=await driveClock(t,f);assert.equal(r.result.status,'timeout');assert.equal(r.result.operations.guests,null);assert.deepEqual(r.result.diagnostic!.read,{operation:'guest-page',settlement:'pending',elapsedMs:12000,budgetMs:12000});const snapshot=JSON.stringify(r),calls=[...f.calls];
  if(settlement==='resolve')resolve(await guests());else reject(Error('late private rejection'));
  for(let i=0;i<100;i++)await Promise.resolve();t.mock.timers.tick(1000);for(let i=0;i<100;i++)await Promise.resolve();assert.equal(JSON.stringify(r),snapshot);assert.deepEqual(f.calls,calls);
 }
});

test('r9 cleanup and successful assembly expose no stale operation diagnostic',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
 const ready=await driveClock(t,fixture());assert.equal(ready.result.status,'ready');assert.equal(ready.result.diagnostic,null);
 const f=fixture(true);f.hooks.guests=()=>new Promise(()=>{});f.api.tabs.remove=async()=>{throw Error('remove failed');};const failed=await driveClock(t,f);assert.equal(failed.result.status,'cleanup-failed');assert.equal(failed.result.diagnostic!.stage,'cleanup');assert.equal(failed.result.diagnostic!.read,null);assert.equal(failed.result.bindingEvidence,null);
});

const emptyCardsPage=():HyattPublicPricePage=>({...readyPage(),status:'query-unverified',proof:{...readyPage().proof,occupancy:'missing'},properties:[],priceBindings:[],occupancyCounters:null,cardProofs:[],cardEvidence:[],candidateCount:0,propertyCount:0});
const flushReadiness=async()=>{for(let i=0;i<200;i++)await Promise.resolve();};
async function startReadiness(t:any,f:ReturnType<typeof fixture>){const pending=f.run();await flushReadiness();for(let i=0;i<8&&!f.calls.includes('currency');i++){t.mock.timers.tick(250);await flushReadiness();}assert.ok(f.calls.includes('currency'));return {pending,stageStart:Date.now()};}
const tickReadiness=async(t:any,ms:number)=>{t.mock.timers.tick(ms);await flushReadiness();};
test('r10 cold hydration requires both hints then captures pass B exactly once before guest disclosure',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const owned of [false,true]){
  const f=fixture(owned),guests=f.hooks.guests;let captures=0,hints=0,hydrated=false;const hintTimes:number[]=[];
  f.hooks.page=async()=>{if(++captures===1)return [{documentId:'result',result:emptyCardsPage()}];assert.ok(hydrated);return [{documentId:'result',result:readyPage()}];};
  f.hooks.readiness=async()=>{hintTimes.push(Date.now());hydrated=++hints===2;return [{documentId:'result',result:{state:'sampled',pricedMapLabel:true,ratesLink:hydrated}}];};
  f.hooks.guests=async()=>{assert.equal(captures,2);assert.equal(hints,2);return guests();};
  const {pending,stageStart}=await startReadiness(t,f);await tickReadiness(t,999);assert.equal(hints,0);await tickReadiness(t,1);assert.equal(hints,1);assert.equal(captures,1);await tickReadiness(t,1000);const r=await pending;
  assert.equal(r.result.status,'ready');assert.equal(r.result.page!.properties.length,1);assert.deepEqual(hintTimes,[stageStart+1000,stageStart+2000]);assert.equal(captures,2);assert.equal(f.calls.filter(x=>x==='result-pin').length,10);assert.deepEqual(f.guestBudgets,[12000]);assert.ok(f.calls.indexOf('guests')>f.calls.lastIndexOf('reader'));assert.ok(f.targets.filter(target=>target.documentIds).every(target=>['entry','result'].includes(target.documentIds[0])));assert.equal(r.cleanupComplete,true);
 }
});
test('r10 invalid, ambiguous, bound, unavailable and refused pass A states never enter readiness',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const kind of ['bindings','candidate','unavailable','failure','destination','dates','cash','ambiguous','refusal','malformed','currency']){
  const f=fixture();let captures=0;f.hooks.page=async()=>{const page=emptyCardsPage();if(kind==='bindings')return [{documentId:'result',result:readyPage()}];if(++captures===1){if(kind==='candidate')page.candidateCount=1;if(kind==='unavailable')page.unavailableCount=1;if(kind==='failure')page.failures=[{reason:'label-invalid',count:1}];if(['destination','dates','cash','ambiguous'].includes(kind))page.proof[kind==='cash'?'cashMode':kind==='ambiguous'?'destination':kind as 'destination'|'dates']=kind==='ambiguous'?'ambiguous':'mismatch';if(kind==='refusal'){page.status='access-denied';}if(kind==='malformed')(page as any).raw='PRIVATE';}return [{documentId:'result',result:page}];};
  if(kind==='currency')f.hooks.currency=async()=>[{documentId:'result',result:{outcome:'unverified',reason:'control-missing',displayed:null,options:[],preferenceMayPersist:false,opened:false,selected:false}}];
  const r=await driveClock(t,f);assert.equal(f.calls.includes('readiness'),false,kind);assert.equal(f.calls.filter(x=>x==='reader').length,['refusal','malformed','currency'].includes(kind)?1:2);assert.equal(f.calls.includes('guests'),!['refusal','malformed','currency'].includes(kind));assert.equal(r.result.page?.properties.length??0,kind==='bindings'?1:0);
 }
});
test('r10 readiness, natural expiry and no-reserve skip restore global deadline for pass B and twelve-second guests',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const mode of ['ready','expiry','skip']){
  const f=fixture(),currency=f.hooks.currency,guests=f.hooks.guests;let captures=0,hints=0;const start=Date.now();
  f.hooks.page=async()=>{if(++captures===1)return [{documentId:'result',result:emptyCardsPage()}];await new Promise(resolve=>setTimeout(resolve,3000));return [{documentId:'result',result:readyPage()}];};
  f.hooks.readiness=async()=>{hints++;return [{documentId:'result',result:{state:'sampled',pricedMapLabel:mode!=='expiry',ratesLink:mode!=='expiry'}}];};
  if(mode==='skip')f.hooks.currency=async()=>{t.mock.timers.tick(41000);return currency();};
  f.hooks.guests=async()=>{await new Promise(resolve=>setTimeout(resolve,8000));return guests();};
  const r=await driveClock(t,f);assert.equal(r.result.status,'ready',mode);assert.equal(captures,2);assert.deepEqual(f.guestBudgets,[12000],mode);assert.equal(hints,mode==='ready'?1:mode==='expiry'?11:0);assert.ok(Date.now()-start<60000);assert.equal(f.calls.filter(x=>x==='result-pin').length,10);assert.equal(r.result.diagnostic,null);
 }
});
test('r10 cards that never arrive expire at fixed cutoff with serial bounded hints and exactly two heavy captures',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 const f=fixture();let active=0,maxActive=0;const times:number[]=[];f.hooks.page=async()=>[{documentId:'result',result:emptyCardsPage()}];
 f.hooks.readiness=async()=>{maxActive=Math.max(maxActive,++active);times.push(Date.now());await Promise.resolve();active--;return [{documentId:'result',result:{state:'sampled',pricedMapLabel:false,ratesLink:false}}];};
 const {pending,stageStart}=await startReadiness(t,f);for(let i=0;i<12;i++)await tickReadiness(t,1000);const r=await pending;
 assert.equal(r.result.status,'pricing-unavailable');assert.equal(Date.now(),stageStart+12000);assert.equal(times.length,11);assert.ok(times.length<=12);assert.deepEqual(times,Array.from({length:11},(_,i)=>stageStart+(i+1)*1000));assert.equal(maxActive,1);assert.equal(f.calls.filter(x=>x==='reader').length,2);assert.equal(f.calls.filter(x=>x==='result-pin').length,10);assert.deepEqual(f.guestBudgets,[12000]);
});
test('r10 malformed, rejected, changed and timed-out hints stop with finite diagnostics and ignore late settlement',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const kind of ['malformed','rejected','document','context','timeout']){
  const f=fixture(true);let resolveHint:((value:any)=>void)|undefined;f.hooks.page=async()=>[{documentId:'result',result:emptyCardsPage()}];
  f.hooks.readiness=async()=>{if(kind==='rejected')throw Error('PRIVATE');if(kind==='timeout')return new Promise(resolve=>{resolveHint=resolve;});return [{documentId:kind==='document'?'other':'result',result:kind==='context'?{state:'context-changed',pricedMapLabel:false,ratesLink:false}:kind==='malformed'?{state:'sampled',pricedMapLabel:true,ratesLink:true,private:'SECRET'}:{state:'sampled',pricedMapLabel:true,ratesLink:true}}] as any;};
  const {pending}=await startReadiness(t,f);await tickReadiness(t,1000);if(kind==='timeout')await tickReadiness(t,2500);const r=await pending;
  assert.equal(r.result.status,kind==='timeout'?'timeout':kind==='rejected'?'network-error':'site-changed');assert.equal(r.result.diagnostic!.stage,'price-ready');if(kind==='context')assert.equal(r.result.diagnostic!.reason,'page-invalid');assert.equal(r.result.diagnostic!.read!.operation,'price-readiness');assert.equal(r.result.diagnostic!.read!.budgetMs,2500);assert.equal(r.result.diagnostic!.read!.settlement,kind==='timeout'?'pending':kind==='rejected'?'rejected':'resolved');assert.equal(r.result.page,null);assert.equal(r.result.operations.guests,null);assert.equal(f.calls.filter(x=>x==='reader').length,1);assert.equal(f.calls.filter(x=>x==='readiness').length,1);assert.equal(f.calls.includes('guests'),false);assert.equal(r.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(r.result.diagnostic),/PRIVATE|SECRET|other/);
  const before=JSON.stringify(r),calls=f.calls.length;resolveHint?.([{documentId:'result',result:{state:'sampled',pricedMapLabel:true,ratesLink:true}}]);await flushReadiness();assert.equal(f.calls.length,calls);assert.equal(JSON.stringify(r),before);
 }
});
test('r10 hint budget is clipped by fixed C; slow reads never renew it or dispatch concurrently',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 const f=fixture();let hints=0;f.hooks.page=async()=>[{documentId:'result',result:emptyCardsPage()}];
 f.hooks.readiness=async()=>{hints++;await new Promise(resolve=>setTimeout(resolve,2000));return [{documentId:'result',result:{state:'sampled',pricedMapLabel:false,ratesLink:false}}];};
 const {pending,stageStart}=await startReadiness(t,f);for(let i=0;i<12;i++)await tickReadiness(t,1000);const r=await pending;
 assert.equal(r.result.status,'timeout');assert.equal(Date.now(),stageStart+12000);assert.equal(hints,4);assert.equal(r.result.diagnostic!.read!.operation,'price-readiness');assert.equal(r.result.diagnostic!.read!.budgetMs,2000);assert.equal(f.calls.filter(x=>x==='reader').length,1);assert.equal(f.calls.includes('guests'),false);
});
test('r10 cutoff crossing before dispatch advances to pass B; C-plus-two pause overshoot remains terminal',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const point of ['read-precheck','read-invoke','pause-overshoot']){
  const f=fixture();let captures=0;f.hooks.page=async()=>[{documentId:'result',result:++captures===1?emptyCardsPage():readyPage()}];
  const {pending,stageStart}=await startReadiness(t,f);
  if(point==='pause-overshoot'){await tickReadiness(t,14001);const r=await pending;assert.equal(r.result.status,'timeout');assert.equal(r.result.diagnostic!.stage,'price-ready');assert.equal(r.result.diagnostic!.read!.operation,'pause');assert.equal(r.result.diagnostic!.read!.budgetMs,14000);assert.equal(captures,1);}
  else{const clock=Date.now;let calls=0,offset=0;t.mock.method(Date,'now',()=>{if(++calls===(point==='read-precheck'?4:7))offset=11000;return clock()+offset;});await tickReadiness(t,1000);const r=await pending;assert.equal(Date.now(),stageStart+12000);assert.equal(r.result.status,'ready',point);assert.equal(captures,2);assert.deepEqual(f.guestBudgets,[12000]);t.mock.restoreAll();}
  assert.equal(f.calls.includes('readiness'),false,point);
 }
});
test('r10 cancellation and selected currency keep original permitted pins and cleanup precedence',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const mode of ['selected','cancel','cleanup']){
  const f=fixture(mode!=='selected'),abort=new AbortController();let captures=0;f.hooks.page=async()=>[{documentId:mode==='selected'&&captures?'currency-result':'result',result:++captures===1?emptyCardsPage():readyPage()}];
  if(mode==='selected'){
   f.hooks.currency=async()=>{f.navigate(hyattPublicResultsUrl(query)!+'&currency=USD','currency-result');return [{documentId:'result',result:{outcome:'selected',reason:null,displayed:'USD',options:['USD'],preferenceMayPersist:true,opened:true,selected:true}}];};
   f.hooks.readiness=async()=>[{documentId:'currency-result',result:{state:'sampled',pricedMapLabel:true,ratesLink:true}}];f.hooks.guests=async()=>[{documentId:'currency-result',result:{outcome:'verified',reason:null,opened:true,rooms:1,adults:2,children:0,rows:[]}}];
   const r=await driveClock(t,f);assert.equal(r.result.status,'ready');assert.equal(captures,2);assert.ok(f.targets.slice(-7).every(target=>target.documentIds?.[0]==='currency-result'));
  }else{
   f.hooks.readiness=async()=>{abort.abort();return new Promise(()=>{});};if(mode==='cleanup')f.api.tabs.remove=async()=>{throw Error('Cannot close');};
   const pending=f.run(abort.signal);await flushReadiness();for(let i=0;i<12&&!f.calls.includes('readiness');i++)await tickReadiness(t,250);const r=await pending;assert.equal(r.result.status,mode==='cleanup'?'cleanup-failed':'cancelled');assert.equal(r.result.page,null);assert.equal(r.result.operations.guests,null);assert.equal(r.result.diagnostic!.stage,mode==='cleanup'?'cleanup':'price-ready');assert.equal(r.result.diagnostic!.read===null,mode==='cleanup');assert.equal(captures,1);
  }
 }
});

test('room query bounds and existing-tab two-room refusal happen before browser work',async()=>{
 for(const rooms of [0,3,'2',null,undefined,1.5])assert.equal(validHyattPublicQuery({...query,rooms}),false);
 const two={...query,rooms:2};assert.ok(validHyattPublicQuery(two));const href=hyattPublicResultsUrl(two)!;assert.equal(new URL(href).searchParams.get('rooms'),'2');assert.ok(hyattPublicQueryUrl(href,two));assert.equal(hyattPublicQueryUrl(href.replace('rooms=2','rooms=1'),two),null);
 const f=fixture();await assert.rejects(performHyattPublicPriceSearch({...f.request,query:two},f.api,new AbortController().signal));assert.equal(f.calls.length,0);
});
