import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeFlightBridgeConfig, parseFlightBridgeConfig} from '../src/flight/bridge-config.js';

const token = '0123456789abcdef'.repeat(4);
const url = 'ws://127.0.0.1:45678/browser';
const config = {version:1, url, token};
const text = JSON.stringify(config);

test('encodes canonical text that parses back to the typed value', () => {
  assert.equal(encodeFlightBridgeConfig({port:45678, token}), text);
  assert.deepEqual(parseFlightBridgeConfig(text), config);
  for (const port of [1024, 65535])
    assert.equal(parseFlightBridgeConfig(encodeFlightBridgeConfig({port, token}))?.url, `ws://127.0.0.1:${port}/browser`);
});

test('refuses to encode invalid device values without echoing the token', () => {
  const invalid = [
    ...[0, 80, 1023, 65536, 45678.5, Number.NaN].map(port => ({port, token})),
    {port:45678, token:'PRIVATE'}, {port:45678, token:token.toUpperCase()},
  ];
  for (const input of invalid) assert.throws(() => encodeFlightBridgeConfig(input), (error: Error & {code?: string}) =>
    error.code === 'BRIDGE_STATE_INVALID' && !error.message.includes(input.token));
});

test('rejects malformed documents', () => {
  const invalid: unknown[] = [
    null, [], 'text', {}, {version:1, url}, {...config, extra:true}, {...config, version:2}, {...config, version:'1'},
    {...config, url:1}, {...config, token:1}, {...config, token:token.slice(1)}, {...config, token:token + '0'},
    {...config, token:'g'.repeat(64)},
    ...['wss://127.0.0.1:45678/browser', 'ws://localhost:45678/browser', 'ws://127.0.0.1:1023/browser',
      'ws://127.0.0.1:45678/other'].map(value => ({...config, url:value})),
  ];
  for (const value of invalid) assert.equal(parseFlightBridgeConfig(JSON.stringify(value)), undefined, JSON.stringify(value));
  for (const value of ['', '{', text + 'x']) assert.equal(parseFlightBridgeConfig(value), undefined);
});

test('limits the document to 4096 UTF-8 bytes', () => {
  const padded = text + ' '.repeat(4096 - text.length);
  assert.deepEqual(parseFlightBridgeConfig(padded), config);
  assert.equal(parseFlightBridgeConfig(padded + ' '), undefined);
  // Under 4096 characters but over 4096 bytes: the last "url" wins, so only the size check can reject it.
  const multibyte = `{"url":"${'é'.repeat(2048)}",${text.slice(1)}`;
  assert.ok(multibyte.length < 4096);
  assert.equal(parseFlightBridgeConfig(multibyte), undefined);
});
