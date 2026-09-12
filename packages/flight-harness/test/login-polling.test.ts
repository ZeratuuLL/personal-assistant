import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ProfileStore} from '../src/profile.js';
import {withBrowser} from '../src/browser.js';
import {waitForAuthentication, airlineSessionState} from '../src/providers/airline-session.js';

test('login waits beyond five minutes, tolerates hydration, isolates restored tabs, and cancels on close',
  {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-poll-'));
    const store = new ProfileStore(root);
    store.create('united', 'fixture');
    const config = {source: 'united' as const, origin: 'https://www.united.com',
      loginUrl: 'https://www.united.com', checkUrl: 'https://www.united.com'};
    try {
      await withBrowser('united', 'fixture', true, async page => {
        await page.context().route('**/*', route => route.fulfill({
          contentType: 'text/html', body: '<button>Sign in</button>',
        }));
        await page.goto(config.origin);
        const unrelated = await page.context().newPage();
        await unrelated.goto(config.origin);
        await unrelated.setContent('<button>Sign out</button>');
        let elapsed = 0;
        const inspect = (p: typeof page) => airlineSessionState(p, config);
        await waitForAuthentication(page, inspect, {
          manual: true, now: () => elapsed, intervalMs: 60_000,
          pause: async ms => {
            elapsed += ms;
            if (elapsed === 360_000) await page.setContent('<button>Sign out</button>');
          },
        });
        assert.ok(elapsed >= 480_000);
        await page.setContent('<button>Sign in</button>');
        elapsed = 0;
        await waitForAuthentication(page, inspect, {
          timeoutMs: 5000, now: () => elapsed,
          pause: async ms => {
            elapsed += ms;
            if (elapsed === 2000) await page.setContent('<button>Sign out</button>');
          },
        });
        assert.ok(elapsed >= 3000);
        elapsed = 0;
        await waitForAuthentication(page, async p => elapsed < 2000 ? 'login-error' : inspect(p), {
          manual: true, now: () => elapsed, pause: async ms => { elapsed += ms; },
        });
        assert.ok(elapsed >= 3000, 'Manual login allows a visible error to clear without closing the browser');
        await page.setContent('<button>Sign in</button>');
        elapsed = 0;
        await assert.rejects(waitForAuthentication(page, inspect, {
          timeoutMs: 2000, now: () => elapsed, pause: async ms => { elapsed += ms; },
        }), {code: 'AUTH_INTERACTION_REQUIRED'});
        await assert.rejects(waitForAuthentication(page, inspect, {
          manual: true, pause: async () => { await page.close(); },
        }), {code: 'BROWSER_CLOSED'});
        assert.equal(unrelated.isClosed(), false);
        await unrelated.close();
      }, store);
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });

test('unrecognized page with blocked first-party data is distinct from layout change and allows hydration',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1'},async()=>{
  const {observeNetwork}=await import('../src/network-diagnostics.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-blocked-data-'));
  const store=new ProfileStore(root);store.create('delta','fixture');
  try {await withBrowser('delta','fixture',true,async page=>{
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));
    await page.goto('https://www.delta.com/skymiles/login');
    const stop=observeNetwork(page,'delta.com');
    await page.route('**/content/fixture', route => route.fulfill({status:444,body:''}));
    await page.evaluate(async () => { await fetch('/content/fixture'); });
    let elapsed=0;
    const clock={timeoutMs:2000,now:()=>elapsed,pause:async(ms:number)=>{elapsed+=ms;}};
    await assert.rejects(waitForAuthentication(page,async()=> 'unknown',clock),{code:'PAGE_DATA_UNAVAILABLE'});
    assert.equal(elapsed,2000);
    elapsed=0;
    await waitForAuthentication(page,async()=>elapsed<500?'unknown':'authenticated',clock);
    stop();
  },store);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
