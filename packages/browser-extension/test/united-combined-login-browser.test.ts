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

const outer='app-components-Ciam-styles__innerContainer--fixture';
const section='app-components-Ciam-Password-styles__container--fixture';
const display='app-components-Ciam-MPDisplay-styles__mpSwitch--fixture';
const username='<input id="MPNumber" autocomplete="username" maxlength="11" required>';
const password='<input type="password" autocomplete="current-password" required>';
const submit='<button type="submit">Sign in</button>';
const switchButton='<button id="switch-account-button" type="button">Switch accounts</button>';
const form=(user=true)=>`<form id="login">${user?username:''}${password}${submit}</form>`;
const shell=(user=true,remembered=false)=>`<div class="${outer}"><section class="${section}">${remembered?`<div class="${display}"><input id="username" type="hidden" value="OTHER002">${switchButton}</div>`:''}${form(user)}</section></div>`;
const options={skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:45000};

test('United combined form and outside switch obey the published component boundaries',options,async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'Fixture'}));await page.goto('https://www.united.com/en/us/myunited');
  const script=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  const prepare=async(html:string)=>{
   await page.setContent(html);await page.addScriptTag({content:script});
   await page.evaluate(()=>{
    (window as any).fills=0;(window as any).clicks=0;(window as any).submits=0;
    document.oninput=()=>{(window as any).fills++;};document.onclick=()=>{(window as any).clicks++;};
    document.onsubmit=e=>{e.preventDefault();(window as any).submits++;};
    const hidden=document.querySelector('#username');if(hidden)Object.defineProperty(hidden,'value',{get(){throw Error('Remembered username read');}});
   });
  };
  const action=(name:string,credential?:{username:string;password:string})=>page.evaluate(({name,credential})=>(window as any).fixtureAccount.accountPage('united',name,credential),{name,credential});
  const counts=()=>page.evaluate(()=>({fills:(window as any).fills,clicks:(window as any).clicks,submits:(window as any).submits}));
  for(const [html,state] of [
   [shell(),'credentials'],[shell().replace('maxlength="11"','maxlength="12"'),'unknown'],
   [shell().replace('autocomplete="username"','autocomplete="off"'),'unknown'],
   [shell().replace(' required',' readonly required'),'unknown'],[shell().replace(' required',' disabled required'),'unknown'],
   [shell().replace(username,username+username),'unknown'],[shell().replace(username,username+'<input id="MPIDEmailField">'),'unknown'],
   [shell().replace(password,''),'unknown'],[shell().replace(password,password+'<input type="email">'),'unknown'],
   [shell().replace('id="login"','id="login" action="https://elsewhere.invalid/"'),'unknown'],
   [shell().replace('id="MPNumber"','id="MPNumber" form="other"')+'<form id="other"></form>','unknown'],
   [shell().replace(section,'unknown-section'),'unknown'],[shell()+`<div class="${outer}"></div>`,'unknown'],
   [shell().replace(password,password+'<input autocomplete="new-password" type="password">'),'unknown'],
   [shell()+'<input autocomplete="one-time-code">','verification-required'],[shell()+'<p role="alert">Something went wrong</p>','site-error'],
  ]){await prepare(html!);assert.equal(await action('inspect'),state);await action('password',{username:'REQ00001',password:'SYNTHETIC_PASSWORD'});assert.equal((await counts()).submits,state==='credentials'?1:0);}
  for(const id of ['','short77','TOOLONG000000','NINE00000','BAD*0001','synthetic@example.invalid']){
   await prepare(shell());assert.equal(await action('password',{username:id,password:'SYNTHETIC_PASSWORD'}),'credential-field-unusable');
   assert.deepEqual(await counts(),{fills:0,clicks:0,submits:0});
  }
  for(const id of ['REQ00001','REQ00000001']){
   await prepare(shell());assert.equal(await action('password',{username:id,password:'SYNTHETIC_PASSWORD'}),'submitted');
   assert.deepEqual(await counts(),{fills:2,clicks:1,submits:1});
  }
  for(const [html,expected] of [
   [shell(false,true),'submitted'],[shell(false,true).replace(display,'wrong-display'),'password'],
   [shell(false,true).replace(password,password+'<input type="text">'),'password'],
   [shell(false,true).replace(section,'wrong-section'),'password'],
   [shell(false,true).replace(switchButton,switchButton+switchButton),'password'],
   [shell(false,true).replace('type="button"','disabled type="button"'),'password'],
   [shell(false,true).replace('type="button"','aria-disabled="true" type="button"'),'password'],
   [shell(false,true).replace('type="button"','form="login" type="button"'),'password'],
   [shell(false,true).replace(switchButton,'')+switchButton,'password'],
   [shell(false,true).replace('type="button"','type="submit"'),'password'],
   [shell(false,true).replace(form(false),form(false)+form(false)),'unknown'],
  ]){await prepare(html!);assert.equal(await action('select-account'),expected);assert.deepEqual(await counts(),{fills:0,clicks:expected==='submitted'?1:0,submits:0});}
  // A React input handler replacing the inspected form must prevent password fill.
  await prepare(shell());await page.evaluate(()=>document.querySelector('#MPNumber')!.addEventListener('input',()=>{document.querySelector('form')!.remove();}));
  assert.equal(await action('password',{username:'REQ00001',password:'SYNTHETIC_PASSWORD'}),'unknown');assert.deepEqual(await counts(),{fills:1,clicks:0,submits:0});
 }finally{await browser.close();}
});

test('packaged United combined recovery selects requested account, checks identity, reuses it and rejects incompatible identifiers',
 {...options,timeout:90000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-combined-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined,host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const stateRoot=path.join(root,'state'),prepared=await install(stateRoot);host=await createAccountHost(readDeviceConnection(stateRoot));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let mode='remembered',account:string|null=null,switches=0,submissions=0,unexpected=0;
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());if(url.origin!=='https://www.united.com'){unexpected++;await route.abort();return;}
   if(url.pathname==='/en/us/myunited'){
    const body=account?unitedSummaryHtml(account):shell(mode!=='remembered',mode==='remembered')+`<a href="/fixture/finish">Finish login</a><script>
     const hidden=document.querySelector('#username');if(hidden)Object.defineProperty(hidden,'value',{get(){throw Error('Hidden username read');}});
     document.querySelector('#switch-account-button')?.addEventListener('click',async()=>{await fetch('/fixture/switch',{method:'POST'});document.querySelector('.${display}').remove();document.querySelector('form').insertAdjacentHTML('afterbegin',${JSON.stringify(username)});});
     document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/fixture/credentials',{method:'POST',body:JSON.stringify({username:document.querySelector('#MPNumber').value,password:document.querySelector('input[type=password]').value})});location.href='/en/us/myunited';};
    </script>`;
    await route.fulfill({contentType:'text/html',body});return;
   }
   if(url.pathname==='/fixture/finish'){account='REQ00001';await route.fulfill({status:302,headers:{location:'/en/us/myunited'},body:''});return;}
   if(url.pathname==='/fixture/switch'){switches++;await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/credentials'){
    submissions++;assert.deepEqual(JSON.parse(req.postData()!),{username:'REQ00001',password:'SYNTHETIC_PASSWORD'});account=mode==='wrong'?'OTHER002':'REQ00001';await route.fulfill({body:'ok'});return;
   }
   unexpected++;await route.abort();
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const active=()=>worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);});
  const signal=new AbortController().signal;await host.wait(signal);const pages=context.pages().length,baseline=await active();
  const expected={salt:'4'.repeat(64),identityDigest:identityDigest('4'.repeat(64),'REQ00001')};
  const recover=(username='REQ00001',proof:typeof expected|null=expected,onReady?:()=>void)=>host!.run({action:'recover',source:'united',profile:'fixture',expected:proof,credential:{username,password:'SYNTHETIC_PASSWORD'}},signal,undefined,onReady);
  for(const m of ['remembered','combined','wrong']){
   mode=m;account=null;const before=submissions,result=await recover();
   assert.equal(result.status,m==='wrong'?'identity-mismatch':'authenticated',JSON.stringify(result));assert.ok('passwordAttempted' in result&&result.passwordAttempted);assert.equal(submissions,before+1);
   assert.deepEqual(await active(),baseline);assert.equal(context.pages().length,pages);
   if(m!=='wrong')assert.deepEqual(await host.run({action:'check',source:'united',profile:'fixture',expected},signal),{status:'authenticated',verified:true});
  }
  mode='combined';account=null;const before=submissions,refused=await recover('synthetic@example.invalid',null);
  assert.equal(refused.status,'credential-field-unusable',JSON.stringify(refused));assert.ok('passwordAttempted' in refused&&!refused.passwordAttempted);assert.equal(submissions,before);
  let ready:()=>void=()=>{},handoffs=0;const shown=new Promise<void>(r=>{ready=r;});
  const pending=recover('synthetic@example.invalid',expected,()=>{handoffs++;ready();});
  await Promise.race([shown,pending.then(result=>{throw Error('Ended before human fallback: '+JSON.stringify(result));})]);
  assert.equal(submissions,before);const humanPage=context.pages().find(p=>p.url().includes('/myunited'))!;
  await humanPage.getByRole('link',{name:'Finish login'}).click();const human=await pending;
  assert.equal(human.status,'authenticated',JSON.stringify(human));assert.ok('passwordAttempted' in human&&!human.passwordAttempted);assert.equal(handoffs,1);assert.equal(submissions,before);
  assert.equal(switches,1);assert.equal(unexpected,0);assert.equal(context.pages().length,pages);
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
