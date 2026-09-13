import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ProfileStore} from '../src/profile.js';
import {withBrowser} from '../src/browser.js';
import {inspectUnitedLogin} from '../src/providers/united.js';
import {waitForAuthentication} from '../src/providers/airline-session.js';
import {withDiagnostics, startDiagnosticLog, reportFailure} from '../src/diagnostics.js';

test('United identifier failure stops automatic login and preserves HTTP evidence without entered values',
  {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-login-error-'));
    const store = new ProfileStore(path.join(root, 'profiles'));
    store.create('united', 'fixture');
    try {
      await withDiagnostics(async () => {
        const logPath = startDiagnosticLog({source: 'united', profile: 'fixture', operation: 'auth-login'}, root)!;
        let failed: unknown;
        try {
          await withBrowser('united', 'fixture', true, async page => {
            await page.route('**/*', route => route.fulfill({contentType: 'text/html', body:
              '<button>Sign in</button><h2>Something went wrong</h2><section class="app-components-Ciam-styles__innerContainerEmbedded--fixture">' +
              '<form><input id="MPIDEmailField" autocomplete="username" value="SECRET"><h2 id="failure" hidden>Something went wrong</h2></form></section>',
            }));
            await page.goto('https://www.united.com/');
            assert.equal(await inspectUnitedLogin(page), 'signed-out', 'An unrelated page alert is not a login failure');
            await page.route('**/fixture-login', route => route.fulfill({status: 428, body: 'fixture rejection'}));
            await page.evaluate(async () => {
              await fetch('/fixture-login');
              document.getElementById('failure')!.hidden = false;
            });
            await assert.rejects(waitForAuthentication(page, inspectUnitedLogin, {intervalMs: 10}),
              {code: 'LOGIN_FLOW_FAILED'});
            assert.equal(JSON.parse(fs.readFileSync(logPath, 'utf8')).status, 'running');
            await page.setContent('<section class="app-components-Ciam-styles__innerContainer--fixture"><input type="password" value="SECRET"><p>Sorry, something went wrong. Please try again.</p></section>');
            assert.equal(await inspectUnitedLogin(page), 'login-error');
            await page.goto('https://example.test/');
            assert.equal(await inspectUnitedLogin(page), 'unknown');
            await page.goto('https://www.united.com/');
            await page.locator('#failure').evaluate(e => { (e as HTMLElement).hidden = false; });
            await waitForAuthentication(page, inspectUnitedLogin, {intervalMs: 10});
          }, store, 'chrome-standard');
        } catch (error) { failed = error; }
        assert.equal((failed as {code: string}).code, 'LOGIN_FLOW_FAILED');
        const result = reportFailure(failed, {source: 'united', profile: 'fixture', operation: 'auth-login'}, root);
        assert.equal(result.logPath, logPath);
        const text = fs.readFileSync(logPath, 'utf8');
        const log = JSON.parse(text);
        assert.equal(log.status, 'failed');
        assert.ok(log.events.some((e: {step: string}) => e.step === 'network-http-428'));
        assert.ok(log.events.some((e: {step: string}) => e.step === 'login-identifier-error'));
        assert.ok(log.events.some((e: {step: string}) => e.step === 'login-password-error'));
        assert.ok(Number.isInteger(log.browserPid));
        assert.doesNotMatch(text, /SECRET|fixture-login|MPIDEmailField/);
      });
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });
