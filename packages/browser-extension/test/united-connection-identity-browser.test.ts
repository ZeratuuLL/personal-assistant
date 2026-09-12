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
// Two public MIA–SEA summaries shared endpoints, clock times, total duration and
// stop count, but showed ORD/DEN layovers of 85/57 versus 61/81 minutes.
function fixture(oneWay:boolean,back=false,changed=false){
 let html=unitedFixturePage('normal',back,false);
 if(oneWay)html=html.replace('All fares shown are the total price roundtrip, per person.','Fares are for the entire one-way trip, per person.').replace("(returning?'':'<div>From</div>')","''");
 if(back)html=html.replace('Displaying 2 of 2','Displaying 3 of 3');
 const msg=(s:string)=>'<span class="AriaMessage-styles__visuallyHidden--observed">'+s+'</span>';
 const summary=(i:number)=>'<div class="FlightBaseCard-styles__flightHeaderRight--observed">2 STOPS</div>'+msg('Origin City ('+(back?'SFO':'SEA')+')')+msg('Destination City ('+(back?'SEA':'SFO')+')')+msg('Departing at 9:17 AM')+msg('Arriving at 9:19 PM')+msg('Duration 12 hours and 2 minutes')+'<div class="FlightBaseCard-styles__stopSection--observed"><span class="FlightBaseCard-styles__bold--observed" aria-hidden="true">ORD</span>'+msg(i===1?'1 hours and 25 minutes':'1 hours and 1 minutes')+'<span class="FlightBaseCard-styles__bold--observed" aria-hidden="true">DEN</span>'+msg(i===1?'57 minutes':'1 hours and 21 minutes')+'</div><button data-details aria-label="Details for the flight: connection '+i+'" aria-expanded="false">Details</button>';
 // Selected-outbound control deliberately identifies every exact-route row
 // from details. Supply real three-segment fixture structure for that path;
 // initial nonstop searches and the return phase skip these panels entirely.
 const detail=(i:number)=>{
  const airports=[back?'SFO':'SEA','ORD','DEN',back?'SEA':'SFO'];
  const times=i===1?[['9:17 AM','2:17 PM'],['3:42 PM','5:52 PM'],['6:49 PM','9:19 PM']]:[['9:17 AM','2:17 PM'],['3:18 PM','5:28 PM'],['6:49 PM','9:19 PM']];
  return '<div role="list" class="FlightDetailCard-styles__segments--observed">'+times.map((time,j)=>'<div>'+(j?msg('Connection: '+(j===1?(i===1?'1 hours and 25 minutes':'1 hours and 1 minutes'):(i===1?'57 minutes':'1 hours and 21 minutes'))):'')+'<div class="FlightDetailCard-styles__detailflightInfo--observed">'+msg('Origin City ('+airports[j]+')')+msg('Destination City ('+airports[j+1]+')')+msg('Departing at '+time[0])+msg('Arriving at '+time[1])+msg('Duration '+['3 hours','3 hours and 10 minutes','3 hours and 30 minutes'][j])+msg('Flight number UA '+(700+i*10+j)+'. Aircraft Synthetic aircraft')+'</div></div>').join('')+'</div>';
 };
 html=html.replace('<script>',`<script>
 if(${back}){const clone=document.querySelector('[data-index="1"]').cloneNode(true);clone.dataset.index='2';document.querySelector('[data-index="1"]').after(clone);}
 const summaries=${JSON.stringify([summary(1),summary(2)])},connectionDetails=${JSON.stringify([detail(1),detail(2)])};
 for(let i=1;i<=2;i++){document.querySelector('[data-index="'+i+'"] [class*="FlightBaseCard-styles__flightBaseCardContainer--"]').innerHTML=summaries[i-1];document.querySelector('[data-index="'+i+'"] [data-details-slot]').dataset.html=connectionDetails[i-1];}
 </script><script>`);
 if(changed)html=html.replace('</body>',`<script>const first=document.querySelector('[data-index="0"] [data-details]'),original=first.onclick;first.onclick=()=>{document.querySelector('[data-index="2"] [class*="FlightBaseCard-styles__stopSection--"] [class*="AriaMessage-styles__visuallyHidden--"]').textContent='2 hours';original();};</script></body>`);
 return html;
}

test('connection summary identifies colliding rows and keeps ambiguity/malformed guards',{skip:!enabled,timeout:40000},async()=>{
 const {code}=await transform(fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage'),{loader:'ts',minify:true,target:'chrome120'});
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let back=false;await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:fixture(false,back)}));
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  const call=(action:string,key?:string)=>page.evaluate(({code,action,input})=>new Function(code+';return unitedSearchPage')()(action,input),{code,action,input:{query,phase:back?'return':'outbound',...(key?{key}:{})}}) as Promise<UnitedPageResult>;
  for(back of [false,true]){
   await page.goto(unitedSearchUrl(query));const result=await call('state');assert.equal(result.state,'rows');if(result.state!=='rows')throw Error('rows required');
   assert.equal(result.rows.length,3);assert.equal(JSON.parse(result.rows[0]!.key).length,9);assert.deepEqual(JSON.parse(result.rows[1]!.key)[9],[['ORD',85],['DEN',57]]);assert.deepEqual(JSON.parse(result.rows[2]!.key)[9],[['ORD',61],['DEN',81]]);
   assert.deepEqual(await call('open-details',result.rows[2]!.key),{state:'acted'});assert.equal(await page.locator('[data-index="2"] [data-details]').getAttribute('aria-expanded'),'true');assert.equal(await page.locator('[data-index="1"] [data-details]').getAttribute('aria-expanded'),'false');
   for(const mode of ['duplicate','absent','multiple','count','airport','duration','zero','changed','reordered']){
    await page.goto(unitedSearchUrl(query));await page.evaluate(mode=>{
     const sections=[...document.querySelectorAll('[class*="FlightBaseCard-styles__stopSection--"]')];const s=sections[1]!;
     if(mode==='duplicate')s.innerHTML=sections[0]!.innerHTML;
     if(mode==='absent')sections.forEach(n=>n.remove());
     if(mode==='multiple')s.after(s.cloneNode(true));
     if(mode==='count')s.lastElementChild!.remove();
     if(mode==='airport')s.firstElementChild!.textContent='INVALID';
     if(mode==='duration')s.lastElementChild!.textContent='pending';
     if(mode==='zero')s.lastElementChild!.textContent='0 minutes';
     if(mode==='changed')s.lastElementChild!.textContent='82 minutes';
     if(mode==='reordered'){const nodes=[...s.children];s.replaceChildren(nodes[2]!,nodes[3]!,nodes[0]!,nodes[1]!);}
    },mode);
    if(mode==='changed'||mode==='reordered')assert.deepEqual(await call('open-details',result.rows[2]!.key),{state:'error',reason:'query-mismatch'});
    else {const state=await call('state');assert.equal(state.state,'error',mode);if(mode==='duplicate'||mode==='absent')assert.deepEqual(state,{state:'error',reason:'results-duplicate-rows'});}
   }
  }
 }finally{await browser.close();}
});

for(const oneWay of [true,false])test(`ordinary nonstop search ignores distinct colliding connections: ${oneWay?'one way':'round trip'}`,{skip:!enabled,timeout:110000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-connections-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state),store=new ProfileStore(path.join(root,'profiles'));store.create('united','fixture');
  establishExtensionBinding(store.require('united','fixture'),'united','fixture',connection.extensionId,'SYNTHETICACCOUNT',{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let searches=0,changed=false,selections=0;const details:number[]=[],fares:number[]=[];
  await context.exposeBinding('recordDetailOpen',(_s,_back,index:number)=>details.push(index));await context.exposeBinding('recordFareOpen',(_s,_back,index:number)=>fares.push(index));await context.exposeBinding('recordSelection',()=>selections++);
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin!=='https://www.united.com'){await route.abort();return;}
   if(u.pathname==='/en/us/myunited'){await route.fulfill({contentType:'text/html',body:unitedSummaryHtml('SYNTHETICACCOUNT')+'<button>Sign out</button>'});return;}
   if(u.pathname==='/xapi/myunited/User/profile'){await route.fulfill({json:{data:{profile:{Travelers:[{MileagePlusId:'SYNTHETICACCOUNT'}]}}}});return;}
   if(u.pathname==='/en/us/fsr/choose-flights'){searches++;await route.fulfill({contentType:'text/html',body:fixture(oneWay,u.searchParams.get('idx')==='2',changed)});return;}
   await route.abort();
  });
  await (context.serviceWorkers()[0]??context.waitForEvent('serviceworker'));const pageCount=context.pages().length;
  const service=createSearchService(store,s=>({...adapterFor(s),...extensionSession('united',store,{stateRoot:state}),login:async()=>{throw Error('No synthetic auth recovery expected');},search:(q,capture)=>searchUnited(q,store,{connection:()=>connection},capture)}));
  const invoke=async(extra:string[]=[])=>{const lines:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>lines.push(v.join(' '));try{return {code:await main(['search','--source','united','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-09',...(!oneWay?['--return','2026-11-11']:[]),'--stops','=0',...extra],service),text:lines.join('\n')};}finally{console.log=log;console.error=error;}};
  const result=await invoke();assert.equal(result.code,0,result.text);assert.match(result.text,/UA677/);assert.doesNotMatch(result.text,/UA1334|UA5402/);assert.ok(details.length>0&&[...details].every(i=>i===0));assert.ok(fares.length>0&&fares.every(i=>i===0));assert.equal(selections,0);
  const before=searches;const cached=await invoke();assert.equal(cached.code,0);assert.match(cached.text,/Cached snapshot/);assert.equal(searches,before);
  if(!oneWay){details.length=0;fares.length=0;const selected=await invoke(['--outbound-flight','UA677','--outbound-fare','Economy Standard']);assert.equal(selected.code,0,selected.text);assert.match(selected.text,/UA2279/);assert.ok(details.includes(1)&&details.includes(2),'Existing selected-outbound control identifies each flight from details');assert.ok(fares.every(i=>i===0));assert.equal(selections,1);}
  changed=true;const altered=await invoke(['--refresh']);assert.equal(altered.code,12,altered.text);assert.equal(context.pages().length,pageCount);
  t.diagnostic('Initial nonstop capture opens no connecting panels; selected control reads identities but no connecting fares; cache, return and changed-summary refusal verified.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
