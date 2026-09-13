import type {Page,BrowserContext} from 'playwright-core';
import {waitForSessionState} from './provider-session.js';
export const homeURL = 'https://www.ihg.com/hotels/us/en/reservation';
import type {SessionState} from './types.js';
export type {SessionState} from './types.js';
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
// Compatibility wrapper for existing IHG callers, including browser fixtures.
export async function waitForSession(context:BrowserContext,login:boolean,timeoutMs?:number,intervalMs=500,ownedPage?:Page):Promise<void> {
  return waitForSessionState(sessionState,context,login,timeoutMs,intervalMs,ownedPage);
}
