#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Exported to verify that a failed acceptance check cannot reach installation.
export async function setupCredentials({root, node, run, readIdentity}) {
  const helper = path.join(root, 'packages/credential-helper');
  await run('Configure local signing identity', node, [path.join(helper, 'create-identity.mjs')]);
  const identity = await readIdentity();
  if (identity.version !== 1 || identity.name !== 'Personal Assistant Local Code Signing' ||
      typeof identity.fingerprint !== 'string' || !/^[A-F0-9]{40}$/.test(identity.fingerprint)) {
    throw new Error('Invalid signing identity metadata');
  }
  await run('Build airline worker', node, [path.join(root, 'packages/credential-worker/build.mjs')]);
  await run('Verify Keychain access across worker updates', '/bin/bash', [
    path.join(helper, 'scripts/keychain-acceptance.sh'), '--identity', identity.fingerprint, '--node', node,
  ]);
  // This only runs after real acceptance succeeds. The installer preserves the
  // native helper on routine updates; native upgrades are deliberate maintenance.
  await run('Install credential helper and worker', '/bin/bash', [
    path.join(helper, 'scripts/build-install.sh'), '--worker', path.join(root, 'dist/credential-worker'),
    '--identity', identity.fingerprint, '--node', node, '--install',
  ]);
}

async function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log('Repository setup: npm run setup [-- --credentials]\nInstalls npm and uv dependencies and builds the browser extension. --credentials also validates and installs macOS Keychain support.\nAirline credential enrollment is a separate native step with explicit source/profile.');
    return 0;
  }
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== '--credentials')) {
    console.error('Unknown setup option. Use --help.'); return 2;
  }
  const credentials = argv.includes('--credentials');
  if (credentials && process.platform !== 'darwin') {
    console.error('Credential setup currently requires macOS.'); return 2;
  }
  if (Number(process.versions.node.split('.')[0]) < 22) {
    console.error('Repository setup requires Node 22 or newer.'); return 2;
  }
  const home = os.userInfo().homedir;
  const node = fs.realpathSync(process.execPath);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-assistant-setup-'));
  fs.chmodSync(scratch, 0o700);
  const logPath = path.join(scratch, 'setup.log');
  const log = fs.openSync(logPath, 'wx', 0o600);
  let current;
  let interrupted = false;
  let killTimer;
  const interrupt = () => {
    interrupted = true;
    current?.kill('SIGTERM');
    killTimer ??= setTimeout(() => current?.kill('SIGKILL'), 15_000);
  };
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  const env = {PATH:process.env.PATH ?? '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin', HOME:home, LANG:'en_US.UTF-8', TMPDIR:os.tmpdir()};
  const run = async (label, file, args) => {
    if (interrupted) throw new Error('Setup cancelled');
    console.log(label + '…');
    fs.writeSync(log, '\n' + label + '\n');
    await new Promise((resolve, reject) => {
      const child = spawn(file, args, {cwd:repository, env, stdio:['ignore',log,log]});
      current = child;
      child.once('error', () => reject(new Error(label)));
      child.once('close', code => {
        current = undefined;
        clearTimeout(killTimer); killTimer = undefined;
        code === 0 && !interrupted ? resolve() : reject(new Error(label));
      });
    });
  };
  try {
    // Check prerequisites before changing local environments or Keychain state.
    await run('Check uv', 'uv', ['--version']);
    if (credentials) {
      await run('Check Swift build tools', '/usr/bin/xcrun', ['--find','swiftc']);
      if (!fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) throw new Error('Google Chrome is required');
    }
    await run('Install JavaScript dependencies', 'npm', ['ci']);
    await run('Install Python environment with uv', 'uv', ['sync','--frozen']);
    await run('Prepare device-local saved connections', 'uv', ['run','--frozen','python','-m','packages.device_state.cli','migrate-slack']);
    await run('Build browser extension', node, [path.join(repository, 'packages/browser-extension/build.mjs')]);
    if (credentials) {
      console.log('First device setup may require macOS approval for “Personal Assistant Local Code Signing”. Enter any Mac password only in the macOS dialog.');
      await setupCredentials({root:repository, node, run, readIdentity:() => {
        const file = path.join(home,'Library','Application Support','Personal Assistant','signing-identity.json');
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('Invalid signing identity file');
        return JSON.parse(fs.readFileSync(file,'utf8'));
      }});
    }
    console.log(credentials ? 'Repository and Keychain support are ready. Airline enrollment and login verification are separate.' : 'Repository dependencies are ready.');
    console.log('Setup log: ' + logPath);
    return 0;
  } catch {
    console.error((interrupted ? 'Setup cancelled.' : 'Setup did not complete.') + ' Details saved at ' + logPath);
    return 1;
  } finally {
    fs.closeSync(log); clearTimeout(killTimer);
    process.off('SIGINT',interrupt); process.off('SIGTERM',interrupt);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
