import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {transform} from 'esbuild';
import {diagnoseUnitedSummary} from '../src/united-account-summary.js';
import type {AccountTab} from '../src/account-tabs.js';

test('summary observation is bounded and does not convert a Sign out button into identity',async()=>{
 let calls=0;
 const owned={ready:async()=>{},run:async(_world:string,fn:Function)=>{calls++;return fn.name==='unitedAccountSummaryIdentity'?{state:'unavailable'}:{state:'signed-in',formShape:null};}} as unknown as AccountTab;
 const result=await diagnoseUnitedSummary(owned,new AbortController().signal,1100);
 assert.deepEqual(result,{lastPageState:'unknown',readyOutcome:'ready',failureCause:'contract-unobserved',formShape:null,observation:null});assert.ok(calls>0);
 const before=calls;await new Promise(r=>setTimeout(r,450));assert.equal(calls,before);
});
test('summary observation returns recognized verification and keeps identity private',async()=>{
 for(const state of ['identifier','password','verification-required'] as const){
  const owned={ready:async()=>{},run:async(_world:string,fn:Function)=>fn.name==='unitedAccountSummaryIdentity'?{state:'unavailable'}:{state,formShape:null}} as unknown as AccountTab;
  const result=await diagnoseUnitedSummary(owned,new AbortController().signal);
  assert.equal(result.lastPageState,state);assert.equal(result.failureCause,state==='verification-required'?state:null);
 }
 const controller=new AbortController();controller.abort();
 const result=await diagnoseUnitedSummary({} as AccountTab,controller.signal);assert.equal(result.failureCause,'cancelled');
});
test('summary observation caps a hung read and cannot start more injections afterward',async()=>{
 let calls=0;
 const owned={ready:()=>new Promise<void>(()=>{}),run:async()=>{calls++;throw Error('PRIVATE');}} as unknown as AccountTab;
 const started=Date.now(),result=await diagnoseUnitedSummary(owned,new AbortController().signal,1100);
 assert.ok(Date.now()-started<2000);assert.equal(result.failureCause,'contract-unobserved');assert.equal(calls,0);
});
test('United account summary accepts only the public scoped full-number DOM contract',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();
  const source=fs.readFileSync(new URL('../src/united-account-summary.ts',import.meta.url),'utf8').split('export async function observeUnitedSummary')[0]!.replace(/^import .*;\n/gm,'').replace('export function','function');
  const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
  const inspect=()=>page.evaluate(fn=>(0,eval)(fn+';unitedAccountSummaryIdentity')(),code);
  const p='app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__';
  const full='<div class="'+p+'accountSummaryContainer--rotating"><h3 class="'+p+'accountNumberHeading--heading">ACCOUNT</h3><div class="'+p+'mpNumber--number"><span hidden>MileagePlus Number</span>AB123456<div>Card badge</div></div></div>';
  let content=full;
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:content}));
  const load=()=>page.goto('https://www.united.com/en/us/myunited');
  await load();assert.deepEqual(await inspect(),{state:'authenticated',identity:'AB123456'});
  for(const invalid of [
   full+full,
   full.replace('AB123456','AB***456'),
   full.replace('AB123456','<span>AB123456</span>'),
   full.replace('AB123456','AB123456<span></span>CD654321'),
   full.replace('AB123456',''),
   full.replace('ACCOUNT','MEMBER'),
   full.replace('<h3','<h4').replace('</h3>','</h4>'),
   full.replace('mpNumber--number','otherNumber--number'),
   full.replace('mpNumber--number"','mpNumber--number" style="display:none"'),
   full.replace('</h3>','</h3><h3 class="'+p+'accountNumberHeading--duplicate">ACCOUNT</h3>'),
   full+'<div class="app-components-Ciam-styles__innerContainer">Sign in</div>',
   full+'<input id="MPIDEmailField">',full+'<input type="password">',full+'<input autocomplete="one-time-code">',
   '<header>Welcome AB123456</header><button>Sign out</button>',
  ]){content=invalid;await load();assert.deepEqual(await inspect(),{state:'unavailable'});}
  content=full;await page.goto('https://www.united.com/en/us/');assert.deepEqual(await inspect(),{state:'unavailable'});
  await page.goto('https://example.com/en/us/myunited');assert.deepEqual(await inspect(),{state:'unavailable'});
 }finally{await browser.close();}
});
