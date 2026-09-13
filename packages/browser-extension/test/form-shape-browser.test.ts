import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {validFormShape,validAccountResult,validAccountDiagnostic} from '../src/account-protocol.js';

test('form shapes reject private extras and non-scalar or unbounded fields',()=>{
 const shape={usernameSelector:'matched',passwordSelector:'absent',submit:'ready',requiredInvalid:0,providerError:'none'};
 assert.equal(validFormShape(shape),true);
 for(const invalid of [{...shape,value:'PRIVATE_SENTINEL'},{...shape,usernameSelector:['matched']},{...shape,requiredInvalid:9},{...shape,requiredInvalid:-1},{...shape,requiredInvalid:0.5},{...shape,providerError:'PRIVATE_SENTINEL'}])assert.equal(validFormShape(invalid),false);
 assert.equal(validAccountResult({status:'flow-timeout',stage:'identifier',lastPageState:'unknown',passwordAttempted:false,formShape:shape}),true);
 assert.equal(validAccountResult({status:'authenticated',identity:'SYNTHETIC',passwordAttempted:true,formShape:shape}),false);
 assert.equal(validAccountDiagnostic({lastPageState:'password',readyOutcome:'ready',failureCause:null,formShape:shape,observation:null}),true);
});
test('live synthetic form inspection exposes selector mismatches and preserves the post-identifier failure without values',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:90000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'form-shape-fixture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state),connection=readDeviceConnection(state);
  host=await createAccountHost(connection);
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let identifiers=0,summaryMode=false;const unexpected:string[]=[];
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
      if(url.origin==='https://www.delta.com'&&url.pathname==='/'){
    await route.fulfill({contentType:'text/html',body:'<form><input id="userId-input" autocomplete="off" required value="PRIVATE_SENTINEL"><input id="password-input" type="password" autocomplete="current-password" required><button>Sign in</button></form>'});return;
   }
   if(url.origin==='https://www.delta.com'&&url.pathname==='/login/login/getDashBrdData'){await route.fulfill({contentType:'application/json',body:'{"loggedIn":false}'});return;}
   if(url.origin==='https://www.united.com'&&url.pathname==='/en/us/myunited'&&!summaryMode){
    await route.fulfill({contentType:'text/html',body:`<div class="app-components-Ciam-styles__innerContainer"><form><input id="MPIDEmailField" required><button>Continue</button></form></div><script>
    document.querySelector('form').onsubmit=async event=>{event.preventDefault();await fetch('/fixture/identifier',{method:'POST',body:document.querySelector('input').value});document.querySelector('form').innerHTML='<input id="fixture-password" type="password" autocomplete="off" value="PRIVATE_SENTINEL"><button>Continue</button><p role="alert">Something went wrong</p>';};
    </script>`});return;
   }
   if(url.origin==='https://www.united.com'&&url.pathname==='/en/us/myunited'){
    const prefix='app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__';
    await route.fulfill({contentType:'text/html',body:'<div class="'+prefix+'accountSummaryContainer--a"><h3 class="'+prefix+'accountNumberHeading--b">ACCOUNT</h3><div class="'+prefix+'mpNumber--c"><span hidden>MileagePlus Number</span>PRIVATE123<span>Card badge</span></div></div>'});return;
   }
   if(url.origin==='https://www.united.com'&&url.pathname==='/xapi/myunited/User/profile'){await route.fulfill({status:401,body:'{}'});return;}
   if(url.origin==='https://www.united.com'&&url.pathname==='/fixture/identifier'){identifiers++;assert.equal(request.postData(),'SYNTHETIC_ID');await route.fulfill({body:'ok'});return;}
   unexpected.push('unexpected fixture request');await route.abort();
  });
  const baseline=context.pages().length,signal=new AbortController().signal;await host.wait(signal);
  const delta=await host.run({action:'diagnose',source:'delta',profile:'fixture'},signal);
  assert.deepEqual(delta,{lastPageState:'password',readyOutcome:'ready',failureCause:null,formShape:{usernameSelector:'id-only',passwordSelector:'matched',submit:'ready',requiredInvalid:1,providerError:'none'},observation:{sessionRequest:null,sessionRequestFailure:'none',menu:null,origin:'allowed',identity:{passive:{endpoint:'none',transport:'unobserved',identityState:'unavailable',travelers:'absent'},direct:{endpoint:'dashboard',transport:'ok',identityState:'signed-out',travelers:'absent'}}}});
  const united=await host.run({action:'recover',source:'united',profile:'fixture',credential:{username:'SYNTHETIC_ID',password:'UNUSED_SYNTHETIC_PASSWORD'},expected:null},signal);
  assert.deepEqual(united,{status:'site-error',stage:'identifier',passwordAttempted:false,lastPageState:'site-error',formShape:{usernameSelector:'absent',passwordSelector:'matched',submit:'ready',requiredInvalid:0,providerError:'site-error'}});
  summaryMode=true;const summary=await host.run({action:'diagnose',source:'united',profile:'fixture'},signal,60000);
  assert.deepEqual(summary,{lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null,observation:null});assert.equal(JSON.stringify(summary).includes('PRIVATE'),false);
  assert.equal(identifiers,1);assert.equal(context.pages().length,baseline);assert.deepEqual(unexpected,[]);
  assert.equal(JSON.stringify([delta,united]).includes('SENTINEL'),false);assert.equal(JSON.stringify([delta,united]).includes('SYNTHETIC_ID'),false);
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
