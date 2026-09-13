import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page, type BrowserContext } from 'playwright-core';
import {launchBackgroundBrowser,backgroundPage,closeBrowser as shutdownBrowser} from './background-browser.js';
import {hasCleanSession,forgetCleanSession,recordCleanSession} from './quiet-session.js';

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
  BACKGROUND_BROWSER_ERROR: 'The background Chrome operation failed. No visible fallback was opened; inspect the private diagnostic for the failed step.',
  BACKGROUND_SETUP_REQUIRED: 'This profile has no verified empty saved-window session. Run visible auth login to prepare it; clearing existing saved tabs requires explicit --clear-saved-tabs. No background browser was started.',
  BACKGROUND_SESSION_DIRTY: 'The previous operation did not leave this browser session ready for background reuse. Browser-session cleanup is needed; this does not establish that IHG authentication expired. Saved login data was preserved.',
  SAVED_TABS_PRESENT: 'Sign-in was verified, but other saved tabs remain in the dedicated profile. Background search needs them closed. Run auth login --clear-saved-tabs only after approving removal of those saved tabs; browser login data is preserved.',
} as const;
export class HotelError extends Error {
  constructor(readonly code: keyof typeof explanations,readonly step?:string) { super(explanations[code]); }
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

const browserDirectories=new WeakMap<BrowserContext,string>();
const browserClosures=new WeakMap<BrowserContext,Promise<void>>();
const startupPages=new WeakMap<BrowserContext,Page>();

export function requireCleanSession(directory:string,previouslyReady=false):void {
  if(!hasCleanSession(directory))throw new HotelError(previouslyReady?'BACKGROUND_SESSION_DIRTY':'BACKGROUND_SETUP_REQUIRED');
}

export async function launchBrowser(directory: string, headless: boolean, background=false): Promise<BrowserContext> {
  for(const component of [directory,path.join(directory,'Default')]){
    const stat=fs.lstatSync(component,{throwIfNoEntry:false});
    if(stat && (!stat.isDirectory() || stat.isSymbolicLink()))throw new HotelError('PROFILE_MISMATCH');
  }
  // A verified empty or entirely fresh profile has no tabs to restore. Its sole
  // startup page belongs to this launch even before Chrome gives it a URL.
  const cleanBeforeLaunch=hasCleanSession(directory) || !fs.existsSync(path.join(directory,'Default'));
  forgetCleanSession(directory);
  const options = browserOptions(headless);
  const context=background ? await launchBackgroundBrowser(directory) : await chromium.launchPersistentContext(directory, {
    ...options,
    // Restore the existing session without Playwright appending another blank tab.
    ignoreDefaultArgs: [...options.ignoreDefaultArgs, 'about:blank'],
  });
  browserDirectories.set(context,directory);
  if(!background && cleanBeforeLaunch && context.pages().length===1)startupPages.set(context,context.pages()[0]!);
  return context;
}

export async function closeBrowser(context:BrowserContext):Promise<void> {
  let closing=browserClosures.get(context);
  if(!closing){
    closing=(async()=>{
      const directory=browserDirectories.get(context);
      const startup=startupPages.get(context);
      if(startup && !startup.isClosed())await startup.close().catch(()=>undefined);
      const empty=context.browser()?.isConnected() && context.pages().length===0;
      await shutdownBrowser(context);
      if(directory && empty)recordCleanSession(directory);
    })();
    browserClosures.set(context,closing);
  }
  await closing;
}

export async function workingPage(context: BrowserContext): Promise<Page> {
  return await backgroundPage(context) ?? context.newPage();
}

export async function withWorkingPage<T>(context: BrowserContext, work: (page: Page) => Promise<T>): Promise<T> {
  const page = await workingPage(context);
  const closeOwned=ownPage(page);
  try { return await work(page); }
  finally {await closeOwned();}
}

function ownPage(page:Page):()=>Promise<void> {
  const owned=new Set<Page>();
  const track=(created:Page)=>{owned.add(created);created.on('popup',track);};
  track(page);
  return async()=>{
    for (const created of [...owned].reverse()) {
      created.off('popup',track);
      await created.close().catch(()=>undefined);
    }
  };
}

export async function connect(source: string, profile: string, login: boolean,
  store = new Sessions(), headed = false, background = false, clearSavedTabs = false): Promise<void> {
  if(clearSavedTabs && !login)throw new HotelError('INVALID_INPUT');
  await store.locked(source, profile, async directory => {
    if(background && !login)requireCleanSession(path.join(directory,'browser'));
    const context = await launchBrowser(path.join(directory, 'browser'), !(login || headed),!login && background);
    let closeOwned:(()=>Promise<void>) | undefined;
    let interrupted = false;
    const interrupt = () => { interrupted = true; void closeBrowser(context).catch(()=>{process.exitCode=1;}); };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      const startup=context.pages();
      // A lone startup blank belongs to this dedicated browser invocation. Reuse
      // it for manual login so setup does not leave another blank tab to restore.
      const blank=login ? startupPages.get(context) ?? (startup.length===1 && ['about:blank','chrome://newtab/','chrome://new-tab-page/'].includes(startup[0]!.url()) ? startup[0] : undefined) : undefined;
      const page = blank ?? await workingPage(context);
      closeOwned=ownPage(page);
      if(clearSavedTabs){
        // Explicit setup action only. Keep our login tab open while closing the
        // old session, so Chrome cannot trigger another zero-window restore.
        // Restoration can add tabs asynchronously after launch returns. Drain
        // that startup activity before navigating our tab to the login page.
        let stableSince=Date.now();const deadline=Date.now()+10000;
        while(Date.now()-stableSince<500){
          const old=context.pages().filter(candidate=>candidate!==page);
          if(old.length){for(const candidate of old)await candidate.close();stableSince=Date.now();}
          if(Date.now()>deadline)throw new HotelError('BROWSER_ERROR');
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        console.error(`Cleared saved tabs in the dedicated IHG ${profile} profile; browser login data was preserved.`);
      }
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
      await closeOwned?.();
      await closeBrowser(context);
    }
    if(login && !hasCleanSession(path.join(directory,'browser')))throw new HotelError('SAVED_TABS_PRESENT');
  });
}
