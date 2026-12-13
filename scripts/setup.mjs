#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Exported to verify that a failed acceptance check cannot reach installation.
export async function setupCredentials({root, node, run, readIdentity}) {
  const accessor = path.join(root, 'packages/credential-accessor');
  await run('Configure local signing identity', node, [path.join(accessor, 'create-identity.mjs')]);
  const identity = await readIdentity();
  if (identity.version !== 1 || identity.name !== 'Personal Assistant Local Code Signing' ||
      typeof identity.fingerprint !== 'string' || !/^[A-F0-9]{40}$/.test(identity.fingerprint)) {
    throw new Error('Invalid signing identity metadata');
  }
  await run('Build credential worker', node, [path.join(root, 'packages/credential-worker/build.mjs')]);
  await run('Verify Keychain access across worker updates', '/bin/bash', [
    path.join(accessor, 'scripts/keychain-acceptance.sh'), '--identity', identity.fingerprint, '--node', node,
  ]);
  // This only runs after real acceptance succeeds. The installer preserves the
  // native accessor on routine updates; native upgrades are deliberate maintenance.
  await run('Install Keychain Accessor and credential worker', '/bin/bash', [
    path.join(accessor, 'scripts/build-install.sh'), '--worker', path.join(root, 'dist/credential-worker'),
    '--identity', identity.fingerprint, '--node', node, '--install',
  ]);
}

export async function installRepository({root, node, run, credentials, readIdentity}) {
  await run('Install JavaScript dependencies', 'npm', ['ci']);
  await run('Install Python environment with uv', 'uv', ['sync','--frozen']);
  await run('Build browser extension', node, [path.join(root, 'packages/browser-extension/build.mjs')]);
  if (credentials) {
    console.log('First device setup may require macOS approval for “Personal Assistant Local Code Signing”. Enter any Mac password only in the macOS dialog.');
    await setupCredentials({root, node, run, readIdentity});
  }
}

export function setupOptions(argv) {
  const known = new Set(['--credentials','--maps']);
  if (argv.some(option => !known.has(option)) || new Set(argv).size !== argv.length) return undefined;
  return {credentials:argv.includes('--credentials'), maps:argv.includes('--maps')};
}

export const SETUP_GUIDE = 'docs/setup.md';
const mapsAuthorizeAgain = 'Run npm run setup again and choose Always Allow in the macOS dialog.';
const mapsMessages = {
  setup_required: `No Google Maps key is enrolled on this device. Follow ${SETUP_GUIDE}: enroll it with bin/route-plan auth enroll in a terminal, then run npm run setup again.`,
  keychain_cancelled: 'Google Maps key authorization was cancelled at the macOS dialog. Run npm run setup again when ready.',
  keychain_access_denied: 'macOS did not allow this device\'s runtime to read the saved Google Maps key. ' + mapsAuthorizeAgain,
  keychain_interaction_required: 'macOS approval for the saved Google Maps key did not complete, or the login Keychain is locked. Unlock it if needed. ' + mapsAuthorizeAgain,
  keychain_unavailable: 'macOS Keychain is unavailable. Sign in to a macOS desktop session, then run npm run setup again.',
  keychain_invalid_item: 'The saved Google Maps key is unreadable. Replace it with bin/route-plan auth enroll in a terminal, then run npm run setup again.',
};
const mapsUnresolved = `Google Maps key access could not be confirmed. Run bin/route-plan auth status in a terminal for the cause, then npm run setup again (see ${SETUP_GUIDE}).`;
const mapsUnconfigured = `Google Maps is not configured on this device, so route and place tools are unavailable. To use them, follow ${SETUP_GUIDE}: enroll a key with bin/route-plan auth enroll, then run npm run setup again.`;

function routePlanStatus(result) {
  try {
    const value = JSON.parse(result.stdout);
    if (typeof value?.status === 'string') return {code:value.status, ok:result.status === 0};
  } catch {}
  return {code:'unreadable', ok:false};
}

// Exported to verify the Maps stage without a real Keychain. Child output is
// classified by its fixed status only; its messages never reach the terminal.
// Default setup reports a missing key as unconfigured; --maps (required) fails.
export async function setupMaps({root, run, required = false, notify = message => console.log(message)}) {
  const routePlan = path.join(root, 'bin/route-plan');
  const check = async label => routePlanStatus(await run(label, routePlan, ['auth','status','--json'], {capture:true}));
  const first = await check('Check Google Maps key access');
  if (first.code === 'enrolled' && first.ok) return {status:'complete', message:'Google Maps key access is ready.'};
  if (first.code === 'setup_required' && !required) return {status:'unconfigured', message:mapsUnconfigured};
  if (first.code !== 'keychain_access_denied' && first.code !== 'keychain_interaction_required') {
    return {status:'error', message:mapsMessages[first.code] ?? mapsUnresolved};
  }
  notify('macOS will ask once whether this device\'s runtime may read the saved Google Maps key. Choose Always Allow; enter your Mac password only in that macOS dialog.');
  const authorized = routePlanStatus(await run('Authorize Google Maps key access', routePlan, ['auth','authorize','--json'], {capture:true}));
  if (authorized.code !== 'authorized' || !authorized.ok) return {status:'error', message:mapsMessages[authorized.code] ?? mapsUnresolved};
  const fresh = await check('Verify Google Maps key access without a prompt');
  if (fresh.code === 'enrolled' && fresh.ok) return {status:'complete', message:'Google Maps key access is authorized and verified without a prompt.'};
  return {status:'error', message:'macOS approved one read, but a fresh prompt-free check still failed. ' + mapsAuthorizeAgain};
}

// Registration reads only MCP entry metadata. No status command starts servers,
// and child output is never copied to setup logs because it may contain config.
function readConfig(file, parse) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe config');
    const text = fs.readFileSync(file, 'utf8');
    const value = parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid config');
    return {text, value};
  } catch (error) {
    if (error.code === 'ENOENT') return {text:null, value:{}};
    throw error;
  }
}

function taskEntry(value, keys) {
  for (const key of keys) {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid config section');
    value = value[key];
  }
  return value;
}

function sameTaskServer(entry, command) {
  return entry && entry.command === command &&
    (entry.args === undefined || Array.isArray(entry.args) && entry.args.length === 0) &&
    (entry.env === undefined || entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env) &&
      Object.keys(entry.env).length === 0) &&
    (entry.type === undefined || entry.type === 'stdio') &&
    Object.keys(entry).every(key => ['command','args','env','type'].includes(key));
}

async function claudeProjectKeys(root, run) {
  const marker = path.join(root, '.git');
  let stat;
  try { stat = fs.lstatSync(marker); }
  catch (error) { if (error.code === 'ENOENT') return [root]; throw error; }
  if (stat.isDirectory()) return [root];
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe Git metadata');
  const result = await run('Resolve Claude Code worktree project', 'git',
    ['rev-parse','--path-format=absolute','--git-dir','--git-common-dir','--show-toplevel'],
    {capture:true, privateOutput:true, timeoutMs:5000});
  if (result.status !== 0 || typeof result.stdout !== 'string') throw new Error('Unresolved Git metadata');
  const parts = result.stdout.trimEnd().split('\n');
  if (parts.length !== 3 || parts.some(value => !path.isAbsolute(value))) throw new Error('Invalid Git metadata');
  const [gitDir, common, top] = parts.map(value => fs.realpathSync(value));
  // A submodule or separate git directory is not a linked worktree. Do not
  // guess a shared project key from its parent directory.
  if (top !== fs.realpathSync(root) || path.basename(common) !== '.git' ||
      path.dirname(gitDir) !== path.join(common, 'worktrees') ||
      fs.realpathSync(fs.readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trimEnd()) !== fs.realpathSync(marker)) {
    throw new Error('Unverified linked worktree');
  }
  return [...new Set([root, path.dirname(common)])];
}

export async function setupTaskTools({root, home, run, notify = message => console.log(message)}) {
  const command = path.join(root, 'bin/pa-tools');
  const outcomes = [];
  for (const client of ['codex','claude']) {
    const label = client === 'codex' ? 'Codex' : 'Claude Code';
    const scope = client === 'codex' ? 'trusted project' : 'local project';
    let status;
    try {
      const probe = await run(`Check ${label} client`, client, ['--version'],
        {capture:true, privateOutput:true, allowMissing:true});
      if (probe.missing) status = 'missing';
      else if (probe.status !== 0) status = 'error';
      else if (client === 'codex') {
        const {parse} = await import('smol-toml');
        const file = path.join(root, '.codex/config.toml');
        const current = readConfig(file, parse);
        const personal = readConfig(path.join(home, '.codex/config.toml'), parse);
        const existing = [taskEntry(current.value, ['mcp_servers','pa']), taskEntry(personal.value, ['mcp_servers','pa'])]
          .filter(x => x !== undefined);
        if (existing.some(entry => !sameTaskServer(entry, command))) status = 'conflict';
        else if (existing.length) status = 'present';
        else {
          const addition = `\n[mcp_servers.pa]\ncommand = ${JSON.stringify(command)}\nargs = []\n`;
          parse((current.text ?? '') + addition); // Refuse incompatible TOML layouts before writing.
          fs.mkdirSync(path.dirname(file), {recursive:true});
          if (fs.lstatSync(path.dirname(file)).isSymbolicLink()) throw new Error('Unsafe config directory');
          if (readConfig(file, parse).text !== current.text) throw new Error('Config changed');
          fs.writeFileSync(file, addition, {flag:current.text === null ? 'wx' : 'a', mode:0o600});
          status = 'registered';
        }
      } else {
        const projectKeys = await claudeProjectKeys(root, run);
        const config = readConfig(path.join(home, '.claude.json'), JSON.parse).value;
        const project = readConfig(path.join(root, '.mcp.json'), JSON.parse).value;
        const existing = [...projectKeys.map(key => taskEntry(config, ['projects',key,'mcpServers','pa'])),
          taskEntry(project, ['mcpServers','pa']), taskEntry(config, ['mcpServers','pa'])]
          .filter(x => x !== undefined);
        if (existing.some(entry => !sameTaskServer(entry, command))) status = 'conflict';
        else if (existing.length) status = 'present';
        else {
          const added = await run('Register Claude Code task tools', 'claude',
            ['mcp','add','--scope','local','--transport','stdio','pa','--',command],
            {capture:true, privateOutput:true});
          status = added.status === 0 ? 'registered' : 'error';
        }
      }
    } catch { status = 'error'; }
    const messages = {
      registered:`${label}: registered pa task tools (${scope}).`,
      present:`${label}: pa task tools already present; unchanged.`,
      conflict:`${label}: different pa entry left untouched; task-tool setup is unresolved.`,
      missing:`${label}: client not found; task-tool registration skipped (unavailable).`,
      error:`${label}: task-tool registration could not be confirmed; existing settings were not replaced.`,
    };
    notify(messages[status]);
    outcomes.push({client, status});
  }
  return outcomes;
}

export function assessConnectionPreparation(result) {
  const unresolved = {status:'error', message:'Could not check saved Slack state. Run ./bin/device-state migrate-slack to resolve the connection.'};
  try {
    // The maintenance CLI writes successful results to stdout and errors to stderr.
    const value = JSON.parse(result.status === 0 ? result.stdout : result.stderr);
    if (value?.status === 'complete' && result.status === 0) return {status:'complete'};
    if (((value?.status === 'busy' && result.status === 2) || (value?.status === 'error' && result.status === 1)) &&
        typeof value.message === 'string' && value.message.trim() && value.message.length <= 4096 &&
        !/[\u0000-\u001f\u007f]/.test(value.message)) {
      // Only this tool's typed, sanitized message is safe for the terminal.
      // Unknown output and all installation logs stay in the private log.
      return {status:value.status, message:value.message};
    }
  } catch {}
  return unresolved;
}

async function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(`Repository setup: npm run setup [-- --credentials] [--maps]\nFirst-time guide: ${SETUP_GUIDE}\nInstalls npm and uv dependencies, builds the browser extension and registers pa task tools for Codex and Claude Code in this project. On macOS it also checks that this device's runtime can read an enrolled Google Maps key and, if macOS needs approval, asks once; a missing key is reported as unconfigured.\n--credentials also validates and installs macOS Keychain support for airline and hotel sign-in.\n--maps makes the Google Maps check required: setup fails if no key is enrolled.\nAccount credential enrollment is a separate native step with explicit source/profile.`);
    return 0;
  }
  const options = setupOptions(argv);
  if (!options) {
    console.error('Unknown setup option. Use --help.'); return 2;
  }
  const {credentials, maps} = options;
  if (credentials && process.platform !== 'darwin') {
    console.error('Credential setup currently requires macOS.'); return 2;
  }
  if (maps && process.platform !== 'darwin') {
    console.error('Google Maps key setup currently requires macOS.'); return 2;
  }
  if (Number(process.versions.node.split('.')[0]) < 22) {
    console.error('Repository setup requires Node 22 or newer.'); return 2;
  }
  console.log(`First-time setup guide: ${SETUP_GUIDE}`);
  // Maps access is device-local; Keychain support exists only on macOS.
  const checkMaps = maps || process.platform === 'darwin';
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
  const run = async (label, file, args, {capture = false, privateOutput = false, allowMissing = false, timeoutMs} = {}) => {
    if (interrupted) throw new Error('Setup cancelled');
    console.log(label + '…');
    fs.writeSync(log, '\n' + label + '\n');
    return await new Promise((resolve, reject) => {
      const child = spawn(file, args, {cwd:repository, env, stdio:['ignore',capture ? 'pipe' : log,capture ? 'pipe' : log]});
      current = child;
      let timedOut = false;
      const deadline = timeoutMs === undefined ? undefined : setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      const chunks = {stdout:[], stderr:[]};
      const bytes = {stdout:0, stderr:0};
      for (const stream of ['stdout','stderr']) {
        child[stream]?.on('data', chunk => {
          if (!privateOutput) fs.writeSync(log, chunk);
          bytes[stream] += chunk.length;
          if (bytes[stream] <= 65_536) chunks[stream].push(chunk);
        });
      }
      const output = stream => bytes[stream] <= 65_536 ? Buffer.concat(chunks[stream]).toString('utf8') : undefined;
      child.once('error', error => {
        clearTimeout(deadline);
        if (allowMissing && error.code === 'ENOENT') resolve({missing:true});
        else reject(new Error(label));
      });
      child.once('close', code => {
        clearTimeout(deadline);
        current = undefined;
        clearTimeout(killTimer); killTimer = undefined;
        if (capture && !interrupted) resolve({status:timedOut ? null : code, stdout:output('stdout'), stderr:output('stderr')});
        else code === 0 && !interrupted ? resolve() : reject(new Error(label));
      });
    });
  };
  let installationComplete = false;
  try {
    // Check prerequisites before changing local environments or Keychain state.
    await run('Check uv', 'uv', ['--version']);
    if (credentials) {
      await run('Check Swift build tools', '/usr/bin/xcrun', ['--find','swiftc']);
      if (!fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) throw new Error('Google Chrome is required');
    }
    await installRepository({root:repository, node, run, credentials, readIdentity:() => {
      const file = path.join(home,'Library','Application Support','Personal Assistant','signing','signing-identity.json');
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('Invalid signing identity file');
      return JSON.parse(fs.readFileSync(file,'utf8'));
    }});
    installationComplete = true;
    const registration = await setupTaskTools({root:repository, home, run});
    const connection = assessConnectionPreparation(await run('Prepare device-local saved connections',
      path.join(repository, 'bin/device-state'), ['migrate-slack'], {capture:true}));
    let mapsResult;
    if (checkMaps) {
      try { mapsResult = await setupMaps({root:repository, run, required:maps}); }
      catch {
        mapsResult = {status:'error', message:interrupted ? 'Google Maps key setup was cancelled. Run npm run setup again when ready.' :
          'Google Maps key access could not be checked. Run npm run setup again.'};
      }
    }
    let exit = registration.some(item => !['registered','present','missing'].includes(item.status)) ? 1 : 0;
    if (connection.status === 'error') {
      console.error('Installation finished, but the Slack connection remains unresolved. ' + connection.message);
      exit = 1;
    } else {
      console.log(credentials ? 'Repository and Keychain support installation is complete. Account enrollment and login verification are separate.' : 'Repository installation is complete.');
      if (connection.status === 'busy') {
        console.log('Slack connection checking is deferred. ' + connection.message + ' Retry ./bin/device-state migrate-slack when the other operation finishes.');
      } else console.log('Saved Slack state is prepared.');
    }
    if (mapsResult?.status === 'error') {
      console.error('Google Maps key setup is unresolved. ' + mapsResult.message);
      exit = 1;
    } else if (mapsResult) console.log(mapsResult.message);
    console.log('Setup log: ' + logPath);
    return exit;
  } catch {
    const message = installationComplete ? 'Installation finished, but the Slack connection remains unresolved. Retry ./bin/device-state migrate-slack.' :
      interrupted ? 'Setup cancelled.' : 'Setup did not complete.';
    console.error(message + ' Details saved at ' + logPath);
    return 1;
  } finally {
    fs.closeSync(log); clearTimeout(killTimer);
    process.off('SIGINT',interrupt); process.off('SIGTERM',interrupt);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
