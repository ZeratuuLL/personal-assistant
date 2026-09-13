import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import type {BrowserContext} from 'playwright-core';
import {debuggingEndpoint,profileProcesses} from '../src/background-browser.js';
import {launchBrowser,workingPage,withWorkingPage,closeBrowser} from '../src/session.js';
import {hasCleanSession} from '../src/quiet-session.js';

const run=promisify(execFile);
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

test('debugging endpoint accepts only a Chrome-selected localhost port and browser path',()=>{
  assert.equal(debuggingEndpoint('55123\n/devtools/browser/abc-123\n'),'ws://127.0.0.1:55123/devtools/browser/abc-123');
  for (const input of ['0\n/devtools/browser/abc','65536\n/devtools/browser/abc','123\nws://remote.test/',
    '123\n/devtools/page/abc','123\n/devtools/browser/abc\nextra','123\n/devtools/browser/../abc']) {
    assert.throws(()=>debuggingEndpoint(input));
  }
});

test('process ownership distinguishes exact profiles, other Chrome processes, and helpers',()=>{
  const exe='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const profile='/private/tmp/Hotel Profile/browser';
  assert.deepEqual(profileProcesses([
    ` 12 ${exe} --user-data-dir=${profile} --no-startup-window`,
    ` 13 ${exe} --no-startup-window --user-data-dir=${profile}`,
    ` 14 ${exe} --user-data-dir=${profile}-other`,
    ` 15 ${exe} --user-data-dir=${profile} --type=renderer`,
    ` 16 ${exe}`,
    ` 17 node --user-data-dir=${profile}`,
  ].join('\n'),profile),[12,13]);
});

test('background searches stay off screen across restarts, retain session cookies, and clean up owned tabs',
  {skip:process.env.HOTEL_BACKGROUND_TEST!=='1',timeout:120000},async(t)=>{
  assert.equal(process.platform,'darwin');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-background-'));
  const directory=path.join(root,'browser');
  const portFile=path.join(directory,'DevToolsActivePort');
  const monitorPath=path.join(root,'window-monitor');
  await run('/usr/bin/xcrun',['swiftc',fileURLToPath(new URL('fixtures/window-monitor.swift',import.meta.url)),'-o',monitorPath],{timeout:45000});
  const monitor=spawn(monitorPath,[],{stdio:['ignore','pipe','pipe']});
  let stage='launch';
  const samples:{onScreen:number[];front:number;stage:string}[]=[];
  let buffer='';
  monitor.stdout.setEncoding('utf8');
  monitor.stdout.on('data',(chunk:string)=>{
    buffer+=chunk;
    const lines=buffer.split('\n');buffer=lines.pop()!;
    for (const line of lines) if(line) samples.push({...JSON.parse(line),stage});
  });
  let context:BrowserContext|undefined;
  const ownedPids:number[]=[];
  const assertHidden=()=>{
    assert.ok(samples.length>0,'window observer must be running');
    const visible=samples.find(s=>s.onScreen.some(pid=>ownedPids.includes(pid)));
    const front=samples.find(s=>ownedPids.includes(s.front));
    assert.equal(visible,undefined,`owned Chrome window appeared: ${JSON.stringify(visible)}`);
    assert.equal(front,undefined,`owned Chrome took foreground focus: ${JSON.stringify(front)}`);
  };
  try {
    for (let n=0;n<100 && !samples.length;n++) await pause(25);
    assertHidden();
    fs.mkdirSync(directory,{mode:0o700});
    // A stale endpoint must not be used to attach to some other browser.
    fs.writeFileSync(portFile,'1\n/devtools/browser/stale\n');
    for (let restart=0;restart<3;restart++) {
      // Exercise the ordinary Playwright path first: both a fresh profile and
      // later explicit headless checks must preserve readiness and session auth.
      stage=`ordinary persistent launch ${restart+1}`;
      context=await launchBrowser(directory,true);
      assert.equal(context.pages().length,1,'ordinary Chrome supplies one owned startup page');
      await context.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:'synthetic sign-in'}));
      await withWorkingPage(context,async page=>{
        await page.goto('https://example.test/');
        if(restart===0)await page.evaluate(()=>{document.cookie='synthetic_session=present; Secure; SameSite=Lax';});
        else assert.ok((await page.evaluate(()=>document.cookie)).includes('synthetic_session=present'));
      });
      await closeBrowser(context);context=undefined;
      assert.equal(hasCleanSession(directory),true,'ordinary checks must close their startup tab and preserve readiness');

      stage=`launch ${restart+1}`;
      context=await launchBrowser(directory,false,true);
      // Guard against an accidental ordinary newPage call in production helpers.
      context.newPage=async()=>{throw Error('ordinary newPage is forbidden in background mode');};
      const cdp=await context.browser()!.newBrowserCDPSession();
      const {processInfo}=await cdp.send('SystemInfo.getProcessInfo');
      const pid=processInfo.find(p=>p.type==='browser')!.id;
      ownedPids.push(pid);
      assert.match((await run('/usr/bin/lsappinfo',['info','-only','hidden',String(pid)])).stdout,/"Hidden"\s*=\s*true/);
      let pageTargets=0;
      cdp.on('Target.targetCreated',({targetInfo})=>{if(targetInfo.type==='page')pageTargets++;});
      await cdp.send('Target.setDiscoverTargets',{discover:true});
      assertHidden();
      await context.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:
        '<input aria-label="Name"><button onclick="document.querySelector(\'output\').textContent=document.querySelector(\'input\').value">Apply</button><output></output>'}));
      assert.equal(context.pages().length,0,'no startup or restored working tabs');
      stage='existing background page';
      const existing=await workingPage(context);
      await existing.goto('https://example.test/existing');
      await pause(100);assertHidden();
      stage='concurrent background pages';
      const [first,second]=await Promise.all([workingPage(context),workingPage(context)]);
      assert.notEqual(first,second,'each caller must receive its own requested target');
      await first.close();await second.close();
      assert.deepEqual(context.pages(),[existing]);
      for (const fail of [false,true]) {
        stage='working background page';
        const operation=withWorkingPage(context,async page=>{
          await page.goto('https://example.test/');
          await pause(100);assertHidden();
          assert.ok((await page.evaluate(()=>document.cookie)).includes('synthetic_session=present'));
          stage='form fill and click';
          await page.getByRole('textbox',{name:'Name'}).fill('test');
          await page.getByRole('button',{name:'Apply',exact:true}).click();
          assert.equal(await page.locator('output').textContent(),'test');
          await pause(100);assertHidden();
          // IHG search navigates the same tab. Site-created popups are outside
          // the hidden-window guarantee: a native popup can unhide the app.
          stage='room navigation';
          await page.goto('https://example.test/rooms');
          await pause(150);
          assertHidden();
          if (fail) throw Error('operation failure');
        });
        if (fail) await assert.rejects(operation,/operation failure/);else await operation;
        assert.equal(existing.isClosed(),false);
        assert.deepEqual(context.pages(),[existing],'close only the working tab');
      }
      await existing.close();
      await pause(100);
      assert.equal(pageTargets,5,'each of five workingPage calls creates exactly one page; no saved tabs restore');
      stage='shutdown';
      const start=Date.now();
      await closeBrowser(context);
      context=undefined;
      assert.ok(Date.now()-start<8000,'shutdown must wait for owned Chrome to exit promptly');
      assert.equal(fs.existsSync(portFile),false);
      assert.equal(hasCleanSession(directory),true,'record quiet readiness only after empty, clean shutdown');
      await pause(100);
      assertHidden();
      t.diagnostic(`Restart ${restart+1}: session, form, tab cleanup, focus and window checks passed.`);
    }
  } finally {
    try {if(context)await closeBrowser(context);}
    finally {monitor.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
  }
});
