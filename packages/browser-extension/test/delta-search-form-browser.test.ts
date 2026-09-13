import test from 'node:test';
import {submitDeltaSearchForm} from '../src/delta-dom-search-flow.js';
import type {AccountTab} from '../src/account-tabs.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {transform} from 'esbuild';
import {searchForm,deltaQuery} from './delta-search-fixture.js';

test('Delta resolves delayed exact options in one bounded injection and cleans up without wrong or repeated clicks',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-search-page.ts',import.meta.url),'utf8').replaceAll('export async function','async function').replaceAll('export function','function');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let mode='normal',modern=false;
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:(modern?searchForm.replaceAll('one-way-route-picker-','one-way-route-picker-apps-desktop-ow-'):searchForm).replace('},100);',`if(${JSON.stringify(mode)}==='duplicate')list.lastElementChild.after(list.lastElementChild.cloneNode(true));
   if(${JSON.stringify(mode)}==='wrong')list.lastElementChild.querySelector('span').textContent='WRONG';
   if(${JSON.stringify(mode)}==='stuck')list.lastElementChild.onclick=()=>document.body.dataset.picks=String(Number(document.body.dataset.picks)+1);
   },600);`)+`<script>
   document.body.dataset.submits='0';document.body.dataset.inputs='0';document.body.dataset.picks='0';document.body.dataset.observers='0';
   const Original=MutationObserver;window.MutationObserver=class extends Original {observing=false;observe(...args){super.observe(...args);if(!this.observing){this.observing=true;document.body.dataset.observers=String(Number(document.body.dataset.observers)+1);}}disconnect(){super.disconnect();if(this.observing){this.observing=false;document.body.dataset.observers=String(Number(document.body.dataset.observers)-1);}}};
   document.querySelector('#findFilghtsCta').onclick=()=>document.body.dataset.submits=String(Number(document.body.dataset.submits)+1);
   document.addEventListener('input',e=>{if(e.target.id.startsWith('predictive_search_'))document.body.dataset.inputs=String(Number(document.body.dataset.inputs)+1);});
  </script>`}));
  const load=()=>page.goto('https://www.delta.com/flightsearch/book-a-flight');
  const call=()=>page.evaluate(({fn,query})=>(0,eval)(fn+';deltaSearchForm')('submit',query),{fn:code,query:deltaQuery});
  const diagnose=()=>page.evaluate(({fn,query})=>(0,eval)(fn+';deltaSearchFormDiagnostic')(query),{fn:code,query:deltaQuery});
  await load();
  let clock=0,preparations=0,ready=0;
  const tab={ready:async()=>{ready++;},run:async(_world:unknown,fn:Function)=>{
   if(fn.name==='deltaSearchFormDiagnostic')return diagnose();
   const result=await call();if(result==='waiting'&&++preparations===4)clock=20001;return result;
  }} as unknown as Pick<AccountTab,'run'|'ready'>;
  await submitDeltaSearchForm(tab,deltaQuery,new AbortController().signal,()=>clock);
  assert.equal(ready,4,'The final first submission stays in the same document without another readiness adoption');
  assert.equal(await page.locator('body').getAttribute('data-submits'),'1');assert.equal(await page.locator('body').getAttribute('data-inputs'),'2');assert.equal(await page.locator('body').getAttribute('data-observers'),'0');
  assert.equal(await page.locator('#one-way-route-picker-origin-button').getAttribute('aria-label'),'Origin, SEA, Seattle, WA');
  assert.equal(await page.locator('#one-way-route-picker-destination-button').getAttribute('aria-label'),'Destination, SFO, San Francisco, CA');
  // A previously ready diagnostic never authorizes a changed query or provider error.
  for(const mutation of ['date','provider']){
   await load();for(let i=0;i<4;i++)assert.equal(await call(),'waiting');
   assert.equal(await diagnose(),'form-ready');
   await page.evaluate(mutation=>{if(mutation==='date')document.querySelector('button[aria-label^="Flight Date Field,"]')!.setAttribute('aria-label','Flight Date Field, DepartDate Nov 10 - ReturnDate Nov 12');else document.body.insertAdjacentHTML('beforeend','<p>SFAF1234</p>');},mutation);
   assert.equal(await call(),mutation==='date'?'unrecognized':'provider-error');
   assert.equal(await page.locator('body').getAttribute('data-submits'),'0');
  }
  for(mode of ['duplicate','wrong']){
   await load();assert.equal(await call(),'waiting');assert.equal(await call(),'waiting');
   assert.equal(await page.locator('body').getAttribute('data-submits'),'0');assert.equal(await page.locator('body').getAttribute('data-observers'),'0');
   assert.equal(await diagnose(),mode==='duplicate'?'form-airport-picker-ambiguous':'form-airport-picker-empty');
   // After timeout, a newly correct list cannot trigger an abandoned observer.
   await page.evaluate(()=>{const list=document.querySelector('[role="listbox"]')!;list.innerHTML='<li role="option" title="SEA"><span class="predictive-search__list__item__content--label">SEA</span></li>';list.firstElementChild!.addEventListener('click',()=>document.body.dataset.picks='1');});
   await page.waitForTimeout(100);assert.equal(await page.locator('body').getAttribute('data-picks'),'0');
  }
  for(const field of ['origin','destination'])for(const kind of ['absent','hidden','multiple','mismatch']){
   await load();await page.evaluate(({field,kind})=>{const e=document.querySelector('#one-way-route-picker-'+field+'-button')!;
    if(kind==='absent')e.remove();else if(kind==='hidden')(e as HTMLElement).style.display='none';else if(kind==='multiple')e.after(e.cloneNode(true));else e.textContent='PRIVATE_SENTINEL';
   },{field,kind});
   assert.equal(await diagnose(),'form-'+field+'-'+kind);assert.equal(await call(),'unrecognized');assert.equal(await page.locator('body').getAttribute('data-submits'),'0');
  }
  mode='normal';modern=true;
  await load();for(let i=0;i<4;i++)assert.equal(await call(),'waiting');assert.equal(await diagnose(),'form-ready');assert.equal(await call(),'submitted');
  assert.equal(await page.locator('body').getAttribute('data-submits'),'1');
  for(const field of ['origin','destination'])for(const kind of ['duplicate','hidden-alternate','mismatch']){
   await load();await page.evaluate(({field,kind})=>{
    const e=document.querySelector('#one-way-route-picker-apps-desktop-ow-'+field+'-button')!;
    if(kind==='mismatch')e.textContent='PDXWrong';
    else{const copy=e.cloneNode(true) as HTMLElement;copy.id='one-way-route-picker-'+field+'-button';if(kind==='hidden-alternate')copy.style.display='none';e.after(copy);}
   },{field,kind});
   if(kind==='hidden-alternate'){for(let i=0;i<4;i++)assert.equal(await call(),'waiting');assert.equal(await diagnose(),'form-ready');assert.equal(await call(),'submitted');}
   else{assert.equal(await call(),'unrecognized');assert.equal(await diagnose(),'form-'+field+'-'+(kind==='duplicate'?'multiple':'mismatch'));assert.equal(await page.locator('body').getAttribute('data-submits'),'0');}
  }
  modern=false;mode='stuck';await load();await call();await call();assert.equal(await page.locator('body').getAttribute('data-picks'),'1');
  assert.equal(await diagnose(),'form-picker-origin-origin-unresolved-destination-unresolved-choice-picked');
  await call();assert.equal(await page.locator('body').getAttribute('data-picks'),'1');assert.equal(await page.locator('body').getAttribute('data-observers'),'0');
  await page.evaluate(()=>delete (document.querySelector('idp-predictive-search-mach-core input') as HTMLInputElement).dataset.personalAssistantAirportPicked);
  assert.equal(await diagnose(),'form-picker-origin-origin-unresolved-destination-unresolved-choice-reopened');
 }finally{await browser.close();}
});
