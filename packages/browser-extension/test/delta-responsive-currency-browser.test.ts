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
import {searchForm} from './delta-search-fixture.js';
import {deltaDomFixturePage,deltaDomResponse} from './delta-dom-search-fixture.js';
import {unitedFixturePage} from './united-search-fixture.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';
for(const oneWay of [true,false])test(`Delta responsive USD proof supports 38 DOM rows with 20 response rows, ${oneWay?'one way':'round trip'}`,{skip:!enabled,timeout:90000},async t=>{
 const source='delta' as 'delta'|'united';
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'one-way-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create(source,'fixture');
  const account=source==='delta'?'SYNTHETIC_ACCOUNT':'SYNTHETICACCOUNT';establishExtensionBinding(store.require(source,'fixture'),source,'fixture',connection.extensionId,account,{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let searches=0,selections=0,unexpected=0;const loads:number[]=[];await context.exposeBinding('recordMoreResults',(_s,n:number)=>loads.push(n));const details:number[]=[],fares:number[]=[];
  await context.exposeBinding('recordDetailsOpen',(_s,_back,index:number)=>details.push(index));await context.exposeBinding('recordDetailOpen',(_s,_back,index:number)=>details.push(index));
  await context.exposeBinding('recordFareOpen',(_s,_back,index:number)=>fares.push(index));await context.exposeBinding('recordSelection',()=>selections++);
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.href==='https://offer-api-prd.delta.com/prd/rm-offer-gql'){const data=deltaDomResponse(false,true);data.data.gqlSearchOffers.gqlOffersSets=data.data.gqlSearchOffers.gqlOffersSets.slice(0,20);data.data.gqlSearchOffers.offerDataList.responseProperties.pageResultCnt=20;data.data.gqlSearchOffers.offerDataList.responseProperties.tripTypeText=oneWay?'ONE_WAY':'ROUND_TRIP';await route.fulfill({json:data});return;}
   if(u.origin!=='https://www.'+source+'.com'){unexpected++;await route.abort();return;}
   if(source==='delta'){
    if(u.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<button>Sign out</button>'});return;}
    if(u.pathname==='/login/login/getDashBrdData'){await route.fulfill({json:{loggedIn:true,smNumber:account}});return;}
    if(u.pathname==='/flightsearch/book-a-flight'){
     assert.equal(u.searchParams.get('tripType'),oneWay?'ONE_WAY':'ROUND_TRIP');assert.equal(u.searchParams.has('returnDate'),!oneWay);
     await route.fulfill({contentType:'text/html',body:(oneWay?deltaOneWayForm:searchForm)+'<script>document.querySelector("#findFilghtsCta").onclick=()=>location.href="/flightsearch/search-results";</script>'});return;
    }
    if(u.pathname==='/flightsearch/search-results'){searches++;await route.fulfill({contentType:'text/html',body:responsivePage(oneWay)});return;}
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
   try{return {code:await main(['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-09',...(!oneWay?['--return','2026-11-11']:[]),'--stops','=0','--cabin','=Main','--outbound-departure',source==='delta'?'17:53-17:55':'17:22-17:24',...extra],service),text:lines.join('\n')};}
   finally{console.log=log;console.error=error;}
  };
  const result=await invoke([]);assert.equal(result.code,0,result.text);assert.match(result.text,oneWay?/per person · one-way/:/per person · round-trip/);assert.doesNotMatch(result.text,/SYNTHETIC/);if(oneWay)assert.doesNotMatch(result.text,/round-trip|Return choices|compatible return/);
  assert.equal(searches,1);assert.deepEqual(details,[]);assert.deepEqual(loads,[20]);assert.ok(fares.length>0);assert.ok(fares.every(i=>i===0));assert.equal(selections,0);assert.equal(unexpected,0);
  const cached=await invoke(['--limit','1']);assert.equal(cached.code,0,cached.text);assert.match(cached.text,/Cached snapshot/);assert.equal(searches,1);
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id))),active);
  t.diagnostic(result.text);t.diagnostic('38-row grid completed from a 20-row USD proof; only matching row fares expanded, no purchase, original active tab preserved.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});


const hiddenTabs='<div hidden data-testid="shopping-price-in-tabs"><div role="tablist"><button role="tab" aria-selected="true">$USD</button><button role="tab" aria-selected="false">Miles</button><button role="tab" aria-selected="false">Miles + Cash</button></div></div>';
function responsivePage(oneWay:boolean){return (oneWay?deltaOneWayPage('pagination-response-usd'):deltaDomFixturePage('pagination-response-usd')).replace("if((mode==='response-usd'||mode==='pagination-response-usd'))throw Error('Response-backed search must not open the unavailable details dialog');",'').replace('</body>',hiddenTabs+'</body>');}

test('Delta responsive controls require consensus, matching proof and complete hidden tab family; diagnostics cover both widgets',{skip:!enabled,timeout:60000},async()=>{
 const code=(await transform(fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage'),{loader:'ts',minify:true,target:'chrome120'})).code;
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:responsivePage(true)}));
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
  const call=(action:string,extra:Record<string,unknown>={})=>page.evaluate(({code,action,input,catalog})=>new Function(code+';return deltaDomSearchPage')()(action,input,catalog),{catalog:deltaDomNativeCatalog,code,action,input:{query,phase:'outbound',...extra}});
  const load=()=>page.goto('https://www.delta.com/flightsearch/search-results');
  const proof=['independently-validated-proof-from-flow'];
  await load();assert.equal((await call('open-filter')).reason,'fare-currency-widget-hidden');assert.equal((await call('open-filter',{currencyRows:proof})).state,'acted');
  // Response proof on this path is currency-only. Row/query validation remains.
  assert.equal((await call('show-more-results',{currencyRows:proof,expectedRows:20})).state,'acted');assert.equal((await call('state',{currencyRows:proof})).rows.length,38);
  for(const variant of ['conflict','missing-selection','duplicate-selection','unknown-label','malformed-aria','extra-widget'] as const){
   await load();await page.evaluate(variant=>{
    const widgets=[...document.querySelectorAll('[data-testid="shopping-price-in-tabs"]')],hidden=widgets[1]!,tabs=[...hidden.querySelectorAll('[role="tab"]')];
    if(variant==='conflict')widgets[0]!.insertAdjacentHTML('beforeend','<button role="tab" aria-selected="true">Miles</button>');
    if(variant==='missing-selection')tabs[0]!.setAttribute('aria-selected','false');
    if(variant==='duplicate-selection')tabs[1]!.setAttribute('aria-selected','true');
    if(variant==='unknown-label')tabs[2]!.textContent='Different mode';
    if(variant==='malformed-aria')tabs[2]!.setAttribute('aria-selected','maybe');
    if(variant==='extra-widget')hidden.after(hidden.cloneNode(true));
   },variant);
   const result=await call('open-filter',{currencyRows:proof});assert.equal(result.state,'error',variant);assert.notEqual(result.reason,'fare-currency-widget-hidden',variant);
   if(variant==='conflict'){
    assert.equal(result.currency.truncated,false);assert.ok(result.currency.nodes.length<=32);assert.equal(result.currency.nodes.filter((n:any)=>n.parent===-1).length,2);assert.ok(result.currency.nodes.some((n:any)=>n.role==='tab'&&n.text==='usd'&&n.selected==='true'&&!n.visible));assert.ok(result.currency.nodes.some((n:any)=>n.role==='tab'&&n.text==='miles'&&n.selected==='true'&&n.visible));
    for(const [i,n] of result.currency.nodes.entries())assert.ok(n.parent>=-1&&n.parent<i);
   }
  }
  await load();await page.locator('[hidden][data-testid="shopping-price-in-tabs"]').evaluate(e=>e.remove());
  await call('open-filter',{currencyRows:proof});assert.equal((await call('show-more-results',{currencyRows:proof,expectedRows:20})).reason,'fare-currency-response-mismatch');
 }finally{await browser.close();}
});
