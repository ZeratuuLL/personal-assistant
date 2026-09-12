import {unitedSummaryHtml} from './united-account-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {install,readDeviceConnection} from '../src/install.js';
import {validAccountCheck} from '../src/account-protocol.js';
import {createAccountHost} from '../../credential-worker/src/extension-host.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';
import {extensionSession,requireVerifiedAccount} from '../../flight-harness/src/providers/extension-session.js';
import {searchWithRecovery} from '../../flight-harness/src/search-recovery.js';
import {FlightError} from '../../flight-harness/src/errors.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

// Native delivery and every airline response are synthetic. This exercises the
// ordinary session/search orchestration through the installed extension protocol.
test('ordinary request resumes after a stalled login, a pre-password challenge or locked Keychain',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:150000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'human-login-fixture-'));
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 let host:Awaited<ReturnType<typeof createAccountHost>>|undefined;
 try{
  const state=path.join(root,'state'),prepared=await install(state);
  host=await createAccountHost(readDeviceConnection(state));
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+prepared.extension]});
  let mode:'stalled'|'pre-verification'|'locked'='stalled',account:string|null=null,passwords=0,identifiers=0;
  const unexpected:string[]=[];
  const finish='<a href="https://www.united.com/fixture/finish">Finish login</a>';
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!=='https://www.united.com'){unexpected.push('origin');await route.abort();return;}
   const signedIn=`<button>Sign out</button><script>setTimeout(()=>fetch('/xapi/myunited/User/profile',{headers:{Authorization:'Bearer SYNTHETIC_SITE_SDK'}}),600);</script>`;
   if(url.pathname==='/en/us/myunited'){
    if(account){await route.fulfill({contentType:'text/html',body:unitedSummaryHtml(account)+signedIn});return;}
    if(mode==='pre-verification'){await route.fulfill({contentType:'text/html',body:'<input autocomplete="one-time-code">'+finish});return;}
    await route.fulfill({contentType:'text/html',body:`<div class="app-components-Ciam-styles__innerContainer"><form><input id="MPIDEmailField" required><button>Continue</button></form>${mode==='locked'?finish:''}</div><script>
     let phase='identifier';document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/fixture/'+phase,{method:'POST',body:document.querySelector('input').value});if(phase==='identifier'){phase='password';document.querySelector('form').innerHTML='<input type="password" autocomplete="off" required><button>Continue</button>';}else{document.querySelector('form').insertAdjacentHTML('beforeend',${JSON.stringify(finish)});}};
    </script>`});return;
   }
   if(url.pathname==='/fixture/identifier'){identifiers++;assert.equal(req.postData(),'SYNTHETICACCOUNT');await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/password'){passwords++;assert.equal(req.postData(),'SYNTHETIC_PASSWORD');await route.fulfill({body:'ok'});return;}
   if(url.pathname==='/fixture/finish'){account='SYNTHETICACCOUNT';await route.fulfill({contentType:'text/html',body:signedIn});return;}
   if(url.pathname==='/xapi/myunited/User/profile'){
    if(req.headers().authorization!=='Bearer SYNTHETIC_SITE_SDK'){await route.fulfill({status:401,body:'{}'});return;}
    await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{profile:{Travelers:[{MileagePlusId:account}]}},unrelated:'PRIVATE_SENTINEL'})});return;
   }
   unexpected.push('path');await route.abort();
  });
  const service=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const signal=t.signal;await host.wait(signal);const baseline=context.pages().length;
  const expected={salt:'f'.repeat(64),identityDigest:identityDigest('f'.repeat(64),'SYNTHETICACCOUNT')};
  const query:FlightSearch={provider:'united',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
  for(const next of ['stalled','pre-verification','locked'] as const){
   console.log(`Starting synthetic ${next} task.`);mode=next;account=null;const before=passwords;let recoveries=0,manuals=0,progress=0,fetches=0;
   let notify:()=>void=()=>{};const shown=new Promise<void>(r=>{notify=r;});
   const ready=()=>{console.log(`${mode}: human page ready.`);progress++;notify();};
   const session=extensionSession('united',undefined,{
    check:async profile=>{const r=await host!.run({action:'check',source:'united',profile,expected},signal);assert.ok(validAccountCheck(r));requireVerifiedAccount(r);},
    recover:async(_source,profile,options)=>{
     recoveries++;assert.equal(options?.allowEnrollment,false);
     if(mode==='locked')throw new FlightError('KEYCHAIN_LOCKED');
     const r=await host!.run({action:'recover',source:'united',profile,expected,credential:{username:'SYNTHETICACCOUNT',password:'SYNTHETIC_PASSWORD'}},signal,undefined,options?.onVerificationReady);
     if(r.status!=='authenticated')console.log({recoveryStatus:r.status,...('stage' in r?{stage:r.stage,lastPageState:r.lastPageState}:{}),...('passwordAttempted' in r?{passwordAttempted:r.passwordAttempted}:{})});assert.equal(r.status,'authenticated');return 'authenticated';
    },
    manual:async(profile,onReady)=>{manuals++;const r=await host!.run({action:'manual',source:'united',profile,expected},signal,undefined,onReady);assert.ok(validAccountCheck(r));requireVerifiedAccount(r);},
   });
   const pending=searchWithRecovery(query,{
    login:(profile,options)=>session.login(profile,{...options,onVerificationReady:ready}),
    search:async q=>{assert.deepEqual(q,query);fetches++;await session.checkAuthentication(q.profile);return 'Synthetic UA111 SEA 17:30–SFO 19:40; fixture fare USD 212 per person.';},
   },()=>{});
   let completed=false;const outcome=pending.then(value=>{completed=true;return {value};},error=>{completed=true;return {error};});
   await Promise.race([shown,outcome.then(o=>{throw Error('Request ended before login handoff: '+JSON.stringify(o));})]);
   const page=context.pages().find(p=>p.url().includes('/myunited'))!;assert.ok(page);
   assert.equal(completed,false,'Original request must remain pending');
   const active=await service.evaluate(async()=>{const c=(globalThis as any).chrome,t=(await c.tabs.query({active:true})).find((v:any)=>v.url?.includes('/myunited'));return !!t?.active&&(await c.windows.get(t.windowId)).focused;});
   assert.equal(active,true);assert.equal(passwords-before,mode==='stalled'?1:0);
   await page.getByRole('link',{name:'Finish login'}).click();console.log(`${mode}: simulated human finished.`);
   const result=await pending;assert.equal(progress,1);assert.equal(fetches,2);
   assert.equal(recoveries,mode==='pre-verification'?0:1);assert.equal(manuals,mode==='stalled'?0:1);
   assert.equal(passwords-before,mode==='stalled'?1:0);assert.equal(context.pages().length,baseline);
   assert.equal(result.includes('PRIVATE_SENTINEL'),false);
   console.log(`${mode}: one human handoff, ${passwords-before} automatic password actions, correct bound account independently verified, original SEA–SFO Nov 9–11 request resumed; ${result}`);
  }
  assert.equal(passwords,1);assert.equal(identifiers,1);assert.deepEqual(unexpected,[]);
 }finally{await host?.close();await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});
