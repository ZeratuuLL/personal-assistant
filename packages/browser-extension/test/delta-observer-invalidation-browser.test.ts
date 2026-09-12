import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {offersPayload,searchPayload} from './delta-search-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';
test('Delta first-page currency evidence is invalidated by later conflicts and ignores removed observers',{skip:!enabled,timeout:60000},async()=>{
 const code=(await transform(fs.readFileSync(new URL('../src/delta-search-page.ts',import.meta.url),'utf8').replaceAll('export async function','async function').replaceAll('export function','function'),{loader:'ts',minify:true,target:'chrome120'})).code;
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 let release:(()=>void)|undefined;
 try{
  const page=await browser.newPage();let variant='normal',responseCount=0;
  await page.route('**/*',async route=>{
   if(route.request().url()==='https://www.delta.com/flightsearch/search-results'){await route.fulfill({contentType:'text/html',body:'<p>Synthetic search</p>'});return;}
   const payload=offersPayload();responseCount++;
   if(variant==='cad')payload.data.gqlSearchOffers.offerDataList.pricingOptions[0]!.pricingOptionDetail.currencyCode='CAD';
   if(variant==='malformed')(payload.data.gqlSearchOffers.gqlOffersSets[0]!.trips[0] as any).originAirportCode='INVALID';
   if(variant==='delayed')await new Promise<void>(resolve=>{release=resolve;});
   await route.fulfill({json:payload});
  });
  const observe=(action:string)=>page.evaluate(({code,action})=>new Function(code+';return deltaSearchObserver')()('delta',action),{code,action});
  const send=async(change?:string)=>{const body=searchPayload();if(change==='mode')body.variables.offerSearchCriteria.offersCriteria.pricingCriteria.priceableIn=['MILES'];if(change==='query')body.variables.offerSearchCriteria.offersCriteria.flightRequestCriteria.searchOriginDestination[0]!.departureLocalTs='2026-11-10T00:00:00';return page.evaluate(body=>fetch('https://offer-api-prd.delta.com/prd/rm-offer-gql',{method:'POST',body:JSON.stringify(body)}).then(r=>r.text()),body);};
  const settle=async(state:string)=>{for(let i=0;i<50;i++){const result=await observe('read');if(result.state===state)return result;await new Promise(r=>setTimeout(r,20));}assert.fail('Observer did not reach '+state);};
  for(const change of ['normal','cad','malformed','mode','query']){
   variant='normal';await page.goto('https://www.delta.com/flightsearch/search-results');await observe('install');await send();const first=await settle('captured');
   variant=change;await send(change);
   if(change==='normal')assert.deepEqual(await settle('captured'),first);else await settle(change==='mode'||change==='query'?'query-mismatch':'invalid-response');
   variant='normal';await send();if(change!=='normal')assert.notEqual((await observe('read')).state,'captured','Invalidation stays latched');await observe('remove');
  }
  await page.goto('https://www.delta.com/flightsearch/search-results');await observe('install');variant='delayed';const pending=send();
  for(let i=0;i<50&&!release;i++)await new Promise(r=>setTimeout(r,20));assert.ok(release);await observe('remove');await observe('install');release!();await pending;await new Promise(r=>setTimeout(r,100));assert.equal((await observe('read')).state,'watching');assert.ok(responseCount>0);
 }finally{release?.();await browser.close();}
});
