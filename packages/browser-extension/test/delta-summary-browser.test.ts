import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {chromium} from 'playwright-core';import {transform} from 'esbuild';
import {deltaDomNativeCatalog,validDeltaDomPageResult,type DeltaDomPageAction,type DeltaDomPageInput,type DeltaDomPageResult} from '../src/delta-dom-search-protocol.js';
import {deltaSummaryFixturePage} from './delta-summary-fixture.js';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
const query={origin:'SEA',destination:'HNL',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
test('compiled summary passes isolate unknown HNL cabins while guarding both key domains and every later action',{skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:120000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage'),{code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});try{
  const page=await browser.newPage();let back=false;
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:deltaSummaryFixturePage(back)}));
  const call=async(action:DeltaDomPageAction,extra:Partial<DeltaDomPageInput>={}):Promise<DeltaDomPageResult>=>{const result=await page.evaluate(({code,action,input,catalog})=>(0,eval)(code+';deltaDomSearchPage')(action,input,catalog),{code,action,input:{query,phase:'outbound' as const,...extra},catalog:deltaDomNativeCatalog});assert.ok(validDeltaDomPageResult(result),JSON.stringify(result));return result;};
  const load=async()=>{await page.goto('https://www.delta.com/flightsearch/search-results'+(back?'/return':''));await page.waitForSelector('[role="tab"]');await call('open-filter');};
  await load();assert.deepEqual(await call('state'),{state:'error',reason:'fare-brand-name'});
  const summary=await call('state',{summaryOnly:true});if(summary.state!=='rows')throw Error(JSON.stringify(summary));assert.equal(summary.rows.length,8);assert.ok(summary.rows.every(r=>r.cabins.length===0&&!r.mixedCabins));
  const guard={expectedSummaryKeys:summary.rows.map(r=>r.key),cabinSummaryKeys:summary.rows.slice(0,2).map(r=>r.key)};
  const parsed=await call('state',guard);if(parsed.state!=='rows')throw Error(JSON.stringify(parsed));
  assert.ok(parsed.rows.slice(0,2).every(r=>r.cabins.includes('CD1')&&r.cabins.includes('CFIRST')));assert.ok(parsed.rows.slice(2).every(r=>r.cabins.length===0));
  for(const [i,row] of parsed.rows.entries()){const {key,...fields}=row;assert.equal(key,JSON.stringify(fields));assert.equal(key===summary.rows[i]!.key,i>=2,'Summary/full keys differ only when cabins were parsed');}
  const empty=await call('state',{...guard,cabinSummaryKeys:[]});assert.equal(empty.state,'rows');if(empty.state==='rows')assert.ok(empty.rows.every(r=>r.cabins.length===0));
  assert.deepEqual(await call('open-details',{...guard,key:summary.rows[6]!.key}),{state:'error',reason:'selection-unavailable'});
  for(const malformed of [
   {expectedSummaryKeys:guard.expectedSummaryKeys},{cabinSummaryKeys:guard.cabinSummaryKeys},
   {...guard,expectedSummaryKeys:[...guard.expectedSummaryKeys,guard.expectedSummaryKeys[0]!]},
   {...guard,cabinSummaryKeys:[guard.cabinSummaryKeys[0]!,guard.cabinSummaryKeys[0]!]},{...guard,cabinSummaryKeys:['unknown']},
   {...guard,cabinSummaryKeys:['']},{...guard,cabinSummaryKeys:null},{...guard,cabinSummaryKeys:{}},{...guard,expectedSummaryKeys:[...guard.expectedSummaryKeys].reverse()},
  ])assert.deepEqual(await call('open-details',{...malformed,key:parsed.rows[0]!.key} as Partial<DeltaDomPageInput>),{state:'error',reason:'results-changed'});
  for(const action of ['open-filter','close-filter','open-details','read-details','close-details','open-fares','read-fares','select'] as const)assert.deepEqual(await call(action,{summaryOnly:true}),{state:'error',reason:'selection-unavailable'});
  // Required labels remain strict, including the marked family and mixed comma order.
  const mixed=await call('state',{...guard,cabinSummaryKeys:[summary.rows[2]!.key]});if(mixed.state!=='rows')throw Error(JSON.stringify(mixed));assert.deepEqual(mixed.rows[2]!.mixedCabins,{CD1:['First','One']});
  for(const label of ['Delta One®®','Delta One™','Delta One ®','Delta One®,','Delta One Classic']){await page.locator('#grid-row-2-fare-cell-desktop-CD1 .brand-name').last().evaluate((e,label)=>e.textContent=label,label);assert.deepEqual(await call('state',{...guard,cabinSummaryKeys:[summary.rows[2]!.key]}),{state:'error',reason:'fare-brand-name'});}
  await page.locator('#grid-row-2-fare-cell-desktop-CD1').evaluate(e=>e.innerHTML='<a class="brand-name">Delta One®,</a><a class="brand-name">Delta First</a>');assert.equal((await call('state',{...guard,cabinSummaryKeys:[summary.rows[2]!.key]})).state,'rows');
  for(const allowed of [[summary.rows[6]!.key],guard.expectedSummaryKeys])assert.deepEqual(await call('state',{...guard,cabinSummaryKeys:allowed}),{state:'error',reason:'fare-brand-name'});
  // Excluded fare drift is immaterial; the entire flight summary is still guarded.
  await page.locator('#grid-row-6-fare-cell-desktop-CMAIN').evaluate(e=>e.id='grid-row-6-fare-cell-desktop-UNKNOWN');assert.deepEqual(await call('state',guard),parsed);
  const unknown=await call('state',{...guard,cabinSummaryKeys:[summary.rows[6]!.key]});assert.equal(unknown.state,'error');if(unknown.state==='error')assert.equal(unknown.reason,'unsupported-products');
  await page.locator('#flight-results-grid-6 [data-analytics-id="flight-card-number-link"]').first().evaluate(e=>e.textContent='DL9999');
  await page.evaluate(()=>{document.body.dataset.clicks='0';document.addEventListener('click',()=>document.body.dataset.clicks=String(Number(document.body.dataset.clicks)+1));});
  for(const action of ['state','open-filter','close-filter','open-details','read-details','close-details','open-fares','read-fares','select','show-more-results'] as const)assert.deepEqual(await call(action,{...guard,key:parsed.rows[0]!.key,cabin:'BMAIN',product:'Main Classic'}),{state:'error',reason:'results-changed'},action);
  assert.equal(await page.locator('body').getAttribute('data-clicks'),'0');
  // A retained cabin change keeps summary identity but invalidates the full key.
  await load();await page.locator('#grid-row-0-fare-cell-desktop-BDCP').evaluate(e=>e.id='grid-row-0-fare-cell-desktop-CDCP');
  assert.deepEqual(await call('state',{summaryOnly:true}),summary);const changed=await call('state',guard);if(changed.state!=='rows')throw Error(JSON.stringify(changed));assert.notEqual(changed.rows[0]!.key,parsed.rows[0]!.key);assert.notDeepEqual(changed,parsed);
  assert.deepEqual(await call('select',{...guard,key:parsed.rows[0]!.key,cabin:'BMAIN',product:'Main Classic'}),{state:'error',reason:'selection-unavailable'});
  for(const change of ['reorder','remove','time','duration','count'] as const){await load();await page.evaluate(change=>{const rows=[...document.querySelectorAll('[id^="flight-results-grid-"]')];if(change==='reorder')rows[1]!.after(rows[0]!);if(change==='remove')rows[7]!.remove();if(change==='time')rows[7]!.querySelector('.flight-line__times-origin')!.textContent='11:16 pm';if(change==='duration')rows[7]!.querySelectorAll('[data-testid="flight-card-header-duration"]')[1]!.textContent='9h 46m';if(change==='count')document.querySelector('.results-label')!.textContent='9 Flight Results';},change);const result=await call('select',{...guard,key:parsed.rows[0]!.key,cabin:'BMAIN',product:'Main Classic'});assert.equal(result.state,'error',change);}
  await load();await page.locator('[role="tab"]').evaluate(e=>e.textContent='Miles');const miles=await call('state',{summaryOnly:true});assert.equal(miles.state,'error');if(miles.state==='error')assert.equal(miles.reason,'fare-currency-miles');
  await load();await page.locator('[aria-label="Edit passenger count: 1 Passenger"]').evaluate(e=>e.setAttribute('aria-label','Edit passenger count: 2 Passengers'));const wrong=await call('state',{summaryOnly:true});assert.equal(wrong.state,'error');if(wrong.state==='error')assert.equal(wrong.reason,'query-mismatch');
  // Navigation evidence may cover a subset, but it cannot claim a retained
  // fare via a summary key or an unrelated response row.
  await load();await page.locator('[data-testid="shopping-price-in-tabs"]').evaluate(e=>e.remove());
  const identities=summary.rows.map(r=>JSON.stringify([r.origin,r.destination,query.depart,r.departureTime,r.arrivalDate,r.arrivalTime,r.stops,r.flightNumbers]));
  const currencyRows=summary.rows.map(r=>JSON.stringify([r.origin,r.destination,query.depart,r.departureTime,r.arrivalDate,r.arrivalTime,r.durationMinutes,r.stops,r.flightNumbers]));
  const response={currencyKeys:[identities[1]!],currencyRows:[currencyRows[1]!]};
  assert.deepEqual(await call('state',{summaryOnly:true,...response}),summary);
  const proofRefused=await call('state',{...guard,...response,retainedKeys:[parsed.rows[0]!.key]});assert.equal(proofRefused.state,'error');if(proofRefused.state==='error')assert.equal(proofRefused.reason,'fare-currency-response-mismatch');
  assert.deepEqual(await call('state',{...guard,currencyKeys:[identities[0]!,identities[1]!],currencyRows:currencyRows.slice(0,2),retainedKeys:parsed.rows.slice(0,2).map(r=>r.key)}),parsed);
  const navigationRefused=await call('state',{summaryOnly:true,currencyKeys:['unrelated'],currencyRows:[currencyRows[0]!]});assert.equal(navigationRefused.state,'error');if(navigationRefused.state==='error')assert.equal(navigationRefused.reason,'fare-currency-response-mismatch');
  // Return receives a distinct summary set; outbound proof cannot cross phases.
  back=true;await page.goto('https://www.delta.com/flightsearch/search-results/return');await page.waitForSelector('[role="tab"]');const returning={phase:'return' as const,selected:parsed.rows[0]!,query:{...query,outboundFlight:'DL351',outboundFare:'Main Classic' as const}};await call('open-filter',returning);
  const returned=await call('state',{...returning,summaryOnly:true});if(returned.state!=='rows')throw Error(JSON.stringify(returned));assert.equal(returned.rows.length,2);
  assert.deepEqual(await call('state',{...returning,...guard}),{state:'error',reason:'results-changed'});
  const returnGuard={expectedSummaryKeys:returned.rows.map(r=>r.key),cabinSummaryKeys:[returned.rows[0]!.key]};const fares=await call('state',{...returning,...returnGuard});assert.equal(fares.state,'rows');if(fares.state==='rows')assert.deepEqual(fares.rows[1]!.cabins,[]);
 }finally{await browser.close();}
});
test('summary-only guarded pagination never parses excluded partial cabins',{skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage'),{code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:deltaDomFixturePage('pagination')}));await page.goto('https://www.delta.com/flightsearch/search-results');await page.waitForSelector('[role="tab"]');
  const call=async(action:DeltaDomPageAction,input:Partial<DeltaDomPageInput>={})=>page.evaluate(({code,action,input,catalog})=>(0,eval)(code+';deltaDomSearchPage')(action,input,catalog),{code,action,input:{query:{...query,destination:'SFO'},phase:'outbound' as const,...input},catalog:deltaDomNativeCatalog});
  await call('open-filter');await page.locator('.brand-name').evaluateAll(elements=>elements.forEach(e=>e.textContent='Unknown Partner'));
  const partial=await call('state',{summaryOnly:true});assert.equal(partial.state,'waiting');assert.equal(partial.reason,'row-count-mismatch');
  assert.deepEqual(await call('show-more-results',{summaryOnly:true,expectedRows:20}),{state:'acted'});const complete=await call('state',{summaryOnly:true});assert.equal(complete.state,'rows');assert.equal(complete.rows.length,38);assert.equal(await page.locator('body').getAttribute('data-more-clicks'),'1');
 }finally{await browser.close();}
});
