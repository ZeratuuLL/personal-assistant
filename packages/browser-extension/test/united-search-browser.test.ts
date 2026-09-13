import {applyFilters,productFilter,timeWindow} from '../../flight-harness/src/filters.js';
import {unitedStreamWire} from './united-stream-fixture.js';
import {validUnitedResponseComparisons} from '../src/united-flight-comparison.js';
import {createAccountHost,type AccountHost} from '../../credential-worker/src/extension-host.js';
import {validUnitedTimings,validUnitedCost,validUnitedTimingPrefix} from '../src/united-search-protocol.js';
import {unitedSummaryHtml} from './united-account-fixture.js';
import {transform} from 'esbuild';
import {extensionSession} from '../../flight-harness/src/providers/extension-session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {createSearchService} from '../../flight-harness/src/core.js';
import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {searchUnited} from '../../flight-harness/src/providers/united-search.js';
import {main} from '../../flight-harness/src/cli.js';
import {unitedFixturePage,type UnitedFixtureMode} from './united-search-fixture.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

test('packaged United ordinary search: full capture, return selection, filters, cache, refusals, and private inactive-tab cleanup',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:300000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-search-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create('united','fixture');
  establishExtensionBinding(store.require('united','fixture'),'united','fixture',connection.extensionId,'SYNTHETICACCOUNT',{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let showAllClicks=0;await context.exposeBinding('recordShowAll',()=>{showAllClicks++;});
  const fareOpens:{returning:boolean;index:number}[]=[],detailOpens:{returning:boolean;index:number}[]=[],selections:boolean[]=[];
  await context.exposeBinding('recordDetailOpen',(_source,returning:boolean,index:number)=>{detailOpens.push({returning,index});});
  await context.exposeBinding('recordSelection',(_source,returning:boolean)=>{selections.push(returning);});
  await context.exposeBinding('recordFareOpen',(_source,returning:boolean,index:number)=>{fareOpens.push({returning,index});});
  let stream=true,streamBack=false,streamBasic=true,lateEvent=false,pinned=true,streamMismatch=false;
  let mode:UnitedFixtureMode='normal',searches=0,account='SYNTHETICACCOUNT',unexpected=0;
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin!=='https://www.united.com'){unexpected++;await route.abort();return;}
   if(['/main.13abc244ae654c5d84e3.js','/runtime.a70473fcd79962e34b8d.js'].includes(url.pathname)){await route.fulfill({contentType:'text/javascript',body:''});return;}
   if(url.pathname==='/en/us/myunited'){await route.fulfill({contentType:'text/html',body:unitedSummaryHtml(account)+'<button>Sign out</button>'});return;}
   if(url.pathname==='/xapi/myunited/User/profile'){await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{profile:{Travelers:[{MileagePlusId:account,private:'PRIVATE_SENTINEL'}]}}})});return;}
   if(['/api/flight/FetchSSENestedFlights','/api/flight/SelectAndFetchSSENestedFlights'].includes(url.pathname)){assert.equal(route.request().method(),'POST');await route.fulfill({contentType:'text/event-stream',body:unitedStreamWire(streamBack,streamBasic).replace(/"amount":(\d+)/g,(original,n)=>streamMismatch?'"amount":'+(Number(n)+1):original)+(lateEvent&&streamBack?'data: '+JSON.stringify({type:'maxFlights',private:'PRIVATE_SENTINEL'})+'\n\n':'')});return;}
   if(url.pathname==='/en/us/fsr/choose-flights'){
    streamBack=url.searchParams.get('idx')==='2';streamBasic=url.searchParams.get('fixtureBasic')==='true';
    searches++;if(mode==='after-mismatch')account='SYNTHETICWRONG';
    await route.fulfill({contentType:'text/html',body:unitedFixturePage(mode,url.searchParams.get('idx')==='2',url.searchParams.get('fixtureBasic')==='true',stream,pinned)});return;
   }
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const active=await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);});const pageCount=context.pages().length;
  // Finite test-only timings make packaged execution failures diagnosable without
  // logging page contents, account proof, flight keys or credentials.
  await worker.evaluate(()=>{
   const g=globalThis as any,api=g.chrome.scripting,execute=api.executeScript.bind(api);
   g.unitedFixtureCalls=[];
   const send=WebSocket.prototype.send;
   WebSocket.prototype.send=function(data:any){try{const r=JSON.parse(String(data));if(r.type==='account-result')g.unitedFixtureResult=r.result??{ok:r.ok};}catch{}return send.call(this,data);};
   api.executeScript=async(options:any)=>{
    const action=options.args?.[0],input=options.args?.[1];
    if(!['state','capture-details','capture-fares','select'].includes(action)||!['outbound','return'].includes(input?.phase))return execute(options);
    const event={action,phase:input.phase,elapsedMs:0,state:'pending'};g.unitedFixtureCalls.push(event);
    const start=Date.now();try{
     const results=await execute(options);event.state=results[0]?.result?.state??'missing';return results;
    }catch(error){event.state='injection-rejected';throw error;}
    finally{event.elapsedMs=Date.now()-start;}
   };
  });
  let timingSuccesses=0;
  const measuredHost:typeof createAccountHost=async connection=>{
   const host=await createAccountHost(connection);
   return {...host,run:(async(...args:Parameters<AccountHost['run']>)=>{
    let result:Awaited<ReturnType<AccountHost['run']>>;
    try{result=await host.run(...args);}catch(error){t.diagnostic('Synthetic browser result before transport refusal: '+JSON.stringify(await worker.evaluate(()=>(globalThis as any).unitedFixtureResult)));throw error;}
    if(args[0].action==='united-search'&&'status' in result&&result.status==='search-error'){
     t.diagnostic('United synthetic execution: '+JSON.stringify(result));
     t.diagnostic('Recent synthetic page calls: '+JSON.stringify(await worker.evaluate(()=>(globalThis as any).unitedFixtureCalls.slice(-12))));
    }
    if(args[0].action==='united-search'&&'status' in result&&result.status==='search-error'&&result.reason==='unsupported-products'){
     assert.ok('timings' in result&&validUnitedTimingPrefix(result.timings));assert.ok('cost' in result&&validUnitedCost(result.cost));
     assert.ok('execution' in result);assert.deepEqual(result.execution,{stage:'outbound-state-run',cause:'unsupported-products'});
    }
    if(args[0].action==='united-search'&&'status' in result&&result.status==='captured'){
     t.diagnostic('Synthetic response comparison: '+JSON.stringify('responseComparison' in result?result.responseComparison:null));
     if(args[0].captureFilters){assert.equal('responseComparison' in result,false);}else{
     assert.ok('responseComparison' in result&&validUnitedResponseComparisons(result.responseComparison));
     for(const observation of result.responseComparison){assert.equal(observation.state,stream?(streamMismatch?'mismatch':lateEvent&&!pinned&&observation.phase==='return'?'incomplete':'matched'):'unobserved',JSON.stringify(observation));assert.equal(observation.candidateEligible,stream&&pinned&&!streamMismatch);if(streamMismatch)assert.equal(observation.prices,false);if(lateEvent&&observation.phase==='return'){assert.deepEqual(observation.unhandledEvents,['maxFlights']);assert.equal(observation.rows,true);assert.equal(observation.segments,true);assert.equal(observation.families,true);assert.equal(observation.prices,true);}assert.equal(observation.skippedFareRows,observation.phase==='outbound'&&args[0].action==='united-search'&&args[0].query.outboundFlight?2:0);}
     }
     assert.ok('cost' in result&&validUnitedCost(result.cost));
     assert.ok('timings' in result&&validUnitedTimings(result.timings,(result.data as {phase:'outbound'|'return'}).phase));timingSuccesses++;
    }
    return result;
   }) as AccountHost['run']};
  };
  let recoveries=0,allowRecovery=false;
  const service=createSearchService(store,source=>({...adapterFor(source),...extensionSession('united',store,{stateRoot:state}),login:async()=>{if(!allowRecovery)throw Error('Unexpected credential recovery');recoveries++;mode='normal';account='SYNTHETICACCOUNT';},supportsSearch:true,search:(q,capture)=>searchUnited(q,store,{connection:()=>connection,host:measuredHost},capture)}));
  const query:FlightSearch={provider:'united',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
  const invoke=async(extra:string[])=>{
   const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));
   let code:number;try{code=await main(['search','--source','united','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-09','--return','2026-11-11',...extra],service);}finally{console.log=log;console.error=error;}
   return {code,text:lines.join('\n')};
  };
  const initial=await invoke(['--outbound-departure','17:00-23:59','--limit','1','--refresh']);assert.equal(initial.code,0,initial.text);assert.match(initial.text,/1\. UA5402/);assert.match(initial.text,/from \$127\.00.*per person.*round-trip/);assert.match(initial.text,/Showing first 1 of 3/);assert.doesNotMatch(initial.text,/PRIVATE_SENTINEL|SYNTHETICACCOUNT/);t.diagnostic(initial.text);
  assert.equal(timingSuccesses,1);assert.deepEqual([...new Set(fareOpens.filter(r=>!r.returning).map(r=>r.index))].sort(),[0,1,2]);
  const before=searches,cached=await invoke(['--outbound-departure','17:22-17:24']);assert.equal(cached.code,0,cached.text);assert.equal(searches,before);assert.match(cached.text,/Cached snapshot/);assert.match(cached.text,/UA677/);assert.doesNotMatch(cached.text,/UA5402/);t.diagnostic('Narrower request: outbound departure 17:22–17:24 (two-minute window). '+cached.text);
  for(const fare of ['Economy Standard','Economy Basic']){
   lateEvent=fare==='Economy Basic';
   fareOpens.length=0;
   const back=await invoke(['--outbound-flight','UA677','--outbound-fare',fare,'--return-departure','16:16-16:18','--refresh']);assert.equal(back.code,0,back.text);assert.match(back.text,/UA2279/);assert.match(back.text,/Return choices for UA677/);assert.doesNotMatch(back.text,/Economy Standard: from/);assert.doesNotMatch(back.text,/UA2163/);t.diagnostic(back.text);
   assert.deepEqual([...new Set(fareOpens.filter(r=>!r.returning).map(r=>r.index))],[0],'Only selected outbound fare panels are opened');assert.deepEqual([...new Set(fareOpens.filter(r=>r.returning).map(r=>r.index))].sort(),[0],'Only eligible return rows are captured');
  }
  lateEvent=false;assert.equal(timingSuccesses,3);
  streamMismatch=true;const mismatch=await invoke(['--limit','1','--sort','price','--refresh']);assert.equal(mismatch.code,0,mismatch.text);assert.match(mismatch.text,/from \$127\.00/,'Shadow response cannot replace DOM prices');streamMismatch=false;
  pinned=false;lateEvent=true;const unpinned=await invoke(['--outbound-flight','UA677','--outbound-fare','Economy Basic','--refresh']);assert.equal(unpinned.code,0,unpinned.text);assert.match(unpinned.text,/UA2279/);pinned=true;lateEvent=false;
  const cheapestPair=await invoke(['--outbound-flight','UA5402','--outbound-fare','Economy Basic','--return-departure','16:16-16:18','--refresh']);assert.equal(cheapestPair.code,0,cheapestPair.text);assert.match(cheapestPair.text,/Return choices for UA5402/);assert.match(cheapestPair.text,/UA2279/);t.diagnostic(cheapestPair.text);
  // Compare early capture with the established full-capture + local filtering path.
  const full=await service(query,{refresh:true});
  const filters={outboundDeparture:timeWindow('17:23-17:23'),outboundArrival:timeWindow('19:38-19:38'),stops:{op:'=' as const,value:0},maxDuration:135,product:productFilter('=Saver')};
  detailOpens.length=0;fareOpens.length=0;
  const narrowed=await service(query,{refresh:true,filters});
  assert.deepEqual(narrowed.outbound,applyFilters(full,filters).outbound);
  assert.equal(detailOpens.length,1);assert.equal(fareOpens.length,1);
  const empty=await invoke(['--outbound-departure','01:00-01:02','--refresh']);assert.equal(empty.code,0,empty.text);assert.match(empty.text,/No captured options/);
  const emptySearches=searches;assert.equal((await invoke(['--outbound-departure','01:01-01:01'])).code,0);assert.equal(searches,emptySearches,'A scoped empty capture is reusable');
  const pairQuery={...query,outboundFlight:'UA677',outboundFare:'Economy Basic'};
  const fullPair=await service(pairQuery,{refresh:true});
  const pairFilters={returnDeparture:timeWindow('16:16-16:18'),product:productFilter('>=Main')};
  fareOpens.length=0;detailOpens.length=0;selections.length=0;
  const pair=await service(pairQuery,{refresh:true,filters:pairFilters});
  assert.deepEqual(pair.outbound,applyFilters(fullPair,pairFilters).outbound);assert.deepEqual(selections,[false]);
  assert.deepEqual([...new Set(detailOpens.filter(r=>r.returning).map(r=>r.index))],[0]);
  assert.equal(fareOpens.filter(r=>!r.returning).length,1,'Selection reuses the already-open control fare panel');
  selections.length=0;const outboundFails=await service(pairQuery,{refresh:true,filters:{outboundDeparture:timeWindow('18:00-19:00')}});
  assert.equal(outboundFails.outbound.length,0);assert.deepEqual(selections,[],'Excluded selected outbound never triggers return loading');
  t.diagnostic('Early time/cabin pruning equals full capture plus filters; one detail and one fare panel replace three details and nine panels. Excluded selected outbound skips return navigation.');
  mode='show-all';detailOpens.length=0;fareOpens.length=0;
  const revealed=await service(query,{refresh:true,filters});assert.equal(revealed.outbound.length,1);assert.equal(showAllClicks,1);assert.equal(detailOpens.length,1);assert.equal(fareOpens.length,1);
  t.diagnostic('39 summaries accounted after one Show all; early filters limited capture to one detail and one fare panel.');
  mode='fare-variants';
  const variants=await invoke(['--outbound-departure','19:35-19:35','--refresh']);assert.equal(variants.code,0,variants.text);assert.match(variants.text,/Premium Plus Standard/);assert.match(variants.text,/Economy Standard/);assert.doesNotMatch(variants.text,/Economy Basic:|\$0\.00/);
  const variantReturn=await invoke(['--outbound-flight','UA1334','--outbound-fare','Economy Standard','--return-departure','17:31-17:31','--refresh']);assert.equal(variantReturn.code,0,variantReturn.text);assert.match(variantReturn.text,/UA2163/);assert.match(variantReturn.text,/Premium Plus Standard/);assert.doesNotMatch(variantReturn.text,/Economy Basic:/);
  mode='changed-excluded';await assert.rejects(service(query,{refresh:true,filters}),{code:'UNEXPECTED_RESPONSE'});
  for(const variant of ['count','unknown-product','missing-panel'] as const){mode=variant;await assert.rejects(service(query,{refresh:true}),{code:variant==='missing-panel'?'SEARCH_TIMEOUT':'UNEXPECTED_RESPONSE'});assert.equal(context.pages().length,pageCount);t.diagnostic('Refused '+variant+' without cache write or credential recovery.');}
  for(const flight of ['UA677','UA999']){
   mode=flight==='UA677'?'duplicate-selection':'normal';fareOpens.length=0;
   await assert.rejects(service({...query,outboundFlight:flight,outboundFare:'Economy Basic'},{refresh:true}),{code:'UNEXPECTED_RESPONSE'});
   assert.equal(fareOpens.some(r=>r.returning),false,'Ambiguous or absent outbound must not reach returns');
   if(flight==='UA999')assert.equal(fareOpens.length,0,'Nonmatching outbound fares are never expanded');
  }
  mode='normal';
  const raw=()=>searchUnited(query,store,{connection:()=>connection}, {outboundDeparture:[[0,1]]});
  mode='after-mismatch';account='SYNTHETICACCOUNT';await assert.rejects(raw(),{code:'IDENTITY_MISMATCH'});
  const mismatchSearches=searches;await assert.rejects(raw(),{code:'IDENTITY_MISMATCH'});assert.equal(searches,mismatchSearches);
  mode='normal';stream=false;allowRecovery=true;const resumed=await service(query,{refresh:true});assert.equal(resumed.outbound.length,3);assert.equal(recoveries,1);t.diagnostic('Wrong-account ordinary request performed one synthetic recovery and resumed the original search.');assert.equal(context.pages().length,pageCount);
  assert.deepEqual(await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);}),active);assert.equal(unexpected,0);
  t.diagnostic('CLI → account-bound cache → source operation → packaged extension → lazy website fixture → plain text passed. Both wrong-account boundaries withheld results. All owned tabs closed; original active tab unchanged. No real airline, Keychain or human login used.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('United page guards reject wrong passenger vectors, currency mode and locale before reading fares',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:20000},async()=>{
 const source=fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const {unitedSearchUrl}=await import('../src/united-search-protocol.js');
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:unitedFixturePage()}));
  await page.goto(unitedSearchUrl(query));
  // Compile the serialized production function without tsx's external helpers.
  const read=()=>page.evaluate(({fn,input})=>{const parse=(0,eval)(fn+';unitedSearchPage');return parse('state',input);},{fn:code,input:{query,phase:'outbound'}});
  assert.equal((await read()).state,'rows');
  await page.evaluate(()=>{const u=new URL(location.href);u.searchParams.set('px','2,0,0,0,0,0,0,0');history.replaceState(null,'',u);});assert.deepEqual(await read(),{state:'error',reason:'query-mismatch'});
  await page.goto(unitedSearchUrl(query));await page.evaluate(()=>document.querySelector('select')!.innerHTML='<option value="miles">Miles</option>');assert.deepEqual(await read(),{state:'error',reason:'query-mismatch'});
  await page.goto(unitedSearchUrl(query));await page.evaluate(()=>document.querySelector('button[aria-label]')!.setAttribute('aria-label','Currently in English Canada $ enter to change'));assert.deepEqual(await read(),{state:'error',reason:'page-unrecognized'});
  for(const reason of ['results-count-partial','results-limit','results-duplicate-rows']) {
   await page.goto(unitedSearchUrl(query));await page.evaluate(reason=>{
    const counter=[...document.querySelectorAll('div,span,p')].find(n=>n.children.length===0&&/^Displaying \d+ of \d+$/.test(n.textContent??''))!;
    if(reason==='results-count-partial'){counter.textContent='Displaying 3 of 4';counter.insertAdjacentHTML('afterend','<button>Show more flights</button><button>PRIVATE_SENTINEL</button>');return;}
    if(reason==='results-limit'){counter.textContent='Displaying 251 of 251';return;}
    const row=document.querySelector('[role="row"][class*="Flight-styles__flightContainer--"]')!;
    row.after(row.cloneNode(true));counter.textContent='Displaying 4 of 4';
   },reason);
   assert.deepEqual(await read(),{state:'error',reason,...(reason==='results-count-partial'?{list:{displayed:3,total:4,visibleRows:3,truncated:false,controls:[{label:'show-more',enabled:true,counterDepth:1}]}}:{})});
  }
  for(const condition of ['results-loading','results-count-missing','results-count-multiple','results-rows-incomplete']){
   await page.goto(unitedSearchUrl(query));await page.evaluate(condition=>{
    if(condition==='results-loading'){document.body.insertAdjacentHTML('afterbegin','<p>Loading results...</p>');return;}
    if(condition==='results-rows-incomplete'){document.querySelector('[role="row"][class*="Flight-styles__flightContainer--"]')!.remove();return;}
    const counter=[...document.querySelectorAll('div,span,p')].find(n=>n.children.length===0&&/^Displaying \d+ of \d+$/.test(n.textContent??''))!;
    if(condition==='results-count-missing')counter.remove();else counter.after(counter.cloneNode(true));
   },condition);
   assert.deepEqual(await read(),{state:'waiting',pending:condition});
  }
 }finally{await browser.close();}
});
