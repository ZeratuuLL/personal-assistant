import type {Page, Response} from 'playwright-core';
import type {SessionState} from './types.js';

// Observed 2026-09-13 against the live public site with an anonymous background
// profile (no sign-in attempted): loading /sign-in.mi triggers same-origin GETs to
// /mi/phoenix-gateway/session (-> {..., authenticated: boolean}) and
// /mi/phoenix-account-auth/v2/userDetails (-> {status,message,memberNumber,
// displayMarketingConstentTile,pwdPublicKey}). The site also exposes the first
// response verbatim as window.sessionData. /mi/phoenix-account-auth/v1/encryptionKey
// /credential (-> {status,message,rsaPublicKey}) confirms the password field is
// RSA-encrypted client-side by the site's own bundle before submit; this module
// never reimplements that encryption and only ever fills the visible password
// field, letting Marriott's own JS do the encrypt+submit.
export const marriottOrigin = 'https://www.marriott.com';
export const homeURL = 'https://www.marriott.com/sign-in.mi';
export const loginURL = homeURL;

function pinned(page: Page): boolean {
  try { return new URL(page.url()).origin === marriottOrigin; } catch { return false; }
}

interface SessionSignal {authenticated: boolean}
const observed = new WeakMap<Page, SessionSignal>();

// Must be installed before any navigation to homeURL/loginURL: the site issues
// the session request as part of that same page load, and a listener attached
// afterward would miss it. Retains only the one normalized boolean the site's
// own response already carries; never logs or stores the raw response body.
export function observePage(page: Page): () => void {
  const listener = async (response: Response) => {
    if (new URL(response.url()).pathname !== '/mi/phoenix-gateway/session') return;
    try {
      const body: unknown = await response.json();
      const authenticated = (body as {authenticated?: unknown} | null)?.authenticated;
      if (typeof authenticated === 'boolean') observed.set(page, {authenticated});
    } catch { /* Malformed/unexpected body: sessionState/readIdentity still revalidate live. */ }
  };
  page.on('response', listener);
  return () => { page.off('response', listener); observed.delete(page); };
}

// Reissues the exact same same-origin GET the site's own bundle already made
// (confirmed by direct observation, not guessed) to get a live answer instead of
// trusting a possibly-stale passively observed value.
async function fetchAuthenticated(page: Page): Promise<boolean | undefined> {
  if (!pinned(page)) return undefined;
  const result: unknown = await page.evaluate(`fetch('/mi/phoenix-gateway/session',{credentials:'include'})
    .then(r=>r.ok?r.json():null).then(b=>typeof b?.authenticated==='boolean'?b.authenticated:null).catch(()=>null)`).catch(() => null);
  return typeof result === 'boolean' ? result : undefined;
}

export async function sessionState(page: Page): Promise<SessionState> {
  if (!pinned(page)) return 'unknown';
  const authenticated = (await fetchAuthenticated(page)) ?? observed.get(page)?.authenticated;
  if (authenticated === true) return 'authenticated';
  if (authenticated === false) return 'signed-out';
  return 'unknown';
}

// userDetails can carry a memberNumber merely from a "remember me" cookie without
// a fully authenticated session (the sign-in form pre-fills a remembered email on
// return visits). Never treat that field as identity proof unless the session
// endpoint itself reports authenticated=true, checked both before and after.
export async function readIdentity(page: Page): Promise<string | null> {
  if (!pinned(page) || await sessionState(page) !== 'authenticated') return null;
  const memberNumber: unknown = await page.evaluate(`fetch('/mi/phoenix-account-auth/v2/userDetails',{credentials:'include'})
    .then(r=>r.ok?r.json():null).then(b=>typeof b?.memberNumber==='string'?b.memberNumber:null).catch(()=>null)`).catch(() => null);
  if (!pinned(page) || await sessionState(page) !== 'authenticated') return null;
  return typeof memberNumber === 'string' && memberNumber.length > 0 && memberNumber.length <= 64 && !/[\x00-\x1f\x7f]/.test(memberNumber)
    ? memberNumber : null;
}
