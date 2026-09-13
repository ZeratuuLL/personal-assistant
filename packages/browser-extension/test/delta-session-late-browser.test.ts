import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';

test('Delta check observes a late website dashboard response without another cold request or login',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:40000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-late-identity-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let cold=0,restored=0,unexpected=0;
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin==='https://www.delta.com'&&url.pathname==='/'){
    await route.fulfill({contentType:'text/html',body:'<p>Loading account</p><script>setTimeout(()=>fetch("/login/login/getDashBrdData",{method:"POST",headers:{"x-fixture-sdk":"late"},body:"{}"}),12000)</script>'});return;
   }
   if(url.origin==='https://www.delta.com'&&url.pathname==='/login/login/getDashBrdData'){
    if(request.headers()['x-fixture-sdk']==='late'){restored++;await route.fulfill({contentType:'application/json',body:JSON.stringify({loggedIn:true,smNumber:'SYNTHETIC_EXPECTED'})});}
    else{cold++;await route.fulfill({status:401,body:'{}'});}return;
   }
   unexpected++;await route.abort();
  });
  const pages=context.pages().length;await host.wait(new AbortController().signal);
  const salt='a'.repeat(64),expected={salt,identityDigest:identityDigest(salt,'SYNTHETIC_EXPECTED')};
  const result=await host.run({action:'check',source:'delta',profile:'fixture',expected},new AbortController().signal);
  assert.deepEqual(result,{status:'authenticated',verified:true});assert.equal(restored,1);assert.equal(cold,2);assert.equal(unexpected,0);assert.equal(context.pages().length,pages);
  assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC/);
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
