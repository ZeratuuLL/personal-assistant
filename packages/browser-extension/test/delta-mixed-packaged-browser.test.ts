import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {chromium} from 'playwright-core';import {install,readDeviceConnection} from '../src/install.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {createSearchService} from '../../flight-harness/src/core.js';import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {extensionSession} from '../../flight-harness/src/providers/extension-session.js';import {searchDeltaDom} from '../../flight-harness/src/providers/delta-dom-search.js';
import {main} from '../../flight-harness/src/cli.js';import {applyFilters,timeWindow,productFilter,type Filters} from '../../flight-harness/src/filters.js';
import {SearchCache} from '../../flight-harness/src/cache.js';import {captureScope,type CaptureScope} from '../src/capture-scope.js';
import {searchForm} from './delta-search-fixture.js';import {deltaDomFixturePage,type DeltaDomFixtureMode} from './delta-dom-search-fixture.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

test('packaged ordinary Delta handles mixed cabins and sold-out rows before secondary reads',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:240000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-scope-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create('delta','fixture');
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
  mode='fare-variants';
  const base:Filters={outboundDeparture:timeWindow('23:15-23:15')};
  const all=await service(query,{filters:base,refresh:true});assert.equal(all.outbound.length,1);assert.deepEqual(fares.map(f=>f.cabin),['BMAIN','CDCP','CDPS']);assert.ok(all.outbound[0]!.fares.some(f=>f.product==='Premium Select Classic'&&f.indicators?.[0]==='Mixed cabins: First / Premium Select'));assert.ok(all.outbound[0]!.fares.every(f=>f.available));
  reset();const mainFilters={...base,product:productFilter('=Main')};const ordinary=await invoke(['--outbound-departure','23:15-23:15','--cabin','=Main','--refresh']);assert.equal(ordinary.code,0,ordinary.lines.join('\n'));assert.match(ordinary.lines.join('\n'),/Mixed cabins: Comfort \/ Main/);assert.doesNotMatch(ordinary.lines.join('\n'),/Premium Select Classic:/);assert.deepEqual(fares.map(f=>f.cabin),['BMAIN','CDCP']);
  const narrow=await service(query,{filters:mainFilters});assert.deepEqual(narrow.outbound,applyFilters(all,mainFilters).outbound);
  reset();const none=await service(query,{filters:{...base,product:productFilter('=First')},refresh:true});assert.equal(none.outbound.length,0);assert.equal(details.length,0);assert.equal(fares.length,0);
  reset();const sold=await service(query,{filters:{outboundDeparture:timeWindow('21:20-21:20')},refresh:true});assert.equal(sold.outbound.length,0);assert.equal(details.length,0);assert.equal(fares.length,0);
  reset();await service(query,{filters:{outboundDeparture:timeWindow('17:54-17:54')},refresh:true});assert.deepEqual(fares.map(f=>f.cabin),['BMAIN','CFIRST']);
  mode='normal';for(const fare of ['Main Basic','Main Classic']){reset();const result=await invoke(['--outbound-flight','DL3991','--outbound-fare',fare,'--return-departure','17:53-17:53','--refresh']);assert.equal(result.code,0,result.lines.join('\n'));assert.match(result.lines.join('\n'),/DL3707/);assert.ok(fares.every(f=>!f.back&&f.cabin==='BMAIN'));}
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return(await c.tabs.query({active:true})).map((t:any)=>t.id);}),active);assert.equal(unexpected,0);assert.equal(recoveries,0);
  t.diagnostic('Packaged ordinary tool: 38-row pagination, mixed price labels, Premium Select, equivalent early/local filters, sold-out pruning, and background tab cleanup. Synthetic regression only.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
