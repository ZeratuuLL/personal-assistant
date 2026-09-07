import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page, type BrowserContext } from 'playwright-core';

function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (path.dirname(dir) !== dir) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === 'personal-assistant') return dir;
    dir = path.dirname(dir);
  }
  throw Error('Repository root not found');
}
export const dataRoot = path.join(findRoot(), '.data', 'hotels');
export const homeURL = 'https://www.ihg.com/hotels/us/en/reservation';
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export function browserOptions(headless: boolean) {
  return {
    executablePath: chrome, headless, chromiumSandbox: true,
    // A persistent directory alone does not retain session cookies after a clean
    // Chrome exit. Use Chrome's normal session restore rather than exporting auth.
    args: ['--restore-last-session'],
    ignoreDefaultArgs: ['--password-store=basic', '--use-mock-keychain'],
  };
}
const explanations = {
  DESTINATION_AMBIGUOUS: 'Use the exact IHG destination suggestion, including city, state and country. No alternative destination was selected.',
  INVALID_SEARCH: 'Use valid check-in and later checkout dates within the available calendar.',
  SITE_CHANGED: 'IHG search controls or results did not match the expected state. No results are claimed.',
  INVALID_INPUT: 'Specify --source ihg and a profile of 1–32 lowercase letters, digits, underscores, or hyphens.',
  PROFILE_MISMATCH: 'The saved profile binding does not match the requested source and identity.',
  PROFILE_BUSY: 'This profile is already in use. Wait for the other operation to finish.',
  ACCESS_DENIED: 'IHG denied browser access. This does not establish whether login expired. Stop automated retries and check access manually.',
  NETWORK_ERROR: 'The IHG page could not be reached.',
  SIGNED_OUT: 'The browser is signed out. Run hotel auth login for this source and profile.',
  SESSION_UNKNOWN: 'Could not verify sign-in from visible controls. No authenticated session is claimed.',
  LOGIN_TIMEOUT: 'Login was not verified within the requested timeout. Browser state was preserved.',
  BROWSER_CLOSED: 'The login browser closed before sign-in could be verified. Saved browser state was preserved; run auth check --headed to inspect the same profile.',
  BROWSER_ERROR: 'The browser operation failed. Check that Google Chrome is installed and the profile is not open elsewhere.',
} as const;
export class HotelError extends Error {
  constructor(readonly code: keyof typeof explanations) { super(explanations[code]); }
}
export function validate(source: string | undefined, profile: string | undefined): asserts profile is string {
  if (source !== 'ihg' || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile)) throw new HotelError('INVALID_INPUT');
}
export class Sessions {
  constructor(readonly root = dataRoot) {}
  directory(source: string, profile: string): string {
    validate(source, profile);
    return path.join(this.root, source, profile);
  }
  private safe(directory: string): void {
    for (let current = directory;; current = path.dirname(current)) {
      const stat = fs.lstatSync(current, {throwIfNoEntry: false});
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new HotelError('PROFILE_MISMATCH');
      if (current === this.root) break;
    }
  }
  ensure(source: string, profile: string): string {
    const directory = this.directory(source, profile);
    this.safe(directory);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const item of [this.root, path.dirname(directory), directory]) fs.chmodSync(item, 0o700);
    const binding = path.join(directory, 'profile.json');
    if (fs.existsSync(binding)) {
      try {
        if (fs.lstatSync(binding).isSymbolicLink()) throw Error();
        const value = JSON.parse(fs.readFileSync(binding, 'utf8'));
        if (value.source !== source || value.profile !== profile || value.version !== 1) throw Error();
      } catch { throw new HotelError('PROFILE_MISMATCH'); }
    } else fs.writeFileSync(binding, JSON.stringify({version: 1, source, profile}), {flag: 'wx', mode: 0o600});
    return directory;
  }
  list(source: string): string[] {
    if (source !== 'ihg') throw new HotelError('INVALID_INPUT');
    const directory = path.join(this.root, source);
    this.safe(directory);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, {withFileTypes: true})
      .filter(entry => entry.isDirectory() && /^[a-z0-9_-]{1,32}$/.test(entry.name)).map(entry => entry.name).sort();
  }
  async locked<T>(source: string, profile: string, work: (directory: string) => Promise<T>): Promise<T> {
    const directory = this.ensure(source, profile);
    const lock = path.join(directory, '.lock');
    try { fs.mkdirSync(lock, {mode: 0o700}); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HotelError('PROFILE_BUSY');
      throw error;
    }
    try { return await work(directory); }
    finally { fs.rmdirSync(lock); }
  }
}
export type SessionState = 'authenticated' | 'signed-out' | 'unknown';
export async function sessionState(page: Page): Promise<SessionState> {
  if (!['www.ihg.com', 'ihg.com'].includes(new URL(page.url()).hostname)) return 'unknown';
  const visible = async (locator: ReturnType<Page['locator']>) => locator.filter({visible: true}).count();
  const signIn = page.getByRole('link', {name: /^sign in(?: \/ join for free)?$/i})
    .or(page.getByRole('button', {name: /^sign in(?: \/ join for free)?$/i}));
  const signOut = page.getByRole('link', {name: /^sign out$|^log out$/i})
    .or(page.getByRole('button', {name: /^sign out$|^log out$/i}));
  // IHG can expose sign-out as text inside a custom account menu control.
  const signOutText = page.getByText(/^sign out$|^log out$/i);
  if (await visible(signOut) || await visible(signOutText)) return 'authenticated';
  if (await visible(signIn) || await visible(page.locator('input[type="password"]'))) return 'signed-out';
  return 'unknown';
}
export async function waitForSession(context: BrowserContext, login: boolean,
  timeoutMs = login ? Infinity : 15000, intervalMs = 500, ownedPage?: Page): Promise<void> {
  let closed = false;
  const onClose = () => { closed = true; };
  context.on('close', onClose);
  let previous: SessionState = 'unknown';
  let stable = 0;
  let state: SessionState = 'unknown';
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (closed || !context.pages().length) throw new HotelError('BROWSER_CLOSED');
      const states: SessionState[] = [];
      // Login may redirect or open a new tab. Inspect live pages, not a stale handle.
      for (const page of context.pages()) {
        if (page.isClosed()) continue;
        if (ownedPage && page !== ownedPage && await page.opener() !== ownedPage) continue;
        try { states.push(await sessionState(page)); }
        catch (error) {
          if (page.isClosed() || /execution context was destroyed|cannot find context|target.*closed/i.test(String(error))) continue;
          throw error;
        }
      }
      if (ownedPage?.isClosed() && !states.length) throw new HotelError('BROWSER_CLOSED');
      state = states.includes('authenticated') ? 'authenticated' : states.includes('signed-out') ? 'signed-out' : 'unknown';
      stable = state === previous ? stable + 1 : 1;
      previous = state;
      if (state === 'authenticated' && stable >= 3) return;
      // Give hydration and redirects the full observation window before declaring signed-out.
      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    if (closed) throw new HotelError('BROWSER_CLOSED');
    throw new HotelError(login ? 'LOGIN_TIMEOUT' : state === 'signed-out' && stable >= 3 ? 'SIGNED_OUT' : 'SESSION_UNKNOWN');
  } finally { context.off('close', onClose); }
}

export async function launchBrowser(directory: string, headless: boolean): Promise<BrowserContext> {
  const options = browserOptions(headless);
  return chromium.launchPersistentContext(directory, {
    ...options,
    // Restore the existing session without Playwright appending another blank tab.
    ignoreDefaultArgs: [...options.ignoreDefaultArgs, 'about:blank'],
  });
}

export async function workingPage(context: BrowserContext): Promise<Page> {
  return context.newPage();
}

export async function withWorkingPage<T>(context: BrowserContext, work: (page: Page) => Promise<T>): Promise<T> {
  const page = await workingPage(context);
  try { return await work(page); }
  finally { await page.close().catch(() => undefined); }
}

export async function connect(source: string, profile: string, login: boolean,
  store = new Sessions(), headed = false): Promise<void> {
  await store.locked(source, profile, async directory => {
    const context = await launchBrowser(path.join(directory, 'browser'), !(login || headed));
    let ownedPage: Page | undefined;
    let interrupted = false;
    const interrupt = () => { interrupted = true; void context.close(); };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      const page = await workingPage(context);
      ownedPage = page;
      if (login || headed) {
        await page.bringToFront();
        console.error(`Opening IHG in the dedicated ${profile} browser…`);
      }
      const response = await page.goto(homeURL, {waitUntil: 'domcontentloaded', timeout: 45000})
        .catch(() => {throw new HotelError(interrupted || page.isClosed() ? 'BROWSER_CLOSED' : 'NETWORK_ERROR');});
      if (login || headed) console.error(`IHG navigation completed: HTTP ${response?.status() ?? 'unknown'}. Checking visible account controls…`);
      if (response?.status() === 403 || response?.status() === 429) throw new HotelError('ACCESS_DENIED');
      if (response && response.status() >= 500) throw new HotelError('NETWORK_ERROR');
      if (login) console.error('Complete sign-in when ready; there is no login time limit. Leave the window open until verification finishes, or close the login tab to cancel.');
      await waitForSession(context, login, undefined, 500, page);
    } finally {
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
      // Close only our tab before shutting down the browser process we launched.
      // Other restored tabs remain part of the saved Chrome session.
      await ownedPage?.close().catch(() => undefined);
      await context.close();
    }
  });
}
