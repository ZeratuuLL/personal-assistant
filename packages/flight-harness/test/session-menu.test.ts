import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ProfileStore} from '../src/profile.js';
import {withBrowser} from '../src/browser.js';
import {inspectSession} from '../src/providers/alaska-session.js';
import {inspectUnitedSession} from '../src/providers/united.js';
import {waitForAuthentication} from '../src/providers/airline-session.js';

test('repeated auth polls leave delayed and already-open account menus open',
  {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-menu-'));
    const store = new ProfileStore(root);
    try {
      for (const source of ['alaska', 'united'] as const) {
        store.create(source, 'fixture');
        await withBrowser(source, 'fixture', true, async page => {
          await page.route('**/*', route => route.fulfill({contentType: 'text/html', body: '<body></body>'}));
          await page.goto(source === 'alaska' ? 'https://www.alaskaair.com/' : 'https://www.united.com/');
          for (const open of [false, true]) {
            await page.setContent('<button id="menu" aria-expanded="' + open + '">' +
              (source === 'alaska' ? 'Sign-in or Profile' : 'Hi fixture') +
              '</button><button id="out" hidden>Sign out</button>');
            await page.evaluate(open => {
              const menu = document.getElementById('menu')!;
              const out = document.getElementById('out')!;
              document.body.dataset.clicks = '0';
              let timer: ReturnType<typeof setTimeout>;
              menu.onclick = () => {
                document.body.dataset.clicks = String(Number(document.body.dataset.clicks) + 1);
                const expanded = menu.getAttribute('aria-expanded') === 'true';
                menu.setAttribute('aria-expanded', String(!expanded));
                clearTimeout(timer);
                if (expanded) out.hidden = true; else timer = setTimeout(() => { out.hidden = false; }, 900);
              };
              if (open) timer = setTimeout(() => { out.hidden = false; }, 900);
            }, open);
            await waitForAuthentication(page, source === 'alaska' ? inspectSession : inspectUnitedSession,
              {timeoutMs: 5000, intervalMs: 50});
            assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'true');
            assert.equal(await page.locator('body').getAttribute('data-clicks'), open ? '0' : '1');
          }
        }, store);
      }
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });
