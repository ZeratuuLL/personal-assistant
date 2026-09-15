import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {extensionSession} from '../../flight-harness/src/providers/extension-session.js';
import {searchDeltaDom} from '../../flight-harness/src/providers/delta-dom-search.js';
import {searchUnited} from '../../flight-harness/src/providers/united-search.js';
import {createSearchService} from '../../flight-harness/src/core.js';
import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {main} from '../../flight-harness/src/cli.js';
import {unitedSummaryHtml} from './united-account-fixture.js';
import {deltaOneWayForm,deltaOneWayPage,unitedOneWayPage} from './one-way-fixture.js';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
import {unitedFixturePage} from './united-search-fixture.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';
for(const source of ['delta','united'] as const)test(`packaged ordinary ${source} one-way: exact ticket prices, early filters, cache, no purchase and owned-tab cleanup`,{skip:!enabled,timeout:90000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'one-way-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create(source,'fixture');
  const account=source==='delta'?'SYNTHETIC_ACCOUNT':'SYNTHETICACCOUNT';establishExtensionBinding(store.require(source,'fixture'),source,'fixture',connection.extensionId,account,{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let searches=0,selections=0,unexpected=0;const details:number[]=[],fares:number[]=[];
  await context.exposeBinding('recordDetailsOpen',(_s,_back,index:number)=>details.push(index));await context.exposeBinding('recordDetailOpen',(_s,_back,index:number)=>details.push(index));
  await context.exposeBinding('recordFareOpen',(_s,_back,index:number)=>fares.push(index));await context.exposeBinding('recordSelection',()=>selections++);
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin!=='https://www.'+source+'.com'){unexpected++;await route.abort();return;}
   if(source==='delta'){
    if(u.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<button>Sign out</button>'});return;}
    if(u.pathname==='/login/login/getDashBrdData'){await route.fulfill({json:{loggedIn:true,smNumber:account}});return;}
    if(u.pathname==='/flightsearch/book-a-flight'){
     assert.equal(u.searchParams.get('tripType'),'ONE_WAY');assert.equal(u.searchParams.has('returnDate'),false);
     await route.fulfill({contentType:'text/html',body:deltaOneWayForm+'<script>document.querySelector("#findFilghtsCta").onclick=()=>location.href="/flightsearch/search-results";</script>'});return;
    }
    if(u.pathname==='/flightsearch/search-results'){searches++;await route.fulfill({contentType:'text/html',body:deltaOneWayPage()});return;}
   }else{
    if(u.pathname==='/en/us/myunited'){await route.fulfill({contentType:'text/html',body:unitedSummaryHtml(account)+'<button>Sign out</button>'});return;}
    if(u.pathname==='/xapi/myunited/User/profile'){await route.fulfill({json:{data:{profile:{Travelers:[{MileagePlusId:account}]}}}});return;}
    if(u.pathname==='/en/us/fsr/choose-flights'){
     assert.equal(u.searchParams.get('tt'),'1');assert.equal(u.searchParams.has('r'),false);assert.equal(u.searchParams.has('idx'),false);
     searches++;await route.fulfill({contentType:'text/html',body:unitedOneWayPage()});return;
    }
   }
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const pageCount=context.pages().length;
  const active=await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id)));
  const service=createSearchService(store,s=>({...adapterFor(s),...extensionSession(source,store,{stateRoot:state}),login:async()=>{throw Error('Must not recover verified synthetic account');},search:(q,capture)=>(source==='delta'?searchDeltaDom:searchUnited)(q,store,{connection:()=>connection},capture)}));
  const invoke=async(extra:string[])=>{
   const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));
   try{return {code:await main(['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-09','--stops','=0','--cabin','=Main','--outbound-departure',source==='delta'?'17:53-17:55':'17:22-17:24',...extra],service),text:lines.join('\n')};}
   finally{console.log=log;console.error=error;}
  };
  const result=await invoke([]);assert.equal(result.code,0,result.text);assert.match(result.text,/per person · one-way/);assert.doesNotMatch(result.text,/from \$|round-trip|Return choices|compatible return|SYNTHETIC/);
  assert.equal(searches,1);assert.deepEqual(details,[0]);assert.ok(fares.length>0);assert.ok(fares.every(i=>i===0));assert.equal(selections,0);assert.equal(unexpected,0);
  const cached=await invoke(['--limit','1']);assert.equal(cached.code,0,cached.text);assert.match(cached.text,/Cached snapshot/);assert.equal(searches,1);
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id))),active);
  t.diagnostic(result.text);t.diagnostic('One-way prices, cache hit, early filtering, zero selections and original active tab verified.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('serialized one-way page guards reject round-trip pages and return/purchase actions before clicks',{skip:!enabled,timeout:45000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{for(const source of ['delta','united'] as const){
  const page=await browser.newPage();let round=false;
  const name=source==='delta'?'deltaDomSearchPage':'unitedSearchPage',file=source==='delta'?'delta-dom-search-page.ts':'united-search-page.ts';
  const code=(await transform(fs.readFileSync(new URL('../src/'+file,import.meta.url),'utf8').replace('export function '+name,'function '+name),{loader:'ts',minify:true,target:'chrome120'})).code;
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:source==='delta'?(round?deltaDomFixturePage():deltaOneWayPage()):(round?unitedFixturePage():unitedOneWayPage())}));
  const url=source==='delta'?'https://www.delta.com/flightsearch/search-results':'https://www.united.com/en/us/fsr/choose-flights?f=SEA&t=SFO&d=2026-11-09&tt=1&tqp=R&px=1,0,0,0,0,0,0,0';
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
  const call=(action:string,input:any)=>page.evaluate(({code,name,action,input,catalog})=>new Function(code+';return '+name+';')()(action,input,catalog),{catalog:deltaDomNativeCatalog,code,name,action,input});
  await page.goto(url);assert.equal((await call('select',{query,phase:'outbound'})).reason,'selection-unavailable');assert.equal((await call('state',{query,phase:'return'})).reason,'query-mismatch');
  round=true;await page.reload();assert.equal((await call(source==='delta'?'open-filter':'state',{query,phase:'outbound'})).state,'error');
  round=false;await page.reload();if(source==='delta'){await page.getByRole('tab',{name:'$USD',exact:true}).waitFor();await call('open-filter',{query,phase:'outbound'});}
  const rows=await call('state',{query,phase:'outbound'});assert.equal(rows.state,'rows',JSON.stringify(rows));
  if(source==='delta'){
   await page.locator('.fare-cell-trip-type').first().evaluate(e=>e.textContent='Round Trip');assert.equal((await call('state',{query,phase:'outbound'})).reason,'fare-price-disclaimer');await page.locator('.fare-cell-trip-type').first().evaluate(e=>e.textContent='One-Way');
   await page.locator('.fare-cell-desktop .brand-name').first().evaluate(e=>e.textContent='EMAIN');assert.equal((await call('state',{query,phase:'outbound'})).reason,'fare-brand-name');
  }else{
   await page.goto(url+'&r=2026-11-11');assert.equal((await call('state',{query,phase:'outbound'})).reason,'query-mismatch');
  }
  await page.close();
 }}finally{await browser.close();}
});
