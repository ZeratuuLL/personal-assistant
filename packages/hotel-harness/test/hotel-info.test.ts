import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {extractHotelInfo, hotelInfoLimitMs} from '../src/layers/hotel-info.js';

function fakeCli(t: test.TestContext, body: string) {
  const dir = (fs.mkdirSync('.dev', {recursive: true}), fs.mkdtempSync(path.join('.dev', 'info-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\n${body}\n`, {mode: 0o755});
  return {env: {...process.env, PATH: `${path.resolve(dir)}:${process.env.PATH}`}, dir: path.resolve(dir)};
}
const source = {text: 'Self parking $45/night.', capturedAt: '2026-10-21T00:00:00Z'};

test('hotel-info runs claude as a text-only prompt and returns its output with the capture time', async t => {
  const {env, dir} = fakeCli(t, `cat >/dev/null; for a in "$@"; do printf '<%s>' "$a"; done > "${'$'}(dirname "$0")/args"; echo Parking: 45`);
  assert.deepEqual(await extractHotelInfo(source, {env}), {status: 'ok', text: 'Parking: 45', capturedAt: source.capturedAt});
  assert.equal(fs.readFileSync(path.join(dir, 'args'), 'utf8'),
    '<-p><--model><sonnet><--output-format><text><--no-session-persistence><--tools><><--strict-mcp-config><--safe-mode>');
});

test('hotel-info reports a failing CLI without throwing, as the generic unknown error and without its raw output', async t => {
  const {env, dir} = fakeCli(t, 'cat >/dev/null; echo "not signed in: see /private/path/debug.log" >&2; exit 1');
  const result = await extractHotelInfo(source, {env});
  assert.deepEqual(result, {status: 'failed', reason: 'The tool encountered an unknown type of error.'});
  for (const raw of ['not signed in', 'debug.log', dir]) assert.equal(JSON.stringify(result).includes(raw), false, raw);
});

test('hotel-info kills an extractor that never exits, even one ignoring termination, and returns the fixed timeout reason', async t => {
  assert.equal(hotelInfoLimitMs, 300_000);
  const {env, dir} = fakeCli(t, `trap '' TERM\necho $$ > "${'$'}(dirname "$0")/pid"\ncat >/dev/null\necho "partial answer"\nwhile true; do sleep 1; done`);
  assert.deepEqual(await extractHotelInfo(source, {env, limitMs: 3000}), {status: 'failed', reason: 'the extraction timed out'});
  assert.throws(() => process.kill(Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')), 0), 'the extractor process is gone');
});

test('hotel-info returns unknown without page text and runs no CLI', async t => {
  const {env} = fakeCli(t, 'echo ran >&2; exit 1');
  assert.deepEqual(await extractHotelInfo({capturedAt: 'x'}, {env}), {status: 'unknown'});
  assert.deepEqual(await extractHotelInfo({text: '  ', capturedAt: 'x'}, {env}), {status: 'unknown'});
});
