// E1 experiment controller. Owns only synthetic fixture/browser children.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';

const here = import.meta.dirname;
const scratch = path.join(here, '.scratch');
const firefox = process.env.FLIGHT_EXPERIMENT_FIREFOX ?? path.join(scratch, 'Firefox.app/Contents/MacOS/firefox');
const webExt = process.env.FLIGHT_EXPERIMENT_WEB_EXT ?? path.join(here, 'node_modules/.bin/web-ext');
const fixture = path.join(here, 'session-fixture/server.mjs');
const headed = process.argv.includes('--headed');
const onlyAirline = process.argv.includes('--only-airline');
const skipAirline = process.argv.includes('--skip-airline');
if (onlyAirline && skipAirline) throw Error('Conflicting experiment modes');
const mode = onlyAirline ? 'airline' : skipAirline ? 'isolation' : 'full';
const owned = new Set();
const logs = [];

function spawnOwned(command, args) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  owned.add(child);
  child.done = new Promise(resolve => {
    child.once('error', error => resolve({ error: error.code ?? 'spawn-error' }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return child;
}
async function stop(child) {
  let forced = false;
  if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
  const timer = setTimeout(() => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      forced = true;
      child.kill('SIGKILL');
    }
  }, 4000);
  const closed = await child.done;
  clearTimeout(timer);
  owned.delete(child);
  return { ...closed, forced };
}
function get(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      let body = '';
      response.on('data', bytes => {
        body += bytes;
        if (body.length > 65536) request.destroy(Error('fixture-response-too-large'));
      });
      response.on('end', () => resolve(body));
      response.on('error', reject);
    });
    request.setTimeout(3000, () => request.destroy(Error('fixture-http-timeout')));
    request.on('error', reject);
  });
}
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function waitFixture(server) {
  let timer;
  return Promise.race([
    new Promise(resolve => {
      let buffer = '';
      server.stdout.on('data', bytes => {
        buffer = (buffer + bytes).slice(-4096);
        const match = /FIXTURE_PORT=(\d+)/.exec(buffer);
        if (match) resolve(Number(match[1]));
      });
    }),
    server.done.then(() => { throw Error('fixture-start-failed'); }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(Error('fixture-start-timeout')), 10000); }),
  ]).finally(() => clearTimeout(timer));
}
function parseRows(text) {
  return text.split('\n').filter(Boolean).map(line => Object.fromEntries(
    line.replace(/^#\d+\s+/, '').split(' ').filter(token => token.includes('=')).map(token => {
      const index = token.indexOf('=');
      return [token.slice(0, index), token.slice(index + 1)];
    })
  ));
}
async function phase(name, extension, profile, sentinel, origin, root) {
  const args = ['run', '--source-dir', path.join(here, extension), '--firefox', firefox,
    '--firefox-profile', profile, '--profile-create-if-missing', '--keep-profile-changes',
    '--no-input', '--no-reload', '--pref', 'privacy.userContext.enabled=true',
    '--pref', 'extensions.webextensions.keepStorageOnUninstall=true'];
  if (!headed) args.push('--arg=-headless');
  const child = spawnOwned(webExt, args);
  const log = fs.createWriteStream(path.join(root, name + '.log'), { mode: 0o600 });
  logs.push(log);
  child.stdout.on('data', bytes => log.write(bytes));
  child.stderr.on('data', bytes => log.write(bytes));
  let ended = false;
  child.done.then(() => { ended = true; });
  const started = Date.now();
  const limit = name === 'airline' ? 120000 : 90000;
  let sentinelSeen = false;
  while (!ended && Date.now() - started < limit) {
    await sleep(500);
    const rows = parseRows(await get(origin + '/results'));
    if (rows.some(row => row.op === 'sentinel' && row.phase === sentinel)) { sentinelSeen = true; break; }
  }
  const shutdown = await stop(child);
  log.end();
  return { name, sentinelSeen, seconds: (Date.now() - started) / 1000, shutdown };
}
function isolationChecks(rows) {
  const byPhase = new Map(rows.filter(row => ['A', 'B'].includes(row.container) && row.expected).map(row => [row.phase, row]));
  const specs = [['A-empty', 'none'], ['A-write', 'A'], ['B-empty', 'none'], ['B-write', 'B'],
    ['A-return', 'A'], ['B-return', 'B'], ['A-after-restart', 'A'], ['B-after-restart', 'B']];
  return specs.map(([name, expected]) => {
    const got = byPhase.get(name) ?? null;
    const persistent = ['cookiePersist', 'localStorage', 'indexedDB', 'cacheStorage'];
    const pass = !!got && !got.error && persistent.every(field => got[field] === expected)
      && got.swRegistered === (expected === 'none' ? 'none' : 'yes')
      && (name.endsWith('after-restart') || got.cookieSession === expected);
    return { phase: name, pass, got };
  });
}

fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, 'run-'));
fs.chmodSync(root, 0o700);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const resultPath = path.join(here, 'results', `firefox-${stamp}-${mode}.json`);
fs.mkdirSync(path.dirname(resultPath), { recursive: true });
const summary = { date: new Date().toISOString(), mode, runtime: 'Firefox 155.0.1', headed,
  fixtureSha256: createHash('sha256').update(fs.readFileSync(fixture)).digest('hex'),
  scope: 'Synthetic isolation and public page probes only; no login or real account switching', phases: [] };
try {
  if (!fs.existsSync(firefox) || !fs.existsSync(webExt)) throw Error('Install Firefox and web-ext or set FLIGHT_EXPERIMENT_FIREFOX/WEB_EXT');
  const server = spawnOwned(process.execPath, [fixture, '0']);
  server.stderr.resume();
  const origin = 'http://127.0.0.1:' + await waitFixture(server);
  for (const extension of ['firefox-ext', 'firefox-nav-ext']) {
    fs.writeFileSync(path.join(here, extension, 'config.js'), `const FIXTURE_PORT = ${new URL(origin).port};\n`);
  }
  if (!onlyAirline) {
    const profile = path.join(root, 'isolation-profile');
    summary.phases.push(await phase('fresh', 'firefox-ext', profile, 'fresh-done', origin, root));
    if (!summary.phases[0].sentinelSeen) throw Error('fresh-phase-incomplete');
    summary.phases.push(await phase('restart', 'firefox-ext', profile, 'restart-done', origin, root));
  }
  if (!skipAirline) summary.phases.push(await phase('airline', 'firefox-nav-ext', path.join(root, 'navigation-profile'), 'airline-done', origin, root));
  const rows = parseRows(await get(origin + '/results'));
  summary.isolationChecks = onlyAirline ? [] : isolationChecks(rows);
  const mappings = rows.filter(row => row.op === 'containers');
  summary.containerMappings = mappings;
  const fresh = mappings.find(row => row.phase === 'fresh');
  const restarted = mappings.find(row => row.phase === 'restart');
  summary.containerMappingStable = onlyAirline ? null : !!(fresh && restarted && fresh.isoA && fresh.isoB
    && fresh.isoA !== fresh.isoB && fresh.isoA === restarted.isoA && fresh.isoB === restarted.isoB);
  summary.wsChecks = rows.filter(row => row.op === 'ws');
  summary.isolationPass = onlyAirline ? null : summary.isolationChecks.every(check => check.pass)
    && summary.containerMappingStable && summary.wsChecks.length === 2 && summary.wsChecks.every(row => row.wsEcho === 'pass')
    && summary.phases.filter(p => p.name !== 'airline').every(p => p.sentinelSeen && !p.shutdown.forced && !p.shutdown.error);
  summary.airline = rows.filter(row => row.op === 'airline');
  summary.executionComplete = summary.phases.every(p => p.sentinelSeen && !p.shutdown.forced && !p.shutdown.error)
    && (onlyAirline || summary.isolationPass)
    && (skipAirline || summary.airline.length === 2 && new Set(summary.airline.map(row => row.source)).size === 2);
  if (!summary.executionComplete) process.exitCode = 1;
} catch (error) {
  summary.error = error.message;
  summary.executionComplete = false;
  process.exitCode = 1;
} finally {
  await Promise.all([...owned].map(stop));
  for (const log of logs) {
    if (!log.writableEnded) log.end();
    if (!log.writableFinished) await once(log, 'finish');
  }
  summary.ownedProcessesRemaining = owned.size;
  fs.writeFileSync(resultPath, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ resultPath, executionComplete: summary.executionComplete, isolationPass: summary.isolationPass, airline: summary.airline, error: summary.error }));
}
