import {deltaTestBundle} from './delta-test-bundle.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {chromium} from 'playwright-core';import {install,readDeviceConnection} from '../src/install.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {createSearchService} from '../../flight-harness/src/core.js';import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {extensionSession} from '../../flight-harness/src/providers/extension-session.js';import {searchDeltaDom} from '../../flight-harness/src/providers/delta-dom-search.js';
import {main} from '../../flight-harness/src/cli.js';import {applyFilters,timeWindow,productFilter,type Filters} from '../../flight-harness/src/filters.js';
import {SearchCache} from '../../flight-harness/src/cache.js';import {captureScope,type CaptureScope} from '../src/capture-scope.js';
import {searchForm} from './delta-search-fixture.js';import {deltaDomFixturePage,type DeltaDomFixtureMode} from './delta-dom-search-fixture.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

test('ordinary Delta early capture preserves choices, reduces secondary reads and retains scope/account/completeness guards',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:240000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-scope-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state,undefined,undefined,await deltaTestBundle(root)),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create('delta','fixture');
  establishExtensionBinding(store.require('delta','fixture'),'delta','fixture',connection.extensionId,'SYNTHETIC_ACCOUNT',{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  const details:{back:boolean;index:number}[]=[],fares:{back:boolean;index:number;cabin:string}[]=[];
  await context.exposeBinding('recordDetailsOpen',(_s,back:boolean,index:number)=>{details.push({back,index});});
  await context.exposeBinding('recordFareOpen',(_s,back:boolean,index:number,cabin:string)=>{fares.push({back,index,cabin});});
  let mode:DeltaDomFixtureMode='normal',account='SYNTHETIC_ACCOUNT',searches=0,returns=0,unexpected=0;
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://www.delta.com'){unexpected++;await route.abort();return;}
   if(url.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<button>Sign out</button>'});return;}
   if(url.pathname==='/login/login/getDashBrdData'){await route.fulfill({contentType:'application/json',body:JSON.stringify({loggedIn:true,smNumber:account,private:'PRIVATE_SENTINEL'})});return;}
   if(url.pathname==='/flightsearch/book-a-flight'){await route.fulfill({contentType:'text/html',body:searchForm+'<script>document.querySelector("#findFilghtsCta").onclick=()=>location.href="/flightsearch/search-results";</script>'});return;}
   if(['/flightsearch/search-results','/flightsearch/search-results/return'].includes(url.pathname)){
    searches++;const back=url.pathname.endsWith('/return');if(back)returns++;if(mode==='after-mismatch')account='SYNTHETIC_WRONG';
    await route.fulfill({contentType:'text/html',body:deltaDomFixturePage(mode,back,url.searchParams.get('fixtureExperience')??'Main Classic',url.searchParams.get('fixtureOutbound')??'DL3991')});return;
   }unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const active=await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return(await c.tabs.query({active:true})).map((t:any)=>t.id);}),pageCount=context.pages().length;
  const scopes:(CaptureScope|undefined)[]=[];let recoveries=0;
  const service=createSearchService(store,source=>({...adapterFor(source),...extensionSession('delta',store,{stateRoot:state}),login:async()=>{recoveries++;account='SYNTHETIC_ACCOUNT';mode='normal';},search:(q,scope)=>{scopes.push(scope);return searchDeltaDom(q,store,{connection:()=>connection},scope);}}));
  const query:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
  const invoke=async(extra:string[])=>{const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));try{return {code:await main(['search','--source','delta','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-09','--return','2026-11-11',...extra],service),lines};}finally{console.log=log;console.error=error;}};
  const cache=()=>new SearchCache(path.join(store.require('delta','fixture'),'.flight-cache'));
  const reset=()=>{details.length=0;fares.length=0;};
  const full=await service(query,{refresh:true});assert.equal(full.outbound.length,3);assert.equal(details.length,3);assert.equal(fares.length,9);cache().clear();reset();
  const filters:Filters={outboundDeparture:timeWindow('17:53-17:55'),stops:{op:'=',value:0},maxDuration:143,product:productFilter('=Saver')};
  mode='excluded-broken-details';
  const narrow=await invoke(['--outbound-departure','17:53-17:55','--stops','=0','--max-duration','143','--cabin','=Saver','--refresh']);
  assert.equal(narrow.code,0,narrow.lines.join('\n'));assert.match(narrow.lines.join('\n'),/DL3991/);assert.doesNotMatch(narrow.lines.join('\n'),/DL2635|DL810|PRIVATE_SENTINEL|SYNTHETIC_ACCOUNT/);
  assert.deepEqual(details,[{back:false,index:0}]);assert.deepEqual(fares,[{back:false,index:0,cabin:'BMAIN'}]);
  const beforeCache=searches,cached=await service(query,{filters});assert.equal(searches,beforeCache);assert.deepEqual(cached.outbound,applyFilters(full,filters).outbound);assert.deepEqual(cached.captureFilters,captureScope(filters));
  const narrower=await service(query,{filters:{...filters,outboundDeparture:timeWindow('17:54-17:54')}});assert.equal(searches,beforeCache);assert.deepEqual(narrower.outbound,cached.outbound);
  t.diagnostic('Ordinary two-minute/Saver request matched full+local output with 1 detail/1 fare panel instead of 3/9; narrower cache reused it.');
  mode='normal';reset();const broader=await service(query);assert.ok(searches>beforeCache,'Narrow capture cannot serve a broad request');assert.deepEqual(broader.outbound,full.outbound);assert.equal(details.length,3);assert.equal(fares.length,9);
  reset();const mainFilters:Filters={outboundDeparture:timeWindow('17:54-17:54'),product:productFilter('=Main')};
  const mainOnly=await service(query,{filters:mainFilters,refresh:true});assert.deepEqual(mainOnly.outbound,applyFilters(full,mainFilters).outbound);assert.deepEqual(fares.map(f=>f.cabin),['BMAIN','BDCP'],'Main-only includes Classic/Extra in BMAIN and Comfort, skips First');
  const selected={...query,outboundFlight:'DL3991',outboundFare:'Main Basic'};reset();const previousReturns=returns;
  const rejected=await service(selected,{filters:{outboundDeparture:timeWindow('18:00-19:00')},refresh:true});assert.equal(rejected.outbound.length,0);assert.equal(returns,previousReturns);assert.equal(details.length,1);assert.deepEqual([...new Set(fares.map(f=>f.cabin))],['BMAIN']);
  reset();const backFilters:Filters={stops:{op:'=',value:0},returnDeparture:timeWindow('17:52-17:54'),product:productFilter('=Main')};
  const back=await service(selected,{filters:backFilters,refresh:true});assert.equal(back.outbound.length,1);assert.deepEqual(back.outbound[0]!.fares.map(f=>f.product),['Main Classic']);assert.equal(back.outbound[0]!.returnSegments![0]!.flightNumber,'DL3707');
  assert.deepEqual(details,[{back:false,index:0},{back:true,index:0}]);assert.ok(fares.every(f=>!f.back&&f.cabin==='BMAIN'));assert.equal(returns,previousReturns+1);assert.match(back.warnings!.join(' '),/may change the outbound experience/);
  t.diagnostic('Selected Basic remained control data under Main-only output; hard outbound rejection skipped returns, and eligible return captured only the matching row.');
  reset();const empty=await service(query,{filters:{product:productFilter('>First')},refresh:true});assert.equal(empty.outbound.length,0);assert.equal(details.length,0);assert.equal(fares.length,0);
  for(const variant of ['unknown-product','changed-excluded'] as const){mode=variant;await assert.rejects(service(query,{filters,refresh:true}),{code:'UNEXPECTED_RESPONSE'});}
  mode='normal';const savedSearches=searches;const prior=await service(query,{filters});assert.equal(searches,savedSearches,'Failed refresh did not overwrite successful covering cache');assert.deepEqual(prior.outbound,cached.outbound);
  mode='after-mismatch';account='SYNTHETIC_ACCOUNT';await assert.rejects(searchDeltaDom(query,store,{connection:()=>connection},{tiers:[]}),{code:'IDENTITY_MISMATCH'});
  const recovered=await service(query,{filters,refresh:true});assert.equal(recoveries,1);assert.deepEqual(recovered.outbound,cached.outbound);assert.deepEqual(scopes.at(-1),captureScope(filters));
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return(await c.tabs.query({active:true})).map((t:any)=>t.id);}),active);assert.equal(unexpected,0);
  t.diagnostic('Unknown summaries, changes to excluded rows and wrong final account refused results, including scoped-empty. Recovery retained scope. Original active tab and owned-tab cleanup preserved. Synthetic fixture only.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
