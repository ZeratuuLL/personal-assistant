import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';
import type {AccountProof,AccountRequest,AccountResult,AccountCheck} from '../src/account-protocol.js';
const loginHtml=`<!doctype html><html><body><form id="login"><input id="userId-input" autocomplete="username"><input id="password-input" type="password" autocomplete="current-password"><button type="submit">Sign in</button></form><div id="status"></div><script>
const status=document.getElementById('status');
function signedIn(){document.getElementById('login')?.remove();status.innerHTML='<button id="logout">Sign out</button>';document.getElementById('logout').onclick=async()=>{await fetch('/fixture/logout',{method:'POST'});location.href='/fixture/logged-out';};}
fetch('/login/login/getDashBrdData',{method:'POST',body:'{}',headers:{'content-type':'application/json'}}).then(r=>r.json()).then(d=>{if(d.loggedIn)signedIn();});
document.getElementById('login').onsubmit=async e=>{e.preventDefault();const result=await fetch('/fixture/login',{method:'POST',body:JSON.stringify({username:document.getElementById('userId-input').value,password:document.getElementById('password-input').value,siteSdk:'fixture-sdk'})});const outcome=await result.json();if(outcome.challenge){status.innerHTML='<input autocomplete="one-time-code">';return;}if(outcome.rejected){status.innerHTML='<p role="alert">Incorrect password</p>';return;}signedIn();await fetch('/login/login/getDashBrdData',{method:'POST',body:'{}',headers:{'content-type':'application/json','authorization':'Bearer SYNTHETIC_ONLY'}});};
</script></body></html>`;
test('fixed account operations use inactive owned tabs and select A/B/A with one password, SDK, identity and terminal failures',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:180000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-extension-fixture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try {
  const state=path.join(root,'state');const prepared=await install(state);const connection=readDeviceConnection(state);
  host=await createAccountHost(connection);
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,
   ignoreDefaultArgs:['--disable-extensions'],args:[`--disable-extensions-except=${prepared.extension}`,`--load-extension=${prepared.extension}`]});
  let account:string|null=null,passwords=0,logouts=0,loginNavigations=0,holdResource=false,heldResources=0,emptyHome=false,entryHome=false;let mode:'normal'|'challenge'|'rejected'|'wrong'|'bearer-only'='normal';
  const unexpected:string[]=[];
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!=='https://www.delta.com'){unexpected.push('origin');await route.abort();return;}
   if(url.pathname==='/'){
    if(entryHome){await route.fulfill({contentType:'text/html',body:'<idp-root><idp-login-wrapper><idp-login><div id="mach-core-login-button-container"><button id="login-trigger" role="button" data-acdl-name="log in" aria-label="Log in, opens in new popup">Log in</button></div></idp-login></idp-login-wrapper></idp-root>'});return;}
    if(emptyHome){await route.fulfill({contentType:'text/html',body:'<idp-root><idp-login-wrapper><idp-login></idp-login></idp-login-wrapper></idp-root>'});return;}
    await route.fulfill({contentType:'text/html',body:account?"<button onclick=\"fetch('/fixture/logout',{method:'POST'}).then(()=>location.href='/fixture/logged-out')\">Sign out</button>":loginHtml+(holdResource?'<img src="/fixture/held">':'')});return;
   }
   if(url.pathname==='/skymiles/login'){loginNavigations++;await route.fulfill({contentType:'text/html',body:loginHtml+(holdResource?'<img src="/fixture/held">':'')});return;}
   if(url.pathname==='/fixture/held'){heldResources++;return;}
   if(url.pathname==='/fixture/login'){
    passwords++;const data=request.postDataJSON();assert.equal(data.siteSdk,'fixture-sdk');assert.equal(data.password,'SYNTHETIC_PASSWORD');
    if(mode!=='challenge'&&mode!=='rejected')account=mode==='wrong'?'SYNTHETIC_WRONG_ID':data.username;
    await route.fulfill({contentType:'application/json',body:JSON.stringify({challenge:mode==='challenge',rejected:mode==='rejected'})});return;
   }
   if(url.pathname==='/fixture/logged-out'){await route.fulfill({contentType:'text/html',body:loginHtml});return;}
   if(url.pathname==='/fixture/logout'){logouts++;account=null;await route.fulfill({body:'{}'});return;}
   if(url.pathname==='/login/login/getDashBrdData'){
    assert.equal(request.method(),'POST');assert.equal(request.postData(),'{}');
    if(mode==='bearer-only'&&!request.headers().authorization){await route.fulfill({status:401,body:'{}'});return;}
    await route.fulfill({contentType:'application/json',body:JSON.stringify({loggedIn:account!==null,smNumber:account,unrelated:'PRIVATE_SENTINEL'})});return;
   }
   unexpected.push(url.pathname);await route.abort();
  });
  const service=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const browserState=()=>service.evaluate(async()=>{
   const c=(globalThis as any).chrome;const windows=await c.windows.getAll({windowTypes:['normal']});const active=await c.tabs.query({active:true});
   return {windows:windows.map((w:any)=>w.id),active:active.map((t:any)=>t.id)};
  });
  const baseline=await browserState();const pageCount=context.pages().length;
  const signal=new AbortController().signal;await host.wait(signal);
  const proofs=new Map<string,AccountProof>();
  for(const profile of ['account_a','account_b','account_a']){
   const result:AccountResult|AccountCheck=await host.run({action:'recover',source:'delta',profile,credential:{username:'SYNTHETIC_'+profile,password:'SYNTHETIC_PASSWORD'},expected:proofs.get(profile)??null},signal);
   assert.equal(result.status,'authenticated',JSON.stringify(result));assert.ok('identity' in result);assert.equal(result.passwordAttempted,true);
   const salt='a'.repeat(64);proofs.set(profile,{salt,identityDigest:identityDigest(salt,result.identity)});
   assert.deepEqual(await browserState(),baseline);assert.equal(context.pages().length,pageCount);
  }
  assert.equal(passwords,3);assert.equal(logouts,2);
  const check=await host.run({action:'check',source:'delta',profile:'account_a',expected:proofs.get('account_a')!},signal);
  assert.deepEqual(check,{status:'authenticated',verified:true});assert.ok(!JSON.stringify(check).includes('SYNTHETIC'));
  const reused=await host.run({action:'recover',source:'delta',profile:'account_a',expected:proofs.get('account_a')!,credential:{username:'SYNTHETIC_account_a',password:'SYNTHETIC_PASSWORD'}},signal);
  assert.equal(reused.status,'authenticated');assert.ok('passwordAttempted' in reused);assert.equal(reused.passwordAttempted,false);assert.equal(passwords,3);
  for(const [selected,expectedStatus] of [['challenge','cancelled'],['rejected','cancelled'],['wrong','identity-mismatch']] as const){
   mode=selected;
   const request:AccountRequest={action:'recover',source:'delta',profile:'account_b',credential:{username:'SYNTHETIC_account_b',password:'SYNTHETIC_PASSWORD'},expected:proofs.get('account_b')!};
   let handoffs=0;const before:number=passwords;const result:AccountResult|AccountCheck=await host.run(request,signal,undefined,()=>{handoffs++;const page=context!.pages().find(p=>p.url().startsWith('https://www.delta.com/'));void page?.close();});
   assert.equal(result.status,expectedStatus);assert.equal(handoffs,selected==='wrong'?0:1);if(selected!=='wrong'){assert.ok('lastPageState' in result);assert.equal(result.lastPageState,selected==='challenge'?'verification-required':'credential-rejected');}assert.ok('passwordAttempted' in result);assert.equal(result.passwordAttempted,true);assert.equal(passwords,before+1);
   assert.deepEqual(await browserState(),baseline);assert.equal(context.pages().length,pageCount);
  }
  // A fresh fixture session with cookie-only 401: only the website's actual
  // post-password dashboard response can establish the identity.
  account=null;mode='bearer-only';
  const captured=await host.run({action:'recover',source:'delta',profile:'capture',credential:{username:'SYNTHETIC_CAPTURE',password:'SYNTHETIC_PASSWORD'},expected:null},signal);
  assert.equal(captured.status,'authenticated');assert.ok('identity' in captured);assert.equal(captured.identity,'SYNTHETIC_CAPTURE');
  assert.deepEqual(await browserState(),baseline);assert.equal(context.pages().length,pageCount);assert.deepEqual(unexpected,[]);
  // Observed empty homepage: one known entry fallback enables normal recovery;
  // the observational check cannot enter the login route or alter fixture state.
  emptyHome=true;account='SYNTHETIC_account_a';mode='bearer-only';const beforeEmpty=passwords,beforeLogin=loginNavigations;
  const emptyCheck=await host.run({action:'check',source:'delta',profile:'account_a',expected:proofs.get('account_a')!},signal);
  assert.equal(emptyCheck.status,'login-required');assert.ok('lastPageState' in emptyCheck);assert.equal(emptyCheck.lastPageState,'unknown');assert.equal(passwords,beforeEmpty);
  assert.equal(loginNavigations,beforeLogin);assert.equal(account,'SYNTHETIC_account_a');account=null;
  const emptyRecovery=await host.run({action:'recover',source:'delta',profile:'account_a',expected:proofs.get('account_a')!,credential:{username:'SYNTHETIC_account_a',password:'SYNTHETIC_PASSWORD'}},signal);
  assert.equal(emptyRecovery.status,'authenticated');assert.ok('passwordAttempted' in emptyRecovery&&emptyRecovery.passwordAttempted);assert.equal(passwords,beforeEmpty+1);
  assert.equal(context.pages().length,pageCount);emptyHome=false;
  // A recognized homepage entry can open an unrecognized popup. Explicit
  // recovery navigates to the known standalone form without clicking that popup.
  entryHome=true;account=null;const beforeEntry=passwords;
  const entryCheck=await host.run({action:'check',source:'delta',profile:'account_a',expected:proofs.get('account_a')!},signal);
  assert.equal(entryCheck.status,'login-required');assert.equal(passwords,beforeEntry);
  const entryRecovery=await host.run({action:'recover',source:'delta',profile:'account_a',expected:proofs.get('account_a')!,credential:{username:'SYNTHETIC_account_a',password:'SYNTHETIC_PASSWORD'}},signal);
  assert.equal(entryRecovery.status,'authenticated');assert.equal(passwords,beforeEntry+1);entryHome=false;

  // An unfinished image keeps Chrome's tab loading, but does not block usable DOM.
  account=null;mode='normal';holdResource=true;
  const heldBefore=passwords;
  const heldResult=await host.run({action:'recover',source:'delta',profile:'held',credential:{username:'SYNTHETIC_HELD',password:'SYNTHETIC_PASSWORD'},expected:null},signal);
  assert.equal(heldResult.status,'authenticated');assert.equal(passwords,heldBefore+1);assert.equal(heldResources,1);
  assert.deepEqual(await browserState(),baseline);assert.equal(context.pages().length,pageCount);
  const diagnostic=await host.run({action:'diagnose',source:'delta',profile:'diagnose'},signal);
  assert.deepEqual(diagnostic,{lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null,observation:{sessionRequest:null,sessionRequestFailure:'none',menu:null,origin:'allowed',identity:{passive:{endpoint:'none',transport:'unobserved',identityState:'unavailable',travelers:'absent'},direct:{endpoint:'dashboard',transport:'ok',identityState:'authenticated',travelers:'absent'}}}});
  assert.equal(passwords,heldBefore+1);assert.ok(!JSON.stringify(diagnostic).includes('SYNTHETIC'));
  holdResource=false;
  // Cancel a live owned-tab operation, then verify disconnect cleanup before
  // accepting another alias after the private-host handoff.
  account=null;mode='normal';
  const cancel=new AbortController();
  const ownedPage=context.waitForEvent('page',{timeout:5000});
  const pending=host.run({action:'recover',source:'delta',profile:'cancelled',credential:{username:'SYNTHETIC_CANCEL',password:'SYNTHETIC_PASSWORD'},expected:null},cancel.signal);
  const rejection=assert.rejects(pending,{reason:'cancelled'});
  await ownedPage;cancel.abort();await rejection;
  await host.close();host=undefined;
  const cleanupDeadline=Date.now()+5000;
  while(context.pages().length!==pageCount&&Date.now()<cleanupDeadline)await new Promise(r=>setTimeout(r,50));
  assert.equal(context.pages().length,pageCount);assert.deepEqual(await browserState(),baseline);
  host=await createAccountHost(connection);await host.wait(signal);
  const final=await host.run({action:'check',source:'delta',profile:'account_a',expected:proofs.get('account_a')!},signal);
  assert.ok(final.status==='signed-out'||final.status==='identity-mismatch');
  assert.equal(context.pages().length,pageCount);

 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
