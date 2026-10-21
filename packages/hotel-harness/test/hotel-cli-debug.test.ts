import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Exercise the real CLI and debug lifecycle without browser, account or network calls.
test('CLI debug logs preserve output and finish after diagnostics, including paths with spaces', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-cli-debug-'));
  try {
    const outfile = path.join(root, 'cli.mjs'), src = path.resolve('packages/hotel-harness/src');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({name: 'personal-assistant', type: 'module'}));
    fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
    await build({entryPoints: [path.join(src, 'cli.ts')], outfile, bundle: true, platform: 'node', format: 'esm', external: ['playwright-core', 'ws'], logLevel: 'silent', plugins: [{
      name: 'synthetic-search', setup(b) {
        b.onResolve({filter: /\/search\.js$/}, args => path.resolve(args.resolveDir, args.path) === path.join(src, 'search.js') ? {path: 'search', namespace: 'fixture'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: `
          import {HotelError} from ${JSON.stringify(path.join(src, 'errors.ts'))};
          export async function searchHotels() {
            if (process.env.SYNTHETIC_FAILURE === '1') throw new HotelError('SITE_CHANGED', 'ihg-layer-results-cards');
            return {hotel: 'Harbor Test Hotel', price: 219};
          }
          export function hotelJSON(result) {return result;}
          export function renderHotels(result) {return result.hotel + ' — USD ' + result.price;}
          export function renderScanCoverage() {return '';}
          export function hotelQuoteCapture() {return '';}
        `, loader: 'js', resolveDir: path.resolve('.')}));
      },
    }]});

    const run = (debug: boolean, failure = false) => {
      const home = fs.mkdtempSync(path.join(root, 'home with spaces '));
      const directory = path.join(home, 'debug logs');
      const child = spawnSync(process.execPath, [outfile, 'search', '--source', 'ihg', '--profile', 'synthetic',
        '--destination', 'Miami, FL', '--check-in', '2099-11-04', '--check-out', '2099-11-06', '--json',
        ...debug ? ['--debug', '--debug-dir', directory] : [],
      ], {encoding: 'utf8', timeout: 10000, env: {...process.env, HOME: home, TMPDIR: process.env.TMPDIR ?? root, SYNTHETIC_FAILURE: failure ? '1' : '0'}});
      assert.equal(child.error, undefined);
      assert.equal(child.status, failure ? 1 : 0, child.stderr);
      return {...child, directory, home};
    };
    const readLog = (stderr: string, directory: string) => {
      const lines = stderr.trimEnd().split('\n');
      assert.match(lines.at(-1)!, /^Debug log: .+\.jsonl$/);
      assert.equal(lines.filter(line => line.startsWith('Debug log: ')).length, 1);
      const file = lines.at(-1)!.slice('Debug log: '.length);
      assert.equal(path.dirname(file), directory);
      assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      const records = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(records[0].kind, 'run');
      assert.equal(records[0].event, 'start');
      assert.equal(records.at(-1).kind, 'run');
      assert.equal(records.at(-1).event, 'end');
      return {lines, records};
    };

    await t.test('success leaves stdout unchanged and prints the log path last', () => {
      const plain = run(false), debug = run(true);
      assert.equal(debug.stdout, plain.stdout);
      assert.deepEqual(JSON.parse(debug.stdout), {hotel: 'Harbor Test Hotel', price: 219});
      assert.equal(plain.stderr, '');
      assert.deepEqual(fs.readdirSync(plain.home), []);
      const {lines, records} = readLog(debug.stderr, debug.directory);
      assert.ok(lines.some(line => line.startsWith('[debug ')));
      assert.equal(records.at(-1).code, undefined);
      assert.equal(lines.some(line => line.startsWith('Diagnostic: ')), false);
    });

    await t.test('failure prints the Diagnostic before the final Debug log path', () => {
      const child = run(true, true);
      assert.equal(child.stdout, '');
      const {lines, records} = readLog(child.stderr, child.directory);
      const errorIndex = lines.findIndex(line => line.startsWith('IHG SITE_CHANGED: '));
      const diagnosticIndex = lines.findIndex(line => line.startsWith('Diagnostic: '));
      assert.ok(errorIndex >= 0, child.stderr);
      assert.equal(diagnosticIndex, errorIndex + 1, child.stderr);
      assert.ok(diagnosticIndex < lines.length - 1, child.stderr);
      const diagnostic = lines[diagnosticIndex]!.slice('Diagnostic: '.length);
      assert.equal(path.dirname(diagnostic), child.directory);
      assert.equal(JSON.parse(fs.readFileSync(diagnostic, 'utf8')).code, 'SITE_CHANGED');
      assert.equal(records.at(-1).code, 'SITE_CHANGED');
    });

    await t.test('failure without debug keeps the ordinary error and diagnostic output', () => {
      const child = run(false, true);
      assert.equal(child.stdout, '');
      const lines = child.stderr.trimEnd().split('\n');
      assert.equal(lines.length, 2, child.stderr);
      assert.match(lines[0]!, /^IHG SITE_CHANGED: .+ Stage: results-cards\.$/);
      assert.match(lines[1]!, /^Diagnostic: .+diagnostic\.json$/);
      const diagnostic = lines[1]!.slice('Diagnostic: '.length);
      assert.ok(diagnostic.startsWith(child.home + path.sep));
      assert.equal(JSON.parse(fs.readFileSync(diagnostic, 'utf8')).code, 'SITE_CHANGED');
      assert.deepEqual(fs.readdirSync(path.dirname(diagnostic)), [path.basename(diagnostic)]);
      assert.equal(fs.existsSync(child.directory), false);
    });
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
