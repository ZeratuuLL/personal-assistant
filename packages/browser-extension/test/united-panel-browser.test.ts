import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {unitedFixturePage} from './united-search-fixture.js';
import {unitedSearchUrl,type UnitedPageAction,type UnitedPageInput,type UnitedPageResult} from '../src/united-search-protocol.js';
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
const options={skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000};
async function fixture(run:(page:Page,call:(action:UnitedPageAction,input?:Partial<UnitedPageInput>)=>Promise<UnitedPageResult>)=>Promise<void>,observeTiming=false){
 const source=fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(10000);
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:unitedFixturePage()}));
  await page.addInitScript(()=>{
   const w=window as any,NativeObserver=MutationObserver,set=window.setTimeout,clear=window.clearTimeout;
   const active=new Set(),timers=new Set();let listeners=0,clicks=0;
   w.MutationObserver=class extends NativeObserver{
    observe(...args:any[]){active.add(this);return super.observe(args[0],args[1]);}
    disconnect(){active.delete(this);return super.disconnect();}
   };
   w.setTimeout=(fn:any,ms:number,...args:any[])=>{const id=set(fn,ms,...args);if(ms===5000)timers.add(id);return id;};
   w.clearTimeout=(id:number)=>{timers.delete(id);return clear(id);};
   const add=window.addEventListener.bind(window),remove=window.removeEventListener.bind(window);
   w.addEventListener=(type:string,...args:any[])=>{if(type==='pagehide')listeners++;return (add as any)(type,...args);};
   w.removeEventListener=(type:string,...args:any[])=>{if(type==='pagehide')listeners--;return (remove as any)(type,...args);};
   document.addEventListener('click',e=>{if((e.target as Element).closest('[data-details],[data-cabin]'))clicks++;});
   w.panelStats=()=>({observers:active.size,timers:timers.size,listeners,clicks});
  });
  await page.goto(unitedSearchUrl(query));
  const call=(action:UnitedPageAction,input:Partial<UnitedPageInput>={})=>page.evaluate(({fn,action,input,observeTiming})=>{
   const parse=(0,eval)(fn+';unitedSearchPage');return parse(action,input,observeTiming);
  },{fn:code,action,observeTiming,input:{query,phase:'outbound',...input}}) as Promise<UnitedPageResult>;
  await run(page,call);
 }finally{await browser.close();}
}
async function key(call:(a:UnitedPageAction)=>Promise<UnitedPageResult>){const result=await call('state');assert.equal(result.state,'rows');if(result.state!=='rows')throw Error();return result.rows[0]!.key;}
const stats=(page:Page)=>page.evaluate(()=>(window as any).panelStats());
async function clean(page:Page,clicks:number){assert.deepEqual(await stats(page),{observers:0,timers:0,listeners:0,clicks});}

test('serialized combined panels equal sequential results, cover synchronous/delayed changes and clean up',options,async()=>fixture(async(page,call)=>{
 for(const sync of [false,true]){
  await page.goto(unitedSearchUrl(query));
  if(sync)await page.evaluate(()=>{const set=window.setTimeout;(window as any).setTimeout=(fn:()=>void,ms:number,...args:any[])=>ms===50?(fn(),0):set(fn,ms,...args);});
  const input={key:await key(call)};
  assert.deepEqual(await call('open-details',input),{state:'acted'});
  await page.locator('[data-index="0"] [role="list"]').waitFor();
  const sequential=await call('read-details',input);
  await page.evaluate(()=>{const row=document.querySelector('[data-index="0"]')!;row.querySelector('[data-details]')!.setAttribute('aria-expanded','false');row.querySelector('[data-details-slot]')!.innerHTML='';});
  assert.deepEqual(await call('capture-details',input),sequential);await clean(page,2);
  // Already-open panel is read without toggling it again.
  assert.deepEqual(await call('capture-details',input),sequential);await clean(page,2);
  let clicks=2;
  for(const cabin of ['ECO-BASIC','ECONOMY-MERCH-EPLUS','MIN-BUSINESS-OR-FIRST'] as const){
   const fareInput={...input,cabin};await call('open-fares',fareInput);clicks++;
   await page.locator('[data-index="0"] [role="group"]').first().waitFor();
   const expected=await call('read-fares',fareInput);
   await page.evaluate(cabin=>{const row=document.querySelector('[data-index="0"]')!;row.querySelector('[data-cabin="'+cabin+'"]')!.setAttribute('aria-expanded','false');row.querySelector('[data-fare-slot]')!.innerHTML='';},cabin);
   assert.deepEqual(await call('capture-fares',fareInput),expected);await clean(page,++clicks);
  }
 }
}));

test('combined capture refuses row replacement, pagehide and changed query/price/row guards without replay',options,async()=>fixture(async(page,call)=>{
 for(const mutation of ['remove','replace','pagehide','query','locale','count','product','date','key']){
  await page.goto(unitedSearchUrl(query));const input={key:await key(call)};
  await page.evaluate(mutation=>{
   const row=document.querySelector('[data-index="0"]')!,button=row.querySelector('[data-details]') as HTMLButtonElement;
   button.onclick=()=>{
    button.setAttribute('aria-expanded','true');
    setTimeout(()=>{
     if(mutation==='remove')row.remove();
     else if(mutation==='replace')row.replaceWith(row.cloneNode(true));
     else if(mutation==='pagehide')window.dispatchEvent(new Event('pagehide'));
     else{
      if(mutation==='query'){const u=new URL(location.href);u.searchParams.set('f','PDX');history.replaceState(null,'',u);}
      if(mutation==='locale')document.querySelector('button[aria-label]')!.setAttribute('aria-label','Currently in English Canada $ enter to change');
      if(mutation==='count'){const n=[...document.querySelectorAll('div')].find(n=>n.textContent==='Displaying 3 of 3')!;n.textContent='Displaying 3 of 4';}
      if(mutation==='product')row.querySelector('[role="gridcell"]')!.setAttribute('aria-describedby','UNOBSERVED');
      if(mutation==='date')row.querySelector('[class*="flightBaseCardContainer"]')!.insertAdjacentHTML('beforeend','<span class="FlightInfoBlock-styles__specialMsg--x">Arrives UNKNOWN</span>');
      if(mutation==='key')row.querySelector('[class*="flightHeaderRight"]')!.textContent='1 STOP';
      const slot=row.querySelector('[data-details-slot]') as HTMLElement;slot.innerHTML=slot.dataset.html!;
     }
    },30);
   };
  },mutation);
  const expected:Record<string,string>={remove:'query-mismatch',replace:'query-mismatch',pagehide:'query-mismatch',query:'query-mismatch',locale:'page-unrecognized',count:'results-count-partial',product:'unsupported-products',date:'date-unrecognized',key:'query-mismatch'};
  assert.deepEqual(await call('capture-details',input),{state:'error',reason:expected[mutation],...(mutation==='count'?{list:{displayed:3,total:4,visibleRows:3,truncated:false,controls:[]}}:{})},mutation);await clean(page,1);
 }
}));

test('combined panel timeout is terminal, one click, and disconnects all wait resources',options,async()=>fixture(async(page,call)=>{
 const input={key:await key(call),cabin:'ECO-BASIC' as const};
 await page.evaluate(()=>{const b=document.querySelector('[data-index="0"] [data-cabin]') as HTMLButtonElement;b.onclick=()=>b.setAttribute('aria-expanded','true');});
 const started=Date.now();assert.deepEqual(await call('capture-fares',input),{state:'error',reason:'timed-out'});assert.ok(Date.now()-started>=4900);await clean(page,1);
 await page.evaluate(()=>document.querySelector('[data-index="0"]')!.setAttribute('data-late','changed'));await clean(page,1);
}));

test('observer reads validate the target row; full state still validates all rows',options,async()=>fixture(async(page,call)=>{
 const input={key:await key(call)};
 await page.evaluate(()=>{
  const row=document.querySelector('[data-index="0"]')!,button=row.querySelector('[data-details]') as HTMLButtonElement;
  button.onclick=()=>{button.setAttribute('aria-expanded','true');setTimeout(()=>{
   document.querySelector('[data-index="1"] [role="gridcell"]')!.setAttribute('aria-describedby','UNOBSERVED');
   const slot=row.querySelector('[data-details-slot]') as HTMLElement;slot.innerHTML=slot.dataset.html!;
  },30);};
 });
 assert.equal((await call('capture-details',input)).state,'details');await clean(page,1);
 assert.deepEqual(await call('state'),{state:'error',reason:'unsupported-products'});
}));

test('observation panel waits beyond five seconds and cleans its observer after completion',options,async()=>fixture(async(page,call)=>{
 const input={key:await key(call)};
 await page.evaluate(()=>{
  const row=document.querySelector('[data-index="0"]')!,button=row.querySelector('[data-details]') as HTMLButtonElement;
  button.onclick=()=>{button.setAttribute('aria-expanded','true');setTimeout(()=>{
   const slot=row.querySelector('[data-details-slot]') as HTMLElement;slot.innerHTML=slot.dataset.html!;
  },6200);};
 });
 const started=Date.now();assert.equal((await call('capture-details',input)).state,'details');
 assert.ok(Date.now()-started>=6100);await clean(page,1);
},true));

test('observation panel page closure still cleans resources without a timeout',options,async()=>fixture(async(page,call)=>{
 const input={key:await key(call)};
 await page.evaluate(()=>{
  const button=document.querySelector('[data-index="0"] [data-details]') as HTMLButtonElement;
  button.onclick=()=>{button.setAttribute('aria-expanded','true');setTimeout(()=>window.dispatchEvent(new Event('pagehide')),25);};
 });
 assert.deepEqual(await call('capture-details',input),{state:'error',reason:'query-mismatch'});await clean(page,1);
},true));
