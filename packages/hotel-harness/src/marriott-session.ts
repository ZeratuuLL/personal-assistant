import type {Page} from 'playwright-core';
import type {SessionState} from './types.js';
import {HotelError} from './errors.js';

// Observed 2026-09-13 against the live public site with an anonymous background
// profile (no sign-in attempted): loading /sign-in.mi triggers same-origin GETs to
// /mi/phoenix-gateway/session (-> {..., authenticated: boolean}) and
// /mi/phoenix-account-auth/v2/userDetails (-> {status,message,memberNumber,
// displayMarketingConstentTile,pwdPublicKey}). /mi/phoenix-account-auth/v1/encryptionKey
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

export async function checkMarriottAccess(page: Page): Promise<void> {
  if (!pinned(page)) throw new HotelError('SITE_CHANGED');
  if (await page.getByText(/^Access Denied$/i).filter({visible:true}).count()) throw new HotelError('ACCESS_DENIED');
}

const PROBE_TIMEOUT_MS = 8000;
// Defense in depth on top of the in-page AbortController: if the page/context is
// itself wedged, page.evaluate can hang past its own signal. Never let either
// probe block the caller's outer recovery deadline indefinitely.
const EVALUATE_DEADLINE_MS = 10000;

async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(timer); }
}

interface Probe {blocked: boolean; authenticated?: boolean; memberNumber?: string}
type ProbePath = '/mi/phoenix-gateway/session' | '/mi/phoenix-account-auth/v2/userDetails';

// Only derived, typed fields ever cross back from the page into Node — the raw
// response body (even an anonymous one) is never returned, logged, or stored.
// An explicit 403/429, or a 200 whose body is not the expected JSON and instead
// reads like Marriott's own "Access Denied" edge document, is reported as
// blocked so the caller can raise a typed ACCESS_DENIED instead of silently
// reporting signed-out/unknown for what is actually a site-side block.
async function probe(page: Page, pathname: ProbePath): Promise<Probe> {
  if (!pinned(page)) return {blocked: false};
  const script = `(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ${PROBE_TIMEOUT_MS});
    try {
      const res = await fetch(${JSON.stringify(pathname)}, {credentials: 'include', signal: controller.signal});
      if (new URL(res.url).origin !== 'https://www.marriott.com') return {status:0};
      const contentType = res.headers.get('content-type') || '';
      let authenticated = null, memberNumber = null, looksDenied = false;
      if (contentType.includes('json')) {
        try {
          const body = await res.json();
          if (typeof body?.authenticated === 'boolean') authenticated = body.authenticated;
          if (typeof body?.memberNumber === 'string') memberNumber = body.memberNumber;
        } catch {}
      } else {
        looksDenied = /access denied/i.test(await res.text());
      }
      return {status: res.status, authenticated, memberNumber, looksDenied};
    } catch {
      return {status: 0, authenticated: null, memberNumber: null, looksDenied: false};
    } finally { clearTimeout(timer); }
  })()`;
  const result = await withDeadline(page.evaluate(script).catch(() => null), EVALUATE_DEADLINE_MS);
  if (!pinned(page) || !result || typeof result !== 'object') return {blocked: false};
  const r = result as {status?: unknown; authenticated?: unknown; memberNumber?: unknown; looksDenied?: unknown};
  const status = typeof r.status === 'number' ? r.status : 0;
  return {
    blocked: status === 403 || status === 429 || (status === 200 && r.looksDenied === true),
    authenticated: status === 200 && typeof r.authenticated === 'boolean' ? r.authenticated : undefined,
    memberNumber: status === 200 && typeof r.memberNumber === 'string' ? r.memberNumber : undefined,
  };
}

// Always a live, single-shot answer: a failed, blocked, or malformed probe must
// never fall back to an earlier value, however recent. There is deliberately no
// passive cross-navigation cache here — every call re-proves the current state.
export async function sessionState(page: Page): Promise<SessionState> {
  if (!pinned(page)) return 'unknown';
  await checkMarriottAccess(page);
  const result = await probe(page, '/mi/phoenix-gateway/session');
  await checkMarriottAccess(page);
  if (result.blocked) throw new HotelError('ACCESS_DENIED');
  if (result.authenticated === true) return 'authenticated';
  if (result.authenticated === false) return 'signed-out';
  return 'unknown';
}

// userDetails can carry a memberNumber merely from a "remember me" cookie without
// a fully authenticated session (the sign-in form pre-fills a remembered email on
// return visits). Never treat that field as identity proof unless the session
// endpoint itself reports authenticated=true, re-checked both before and after
// the userDetails call.
export async function readIdentity(page: Page): Promise<string | null> {
  if (!pinned(page) || await sessionState(page) !== 'authenticated') return null;
  const result = await probe(page, '/mi/phoenix-account-auth/v2/userDetails');
  if (result.blocked) throw new HotelError('ACCESS_DENIED');
  if (!pinned(page) || await sessionState(page) !== 'authenticated') return null;
  const memberNumber = result.memberNumber;
  // The actual authenticated member-number format has never been observed (only
  // an anonymous empty value has). Bound length and exclude control characters;
  // do not guess a stricter shape (e.g. digits-only) that has no evidence.
  return typeof memberNumber === 'string' && memberNumber.length > 0 && memberNumber.length <= 64 && !/[\x00-\x1f\x7f]/.test(memberNumber)
    ? memberNumber : null;
}
