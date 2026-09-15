import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {transform} from 'esbuild';
import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
import {validDeltaDomPageResult,type DeltaDomPageAction,type DeltaDomPageInput,type DeltaDomPageResult} from '../src/delta-dom-search-protocol.js';

test('compiled Delta reader distinguishes foreign modal, legitimate details loading and bounded unknown-product evidence',{skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:deltaDomFixturePage('normal')}));
  const call=async(action:DeltaDomPageAction,extra:Partial<DeltaDomPageInput>={}):Promise<DeltaDomPageResult>=>{
   const result=await page.evaluate(({code,action,input,catalog})=>(0,eval)(code+';deltaDomSearchPage')(action,input,catalog),{catalog:deltaDomNativeCatalog,code,action,input:{query,phase:'outbound' as const,...extra}});
   assert.ok(validDeltaDomPageResult(result),JSON.stringify(result));return result;
  };
  await page.goto('https://www.delta.com/flightsearch/search-results');await page.waitForSelector('[role="tab"]');await call('open-filter');
  const initial=await call('state');if(initial.state!=='rows')throw Error('Expected rows');const key=initial.rows[1]!.key;
  assert.deepEqual(await call('read-details',{key}),{state:'waiting',reason:'details-dialog-missing'});
  await page.evaluate(()=>{const d=document.querySelector('dialog')!;d.className='shopping-product-modal';d.innerHTML='<h2>PRIVATE_SENTINEL product information</h2>';d.showModal();});
  const foreign=await call('read-details',{key});assert.equal(foreign.state,'error');if(foreign.state!=='error')throw Error('Expected unsupported modal');
  assert.equal(foreign.reason,'details-modal-unsupported');assert.deepEqual(foreign.layout,{kind:'details',phase:'outbound',action:'read-details',rowIndex:1,rowCount:3,truncated:false,dialogs:[{kind:'shopping-product',segmentHosts:0,visibleSegmentNumbers:0}]});assert.doesNotMatch(JSON.stringify(foreign),/PRIVATE_SENTINEL/);
  await page.evaluate(()=>{const d=document.querySelector('dialog')!;d.className='flight-details-modal';d.innerHTML='';});
  assert.deepEqual(await call('read-details',{key}),{state:'waiting',reason:'details-segment-card-missing'});
  await page.evaluate(()=>{document.querySelector('dialog')!.innerHTML='<idp-flight-segment-card><div class="segment-flight-number">DL810</div><div class="segment-sequence-text">1 OF 2</div></idp-flight-segment-card>';});
  assert.deepEqual(await call('read-details',{key}),{state:'waiting',reason:'details-segment-card-partial'});
  await page.evaluate(()=>{document.querySelector('dialog')!.close();const c=document.querySelector('#grid-row-0-fare-cell-desktop-CFIRST')!;c.id='grid-row-0-fare-cell-desktop-NEWCODE';c.querySelector('.brand-name')!.textContent='Delta One';const h=document.querySelector('#mach-cabin-header-desktop-CFIRST')!;h.id='mach-cabin-header-desktop-NEWCODE';h.textContent='Delta One';});
  const unsupported=await call('state');assert.equal(unsupported.state,'error');if(unsupported.state!=='error')throw Error('Expected unsupported products');
  assert.equal(unsupported.reason,'unsupported-products');assert.deepEqual(unsupported.layout,{kind:'products',phase:'outbound',action:'state',rowIndex:0,rowCount:3,truncated:false,products:[{code:'NEWCODE',header:'delta-one',brands:['delta-one']}]});
  await page.evaluate(()=>{const c=document.querySelector('#grid-row-0-fare-cell-desktop-NEWCODE')!;c.id='grid-row-0-fare-cell-desktop-PRIVATE_SENTINEL_LONG';c.querySelector('.brand-name')!.textContent='PRIVATE_SENTINEL';});
  const sanitized=await call('state');assert.doesNotMatch(JSON.stringify(sanitized),/PRIVATE_SENTINEL/);if(sanitized.state!=='error'||sanitized.layout?.kind!=='products')throw Error('Expected bounded diagnostic');assert.equal(sanitized.layout.products[0]!.code,null);assert.equal(sanitized.layout.truncated,true);
 }finally{await browser.close();}
});
