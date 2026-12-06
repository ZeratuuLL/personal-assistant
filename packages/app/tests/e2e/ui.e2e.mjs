#!/usr/bin/env node
// Browser run of the agent web UI on the seeded stub app (packages/agent/tests/e2e_seed.py); no real runtime is involved.
//   node packages/app/tests/e2e/ui.e2e.mjs [--manifest SEED_JSON] [--url URL] [--out DIR] [--repo DIR] [--headed]
// Without --manifest it starts its own seed and stops it at the end; with it, it drives a seed that is
// already running (its seed.json names the address, the folders and the control folder). The page is
// driven through its data-testid hooks; a model is only ever chosen by committing a model-option of the
// picker, read back from the field's data-value, and a chosen model or effort is saved by the page at
// once: every settings request the page makes is recorded. Each step is judged against what the server saved
// (turns.jsonl, meta.json) and what the stub recorded (invocations.jsonl). Screenshots, two videos and
// results.json go to .dev/agent-web-e2e/run-<time>/evidence/. Exit status 1 when any step failed.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const arg = name => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1] ?? true; };
// The checkout whose app is seeded and whose .dev/ takes the evidence: this file's own, or --repo DIR.
const REPO = path.resolve(arg('repo') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../..'));
const run = path.join(REPO, '.dev/agent-web-e2e', `run-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const out = path.resolve(arg('out') ?? path.join(run, 'evidence'));
fs.mkdirSync(out, {recursive: true});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(probe, what, ms = 20000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { const value = await probe(); if (value) return value; } catch (error) { last = error; } await sleep(100); }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last.message).split('\n')[0]}` : ''}`);
}

// The seeded app.
let seed, manifestPath = arg('manifest');
if (!manifestPath) {
  manifestPath = path.join(run, 'seed', 'seed.json');
  seed = spawn('uv', ['run', '--frozen', 'python', 'packages/agent/tests/e2e_seed.py', '--root', path.dirname(manifestPath)],
    {cwd: REPO, stdio: ['ignore', 'inherit', 'inherit']});
  await until(() => { if (seed.exitCode !== null) throw new Error('the seed exited'); return fs.existsSync(manifestPath); }, 'the seed manifest', 120000);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')), fx = manifest.fixtures;
const base = String(arg('url') ?? manifest.url).replace(/\/$/, '');

// What the server saved and what the stub was launched with.
const api = async (route, body) => {
  const response = await fetch(base + route, body === undefined ? {} :
    {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  return {status: response.status, json: await response.json()};
};
const read = async id => (await api(`/v1/conversations/${id}`)).json;
const listed = async () => (await api('/v1/conversations')).json.conversations;
const jsonl = text => text.split('\n').filter(Boolean).map(line => JSON.parse(line));
const log = id => fs.readFileSync(path.join(manifest.storage, 'conversations', id, 'turns.jsonl'), 'utf8');
const records = id => jsonl(log(id));
const meta = id => JSON.parse(fs.readFileSync(path.join(manifest.storage, 'conversations', id, 'meta.json'), 'utf8'));
const invocations = () => jsonl(fs.readFileSync(path.join(manifest.stub_dir, 'invocations.jsonl'), 'utf8'));
const held = name => until(() => fs.existsSync(path.join(manifest.stub_dir, `hold-${name}.pid`)), `the stub to hold at ${name}`);
const release = name => fs.writeFileSync(path.join(manifest.stub_dir, `release-${name}`), '');
const uid = () => Math.random().toString(36).slice(2, 10).padEnd(8, 'x');
const key = fixture => fixture.preview ? fixture.preview.slice(0, 24) : fixture.model;  // text that picks its list item

// The page.
const chrome = process.env.PA_E2E_CHROME ?? process.env.FLIGHT_TEST_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({executablePath: fs.existsSync(chrome) ? chrome : chromium.executablePath(), headless: !arg('headed')});
let page, touch = false; const foreign = [], pageErrors = [], results = [], posted = [], saves = [], offsite = [];
const savesOf = id => saves.filter(save => save.id === id).map(save => `${save.model}/${save.effort}`);
const stopAt = Date.now() + (Number(arg('max-seconds')) || 900) * 1000;  // later steps are not started after this
const originalCatalog = fs.readFileSync(path.join(manifest.stub_dir, 'catalog-stub-two.json'), 'utf8');
const catalog = runtime => manifest.catalogs[runtime].models, listedModel = (runtime, id) => catalog(runtime).find(one => one.id === id);
const metaText = id => fs.readFileSync(path.join(manifest.storage, 'conversations', id, 'meta.json'), 'utf8');
const T = hook => page.getByTestId(hook);
const texts = () => T('message').allInnerTexts();
const squash = text => text.replace(/\s+/g, ' ').trim();
const shows = text => async () => (await texts()).some(shown => shown.includes(text));
const idle = () => until(async () => !(await T('running').isVisible()), 'the running indicator to clear', 30000);
const shot = name => page.screenshot({path: path.join(out, `${name}.png`)});
const fits = async where => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `sideways overflow ${where}`);
async function newPage(name, options) {
  const context = await browser.newContext({...options, recordVideo: {dir: path.join(out, `video-${name}`)}});
  // Nothing in this run leaves the machine: a request to any other address, from the page or from a tab
  // a link opens, is recorded and dropped before it is sent.
  await context.route(url => !String(url).startsWith(base + '/'), route => {
    const navigation = route.request().isNavigationRequest();
    offsite.push({url: route.request().url(), navigation});
    // A navigation is answered here with an empty local page, so the tab it opened can be looked at;
    // anything else is simply dropped. Either way the address itself is never contacted.
    return navigation ? route.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><title>not fetched</title>'}) : route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('request', request => {
    if (!request.url().startsWith(base + '/')) foreign.push(request.url());
    const selection = request.method() === 'POST' && /\/v1\/conversations(?:\/([0-9a-f]+)\/settings)?$/.exec(request.url());
    if (selection) {
      let body; try { body = request.postDataJSON(); } catch { body = {model: request.postData()}; }  // whatever was sent as a selection
      posted.push(body);
      if (selection[1]) saves.push({id: selection[1], model: body?.model, effort: body?.effort});  // one automatic save
    }
  });
  page.on('pageerror', error => pageErrors.push(String(error)));
  await page.goto(base + '/');
  return context;
}
async function openSession(id, pick, {settled = true} = {}) {
  if (!(await T('session-item').first().isVisible().catch(() => false))) await page.goto(base + '/');
  // By its link, not its text: the item shows the current model, which these steps change.
  const item = page.locator(`[data-testid="session-item"][href$="${id}"]`);
  await until(async () => (await item.count()) === 1, `exactly one list item for "${pick}"`);
  await item.click();
  // Open means this conversation's own thread is on screen: seeded chats share models, so the committed
  // model alone would also match the conversation that was open before.
  const saved = await read(id), gone = new Set(saved.turns.filter(turn => turn.dismissed).map(turn => turn.turn));
  const first = saved.messages.find(message => !gone.has(message.turn));
  // `settled: false` is for a chat whose save is unresolved: its field need not show the saved model then.
  await until(async () => (await page.evaluate(() => location.hash)).endsWith(id) && (!settled || (await committed('settings-model')) === meta(id).model) &&
    (first ? (await texts())[0]?.includes(first.text) : (await T('message').count()) === 0), `the conversation "${pick}" to open`);
}
async function send(text) { await T('composer').fill(text); await T('send').click(); }
// A model is chosen only by committing one of the picker's options; nothing is typed in as a model.
const press = locator => touch ? locator.tap() : locator.click();
const option = id => page.locator(`[data-testid="model-option"][data-value="${id}"]`);
const offered = () => T('model-option').evaluateAll(all => all.map(one => one.dataset.value));
const committed = hook => T(hook).getAttribute('data-value');
const efforts = hook => T(hook).locator('option').evaluateAll(all => all.map(one => one.value).filter(Boolean));
// A loaded list may show no status line at all; then a usable model field is what says it loaded.
const catalogIs = (status, reason) => until(async () => {
  if (status === 'ok' && !(await T('catalog-status').count())) {
    const field = (await T('settings-model').isVisible()) ? T('settings-model') : T('model-input');
    return (await field.isVisible()) && (await field.isEnabled());
  }
  return (await T('catalog-status').getAttribute('data-status')) === status &&
    (!reason || (await T('catalog-status').getAttribute('data-reason')) === reason);
}, `the catalog to be ${reason ?? status}`);
async function pick(hook, id, effort) {
  await press(T(hook));  // opens the whole catalog
  if (touch) assert.ok((await option(id).boundingBox()).height >= 43.5, 'a model option is a 44 px touch target');
  await press(option(id));
  await until(async () => (await committed(hook)) === id, `${id} to be committed in ${hook}`);
  if (effort) await T(hook === 'model-input' ? 'effort-select' : 'settings-effort').selectOption(effort);
}
// A chosen model or effort is saved by the page itself: there is no Save step (superseded), so a change is
// just the choice, and it is done when the server's file and the controls both hold it.
const savedAs = (id, model, effort) => until(async () => meta(id).model === model && meta(id).effort === effort &&
  (await committed('settings-model')) === model && (await T('settings-effort').inputValue()) === effort, `${model}/${effort} to be saved and shown`);
async function changeSettings(id, model, effort) {
  await pick('settings-model', model, effort); await savedAs(id, model, effort);
}
// Hold back or replace the answer to one conversation's settings request, with no hook in the page:
// the request still reaches the server unless `refuse` answers in its place.
const settingsRoute = id => `**/v1/conversations/${id}/settings`;
async function slowSaves(id, ms, refuse) {
  await page.route(settingsRoute(id), async route => {
    const response = refuse ? null : await route.fetch();
    await sleep(ms);
    await (refuse ? route.fulfill({status: refuse.status, contentType: 'application/json', body: JSON.stringify({error: refuse.error})})
      : route.fulfill({response})).catch(() => {});  // the page may have moved on
  });
}
// A save whose answer is lost: the server applies it, the page never hears. Until the page has read the
// chat again it cannot know which settings are saved, so it must say so and lock Send and the settings.
const chatRoute = id => `**/v1/conversations/${id}`;  // the chat's own read; not its settings or turns
const saveState = () => page.locator('#settings').getAttribute('data-save-state');
const loseSaveAnswer = id => page.route(settingsRoute(id), async route => {
  await route.fetch().catch(() => {}); await route.abort('failed').catch(() => {});
});
const onReads = (id, act) => page.route(chatRoute(id), route => route.request().method() === 'GET' ? act(route) : route.continue());
async function lockedWhileUnknown(why) {
  const state = await saveState(), status = (await T('settings-status').innerText().catch(() => '')).trim();
  assert.ok(!['idle', 'saved'].includes(state), `${why}: the panel says "${state}", as if the save were settled`);
  assert.ok(await T('send').isDisabled() && await T('settings-model').isDisabled() && await T('settings-effort').isDisabled(),
    `${why}: Send, model and effort are locked`);
  assert.ok(status && await T('settings-status').isVisible(), `${why}: the panel says what is going on`);
  return status;
}
// A real attempt to send, by pointer and by keyboard, whatever the controls look like.
async function tryToSend() {
  await T('send').click({force: true, timeout: 1000}).catch(() => {});
  await T('composer').press('Enter', {timeout: 1000}).catch(() => {});
}
// The stub-two catalog is read from a fixture file by the server's own catalog driver. A page whose list
// loaded has no refresh control (superseded: these steps used to press one), so a changed catalog is
// brought in as deliberate test setup: rewrite the fixture, have the server's own refresh route read it,
// then open the page afresh, which loads the list by itself. `change` gets the fixture
// ({pages: [[{name, title, resolves_to, efforts, default}]]}); the result is the catalog's new status.
const fixturePath = () => path.join(manifest.stub_dir, 'catalog-stub-two.json');
const setCatalog = change => { const fixture = JSON.parse(originalCatalog); fs.writeFileSync(fixturePath(), JSON.stringify(change(fixture) ?? fixture)); };
async function recatalog(change) {
  setCatalog(change);
  return (await api('/v1/runtimes/stub-two/models/refresh', {})).json.status;
}
// The one catalog control is Retry (catalog-refresh), and only while the list has failed to load.
const retryShown = async () => (await T('catalog-refresh').count()) > 0 && await T('catalog-refresh').first().isVisible();
const noRetry = async where => assert.equal(await retryShown(), false, `a refresh or retry control is shown ${where}, although the list loaded`);
// A list that loaded with models shows no catalog row at all: no control, no status line, no count of models.
async function quietCatalog(where) {
  await noRetry(where);
  const row = (await T('catalog-status').count()) > 0 && await T('catalog-status').first().isVisible();
  assert.equal(row, false, `a catalog status row is shown ${where}, although the list loaded normally`);
}
// The open conversation against its saved read: messages in order, a reason per unfinished turn that
// is not dismissed, nothing of a dismissed turn, every launched turn carrying its own settings, and a
// settings badge only on the first launched turn shown and on each one whose settings differ from the last.
async function compare(id, pick) {
  await openSession(id, pick);
  const saved = await read(id), hidden = new Set(saved.turns.filter(turn => turn.dismissed).map(turn => turn.turn));
  const unfinished = message => message.role === 'user' && !['completed', 'running'].includes(message.status);
  const shown = await texts(), body = await page.locator('body').innerText(); let at = 0;
  for (const message of saved.messages) {
    if (hidden.has(message.turn)) { assert.ok(!body.includes(message.text), `${pick}: dismissed turn ${message.turn} is shown`); continue; }
    if (unfinished(message)) continue;
    // A user message is shown exactly as saved. A reply is rendered as Markdown, where a line break inside a
    // paragraph is only spacing, so a plain reply is matched with runs of white space counted as one space.
    const found = shown.findIndex((text, index) => index >= at && (message.role === 'user' ? text.includes(message.text)
      : squash(text).includes(squash(message.text))));
    assert.ok(found >= 0, `${pick}: saved ${message.role} message of turn ${message.turn} is missing or out of order`);
    at = found + 1;
  }
  const open = saved.messages.filter(message => unfinished(message) && !hidden.has(message.turn)), notices = await T('notice').allInnerTexts();
  assert.equal(notices.length, open.length, `${pick}: one notice per unfinished turn`);
  // A notice names the saved outcome, and the saved reason unless that only repeats it ("turn interrupted").
  open.forEach((message, index) => {
    const reason = message.reason && message.reason.toLowerCase() !== `turn ${message.status}` ? message.reason : '';
    for (const part of [message.status, reason]) assert.ok(notices[index].toLowerCase().includes(part.toLowerCase()),
      `${pick}: notice ${index + 1} ("${notices[index].split('\n')[0]}") lacks "${part}"`);
  });
  const launched = saved.turns.filter(turn => turn.model && !hidden.has(turn.turn));
  const expected = launched.map((turn, index) => ({turn: String(turn.turn), model: turn.model, effort: turn.effort,
    badge: index === 0 || turn.model !== launched[index - 1].model || turn.effort !== launched[index - 1].effort}));
  assert.deepEqual((await turnsShown()).filter(shown => shown.model), expected, `${pick}: per-turn settings and badges`);
  const badges = await T('turn-settings').allInnerTexts(), changes = expected.filter(turn => turn.badge);
  assert.equal(badges.length, changes.length, `${pick}: one badge per change of settings`);
  changes.forEach((turn, index) => assert.ok(badges[index].includes(turn.model) && badges[index].includes(turn.effort),
    `${pick}: badge ${index + 1} ("${badges[index]}") is not ${turn.model}/${turn.effort}`));
}
// Each exchange on screen: its turn, the settings it carries and whether it shows a settings badge.
const turnsShown = () => page.locator('article.exchange').evaluateAll(all => all.map(one => ({
  turn: one.dataset.turn, model: one.dataset.model ?? null, effort: one.dataset.effort ?? null,
  badge: !!one.querySelector('[data-testid="turn-settings"]')})));
async function check(name, step) {
  let result = {name, status: 'passed'};
  try { if (Date.now() > stopAt) throw new Error('not run: the time allowed for this run was used up'); await step(); } catch (error) {
    result = {name, status: 'failed', detail: String(error.message ?? error)};
    await shot(`FAILED-${name.split(' ')[0].replace(/\W/g, '-')}`).catch(() => {});
  }
  results.push(result);
  console.log(`${result.status.toUpperCase()}  ${name}${result.detail ? `\n        ${result.detail}` : ''}`);
}

// Markdown replies. A reply is a file the stub plays back exactly (`reply:NAME`), so its Markdown is known
// to the character. The addresses are never fetched: every request off this app is dropped (see newPage).
const NWS = 'https://forecast.weather.gov/product.php?site=SEW&issuedby=SEW&product=AFD';
const NOAA = 'https://www.weather.gov/wrh/TextProduct?product=afdsew&q=Seattle%2C%20WA&unit=0';
const replyFile = (name, text) => fs.writeFileSync(path.join(manifest.stub_dir, `reply-${name}.txt`), text);
const lastReply = () => page.locator('[data-testid="message"][data-role="assistant"]').last();
const lastOwn = () => page.locator('[data-testid="message"][data-role="user"]').last();
// What the last reply is made of, read in the page.
const replyDom = () => lastReply().evaluate(node => {
  const all = selector => [...node.querySelectorAll(selector)];
  return {
    html: node.innerHTML, text: node.innerText,
    tags: [...new Set(all('*').map(one => one.tagName.toLowerCase()))].sort(),
    handlers: all('*').flatMap(one => [...one.attributes].filter(attribute => attribute.name.startsWith('on')).map(attribute => `${one.tagName}.${attribute.name}`)),
    paragraphs: all('p').map(one => one.textContent), strong: all('strong').map(one => one.textContent),
    bullets: all('ul > li').map(one => one.textContent.trim()), steps: all('ol > li').map(one => one.textContent.trim()),
    inlineCode: all('code').filter(one => !one.closest('pre')).map(one => one.textContent), blocks: all('pre').map(one => one.textContent.trim()),
    links: all('a').map(one => ({text: one.textContent, href: one.getAttribute('href'), protocol: one.protocol, target: one.target, rel: one.rel})),
  };
});
// Whatever a reply says, it makes no element that loads or runs anything, and its links are web addresses
// that open in a new tab with no handle on this page.
const NEVER_MADE = ['img', 'script', 'iframe', 'svg', 'object', 'embed', 'style', 'form', 'input', 'link', 'meta', 'base', 'video', 'audio', 'source', 'picture', 'math'];
function assertInert(dom, where) {
  assert.deepEqual(dom.tags.filter(tag => NEVER_MADE.includes(tag)), [], `${where}: an element that loads or runs something was made`);
  assert.deepEqual(dom.handlers, [], `${where}: an event handler attribute was made`);
  for (const link of dom.links) {
    assert.ok(['https:', 'http:'].includes(link.protocol), `${where}: "${link.text}" links to ${link.href}, which is not a web address`);
    assert.ok(link.target === '_blank' && /\bnoopener\b/.test(link.rel) && /\bnoreferrer\b/.test(link.rel),
      `${where}: "${link.text}" must open in a new tab with rel noopener noreferrer (target "${link.target}", rel "${link.rel}")`);
  }
}
// How an element's text reads: its colour, the first solid background behind it, and their contrast (WCAG).
const ink = locator => locator.evaluate(node => {
  const parts = colour => { const n = (colour.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number); return colour.startsWith('color(') ? [n[0] * 255, n[1] * 255, n[2] * 255, n[3]] : n; };
  const light = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  let ground = 'rgb(255, 255, 255)';
  for (let at = node; at; at = at.parentElement) {
    const colour = getComputedStyle(at).backgroundColor, alpha = parts(colour)[3];
    if (parts(colour).length >= 3 && (alpha === undefined || alpha >= 0.5)) { ground = colour; break; }
  }
  const style = getComputedStyle(node), [high, low] = [light(parts(style.color)), light(parts(ground))].sort((a, b) => b - a);
  return {color: style.color, ground, groundLight: light(parts(ground)), contrast: (high + 0.05) / (low + 0.05), underlined: style.textDecorationLine.includes('underline')};
});
let md;  // the chat used for Markdown replies: {id}
const mdShown = () => until(async () => (await page.evaluate(() => location.hash)).endsWith(md.id) &&
  (await T('message').count()) === (await read(md.id)).messages.length, 'the Markdown chat to be shown with all its messages');
// Press a link in a reply and say what happened, in plain values only (a Playwright page must never be
// handed to an assertion: describing one for a failure message does not finish). Every wait is bounded.
// `asked` is what the new tab requested, which never left this machine; `address` is where it ended up;
// `opener` and `referrer` are what the opened document itself can see of the chat it came from.
const within = (promise, ms, what) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} took more than ${ms} ms`)), ms))]);
async function follow(link, label) {
  const before = offsite.length, opened = page.context().waitForEvent('page', {timeout: 8000});
  await press(link);
  const tab = await opened;
  try {
    await within(tab.waitForLoadState('domcontentloaded'), 8000, `the new tab for "${label}" to load`);
    const seen = await within(tab.evaluate(() => ({opener: window.opener === null ? 'none' : 'present', referrer: document.referrer})),
      5000, `looking inside the new tab for "${label}"`);
    return {asked: offsite.slice(before), address: tab.url(), ...seen};
  } finally { await within(tab.close(), 5000, 'closing the new tab').catch(() => {}); }
}

let fresh;  // the conversation created through the page: {id, pick}
try {
  const desktop = await newPage('desktop', {viewport: {width: 1280, height: 800}});

  await check('T1/T4 launch, restart, every saved session once with its history', async () => {
    await T('session-list').waitFor(); await T('new-chat').waitFor(); await fits('at 1280 px'); await shot('01-launch');
    fs.writeFileSync(path.join(manifest.control, 'restart'), '');
    await until(() => !fs.existsSync(path.join(manifest.control, 'restart')), 'the server to restart', 60000);
    await page.reload();
    const count = (await listed()).length;
    await until(async () => (await T('session-item').count()) === count, `${count} sessions listed`);
    for (const [name, fixture] of Object.entries(fx)) {
      const text = await T('session-item').filter({hasText: key(fixture)}).innerText();  // strict: exactly one
      for (const part of [fixture.runtime, meta(fixture.id).model, meta(fixture.id).effort]) assert.ok(text.includes(part), `${name}: list item lacks ${part}`);
    }
    await shot('02-after-restart');
    for (const [name, fixture] of Object.entries(fx)) { await compare(fixture.id, key(fixture)); await shot(`03-history-${name}`); }
  });

  await check('T2 create a session; its message is saved and launched exactly once', async () => {
    const known = new Set((await listed()).map(item => item.id)), u = uid();
    const text = `${u} hello from the browser. text:Hello_back_${u}. final`;
    const options = hook => T(hook).locator('option').evaluateAll(all => all.map(o => ({value: o.value, off: o.disabled})));
    await T('new-chat').click();
    for (const runtime of manifest.runtimes) assert.equal((await options('runtime-select')).find(o => o.value === runtime.name)?.off, !runtime.installed, `${runtime.name} offered, disabled only when not installed`);
    await T('runtime-select').selectOption('stub-two'); await catalogIs('ok');
    await quietCatalog('in a new chat');  // the list loaded by itself on choosing the backend
    // The model is a committed catalog option (it used to be typed), and the efforts offered are that
    // model's own (they used to be the runtime's whole list).
    await pick('model-input', 'nova-large');
    assert.deepEqual(await efforts('effort-select'), listedModel('stub-two', 'nova-large').efforts, 'the efforts of the chosen model');
    await T('effort-select').selectOption('max'); await shot('04-new-chat');
    await send(text);
    await until(shows(`Hello back ${u}.`), 'the reply'); await idle();
    const added = (await listed()).filter(item => !known.has(item.id));
    assert.deepEqual(added.map(item => [item.runtime, item.model, item.effort]), [['stub-two', 'nova-large', 'max']], 'one conversation with the chosen settings');
    fresh = {id: added[0].id, pick: text.slice(0, 24)};
    assert.equal(records(fresh.id).filter(record => record.type === 'user' && record.text === text).length, 1, 'one saved user record');
    const launched = invocations().filter(invocation => invocation.prompt === text);
    assert.deepEqual(launched.map(invocation => invocation.argv), [['--model', 'nova-large', '--effort', 'max']], 'one launch with the exact text');
    assert.equal((await texts()).filter(shown => shown.includes(text)).length, 1, 'the message is shown once');
    await shot('05-created');
  });

  await check('T3 a held reply shows its first part while running, then the rest', async () => {
    const u = uid();
    await send(`${u} stream. text:First_part_${u} hold:${u} text:_then_the_rest_${u}. final`); await held(u);
    await until(shows(`First part ${u}`), 'the first part');
    assert.ok(await T('running').isVisible(), 'running indicator while held');
    assert.ok(!(await shows(`then the rest ${u}`)()), 'the rest is not shown before release');
    assert.equal((await read(fresh.id)).messages.at(-1).status, 'running'); await shot('06-streaming-held');
    release(u);
    await until(shows(`First part ${u} then the rest ${u}.`), 'the whole reply'); await idle();
    assert.equal(records(fresh.id).at(-1).reply, `First part ${u} then the rest ${u}.`, 'saved reply'); await shot('07-streaming-done');
  });

  // The stub also plays the tool server (`event:` steps): it writes task-tool events to the turn's sink.
  await check('E1 a task tool\'s sign-in line shows while the turn runs; a reloaded page joins the running turn and gets its later events and its end with no read on a timer; the task runs once', async () => {
    const u = uid(), a = `${u}a`, b = `${u}b`, line = `Sign in in the window ${u}`;
    const text = `${u} task. text:Before_${u} event:started event:readiness:${line.replaceAll(' ', '_')} hold:${a} event:result hold:${b} text:_after_${u}. final`;
    const reads = [], follows = [], launchedBefore = invocations().length;
    const watch = request => {
      if (request.method() !== 'GET') return;
      if (request.url() === `${base}/v1/conversations/${fresh.id}`) reads.push(request.url());
      if (/\/turns\/\d+\/events\?after=\d+$/.test(request.url())) follows.push(request.url().split('/v1/')[1]);
    };
    await send(text); await held(a);
    await until(async () => (await T('readiness').innerText()).includes(line), 'the sign-in line');
    assert.equal(await T('readiness').count(), 1, 'one sign-in line');
    assert.ok(await T('running').isVisible(), 'the turn is still running'); await shot('07a-readiness');
    assert.equal((await T('readiness').locator('a, button, input').count()), 0, 'the line is for display only');

    // The page is loaded afresh while the tool call is pending: everything it had is gone.
    page.on('request', watch);
    try {
      await page.reload();
      await until(async () => (await T('readiness').count()) === 1 && (await T('readiness').innerText()).includes(line), 'the sign-in line after a reload');
      await until(shows(`Before ${u}`), 'the reply so far, sent again by the stream');
      const turn = (await read(fresh.id)).running_turn;
      assert.deepEqual(follows, [`conversations/${fresh.id}/turns/${turn}/events?after=0`], 'the page joined the running turn once');
      await sleep(5000);  // longer than two of the timed reads the page used to make
      assert.deepEqual([reads.length, follows.length], [1, 1], 'while it waits, the page reads nothing again');

      release(a);
      await until(async () => (await T('readiness').count()) === 0, 'the sign-in line to go when the call is over');
      assert.ok(await T('running').isVisible(), 'still running after the tool call');
      release(b);
      await until(shows(`Before ${u} after ${u}.`), 'the whole reply'); await idle();
      assert.deepEqual([reads.length, follows.length], [2, 1], 'one read when the turn ended, and no other');
    } finally { page.off('request', watch); }
    assert.equal(invocations().length, launchedBefore + 1, 'the task was launched once');
    assert.equal(records(fresh.id).filter(record => record.type === 'user' && record.text === text).length, 1, 'one saved user record');
    assert.equal(records(fresh.id).at(-1).reply, `Before ${u} after ${u}.`, 'saved reply');
    assert.equal((await texts()).filter(shown => shown.includes(text)).length, 1, 'the message is shown once'); await shot('07b-rejoined');
  });

  await check('T10 markup in a message and in its reply is shown as text and never runs', async () => {
    await openSession(fresh.id, fresh.pick);
    // The reply is now rendered as Markdown, so the marker has no underscores (Markdown emphasis) and the
    // reply is matched with white space counted as one space. Raw HTML must still come out as plain text.
    const text = `${uid()} <img src=x onerror="window.paRan=1"> <script>window.paRan=2</script> <b>bold</b> echo final`;
    const literal = async () => (await texts()).filter(shown => squash(shown).includes(text)).length;
    await send(text);  // the stub's echo step replies with the whole prompt
    await until(async () => (await literal()) === 2, 'the message and its reply shown literally'); await idle();
    await page.reload(); await compare(fresh.id, fresh.pick); await sleep(300);
    assert.equal(await literal(), 2, 'both still literal after a reload');
    assert.ok((await page.locator('[data-testid="message"][data-role="user"]').allInnerTexts()).some(shown => shown.includes(text)), 'the user message exactly as typed');
    assert.equal(await T('message').locator('img, script, b').count(), 0, 'no element was made from the markup');
    assert.equal(await page.evaluate(() => window.paRan), undefined, 'the markup did not run'); await shot('07b-markup');
  });

  await check('M1 a Markdown reply is rendered (bold, paragraphs, lists, code, links with exact addresses); the user message and the saved text stay as written', async () => {
    const created = await api('/v1/conversations', {runtime: 'stub-one', model: 'nova-small', effort: 'low'}), u = uid();
    assert.equal(created.status, 201); md = {id: created.json.id};
    const code = 'wind = "S 10 mph"  # <b>not bold</b> **not strong**';
    const reply = ['The **short version**: rain tonight, clearing by noon.', '',
      `Sources: [NWS Seattle forecast](${NWS}) and [NOAA text product](${NOAA}).`, '',
      '- First item with `inline code`', '- Second item', '', '1. Step one', '2. Step two', '', '```', code, '```', '', 'Stay dry.'].join('\n');
    replyFile(`md-${u}`, reply);
    const text = `${u} **not bold for me** and [not a link](https://example.test/x?a=1&b=2) <b>plain</b> \`not code\` reply:md-${u} final`;
    await page.goto(`${base}/#/c/${md.id}`); await page.reload(); await mdShown();
    await send(text); await until(async () => (await lastReply().count()) > 0 && (await replyDom()).links.length === 2, 'the rendered reply'); await idle();
    const dom = await replyDom();
    assert.deepEqual(dom.strong, ['short version']);
    assert.deepEqual(dom.paragraphs.map(squash), ['The short version: rain tonight, clearing by noon.', 'Sources: NWS Seattle forecast and NOAA text product.', 'Stay dry.']);
    assert.deepEqual([dom.bullets, dom.steps], [['First item with inline code', 'Second item'], ['Step one', 'Step two']]);
    assert.deepEqual([dom.inlineCode, dom.blocks], [['inline code'], [code]], 'code is shown as written, marks and tags included');
    assert.deepEqual(dom.links.map(link => [link.text, link.href]), [['NWS Seattle forecast', NWS], ['NOAA text product', NOAA]], 'each link keeps its exact address');
    assertInert(dom, 'the Markdown reply');
    assert.ok(!/\*\*|\]\(|`/.test(dom.text.replace(code, '')), 'no Markdown marks are left showing outside the code block');
    // The message the user typed is not Markdown: every mark and tag in it is shown as typed.
    assert.ok((await lastOwn().innerText()).includes(text), 'the user message exactly as typed');
    assert.equal(await lastOwn().locator('strong, em, a, b, code, p, ul, ol').count(), 0, 'nothing in the user message was rendered');
    // Storage and the turn's own settings are untouched by rendering.
    assert.deepEqual([(await read(md.id)).messages.map(message => message.text), records(md.id).at(-1).reply], [[text, reply], reply], 'saved exactly as sent');
    assert.deepEqual(await turnsShown(), [{turn: '1', model: 'nova-small', effort: 'low', badge: true}]);
    await shot('M1-markdown-reply');
    await page.reload(); await mdShown();
    assert.equal((await replyDom()).html, dom.html, 'the saved reply is rendered exactly as the arriving one was');
  });

  await check('M2 a link in a reply opens its exact address in a new tab and leaves the chat open and unchanged', async () => {
    const here = page.url(), shown = await texts(), away = foreign.length;
    for (const [label, address] of [['NWS Seattle forecast', NWS], ['NOAA text product', NOAA]]) {
      const opened = await follow(lastReply().locator('a', {hasText: label}).first(), label);
      assert.deepEqual(opened.asked, [{url: address, navigation: true}], `"${label}": one request, a navigation of the new tab to the exact address (answered here, never sent)`);
      assert.equal(opened.address, address, `"${label}": the new tab is at the exact address`);
      assert.deepEqual([opened.opener, opened.referrer], ['none', ''], `"${label}": the new tab has no handle on the chat and is not told where it came from`);
    }
    assert.deepEqual([page.url(), await texts(), foreign.length], [here, shown, away], 'the chat is still open, unchanged, and asked for nothing elsewhere');
  });

  await check('M3 a reply arriving in pieces, cut inside bold and inside a link, raises no error and ends as the same Markdown', async () => {
    const u = uid(), errors = pageErrors.length;
    const parts = ['Tonight **heavy ra', 'in** is likely. See [NWS Seattle fore', `cast](${NWS}) and \`gusts to 40\`.`];
    parts.forEach((part, index) => replyFile(`p${index}-${u}`, part));
    await mdShown();
    await send(`${u} in pieces. reply:p0-${u} hold:a${u} reply:p1-${u} hold:b${u} reply:p2-${u} final`);
    for (const [hold, seen] of [[`a${u}`, 'Tonight'], [`b${u}`, 'is likely']]) {
      await held(hold);
      await until(async () => squash(await lastReply().innerText()).includes(seen), `"${seen}" to show while the Markdown is incomplete`);
      assertInert(await replyDom(), 'the incomplete reply');
      assert.deepEqual([await T('running').isVisible(), pageErrors.length], [true, errors], 'still running, and no page error on incomplete Markdown');
      await shot(`M3-incomplete-${hold.slice(0, 1)}`); release(hold);
    }
    await until(async () => (await replyDom()).links.length === 1, 'the finished reply'); await idle();
    const dom = await replyDom();
    assert.deepEqual([dom.strong, dom.links.map(link => [link.text, link.href]), dom.inlineCode, dom.paragraphs.map(squash)],
      [['heavy rain'], [['NWS Seattle forecast', NWS]], ['gusts to 40'], ['Tonight heavy rain is likely. See NWS Seattle forecast and gusts to 40.']]);
    assertInert(dom, 'the finished reply');
    assert.deepEqual([pageErrors.length, records(md.id).at(-1).reply], [errors, parts.join('')], 'no page error, and saved exactly as sent');
    await shot('M3-finished'); await page.reload(); await mdShown();
    assert.equal((await replyDom()).html, dom.html, 'the saved reply is rendered exactly as the one that arrived in pieces');
  });

  await check('M4 raw HTML and unsafe links in a reply stay inert: nothing runs, nothing is fetched, and only web addresses become links', async () => {
    const u = uid(), requests = offsite.length, away = foreign.length, errors = pageErrors.length;
    const hostile = ['<img src="https://offhost.example.test/pixel.png" onerror="window.paMd=1">', '<script>window.paMd=2</script>',
      '<a href="javascript:window.paMd=3" onclick="window.paMd=4">raw anchor</a>',
      '<iframe src="https://offhost.example.test/frame"></iframe> <svg onload="window.paMd=5"></svg>',
      '![tracking pixel](https://offhost.example.test/track.png)',
      '[js link](javascript:window.paMd=6) [JS upper](JaVaScRiPt:window.paMd=7)',
      '[data link](data:text/html,<script>window.paMd=8</script>) [vbs link](vbscript:msgbox(1))',
      '[entity link](&#106;avascript&#58;window.paMd=9) [tab link](java&#9;script:window.paMd=10)',
      '[safe link](https://example.test/ok?a=1&b=2)'].join('\n\n');
    const unsafe = ['raw anchor', 'js link', 'JS upper', 'data link', 'vbs link', 'entity link', 'tab link'];
    replyFile(`x-${u}`, hostile);
    await mdShown();
    await send(`${u} a hostile reply. reply:x-${u} final`);
    await until(async () => squash(await lastReply().innerText()).includes('safe link'), 'the reply'); await idle();
    for (const when of ['as it arrived', 'after a reload']) {
      await sleep(500);
      const dom = await replyDom();
      assertInert(dom, `the hostile reply ${when}`);
      assert.deepEqual(dom.links.filter(link => unsafe.some(label => link.text.includes(label))).map(link => link.text), [], `${when}: an unsafe address became a link`);
      assert.deepEqual(dom.links.filter(link => link.text === 'safe link').map(link => link.href), ['https://example.test/ok?a=1&b=2'], `${when}: the web address is a link, exactly`);
      assert.equal(await page.evaluate(() => window.paMd), undefined, `${when}: something in the reply ran`);
      assert.deepEqual([offsite.length, foreign.length, pageErrors.length], [requests, away, errors], `${when}: something was requested elsewhere, or the page raised an error`);
      if (when === 'as it arrived') { await shot('M4-hostile-reply'); await page.reload(); await mdShown(); }
    }
    assert.equal(records(md.id).at(-1).reply, hostile, 'saved exactly as sent');
  });

  await check('F4 the model picker: browse, ranked search of label, ID and resolved ID, keyboard, and typed text is never a model', async () => {
    const before = (await listed()).length, ids = catalog('stub-one').map(one => one.id), u = uid(), input = T('model-input');
    const search = async query => { await input.fill(query); return offered(); };
    await T('new-chat').click(); await T('runtime-select').selectOption('stub-one'); await catalogIs('ok');
    await T('model-browse').click();
    assert.deepEqual(await offered(), ids, 'browsing lists the whole catalog in its order');
    assert.equal(await input.getAttribute('aria-expanded'), 'true');
    assert.equal(await option('ember').getAttribute('aria-disabled'), 'true', 'a model of unknown efforts is listed as not choosable');
    await option('ember').click({force: true});
    assert.equal(await committed('model-input'), '', 'pressing it commits nothing');
    for (const [query, expected, why] of [
      ['nova', ['nova', 'nova-large', 'nova-small'], 'an exact ID comes before the IDs it starts'],
      ['Quill Fast', ['quill'], 'a label'], ['qf-3', ['quill'], 'a resolved ID'], ['large', ['nova-large'], 'part of a name'],
      ['nvlg', ['nova-large'], 'letters in order'], ['at-1', ['atlas-1', 'atlas-10'], 'equal ranks keep catalog order'],
      ['atlas', ids.filter(id => id.startsWith('atlas-')).slice(0, 8), 'the best eight of ten matches']]) {
      assert.deepEqual(await search(query), expected, `"${query}": ${why}`);
    }
    assert.ok((await page.locator('[role="listbox"]:not([hidden])').innerText()).includes('2 more match'), 'the rest are counted, not listed');
    await shot('F4-top-matches');
    // A typed name that is no option cannot be committed, created or sent.
    await T('composer').fill(`${u} must never be sent. say:no final`);
    assert.deepEqual(await search('nova-medium'), [], 'an unlisted name matches nothing');
    assert.ok(await T('send').isDisabled(), 'nothing can be sent without a committed model');
    await input.press('Enter'); await sleep(300);
    assert.deepEqual([await committed('model-input'), (await listed()).length], ['', before], 'Enter on typed text commits and creates nothing');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '', 'Escape puts back the committed choice, here none');
    // Arrow keys and Enter commit an option; Escape and leaving the field restore it afterwards.
    await search('nova'); await input.press('ArrowDown');
    const active = page.locator('[role="option"][aria-selected="true"]');
    assert.deepEqual([await active.getAttribute('data-value'), await input.getAttribute('aria-activedescendant')], ['nova-large', await active.getAttribute('id')]);
    await input.press('Enter');
    assert.deepEqual([await committed('model-input'), await input.inputValue(), await input.getAttribute('aria-expanded')], ['nova-large', 'Nova Large', 'false']);
    assert.deepEqual([await efforts('effort-select'), await T('effort-select').inputValue()], [listedModel('stub-one', 'nova-large').efforts, 'medium'], 'its efforts, starting at its default');
    await search('zzz'); await input.press('Escape');
    assert.deepEqual([await input.inputValue(), await committed('model-input')], ['Nova Large', 'nova-large'], 'Escape restores the committed model');
    await search('qu'); await T('composer').click();
    assert.deepEqual([await input.inputValue(), await committed('model-input')], ['Nova Large', 'nova-large'], 'leaving the field restores it too');
    await send(`${u} picked by keyboard. text:Picked_${u}. final`); await until(shows(`Picked ${u}.`), 'the reply'); await idle();
    const created = (await listed()).find(item => item.preview?.startsWith(u));
    assert.deepEqual([created.runtime, created.model, created.effort], ['stub-one', 'nova-large', 'medium']);
    assert.deepEqual(invocations().filter(one => one.prompt.startsWith(u)).map(one => one.argv), [['--model', 'nova-large', '--effort', 'medium']], 'one launch, with the committed ID');
    const known = new Set(Object.values(manifest.catalogs).flatMap(one => one.models.map(entry => entry.id)));
    assert.deepEqual(posted.filter(body => body && 'model' in body && !known.has(body.model)), [], 'every model the page posted is a catalog ID');
    await shot('F4-created');
  });

  await check('F6 a saved model outside the catalog is marked, still sends as saved and is never rewritten', async () => {
    const legacy = fx.legacy, before = metaText(legacy.id), u = uid();
    await openSession(legacy.id, key(legacy)); await catalogIs('ok');
    assert.equal(await T('model-legacy').getAttribute('data-value'), 'model-legacy', 'the saved model is marked as not listed');
    assert.ok((await T('model-legacy').innerText()).includes('model-legacy'));
    assert.deepEqual([await committed('settings-model'), await T('settings-effort').isDisabled()],
      ['model-legacy', true], 'its effort cannot be edited until a listed model is chosen');
    // Superseded: a Refresh button used to be pressed here. The list loads by itself and offers no such
    // control; the catalog is read again through the server's refresh route and a normal reload instead.
    await quietCatalog('in a saved chat');
    await api('/v1/runtimes/stub-one/models/refresh', {}); await page.reload(); await openSession(legacy.id, key(legacy)); await catalogIs('ok');
    assert.equal(await T('model-legacy').getAttribute('data-value'), 'model-legacy', 'still marked after the catalog is read again');
    await shot('F6-legacy-marked');
    await send(`${u} is the old session still here? recall final`);
    await until(async () => (await texts()).at(-1)?.includes('quartz'), 'a reply from the saved session'); await idle();
    assert.deepEqual(invocations().filter(one => one.prompt.startsWith(u)).map(one => one.argv),
      [['--model', 'model-legacy', '--effort', 'high', '--resume', JSON.parse(before).native.session]], 'sent with the saved model and effort');
    await page.reload(); await compare(legacy.id, key(legacy));
    assert.equal(await T('model-legacy').getAttribute('data-value'), 'model-legacy');
    assert.equal(metaText(legacy.id), before, 'opening, refreshing, sending and reloading rewrote nothing');
    assert.equal(posted.filter(body => body?.model === 'model-legacy').length, 0, 'the saved model was never posted as a selection');
    // Superseded: this used to check a disabled Save button. With automatic saving, nothing may be saved at all.
    assert.deepEqual(savesOf(legacy.id), [], 'no settings were saved for it by opening, refreshing, sending or reloading');
  });

  // Superseded: the new model used to be typed; it is now a listed model committed in the picker.
  for (const [name, model, effort, word] of [['alpha', 'nova-large', 'high', 'cobalt'], ['legacy', 'nova-small', 'low', 'quartz']]) {
    await check(`T5/T6 ${name}: changed settings, same native session, earlier context and records kept`, async () => {
      const fixture = fx[name], before = meta(fixture.id), saved = log(fixture.id), launches = invocations().length, u = uid();
      await openSession(fixture.id, key(fixture)); await changeSettings(fixture.id, model, effort);
      assert.equal(invocations().length, launches, 'saving settings launched nothing');
      const text = `${u} what was the word? recall final`;
      await send(text);
      await until(async () => (await texts()).at(-1)?.includes(word), `a reply recalling ${word}`); await idle();
      assert.deepEqual(invocations().filter(invocation => invocation.prompt === text).map(invocation => invocation.argv),
        [['--model', model, '--effort', effort, '--resume', before.native.session]], 'one launch resuming the same session with the new settings');
      assert.deepEqual(meta(fixture.id).native, before.native);
      assert.ok(log(fixture.id).startsWith(saved), 'earlier turn records are unchanged');
      await page.reload(); await compare(fixture.id, key(fixture)); await shot(`08-settings-${name}`);
    });
  }

  await check('F7 a settings badge marks only the first turn and each change; every turn keeps its own settings', async () => {
    await compare(fx.badges.id, key(fx.badges));  // seeded as A, A, B, B, A
    assert.deepEqual(await turnsShown(), [['1', 'nova-small', 'low', true], ['2', 'nova-small', 'low', false], ['3', 'nova-large', 'high', true],
      ['4', 'nova-large', 'high', false], ['5', 'nova-small', 'low', true]].map(([turn, model, effort, badge]) => ({turn, model, effort, badge})));
    assert.deepEqual(await T('turn-settings').allInnerTexts(), ['nova-small · low effort', 'nova-large · high effort', 'nova-small · low effort']);
    await shot('F7-badges');
  });

  await check('T8 A stays running and refuses changes while B completes', async () => {
    const a = fx.beta, b = fx.terminal, u = uid(), v = uid(), before = meta(a.id);
    await openSession(a.id, key(a));
    // Plain words in a prompt must not be stub steps: a bare "hold" would park the stub under an empty name.
    await send(`${u} keep A waiting. text:A_first_${u} hold:${u} text:_A_rest_${u}. final`); await held(u);
    await openSession(b.id, key(b));
    await send(`${v} B while A runs. text:B_done_${v}. final`);
    await until(shows(`B done ${v}.`), "B's reply"); await shot('09-b-done-a-running');
    assert.equal((await read(a.id)).messages.at(-1).status, 'running', 'A is still running');
    await openSession(a.id, key(a));
    await until(() => T('running').isVisible(), 'A shown as running');
    assert.ok(await T('settings-model').isDisabled() && await T('settings-effort').isDisabled(), 'settings controls disabled while A runs');
    assert.equal((await api(`/v1/conversations/${a.id}/settings`, {model: 'nova-small', effort: 'low'})).status, 409);
    await T('composer').fill(`${u} duplicate. say:no final`).catch(() => {});  // a second send must not launch
    if (await T('send').isEnabled()) { await T('send').click().catch(() => {}); await sleep(500); }
    assert.equal(invocations().filter(invocation => invocation.prompt.startsWith(u)).length, 1, 'no second launch in A');
    assert.deepEqual([meta(a.id).model, meta(a.id).effort, records(a.id).at(-1).model], [before.model, before.effort, before.model]);
    await shot('10-a-still-running'); release(u);
    await until(shows(`A first ${u} A rest ${u}.`), "A's reply after release", 30000); await idle();
    await page.reload(); await compare(a.id, key(a));
  });

  await check('T9/T12 failure and cancel show their reason; Dismiss hides them and storage keeps them', async () => {
    await openSession(fresh.id, fresh.pick);
    const u = uid(), c = uid(), n = uid(), failing = `${u} fail. text:Partial_${u} hold:${u} stderr:boom exit:2`, cancelling = `${c} cancel. text:Working_${c} hold:${c} final`;
    await send(failing); await held(u); await until(shows(`Partial ${u}`), 'the partial text'); release(u);
    await until(async () => (await T('notice').allInnerTexts()).some(text => text.includes('runtime failed')), 'the failure notice');
    await send(cancelling); await held(c);
    assert.equal((await api(`/v1/conversations/${fresh.id}/cancel`, {})).status, 200);
    await until(async () => (await T('notice').allInnerTexts()).some(text => /cancel/i.test(text)), 'the cancel notice'); await shot('11-notices');
    await page.reload(); await compare(fresh.id, fresh.pick);  // reasons as saved
    assert.ok(!(await shows(`Partial ${u}`)()), 'the partial reply is not kept as an answer');
    const saved = log(fresh.id);
    await until(async () => { if (await T('dismiss').count()) await T('dismiss').first().click(); return (await T('notice').count()) === 0; }, 'both notices to be dismissed');
    const body = await page.locator('body').innerText(), kept = await read(fresh.id);
    assert.ok(!body.includes(failing) && !body.includes(cancelling), 'dismissed exchanges are hidden');
    assert.deepEqual(kept.messages.slice(-2).map(m => [m.text, m.status]), [[failing, 'failed'], [cancelling, 'cancelled']], 'the server still has both outcomes');
    assert.deepEqual(kept.turns.slice(-2).map(turn => turn.dismissed), [true, true]);
    assert.equal(log(fresh.id), saved, 'turn records untouched by Dismiss'); await shot('12-dismissed');
    await page.reload(); await compare(fresh.id, fresh.pick);
    await send(`${n} again. text:Recovered_${n}. final`); await until(shows(`Recovered ${n}.`), 'the next message to complete');
  });
  // Automatic settings. A1 to A3 use the seeded chat that was never used (stub-one, quill/high).
  await check('A1 a chosen model or effort is saved at once, with no Save step, before any message and across a reload', async () => {
    const id = fx.empty.id, launches = invocations().length;
    await openSession(id, 'empty'); await catalogIs('ok');
    await quietCatalog('in a saved chat');  // the list loaded by itself on opening the chat
    assert.deepEqual([await T('settings-save').count(), await T('settings-discard').count()], [0, 0], 'there is no Save or Discard control');
    await pick('settings-model', 'nova-large'); await savedAs(id, 'nova-large', 'high');  // high is one of its efforts: kept
    await T('settings-effort').selectOption('max'); await savedAs(id, 'nova-large', 'max');
    assert.deepEqual(savesOf(id), ['nova-large/high', 'nova-large/max'], 'one save per choice, each an exact catalog pair');
    assert.deepEqual([invocations().length, records(id)], [launches, []], 'saving launched nothing and wrote no turn');
    await page.reload(); await openSession(id, 'empty');
    assert.deepEqual([await committed('settings-model'), await T('settings-effort').inputValue()], ['nova-large', 'max'], 'still chosen after a reload');
    const item = await page.locator(`[data-testid="session-item"][href$="${id}"]`).innerText();
    assert.ok(item.includes('nova-large') && item.includes('max'), 'the list shows the saved settings'); await shot('A1-saved-before-sending');
  });

  await check('A2 typing a search, moving through matches or leaving the field saves nothing', async () => {
    const id = fx.empty.id, before = metaText(id), count = saves.length, input = T('settings-model');
    await openSession(id, 'empty'); await catalogIs('ok');
    for (const query of ['nova', 'qu', 'zzz', 'nova-small']) { await input.fill(query); await sleep(150); }
    await input.fill('nova'); await input.press('ArrowDown'); await input.press('ArrowDown'); await shot('A2-query-only');
    await input.press('Escape');
    await input.fill('nova-small'); await T('composer').click();  // an exact ID typed, then the field left
    await input.fill('quill'); await sleep(600);
    assert.deepEqual([saves.length, metaText(id)], [count, before], 'no request to save and no change on disk');
    await input.press('Escape');
    assert.deepEqual([await committed('settings-model'), await input.inputValue()], ['nova-large', listedModel('stub-one', 'nova-large').label], 'the saved model is shown again');
    await page.reload(); await openSession(id, 'empty');
    assert.deepEqual([await committed('settings-model'), metaText(id)], ['nova-large', before]);
  });

  await check('A3 quick successive choices followed at once by Send launch once, with the last choice saved', async () => {
    const id = fx.empty.id, u = uid(), text = `${u} sent right after choosing. text:Sent_${u}. final`;
    await openSession(id, 'empty'); await catalogIs('ok'); await slowSaves(id, 400);  // every save is answered late
    try {
      await T('composer').fill(text);
      for (const choice of ['nova-small', 'nova', 'quill']) { await press(T('settings-model')); await press(option(choice)); }
      await T('send').click({timeout: 15000});
      await until(shows(`Sent ${u}.`), 'the reply', 30000); await idle();
    } finally { await page.unroute(settingsRoute(id)); }
    assert.deepEqual(invocations().filter(one => one.prompt === text).map(one => one.argv), [['--model', 'quill', '--effort', 'high']], 'one launch, with the last choice');
    assert.deepEqual([meta(id).model, meta(id).effort, savesOf(id).at(-1)], ['quill', 'high', 'quill/high'], 'and that choice is what is saved');
    assert.deepEqual(records(id).filter(record => record.type === 'launch').map(record => [record.model, record.effort]), [['quill', 'high']]);
    assert.deepEqual((await turnsShown()).map(turn => [turn.model, turn.effort, turn.badge]), [['quill', 'high', true]]);
    assert.deepEqual([await committed('settings-model'), await T('settings-effort').inputValue()], ['quill', 'high']); await shot('A3-rapid-then-send');
  });

  await check('A4 a save answered after leaving the chat does not touch the chat now open', async () => {
    const a = fx.scroll, b = fx.troubled, other = metaText(b.id);  // a: stub-two nova-small/low; b: stub-one nova-small/low
    await openSession(a.id, key(a)); await catalogIs('ok'); await slowSaves(a.id, 1500);
    try {
      await press(T('settings-model')); await press(option('nova-large'));  // its answer is held back
      await openSession(b.id, key(b));                                      // leave while it is on its way
      await until(() => meta(a.id).model === 'nova-large', "A's choice to reach the server");
      await sleep(2200);                                                    // the held answer has arrived by now
      assert.ok((await page.evaluate(() => location.hash)).endsWith(b.id), 'B is still the chat on screen');
      assert.deepEqual([await committed('settings-model'), await T('settings-effort').inputValue()], ['nova-small', 'low'], 'B still shows its own settings');
      assert.deepEqual([metaText(b.id), savesOf(b.id)], [other, []], 'nothing was saved for B'); await shot('A4-late-answer');
    } finally { await page.unroute(settingsRoute(a.id)); }
    await openSession(a.id, key(a));
    assert.deepEqual([await committed('settings-model'), await T('settings-effort').inputValue(), meta(a.id).effort], ['nova-large', 'low', 'low'], 'A shows what was saved for it');
  });

  await check('A5 a refused save is shown, leaves the saved settings in place and launches nothing', async () => {
    const c = fx.badges, before = metaText(c.id), saved = meta(c.id), launches = invocations().length, u = uid(), v = uid();  // nova-small/low
    await openSession(c.id, key(c)); await catalogIs('ok');
    await slowSaves(c.id, 600, {status: 503, error: {code: 'catalog_unavailable', message: 'The model list is unavailable right now.'}});
    try {
      await T('composer').fill(`${u} must not launch on a refused save. say:no final`);
      await press(T('settings-model')); await press(option('quill'));
      if (await T('send').isEnabled()) await T('send').click({timeout: 1000}).catch(() => {});  // Send pressed while the save is on its way
      // The page reports a refused save on the settings panel itself (#settings[data-save-state], settings-status).
      await until(async () => (await saveState()) === 'failed' && (await T('settings-status').isVisible()) &&
        (await T('settings-status').innerText()).trim(), 'the failed save to be shown');
      await until(async () => (await committed('settings-model')) === saved.model && (await T('settings-effort').inputValue()) === saved.effort,
        'the controls to show the saved settings, not the refused choice');
      await shot('A5-refused-save'); await sleep(1500);
      assert.deepEqual([metaText(c.id), invocations().length], [before, launches], 'nothing was saved and nothing launched');
    } finally { await page.unroute(settingsRoute(c.id)); }
    // The next message runs with what is really saved.
    await send(`${v} after the refusal. text:Ran_${v}. final`); await until(shows(`Ran ${v}.`), 'the next reply'); await idle();
    assert.deepEqual(invocations().filter(one => one.prompt.startsWith(v)).map(one => one.argv), [['--model', saved.model, '--effort', saved.effort, '--resume', saved.native.session]]);
    assert.equal(invocations().filter(one => one.prompt.startsWith(u)).length, 0, 'the message typed during the refusal was never launched');
    await page.reload(); await compare(c.id, key(c));
  });

  // Regressions for a save the server applied but whose answer never reached the page. The page used to
  // show the old settings and free Send before it had read the chat again, so a message could run with
  // settings other than the ones on screen. A6 and A7 use one chat (stub-one, nova-small/low at first).
  const launchesOf = marker => invocations().filter(one => one.prompt.startsWith(marker));
  await check('A6 a save whose answer is lost locks Send and settings until the chat is read again, then shows and uses what was saved', async () => {
    const chat = fx.troubled, id = chat.id, session = meta(id).native.session, u = uid();
    const text = `${u} sent only once the saved settings are known. text:Known_${u}. final`;
    await openSession(id, key(chat)); await catalogIs('ok');
    await loseSaveAnswer(id); await onReads(id, async route => { await sleep(4000); await route.continue().catch(() => {}); });
    try {
      await T('composer').fill(text);
      await press(T('settings-model')); await press(option('quill'));
      await until(() => meta(id).model === 'quill' && meta(id).effort === 'high', 'the save to be applied on the server');
      await sleep(400);  // the page has found the answer missing; its read of the chat is held back
      const status = await lockedWhileUnknown('while the read is on its way'); await shot('A6-answer-lost');
      await tryToSend(); await sleep(600);
      assert.equal(launchesOf(u).length, 0, 'an attempt to send meanwhile launches nothing');
      await lockedWhileUnknown('after the attempt to send');
      console.log(`        status shown while the saved settings were unknown: "${status}"`);
      await until(async () => (await committed('settings-model')) === 'quill' && (await T('settings-effort').inputValue()) === 'high' &&
        (await T('settings-model').isEnabled()) && (await T('settings-effort').isEnabled()), 'the saved pair to be shown and the controls freed once the chat is read');
    } finally { await page.unroute(settingsRoute(id)); await page.unroute(chatRoute(id)); }
    await sleep(500);
    assert.equal(launchesOf(u).length, 0, 'the earlier attempt is not carried out afterwards either');
    await send(text); await until(shows(`Known ${u}.`), 'the reply'); await idle();
    assert.deepEqual(launchesOf(u).map(one => one.argv), [['--model', 'quill', '--effort', 'high', '--resume', session]], 'one launch, with the pair that was really saved');
    await shot('A6-read-again'); await page.reload(); await compare(id, key(chat));
  });

  for (const [recover, chosen, effort] of [['opening another chat and coming back', 'nova-small', 'high'], ['reloading the page', 'nova', 'low']]) {
    await check(`A7 when the chat cannot be read after a lost answer it stays locked and says so; ${recover} shows and uses what was saved`, async () => {
      const chat = fx.troubled, id = chat.id, session = meta(id).native.session, u = uid();
      const text = `${u} after ${recover}. text:Recovered_${u}. final`;
      await openSession(id, key(chat)); await catalogIs('ok');
      await loseSaveAnswer(id); await onReads(id, route => route.abort('failed'));
      try {
        await T('composer').fill(text);
        await press(T('settings-model')); await press(option(chosen));
        await until(() => meta(id).model === chosen && meta(id).effort === effort, 'the save to be applied on the server');
        await sleep(1500);  // the page's read of the chat has failed by now
        await lockedWhileUnknown('after the read failed'); await tryToSend(); await sleep(1500);
        assert.equal(launchesOf(u).length, 0, 'an attempt to send while unresolved launches nothing');
        await lockedWhileUnknown('later, still unread'); await shot(`A7-unresolved-${chosen}`);
      } finally { await page.unroute(settingsRoute(id)); await page.unroute(chatRoute(id)); }
      // No special control: the ordinary ways of reading the chat again settle it.
      if (recover.startsWith('reloading')) await page.reload(); else await openSession(fx.alpha.id, key(fx.alpha));
      await openSession(id, key(chat));
      assert.deepEqual([await committed('settings-model'), await T('settings-effort').inputValue(), await T('settings-model').isEnabled()],
        [chosen, effort, true], 'the pair that was really saved is shown and can be changed again');
      assert.equal(launchesOf(u).length, 0, 'the earlier attempt was not carried out by recovering');
      await send(text); await until(shows(`Recovered ${u}.`), 'the reply'); await idle();
      assert.deepEqual(launchesOf(u).map(one => one.argv), [['--model', chosen, '--effort', effort, '--resume', session]], 'one launch, with the saved pair');
      await shot(`A7-recovered-${chosen}`);
    });
  }

  // A read that shows the old pair does not prove an unanswered save failed: the request may still land.
  // So the chat stays locked until a read shows the requested pair (or the save is definitely refused, A5).
  await check('A8 an unanswered save the server has not applied stays locked on reads of the old pair, through navigation and reload, and unlocks only when a read shows the requested pair', async () => {
    const chat = fx.alpha, id = chat.id, session = meta(id).native.session, before = metaText(id), u = uid();  // stub-one, nova-large/high
    const text = `${u} only once the requested pair is confirmed. text:Confirmed_${u}. final`;
    const attempt = async why => {  // locked, and a real attempt to send launches nothing
      await T('composer').fill(text, {timeout: 1000}).catch(() => {});
      await lockedWhileUnknown(why); await tryToSend(); await sleep(700);
      assert.equal(launchesOf(u).length, 0, `${why}: an attempt to send launches nothing`);
      assert.equal(metaText(id), before, `${why}: the server still has the old pair`);
    };
    await openSession(id, key(chat)); await catalogIs('ok');
    await page.route(settingsRoute(id), route => route.abort('failed'));  // never reaches the server and is never answered
    try {
      await T('composer').fill(text);
      await press(T('settings-model')); await press(option('quill'));
      await sleep(1500);  // the page has read the chat again by now; the read succeeded and shows the old pair
      await attempt('after a read of the old pair'); await shot('A8-unconfirmed');
      await openSession(fx.troubled.id, key(fx.troubled)); await openSession(id, key(chat), {settled: false}); await sleep(800);
      await attempt('after opening another chat and coming back');
      await page.reload(); await openSession(id, key(chat), {settled: false}); await sleep(800);
      await attempt('after a reload'); await shot('A8-still-unconfirmed');
    } finally { await page.unroute(settingsRoute(id)); }
    // The request lands late. Test setup stands in for it: the same pair, through the server's own settings route.
    assert.equal((await api(`/v1/conversations/${id}/settings`, {model: 'quill', effort: 'high'})).status, 200);
    await page.reload(); await openSession(id, key(chat));
    await until(async () => (await T('settings-effort').inputValue()) === 'high' && (await T('settings-model').isEnabled()) &&
      (await T('settings-effort').isEnabled()), 'the requested pair to be shown and the controls freed by the matching read');
    await sleep(500);
    assert.equal(launchesOf(u).length, 0, 'none of the blocked attempts was carried out afterwards');
    await send(text); await until(shows(`Confirmed ${u}.`), 'the reply'); await idle();
    assert.deepEqual(launchesOf(u).map(one => one.argv), [['--model', 'quill', '--effort', 'high', '--resume', session]], 'exactly one launch, with the requested pair');
    await shot('A8-confirmed');
  });

  // Superseded: choices used to wait for Save, so this step checked a pending choice being adjusted by a
  // refresh and then discarded. Each choice is now saved at once; the same effort rules are checked on
  // what is saved, and a refresh or an outage must save nothing by itself.
  await check('F5 efforts follow the chosen model and are saved with it; a refresh, an outage or an empty list saves nothing', async () => {
    try {
      const session = meta(fresh.id).native.session, u = uid(), id = fresh.id;  // stub-two, nova-large/max
      await openSession(id, fresh.pick); await catalogIs('ok');
      await pick('settings-model', 'nova-small');  // takes low and high, not max: saved with its default
      await savedAs(id, 'nova-small', 'low');
      assert.deepEqual(await efforts('settings-effort'), ['low', 'high']);
      const note = await T('effort-adjusted').innerText();
      assert.ok(note.includes('max') && note.includes('low'), `the adjustment is shown: ${note}`); await shot('F5-effort-adjusted');
      await pick('settings-model', 'nova-large');  // low is one of its efforts: kept, and nothing to announce
      await savedAs(id, 'nova-large', 'low');
      assert.equal(await T('effort-adjusted').count(), 0, 'a supported effort is kept without a note');
      await T('settings-effort').selectOption('medium'); await savedAs(id, 'nova-large', 'medium');
      assert.deepEqual(savesOf(id).slice(-3), ['nova-small/low', 'nova-large/low', 'nova-large/medium'], 'each choice was saved once, as chosen');
      // The runtime now lists nova-large with low and high only. Reading the catalog again is not a choice:
      // nothing is saved. (Superseded: the changed catalog used to arrive by pressing Refresh in the page.)
      const kept = metaText(id), count = saves.length;
      await quietCatalog('in a saved chat');
      assert.equal(await recatalog(fixture => { Object.assign(fixture.pages[0][0], {efforts: ['low', 'high'], default: 'high'}); }), 'ok');
      await page.reload(); await openSession(id, fresh.pick); await catalogIs('ok'); await sleep(500);
      assert.deepEqual([metaText(id), saves.length], [kept, count], 'reading the changed catalog saved nothing'); await shot('F5-changed-catalog');
      await T('settings-effort').selectOption('high'); await savedAs(id, 'nova-large', 'high');  // an effort it still takes
      // The catalog cannot be read: no choice can be made, the reason is fixed, Retry appears, and the saved chat still sends.
      const before = metaText(id);
      assert.equal(await recatalog(fixture => ({...fixture, behavior: 'exit', stderr: 'fatal: token=sk-synthetic-e2e-41c7'})), 'unavailable');
      await page.reload(); await openSession(id, fresh.pick); await catalogIs('unavailable', 'catalog_failed');
      assert.ok(await T('settings-model').isDisabled() && await T('settings-effort').isDisabled(), 'no change of settings without the list');
      assert.ok(await retryShown(), 'Retry is offered, because the list failed to load');
      assert.ok(!(await page.locator('body').innerText()).includes('sk-synthetic'), 'nothing the runtime printed is shown'); await shot('F5-outage');
      await send(`${u} during the outage. text:Still_here_${u}. final`); await until(shows(`Still here ${u}.`), 'the reply during the outage'); await idle();
      assert.deepEqual(invocations().filter(one => one.prompt.startsWith(u)).map(one => one.argv), [['--model', 'nova-large', '--effort', 'high', '--resume', session]]);
      assert.deepEqual([metaText(id), saves.length], [before, count + 1], 'the outage and the send saved nothing');
      const blocked = async why => assert.ok(await T('model-input').isDisabled() && await T('send').isDisabled(), why);
      await T('new-chat').click(); await T('runtime-select').selectOption('stub-two'); await catalogIs('unavailable');
      await T('composer').fill(`${u} no new chat. say:no final`); await blocked('no new chat while the list is unavailable');
      assert.ok(await retryShown(), 'Retry is offered in a new chat too'); await shot('F5-outage-new-chat');
      // The runtime answers again: Retry reads the list, the control goes, and a model can be chosen.
      setCatalog(() => undefined);
      await T('catalog-refresh').click(); await catalogIs('ok');
      await until(async () => !(await retryShown()), 'Retry to go once the list has loaded');
      await pick('model-input', 'quill');
      assert.deepEqual([await efforts('effort-select'), await T('effort-select').inputValue()], [['high'], 'high']); await shot('F5-recovered-by-retry');
      // An empty list did load: nothing can be chosen, and there is nothing to retry.
      assert.equal(await recatalog(() => ({pages: []})), 'ok');
      // The page marks a list that loaded with no models as 'empty' on catalog-status, and keeps that row visible.
      await page.reload(); await T('new-chat').click(); await T('runtime-select').selectOption('stub-two'); await catalogIs('empty');
      await T('composer').fill(`${u} no new chat. say:no final`);
      assert.ok((await T('catalog-status').innerText()).includes('no models')); await blocked('no new chat when no model is listed');
      await noRetry('for an empty list'); await shot('F5-empty');
      assert.equal(await recatalog(() => undefined), 'ok');  // back to the seeded catalog
      assert.equal(invocations().filter(one => one.prompt.startsWith(u)).length, 1, 'nothing else was launched');
    } finally { fs.writeFileSync(fixturePath(), originalCatalog); }
  });
  await fits('at 1280 px at the end');
  await desktop.close();

  const phone = await newPage('phone', {viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, deviceScaleFactor: 2});
  touch = true;  // from here a model option is tapped, not clicked
  await check('T14 (emulated 390 px) browse, create, send and change settings by touch without sideways scrolling', async () => {
    await T('session-list').waitFor(); await fits('on the list'); await shot('13-phone-list');
    await openSession(fx.scroll.id, key(fx.scroll)); await fits('in a long conversation');
    const box = await T('composer').boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 844, 'composer stays on screen in a long conversation'); await shot('14-phone-conversation');
    await page.goto(base + '/'); await T('new-chat').tap();
    await T('runtime-select').selectOption('stub-one'); await catalogIs('ok');
    await quietCatalog('in a new chat on the phone');
    await pick('model-input', 'quill', 'high'); await fits('with a model chosen by touch');
    const u = uid(), text = `${u} from the phone. text:Phone_reply_${u}. final`;
    await T('composer').fill(text); await T('send').tap();
    await until(shows(`Phone reply ${u}.`), 'the reply'); await idle(); await fits('after sending');
    const created = (await listed()).find(item => item.preview?.startsWith(u));
    assert.deepEqual([created.model, created.effort], ['quill', 'high']);
    // Tapping a model and choosing an effort is the whole change: no Save to tap (superseded), and it is saved.
    await changeSettings(created.id, 'nova-small', 'low'); await fits('after changing settings');
    await quietCatalog('in a saved chat on the phone');
    assert.deepEqual([savesOf(created.id).at(-1), await T('settings-save').count()], ['nova-small/low', 0], 'saved by the choice alone');
    assert.equal(invocations().filter(invocation => invocation.prompt === text).length, 1, 'one launch for the phone message');
    for (const hook of ['new-chat', 'send', 'composer', 'settings-model', 'settings-effort', 'session-item']) {
      const size = await T(hook).first().boundingBox().catch(() => null);
      if (size) assert.ok(size.height >= 43.5, `${hook} is ${size.height} px high; touch targets are 44 px`);
    }
    await shot('15-phone-settings-saved');
    // The composer is still on screen and usable, and the next message runs with the tapped settings.
    const typing = await T('composer').boundingBox(), v = uid();
    assert.ok(typing && typing.y >= 0 && typing.y + typing.height <= 844 && await T('composer').isEnabled(), 'composer on screen and usable after the change');
    await T('composer').fill(`${v} after the change. text:Phone_again_${v}. final`); await T('send').tap();
    await until(shows(`Phone again ${v}.`), 'the second reply'); await idle(); await fits('after the second message');
    assert.deepEqual(invocations().filter(one => one.prompt.startsWith(v)).map(one => one.argv.slice(0, 4)), [['--model', 'nova-small', '--effort', 'low']]);
    await shot('16-phone-sent');
  });
  await check('M5 (emulated 390 px) Markdown replies fit the screen, a link is readable and opens by touch, and the composer stays usable', async () => {
    await page.goto(`${base}/#/c/${md.id}`); await page.reload(); await mdShown(); await fits('with Markdown replies');
    for (const reply of await page.locator('[data-testid="message"][data-role="assistant"]').all()) {
      const box = await reply.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390.5, 'each reply, code block and long address included, stays within the screen');
    }
    const link = page.locator('[data-testid="message"][data-role="assistant"] a', {hasText: 'NWS Seattle forecast'}).first();
    await link.scrollIntoViewIfNeeded(); await shot('17-phone-markdown');
    const box = await link.boundingBox(), size = await link.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390.5 && size >= 14, `the link is on screen in readable type (${size} px)`);
    const here = page.url(), opened = await follow(link, 'NWS Seattle forecast');  // by touch: `touch` is set
    assert.deepEqual([opened.asked, opened.address, opened.opener, opened.referrer], [[{url: NWS, navigation: true}], NWS, 'none', ''],
      'a tap opens the exact address in a new tab that has no handle on the chat');
    const typing = await T('composer').boundingBox();
    assert.ok(page.url() === here && typing && typing.y >= 0 && typing.y + typing.height <= 844 && await T('composer').isEnabled(), 'the chat is still open with its composer on screen and usable');
    await fits('after following a link');
    // The same chat with the phone in dark appearance, as in the user's own photo.
    await page.emulateMedia({colorScheme: 'dark'});
    try {
      await mdShown(); await link.scrollIntoViewIfNeeded(); await sleep(300); await shot('18-phone-markdown-dark');
      const replies = page.locator('[data-testid="message"][data-role="assistant"]');
      const body = await ink(replies.locator('p').first()), linked = await ink(link), coded = await ink(replies.locator('pre').first());
      assert.ok(body.groundLight < 0.2, `the dark appearance is in effect (reply background ${body.ground})`);
      for (const [what, seen] of [['reply text', body], ['a link', linked], ['a code block', coded]]) {
        assert.ok(seen.contrast >= 4.5, `${what} is readable in the dark (${seen.color} on ${seen.ground}, contrast ${seen.contrast.toFixed(2)})`);
      }
      assert.ok(linked.color !== body.color || linked.underlined, `a link can be told from the text around it (${linked.color}, underlined: ${linked.underlined})`);
      for (const block of await replies.locator('p, li, pre, a').all()) {
        const box = await block.boundingBox();
        assert.ok(!box || (box.x >= 0 && box.x + box.width <= 390.5), 'text, list items, code and links wrap or scroll inside the reply, within the screen');
      }
      await fits('in the dark appearance');
      const dark = await T('composer').boundingBox();
      assert.ok(dark && dark.y >= 0 && dark.y + dark.height <= 844 && await T('composer').isEnabled(), 'the composer is on screen and usable in the dark appearance');
      await T('composer').fill('typed in the dark appearance'); assert.equal(await T('composer').inputValue(), 'typed in the dark appearance');
      await T('composer').fill('');
    } finally { await page.emulateMedia({colorScheme: null}); }
  });
  await phone.close();

  results.push({name: 'every page request went to the address the page was opened from', status: foreign.length ? 'failed' : 'passed', detail: foreign.join(' ') || undefined});
  results.push({name: 'no uncaught page errors', status: pageErrors.length ? 'failed' : 'passed', detail: pageErrors.join(' | ') || undefined});
} finally {
  await browser.close().catch(() => {});
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({url: base, manifest: manifestPath, results}, null, 2) + '\n');
  if (seed) {
    fs.writeFileSync(path.join(manifest.control, 'stop'), '');
    await until(() => seed.exitCode !== null, 'the seed to stop', 15000).catch(() => seed.kill());
  }
}
const failed = results.filter(result => result.status === 'failed');
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Not covered here: T7/T11 and T10 Host/Origin (API tests), T12 restart-interrupt, T13, T15, real phone.`);
console.log(`Evidence (screenshots, video-desktop/, video-phone/, results.json): ${out}\nSaved records: ${manifest.storage}\nStub records: ${manifest.stub_dir}`);
process.exit(failed.length ? 1 : 0);
