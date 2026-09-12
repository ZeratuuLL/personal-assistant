import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {withBrowser, type BrowserEngine} from '../src/browser.js';
import {ProfileStore} from '../src/profile.js';
import {migrateProfile} from '../src/profile-migration.js';

for (const engine of ['chrome', 'chrome-standard'] as BrowserEngine[]) {
  test(engine + ' retains session-only cookies after clean browser exit',
    {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-restore-'));
      let store = new ProfileStore(path.join(root, 'checkout'));
      store.create('united', 'fixture');
      try {
        await withBrowser('united', 'fixture', true, async page => {
          await page.route('https://example.test/**', route => route.fulfill({
            contentType: 'text/html', body: '<p>Fixture</p>',
            headers: {'set-cookie': 'fixture_session=retained; Secure; HttpOnly; Path=/'},
          }));
          await page.goto('https://example.test/');
        }, store, engine);
        const moved = new ProfileStore(path.join(root, 'device'));
        await migrateProfile('united', 'fixture', store.root, moved);
        fs.rmSync(store.root, {recursive: true});
        store = moved;
        let received = false;
        await withBrowser('united', 'fixture', true, async page => {
          await page.route('https://example.test/**', async route => {
            received = (await route.request().headerValue('cookie'))?.includes('fixture_session=retained') ?? false;
            await route.fulfill({contentType: 'text/html', body: '<p>Fixture</p>'});
          });
          await page.goto('https://example.test/');
        }, store, engine);
        assert.equal(received, true, 'The source session cookie must survive restart without an explicit expiry');
      } finally { fs.rmSync(root, {recursive:true, force:true}); }
    });
}

for (const engine of ['chrome', 'chrome-standard'] as BrowserEngine[]) {
  test(engine + ' preserves a restored user tab and does not accumulate working tabs',
    {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-tabs-'));
      const store = new ProfileStore(root);
      store.create('united', 'fixture');
      const saved = 'data:text/html,<p>Saved fixture tab</p>';
      let expected = 0;
      try {
        await withBrowser('united', 'fixture', true, async page => {
          const user = await page.context().newPage();
          await user.goto(saved);
          expected = page.context().pages().length;
        }, store, engine);
        await assert.rejects(withBrowser('united', 'fixture', true, async page => {
          assert.equal(page.context().pages().length, expected);
          assert.ok(page.context().pages().some(p => p !== page && p.url() === saved));
          throw new Error('fixture operation failure');
        }, store, engine), {code: 'SITE_CHANGED'});
        await withBrowser('united', 'fixture', true, async page => {
          assert.equal(page.context().pages().length, expected);
          assert.ok(page.context().pages().some(p => p !== page && p.url() === saved));
        }, store, engine);
      } finally { fs.rmSync(root, {recursive: true, force: true}); }
    });
}
