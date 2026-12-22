import {transform} from 'esbuild';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {unitedFixturePage} from './united-search-fixture.js';

test('United page guards reject wrong passenger vectors, currency mode and locale before reading fares',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:20000},async()=>{
 const source=fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const {unitedSearchUrl}=await import('../src/united-search-protocol.js');
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:unitedFixturePage()}));
  await page.goto(unitedSearchUrl(query));
  // Compile the serialized production function without tsx's external helpers.
  const read=()=>page.evaluate(({fn,input})=>{const parse=(0,eval)(fn+';unitedSearchPage');return parse('state',input);},{fn:code,input:{query,phase:'outbound'}});
  assert.equal((await read()).state,'rows');
  await page.evaluate(()=>{const u=new URL(location.href);u.searchParams.set('px','2,0,0,0,0,0,0,0');history.replaceState(null,'',u);});assert.deepEqual(await read(),{state:'error',reason:'query-mismatch'});
  await page.goto(unitedSearchUrl(query));await page.evaluate(()=>document.querySelector('select')!.innerHTML='<option value="miles">Miles</option>');assert.deepEqual(await read(),{state:'error',reason:'query-mismatch'});
  await page.goto(unitedSearchUrl(query));await page.evaluate(()=>document.querySelector('button[aria-label]')!.setAttribute('aria-label','Currently in English Canada $ enter to change'));assert.deepEqual(await read(),{state:'error',reason:'page-unrecognized'});
  for(const reason of ['results-count-partial','results-limit','results-duplicate-rows']) {
   await page.goto(unitedSearchUrl(query));await page.evaluate(reason=>{
    const counter=[...document.querySelectorAll('div,span,p')].find(n=>n.children.length===0&&/^Displaying \d+ of \d+$/.test(n.textContent??''))!;
    if(reason==='results-count-partial'){counter.textContent='Displaying 3 of 4';counter.insertAdjacentHTML('afterend','<button>Show more flights</button><button>PRIVATE_SENTINEL</button>');return;}
    if(reason==='results-limit'){counter.textContent='Displaying 251 of 251';return;}
    const row=document.querySelector('[role="row"][class*="Flight-styles__flightContainer--"]')!;
    row.after(row.cloneNode(true));counter.textContent='Displaying 4 of 4';
   },reason);
   assert.deepEqual(await read(),{state:'error',reason,...(reason==='results-count-partial'?{list:{displayed:3,total:4,visibleRows:3,truncated:false,controls:[{label:'show-more',enabled:true,counterDepth:1}]}}:{})});
  }
  for(const condition of ['results-loading','results-count-missing','results-count-multiple','results-rows-incomplete']){
   await page.goto(unitedSearchUrl(query));await page.evaluate(condition=>{
    if(condition==='results-loading'){document.body.insertAdjacentHTML('afterbegin','<p>Loading results...</p>');return;}
    if(condition==='results-rows-incomplete'){document.querySelector('[role="row"][class*="Flight-styles__flightContainer--"]')!.remove();return;}
    const counter=[...document.querySelectorAll('div,span,p')].find(n=>n.children.length===0&&/^Displaying \d+ of \d+$/.test(n.textContent??''))!;
    if(condition==='results-count-missing')counter.remove();else counter.after(counter.cloneNode(true));
   },condition);
   assert.deepEqual(await read(),{state:'waiting',pending:condition});
  }
 }finally{await browser.close();}
});
