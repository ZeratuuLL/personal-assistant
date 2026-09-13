import {unitedSummaryHtml} from './united-account-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium,type Page} from 'playwright-core';
import type {AccountResult,AccountCheck} from '../src/account-protocol.js';
import {buildSync} from 'esbuild';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';

test('packaged United tool keeps the same MFA tab, resumes after human completion and refuses a different bound account',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'human-verification-fixture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);
  host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let account:string|null=null,passwords=0,identifiers=0,warmReads=0,multiple=false;const unexpected:string[]=[];
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.href==='https://verification.example.invalid/'){
    await route.fulfill({contentType:'text/html',body:'<p>Simulated external identity provider</p><a href="https://www.united.com/fixture/finish">Finish verification</a>'});return;
   }
   if(url.origin!=='https://www.united.com'){unexpected.push('origin');await route.abort();return;}
   if(url.pathname==='/en/us/myunited'&&account){
    await route.fulfill({contentType:'text/html',body:(multiple?'':unitedSummaryHtml(account))+`<button>Sign out</button><script>setTimeout(()=>fetch('/xapi/myunited/User/profile',{headers:{Authorization:'Bearer SYNTHETIC_SITE_SDK'}}),600);</script>`});return;
   }
   if(url.pathname==='/en/us/myunited'){
    await route.fulfill({contentType:'text/html',body:`<div class="app-components-Ciam-styles__innerContainer"><form><input id="MPIDEmailField" required><button>Continue</button></form></div><script>
     let phase='identifier';document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/fixture/'+phase,{method:'POST',body:document.querySelector('input').value});if(phase==='identifier'){phase='password';document.querySelector('form').innerHTML='<input type="password" autocomplete="off" required><button>Continue</button>';}else{document.querySelector('form').innerHTML='<input autocomplete="one-time-code"><p role="alert">Incorrect verification code. Try again.</p><a href="https://verification.example.invalid/">Continue verification</a>';}};
    </script>`});return;
   }
   if(url.pathname==='/fixture/identifier'){identifiers++;assert.equal(request.postData(),'SYNTHETICACCOUNT');await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/password'){passwords++;assert.equal(request.postData(),'SYNTHETIC_PASSWORD');await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/finish'){
    account='SYNTHETICACCOUNT';
    await route.fulfill({contentType:'text/html',body:`<button>Sign out</button><script>setTimeout(()=>fetch('/xapi/myunited/User/profile',{headers:{Authorization:'Bearer SYNTHETIC_SITE_SDK'}}),1500);</script>`});return;
   }
   if(url.pathname==='/xapi/myunited/User/profile'){
    assert.equal(request.method(),'GET');const warm=request.headers().authorization==='Bearer SYNTHETIC_SITE_SDK';if(warm)warmReads++;
    if(!warm){await route.fulfill({status:401,body:'{}'});return;}
    await route.fulfill({contentType:'application/json',body:JSON.stringify(account?{data:{profile:{Travelers:multiple?[{MileagePlusId:account},{MileagePlusId:'SECOND'}]:[{MileagePlusId:account}]}},unrelated:'PRIVATE_SENTINEL'}:{})});return;
   }
   unexpected.push('path');await route.abort();
  });
  const service=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  await service.evaluate(()=>{
   const c=(globalThis as any).chrome,execute=c.scripting.executeScript.bind(c.scripting);(globalThis as any).offOriginInjections=0;
   c.scripting.executeScript=async(args:any)=>{const t=await c.tabs.get(args.target.tabId);if(t.url?.startsWith('https://verification.example.invalid'))(globalThis as any).offOriginInjections++;return execute(args);};
  });
  const signal=new AbortController().signal;await host.wait(signal);const baseline=context.pages().length;
  const salt='b'.repeat(64);
  for(const mode of ['first-binding','mismatch','close'] as const){
   account=null;let progress=0;let notify:()=>void=()=>{};const shown=new Promise<void>(r=>{notify=r;});
   const before=passwords;
   const pending:Promise<AccountResult|AccountCheck>=host.run({action:'recover',source:'united',profile:'fixture',credential:{username:'SYNTHETICACCOUNT',password:'SYNTHETIC_PASSWORD'},expected:mode==='first-binding'?null:{salt,identityDigest:identityDigest(salt,'SYNTHETICOTHERACCOUNT')}},signal,10000,()=>{progress++;notify();});
   const outcome=pending.then(value=>({value}),error=>({error}));
   await Promise.race([shown,outcome.then(o=>{throw Error('Request ended before human handoff: '+JSON.stringify(o));})]);
   const page:Page=context.pages().find(p=>p.url().includes('/myunited'))!;assert.ok(page);
   const active=await service.evaluate(async()=>{const c=(globalThis as any).chrome;const t=(await c.tabs.query({active:true})).find((v:any)=>v.url?.includes('/myunited'));const w=await c.windows.get(t.windowId);return {active:t.active,focused:w.focused};});
   assert.deepEqual(active,{active:true,focused:true});assert.equal(passwords,before+1);
   if(mode==='close')await page.close();else{
    await page.getByRole('link',{name:'Continue verification'}).click();
    await new Promise(r=>setTimeout(r,1300));assert.equal(page.isClosed(),false);
    assert.equal(await service.evaluate(()=>(globalThis as any).offOriginInjections),0);
    await page.getByRole('link',{name:'Finish verification'}).click();
   }
   if(mode==='mismatch'){
    let completed=false;void pending.then(()=>{completed=true;});
    await new Promise(r=>setTimeout(r,1800));assert.equal(completed,false,'Wrong bound account must not release data');
    await page.close();
   }
   const result=await pending;
   assert.equal(result.status,mode==='first-binding'?'authenticated':'cancelled');
   if(result.status==='authenticated'){assert.ok('identity' in result);assert.equal(result.identity,'SYNTHETICACCOUNT');assert.equal(result.passwordAttempted,true);
    assert.deepEqual(await host!.run({action:'check',source:'united',profile:'fixture',expected:{salt,identityDigest:identityDigest(salt,result.identity)}},signal),{status:'authenticated',verified:true});
   }
   assert.equal(progress,1);assert.equal(passwords,before+1);assert.equal(context.pages().length,baseline);
  }
  assert.equal(passwords,3);assert.equal(identifiers,3);assert.ok(warmReads>=2);assert.deepEqual(unexpected,[]);
  // The observed public schema never permits an ambiguous list of travelers.
  const page=await context.newPage();await page.goto('https://www.united.com/fixture/finish');multiple=true;
  const reducer=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  await page.addScriptTag({content:reducer});
  await page.evaluate(()=>(globalThis as any).fixtureAccount.airlineIdentity('united','install'));
  await page.evaluate(async()=>{await fetch('/xapi/myunited/User/profile',{headers:{Authorization:'Bearer SYNTHETIC_SITE_SDK'}});});
  await new Promise(r=>setTimeout(r,100));
  assert.deepEqual(await page.evaluate(()=>(globalThis as any).fixtureAccount.airlineIdentity('united','read')),{state:'unavailable'});
  await page.close();
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
