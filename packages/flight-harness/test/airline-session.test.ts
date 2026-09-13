import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProfileStore } from '../src/profile.js';
import { adapterFor } from '../src/providers/registry.js';
import { parseArgs } from '../src/args.js';
import { withBrowser } from '../src/browser.js';
import { airlineSessionState, verifyAirlineSession } from '../src/providers/airline-session.js';

test('airline profiles with the same alias remain isolated by source', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'airline-profile-'));
  const store = new ProfileStore(root);
  try {
    for (const source of ['alaska', 'delta', 'united'] as const) {
      store.create(source, 'one');
      assert.equal(store.binding(source, 'one').source, source);
      assert.equal(parseArgs(['auth','login','--source',source,'--profile','one']).kind, 'auth-login');
    }
    assert.notEqual(store.directory('delta','one'), store.directory('united','one'));
    await store.remove('delta', 'one', true);
    assert.equal(store.binding('united','one').source, 'united');
    assert.equal(store.binding('alaska','one').source, 'alaska');
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('experimental airline adapters declare observed flows and reject Alaska fare aliases', () => {
  for (const source of ['delta','united'] as const) {
    const adapter = adapterFor(source);
    assert.equal(adapter.flow.roundTrip, 'outbound-then-return');
    assert.equal(adapter.flow.initialRoundTripPrice, 'starting-from');
    assert.throws(()=>adapter.validateSearch!({
      provider:source, profile:'one', origin:'SEA', destination:'SFO',
      depart:'2099-10-15', returnDate:'2099-10-20', adults:1, children:0, points:false,
      outboundFlight:source==='delta'?'DL3991':'UA677',outboundFare:'Main',
    }), {code:'INVALID_INPUT'});
  }
});

test('airline session checks require explicit same-origin evidence and detect challenges',
  {skip:process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'airline-evidence-'));
    const store = new ProfileStore(root);
    try {
      for (const source of ['delta', 'united'] as const) {
        store.create(source, 'one');
        const origin = source === 'delta' ? 'https://www.delta.com' : 'https://www.united.com';
        const config = {source, origin, loginUrl:origin, checkUrl:origin};
        await withBrowser(source, 'one', true, async page => {
          await page.route('**/*', route => route.fulfill({contentType:'text/html', body:'<button>Log Out</button>'}));
          await page.goto(origin);
          await verifyAirlineSession(page, config);
          await page.setContent('<button>Log Out</button><button>Log In</button>');
          assert.equal(await airlineSessionState(page,config), 'signed-out');
          await assert.rejects(verifyAirlineSession(page,config), {code:'AUTH_INTERACTION_REQUIRED'});
          await page.setContent('<button>My Account</button>');
          assert.equal(await airlineSessionState(page,config), 'unknown');
          await page.setContent('<h1>Access Denied</h1><button>Log Out</button>');
          await assert.rejects(verifyAirlineSession(page,config), {code:'ACCESS_CHALLENGE'});
          await page.setContent('<input type="password">');
          assert.equal(await airlineSessionState(page,config), 'signed-out');
          await page.goto('https://example.com');
          assert.equal(await airlineSessionState(page,config), 'unknown');
        }, store);
      }
    } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('WebKit persists separately and releases the profile lock after a failed operation',
  {skip:process.env.FLIGHT_WEBKIT_TEST !== '1'}, async () => {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-webkit-'));
    const store=new ProfileStore(root);
    store.create('united','one');
    const directory=store.directory('united','one');
    fs.writeFileSync(path.join(directory,'chrome-sentinel'),'preserve');
    try {
      await assert.rejects(withBrowser('united','one',true,async page=>{
        await page.route('**/*',r=>r.fulfill({body:'<button>Sign out</button>'}));
        await page.goto('https://www.united.com');
        await page.evaluate(()=>localStorage.setItem('fixture-session','saved'));
        throw new Error('fixture failure');
      },store,'webkit'),{code:'SITE_CHANGED'});
      assert.equal(fs.existsSync(path.join(directory,'.harness-lock')),false);
      await withBrowser('united','one',true,async page=>{
        await page.route('**/*',r=>r.fulfill({body:'<button>Sign out</button>'}));
        await page.goto('https://www.united.com');
        assert.equal(await page.evaluate(()=>localStorage.getItem('fixture-session')),'saved');
      },store,'webkit');
      assert.equal(fs.readFileSync(path.join(directory,'chrome-sentinel'),'utf8'),'preserve');
      assert.equal(fs.statSync(path.join(directory,'.webkit')).mode & 0o777,0o700);
    } finally {fs.rmSync(root,{recursive:true,force:true});}
  });
