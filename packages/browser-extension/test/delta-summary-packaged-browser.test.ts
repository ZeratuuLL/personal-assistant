import {deltaTestBundle} from './delta-test-bundle.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {chromium} from 'playwright-core';import {install,readDeviceConnection} from '../src/install.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {createSearchService} from '../../flight-harness/src/core.js';import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {extensionSession} from '../../flight-harness/src/providers/extension-session.js';import {searchDeltaDom} from '../../flight-harness/src/providers/delta-dom-search.js';
import {main} from '../../flight-harness/src/cli.js';import {timeWindow,productFilter,type Filters} from '../../flight-harness/src/filters.js';
import {type CaptureScope} from '../src/capture-scope.js';
import {deltaSummaryFixturePage} from './delta-summary-fixture.js';
import {searchForm} from './delta-search-fixture.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

test('packaged ordinary HNL summary filtering preserves nonstops, selected returns and narrow cache provenance',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:240000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-summary-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state,undefined,undefined,await deltaTestBundle(root)),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create('delta','fixture');
  establishExtensionBinding(store.require('delta','fixture'),'delta','fixture',connection.extensionId,'SYNTHETIC_ACCOUNT',{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  const details:{back:boolean;index:number}[]=[],fares:{back:boolean;index:number;cabin:string}[]=[];
  await context.exposeBinding('recordDetailsOpen',(_s,back:boolean,index:number)=>{details.push({back,index});});
  await context.exposeBinding('recordFareOpen',(_s,back:boolean,index:number,cabin:string)=>{fares.push({back,index,cabin});});
  let account='SYNTHETIC_ACCOUNT',searches=0,returns=0,unexpected=0;
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://www.delta.com'){unexpected++;await route.abort();return;}
   if(url.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<button>Sign out</button>'});return;}
   if(url.pathname==='/login/login/getDashBrdData'){await route.fulfill({contentType:'application/json',body:JSON.stringify({loggedIn:true,smNumber:account,private:'PRIVATE_SENTINEL'})});return;}
   if(url.pathname==='/flightsearch/book-a-flight'){await route.fulfill({contentType:'text/html',body:searchForm.replaceAll('SFO','HNL')+'<script>document.querySelector("#findFilghtsCta").onclick=()=>location.href="/flightsearch/search-results";</script>'});return;}
   if(['/flightsearch/search-results','/flightsearch/search-results/return'].includes(url.pathname)){
    searches++;const back=url.pathname.endsWith('/return');if(back)returns++;
    await route.fulfill({contentType:'text/html',body:deltaSummaryFixturePage(back,url.searchParams.get('fixtureExperience')??'Main Classic',url.searchParams.get('fixtureOutbound')??'DL351')});return;
   }unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const active=await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return(await c.tabs.query({active:true})).map((t:any)=>t.id);}),pageCount=context.pages().length;
  const scopes:(CaptureScope|undefined)[]=[];let recoveries=0;
  const service=createSearchService(store,source=>({...adapterFor(source),...extensionSession('delta',store,{stateRoot:state}),login:async()=>{recoveries++;account='SYNTHETIC_ACCOUNT';},search:(q,scope)=>{scopes.push(scope);return searchDeltaDom(q,store,{connection:()=>connection},scope);}}));
  const query:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'HNL',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
  const invoke=async(extra:string[])=>{const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));try{return {code:await main(['search','--source','delta','--profile','fixture','--origin','SEA','--destination','HNL','--depart','2026-11-09','--return','2026-11-11',...extra],service),lines};}finally{console.log=log;console.error=error;}};
  const reset=()=>{details.length=0;fares.length=0;};
  const mainFilters:Filters={product:productFilter('=Main'),stops:{op:'=',value:0}};
  const mainOnly=await invoke(['--cabin','=Main','--stops','=0','--refresh']);assert.equal(mainOnly.code,0,mainOnly.lines.join('\n'));assert.match(mainOnly.lines.join('\n'),/DL351/);assert.match(mainOnly.lines.join('\n'),/DL419/);assert.doesNotMatch(mainOnly.lines.join('\n'),/DL344|AS1195|One Classic|Unclassified/);assert.deepEqual(details,[{back:false,index:0},{back:false,index:1}]);assert.ok(fares.every(f=>f.index<2&&['BMAIN','BDCP'].includes(f.cabin)));
  reset();const before=searches,narrow=await service(query,{filters:{...mainFilters,outboundDeparture:timeWindow('17:54-17:54')}});assert.equal(searches,before);assert.equal(narrow.outbound.length,1);assert.equal(details.length,0);assert.equal(fares.length,0);
  // Broadening must search again and reject relevant unknown labels before any secondary reads.
  reset();const broadBefore=searches;await assert.rejects(service(query,{filters:{product:productFilter('=Main')}}),{code:'UNEXPECTED_RESPONSE'});assert.ok(searches>broadBefore);assert.equal(details.length,0);assert.equal(fares.length,0);
  for(const filters of [{stops:{op:'=' as const,value:0},product:productFilter('=First')},{stops:{op:'=' as const,value:0},product:productFilter('>=Main')}]){reset();await assert.rejects(service(query,{filters,refresh:true}),{code:'UNEXPECTED_RESPONSE'});assert.equal(details.length,0);assert.equal(fares.length,0);}
  // The shared minute/duration predicates must choose cabin reads without a stop restriction.
  for(const [extra,indices] of [
   [{outboundDeparture:timeWindow('17:54-17:54')},[0]],
   [{outboundArrival:timeWindow('23:31-23:31')},[1]],
   [{maxDuration:143},[0,1]],
   [{maxDuration:130},[]],
   [{outboundDeparture:timeWindow('01:00-02:00')},[]],
  ] as [Partial<Filters>,number[]][]){reset();const result=await service(query,{filters:{product:productFilter('=Main'),...extra},refresh:true});assert.equal(result.outbound.length,indices.length);assert.deepEqual(details,indices.map(index=>({back:false,index})));assert.ok(fares.every(f=>indices.includes(f.index)));}
  for(const fare of ['Main Basic','Main Classic']){reset();const result=await invoke(['--outbound-flight','DL351','--outbound-fare',fare,'--cabin','=Main','--return-departure','17:53-17:53','--refresh']);assert.equal(result.code,0,result.lines.join('\n'));assert.match(result.lines.join('\n'),/DL3707/);assert.deepEqual(details,[{back:false,index:0},{back:true,index:0}]);assert.ok(fares.every(f=>!f.back&&f.index===0&&f.cabin==='BMAIN'));}
  reset();const previousReturns=returns;const excludedControl=await service({...query,outboundFlight:'DL351',outboundFare:'Main Basic'},{filters:{outboundDeparture:timeWindow('18:00-19:00')},refresh:true});assert.equal(excludedControl.outbound.length,0);assert.equal(returns,previousReturns);assert.deepEqual(details,[{back:false,index:0}]);
  reset();await assert.rejects(service({...query,outboundFlight:'DL351',outboundFare:'Main Classic'},{filters:{product:productFilter('=Main'),returnDeparture:timeWindow('11:44-11:44')},refresh:true}),{code:'UNEXPECTED_RESPONSE'});assert.deepEqual(details,[{back:false,index:0}]);assert.ok(fares.every(f=>!f.back),'Relevant return unknown label refuses before return details/fare reads');
  reset();const priorSearches=searches;await assert.rejects(service({...query,outboundFlight:'DL351',outboundFare:'One Classic'},{refresh:true}),{code:'INVALID_INPUT'});assert.equal(searches,priorSearches);assert.equal(details.length,0);assert.equal(fares.length,0);
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return(await c.tabs.query({active:true})).map((t:any)=>t.id);}),active);assert.equal(unexpected,0);assert.equal(recoveries,0);
  t.diagnostic('Ordinary synthetic eight-row HNL regression: unclassified partner/marked connections skipped by hard leg filters, exact Main nonstops and selected returns captured, broader requests refused before secondary reads, narrow cache provenance preserved. No live acceptance claim.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
