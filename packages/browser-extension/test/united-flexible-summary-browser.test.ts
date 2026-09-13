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
for(const oneWay of [true,false])test(`United Flexible-only summary supports exact prices and early no-match, ${oneWay?'one way':'round trip'}`,{skip:!enabled,timeout:90000},async t=>{
 const source='united' as 'delta'|'united';let connecting=false;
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
     assert.equal(u.searchParams.get('tt'),oneWay?'1':null);assert.equal(u.searchParams.has('r'),!oneWay);assert.equal(u.searchParams.has('idx'),false);
     searches++;await route.fulfill({contentType:'text/html',body:connecting?flexiblePage(oneWay).replaceAll('>NONSTOP<','>1 STOP<'):flexiblePage(oneWay)});return;
    }
   }
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const pageCount=context.pages().length;
  const active=await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id)));
  const service=createSearchService(store,s=>({...adapterFor(s),...extensionSession(source,store,{stateRoot:state}),login:async()=>{throw Error('Must not recover verified synthetic account');},search:(q,capture)=>(source==='delta'?searchDeltaDom:searchUnited)(q,store,{connection:()=>connection},capture)}));
  const invoke=async(extra:string[])=>{
   const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));
   try{return {code:await main(['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-09',...(!oneWay?['--return','2026-11-11']:[]),'--stops','=0','--cabin','=First','--outbound-departure',source==='delta'?'17:53-17:55':'17:22-17:24',...extra],service),text:lines.join('\n')};}
   finally{console.log=log;console.error=error;}
  };
  const result=await invoke([]);assert.equal(result.code,0,result.text);assert.match(result.text,oneWay?/per person · one-way/:/per person · round-trip/);assert.match(result.text,/First Flexible/);assert.doesNotMatch(result.text,/First Standard|SYNTHETIC/);if(oneWay)assert.doesNotMatch(result.text,/round-trip|Return choices|compatible return/);
  assert.equal(searches,1);assert.deepEqual(details,[0]);assert.ok(fares.length>0);assert.ok(fares.every(i=>i===0));assert.equal(selections,0);assert.equal(unexpected,0);
  const cached=await invoke(['--limit','1']);assert.equal(cached.code,0,cached.text);assert.match(cached.text,/Cached snapshot/);assert.equal(searches,1);
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id))),active);
  connecting=true;details.length=0;fares.length=0;const empty=await invoke(['--refresh']);assert.equal(empty.code,0,empty.text);assert.match(empty.text,/No .*match/i);assert.deepEqual(details,[]);assert.deepEqual(fares,[]);assert.equal(selections,0);
  t.diagnostic(result.text);t.diagnostic('One-way prices, cache hit, early filtering, zero selections and original active tab verified.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});


function flexiblePage(oneWay:boolean){return (oneWay?unitedOneWayPage():unitedFixturePage()).replaceAll('aria-describedby="MIN-BUSINESS-OR-FIRST"','aria-describedby="MIN-BUSINESS-OR-FIRST-UNRESTRICTED"').replace('"MIN-BUSINESS-OR-FIRST":["MIN-BUSINESS-OR-FIRST","MIN-BUSINESS-OR-FIRST-UNRESTRICTED"]','"MIN-BUSINESS-OR-FIRST":["MIN-BUSINESS-OR-FIRST-UNRESTRICTED"]');}

test('United exact summary alias refuses duplicate/unknown codes and raw-code flips; ordinary partial First drawer cannot pass',{skip:!enabled,timeout:45000},async()=>{
 const code=(await transform(fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage'),{loader:'ts',minify:true,target:'chrome120'})).code;
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:flexiblePage(true)}));
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
  const call=(action:string,extra:Record<string,unknown>={})=>page.evaluate(({code,action,input})=>new Function(code+';return unitedSearchPage')()(action,input),{code,action,input:{query,phase:'outbound',...extra}});
  const load=()=>page.goto('https://www.united.com/en/us/fsr/choose-flights?f=SEA&t=SFO&d=2026-11-09&tt=1&tqp=R&px=1,0,0,0,0,0,0,0');
  const cell=()=>page.locator('[role="gridcell"][aria-describedby="MIN-BUSINESS-OR-FIRST-UNRESTRICTED"]').first();
  await load();const first=(await call('state')).rows[0];assert.ok(first.cabins.includes('MIN-BUSINESS-OR-FIRST'));
  await cell().evaluate(e=>e.setAttribute('aria-describedby','MIN-BUSINESS-OR-FIRST'));const changed=(await call('state')).rows[0];assert.notEqual(changed.key,first.key);assert.equal((await call('open-fares',{key:first.key,cabin:'MIN-BUSINESS-OR-FIRST'})).reason,'query-mismatch');
  await call('open-fares',{key:changed.key,cabin:'MIN-BUSINESS-OR-FIRST'});await page.locator('[role="group"][aria-labelledby="fare-option-label-MIN-BUSINESS-OR-FIRST-UNRESTRICTED"]').waitFor();assert.equal((await call('read-fares',{key:changed.key,cabin:'MIN-BUSINESS-OR-FIRST'})).state,'waiting');
  await load();await cell().evaluate(e=>{const duplicate=e.cloneNode(true) as Element;duplicate.setAttribute('aria-describedby','MIN-BUSINESS-OR-FIRST');e.after(duplicate);});assert.equal((await call('state')).reason,'unsupported-products');
  await load();await cell().evaluate(e=>e.setAttribute('aria-describedby','MIN-BUSINESS-OR-FIRST-UNRESTRICTED-UNKNOWN'));assert.equal((await call('state')).reason,'unsupported-products');
 }finally{await browser.close();}
});
