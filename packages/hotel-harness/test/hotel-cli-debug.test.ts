import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Exercise the real CLI and debug lifecycle without browser, account or network calls.
test('CLI debug logs preserve output and finish last, including paths with spaces', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-cli-debug-'));
  try {
    const outfile = path.join(root, 'cli.mjs'), src = path.resolve('packages/hotel-harness/src');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({name: 'personal-assistant', type: 'module'}));
    fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
    await build({entryPoints: [path.join(src, 'cli.ts')], outfile, bundle: true, platform: 'node', format: 'esm', external: ['playwright-core', 'ws'], logLevel: 'silent', plugins: [{
      name: 'synthetic-provider', setup(b) {
        b.onResolve({filter: /\/providers\/index\.js$/}, args => path.resolve(args.resolveDir, args.path) === path.join(src, 'providers/index.js') ? {path: 'providers', namespace: 'fixture'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: `
          import {HotelError} from ${JSON.stringify(path.join(src, 'errors.ts'))};
          export function hotelProvider() {return {layers: {async search() {
            if (process.env.SYNTHETIC_FAILURE === '1') throw new HotelError('SITE_CHANGED', 'ihg-layer-results-cards');
            return {hotels: [{name: 'Harbor Test Hotel', price: {amount: '$219', unit: 'per night', label: 'as listed'}}], coverage: '1 of 1 cards read.'};
          }}};}
        `, loader: 'js', resolveDir: path.resolve('.')}));
      },
    }]});

    const run = (debug: boolean, options: {failure?: boolean; args?: string[]} = {}) => {
      const home = fs.mkdtempSync(path.join(root, 'home with spaces '));
      const directory = path.join(home, 'debug logs');
      const child = spawnSync(process.execPath, [outfile, ...options.args ?? ['search', '--source', 'ihg', '--profile', 'synthetic',
        '--destination', 'Miami, FL', '--check-in', '2099-11-04', '--check-out', '2099-11-06', '--adults', '2', '--json'],
        ...debug ? ['--debug', '--debug-dir', directory] : [],
      ], {encoding: 'utf8', timeout: 10000, env: {...process.env, HOME: home, TMPDIR: process.env.TMPDIR ?? root, SYNTHETIC_FAILURE: options.failure ? '1' : '0'}});
      assert.equal(child.error, undefined);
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
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(debug.stdout.replace(/"observedAt": "[^"]+"/g, ''), plain.stdout.replace(/"observedAt": "[^"]+"/g, ''));
      assert.equal(JSON.parse(debug.stdout).sections[0].parts[0].result.hotels[0].name, 'Harbor Test Hotel');
      assert.equal(plain.stderr, '');
      const {lines} = readLog(debug.stderr, debug.directory);
      assert.ok(lines.some(line => line.startsWith('[debug ')));
      assert.equal(lines.some(line => line.startsWith('Diagnostic: ')), false);
    });

    await t.test('a provider failure stays in its section, and the log path is still printed last', () => {
      const child = run(true, {failure: true});
      assert.equal(child.status, 1, child.stderr);
      assert.equal(JSON.parse(child.stdout).sections[0].failure.code, 'SITE_CHANGED');
      readLog(child.stderr, child.directory);
      assert.equal(run(false, {failure: true, args: ['search', '--source', 'ihg', '--profile', 'synthetic', '--destination', 'Miami, FL', '--check-in', '2099-11-04', '--check-out', '2099-11-06', '--adults', '2']}).stdout.includes('SITE_CHANGED: The hotel provider search controls or results did not match the expected state. No results are claimed.\nStage: results-cards'), true);
    });

    await t.test('an input error keeps the ordinary error and diagnostic output', () => {
      const child = run(false, {args: ['open', '--source', 'ihg', '--profile', 'synthetic', '--query', '{', '--hotels', '[]']});
      assert.equal(child.status, 1);
      assert.equal(child.stdout, '');
      const lines = child.stderr.trimEnd().split('\n');
      assert.equal(lines.length, 2, child.stderr);
      assert.match(lines[0]!, /^IHG INVALID_INPUT: /);
      assert.match(lines[1]!, /^Diagnostic: .+diagnostic\.json$/);
      const diagnostic = lines[1]!.slice('Diagnostic: '.length);
      assert.ok(diagnostic.startsWith(child.home + path.sep));
      assert.equal(JSON.parse(fs.readFileSync(diagnostic, 'utf8')).code, 'INVALID_INPUT');
      assert.deepEqual(fs.readdirSync(path.dirname(diagnostic)), [path.basename(diagnostic)]);
    });
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
