import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const scopes = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

// A Keychain error is not evidence that the user needs to consent again.
export function assessStatus(status) {
  if (status.encryption_valid === false || status.encryption_error) return 'keychain';
  if (status.auth_method && status.auth_method !== 'none' && status.auth_method !== 'oauth2') {
    return 'external';
  }
  if (!status.client_config_exists) return 'client';
  if (!status.has_refresh_token) return 'login';
  if (!Array.isArray(status.scopes) || !scopes.every(scope => status.scopes.includes(scope))) {
    return 'login';
  }
  // An expired access token is normal: gws renews it with the saved refresh token.
  return 'ready';
}

export async function ensureReady({ inspect, login }) {
  let state = assessStatus(await inspect());
  if (state === 'login') {
    await login();
    state = assessStatus(await inspect());
  }
  if (state === 'ready' || state === 'external') return;
  if (state === 'keychain') {
    throw new Error('GOOGLE_KEYCHAIN_ACCESS: Saved credentials cannot be decrypted. Run with macOS Keychain access (outside the restricted sandbox if needed). Do not delete credentials or restart consent.');
  }
  if (state === 'client') {
    throw new Error('GOOGLE_CLIENT_REQUIRED: Google setup needs a Desktop OAuth client. Guide the user through https://console.cloud.google.com/auth/clients: select or create a project, enable Gmail and Calendar APIs, complete OAuth Branding/Audience, then create a Desktop app client and download its JSON. Ask for the downloaded file path and run ./bin/google-auth setup <path>. See docs/google-workspace.md.');
  }
  throw new Error('GOOGLE_CONSENT_INCOMPLETE: Sign-in did not provide the required persistent access. Resolve the Google consent error or missing scopes before continuing; automatic sign-in will not be repeated in this run.');
}

const toolDir = dirname(fileURLToPath(import.meta.url));
const binary = join(toolDir, 'node_modules', '.bin', 'gws');

export function configurationDirectory() {
  const directory = process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR || join(homedir(), '.config', 'gws');
  if (!isAbsolute(directory)) throw new Error('GOOGLE_DEVICE_STORAGE: Use an absolute configuration directory outside Git checkouts.');
  let existing = directory;
  while (!existsSync(existing)) {
    if (lstatSync(existing, {throwIfNoEntry: false})?.isSymbolicLink())
      throw new Error('GOOGLE_DEVICE_STORAGE: Resolve the broken storage symlink before using saved credentials.');
    existing = dirname(existing);
  }
  let current = realpathSync(existing);
  const resolvedDirectory = resolve(current, relative(existing, directory));
  const home = realpathSync(homedir());
  const homeRelative = relative(home, resolvedDirectory);
  const underHome = homeRelative === '' || (!isAbsolute(homeRelative) && homeRelative !== '..' && !homeRelative.startsWith(`..${sep}`));
  while (true) {
    // A home dotfiles repository is not a project checkout. Resolved nested
    // checkouts must still be checked before reaching this boundary.
    if (underHome && current === home) break;
    if (lstatSync(join(current, '.git'), {throwIfNoEntry: false}))
      throw new Error('GOOGLE_DEVICE_STORAGE: Saved Google credentials must live outside Git checkouts. Preserve existing files and choose a device directory.');
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return directory;
}

function invoke(args, capture = false) {
  configurationDirectory();
  const result = spawnSync(binary, args, {
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return result;
}

function installIfMissing() {
  try { accessSync(binary, constants.X_OK); return; } catch {}
  console.error('Installing the repository’s pinned Google Workspace tool…');
  const result = spawnSync('npm', ['ci', '--prefix', toolDir, '--no-audit', '--no-fund'], { stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error('GOOGLE_INSTALL_FAILED: Could not install the Google tool. Check npm, network access, and filesystem permissions, then retry the original task.');
  }
}

function importClient(path) {
  const raw = readFileSync(resolve(path));
  const client = JSON.parse(raw).installed;
  if (!client?.client_id || !client?.client_secret) {
    throw new Error('Expected a Desktop app OAuth client JSON. No credentials were written.');
  }
  const configDir = configurationDirectory();
  const destination = join(configDir, 'client_secret.json');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(destination, raw, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = JSON.parse(readFileSync(destination, 'utf8')).installed;
    if (existing?.client_id !== client.client_id || existing?.client_secret !== client.client_secret) {
      throw new Error('A different OAuth client is already configured. Resolve the intended Google project before replacing it. Existing credentials were preserved.');
    }
  }
  console.error('Desktop OAuth client configured.');
}

async function ready() {
  await ensureReady({
    inspect() {
      const result = invoke(['auth', 'status'], true);
      if (result.status !== 0) throw new Error('GOOGLE_STATUS_FAILED: Cannot inspect saved authorization. Resolve the CLI error before starting sign-in.');
      return JSON.parse(result.stdout);
    },
    login() {
      console.error('Google sign-in is needed. Complete the browser consent prompt to continue this task.');
      const result = invoke(['auth', 'login', '--scopes', scopes.join(',')]);
      if (result.status !== 0) throw new Error('GOOGLE_LOGIN_FAILED: Complete or resolve the Google consent prompt, then retry the original task.');
    },
  });
}

export async function main(args) {
  configurationDirectory();
  installIfMissing();
  if (args[0] === '--ensure-setup') {
    if (args.length > 2) throw new Error('Usage: ./bin/google-auth setup [client-json-path]');
    if (args[1]) importClient(args[1]);
    await ready();
    console.error('Google authorization is ready.');
    return 0;
  }
  // Help, schema discovery, and explicit auth commands must remain accessible
  // before sign-in; everything else passes through setup before execution.
  if (args.length && !args.includes('--help') && !args.includes('-h') &&
      !args.includes('--version') && !['auth', 'schema'].includes(args[0])) {
    await ready();
  }
  const result = invoke(args);
  // Never replay a requested operation, especially an invitation, after failure.
  if (result.status !== 0) {
    console.error('Google command failed; it was not retried. For invalid_grant/revoked authorization, run ./bin/google-auth login and reconcile any uncertain write before retrying. For API-disabled, network, or permission errors, fix that error without resetting credentials.');
  }
  return result.status ?? 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
