import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';
import {unitedSummaryHtml} from './united-account-fixture.js';
import type {AccountProof,AccountResult,AccountCheck} from '../src/account-protocol.js';

test('United protected account route selects A/B/A, opens a hidden native sign-out once, and refuses mismatches',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:90000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-account-selection-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let account:string|null=null,selected='',passwords=0,signouts=0,menus=0,unexpected=0,wrong=false;
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!=='https://www.united.com'){unexpected++;await route.abort();return;}
   if(url.pathname==='/en/us/myunited'){
    const signed=account?unitedSummaryHtml(account)+`<header><button aria-expanded="false">Hi fixture</button></header><script>document.querySelector('header button').onclick=async function(){this.setAttribute('aria-expanded','true');await fetch('/fixture/menu',{method:'POST'});document.querySelector('header').insertAdjacentHTML('beforeend','<button id="logout">Sign out</button>');document.querySelector('#logout').onclick=()=>fetch('/fixture/logout',{method:'POST'}).then(()=>location.href='/en/us/myunited');};</script>`:
    `<div class="app-components-Ciam-styles__innerContainer"><form><input id="MPIDEmailField" required><button>Continue</button></form></div><script>let phase='identifier';document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/fixture/'+phase,{method:'POST',body:document.querySelector('input').value});if(phase==='identifier'){phase='password';document.querySelector('form').innerHTML='<input type="password" autocomplete="current-password" required><button>Continue</button>';}else location.href='/en/us/myunited';};</script>`;
    await route.fulfill({contentType:'text/html',body:signed});return;
   }
   if(url.pathname==='/fixture/menu'){menus++;await route.fulfill({body:'{}'});return;}
   if(url.pathname==='/fixture/logout'){signouts++;account=null;await route.fulfill({body:'{}'});return;}
   if(url.pathname==='/fixture/identifier'){selected=request.postData()!;assert.ok(['SYNTHETICA','SYNTHETICB'].includes(selected));await route.fulfill({body:'{}'});return;}
   if(url.pathname==='/fixture/password'){passwords++;assert.equal(request.postData(),'SYNTHETIC_PASSWORD');account=wrong?'SYNTHETICWRONG':selected;await route.fulfill({body:'{}'});return;}
   unexpected++;await route.abort();
  });
  const signal=new AbortController().signal;await host.wait(signal);const pages=context.pages().length;
  const worker=context.serviceWorkers()[0]!;const active=()=>worker.evaluate(async()=>{const c=(globalThis as any).chrome;return (await c.tabs.query({active:true})).map((t:any)=>t.id);});const baseline=await active();
  const proofs=new Map<string,AccountProof>();
  for(const [profile,identity] of [['a','SYNTHETICA'],['b','SYNTHETICB'],['a','SYNTHETICA']]){
   const result:AccountResult|AccountCheck=await host.run({action:'recover',source:'united',profile:profile!,expected:proofs.get(profile!)??null,credential:{username:identity!,password:'SYNTHETIC_PASSWORD'}},signal);
   assert.equal(result.status,'authenticated',JSON.stringify(result));assert.ok('identity' in result);assert.equal(result.identity,identity);assert.equal(result.passwordAttempted,true);
   const salt='f'.repeat(64);proofs.set(profile!,{salt,identityDigest:identityDigest(salt,identity!)});
   assert.equal(context.pages().length,pages);assert.deepEqual(await active(),baseline);
  }
  assert.equal(passwords,3);assert.equal(signouts,2);assert.equal(menus,2);
  assert.deepEqual(await host.run({action:'check',source:'united',profile:'a',expected:proofs.get('a')!},signal),{status:'authenticated',verified:true});
  assert.equal((await host.run({action:'check',source:'united',profile:'b',expected:proofs.get('b')!},signal)).status,'identity-mismatch');
  wrong=true;const mismatch=await host.run({action:'recover',source:'united',profile:'b',expected:proofs.get('b')!,credential:{username:'SYNTHETICB',password:'SYNTHETIC_PASSWORD'}},signal);
  assert.equal(mismatch.status,'identity-mismatch');assert.equal(passwords,4);assert.equal(signouts,3);assert.equal(menus,3);assert.equal(unexpected,0);assert.equal(context.pages().length,pages);assert.deepEqual(await active(),baseline);
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
