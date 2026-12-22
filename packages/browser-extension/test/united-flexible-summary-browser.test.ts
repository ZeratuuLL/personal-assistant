import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {unitedOneWayPage} from './one-way-fixture.js';
import {unitedFixturePage} from './united-search-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';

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
