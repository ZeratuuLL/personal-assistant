import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {chromium} from 'playwright-core';import {transform} from 'esbuild';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';import {validDeltaDomPageResult} from '../src/delta-dom-search-protocol.js';
const proof=(count:number)=>{
 const rows:unknown[][]=[['17:54','2026-11-09','20:17',143,0,['DL3991']],['23:15','2026-11-10','09:00',585,1,['DL810','DL5216']],['21:20','2026-11-09','23:31',131,0,['DL2635']]];
 while(rows.length<count)rows.push(['08:00','2026-11-09','10:23',143,0,['DL'+(4000+rows.length)]]);
 return rows.map(row=>JSON.stringify(['SEA','SFO','2026-11-09',...row])).sort();
};
test('response USD permits only guarded pagination until the complete list matches',{skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage'),{code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});try{
 const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};let count=38;
 await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:deltaDomFixturePage(count===50?'pagination-50':'pagination')}));
 const call=async(action:string,extra:Record<string,unknown>={})=>{const r=await page.evaluate(({fn,action,input,catalog})=>(0,eval)(fn+';deltaDomSearchPage')(action,input,catalog),{catalog:deltaDomNativeCatalog,fn:code,action,input:{query,phase:'outbound',currencyRows:proof(count),...extra}});assert.ok(validDeltaDomPageResult(r),JSON.stringify(r));return r;};
 const load=async()=>{await page.goto('https://www.delta.com/flightsearch/search-results');await page.waitForSelector('[role="tab"]');await call('open-filter');await page.evaluate(()=>document.querySelector('[data-testid="shopping-price-in-tabs"]')!.remove());};
 for(count of [38,50]){await load();assert.equal((await call('state')).state,'waiting');assert.deepEqual(await call('show-more-results',{expectedRows:20}),{state:'acted'});if(count===50){assert.equal((await call('state')).state,'waiting');assert.deepEqual(await call('show-more-results',{expectedRows:40}),{state:'acted'});}const full=await call('state');assert.equal(full.state,'rows');assert.equal(full.rows!.length,count);assert.equal(await page.evaluate(()=>document.body.dataset.moreClicks),count===38?'1':'2');}
 count=38;
 for(const guard of ['no-proof','wrong-count','duplicate-proof','unknown-loaded','duplicate-loaded','stale-summary','stale-count','query','explicit-miles']){
 await load();let currencyRows:unknown=proof(count);
 if(guard==='no-proof')currencyRows=undefined;if(guard==='wrong-count')currencyRows=(currencyRows as string[]).slice(1);if(guard==='duplicate-proof'){const p=currencyRows as string[];p[0]=p[1]!;}
 await page.evaluate(guard=>{
 if(guard==='unknown-loaded')document.querySelector('#flight-results-grid-0 [data-analytics-id="flight-card-number-link"]')!.textContent='DL9999';
 if(guard==='duplicate-loaded'){const copy=document.querySelector('#flight-results-grid-0')!.outerHTML.replaceAll('flight-results-grid-0','flight-results-grid-3').replaceAll('grid-row-0-','grid-row-3-');document.querySelector('#flight-results-grid-3')!.outerHTML=copy;}
 if(guard==='stale-summary')document.querySelector('#flight-results-grid-0 .flight-line__times-origin')!.textContent='5:55 pm';
 if(guard==='query')document.querySelector('[aria-label^="Edit passenger count"]')!.remove();
 if(guard==='explicit-miles')document.body.insertAdjacentHTML('beforeend','<div data-testid="shopping-price-in-tabs"><button role="tab" aria-selected="true">Miles</button></div>');
 },guard);
 const result=await call('show-more-results',{expectedRows:guard==='stale-count'?19:20,currencyRows});assert.notEqual(result.state,'acted',guard);assert.equal(await page.evaluate(()=>document.body.dataset.moreClicks??'0'),'0',guard);
 }
 await load();assert.equal((await call('open-fares',{key:'unaccepted-partial',cabin:'BMAIN'})).state,'waiting','Partial state cannot open a fare panel');
 assert.deepEqual(await call('show-more-results',{expectedRows:20}),{state:'acted'});
 await page.evaluate(()=>document.querySelector('#flight-results-grid-37 [data-analytics-id="flight-card-number-link"]')!.textContent='DL9999');
 const changed=await call('state');assert.equal(changed.state,'error');assert.equal(changed.reason,'fare-currency-response-mismatch');
 }finally{await browser.close();}
});
