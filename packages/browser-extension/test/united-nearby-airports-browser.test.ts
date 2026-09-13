import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {unitedSearchUrl,type UnitedPageResult} from '../src/united-search-protocol.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {extensionSession} from '../../flight-harness/src/providers/extension-session.js';
import {searchUnited} from '../../flight-harness/src/providers/united-search.js';
import {createSearchService} from '../../flight-harness/src/core.js';
import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {main} from '../../flight-harness/src/cli.js';
import {unitedSummaryHtml} from './united-account-fixture.js';
import {unitedFixturePage} from './united-search-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';
const notice="We're showing nearby airports in Miami, FL, US (All Airports) to give you more flexible options within your search.";
function fixture(oneWay:boolean,back=false,allForeign=false,changed=false){
 let html=unitedFixturePage(changed?'changed-excluded':'normal',back,false).replaceAll('SEA','___ORIGIN___').replaceAll('SFO','SEA').replaceAll('___ORIGIN___','MIA');
 if(oneWay)html=html.replace('All fares shown are the total price roundtrip, per person.','Fares are for the entire one-way trip, per person.').replace("(returning?'':'<div>From</div>')","''");
 if(changed)html=html.replace("rows.at(-1)","rows[0]");
 return html.replace('</body>',`<h2 id="alert-header-nearby">${notice}</h2><script>
 const foreign=[...document.querySelectorAll('[data-index]')].filter((n,i)=>${allForeign}||i===0);
 for(const row of foreign){
  for(const text of row.querySelectorAll('[class*="AriaMessage-styles__visuallyHidden--"]'))if(text.textContent.includes('(MIA)'))text.textContent=text.textContent.replace('(MIA)','(FLL)');
  const slot=row.querySelector('[data-details-slot]');slot.dataset.html=slot.dataset.html.replaceAll('(MIA)','(FLL)');
 }
 </script></body>`);
}

test('nearby notice never authorizes a different airport or hides a malformed grid',{skip:!enabled,timeout:40000},async()=>{
 const {code}=await transform(fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage'),{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let back=false;await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:fixture(false,back)}));
  const query={origin:'MIA',destination:'SEA',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  const call=(action:string,key?:string)=>page.evaluate(({code,action,input})=>new Function(code+';return unitedSearchPage')()(action,input),{code,action,input:{query,phase:back?'return':'outbound',...(key?{key}:{})}}) as Promise<UnitedPageResult>;
  for(back of [false,true]){
   await page.goto(unitedSearchUrl(query));const result=await call('state');assert.equal(result.state,'rows');if(result.state!=='rows')throw Error('rows required');
   assert.equal(back?result.rows[0]!.destination:result.rows[0]!.origin,'FLL');
   assert.deepEqual(await call('open-details',result.rows[0]!.key),{state:'error',reason:'query-mismatch'});
   for(const mode of ['absent','hidden','malformed','duplicate','control','wrong-query','malformed-row']){
    await page.goto(unitedSearchUrl(query));await page.evaluate(mode=>{
     const notice=document.querySelector('#alert-header-nearby') as HTMLElement;
     if(mode==='absent')notice.remove();if(mode==='hidden')notice.style.display='none';
     if(mode==='malformed')notice.textContent='We may show nearby airports.';
     if(mode==='duplicate')notice.after(notice.cloneNode(true));
     if(mode==='control')notice.textContent=notice.textContent!.replace('Miami','Mia\u0001mi');
     if(mode==='wrong-query')(document.querySelector('[id="airport-autocomplete-.swap0.fromTrip"]') as HTMLInputElement).value='PDX';
     if(mode==='malformed-row')[...document.querySelectorAll('[data-index="0"] span')].find(n=>n.textContent?.startsWith('Duration '))!.textContent='Duration unavailable';
    },mode);assert.equal((await call('state')).state,'error',mode);
   }
  }
 }finally{await browser.close();}
});

for(const oneWay of [true,false])test(`packaged exact-airport search with nearby suggestions: ${oneWay?'one way':'round trip'}`,{skip:!enabled,timeout:150000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-nearby-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create('united','fixture');
  establishExtensionBinding(store.require('united','fixture'),'united','fixture',connection.extensionId,'SYNTHETICACCOUNT',{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let searches=0,selections=0,unexpected=0,allForeign=false,changed=false;const details:number[]=[],fares:number[]=[];
  await context.exposeBinding('recordDetailOpen',(_s,_back,index:number)=>details.push(index));await context.exposeBinding('recordFareOpen',(_s,_back,index:number)=>fares.push(index));await context.exposeBinding('recordSelection',()=>selections++);
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());if(u.origin!=='https://www.united.com'){unexpected++;await route.abort();return;}
   if(u.pathname==='/en/us/myunited'){await route.fulfill({contentType:'text/html',body:unitedSummaryHtml('SYNTHETICACCOUNT')+'<button>Sign out</button>'});return;}
   if(u.pathname==='/xapi/myunited/User/profile'){await route.fulfill({json:{data:{profile:{Travelers:[{MileagePlusId:'SYNTHETICACCOUNT'}]}}}});return;}
   if(u.pathname==='/en/us/fsr/choose-flights'){searches++;await route.fulfill({contentType:'text/html',body:fixture(oneWay,u.searchParams.get('idx')==='2',allForeign,changed)});return;}
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const pageCount=context.pages().length;
  const active=await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id)));
  const service=createSearchService(store,s=>({...adapterFor(s),...extensionSession('united',store,{stateRoot:state}),login:async()=>{throw Error('No synthetic auth recovery expected');},search:(q,capture)=>searchUnited(q,store,{connection:()=>connection},capture)}));
  const invoke=async(extra:string[]=[])=>{const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));try{return {code:await main(['search','--source','united','--profile','fixture','--origin','MIA','--destination','SEA','--depart','2026-11-09',...(!oneWay?['--return','2026-11-11']:[]),...extra],service),text:lines.join('\n')};}finally{console.log=log;console.error=error;}};
  const result=await invoke();assert.equal(result.code,0,result.text);assert.match(result.text,/UA1334/);assert.match(result.text,/UA5402/);assert.doesNotMatch(result.text,/UA677|FLL|SYNTHETIC/);assert.ok(details.length>0&&details.every(i=>i!==0));assert.ok(fares.length>0&&fares.every(i=>i!==0));assert.equal(selections,0);
  const before=searches,cached=await invoke(['--limit','1']);assert.equal(cached.code,0,cached.text);assert.match(cached.text,/Cached snapshot/);assert.equal(searches,before);
  if(!oneWay){
   details.length=0;fares.length=0;const selected=await invoke(['--outbound-flight','UA1334','--outbound-fare','Economy Standard']);assert.equal(selected.code,0,selected.text);assert.match(selected.text,/UA2163/);assert.doesNotMatch(selected.text,/UA2279|FLL/);assert.ok(details.every(i=>i!==0));assert.ok(fares.every(i=>i!==0));assert.equal(selections,1);
   selections=0;const foreign=await invoke(['--outbound-flight','UA677','--outbound-fare','Economy Standard']);assert.equal(foreign.code,12,foreign.text);assert.equal(selections,0);
  }
  changed=true;const altered=await invoke(['--refresh']);assert.equal(altered.code,12,altered.text);changed=false;
  allForeign=true;details.length=0;fares.length=0;const empty=await invoke(['--refresh']);assert.equal(empty.code,0,empty.text);assert.match(empty.text,/No .*match/i);assert.deepEqual(details,[]);assert.deepEqual(fares,[]);
  const emptyBefore=searches;assert.equal((await invoke()).code,0);assert.equal(searches,emptyBefore);
  assert.equal(unexpected,0);assert.equal(context.pages().length,pageCount);assert.deepEqual(await worker.evaluate(async()=>((globalThis as any).chrome.tabs.query({active:true})).then((tabs:any[])=>tabs.map(t=>t.id))),active);
  t.diagnostic(result.text);t.diagnostic('Exact route only, no foreign panel reads, selected-return route reversal, changed-grid refusal, empty capture/cache and inactive-tab cleanup verified.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
