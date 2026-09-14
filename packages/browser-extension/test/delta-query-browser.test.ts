import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {chromium} from 'playwright-core';import {transform} from 'esbuild';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';import {validDeltaDomPageResult} from '../src/delta-dom-search-protocol.js';
test('Delta query refusals identify header, route and detail checks without page values',{skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage'),{code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});try{
 const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
 await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:deltaDomFixturePage('normal',false,'Main Basic')}));
 const call=(action:string,extra:Record<string,unknown>={})=>page.evaluate(({fn,action,input,catalog})=>(0,eval)(fn+';deltaDomSearchPage')(action,input,catalog),{catalog:deltaDomNativeCatalog,fn:code,action,input:{query,phase:'outbound',...extra}});
 const load=async()=>{await page.goto('https://www.delta.com/flightsearch/search-results');await page.waitForSelector('#flight-results-grid-2');await page.waitForSelector('[data-testid="shopping-price-in-tabs"] [role="tab"]');};
 const expect=async(check:string,action='state',extra:Record<string,unknown>={})=>{const r=await call(action,extra);assert.ok(validDeltaDomPageResult(r));assert.deepEqual(r,{state:'error',reason:'query-mismatch',query:{phase:'outbound',action,check}});assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);};
 for(const [check,selector]of [['search-route-control','[aria-label^="Edit flight destination"]'],['trip-control','[aria-label^="Edit trip type"]'],['passenger-control','[aria-label^="Edit passenger count"]'],['travel-dates','[aria-label^="Edit travel dates"]'],['phase-label','[data-testid="flight-context-info-label"]'],['phase-date','[data-testid="flight-context-info-date"]'],['route-codes','[data-testid="flight-context-info-airport-codes"]']]){
 await load();await page.evaluate(selector=>document.querySelector(selector!)!.remove(),selector);await expect(check!);
 }
 await load();await page.evaluate(()=>history.replaceState(null,'','/different'));await expect('path');
 await load();await call('open-filter');await page.evaluate(()=>document.querySelector('#flight-results-grid-0 [role="group"]')!.setAttribute('aria-label','PRIVATE'));await expect('row-route');
 await load();await call('open-filter');const rows=await call('state');const key=rows.rows[0].key;await call('open-details',{key});await page.waitForSelector('dialog .segment-sequence-text');await page.evaluate(()=>document.querySelector('dialog .segment-sequence-text')!.textContent='PRIVATE');await expect('details-flight','read-details',{key});
 }finally{await browser.close();}
});
