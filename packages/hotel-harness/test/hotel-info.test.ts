import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {extractHotelInfo} from '../src/layers/hotel-info.js';

function fakeCli(name: string, body: string) {
  const dir = (fs.mkdirSync('.dev', {recursive: true}), fs.mkdtempSync(path.join('.dev', 'info-')));
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, {mode: 0o755});
  return {...process.env, PATH: `${path.resolve(dir)}:${process.env.PATH}`};
}
const source = {text: 'Self parking $45/night.', capturedAt: '2026-10-21T00:00:00Z'};

test('hotel-info returns the claude output with the capture time', async () => {
  const env = fakeCli('claude', 'cat >/dev/null; echo Parking: 45');
  assert.deepEqual(await extractHotelInfo(source, {env}), {status: 'ok', text: 'Parking: 45', capturedAt: source.capturedAt});
});

test('hotel-info reads the codex output file', async () => {
  const env = fakeCli('codex', 'cat >/dev/null; while [ "$1" != -o ]; do shift; done; echo "Pool" > "$2"');
  const result = await extractHotelInfo(source, {env, cli: 'codex'});
  assert.equal(result.status === 'ok' && result.text, 'Pool');
});

test('hotel-info reports a failing CLI without throwing', async () => {
  const env = fakeCli('claude', 'cat >/dev/null; echo "not signed in" >&2; exit 1');
  const result = await extractHotelInfo(source, {env});
  assert.equal(result.status, 'failed');
  assert.match(result.status === 'failed' ? result.reason : '', /not signed in/);
});

test('hotel-info returns unknown without page text and runs no CLI', async () => {
  const env = fakeCli('claude', 'echo ran >&2; exit 1');
  assert.deepEqual(await extractHotelInfo({capturedAt: 'x'}, {env}), {status: 'unknown'});
  assert.deepEqual(await extractHotelInfo({text: '  ', capturedAt: 'x'}, {env}), {status: 'unknown'});
});
