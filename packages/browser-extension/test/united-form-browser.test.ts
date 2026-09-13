import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {buildSync} from 'esbuild';

test('United advances the observed two-step CIAM form and submits its type-only password exactly once',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-form-fixture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);
  host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let identifiers=0,passwords=0,handoffs=0;const unexpected:string[]=[];
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin==='https://www.united.com'&&url.pathname==='/en/us/myunited'){
    await route.fulfill({contentType:'text/html',body:`<div class="app-components-Ciam-styles__innerContainer"><form><input id="MPIDEmailField" required><button>Continue</button></form></div><script>
    let phase='identifier';document.querySelector('form').onsubmit=async event=>{event.preventDefault();await fetch('/fixture/'+phase,{method:'POST',body:document.querySelector('input').value});if(phase==='identifier'){phase='password';document.querySelector('form').innerHTML='<input id="synthetic-password" type="password" autocomplete="off" required><button>Continue</button>';}else{document.querySelector('form').innerHTML='<p role="alert">Incorrect password</p>';}};
    </script>`});return;
   }
   if(url.origin==='https://www.united.com'&&url.pathname==='/xapi/myunited/User/profile'){await route.fulfill({status:401,body:'{}'});return;}
   if(url.origin==='https://www.united.com'&&url.pathname==='/fixture/identifier'){identifiers++;assert.equal(request.postData(),'SYNTHETIC_ID');await route.fulfill({body:'ok'});return;}
   if(url.origin==='https://www.united.com'&&url.pathname==='/fixture/password'){passwords++;assert.equal(request.postData(),'SYNTHETIC_PASSWORD');await route.fulfill({body:'ok'});return;}
   unexpected.push('unexpected request');await route.abort();
  });
  const signal=new AbortController().signal;await host.wait(signal);const baseline=context.pages().length;
  const result=await host.run({action:'recover',source:'united',profile:'fixture',credential:{username:'SYNTHETIC_ID',password:'SYNTHETIC_PASSWORD'},expected:null},signal,undefined,()=>{handoffs++;void context!.pages().find(p=>p.url().includes('/en/us/myunited'))?.close();});
  assert.equal(result.status,'cancelled');assert.equal(handoffs,1);assert.ok('passwordAttempted' in result);assert.equal(result.passwordAttempted,true);
  assert.equal(identifiers,1);assert.equal(passwords,1);assert.equal(context.pages().length,baseline);assert.deepEqual(unexpected,[]);
  // Exercise the serialized page guard on the same intercepted origin. These
  // forms must never receive credentials, despite each containing a password.
  const page=await context.newPage();await page.goto('https://www.united.com/en/us/myunited');
  const cases=[
   '<form><input type="password"><button>Continue</button></form>',
   '<div class="app-components-Ciam-styles__innerContainer"><form><input type="password"><input type="password"><button>Continue</button></form></div>',
   '<div class="app-components-Ciam-styles__innerContainer"><form><input type="password" autocomplete="new-password"><button>Continue</button></form></div>',
   '<div class="app-components-Ciam-styles__innerContainer"><form action="https://example.invalid/"><input type="password"><button>Continue</button></form></div>',
  ];
  const guard=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  for(const html of cases){
   await page.setContent(html);
   await page.addScriptTag({content:guard});
   const outcome=await page.evaluate(()=> (globalThis as any).fixtureAccount.accountPage('united','password',{username:'SYNTHETIC_ID',password:'SYNTHETIC_PASSWORD'}));
   assert.equal(outcome,'unknown');assert.equal(await page.locator('input[type="password"]').first().inputValue(),'');
  }
  assert.equal(passwords,1);await page.close();
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
