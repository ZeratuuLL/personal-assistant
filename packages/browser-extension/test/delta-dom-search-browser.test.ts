import {deltaDomNativeCatalog} from '../src/delta-dom-search-protocol.js';
import {validDeltaFarePanelState} from '../src/delta-dom-search-protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {deltaDomFixturePage,type DeltaDomFixtureMode} from './delta-dom-search-fixture.js';

test('Delta DOM guards refuse changed queries, currencies, counts, dates and selected outbound proof',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const {transform}=await import('esbuild');
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let mode:DeltaDomFixtureMode='normal',back=false;
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null as string|null,outboundFare:null as string|null};
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:deltaDomFixturePage(mode,back,'Main Basic')}));
  const rawCall=(action:string,extra:Record<string,unknown>={})=>page.evaluate(({fn,action,input,catalog})=>(0,eval)(fn+';deltaDomSearchPage')(action,input,catalog),{catalog:deltaDomNativeCatalog,fn:code,action,input:{query,phase:back?'return':'outbound',...extra}});
  const call=async(action:string,extra:Record<string,unknown>={})=>{const {currency,query:queryDiagnostic,...result}=await rawCall(action,extra);return result;};
  const load=async()=>{await page.goto('https://www.delta.com/flightsearch/search-results'+(back?'/return':''));await page.waitForSelector('#flight-results-grid-'+(back?1:2));await page.waitForSelector('[data-testid="shopping-price-in-tabs"] [role="tab"]');};
  for(const [variant,reason]of [['query','query-mismatch'],['miles','fare-currency-miles'],['provider','provider-error']] as const){mode=variant;await load();assert.deepEqual(await call('open-filter'),{state:'error',reason});}
  assert.deepEqual((await rawCall('open-filter')).query,undefined);
  mode='query';await load();assert.deepEqual((await rawCall('open-filter')).query,{phase:'outbound',action:'open-filter',check:'passenger-control'});
  mode='normal';
  for(const [mutation,reason]of [
   ['absent','fare-currency-widget-absent'],['hidden','fare-currency-widget-hidden'],['duplicate','fare-currency-widget-multiple'],['no-tabs','fare-currency-tabs-absent'],['no-selection','fare-currency-selection-absent'],['two-selected','fare-currency-selection-multiple'],['empty','fare-currency-text-empty'],['spacing','fare-currency-usd-spacing'],['decoration','fare-currency-usd-decoration'],['cad','fare-currency'],
  ]as const){
   await load();await page.evaluate(mutation=>{const w=document.querySelector('[data-testid="shopping-price-in-tabs"]')!,tab=w.querySelector('[role="tab"]')!;
    if(mutation==='absent')w.remove();else if(mutation==='hidden')(w as HTMLElement).hidden=true;else if(mutation==='duplicate')w.after(w.cloneNode(true));else if(mutation==='no-tabs')tab.removeAttribute('role');else if(mutation==='no-selection')tab.setAttribute('aria-selected','false');else if(mutation==='two-selected')tab.after(tab.cloneNode(true));else tab.textContent=mutation==='empty'?'':mutation==='spacing'?'$ USD':mutation==='decoration'?'$USD selected':'$CAD';
   },mutation);assert.deepEqual(await call('state'),{state:'error',reason});
   if(mutation==='no-tabs'){const observed=await rawCall('state');assert.ok(observed.currency.nodes.some((n:any)=>n.tag==='button'&&n.role==='none'&&n.text==='usd'));}

  }
  await load();await call('open-filter');const complete=await rawCall('state');assert.equal(complete.state,'rows');
  const proof=complete.rows.map((r:any)=>JSON.stringify([r.origin,r.destination,query.depart,r.departureTime,r.arrivalDate,r.arrivalTime,r.durationMinutes,r.stops,r.flightNumbers])).sort();
  await page.evaluate(()=>document.querySelector('[data-testid="shopping-price-in-tabs"] [role="tab"]')!.remove());
  assert.equal((await rawCall('state',{currencyRows:proof})).state,'rows');
  assert.equal((await rawCall('state',{currencyRows:proof.slice(1)})).reason,'fare-currency-response-mismatch');
  assert.equal((await rawCall('state',{currencyRows:[...proof,'unexpected-flight']})).reason,'fare-currency-response-mismatch');
  await page.evaluate(()=>document.querySelector('[data-testid="shopping-price-in-tabs"]')!.insertAdjacentHTML('beforeend','<button role="tab" aria-selected="true">Miles</button>'));
  assert.equal((await rawCall('state',{currencyRows:proof})).reason,'fare-currency-miles');
  await page.evaluate(()=>document.querySelector('[role="tab"]')!.removeAttribute('role'));
  assert.equal((await rawCall('state',{currencyRows:proof})).reason,'fare-currency-miles');
  await load();
  await page.evaluate(()=>document.querySelector('[data-testid="flight-context-info-price-disclaimer"]')!.textContent='Different price scope');assert.deepEqual(await call('state'),{state:'error',reason:'fare-price-disclaimer'});
  await load();await call('open-filter');await page.evaluate(()=>document.querySelector('#flight-results-grid-0 .brand-name')!.textContent='Different brand');assert.deepEqual(await call('state'),{state:'error',reason:'fare-brand-name'});
  for(const [target,replacement,reason]of [['drawer-footer-price-revenue-amount','not a price','fare-amount-format'],['drawer-footer-price-revenue-label','Different scope','fare-drawer-card']]as const){
   await load();await call('open-filter');const result=await call('state');const first=result.rows[0];const input={key:first.key,cabin:first.cabins[0]};await call('open-fares',input);await page.waitForSelector('[data-testid="drawer-card"]');
   await page.evaluate(({target,replacement})=>{document.querySelector('[data-testid="'+target+'"]')!.textContent=replacement;},{target,replacement});assert.deepEqual(await call('read-fares',input),{state:'error',reason});
  }
  back=true;query.outboundFlight='DL3991';query.outboundFare='Main Basic';await load();const selected={origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',durationMinutes:143};await call('open-filter',{selected});const returns=await call('state',{selected});
  await page.evaluate(()=>document.querySelector('#flight-results-grid-0 .fare-cell-trip-type')!.textContent='Different scope');assert.deepEqual(await call('read-fares',{selected,key:returns.rows[0].key,cabin:returns.rows[0].cabins[0]}),{state:'error',reason:'fare-return-cell'});
  back=false;query.outboundFlight=null;query.outboundFare=null;
  mode='normal';await load();await call('open-filter');let state=await call('state');assert.equal(state.state,'rows');
  await page.evaluate(()=>document.querySelector('#flight-results-grid-2')!.id='flight-results-grid-0');assert.deepEqual(await call('state'),{state:'error',reason:'row-index'});
  await load();await call('open-filter');state=await call('state');const row=state.rows[1];await call('open-details',{key:row.key});
  assert.equal((await call('read-details',{key:row.key})).state,'waiting');await page.waitForSelector('dialog .segment-flight-departure-date');
  await page.evaluate(()=>{for(const card of document.querySelectorAll('dialog idp-flight-segment-card'))(card as HTMLElement).style.display='contents';});
  assert.equal((await call('read-details',{key:row.key})).state,'details');
  await page.evaluate(()=>{(document.querySelector('dialog idp-flight-segment-card') as HTMLElement).style.display='none';});
  assert.equal((await call('read-details',{key:row.key})).state,'waiting');
  await page.evaluate(()=>{(document.querySelector('dialog idp-flight-segment-card') as HTMLElement).style.display='contents';});
  await page.evaluate(()=>document.querySelector('dialog .segment-flight-departure-date')!.textContent='Tue, Nov 9');assert.deepEqual(await call('read-details',{key:row.key}),{state:'error',reason:'date-unrecognized'});
  mode='selected-mismatch';back=true;query.outboundFlight='DL3991';query.outboundFare='Main Basic';await load();
  assert.deepEqual(await call('open-filter',{selected:{departureTime:'17:54',arrivalTime:'20:17',durationMinutes:143}}),{state:'error',reason:'query-mismatch'});
  assert.deepEqual((await rawCall('open-filter',{selected:{departureTime:'17:54',arrivalTime:'20:17',durationMinutes:143}})).query,{phase:'return',action:'open-filter',check:'selected-times'});
 }finally{await browser.close();}
});

test('Delta fare drawer accepts complete variable lists and refuses partial or conflicting products',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const {transform}=await import('esbuild');
 const source=fs.readFileSync(new URL('../src/delta-dom-search-page.ts',import.meta.url),'utf8').replace('export function deltaDomSearchPage','function deltaDomSearchPage');
 const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:deltaDomFixturePage()}));
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  const call=(action:string,extra:Record<string,unknown>={})=>page.evaluate(({fn,action,input,catalog})=>(0,eval)(fn+';deltaDomSearchPage')(action,input,catalog),{catalog:deltaDomNativeCatalog,fn:code,action,input:{query,phase:'outbound',...extra}});
  await page.goto('https://www.delta.com/flightsearch/search-results');await page.waitForSelector('#flight-results-grid-2');await page.waitForSelector('[role="tab"]');
  await call('open-filter');const state=await call('state'),row=state.rows[0],input={key:row.key,cabin:'BMAIN'};
  const opened=await call('open-fares',input);assert.equal(opened.fareOpen.disposition,'clicked');assert.ok(validDeltaFarePanelState(opened.fareOpen.before));assert.equal(opened.fareOpen.before.cards,0);assert.equal(opened.fareOpen.before.skeletons,0);
  await page.waitForSelector('[data-testid="drawer-card"]');
  const html=await page.locator('#flight-results-grid-0 .drawer').innerHTML();
  const restore=()=>page.locator('#flight-results-grid-0 .drawer').evaluate((e,html)=>{e.closest('[id^="flight-results-grid-"]')!.querySelectorAll('idp-drawer-skeleton,.drawer-skeleton').forEach(n=>n.remove());e.innerHTML=html;},html);
  const mutate=(mode:string)=>page.evaluate(mode=>{
   const row=document.querySelector('#flight-results-grid-0')!,list=row.querySelector('[data-testid="drawer-cabins-list"]')!,items=[...list.children];
   if(mode==='list-absent')list.remove();
   if(mode==='list-hidden')(list as HTMLElement).hidden=true;
   if(mode==='list-multiple')list.after(list.cloneNode(true));
   if(mode==='item-count')items.forEach(e=>e.removeAttribute('role'));
   if(mode==='item-host')items[0]!.querySelector('idp-drawer-card')!.replaceWith(items[0]!.querySelector('[data-testid="drawer-card"]')!);
   if(mode==='item-card')items[1]!.append(items[0]!.querySelector('[data-testid="drawer-card"]')!);
   if(mode==='host-containment')items[0]!.append(items[0]!.querySelector('[data-testid="drawer-card"]')!);
   if(mode==='one')items.slice(1).forEach(e=>e.remove());
   if(mode==='two')items[1]!.remove();
   if(mode==='classic-extra')items[0]!.remove();
   if(mode==='clipped'){(list as HTMLElement).style.cssText='display:flex;width:20px;overflow:hidden';items.forEach(e=>(e as HTMLElement).style.cssText='flex:none;width:300px');}
   if(mode==='partial')items[1]!.innerHTML='';
   if(mode==='hidden')(items[1] as HTMLElement).hidden=true;
   if(mode==='missing-wrapper')items[1]!.replaceWith(items[1]!.querySelector('idp-drawer-card')!);
   if(mode==='duplicate')items[1]!.querySelector('[data-testid="drawer-card-brand-name"]')!.textContent='Main Basic';
   if(mode==='unknown')items[1]!.querySelector('[data-testid="drawer-card-brand-name"]')!.textContent='Main Surprise';
   if(mode==='foreign')items[1]!.querySelector('[data-testid="drawer-card-brand-name"]')!.textContent='First Classic';
   if(mode==='extra')list.append(items[0]!.cloneNode(true));
   if(mode==='skeleton')row.insertAdjacentHTML('beforeend','<idp-drawer-skeleton><div class="drawer-skeleton">Loading</div></idp-drawer-skeleton>');
  },mode);
  for(const [mode,count]of [['one',1],['two',2],['clipped',3],['classic-extra',2]]as const){
   await restore();await mutate(mode);const selected=mode==='classic-extra'?{...input,cabin:'CMAIN'}:input;
   if(mode==='classic-extra')await page.evaluate(()=>{document.querySelector('#grid-row-0-fare-cell-desktop-BMAIN')!.id='grid-row-0-fare-cell-desktop-CMAIN';});
   const current=mode==='classic-extra'?{...(await call('state')).rows[0]}:row;
   const args={...selected,key:current.key};
   assert.equal((await call('read-fares',args)).fares?.length,count,mode);
   // Model a toggle: any repeated cell click would close this already-open list.
   await page.evaluate(cabin=>{(document.querySelector('#grid-row-0-fare-cell-desktop-'+cabin) as HTMLElement).onclick=()=>document.querySelector('#flight-results-grid-0 .drawer')!.replaceChildren();},selected.cabin);
   const ready=await call('open-fares',args);assert.equal(ready.fareOpen.disposition,'skipped-ready');assert.equal(ready.fareOpen.before.matchingCards,count);assert.equal((await call('read-fares',args)).fares?.length,count,mode+' stays open');
   if(mode==='classic-extra')await page.evaluate(()=>{document.querySelector('#grid-row-0-fare-cell-desktop-CMAIN')!.id='grid-row-0-fare-cell-desktop-BMAIN';});
  }
  for(const [mode,reason]of [
   ['skeleton','skeleton'],['list-absent','list-absent'],['list-hidden','list-hidden'],['list-multiple','list-multiple'],['item-count','item-count'],['partial','card-count'],['item-host','item-host'],['item-card','item-card'],['host-containment','host-containment'],
  ]){await restore();await mutate(mode!);const waiting=await call('read-fares',input);assert.equal(waiting.state,'waiting');assert.equal(waiting.reason,'fare-panel-'+reason,mode);assert.ok(validDeltaFarePanelState(waiting.farePanel),mode);}
  await restore();await page.locator('#flight-results-grid-0').evaluate(row=>{row.insertAdjacentHTML('beforeend','<div class="drawer-skeleton">PRIVATE</div>'.repeat(40));});
  const capped=await call('read-fares',input);assert.equal(capped.farePanel.skeletons,32);assert.equal(capped.farePanel.truncated,true);assert.doesNotMatch(JSON.stringify(capped),/PRIVATE/);
  for(const mode of ['partial','hidden','missing-wrapper','duplicate','unknown','foreign','extra','classic-extra','skeleton']){
   await restore();await mutate(mode);const result=await call('read-fares',input);assert.notEqual(result.state,'fares',mode);
   if(mode==='skeleton'){await page.locator('#flight-results-grid-0 .drawer').evaluate(e=>e.replaceChildren());const skipped=await call('open-fares',input);assert.equal(skipped.fareOpen.disposition,'skipped-loading');assert.ok(skipped.fareOpen.before.skeletons>0);assert.equal(await page.locator('#flight-results-grid-0 .drawer').innerHTML(),'');}
  }
 }finally{await browser.close();}
});
