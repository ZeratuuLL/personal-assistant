import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {extractHotelInfo, hotelInfoCleanupMs, hotelInfoFailures, hotelInfoLimitMs} from '../src/layers/hotel-info.js';
import {layerJSON, renderLayer} from '../src/layers/render.js';
import {layerFixture} from './fixtures/layers.js';

function fakeCli(t: test.TestContext, body: string) {
  const dir = (fs.mkdirSync('.dev', {recursive: true}), fs.mkdtempSync(path.join('.dev', 'info-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\n${body}\n`, {mode: 0o755});
  return {env: {...process.env, PATH: `${path.resolve(dir)}:${process.env.PATH}`}, dir: path.resolve(dir)};
}
const source = {text: 'Self parking $45/night.', capturedAt: '2026-10-21T00:00:00Z'};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** The extractor's process ID, once the fake has written it. */
async function pidOf(dir: string): Promise<number> {
  for (let i = 0; i < 280; i++) {
    const text = fs.existsSync(path.join(dir, 'pid')) ? fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim() : '';
    if (/^\d+$/.test(text)) return Number(text);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('the fake extractor did not start');
}
const gone = async (pid: number) => { for (let i = 0; i < 100 && alive(pid); i++) await new Promise(resolve => setTimeout(resolve, 10)); return !alive(pid); };

test('hotel-info runs claude as a text-only prompt and returns its output with the capture time', async t => {
  const {env, dir} = fakeCli(t, `cat >/dev/null; for a in "$@"; do printf '<%s>' "$a"; done > "${'$'}(dirname "$0")/args"; echo Parking: 45`);
  assert.deepEqual(await extractHotelInfo(source, {env}), {status: 'ok', text: 'Parking: 45', capturedAt: source.capturedAt});
  assert.equal(fs.readFileSync(path.join(dir, 'args'), 'utf8'),
    '<-p><--model><sonnet><--output-format><text><--no-session-persistence><--tools><><--strict-mcp-config><--safe-mode>');
});

test('hotel-info reports a failing CLI without throwing, as the generic unknown error and without its raw output', async t => {
  const {env, dir} = fakeCli(t, 'cat >/dev/null; echo "partial answer"; echo "not signed in: see /private/path/debug.log and run claude login" >&2; exit 1');
  const diagnostics: string[] = [];
  const result = await extractHotelInfo(source, {env, diagnostic: line => diagnostics.push(line)});
  assert.deepEqual(result, {status: 'failed', reason: 'The tool encountered an unknown type of error.'});
  const returned = JSON.stringify(result);
  for (const raw of ['not signed in', 'debug.log', 'claude login', 'partial answer', 'exited', dir]) assert.equal(returned.includes(raw), false, raw);
  // What the extractor said is kept, on the private diagnostic line only.
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0]!, /^hotel-info: extraction unknown: exit 1: not signed in/);
});

test('hotel-info names a missing extractor and an empty answer by their known short categories', async t => {
  const empty = fakeCli(t, 'cat >/dev/null; exit 0'), diagnostics: string[] = [];
  assert.deepEqual(await extractHotelInfo(source, {env: empty.env, diagnostic: line => diagnostics.push(line)}), {status: 'failed', reason: 'the extractor returned no text'});
  const nowhere = path.join(empty.dir, 'empty-path'); fs.mkdirSync(nowhere);
  assert.deepEqual(await extractHotelInfo(source, {env: {...process.env, PATH: nowhere}, diagnostic: line => diagnostics.push(line)}), {status: 'failed', reason: 'the extractor is not available on this device'});
  assert.deepEqual(diagnostics, ['hotel-info: extraction empty', 'hotel-info: extraction unavailable']);
});

test('hotel-info returns unknown without page text and runs no CLI', async t => {
  const {env} = fakeCli(t, 'echo ran >&2; exit 1');
  assert.deepEqual(await extractHotelInfo({capturedAt: 'x'}, {env}), {status: 'unknown'});
  assert.deepEqual(await extractHotelInfo({text: '  ', capturedAt: 'x'}, {env}), {status: 'unknown'});
});

test('the extraction limit is 300 seconds from the child\'s start, with a short bounded cleanup', () => {
  assert.equal(hotelInfoLimitMs, 300_000);
  assert.ok(2 * hotelInfoCleanupMs <= 120_000, 'the cleanup fits the details allowance beyond the limit');
});

// A child that never exits: at the limit it is ended, its late output is discarded, and the call returns.
for (const [name, trap, signal] of [['exits on the termination request', '', 'terminated'], ['ignores the termination request and is killed', "trap '' TERM", 'killed']] as const)
  test(`hotel-info ends a non-exiting extractor that ${name}, and returns the fixed timeout reason`, async t => {
    const {env, dir} = fakeCli(t, `${trap}\necho $$ > "${'$'}(dirname "$0")/pid"\ncat >/dev/null\necho "early partial answer"\necho "private progress" >&2\nwhile true; do sleep 1; echo "late answer"; done`);
    const diagnostics: string[] = [], started = Date.now();
    // Limits long enough for the fake to start on a busy machine; the whole case stays a few seconds.
    const limitMs = 3000, cleanupMs = 500;
    const pending = extractHotelInfo(source, {env, limitMs, cleanupMs, diagnostic: line => diagnostics.push(line)});
    const pid = await pidOf(dir);
    assert.equal(alive(pid), true);
    const result = await pending, took = Date.now() - started;
    assert.deepEqual(result, {status: 'failed', reason: 'the extraction timed out'});
    assert.equal(result.status === 'failed' && result.reason, hotelInfoFailures.timeout);
    // Terminal return within the limit and both cleanup phases; the child is gone.
    assert.ok(took >= limitMs && took < limitMs + 2 * cleanupMs + 3000, `${signal} after ${took} ms`);
    if (signal === 'killed') assert.ok(took >= limitMs + cleanupMs, `the kill follows the grace period (${took} ms)`);
    assert.equal(await gone(pid), true, 'the extractor process no longer exists');
    for (const raw of ['partial answer', 'late answer', 'private progress']) assert.equal(JSON.stringify(result).includes(raw), false, raw);
    assert.deepEqual(diagnostics, ['hotel-info: extraction timeout']);
  });

test('a hotel whose extraction fails keeps its address, amenities and room types, and its output carries only the fixed reason', async t => {
  const raw = 'not signed in: see /private/path/debug.log and run claude login';
  const failing = fakeCli(t, `cat >/dev/null; echo "${raw}" >&2; exit 1`), hanging = fakeCli(t, 'cat >/dev/null; while true; do sleep 1; done');
  const f = layerFixture(t), diagnostics: string[] = [];
  await f.search();
  for (const [env, reason] of [[failing.env, 'The tool encountered an unknown type of error.'], [hanging.env, 'the extraction timed out']] as const) {
    // The failing extractor runs under the default limit; only the hanging one gets a short limit.
    const limits = env === hanging.env ? {limitMs: 1000, cleanupMs: 300} : {};
    f.pages.extract = page => extractHotelInfo(page, {env, ...limits, diagnostic: line => diagnostics.push(line)});
    const sections = await f.open(['Alpha'], {refresh: true});
    const text = renderLayer('open', sections), json = JSON.stringify(layerJSON('open', sections));
    assert.match(text, new RegExp(`^  Parking and amenities not extracted: ${reason.replace(/\./g, '\\.')}$`, 'm'));
    assert.match(text, /^  Address: 1 Main St$/m); assert.match(text, /^  Amenities and policies: Pool$/m); assert.match(text, /^  - King \|/m);
    assert.deepEqual(JSON.parse(json).sections[0].parts[0].result[0].information, {failure: reason});
    assert.deepEqual(JSON.parse(json).sections[0].parts[0].result[0].rooms.map((room: {name: string}) => room.name), ['King']);
    for (const part of ['not signed in', 'debug.log', 'claude login', 'exit 1', failing.dir]) assert.equal((text + json).includes(part), false, part);
  }
  assert.equal(diagnostics.length, 2);
});
