import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';
import {unitedSummaryHtml} from './united-account-fixture.js';

const shell=(button:string)=>`<div class="app-components-Ciam-styles__innerContainer"><form id="login"><input type="hidden" id="username" value="REMEMBERED_OTHER"><input type="password" required><button type="submit">Sign in</button>${button}</form></div>`;
const switchButton='<button id="switch-account-button" type="button">Switch accounts</button>';

test('United account selector clicks only the exact usable same-form control without reading remembered identity',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<p>Fixture</p>'}));
  await page.goto('https://www.united.com/en/us/myunited');
  const script=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  const cases:[string,string][]=[
   [shell(switchButton),'submitted'],[shell(''),'password'],[shell(switchButton+switchButton),'password'],
   [shell(switchButton.replace('type="button"','type="submit"')),'password'],
   [shell(switchButton.replace('type="button"','disabled type="button"')),'password'],
   [shell(switchButton.replace('type="button"','aria-disabled="true" type="button"')),'password'],
   [shell(switchButton.replace('Switch accounts','Switch account')),'password'],
   [shell(switchButton.replace('type="button"','style="display:none" type="button"')),'password'],
   [shell('')+switchButton,'password'],[shell(switchButton.replace('type="button"','form="other" type="button"'))+'<form id="other"></form>','password'],
   [shell(switchButton)+'<div class="app-components-Ciam-styles__innerContainer">Other</div>','unknown'],
   [shell(switchButton)+'<input autocomplete="one-time-code">','verification-required'],
   [shell(switchButton)+'<p role="alert">Something went wrong</p>','site-error'],
   [shell(switchButton).replace('id="login"','id="login" action="https://elsewhere.invalid/"'),'unknown'],
  ];
  for(const [html,status] of cases){
   await page.setContent(html);await page.addScriptTag({content:script});
   await page.evaluate(()=>{
    (window as any).clicks=0;(window as any).submits=0;
    document.addEventListener('click',()=>{(window as any).clicks++;},{once:true});
    document.querySelector('form')!.onsubmit=e=>{e.preventDefault();(window as any).submits++;};
    Object.defineProperty(document.querySelector('#username'),'value',{get(){throw Error('Remembered identity must not be read');}});
   });
   assert.equal(await page.evaluate(()=>(window as any).fixtureAccount.accountPage('united','select-account')),status);
   assert.deepEqual(await page.evaluate(()=>({clicks:(window as any).clicks,submits:(window as any).submits})),{clicks:status==='submitted'?1:0,submits:0});
  }
 }finally{await browser.close();}
});

test('packaged United recovery replaces a remembered other account, then verifies the requested account and reuse',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-remembered-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let account:string|null=null,selected='REMEMBERED_OTHER',switches=0,identifiers=0,passwords=0,unexpected=0,missing=false;
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!=='https://www.united.com'){unexpected++;await route.abort();return;}
   if(url.pathname==='/en/us/myunited'){
    const html=account?unitedSummaryHtml(account):shell(missing?'':switchButton)+`<a href="/fixture/finish">Finish login</a><script>
     let phase='remembered';const form=document.querySelector('form');
     document.querySelector('#switch-account-button')?.addEventListener('click',async()=>{await fetch('/fixture/switch',{method:'POST'});phase='identifier';form.innerHTML='<input id="MPIDEmailField" autocomplete="username" required><button type="submit">Continue</button>';});
     form.onsubmit=async e=>{e.preventDefault();await fetch('/fixture/'+phase,{method:'POST',body:form.querySelector('input:not([type="hidden"])').value});if(phase==='identifier'){phase='password';form.innerHTML='<input type="password" required><button type="submit">Sign in</button>';}else location.href='/en/us/myunited';};
    </script>`;
    await route.fulfill({contentType:'text/html',body:html});return;
   }
   if(url.pathname==='/fixture/switch'){switches++;await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/identifier'){identifiers++;selected=request.postData()!;assert.equal(selected,'SYNTHETICREQUESTED');await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/password'){passwords++;assert.equal(selected,'SYNTHETICREQUESTED');assert.equal(request.postData(),'SYNTHETIC_PASSWORD');account=selected;await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/finish'){account='SYNTHETICREQUESTED';await route.fulfill({status:302,headers:{location:'/en/us/myunited'},body:''});return;}
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const active=()=>worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);});
  const signal=new AbortController().signal;await host.wait(signal);const pages=context.pages().length,baseline=await active();
  const expected={salt:'7'.repeat(64),identityDigest:identityDigest('7'.repeat(64),'SYNTHETICREQUESTED')};
  const request=()=>({action:'recover' as const,source:'united' as const,profile:'fixture',expected,credential:{username:'SYNTHETICREQUESTED',password:'SYNTHETIC_PASSWORD'}});
  const result=await host.run(request(),signal);assert.equal(result.status,'authenticated',JSON.stringify(result));assert.ok('passwordAttempted' in result&&result.passwordAttempted);
  assert.deepEqual({switches,identifiers,passwords,unexpected},{switches:1,identifiers:1,passwords:1,unexpected:0});
  assert.deepEqual(await active(),baseline);assert.equal(context.pages().length,pages);
  assert.deepEqual(await host.run({action:'check',source:'united',profile:'fixture',expected},signal),{status:'authenticated',verified:true});
  // A recognized remembered form without the control uses the bound human path;
  // it must not submit the remembered account's password or create another tab.
  account=null;missing=true;let ready:()=>void=()=>{},handoffs=0;const shown=new Promise<void>(r=>{ready=r;});
  const pending=host.run(request(),signal,undefined,()=>{handoffs++;ready();});
  await Promise.race([shown,pending.then(r=>{throw Error('Ended before handoff: '+JSON.stringify(r));})]);
  const page=context.pages().find(p=>p.url().includes('/myunited'))!;assert.ok(page);assert.equal(passwords,1);
  await page.getByRole('link',{name:'Finish login'}).click();const manual=await pending;assert.equal(manual.status,'authenticated',JSON.stringify(manual));
  assert.ok('passwordAttempted' in manual&&!manual.passwordAttempted);assert.equal(handoffs,1);assert.equal(passwords,1);assert.equal(unexpected,0);assert.equal(context.pages().length,pages);
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
