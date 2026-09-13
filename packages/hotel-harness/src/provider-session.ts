import type {Page,BrowserContext} from 'playwright-core';
import type {SessionState} from './types.js';
import {HotelError} from './errors.js';

export async function waitForSessionState(inspect:(page:Page)=>Promise<SessionState>,context: BrowserContext, login: boolean,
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
        try { states.push(await inspect(page)); }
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


export async function withObservedHotelPage<T>(provider:{observePage?(page:Page):()=>void},page:Page,work:()=>Promise<T>):Promise<T> {
  const stop=provider.observePage?.(page);
  try{return await work();}finally{stop?.();}
}
