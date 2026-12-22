import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {deltaOneWayPage} from './one-way-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';

test('Delta currency coverage permits navigation but refuses uncovered retained fares and final rows',{skip:!enabled,timeout:45000},async()=>{
 const code=(await transform(fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage'),{loader:'ts',minify:true,target:'chrome120'})).code;
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:deltaOneWayPage('pagination')}));await page.goto('https://www.delta.com/flightsearch/search-results');
  await page.waitForSelector('[role="tab"][aria-selected="true"]');
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
  const call=(action:string,extra:Record<string,unknown>={})=>page.evaluate(({code,action,input,catalog})=>new Function(code+';return deltaDomSearchPage')()(action,input,catalog),{catalog:deltaDomNativeCatalog,code,action,input:{query,phase:'outbound',...extra}});
  await call('open-filter');await call('show-more-results',{expectedRows:20});const rows=(await call('state')).rows;
  const identity=(r:any)=>JSON.stringify([r.origin,r.destination,query.depart,r.departureTime,r.arrivalDate,r.arrivalTime,r.stops,r.flightNumbers]);const currencyKeys=rows.slice(0,20).map(identity).sort();
  await page.locator('[role="tab"]').evaluateAll(nodes=>nodes.forEach(n=>n.remove()));
  assert.equal((await call('state',{currencyKeys})).state,'rows');
  assert.equal((await call('state',{currencyKeys,retainedKeys:[rows[0].key]})).state,'rows');
  assert.equal((await call('open-fares',{currencyKeys,key:rows[20].key,cabin:rows[20].cabins[0]})).reason,'fare-currency-response-mismatch');
  assert.equal((await call('state',{currencyKeys,retainedKeys:[rows[20].key]})).reason,'fare-currency-response-mismatch');
  assert.equal((await call('state',{currencyKeys:[...currencyKeys,currencyKeys[0]]})).reason,'fare-currency-response-mismatch');
  assert.equal((await call('state',{currencyKeys:[JSON.stringify(['LAX',...JSON.parse(currencyKeys[0]).slice(1)]),...currencyKeys.slice(1)]})).reason,'fare-currency-response-mismatch');
 }finally{await browser.close();}
});
