import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {chromium} from 'playwright-core';import {transform} from 'esbuild';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';import {validDeltaDomPageResult} from '../src/delta-dom-search-protocol.js';
test('Delta mismatch distinguishes missing, renamed and extra grids without accepting a partial list',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage');const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:deltaDomFixturePage('normal',false,'Main Basic')}));
  const call=(action:string)=>page.evaluate(({fn,action,input,catalog})=>(0,eval)(fn+';deltaDomSearchPage')(action,input,catalog),{catalog:deltaDomNativeCatalog,fn:code,action,input:{query,phase:'outbound'}});
  for(const mode of ['missing','renamed','extra']){
   await page.goto('https://www.delta.com/flightsearch/search-results');await page.waitForSelector('#flight-results-grid-2');await page.waitForSelector('[data-testid="shopping-price-in-tabs"] [role="tab"]');await call('open-filter');
   await page.evaluate(mode=>{
    const rows=Array.from(document.querySelectorAll('[id^="flight-results-grid-"]'));
    if(mode==='missing'){rows[2]!.remove();document.body.insertAdjacentHTML('beforeend','<button>Show more flights</button><button>PRIVATE_SENTINEL</button>');}
    if(mode==='renamed')rows.forEach((e,i)=>e.id='renamed-'+i);
    if(mode==='extra')document.body.insertAdjacentHTML('beforeend','<div id="flight-results-grid-banner">Public banner</div>');
   },mode);
   const r=await call('state');assert.ok(validDeltaDomPageResult(r));assert.equal(r.state,'waiting');if(r.state!=='waiting')throw Error();assert.equal(r.reason,'row-count-mismatch');assert.ok(r.list);assert.equal(r.list.total,3);
   assert.equal(r.list.allGrids,mode==='missing'?2:3);assert.equal(r.list.visibleGrids,mode==='missing'?2:mode==='renamed'?0:4);assert.equal(r.list.otherGrids,mode==='extra'?1:0);assert.equal(r.list.indexedGrids,mode==='missing'?2:mode==='renamed'?0:3);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|banner|renamed/);
   assert.deepEqual(r.list.controls,mode==='missing'?[{label:'show-more',enabled:true}]:[]);
  }
 }finally{await browser.close();}
});
