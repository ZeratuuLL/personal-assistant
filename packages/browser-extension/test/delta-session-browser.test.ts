import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';
import {install,readDeviceConnection} from '../src/install.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {validAccountCheck} from '../src/account-protocol.js';
import {ProfileStore} from '../../flight-harness/src/profile.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {createAuthSetup} from '../../flight-harness/src/auth-setup.js';
import {adapterFor} from '../../flight-harness/src/providers/registry.js';
import {main} from '../../flight-harness/src/cli.js';
import {extensionSession,requireVerifiedAccount} from '../../flight-harness/src/providers/extension-session.js';
import {withDiagnostics,reportFailure} from '../../flight-harness/src/diagnostics.js';

// Reduced DOM from Delta's public homepage template. Synthetic values only;
// every website request is fulfilled locally. Native Keychain is a fixture seam.
const entry='<idp-login><div id="mach-core-login-button-container"><button id="login-trigger" role="button" data-acdl-name="log in" aria-label="Log In, opens in new popup">Log In</button></div></idp-login>';
const modal='<idp-login-authentication-screen><form><div id="login-content-body"><idp-input id="userId"><input id="userId" type="text" autocomplete="off" required></idp-input><idp-input id="password"><input id="password" type="password" autocomplete="off" required></idp-input><button>Log In</button></div></form></idp-login-authentication-screen>';

test('ordinary Delta setup reuses identity or recovers once through the packaged extension and independently rechecks',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:120000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-session-fixture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);
  host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let account:string|null='SYNTHETIC_ACCOUNT',loginNavigations=0,passwords=0,warmReads=0,modalOpens=0,checks=0,recoveries=0;
  const unexpected:string[]=[];let unsupportedDocument:string|null=null;
  await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!=='https://www.delta.com'){unexpected.push('unexpected origin');await route.abort();return;}
   if(url.pathname==='/'){
    if(unsupportedDocument!==null){await route.fulfill({contentType:'text/html',body:unsupportedDocument});return;}
    await route.fulfill({contentType:'text/html',body:`${entry}<script>
     setTimeout(()=>fetch('/login/login/getDashBrdData',{method:'POST',headers:{Authorization:'Bearer SYNTHETIC_SITE_SDK'},body:'{}'}),600);
     document.querySelector('#login-trigger').onclick=()=>{
      fetch('/fixture/modal',{method:'POST'});document.querySelector('idp-login').remove();document.body.insertAdjacentHTML('beforeend',${JSON.stringify(modal)});
      document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/fixture/password',{method:'POST',body:JSON.stringify({username:document.querySelector('input#userId').value,password:document.querySelector('input#password').value})});document.querySelector('form').remove();await fetch('/login/login/getDashBrdData',{method:'POST',headers:{Authorization:'Bearer SYNTHETIC_SITE_SDK'},body:'{}'});};
     };
    </script>`});return;
   }
   if(url.pathname==='/skymiles/login'){loginNavigations++;account=null;await route.fulfill({body:'Unexpected standalone login navigation'});return;}
   if(url.pathname==='/fixture/modal'){modalOpens++;await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/password'){
    passwords++;const data=request.postDataJSON();assert.equal(data.username,'SYNTHETIC_ACCOUNT');assert.equal(data.password,'SYNTHETIC_PASSWORD');account=data.username;
    await route.fulfill({body:'ok'});return;
   }
   if(url.pathname==='/login/login/getDashBrdData'){
    const warm=request.headers().authorization==='Bearer SYNTHETIC_SITE_SDK';if(warm)warmReads++;
    // An unavailable cold read must not erase the site's warm identity, nor
    // mislabel the known homepage entry as a confirmed signed-out account.
    if(!warm){await route.fulfill({status:401,body:'{}'});return;}
    await route.fulfill({contentType:'application/json',body:JSON.stringify(account?{loggedIn:true,smNumber:account}:{})});return;
   }
   unexpected.push('unexpected path');await route.abort();
  });
  const service=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  await service.evaluate(()=>{
   const c=(globalThis as any).chrome,execute=c.scripting.executeScript.bind(c.scripting);(globalThis as any).initialInstallFailures=0;
   c.scripting.executeScript=async(options:any)=>{
    if(options.world==='MAIN'&&options.args?.[1]==='install'&&!(globalThis as any).initialInstallFailures){(globalThis as any).initialInstallFailures++;throw Error('Synthetic early-document injection race');}
    return execute(options);
   };
  });
  const signal=new AbortController().signal;await host.wait(signal);const baseline=context.pages().length;
  const store=new ProfileStore(path.join(root,'profiles'));store.create('delta','fixture');
  const binding=establishExtensionBinding(store.require('delta','fixture'),'delta','fixture',readDeviceConnection(state).extensionId,'SYNTHETIC_ACCOUNT',{passwordAttempted:true});
  const expected={salt:binding.salt,identityDigest:binding.identityDigest};
  const session=extensionSession('delta',store,{stateRoot:state,
   check:async profile=>{checks++;const result=await host!.run({action:'check',source:'delta',profile,expected},signal);assert.ok(validAccountCheck(result));requireVerifiedAccount(result);},
   recover:async(source,profile,options)=>{
    recoveries++;assert.equal(options?.allowEnrollment,false);assert.equal(source,'delta');
    const result=await host!.run({action:'recover',source:'delta',profile,expected,credential:{username:'SYNTHETIC_ACCOUNT',password:'SYNTHETIC_PASSWORD'}},signal,undefined,()=>{throw Error('Unexpected human step');});
    assert.equal(result.status,'authenticated');assert.ok('passwordAttempted' in result);assert.equal(result.passwordAttempted,true);options?.onEvidence?.(['password-form-action']);options?.onEvidence?.(['account-verified','session-authenticated']);return 'authenticated';
   },
  });
  const setup=createAuthSetup(store,async()=>true,async()=>{throw Error('Existing credentials must not be re-enrolled');},()=>({...adapterFor('delta'),...session}));
  const invoke=async()=>{
   const output:string[]=[],errors:string[]=[];const log=console.log,error=console.error;
   console.log=v=>output.push(String(v));console.error=v=>errors.push(String(v));
   try{assert.equal(await main(['auth','setup','--source','delta','--profile','fixture'],undefined,setup),0,errors.join('\n'));}
   finally{console.log=log;console.error=error;}
   assert.match(output.join('\n'),/credentials stored in Keychain; session authenticated; account verified/);
   assert.doesNotMatch(output.join('\n'),/SYNTHETIC_ACCOUNT|SYNTHETIC_PASSWORD/);return output.join('\n');
  };
  assert.match(await invoke(),/verified session was reused/);assert.match(await invoke(),/verified session was reused/);
  assert.equal(recoveries,0);assert.equal(passwords,0);assert.equal(modalOpens,0);assert.equal(account,'SYNTHETIC_ACCOUNT');
  account=null;
  const recovered=await invoke();assert.match(recovered,/recovery was attempted/);assert.doesNotMatch(recovered,/were submitted|session was reused/);
  assert.equal(checks,4);assert.equal(recoveries,1);assert.equal(modalOpens,1);assert.equal(passwords,1);
  await session.checkAuthentication('fixture');assert.ok(warmReads>=5);
  assert.equal(loginNavigations,0);assert.equal(context.pages().length,baseline);assert.deepEqual(unexpected,[]);
  assert.equal(await service.evaluate(()=>(globalThis as any).initialInstallFailures),1);

  // Ordinary session errors must remain terminal and concise, with safe logs.
  account=null;
  for(const unsupported of [entry+entry,modal.replace('<button>','<input name="extra" required><button>')]){
   unsupportedDocument=unsupported;
   const before:{recoveries:number;passwords:number;modalOpens:number}={recoveries,passwords,modalOpens};
   await withDiagnostics(async()=>{
    let failure:unknown;
    try{await session.login('fixture');}catch(error){failure=error;}
    assert.ok(failure,'unsupported page must fail through the session interface');
    const report=reportFailure(failure,{source:'delta',profile:'fixture',operation:'login'},root);
    assert.equal(report.exitCode,41);assert.ok(report.logPath);assert.match(report.text,/adapter needs updating/);assert.match(report.text,/Logs saved at /);
    assert.ok(report.text.length<500);assert.doesNotMatch(report.text,/SYNTHETIC_ACCOUNT|SYNTHETIC_PASSWORD|SYNTHETIC_SITE_SDK|<input|<button/);
    const log=JSON.parse(fs.readFileSync(report.logPath,'utf8'));
    assert.equal(log.code,'SOURCE_CONTRACT_UNOBSERVED');assert.ok(log.events.some((event:{step:string})=>event.step==='extension-page-unknown'));
   });
   assert.deepEqual({recoveries,passwords,modalOpens},before);
   assert.equal(context.pages().length,baseline);
  }
  unsupportedDocument=null;assert.deepEqual(unexpected,[]);

  // Check actual scoped form guards with the compiled, closure-free page utility.
  const page=await context.newPage();await page.goto('https://www.delta.com/');
  const reducer=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  await page.addScriptTag({content:reducer});
  const inspect=()=>page.evaluate(()=>(globalThis as any).fixtureAccount.accountPage('delta','inspect'));
  await page.setContent(entry);assert.equal(await inspect(),'login-entry');
  for(const bad of [entry+entry,entry.replace('<button ','<button disabled '),entry.replace('idp-login>','div>'),entry.replace('role="button"','role="link"')]){
   await page.setContent(bad);assert.equal(await inspect(),'unknown');
  }
  await page.setContent(modal);assert.equal(await inspect(),'password');
  for(const bad of [modal.replace('autocomplete="off" required></idp-input><button>','autocomplete="new-password" required></idp-input><button>'),
    modal.replace('<button>','<input name="extra" required><button>'),modal.replace('idp-login-authentication-screen','div'),
    modal.replace('<input id="userId"','<input readonly id="userId"'),modal.replace('<idp-input id="userId"><input id="userId" type="text" autocomplete="off" required></idp-input>','')]){
   await page.setContent(bad);assert.equal(await inspect(),'unknown');
  }
  await page.close();
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
