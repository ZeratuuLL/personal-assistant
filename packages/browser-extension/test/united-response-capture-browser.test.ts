import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {unitedFixturePage} from './united-search-fixture.js';
import {unitedSummaryHtml} from './united-account-fixture.js';
import {unitedStreamWire} from './united-stream-fixture.js';
import {validUnitedSearchResult,type UnitedSearchRequest,type UnitedSearchResult} from '../src/united-search-protocol.js';

// Internal-policy regression only. No CLI/wire option or installed-package variant.
// Bundle the same function and run its real Chrome tab/document/observer operations.
test('response capture matches independent DOM capture, skips panels, and preserves selection, fallback and account boundaries',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:180000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-response-capture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  const extension=path.join(root,'extension');fs.mkdirSync(extension);
  fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Synthetic United capture regression',version:'1.0',permissions:['scripting'],host_permissions:['https://www.united.com/*'],background:{service_worker:'worker.js'}}));
  await build({stdin:{contents:`import {performUnitedSearch} from './src/united-search-flow.js';
   const original=chrome.scripting.executeScript.bind(chrome.scripting);let actions=[];
   const api={permissions:chrome.permissions,windows:chrome.windows,tabs:chrome.tabs,scripting:{executeScript:async o=>{
    if(['state','capture-details','capture-fares','select'].includes(o.args[0]))actions.push({action:o.args[0],phase:o.args[1].phase});
    const results=await original(o);
    if(o.func.name==='unitedFlightObserver'&&o.args[1]==='install'&&results[0]?.result===true)await original({...o,args:[],func:()=>window.dispatchEvent(new Event('fixture-flight-stream'))});
    return results;
   }}};
   globalThis.fixtureSearch=async(request,enabled)=>{actions=[];const result=enabled===undefined?await performUnitedSearch(request,api,new AbortController().signal):await performUnitedSearch(request,api,new AbortController().signal,120000,{useResponse:enabled});return {result,actions};};
   chrome.runtime.onInstalled.addListener(()=>{});`,resolveDir:path.resolve('packages/browser-extension'),loader:'ts'},outfile:path.join(extension,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+extension]});
  const account='SYNTHETICACCOUNT',salt='a'.repeat(64);
  let responseMode:'normal'|'bad-time'|'unbuild'|'pending'='normal',wrongAfter=false,homeVisits=0,requests=0,selections=0,unexpected=0;
  await context.exposeBinding('recordSelection',(_source,returning:boolean)=>{assert.equal(returning,false);selections++;});
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://www.united.com'){unexpected++;await route.abort();return;}
   if(['/main.13abc244ae654c5d84e3.js','/runtime.a70473fcd79962e34b8d.js'].includes(url.pathname)){await route.fulfill({contentType:'text/javascript',body:''});return;}
   if(url.pathname==='/en/us/myunited'){homeVisits++;await route.fulfill({contentType:'text/html',body:unitedSummaryHtml(wrongAfter&&homeVisits>1?'SYNTHETICWRONG':account)+'<button>Sign out</button>'});return;}
   if(url.pathname==='/xapi/myunited/User/profile'){await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{profile:{Travelers:[{MileagePlusId:wrongAfter&&homeVisits>1?'SYNTHETICWRONG':account}]}}})});return;}
   if(url.pathname==='/en/us/fsr/choose-flights'){await route.fulfill({contentType:'text/html',body:unitedFixturePage('normal',url.searchParams.get('idx')==='2',url.searchParams.get('fixtureBasic')==='true',true,responseMode!=='unbuild',true)});return;}
   if(['/api/flight/FetchSSENestedFlights','/api/flight/SelectAndFetchSSENestedFlights'].includes(url.pathname)){
    requests++;assert.equal(route.request().method(),'POST');const back=url.pathname.includes('SelectAnd');
    if(responseMode==='pending')await new Promise(resolve=>setTimeout(resolve,1500));
    let body=unitedStreamWire(back,true);if(responseMode==='bad-time')body=body.replaceAll('2026-11-09 17:23','2026-11-09 17:24');
    await route.fulfill({contentType:'text/event-stream',body});return;
   }
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const base:UnitedSearchRequest={action:'united-search',source:'united',profile:'fixture',expected:{salt,identityDigest:createHash('sha256').update(salt+'\0'+account).digest('hex')},query:{origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null}};
  const active=await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);});
  const pageCount=context.pages().length;
  const run=async(request=base,enabled?:boolean)=>{
   requests=0;selections=0;homeVisits=0;
   const value=await worker.evaluate(({request,enabled})=>(globalThis as any).fixtureSearch(request,enabled),{request,enabled}) as {result:UnitedSearchResult;actions:{action:string;phase:string}[]};
   assert.ok(validUnitedSearchResult(value.result),JSON.stringify(value.result));assert.equal(context!.pages().length,pageCount);
   assert.deepEqual(await worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);}),active);
   return value;
  };
  const captured=(result:UnitedSearchResult)=>{assert.equal(result.status,'captured',JSON.stringify(result));if(result.status!=='captured')throw Error('Expected capture');return result;};
  const normal=await run(),normalResult=captured(normal.result);assert.ok(normal.actions.some(a=>a.action==='capture-details'));assert.ok(normalResult.responseComparison?.[0]?.candidateEligible);
  const fast=await run(base,true),fastResult=captured(fast.result);assert.deepEqual(fastResult.data,normalResult.data);assert.equal(fastResult.responseComparison,undefined);
  assert.equal(fast.actions.some(a=>a.action==='capture-details'||a.action==='capture-fares'),false);assert.equal(requests,1);assert.equal(selections,0);
  const back:UnitedSearchRequest={...base,query:{...base.query,outboundFlight:'UA677',outboundFare:'Economy Basic'}};
  const domBack=await run(back),domBackResult=captured(domBack.result);
  const fastBack=await run(back,true),fastBackResult=captured(fastBack.result);assert.deepEqual(fastBackResult.data,domBackResult.data);assert.equal(fastBackResult.responseComparison,undefined);
  assert.equal(fastBack.actions.filter(a=>a.action==='capture-details').length,0);assert.deepEqual(fastBack.actions.filter(a=>a.action==='capture-fares'),[{action:'capture-fares',phase:'outbound'}]);assert.equal(selections,1);assert.equal(requests,2);
  for(const mode of ['bad-time','unbuild','pending'] as const){responseMode=mode;const fallback=await run(base,true),result=captured(fallback.result);assert.deepEqual(result.data,normalResult.data);assert.ok(fallback.actions.some(a=>a.action==='capture-details'));assert.ok(result.responseComparison?.length);assert.equal(requests,1);assert.equal(selections,0);}
  responseMode='bad-time';const mixed=await run(back,true),mixedResult=captured(mixed.result);assert.deepEqual(mixedResult.data,domBackResult.data);assert.deepEqual(mixedResult.responseComparison?.map(c=>c.phase),['outbound']);assert.equal(mixed.actions.some(a=>a.phase==='return'&&a.action==='capture-fares'),false);assert.equal(selections,1);
  responseMode='normal';wrongAfter=true;const wrong=await run(base,true);assert.deepEqual(wrong.result,{status:'account-required',account:{status:'identity-mismatch',stage:'identity',lastPageState:'unobserved'}});assert.equal('data' in wrong.result,false);assert.equal(unexpected,0);
  t.diagnostic('Same compiled flow: equal initial/return results; zero per-row panels on eligible captures; exactly one native outbound selection; whole-phase fallback; wrong-account withholding; inactive owned-tab cleanup. Synthetic regression, not live parity or speed acceptance.');
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
