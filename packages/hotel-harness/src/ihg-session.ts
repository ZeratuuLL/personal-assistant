import type {Page,BrowserContext} from 'playwright-core';
import {HotelError} from './errors.js';
export const homeURL = 'https://www.ihg.com/hotels/us/en/reservation';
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

