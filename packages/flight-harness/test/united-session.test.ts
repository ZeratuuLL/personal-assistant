import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProfileStore } from '../src/profile.js';
import { withBrowser } from '../src/browser.js';
import { inspectUnitedSession } from '../src/providers/united.js';

test('United opens its greeting menu but requires explicit sign-out evidence',
  {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'united-evidence-'));
    const store = new ProfileStore(root);
    store.create('united', 'fixture');
    try {
      await withBrowser('united', 'fixture', true, async page => {
        await page.route('**/*', route => route.fulfill({
          contentType: 'text/html', body: '<body></body>',
        }));
        await page.goto('https://www.united.com/en/us/');
        await page.setContent('<header><button id="menu">Hi fixture account</button><button id="out" hidden>Sign out</button></header>');
        await page.evaluate(() => document.getElementById('menu')!.onclick = () => {
          document.getElementById('out')!.hidden = false;
        });
        assert.equal(await inspectUnitedSession(page), 'authenticated');
        await page.setContent('<header><button>Hi fixture account</button></header>');
        assert.equal(await inspectUnitedSession(page), 'unknown');
        await page.setContent('<button>Sign in</button><button>Sign out</button>');
        assert.equal(await inspectUnitedSession(page), 'signed-out');
        await page.goto('https://example.com/');
        await page.setContent('<button id="menu">Hi fixture account</button><button>Sign out</button>');
        await page.evaluate(() => document.getElementById('menu')!.onclick = () => {
          document.body.dataset.clicked = 'yes';
        });
        assert.equal(await inspectUnitedSession(page), 'unknown');
        assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
      }, store, 'chrome-standard');
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });

test('ordinary Chrome configuration retains a persistent fixture cookie across restart',
  {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'united-persistence-'));
    const store = new ProfileStore(root);
    store.create('united', 'fixture');
    try {
      await withBrowser('united', 'fixture', true, async page => {
        await page.route('**/*', route => route.fulfill({
          contentType: 'text/html', body: '<button>Sign out</button>',
          headers: {'set-cookie': 'fixture_session=saved; Max-Age=3600; Secure; HttpOnly; Path=/'},
        }));
        await page.goto('https://www.united.com/en/us/');
        assert.equal(await inspectUnitedSession(page), 'authenticated');
      }, store, 'chrome-standard');
      let sentFixtureCookie = false;
      await withBrowser('united', 'fixture', true, async page => {
        await page.route('**/*', async route => {
          const cookie = await route.request().headerValue('cookie');
          sentFixtureCookie = cookie?.includes('fixture_session=saved') ?? false;
          await route.fulfill({contentType: 'text/html', body: sentFixtureCookie ?
            '<button>Sign out</button>' : '<button>Sign in</button>'});
        });
        await page.goto('https://www.united.com/en/us/');
        assert.equal(sentFixtureCookie, true);
        assert.equal(await inspectUnitedSession(page), 'authenticated');
      }, store, 'chrome-standard');
      assert.equal(fs.existsSync(path.join(store.directory('united', 'fixture'), '.harness-lock')), false);
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });
