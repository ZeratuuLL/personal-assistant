import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {unitedSearchUrl,type UnitedPageResult} from '../src/united-search-protocol.js';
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
