import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {ProfileStore} from '../src/profile.js';
import {withBrowser} from '../src/browser.js';
import {recoverOnPage, validCredential} from '../../credential-worker/src/recovery.js';

const credential = {username:'fixture-identifier', password:'fixture-password-canary'};
const form = '<form method="post" action="/account/login"><input name="username" autocomplete="username"><input name="password" type="password" autocomplete="current-password"><button type="submit">Sign in</button></form>';
test('worker validates its private input without exposing malformed data', async () => {
  assert.equal(validCredential(credential,'alaska'), true);
  assert.equal(validCredential({...credential, destination:'https://example.com'},'alaska'), false);
  assert.equal(validCredential({username:'',password:'fixture'},'alaska'), false);
  const entry = path.resolve('packages/credential-worker/src/entry.ts');
  const child = spawn(process.execPath,['--import','tsx',entry,'alaska','fixture'],{stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data', c => stdout+=c);
  child.stderr.on('data', c => stderr+=c);
  const exited=once(child,'exit');
  child.stdin.end('NOT_JSON_fixture-password-canary');
  const [code]=await exited;
  assert.equal(code,1);
  assert.equal(stdout,'failed\n');
  assert.equal(stderr,'');
});

test('worker credential schema is exact and source-specific',()=>{
  const hyatt={username:'fixture-member',lastName:'Fixture',password:'fixture-password'};
  assert.equal(validCredential(hyatt,'hyatt'),true);
  assert.equal(validCredential(credential,'hyatt'),false);
  assert.equal(validCredential(hyatt,'hilton'),false);
  assert.equal(validCredential({...hyatt,lastName:''},'hyatt'),false);
  assert.equal(validCredential({...hyatt,extra:true},'hyatt'),false);
});

test('credential recovery submits once only to a recognized pinned form and stops on verification',
 {skip:process.env.FLIGHT_BROWSER_TEST !== '1'},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-credential-worker-'));
  const store=new ProfileStore(root);store.create('alaska','fixture');
  try {await withBrowser('alaska','fixture',true,async page=>{
    let initial='<button>Sign out</button>';
    let after='<button>Sign out</button>';
    let submissions=0;
    let matched=false;
    await page.route('**/*',async route=>{
      const request=route.request();
      if(request.method()==='POST') {
        submissions++;
        const payload=new URLSearchParams(request.postData()??'');
        matched=payload.get('username')===credential.username && payload.get('password')===credential.password;
        await route.fulfill({contentType:'text/html',body:after});
      }else await route.fulfill({contentType:'text/html',body:initial});
    });
    await page.goto('https://www.alaskaair.com/account/login');
    assert.equal(await recoverOnPage(page,credential,2500),'authenticated');
    assert.equal(submissions,0);
    initial=form;
    await page.goto('https://www.alaskaair.com/account/login');
    assert.equal(await recoverOnPage(page,credential,5000),'authenticated');
    assert.equal(submissions,1);
    assert.equal(matched,true);
    after='<p>Wrong email or password.</p>'+form;
    await page.goto('https://www.alaskaair.com/account/login');
    assert.equal(await recoverOnPage(page,credential,5000),'credential-rejected');
    assert.equal(submissions,2);
    initial='<input id="capInput" name="answer">'+form;
    await page.goto('https://auth0.alaskaair.com/u/login');
    assert.equal(await recoverOnPage(page,credential,1500),'verification-required');
    assert.equal(await page.locator('input[name="username"]').evaluate((e:HTMLInputElement)=>e.value.length),0);
    initial=form;
    await page.goto('https://example.com/');
    assert.equal(await recoverOnPage(page,credential,1500),'unknown-page');
    assert.equal(await page.locator('input[name="username"]').evaluate((e:HTMLInputElement)=>e.value.length),0);
    initial=form.replace('action="/account/login"','action="https://example.com/collect"');
    await page.goto('https://www.alaskaair.com/account/login');
    assert.equal(await recoverOnPage(page,credential,1500),'unknown-page');
    assert.equal(await page.locator('input[name="username"]').evaluate((e:HTMLInputElement)=>e.value.length),0);
    assert.equal(submissions,2);
    initial=form+form;
    await page.goto('https://www.alaskaair.com/account/login');
    assert.equal(await recoverOnPage(page,credential,1500),'unknown-page');
    assert.equal(await page.locator('input[name="username"]').evaluateAll((inputs:HTMLInputElement[])=>inputs.reduce((n,e)=>n+e.value.length,0)),0);
    assert.equal(submissions,2);
    initial='<input id="capInput" name="answer">'+form;
    after='<button>Sign out</button>';
    await page.goto('https://www.alaskaair.com/account/login');
    let verificationPrompts=0;
    const started=Date.now();
    assert.equal(await recoverOnPage(page,credential,2500,{
      waitForVerification:true,
      onVerificationReady:()=>{
        verificationPrompts++;
        setTimeout(()=>{void page.setContent(form);},3000);
      },
    }),'authenticated');
    assert.equal(verificationPrompts,1);
    assert.equal(submissions,3,'Verification continues in the same browser and submits the stored credential once');
    assert.ok(Date.now()-started>=3000);
  },store);}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('Delta uses only its observed form, submits once and reports method and verification without UI',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1'},async()=>{
  const {recoverySources}=await import('../../credential-worker/src/recovery.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-delta-worker-'));
  const store=new ProfileStore(root);store.create('delta','fixture');
  const deltaForm='<form method="post" action="https://www.delta.com"><input id="userId-input" name="username" autocomplete="username"><input id="password-input" name="password" type="password" autocomplete="current-password"><button type="submit">Log In</button></form>';
  try {await withBrowser('delta','fixture',true,async page=>{
    let initial=deltaForm,after='<button>Sign out</button>',submissions=0;
    const events:string[]=[];
    await page.route('**/*',async route=>{
      if(route.request().method()==='POST'){submissions++;await route.fulfill({contentType:'text/html',body:after});}
      else await route.fulfill({contentType:'text/html',body:initial});
    });
    const recover=()=>recoverOnPage(page,credential,3000,{source:recoverySources.delta,onEvent:event=>events.push(event),waitForVerification:false});
    await page.goto(recoverySources.delta.loginUrl);
    assert.equal(await recover(),'authenticated');assert.equal(submissions,1);
    assert.deepEqual(events,['form-password-recognized','password-submitted','session-authenticated']);
    events.length=0;after='<p>Enter the verification code</p>';
    await page.goto(recoverySources.delta.loginUrl);
    assert.equal(await recover(),'verification-required');assert.equal(submissions,2);
    assert.deepEqual(events,['form-password-recognized','password-submitted','verification-ready']);
    events.length=0;after=deltaForm;
    await page.goto(recoverySources.delta.loginUrl);
    assert.equal(await recover(),'unknown-page');assert.equal(submissions,3,'Unchanged sign-in form cannot trigger password retries');
    initial=deltaForm.replace('action="https://www.delta.com"','action="https://example.com"');
    await page.goto(recoverySources.delta.loginUrl);assert.equal(await recover(),'unknown-page');assert.equal(submissions,3);
    assert.equal(await page.locator('#password-input').evaluate((e:HTMLInputElement)=>e.value.length),0);
    initial=deltaForm;
    await page.goto('https://www.alaskaair.com/account/login');assert.equal(await recover(),'unknown-page');assert.equal(submissions,3);
    initial=deltaForm.replace('id="userId-input"','id="other"');
    await page.goto(recoverySources.delta.loginUrl);assert.equal(await recover(),'unknown-page');assert.equal(submissions,3);
    assert.equal(await page.locator('#password-input').evaluate((e:HTMLInputElement)=>e.value.length),0);
    initial=deltaForm.replace('id="userId-input"','id="other"').replace('id="password-input"','id="other-password"');
    await page.goto(recoverySources.delta.loginUrl);assert.equal(await recover(),'unknown-page');assert.equal(submissions,3);
  },store);}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('a replaced document after password submission is polled again without a second submission',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1'},async()=>{
  const {recoverySources}=await import('../../credential-worker/src/recovery.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-recovery-navigation-'));
  const store=new ProfileStore(root);store.create('alaska','fixture');
  try {await withBrowser('alaska','fixture',true,async page=>{
    let submissions=0;let transientReads=0;const events:string[]=[];
    await page.route('**/*',async route=>{
      if(route.request().method()==='POST'){submissions++;await route.fulfill({contentType:'text/html',body:'<button>Sign out</button>'});}
      else await route.fulfill({contentType:'text/html',body:form});
    });
    await page.goto(recoverySources.alaska.loginUrl);
    const source={...recoverySources.alaska,inspect:async()=>{
      if(submissions && transientReads++===0)throw Error('Execution context was destroyed, most likely because of a navigation. fixture-password-canary');
      return submissions?'authenticated':'signed-out';
    }};
    assert.equal(await recoverOnPage(page,credential,4000,{source,onEvent:e=>events.push(e)}),'authenticated');
    assert.equal(submissions,1);assert.ok(transientReads>=4);
    assert.deepEqual(events,['form-password-recognized','password-submitted','session-authenticated']);
  },store);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
