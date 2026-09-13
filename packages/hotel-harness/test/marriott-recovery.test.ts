import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {recoverMarriottOnPage, marriottLoginForm} from '../../credential-worker/src/marriott-recovery.js';
import {sessionState, readIdentity, observePage} from '../src/marriott-session.js';

// A structurally faithful stand-in for the live sign-in.mi form observed
// 2026-09-13: one form, one visible text input, one visible password input, one
// enabled "Sign In" submit button. No dynamic React ids are used anywhere, since
// production code must never depend on those either.
const loginHtml = `<form><input type="text"><input type="password"><button type="submit">Sign In</button></form>
<script>window.submissions=0;
document.querySelector('form').onsubmit=async e=>{e.preventDefault();window.submissions++;
  await fetch('/fake-submit',{method:'POST'});document.querySelector('form').remove();};</script>`;

function fakeMarriott(context: import('playwright-core').BrowserContext, state: {authenticated: boolean; memberNumber: string; rememberedOnly?: boolean}) {
  return Promise.all([
    context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html', body: loginHtml})),
    context.route('https://www.marriott.com/mi/phoenix-gateway/session', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({authenticated: state.authenticated})})),
    context.route('https://www.marriott.com/mi/phoenix-account-auth/v2/userDetails', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({
      status: 'ok', message: '', memberNumber: (state.authenticated || state.rememberedOnly) ? state.memberNumber : '', displayMarketingConstentTile: false, pwdPublicKey: 'synthetic-key',
    })})),
    context.route('https://www.marriott.com/fake-submit', route => { state.authenticated = true; return route.fulfill({status: 200, contentType: 'application/json', body: '{}'}); }),
  ]);
}

test('anonymous session reports signed-out and proves no identity', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const browser = await chromium.launch({executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
  try {
    const context = await browser.newContext();
    const state = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'signed-out');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('a remembered member number without an authenticated session is never treated as identity', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const browser = await chromium.launch({executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
  try {
    const context = await browser.newContext();
    // Simulates the sign-in form pre-filling a "remember me" email/member number
    // for a returning visitor who is not actually logged in.
    const state = {authenticated: false, memberNumber: 'synthetic-member-001', rememberedOnly: true};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'signed-out');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('the login form submits exactly once and the resulting session yields the authenticated identity', {skip: process.env.HOTEL_BROWSER_TEST !== '1', timeout: 60000}, async () => {
  const browser = await chromium.launch({executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
  try {
    const context = await browser.newContext();
    const state = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    const stopObserving = observePage(page);
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.ok(await marriottLoginForm(page));
    const events: string[] = [];
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, e => events.push(e), 5000);
    assert.equal(result, 'authenticated');
    assert.equal(await page.evaluate('window.submissions'), 1);
    assert.equal(events.filter(e => e === 'password-form-action').length, 1);
    assert.equal(events.filter(e => e === 'password-submitted').length, 1);
    assert.equal(await readIdentity(page), 'synthetic-member-001');
    stopObserving();
    await context.close();
  } finally { await browser.close(); }
});

test('a structurally unsafe form is never filled and never submitted', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const browser = await chromium.launch({executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
  try {
    const context = await browser.newContext();
    const state = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    // Two password fields: never a recognizable single-account login form.
    await context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html',
      body: `<form><input type="text"><input type="password"><input type="password"><button type="submit">Sign In</button></form><script>window.submissions=0;</script>`}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await marriottLoginForm(page), null);
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 600);
    assert.equal(result, 'unknown-page');
    for (const field of await page.locator('input[type="password"]').all()) assert.equal(await field.inputValue(), '');
    assert.equal(await page.locator('input[type="text"]').inputValue(), '');
    assert.equal(await page.evaluate('window.submissions'), 0);
    await context.close();
  } finally { await browser.close(); }
});

test('a verification challenge is reported without ever filling the password field', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const browser = await chromium.launch({executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
  try {
    const context = await browser.newContext();
    const state = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    await context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html',
      body: `<p>Enter the verification code sent to your device.</p><form><input type="text"><input type="password"><button type="submit">Sign In</button></form><script>window.submissions=0;</script>`}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 2000);
    assert.equal(result, 'verification-required');
    assert.equal(await page.locator('input[type="password"]').inputValue(), '');
    assert.equal(await page.evaluate('window.submissions'), 0);
    await context.close();
  } finally { await browser.close(); }
});

test('a rejected credential is reported once with no further submission attempts', {skip: process.env.HOTEL_BROWSER_TEST !== '1'}, async () => {
  const browser = await chromium.launch({executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
  try {
    const context = await browser.newContext();
    const state = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    await context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html',
      body: `<form><input type="text"><input type="password"><button type="submit">Sign In</button></form>
      <script>window.submissions=0;document.querySelector('form').onsubmit=e=>{e.preventDefault();window.submissions++;
      document.querySelector('form').insertAdjacentHTML('afterend','<p>Incorrect email or password.</p>');};</script>`}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 5000);
    assert.equal(result, 'credential-rejected');
    assert.equal(await page.evaluate('window.submissions'), 1);
    await context.close();
  } finally { await browser.close(); }
});

test('an identity digest mismatch is detectable before any password action', async () => {
  const {establishAccountBinding, accountMatches, newAccountCandidate} = await import('../../flight-harness/src/account-binding.js');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'marriott-mismatch-'));
  try {
    const subdir = newAccountCandidate(directory);
    const binding = establishAccountBinding(directory, 'marriott', 'fixture', subdir, 'synthetic-member-001', {passwordSubmitted: true, browserClosed: true});
    assert.equal(accountMatches(binding, 'synthetic-member-001'), true);
    assert.equal(accountMatches(binding, 'synthetic-member-002'), false);
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
});
