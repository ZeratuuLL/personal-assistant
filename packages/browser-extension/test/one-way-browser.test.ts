import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {deltaOneWayPage,unitedOneWayPage} from './one-way-fixture.js';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
import {unitedFixturePage} from './united-search-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';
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
