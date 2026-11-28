#!/usr/bin/env node
// Browser run of the agent web UI on the seeded stub app (../e2e_seed.py); no real runtime is involved.
//   node packages/agent/tests/e2e/ui.e2e.mjs [--manifest SEED_JSON] [--url URL] [--out DIR] [--repo DIR] [--headed]
// Without --manifest it starts its own seed and stops it at the end; with it, it drives a seed that is
// already running (its seed.json names the address, the folders and the control folder). The page is
// driven only through the C7 data-testid hooks, and each step is judged against what the server saved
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
let page; const foreign = [], pageErrors = [], results = [];
const T = hook => page.getByTestId(hook);
const texts = () => T('message').allInnerTexts();
const shows = text => async () => (await texts()).some(shown => shown.includes(text));
const idle = () => until(async () => !(await T('running').isVisible()), 'the running indicator to clear', 30000);
const shot = name => page.screenshot({path: path.join(out, `${name}.png`)});
const fits = async where => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `sideways overflow ${where}`);
async function newPage(name, options) {
  const context = await browser.newContext({...options, recordVideo: {dir: path.join(out, `video-${name}`)}});
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('request', request => { if (!request.url().startsWith(base + '/')) foreign.push(request.url()); });
  page.on('pageerror', error => pageErrors.push(String(error)));
  await page.goto(base + '/');
  return context;
}
async function openSession(id, pick) {
  if (!(await T('session-item').first().isVisible().catch(() => false))) await page.goto(base + '/');
  const item = T('session-item').filter({hasText: pick});
  await until(async () => (await item.count()) === 1, `exactly one list item for "${pick}"`);
  await item.click();
  await until(async () => (await T('settings-model').inputValue()) === meta(id).model, `the conversation "${pick}" to open`);
}
async function send(text) { await T('composer').fill(text); await T('send').click(); }
async function changeSettings(id, model, effort) {
  await T('settings-model').fill(model); await T('settings-effort').selectOption(effort); await T('settings-save').click();
  await until(() => meta(id).model === model && meta(id).effort === effort, `settings ${model}/${effort} to be saved`);
}
// The open conversation against its saved read: messages in order, a reason per unfinished turn that
// is not dismissed, nothing of a dismissed turn, and each launched turn labelled with its own settings.
async function compare(id, pick) {
  await openSession(id, pick);
  const saved = await read(id), hidden = new Set(saved.turns.filter(turn => turn.dismissed).map(turn => turn.turn));
  const unfinished = message => message.role === 'user' && !['completed', 'running'].includes(message.status);
  const shown = await texts(), body = await page.locator('body').innerText(); let at = 0;
  for (const message of saved.messages) {
    if (hidden.has(message.turn)) { assert.ok(!body.includes(message.text), `${pick}: dismissed turn ${message.turn} is shown`); continue; }
    if (unfinished(message)) continue;
    const found = shown.findIndex((text, index) => index >= at && text.includes(message.text));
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
  const labels = await T('turn-settings').allInnerTexts(); at = 0;
  for (const turn of saved.turns.filter(turn => turn.model && !hidden.has(turn.turn))) {
    const found = labels.findIndex((label, index) => index >= at && label.includes(turn.model) && label.includes(turn.effort));
    assert.ok(found >= 0, `${pick}: turn ${turn.turn} is not labelled ${turn.model}/${turn.effort}`);
    at = found + 1;
  }
}
async function check(name, step) {
  let result = {name, status: 'passed'};
  try { await step(); } catch (error) {
    result = {name, status: 'failed', detail: String(error.message ?? error)};
    await shot(`FAILED-${name.split(' ')[0].replace(/\W/g, '-')}`).catch(() => {});
  }
  results.push(result);
  console.log(`${result.status.toUpperCase()}  ${name}${result.detail ? `\n        ${result.detail}` : ''}`);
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
    const text = `${u} hello from the browser. text:Hello_back_${u}. final`, efforts = manifest.runtimes.find(r => r.name === 'stub-two').efforts;
    const options = hook => T(hook).locator('option').evaluateAll(all => all.map(o => ({value: o.value, off: o.disabled})));
    await T('new-chat').click();
    for (const runtime of manifest.runtimes) assert.equal((await options('runtime-select')).find(o => o.value === runtime.name)?.off, !runtime.installed, `${runtime.name} offered, disabled only when not installed`);
    await T('runtime-select').selectOption('stub-two');
    await until(async () => (await options('effort-select')).map(o => o.value).filter(Boolean).join() === efforts.join(), `efforts ${efforts} offered for stub-two`);
    await T('model-input').fill('model-browser'); await T('effort-select').selectOption('max'); await shot('04-new-chat');
    await send(text);
    await until(shows(`Hello back ${u}.`), 'the reply'); await idle();
    const added = (await listed()).filter(item => !known.has(item.id));
    assert.deepEqual(added.map(item => [item.runtime, item.model, item.effort]), [['stub-two', 'model-browser', 'max']], 'one conversation with the chosen settings');
    fresh = {id: added[0].id, pick: text.slice(0, 24)};
    assert.equal(records(fresh.id).filter(record => record.type === 'user' && record.text === text).length, 1, 'one saved user record');
    const launched = invocations().filter(invocation => invocation.prompt === text);
    assert.deepEqual(launched.map(invocation => invocation.argv), [['--model', 'model-browser', '--effort', 'max']], 'one launch with the exact text');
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

  await check('T10 markup in a message and in its reply is shown as text and never runs', async () => {
    await openSession(fresh.id, fresh.pick);
    const text = `${uid()} <img src=x onerror="window.__pa_ran=1"> <script>window.__pa_ran=2</script> <b>bold</b> echo final`;
    await send(text);  // the stub's echo step replies with the whole prompt
    await until(async () => (await texts()).filter(shown => shown.includes(text)).length === 2, 'the message and its reply shown literally'); await idle();
    await page.reload(); await compare(fresh.id, fresh.pick); await sleep(300);
    assert.equal((await texts()).filter(shown => shown.includes(text)).length, 2, 'both still literal after a reload');
    assert.equal(await T('message').locator('img, script, b').count(), 0, 'no element was made from the markup');
    assert.equal(await page.evaluate(() => window.__pa_ran), undefined, 'the markup did not run'); await shot('07b-markup');
  });

  for (const [name, model, effort, word] of [['alpha', 'model-alpha-2', 'high', 'cobalt'], ['legacy', 'model-legacy-2', 'low', 'quartz']]) {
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
    assert.equal((await api(`/v1/conversations/${a.id}/settings`, {model: 'model-mid-turn', effort: 'low'})).status, 409);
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
  await fits('at 1280 px at the end');
  await desktop.close();

  const phone = await newPage('phone', {viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, deviceScaleFactor: 2});
  await check('T14 (emulated 390 px) browse, create, send and change settings by touch without sideways scrolling', async () => {
    await T('session-list').waitFor(); await fits('on the list'); await shot('13-phone-list');
    await openSession(fx.scroll.id, key(fx.scroll)); await fits('in a long conversation');
    const box = await T('composer').boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 844, 'composer stays on screen in a long conversation'); await shot('14-phone-conversation');
    await page.goto(base + '/'); await T('new-chat').tap();
    await T('runtime-select').selectOption('stub-one'); await T('model-input').fill('model-phone'); await T('effort-select').selectOption('high');
    const u = uid(), text = `${u} from the phone. text:Phone_reply_${u}. final`;
    await T('composer').fill(text); await T('send').tap();
    await until(shows(`Phone reply ${u}.`), 'the reply'); await idle(); await fits('after sending');
    const created = (await listed()).find(item => item.preview?.startsWith(u));
    await changeSettings(created.id, 'model-phone-2', 'low'); await fits('after changing settings');
    assert.equal(invocations().filter(invocation => invocation.prompt === text).length, 1, 'one launch for the phone message');
    for (const hook of ['new-chat', 'send', 'composer', 'settings-model', 'settings-effort', 'settings-save', 'session-item']) {
      const size = await T(hook).first().boundingBox().catch(() => null);
      if (size) assert.ok(size.height >= 43.5, `${hook} is ${size.height} px high; touch targets are 44 px`);
    }
    await shot('15-phone-sent');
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
