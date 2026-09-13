import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {chromium} from 'playwright-core';import {transform} from 'esbuild';
import {unitedFixturePage} from './united-search-fixture.js';import {unitedSearchUrl,validUnitedPageResult} from '../src/united-search-protocol.js';
test('United reads observed Economy and Premium Plus variants and excludes only proven unavailable cells',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const source=fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage');const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:unitedFixturePage('fare-variants')}));
  const load=()=>page.goto(unitedSearchUrl(query));
  const call=(action:string,key?:string,cabin?:string)=>page.evaluate(({fn,action,input})=>(0,eval)(fn+';unitedSearchPage')(action,input),{fn:code,action,input:{query,phase:'outbound',...(key?{key}:{}),...(cabin?{cabin}:{})}});
  await load();const rows=await call('state');assert.ok(validUnitedPageResult(rows));assert.equal(rows.state,'rows');
  assert.equal(rows.rows[0]!.cabins.includes('ECO-PREMIUM'),false);assert.equal(rows.rows[2]!.cabins.includes('ECONOMY-MERCH-EPLUS'),false);
  assert.equal(rows.rows[1]!.cabins.length,4);assert.equal(rows.rows[1]!.cabins.includes('ECO-BASIC'),true);
  const economy=await call('capture-fares',rows.rows[1]!.key,'ECO-BASIC');assert.deepEqual(economy.fares.map((f:any)=>f.product),['Economy Standard','Economy Flexible']);
  const premium=await call('capture-fares',rows.rows[1]!.key,'ECO-PREMIUM');assert.deepEqual(premium.fares.map((f:any)=>f.product),['Premium Plus Standard','Premium Plus Flexible']);assert.ok(validUnitedPageResult(premium));assert.equal(premium.state,'fares');assert.ok(premium.fares.every((f:any)=>f.amount>0));
  for(const mode of ['unknown','marker-button-conflict','missing-marker','duplicate-marker','wrong-marker','selectable-premium-basic','duplicate-economy']){
   await load();await page.evaluate(mode=>{
    const unavailable=document.querySelector('[aria-describedby="ECO-PREMIUM-BASIC"]')!,marker=unavailable.querySelector('[class*="notAvailable--"]')!;
    if(mode==='unknown')unavailable.setAttribute('aria-describedby','UNOBSERVED');
    if(mode==='marker-button-conflict'||mode==='selectable-premium-basic'){unavailable.insertAdjacentHTML('beforeend','<button aria-labelledby="priceCardContent-synthetic">$1</button>');if(mode==='selectable-premium-basic')marker.remove();}
    if(mode==='missing-marker')marker.remove();if(mode==='duplicate-marker')marker.after(marker.cloneNode(true));if(mode==='wrong-marker')marker.textContent='Loading';
    if(mode==='duplicate-economy'){const row=document.querySelectorAll('[data-index]')[1]!,cell=row.querySelector('[aria-describedby="ECONOMY"]')!,copy=cell.cloneNode(true) as Element;copy.setAttribute('aria-describedby','ECO-BASIC');cell.after(copy);}
   },mode);
   assert.deepEqual(await call('state'),{state:'error',reason:'unsupported-products'},mode);
  }
 }finally{await browser.close();}
});
