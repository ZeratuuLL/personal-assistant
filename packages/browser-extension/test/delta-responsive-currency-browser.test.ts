import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {deltaOneWayPage} from './one-way-fixture.js';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';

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
