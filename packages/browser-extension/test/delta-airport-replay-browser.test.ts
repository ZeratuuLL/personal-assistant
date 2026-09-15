import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {transform} from 'esbuild';
import {searchForm,deltaQuery} from './delta-search-fixture.js';

test('Delta recovers one missed airport input without repeating responses, picks, or remount retries',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const source=fs.readFileSync(new URL('../src/delta-search-page.ts',import.meta.url),'utf8').replaceAll('export async function','async function').replaceAll('export function','function');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let mode='missed-destination';
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:
   '<script>window.counts={Origin:0,Destination:0};window.picks=0;window.submits=0;</script>'+
   searchForm.replace("input.addEventListener('input',()=>{",`input.addEventListener('input',()=>{
    const count=++window.counts[label];
    if(${JSON.stringify(mode)}==='never'||(${JSON.stringify(mode)}==='missed-destination'&&label==='Destination'&&count===1))return;`)
    .replace("if(option.title!==code)throw Error('Wrong airport');","if(option.title!==code)throw Error('Wrong airport');window.picks++;")+
   '<script>document.querySelector("#findFilghtsCta").onclick=()=>window.submits++;</script>'
  }));
  const load=()=>page.goto('https://www.delta.com/flightsearch/book-a-flight');
  const call=()=>page.evaluate(({fn,query})=>(0,eval)(fn+';deltaSearchForm')('submit',query),{fn:code,query:deltaQuery});
  const counts=()=>page.evaluate(()=>({inputs:(window as any).counts,picks:(window as any).picks,submits:(window as any).submits}));
  await load();
  for(let step=0;step<5;step++)assert.equal(await call(),'waiting');
  assert.equal(await call(),'submitted');
  assert.deepEqual(await counts(),{inputs:{Origin:1,Destination:2},picks:2,submits:1});

  mode='never';await load();
  await call();await call();await call();await call();
  assert.deepEqual(await counts(),{inputs:{Origin:2,Destination:0},picks:0,submits:0},'Only one extra input even if no response arrives');
  await page.evaluate(()=>{document.querySelector('idp-predictive-search-mach-core')!.remove();(document.querySelector('#one-way-route-picker-origin-button') as HTMLButtonElement).click();});
  await call();await call();
  assert.equal((await counts()).inputs.Origin,3,'Remount primes a fresh input but cannot reset the field replay allowance');

  // A response arriving between passes wins over a replay, even if unexpected.
  for(const matching of [true,false]){
   await load();await call();await call();
   await page.evaluate(matching=>{
    const list=document.querySelector('[role="listbox"]')!,option=document.createElement('li');
    option.setAttribute('role','option');option.title=matching?'SEA':'PDX';
    option.innerHTML='<span class="predictive-search__list__item__content--label">'+option.title+'</span>';
    option.onclick=()=>{(window as any).picks++;};list.append(option);
   },matching);
   assert.equal(await call(),'waiting');
   assert.equal((await counts()).inputs.Origin,1,'Existing visible options must not trigger input replay');
   assert.equal((await counts()).picks,matching?1:0);
   if(matching){
    await page.evaluate(()=>document.querySelector('[role="listbox"]')!.replaceChildren());
    await call();assert.equal((await counts()).inputs.Origin,1,'A selected airport must not be retyped if its picker stays open');
    assert.equal((await counts()).picks,1);
   }
  }
  // Revalidate before the additional input; do not overwrite a changed field.
  for(const change of ['value','date','label','duplicate']){
   await load();await call();await call();
   await page.evaluate(change=>{
    const input=document.querySelector('idp-predictive-search-mach-core input') as HTMLInputElement;
    if(change==='value')input.value='PDX';
    else if(change==='date')document.querySelector('button[aria-label^="Flight Date Field,"]')!.setAttribute('aria-label','Flight Date Field, DepartDate Nov 10 - ReturnDate Nov 12');
    else if(change==='label')input.closest('idp-predictive-search-mach-core')!.querySelector('label')!.textContent='Destination';
    else input.after(input.cloneNode(true));
   },change);
   assert.equal(await call(),change==='label'?'waiting':'unrecognized');
   assert.deepEqual(await counts(),{inputs:{Origin:1,Destination:0},picks:0,submits:0});
  }
 }finally{await browser.close();}
});
