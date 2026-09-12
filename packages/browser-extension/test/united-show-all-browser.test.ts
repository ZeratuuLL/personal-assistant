import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {transform} from 'esbuild';
import {unitedFixturePage} from './united-search-fixture.js';
import {unitedSearchUrl,type UnitedPageAction} from '../src/united-search-protocol.js';
test('United reveals only a complete guarded list through the observed Show all control',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const source=fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage(),query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:unitedFixturePage('show-all')}));
  const load=()=>page.goto(unitedSearchUrl(query));
  const call=(action:UnitedPageAction)=>page.evaluate(({fn,action,input})=>(0,eval)(fn+';unitedSearchPage')(action,input),{fn:code,action,input:{query,phase:'outbound'}});
  for(const delayed of [false,true]){
   await load();assert.equal((await call('state')).reason,'results-count-partial');
   if(delayed)await page.evaluate(()=>{const b=document.querySelector('section button') as HTMLButtonElement,run=b.onclick;b.onclick=function(e){setTimeout(()=>run?.call(b,e),50);};});
   assert.deepEqual(await call('show-all-results'),{state:'acted'});
   await page.waitForFunction(()=>document.querySelector('section div')?.textContent==='Displaying 39 of 39');
   const result=await call('state');assert.equal(result.state,'rows');assert.equal(result.rows.length,39);
   assert.deepEqual(await call('show-all-results'),{state:'acted'});assert.equal(await page.locator('body').getAttribute('data-show-all-clicks'),'1');
  }
  for(const mode of ['disabled','ambiguous','elsewhere','wrong-label','zero','reversed','too-many','rows-missing','query','currency']){
   await load();await page.evaluate(mode=>{
    const b=document.querySelector('section button') as HTMLButtonElement,c=document.querySelector('section div')!;
    if(mode==='disabled')b.disabled=true;
    if(mode==='ambiguous')b.after(b.cloneNode(true));
    if(mode==='elsewhere')document.body.append(b);
    if(mode==='wrong-label')b.textContent='Show more';
    if(mode==='zero')c.textContent='Displaying 0 of 39';
    if(mode==='reversed')c.textContent='Displaying 40 of 39';
    if(mode==='too-many')c.textContent='Displaying 35 of 51';
    if(mode==='rows-missing')document.querySelector('[role="row"]')!.remove();
    if(mode==='query')(document.querySelector('input') as HTMLInputElement).value='PDX';
    if(mode==='currency')document.querySelector('select')!.innerHTML='<option value="miles">Miles</option>';
   },mode);
   const r=await call('show-all-results');assert.equal(r.state,'error',mode);assert.equal(await page.locator('body').getAttribute('data-show-all-clicks'),'0',mode);
   if(mode==='too-many')assert.equal(r.reason,'results-limit');
   if(['disabled','ambiguous','elsewhere','wrong-label','zero','reversed','rows-missing'].includes(mode)){assert.equal(r.reason,'results-count-partial');const expected=mode==='disabled'?'disabled':['zero','reversed','rows-missing'].includes(mode)?(mode==='rows-missing'?'row-count':'invalid-count'):'button-count';assert.equal(r.list.reveal.guard,expected);assert.equal(r.list.visibleRows,mode==='rows-missing'?34:35);assert.equal(r.list.reveal.matchingButtons,mode==='ambiguous'?2:['elsewhere','wrong-label'].includes(mode)?0:1);}
  }
 }finally{await browser.close();}
});
