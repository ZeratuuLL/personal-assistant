import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {sessionState, waitForSession} from '../src/session.js';

test('login follows new tabs, waits through hydration, and distinguishes window closure', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const browser = await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless:true, chromiumSandbox:true});
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.fulfill({contentType:'text/html',body:'<a href="#">Sign in</a><span hidden>Sign out</span>'}));
    const original = await context.newPage();
    await original.goto('https://www.ihg.com/');
    assert.equal(await sessionState(original), 'signed-out');
    const watching = waitForSession(context, false, 3000, 20);
    const popup = await context.newPage();
    await popup.goto('https://www.ihg.com/account');
    await popup.setContent('<a href="#">Sign in</a><span>Sign out</span>');
    await watching;
    await context.close();

    const closedContext = await browser.newContext();
    await closedContext.newPage();
    const closed = assert.rejects(waitForSession(closedContext, true, 3000, 20), error => (error as {code:string}).code === 'BROWSER_CLOSED');
    await closedContext.close();
    await closed;

    const loading = await browser.newContext();
    await loading.route('**/*', route => route.fulfill({contentType:'text/html',body:'<a href="#">Sign in</a>'}));
    const page = await loading.newPage();
    await page.goto('https://www.ihg.com/');
    const result = waitForSession(loading, false, 3000, 20);
    await page.reload();
    await page.setContent('<button>Sign out</button>');
    await result;
    await loading.close();
  } finally {await browser.close();}
});

test('session cookies survive a clean restart with the production browser options', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const {browserOptions, workingPage} = await import('../src/session.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-persistence-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(directory, browserOptions(true));
    await context.route('https://example.test/**', r => r.fulfill({contentType:'text/html', body:'<p>Test</p>'}));
    await context.newPage();
    let page = await workingPage(context);
    assert.ok(context.pages().length >= 1);
    await page.goto('https://example.test/');
    await page.evaluate(() => {document.cookie = 'synthetic_session=present; Secure; SameSite=Lax';});
    await context.close();
    context = await chromium.launchPersistentContext(directory, browserOptions(true));
    await context.route('https://example.test/**', r => r.fulfill({contentType:'text/html', body:'<p>Test</p>'}));
    page = await workingPage(context);
    assert.ok(context.pages().length >= 1);
    await page.goto('https://example.test/');
    assert.equal(await page.evaluate(() => document.cookie.includes('synthetic_session=present')), true);
  } finally {
    await context?.close();
    fs.rmSync(directory, {recursive:true,force:true});
  }
});


test('working-tab cleanup preserves pre-existing tabs on success and failure', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const {withWorkingPage} = await import('../src/session.js');
  const browser = await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless:true, chromiumSandbox:true});
  try {
    const context = await browser.newContext();
    const existing = await context.newPage();
    for (const fail of [false, true]) {
      let created;
      const operation = withWorkingPage(context, async page => {
        created = page;
        assert.equal(existing.isClosed(), false);
        if (fail) throw Error('test failure');
      });
      if (fail) await assert.rejects(operation, /test failure/); else await operation;
      assert.equal(created!.isClosed(), true);
      assert.equal(existing.isClosed(), false);
      assert.deepEqual(context.pages(), [existing]);
    }
  } finally {await browser.close();}
});

test('repeated launches do not accumulate startup tabs or remove another saved tab', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const {launchBrowser, withWorkingPage} = await import('../src/session.js');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-tabs-'));
  let context;
  try {
    let baseline: number | undefined;
    for (let run = 0; run < 3; run++) {
      context = await launchBrowser(directory, true);
      if (!run) {
        const other = await context.newPage();
        await other.goto('data:text/html,<title>Other session tab</title>');
      }
      baseline ??= context.pages().length;
      assert.equal(context.pages().length, baseline);
      await withWorkingPage(context, async () => {
        assert.equal(context!.pages().length, baseline! + 1);
      });
      assert.equal(context.pages().length, baseline);
      assert.ok(context.pages().some(page => page.url().startsWith('data:text/html')));
      await context.close();
    }
  } finally {await context?.close();fs.rmSync(directory,{recursive:true,force:true});}
});


test('manual login stays open beyond five minutes and cancellation ignores unrelated tabs', {skip:process.env.HOTEL_BROWSER_TEST!=='1'},async(t)=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 const realNow=Date.now;let advance=0;
 try{
  const context=await browser.newContext();
  await context.route('https://www.ihg.com/**',route=>route.fulfill({contentType:'text/html',body:'<a href="#">Sign in</a>'}));
  const other=await context.newPage();
  const page=await context.newPage();await page.goto('https://www.ihg.com/');
  t.mock.method(Date,'now',()=>realNow()+advance);
  let settled=false;
  const waiting=waitForSession(context,true,undefined,20,page).finally(()=>{settled=true;});
  const outcome=waiting.then(()=>({ok:true}),error=>({error}));
  await new Promise(resolve=>setTimeout(resolve,60));
  advance=10*60000;
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(settled,false,'manual login must not expire while retrieving credentials');
  await page.setContent('<button>Sign out</button>');
  assert.deepEqual(await outcome,{ok:true});
  const cancelled=await context.newPage();await cancelled.goto('https://www.ihg.com/');
  const closing=assert.rejects(waitForSession(context,true,undefined,20,cancelled),error=>(error as {code:string}).code==='BROWSER_CLOSED');
  await cancelled.close();await closing;
  assert.equal(other.isClosed(),false);
 }finally{await browser.close();}
});
