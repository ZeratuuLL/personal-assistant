import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {artifactDigest, artifactDigestExcludedFiles, artifactDigestExcludedManifestKeys} from '../src/hotel/connector/release/artifact-digest.mjs';

const zero = '0'.repeat(64);
const embedded = 'a'.repeat(64);

function tree(): Map<string, Buffer> {
  return new Map<string, Buffer>([
    ['worker.js', Buffer.from(`globalThis.d=${JSON.stringify(embedded)};`)],
    ['manifest.json', Buffer.from(JSON.stringify({version: '1.0.0', name: 'Synthetic', manifest_version: 3}))],
    ['page.html', Buffer.from('<p>synthetic</p>')],
    ['reload.js', Buffer.from('// reload\n')],
  ]);
}

test('digest is deterministic and independent of insertion order', () => {
  const first = artifactDigest(tree(), embedded);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(artifactDigest(tree(), embedded), first);
  assert.equal(artifactDigest(new Map([...tree()].reverse()), embedded), first);
  const strings = new Map<string, string>([...tree()].map(([k, v]) => [k, v.toString()]));
  assert.equal(artifactDigest(strings, embedded), first);
});

test('self-digest is normalized: digest is stable under the embedded value used', () => {
  const files = tree();
  const digest = artifactDigest(files, embedded);
  const other = new Map(files);
  other.set('worker.js', Buffer.from(`globalThis.d=${JSON.stringify('b'.repeat(64))};`));
  assert.equal(artifactDigest(other, 'b'.repeat(64)), digest);
  const placeholderTree = new Map(files);
  placeholderTree.set('worker.js', Buffer.from(`globalThis.d=${JSON.stringify(zero)};`));
  assert.equal(artifactDigest(placeholderTree, zero), digest);
});

test('config, build identity sidecar, manifest key and manifest formatting are excluded', () => {
  // S-N9-pairing (N9a-2 lease): per-installation pairing-ingress configuration files.
  assert.deepEqual([...artifactDigestExcludedFiles].sort(), ['build-identity.json', 'config.js', 'installation-capability.json', 'installation-listener.json']);
  assert.deepEqual([...artifactDigestExcludedManifestKeys], ['key']);
  const files = tree();
  const digest = artifactDigest(files, embedded);
  const installed = new Map(files);
  installed.set('config.js', Buffer.from('const BRIDGE = {synthetic:true};'));
  installed.set('build-identity.json', Buffer.from('{"buildDigest":"x"}\n'));
  installed.set('manifest.json', Buffer.from(JSON.stringify({manifest_version: 3, key: 'synthetic-public-key', name: 'Synthetic', version: '1.0.0'}, null, 2) + '\n'));
  assert.equal(artifactDigest(installed, embedded), digest);
});

test('tampering with any covered file, adding or removing a file, or renaming changes the digest', () => {
  const files = tree();
  const digest = artifactDigest(files, embedded);
  const changed = (mutate: (m: Map<string, Buffer>) => void) => {
    const copy = new Map(files);
    mutate(copy);
    return artifactDigest(copy, embedded);
  };
  assert.notEqual(changed(m => m.set('page.html', Buffer.from('<p>tampered</p>'))), digest);
  assert.notEqual(changed(m => m.set('reload.js', Buffer.from('// tampered\n'))), digest);
  assert.notEqual(changed(m => m.set('worker.js', Buffer.from(m.get('worker.js')!.toString() + 'tampered();'))), digest);
  assert.notEqual(changed(m => m.set('manifest.json', Buffer.from(JSON.stringify({manifest_version: 3, name: 'Synthetic', version: '1.0.1'})))), digest);
  assert.notEqual(changed(m => m.set('extra.js', Buffer.from('// extra'))), digest);
  assert.notEqual(changed(m => m.delete('reload.js')), digest);
  assert.notEqual(changed(m => { m.set('renamed.js', m.get('reload.js')!); m.delete('reload.js'); }), digest);
});

test('file boundaries are length-framed', () => {
  const a = tree();
  a.set('a.txt', Buffer.from('xy'));
  a.set('b.txt', Buffer.from('z'));
  const b = tree();
  b.set('a.txt', Buffer.from('x'));
  b.set('b.txt', Buffer.from('yz'));
  assert.notEqual(artifactDigest(a, embedded), artifactDigest(b, embedded));
});

test('invalid input is rejected', () => {
  assert.throws(() => artifactDigest(tree(), 'short'), /Invalid artifact digest input/);
  assert.throws(() => artifactDigest(tree(), 'F'.repeat(64)), /Invalid artifact digest input/);
  const noWorker = tree();
  noWorker.delete('worker.js');
  assert.throws(() => artifactDigest(noWorker, embedded), /Invalid artifact digest input/);
  const noManifest = tree();
  noManifest.delete('manifest.json');
  assert.throws(() => artifactDigest(noManifest, embedded), /Invalid artifact digest input/);
  assert.throws(() => artifactDigest(tree(), 'f'.repeat(64)), /Invalid embedded artifact digest/);
  const twice = tree();
  twice.set('worker.js', Buffer.from(`${JSON.stringify(embedded)}${JSON.stringify(embedded)}`));
  assert.throws(() => artifactDigest(twice, embedded), /Invalid embedded artifact digest/);
  for (const bad of ['../x.js', 'a/b.js', '.hidden', 'a b.js', '']) {
    const files = tree();
    files.set(bad, Buffer.from('x'));
    assert.throws(() => artifactDigest(files, embedded), /Invalid artifact file name/);
  }
  const arrayManifest = tree();
  arrayManifest.set('manifest.json', Buffer.from('[]'));
  assert.throws(() => artifactDigest(arrayManifest, embedded), /Invalid artifact manifest/);
  const badJson = tree();
  badJson.set('manifest.json', Buffer.from('{'));
  assert.throws(() => artifactDigest(badJson, embedded));
});

test('distinct invalid bytes in worker.js do not collide', () => {
  const a = tree();
  const b = tree();
  a.set('worker.js', Buffer.concat([a.get('worker.js')!, Buffer.from([0x80])]));
  b.set('worker.js', Buffer.concat([b.get('worker.js')!, Buffer.from([0x81])]));
  assert.notEqual(artifactDigest(a, embedded), artifactDigest(b, embedded));
  const c = tree();
  c.set('worker.js', Buffer.concat([Buffer.from([0xff]), c.get('worker.js')!]));
  assert.notEqual(artifactDigest(c, embedded), artifactDigest(tree(), embedded));
});

test('manifests that would collapse under JSON round-trip are rejected', () => {
  const digestWith = (manifest: string | Buffer) => {
    const files = tree();
    files.set('manifest.json', Buffer.from(manifest));
    return artifactDigest(files, embedded);
  };
  assert.throws(() => digestWith('{"x":1e400}'), /Invalid artifact manifest/);
  assert.throws(() => digestWith('{"x":-1e400}'), /Invalid artifact manifest/);
  assert.throws(() => digestWith('{"a":[1e999]}'), /Invalid artifact manifest/);
  assert.doesNotThrow(() => digestWith('{"x":null}'));
  assert.throws(() => digestWith('{"manifest_version":3.0000000000000001}'), /Invalid artifact manifest/);
  for (const spelling of ['3.0', '1e2', '1E2', '1e+2', '0.10', '100e-2', '-0.0', '12345678901234567890', '1.5e0']) {
    assert.throws(() => digestWith(`{"x":${spelling}}`), /Invalid artifact manifest/, spelling);
  }
  for (const spelling of ['3', '-1', '0.5', '0', '1e+21', '1.5e-7', '1e-7', '[1,2.5]']) {
    assert.doesNotThrow(() => digestWith(`{"x":${spelling}}`), spelling);
  }
  assert.notEqual(digestWith('{"manifest_version":3}'), digestWith('{"manifest_version":4}'));
  assert.throws(() => digestWith(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"x":1}')])), /Invalid artifact manifest|JSON/);
  assert.throws(() => digestWith('{"x":-0}'), /Invalid artifact manifest/);
  assert.throws(() => digestWith('{"a":1,"a":2}'), /Invalid artifact manifest/);
  assert.throws(() => digestWith('{"o":{"a":1,"b":2,"a":3}}'), /Invalid artifact manifest/);
  assert.throws(() => digestWith('{"a":1,"\\u0061":2}'), /Invalid artifact manifest/);
  assert.doesNotThrow(() => digestWith('{"a":{"a":1},"b":{"a":2},"c":"a\\":1"}'));
  assert.throws(() => digestWith(Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0x80, 0x22, 0x7d])), /Invalid artifact manifest/);
  assert.notEqual(digestWith('{"x":"\\ud800"}'), digestWith('{"x":"\\ufffd"}'));
});

test('swapping the self-digest with another 64-hex literal does not collide (verdict-3 regression)', () => {
  const tail = 'globalThis.build=[x,y].find(v=>v!=="0".repeat(64));chrome.action.setBadgeText({text:x==="0".repeat(64)?"B":"A"});';
  const withWorker = (worker: string) => {
    const files = tree();
    files.set('worker.js', Buffer.from(worker));
    return files;
  };
  const a = (d: string) => withWorker(`const x=${JSON.stringify(d)},y=${JSON.stringify(zero)};${tail}`);
  const b = (d: string) => withWorker(`const x=${JSON.stringify(zero)},y=${JSON.stringify(d)};${tail}`);
  assert.notEqual(artifactDigest(a(embedded), embedded), artifactDigest(b(embedded), embedded));
  // Self-consistent form: the stream does not depend on the embedded value, so
  // A embedding its own digest is consistent and B embedding the same value is not.
  const selfA = artifactDigest(a(embedded), embedded);
  assert.equal(artifactDigest(a(selfA), selfA), selfA);
  assert.notEqual(artifactDigest(b(selfA), selfA), selfA);
  // Minimal forms: adjacent swap and a slot moved between placeholders.
  const q = JSON.stringify(embedded);
  const z = JSON.stringify(zero);
  assert.notEqual(artifactDigest(withWorker(q + z), embedded), artifactDigest(withWorker(z + q), embedded));
  assert.notEqual(artifactDigest(withWorker(`${q}${z}${z}`), embedded), artifactDigest(withWorker(`${z}${q}${z}`), embedded));
});

test('attacks on the injectivity argument: each normalization step resists collisions', () => {
  const base = artifactDigest(tree(), embedded);
  const withFiles = (mutate: (m: Map<string, Buffer | string>) => void) => {
    const files: Map<string, Buffer | string> = tree();
    mutate(files);
    return artifactDigest(files, embedded);
  };
  // S1: only the exact excluded names are dropped; case variants are hashed.
  assert.notEqual(withFiles(m => m.set('Config.js', Buffer.from('x'))), base);
  assert.notEqual(withFiles(m => m.set('build-identity.json.bak', Buffer.from('x'))), base);
  assert.throws(() => artifactDigest(new Map<unknown, Buffer>([...tree(), [123, Buffer.from('x')]]) as Map<string, Buffer>, embedded), /Invalid artifact file name/);
  // S2: content forging the next header cannot merge or split files.
  const forged = withFiles(m => m.set('a.txt', Buffer.from(`x\n["b.txt",1]\ny`)));
  assert.notEqual(forged, withFiles(m => { m.set('a.txt', Buffer.from('x')); m.set('b.txt', Buffer.from('y')); }));
  assert.notEqual(withFiles(m => m.set('a.txt', Buffer.alloc(0))), base);
  // S3: a lone surrogate would encode as U+FFFD; it is rejected instead.
  assert.throws(() => withFiles(m => m.set('a.txt', 'x\ud800')), /Invalid artifact file content/);
  assert.doesNotThrow(() => withFiles(m => m.set('a.txt', 'x�')));
  assert.equal(withFiles(m => m.set('a.txt', 'é')), withFiles(m => m.set('a.txt', Buffer.from([0xc3, 0xa9]))));
  assert.throws(() => withFiles(m => m.set('a.txt', [1, 2] as unknown as Buffer)), /Invalid artifact file content/);
  // S4: the slot literal must be the quoted embedded value; unquoted or
  // single-quoted copies elsewhere stay in the hashed bytes.
  const worker = (src: string) => withFiles(m => m.set('worker.js', Buffer.from(src)));
  assert.notEqual(worker(`a=${JSON.stringify(embedded)};b='${embedded}'`), worker(`a=${JSON.stringify(embedded)};b='${'b'.repeat(64)}'`));
  assert.notEqual(worker(`${JSON.stringify(embedded)} `), worker(` ${JSON.stringify(embedded)}`));
  // S5: equivalences Chromium also treats as equal are accepted ...
  const manifest = (text: string) => withFiles(m => m.set('manifest.json', Buffer.from(text)));
  assert.equal(manifest('{"a":"\\u0061","b":[1, 2]}'), manifest('{ "b" : [1,2] , "a" : "a" }'));
  assert.equal(manifest('{"10":0,"9":0,"a":0}'), manifest('{"a":0,"9":0,"10":0}'));
  // ... and everything that is a different value is not.
  assert.notEqual(manifest('{"x":"1"}'), manifest('{"x":1}'));
  assert.notEqual(manifest('{"x":"true"}'), manifest('{"x":true}'));
  assert.notEqual(manifest('{"x":null}'), manifest('{}'));
  assert.notEqual(manifest('{"x":[]}'), manifest('{"x":{}}'));
  assert.notEqual(manifest('{"x":[[1],2]}'), manifest('{"x":[1,[2]]}'));
  assert.notEqual(manifest('{"x":"a\\"b"}'), manifest('{"x":"a"}'));
  assert.notEqual(manifest('{"__proto__":1}'), manifest('{}'));
  assert.notEqual(manifest('{"o":{"key":1}}'), manifest('{"o":{}}'));
  assert.equal(manifest('{"key":"k1","x":1}'), manifest('{"x":1,"key":"k2"}'));
  assert.notEqual(manifest('{"x":"\\u0000"}'), manifest('{"x":""}'));
  assert.notEqual(manifest('{"x":0.1}'), manifest('{"x":0.10000000000000002}'));
  for (const spelling of ['00', '01', '+1', '.5', '1.', '0x10', 'NaN', 'Infinity', '1e400', '-0', '-0e0']) {
    assert.throws(() => manifest(`{"x":${spelling}}`), /Invalid artifact manifest/, spelling);
  }
  assert.throws(() => manifest('{"x":1}\u0000'), /Invalid artifact manifest/);
  assert.throws(() => manifest('{"a":{"b":1},"a":{"b":1}}'), /Invalid artifact manifest/);
  assert.throws(() => manifest('{"key":1,"key":2}'), /Invalid artifact manifest/);
  assert.throws(() => manifest('{"x":"a"}﻿'), /Invalid artifact manifest/);
});

test('known-answer vector pins the format', () => {
  assert.match(KNOWN, /^[a-f0-9]{64}$/);
  assert.equal(artifactDigest(tree(), embedded), KNOWN);
});

test('the Node-only digest module is not reachable from browser bundle sources', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const importers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|mts|mjs|js)$/.test(entry.name) && !entry.name.endsWith('.d.mts') && !full.endsWith(path.join('release', 'artifact-digest.mjs'))) {
        if (/artifact-digest(\.mjs)?['"]/.test(fs.readFileSync(full, 'utf8'))) importers.push(path.relative(root, full));
      }
    }
  };
  walk(path.join(root, 'src'));
  assert.deepEqual(importers, []);
  const source = fs.readFileSync(path.join(root, 'src/hotel/connector/release/artifact-digest.mjs'), 'utf8');
  assert.match(source, /from 'node:crypto'/);
});

// Computed independently (Python hashlib) from the documented stream: sorted names, a JSON
// [name,length] line ([name,length,offset] for worker.js), then the normalized bytes.
const KNOWN = '94822b53643bd0612a8330242381050732fa5cbc68d5c0f318e8ed753a84afd4';
