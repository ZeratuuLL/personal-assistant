import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {recoverMarriottOnPage, marriottLoginForm} from '../../credential-worker/src/marriott-recovery.js';
import {sessionState, readIdentity} from '../src/marriott-session.js';

const gated = {skip: process.env.HOTEL_BROWSER_TEST !== '1'};
const chromeOptions = {executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true} as const;

// A structurally faithful stand-in for the live sign-in.mi form observed
// 2026-09-13: one form, one visible text input, one visible password input, one
// enabled "Sign In" submit button. No dynamic React ids are used anywhere, since
// production code must never depend on those either.
const loginHtml = `<form><input type="text"><input type="password"><button type="submit">Sign In</button></form>
<script>window.submissions=0;
document.querySelector('form').onsubmit=async e=>{e.preventDefault();window.submissions++;
  await fetch('/fake-submit',{method:'POST'});document.querySelector('form').remove();};</script>`;

interface FakeState {authenticated: boolean; memberNumber: string; rememberedOnly?: boolean}
function fakeMarriott(context: import('playwright-core').BrowserContext, state: FakeState) {
  return Promise.all([
    context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html', body: loginHtml})),
    context.route('https://www.marriott.com/mi/phoenix-gateway/session', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({authenticated: state.authenticated})})),
    context.route('https://www.marriott.com/mi/phoenix-account-auth/v2/userDetails', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({
      status: 'ok', message: '', memberNumber: (state.authenticated || state.rememberedOnly) ? state.memberNumber : '', displayMarketingConstentTile: false, pwdPublicKey: 'synthetic-key',
    })})),
    context.route('https://www.marriott.com/fake-submit', route => { state.authenticated = true; return route.fulfill({status: 200, contentType: 'application/json', body: '{}'}); }),
  ]);
}

test('anonymous session reports signed-out and proves no identity', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'signed-out');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('a remembered member number without an authenticated session is never treated as identity', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    // Simulates the sign-in form pre-filling a "remember me" email/member number
    // for a returning visitor who is not actually logged in.
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001', rememberedOnly: true};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'signed-out');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('an authenticated session never survives a subsequent live check that turns signed-out, even with a still-remembered member number', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: true, memberNumber: 'synthetic-member-001', rememberedOnly: true};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'authenticated');
    assert.equal(await readIdentity(page), 'synthetic-member-001');
    state.authenticated = false; // live session now reports signed-out; userDetails still has the remembered number
    assert.equal(await sessionState(page), 'signed-out');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('a failed live session probe never reports a previously observed authenticated state', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: true, memberNumber: 'synthetic-member-001', rememberedOnly: true};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'authenticated');
    await context.route('https://www.marriott.com/mi/phoenix-gateway/session', route => route.abort('failed'));
    assert.equal(await sessionState(page), 'unknown');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('a malformed live session probe never reports a previously observed authenticated state', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: true, memberNumber: 'synthetic-member-001', rememberedOnly: true};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await sessionState(page), 'authenticated');
    await context.route('https://www.marriott.com/mi/phoenix-gateway/session', route => route.fulfill({status: 200, contentType: 'application/json', body: 'not-json'}));
    assert.equal(await sessionState(page), 'unknown');
    assert.equal(await readIdentity(page), null);
    await context.close();
  } finally { await browser.close(); }
});

test('an explicit HTTP 403/429 on the session endpoint is reported as a typed access-denied error, not signed-out', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    await context.route('https://www.marriott.com/mi/phoenix-gateway/session', route => route.fulfill({status: 403, contentType: 'application/json', body: '{}'}));
    await assert.rejects(sessionState(page), (error: unknown) => (error as {code?: string}).code === 'ACCESS_DENIED');
    await assert.rejects(readIdentity(page), (error: unknown) => (error as {code?: string}).code === 'ACCESS_DENIED');
    await context.close();
  } finally { await browser.close(); }
});

test('an HTTP 200 "Access Denied" edge document on the session endpoint is also reported as access-denied', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    await context.route('https://www.marriott.com/mi/phoenix-gateway/session', route => route.fulfill({status: 200, contentType: 'text/html', body: 'Access Denied\nYou don\'t have permission to access this server.'}));
    await assert.rejects(sessionState(page), (error: unknown) => (error as {code?: string}).code === 'ACCESS_DENIED');
    await context.close();
  } finally { await browser.close(); }
});

test('an access-denied userDetails probe is reported even while the session itself is authenticated', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: true, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    await context.route('https://www.marriott.com/mi/phoenix-account-auth/v2/userDetails', route => route.fulfill({status: 429, contentType: 'application/json', body: '{}'}));
    await assert.rejects(readIdentity(page), (error: unknown) => (error as {code?: string}).code === 'ACCESS_DENIED');
    await context.close();
  } finally { await browser.close(); }
});

test('the login form submits exactly once and the resulting session yields the authenticated identity', {...gated, timeout: 60000}, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.ok(await marriottLoginForm(page));
    const events: string[] = [];
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, e => events.push(e), 5000);
    assert.equal(result, 'authenticated');
    assert.equal(await page.evaluate('window.submissions'), 1);
    assert.equal(events.filter(e => e === 'password-form-action').length, 1);
    assert.equal(events.filter(e => e === 'password-submitted').length, 1);
    assert.equal(await readIdentity(page), 'synthetic-member-001');
    await context.close();
  } finally { await browser.close(); }
});

test('a structurally unsafe form is never filled and never submitted', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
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

test('two candidate forms on the same page are never trusted', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    await context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html',
      body: `<form id="a"><input type="text"><input type="password"><button type="submit">Sign In</button></form>
      <form id="b"><input type="text"><input type="password"><button type="submit">Sign In</button></form><script>window.submissions=0;</script>`}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await marriottLoginForm(page), null);
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 600);
    assert.equal(result, 'unknown-page');
    for (const field of await page.locator('input[type="password"]').all()) assert.equal(await field.inputValue(), '');
    await context.close();
  } finally { await browser.close(); }
});

test('a foreign form action is never trusted, and nothing is filled or submitted', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    await context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html',
      body: `<form action="https://evil.test/login"><input type="text"><input type="password"><button type="submit">Sign In</button></form><script>window.submissions=0;</script>`}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await marriottLoginForm(page), null);
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 600);
    assert.equal(result, 'unknown-page');
    assert.equal(await page.locator('input[type="password"]').inputValue(), '');
    await context.close();
  } finally { await browser.close(); }
});

test('a submit button formaction/formtarget override is never trusted', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    await context.route('https://www.marriott.com/sign-in.mi', route => route.fulfill({contentType: 'text/html',
      body: `<form><input type="text"><input type="password"><button type="submit" formaction="https://evil.test/login">Sign In</button></form><script>window.submissions=0;</script>`}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/sign-in.mi');
    assert.equal(await marriottLoginForm(page), null);
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 600);
    assert.equal(result, 'unknown-page');
    assert.equal(await page.locator('input[type="password"]').inputValue(), '');
    await context.close();
  } finally { await browser.close(); }
});

test('an unrelated same-origin page is never treated as the login form, even with an identically shaped form', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
    await fakeMarriott(context, state);
    await context.route('https://www.marriott.com/some-other-page.mi', route => route.fulfill({contentType: 'text/html', body: loginHtml}));
    const page = await context.newPage();
    await page.goto('https://www.marriott.com/some-other-page.mi');
    assert.equal(await marriottLoginForm(page), null);
    const result = await recoverMarriottOnPage(page, {username: 'fixture@example.test', password: 'fixture-secret'}, () => {}, 600);
    assert.equal(result, 'unknown-page');
    assert.equal(await page.locator('input[type="password"]').inputValue(), '');
    assert.equal(await page.evaluate('window.submissions'), 0);
    await context.close();
  } finally { await browser.close(); }
});

test('a verification challenge is reported without ever filling the password field', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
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

test('a rejected credential is reported once with no further submission attempts', gated, async () => {
  const browser = await chromium.launch(chromeOptions);
  try {
    const context = await browser.newContext();
    const state: FakeState = {authenticated: false, memberNumber: 'synthetic-member-001'};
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

test('failed HTTP probes, denied page bodies and successful same-origin login redirects are distinguished', {...gated,timeout:45000}, async()=>{
 const browser=await chromium.launch(chromeOptions);
 try{
  const context=await browser.newContext();
  const state:FakeState={authenticated:true,memberNumber:'synthetic-member-001'};
  await fakeMarriott(context,state);
  const page=await context.newPage();await page.goto('https://www.marriott.com/sign-in.mi');
  await context.route('https://www.marriott.com/mi/phoenix-gateway/session',r=>r.fulfill({status:500,contentType:'application/json',body:'{"authenticated":true}'}));
  assert.equal(await sessionState(page),'unknown');assert.equal(await readIdentity(page),null);
  await context.unroute('https://www.marriott.com/mi/phoenix-gateway/session');
  await context.route('https://www.marriott.com/mi/phoenix-gateway/session',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({authenticated:state.authenticated})}));
  await context.route('https://www.marriott.com/mi/phoenix-account-auth/v2/userDetails',r=>r.fulfill({status:500,contentType:'application/json',body:'{"memberNumber":"synthetic-member-001"}'}));
  assert.equal(await readIdentity(page),null);
  await context.unroute('https://www.marriott.com/mi/phoenix-account-auth/v2/userDetails');
  await context.route('https://www.marriott.com/mi/phoenix-account-auth/v2/userDetails',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({memberNumber:state.memberNumber})}));
  await page.setContent('<h1>Access Denied</h1>');
  await assert.rejects(sessionState(page),{code:'ACCESS_DENIED'});
  const deniedEvents:string[]=[];
  assert.equal(await recoverMarriottOnPage(page,{username:'fixture@example.test',password:'fixture-secret'},e=>deniedEvents.push(e),2000),'network-error');
  assert.ok(deniedEvents.includes('hotel-access-denied'));assert.ok(!deniedEvents.includes('password-form-action'));
  state.authenticated=false;
  await context.route('https://www.marriott.com/sign-in.mi',r=>r.fulfill({contentType:'text/html',body:loginHtml.replace("document.querySelector('form').remove();","location.assign('/account/profile.mi');")}));
  await context.route('https://www.marriott.com/account/profile.mi',r=>r.fulfill({contentType:'text/html',body:'<h1>Account</h1>'}));
  await page.goto('https://www.marriott.com/sign-in.mi');
  const events:string[]=[];
  assert.equal(await recoverMarriottOnPage(page,{username:'fixture@example.test',password:'fixture-secret'},e=>events.push(e),6000),'authenticated');
  assert.equal(events.filter(e=>e==='password-form-action').length,1);
  assert.equal(new URL(page.url()).pathname,'/account/profile.mi');
  await context.close();
 }finally{await browser.close();}
});
