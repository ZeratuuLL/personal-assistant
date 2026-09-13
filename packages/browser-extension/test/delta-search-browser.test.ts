import {searchWithRecovery} from '../../flight-harness/src/search-recovery.js';
import {withDiagnostics,reportFailure} from '../../flight-harness/src/diagnostics.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {captureDeltaSearch} from '../../flight-harness/src/providers/delta-search.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {validDeltaCapture} from '../src/delta-search-protocol.js';
import {offersPayload,searchPayload,searchForm,deltaQuery} from './delta-search-fixture.js';

test('packaged Delta search verifies the account and form, captures only correlated flight fields, and closes its inactive tab',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:180000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-search-browser-'));let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state);const store=new ProfileStore(path.join(root,'profiles'));store.create('delta','fixture');
  establishExtensionBinding(store.require('delta','fixture'),'delta','fixture',connection.extensionId,'SYNTHETIC_ACCOUNT',{passwordAttempted:true});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let mode='fetch',submissions=0,homeVisits=0,account:string|null='SYNTHETIC_ACCOUNT';const unexpected:string[]=[];
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.href==='https://offer-api-prd.delta.com/prd/rm-offer-gql'){
    const headers={'access-control-allow-origin':'https://www.delta.com','access-control-allow-headers':'content-type','access-control-allow-methods':'POST,OPTIONS'};
    if(request.method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
    submissions++;if(mode==='after-mismatch')account='SYNTHETIC_WRONG';const data=offersPayload();
    if(mode==='malformed')(data.data.gqlSearchOffers.gqlOffersSets[0]!.trips[0] as any).originAirportCode='PRIVATE_SENTINEL';
    if(mode==='oversized'){await route.fulfill({headers,contentType:'application/json',body:JSON.stringify({padding:'x'.repeat(2000001)})});return;}
    await route.fulfill({headers,contentType:'application/json',body:mode==='provider'?JSON.stringify({errors:[{message:'PRIVATE_SENTINEL'}]}):JSON.stringify(data)});return;
   }
   if(url.origin!=='https://www.delta.com'){unexpected.push('origin');await route.abort();return;}
   if(url.pathname==='/'){
    homeVisits++;await route.fulfill({contentType:'text/html',body:account?'<button>Sign out</button>':'<idp-login><div id="mach-core-login-button-container"><button id="login-trigger" role="button" data-acdl-name="log in" aria-label="Log In, opens in new popup">Log In</button></div></idp-login>'});return;
   }
   if(url.pathname==='/login/login/getDashBrdData'){
    const home=request.headers().referer==='https://www.delta.com/';
    await route.fulfill({status:home?200:401,contentType:'application/json',body:JSON.stringify(home&&account?{loggedIn:true,smNumber:account,secret:'PRIVATE_SENTINEL'}:{})});return;
   }
   if(url.pathname==='/flightsearch/book-a-flight'){
    assert.equal(url.searchParams.get('originCity'),'SEA');assert.equal(url.searchParams.get('returnDate'),'11/11/2026');
    await route.fulfill({contentType:'text/html',body:searchForm.replace('<button>Sign out</button>','')+`<script>document.querySelector('#findFilghtsCta').onclick=()=>location.href='/flightsearch/search-results';</script>`});return;
   }
   if(url.pathname==='/flightsearch/search-results'){
    const payload=searchPayload();if(mode==='mismatch')payload.variables.offerSearchCriteria.offersCriteria.flightRequestCriteria.searchOriginDestination[0]!.departureLocalTs='2027-11-09T00:00:00';
    if(mode==='miles')payload.variables.offerSearchCriteria.offersCriteria.pricingCriteria.priceableIn=['MILES'];
    const body=JSON.stringify(JSON.stringify(payload)),endpoint=JSON.stringify('https://offer-api-prd.delta.com/prd/rm-offer-gql');
    const operation=mode==='xhr'?`const x=new XMLHttpRequest();x.open('POST',${endpoint});x.setRequestHeader('content-type','application/json');x.onload=()=>document.title='website-read-'+JSON.parse(x.responseText).data.gqlSearchOffers.gqlOffersSets.length;x.send(${body});`:
     `fetch(${mode==='request'?`new Request(${endpoint},{method:'POST',headers:{'content-type':'application/json'},body:${body}})`: `${endpoint},{method:'POST',headers:{'content-type':'application/json'},body:${body}}`}).then(r=>r.json()).then(()=>document.title='website-read');`;
    await route.fulfill({contentType:'text/html',body:`<p>Search results</p><script>setTimeout(()=>{${operation}},600);</script>`});return;
   }
   unexpected.push('path');await route.abort();
  });
  const service=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const baseline=await service.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);});const count=context.pages().length;
  const run=()=>captureDeltaSearch('fixture',deltaQuery,store,{connection:()=>connection});
  t.diagnostic(`Synthetic request: Delta / fixture; ${deltaQuery.origin}–${deltaQuery.destination}, depart ${deltaQuery.depart}, return ${deltaQuery.returnDate}, ${deltaQuery.adults} adult, cash.`);
  for(const variant of ['fetch','xhr','request']){
   mode=variant;const homesBefore=homeVisits;const data=await run();assert.equal(homeVisits,homesBefore+2);assert.ok(validDeltaCapture(data));assert.equal(data.offers[0]?.trips[0]?.segments[0]?.flightNumber,'111');assert.equal(data.offers[0]?.fares[0]?.prices[0]?.amount,212);
   if(variant==='fetch'){const trip=data.offers[0]!.trips[0]!,segment=trip.segments[0]!,fare=data.offers[0]!.fares[0]!;t.diagnostic(`Synthetic captured flight: ${segment.marketingCarrier}${segment.flightNumber} ${trip.origin} ${trip.departure} → ${trip.destination} ${trip.arrival}; ${trip.stops} stops; ${fare.brandCodes.join(', ')}; API amount ${fare.prices[0]!.label} ${data.currencyCodes.join(', ')} (price basis/scope unverified).`);}
   assert.doesNotMatch(JSON.stringify(data),/PRIVATE_SENTINEL|SYNTHETIC_ACCOUNT|offerId|solutionId|sender/);assert.equal(context.pages().length,count);
  }
  for(const [variant,reason] of [['provider','provider-error'],['malformed','invalid-response'],['mismatch','query-mismatch'],['oversized','capture-too-large'],['miles','query-mismatch']] as const){
   mode=variant;const before=submissions;
   await withDiagnostics(async()=>{
    let error:unknown;try{await run();}catch(e){error=e;}assert.ok(error);assert.equal((error as {code:string}).code,'UNEXPECTED_RESPONSE');
    const report=reportFailure(error,{source:'delta',profile:'fixture',operation:'search'},root);assert.ok(report.logPath);const safe=fs.readFileSync(report.logPath,'utf8');
    assert.ok(JSON.parse(safe).events.some((e:{step:string})=>e.step==='delta-search-'+reason));assert.doesNotMatch(safe,/PRIVATE_SENTINEL|SYNTHETIC_ACCOUNT/);
   });
   assert.equal(submissions,before+1);assert.equal(context.pages().length,count);t.diagnostic('Refused '+variant+': '+reason+'; no credential retry; no flight result returned.');
  }
  mode='after-mismatch';account='SYNTHETIC_ACCOUNT';const beforeMismatch=submissions;await assert.rejects(run(),{code:'IDENTITY_MISMATCH'});assert.equal(submissions,beforeMismatch+1);t.diagnostic('Refused account change after capture: IDENTITY_MISMATCH; flight result withheld.');
  account='SYNTHETIC_WRONG';const before=submissions;await assert.rejects(run(),{code:'IDENTITY_MISMATCH'});assert.equal(submissions,before);t.diagnostic('Refused wrong account: IDENTITY_MISMATCH; no flight request sent.');
  mode='fetch';account=null;let recoveries=0;
  const resumed=await searchWithRecovery({provider:'delta',profile:'fixture',...deltaQuery,children:0,points:false},{search:run,login:async(profile,options)=>{assert.equal(profile,'fixture');assert.equal(options?.allowEnrollment,false);recoveries++;account='SYNTHETIC_ACCOUNT';}},()=>{});
  assert.ok(validDeltaCapture(resumed));assert.equal(recoveries,1);t.diagnostic('Session-unconfirmed recovery: one synthetic credential-recovery callback; original search resumed; final homepage account verified.');
  assert.equal(context.pages().length,count);assert.deepEqual(await service.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);}),baseline);assert.deepEqual(unexpected,[]);t.diagnostic('Privacy and cleanup: private fields omitted; owned tabs closed; active tab unchanged.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
