import {refuseManagedHotelBrowser} from '../../hotel-harness/src/ordinary-only.js';
import type {Page, BrowserContext, Locator} from 'playwright-core';
import {accountBrowserDirectory, accountMatches, establishAccountBinding, newAccountCandidate, readAccountBinding} from '../../flight-harness/src/account-binding.js';
import {launchBrowser, closeBrowser, withWorkingPage, requireCleanSession} from '../../hotel-harness/src/browser.js';
import {marriottOrigin, homeURL, loginURL, readIdentity} from '../../hotel-harness/src/marriott-session.js';
import {HotelError} from '../../hotel-harness/src/errors.js';
import type {Credential} from './recovery.js';
import type {RecoveryEvent, RecoveryResult} from './outcome.js';

const loginPathname = new URL(loginURL).pathname;
const visible = (locator: Locator) => locator.filter({visible: true});
const pinned = (page: Page) => { try { return new URL(page.url()).origin === marriottOrigin; } catch { return false; } };
const onLoginPage = (page: Page) => { try { return pinned(page) && new URL(page.url()).pathname === loginPathname; } catch { return false; } };
function sameOrigin(url: string, base: string): boolean {
  try { return new URL(url, base).origin === marriottOrigin; } catch { return false; }
}

// The live sign-in.mi form (observed 2026-09-13) has no stable id/name: its text
// and password inputs use per-render React ids (e.g. ":Rrad6H1:-email") and the
// password input's own name attribute is that same unstable id. Select structurally
// instead: the one visible form containing exactly one password field, with exactly
// one visible text input and one enabled "Sign In" submit button inside it. Pin the
// exact login pathname (not just origin — an unrelated same-origin page could
// coincidentally match the same shape) and revalidate the form's own action/target,
// since a foreign action or a button-level formaction/formtarget override can send
// a submit somewhere other than where it visually appears to go.
export async function marriottLoginForm(page: Page): Promise<{username: Locator; password: Locator; submit: Locator} | null> {
  if (!onLoginPage(page)) return null;
  const forms = visible(page.locator('form').filter({has: page.locator('input[type="password"]')}));
  if (await forms.count() !== 1) return null;
  const form = forms.first();
  const action = await form.getAttribute('action');
  const target = await form.getAttribute('target');
  // A missing action attribute defaults to the current page (same origin); an
  // explicit foreign action must be rejected.
  if (!sameOrigin(action || page.url(), page.url())) return null;
  if (target && target !== '_self') return null;
  const username = visible(form.locator('input[type="text"]'));
  const password = visible(form.locator('input[type="password"]'));
  const submit = visible(form.getByRole('button', {name: /^sign in$/i})).and(form.locator('button[type="submit"]'));
  if (await username.count() !== 1 || await password.count() !== 1 || await submit.count() !== 1) return null;
  if (!await submit.isEnabled()) return null;
  // The observed real button carries neither attribute at all; require absence
  // rather than trying to validate an override this login has never shown.
  if (await submit.getAttribute('formaction') !== null || await submit.getAttribute('formtarget') !== null) return null;
  return {username, password, submit};
}
async function challenge(page: Page): Promise<boolean> {
  return await visible(page.locator('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]')).count() > 0 ||
    await visible(page.getByText(/verify your identity|verification required|enter (?:the )?(?:verification|security) code/i)).count() > 0;
}
async function rejected(page: Page): Promise<boolean> {
  return await visible(page.getByText(/incorrect (?:email|member number|password)|invalid (?:email|member number|password)|password (?:is )?incorrect|we (?:don.t|do not) recognize (?:that|this)/i)).count() > 0;
}
function accessDenied(error: unknown): boolean {
  return error instanceof HotelError && error.code === 'ACCESS_DENIED';
}
export async function recoverMarriottOnPage(page: Page, credential: Credential, emit: (event: RecoveryEvent) => void, timeoutMs = 35000): Promise<RecoveryResult> {
  let submitted = false;
  try {
    if (!onLoginPage(page)) return 'unknown-page';
    // A reused, fully authenticated bound account needs no password action.
    if (await readIdentity(page)) { emit('session-authenticated'); return 'authenticated'; }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (page.isClosed() || !pinned(page)) return 'unknown-page';
      if (await challenge(page)) { emit('verification-ready'); return 'verification-required'; }
      if (await rejected(page)) { emit('credential-rejected'); return 'credential-rejected'; }
      if (submitted && await readIdentity(page)) { emit('session-authenticated'); return 'authenticated'; }
      if (!submitted) {
        const form = await marriottLoginForm(page);
        if (form) {
          emit('form-password-recognized');
          await form.username.fill(credential.username);
          if (!await marriottLoginForm(page)) return 'unknown-page';
          await form.password.fill(credential.password);
          if (!await marriottLoginForm(page) || await challenge(page)) return 'verification-required';
          submitted = true; emit('password-form-action');
          // Marriott's own bundle fetches an RSA key and encrypts the password
          // client-side on submit; this only triggers that flow, never replicates it.
          await form.submit.click({timeout: 10000}); emit('password-submitted');
        }
      }
      // Bounded, moderate cadence: each tick after submission costs a live
      // network probe (see marriott-session.ts), so this must not spin as fast
      // as a pure-DOM poll would.
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    emit(submitted?'hotel-login-unconfirmed':'hotel-form-unrecognized');
    return 'unknown-page';
  } catch (error) {
    if (accessDenied(error)) { emit('hotel-access-denied'); return 'network-error'; }
    emit(submitted?'hotel-login-unconfirmed':'hotel-form-unrecognized'); return 'unknown-page';
  }
}
export async function recoverMarriottAccount(directory: string, profile: string, credential: Credential, runtime: {cancelled: () => boolean; onContext: (c: BrowserContext | undefined) => void; onEvent: (e: RecoveryEvent) => void}): Promise<RecoveryResult> {
  refuseManagedHotelBrowser('managed-recovery-disabled');
  const expected = readAccountBinding(directory, 'marriott', profile);
  const subdir = expected?.browserSubdir ?? newAccountCandidate(directory);
  const browser = accountBrowserDirectory(directory, subdir);
  let context: BrowserContext | undefined, identity: string | null = null, closed = false, submitted = false;
  let result: RecoveryResult = 'failed';
  const emit = (event: RecoveryEvent) => { if (event === 'password-submitted') submitted = true; runtime.onEvent(event); };
  try {
    requireCleanSession(browser);
    context = await launchBrowser(browser, false, true); runtime.onContext(context); context.setDefaultTimeout(5000);
    result = await withWorkingPage(context, async page => {
      if (runtime.cancelled()) return 'failed';
      try {
        const response = await page.goto(homeURL, {waitUntil: 'domcontentloaded', timeout: 30000});
        if (response?.status() !== 200) {if([403,429].includes(response?.status()??0))emit('hotel-access-denied');return 'network-error';}
        emit('login-page-loaded');
        if (expected) { const before = await readIdentity(page); if (before && !accountMatches(expected, before)) { emit('account-mismatch'); return 'failed'; } }
        const outcome = await recoverMarriottOnPage(page, credential, emit);
        if (outcome === 'authenticated') identity = await readIdentity(page);
        return outcome;
      } catch (error) {
        if (accessDenied(error)) { emit('hotel-access-denied'); return 'network-error'; }
        throw error;
      }
    });
  } catch { result = 'failed'; }
  finally {
    try { if (context) { await closeBrowser(context); closed = true; } } catch { result = 'failed'; }
    runtime.onContext(undefined);
  }
  if (runtime.cancelled() || !closed) return 'failed';
  if (result !== 'authenticated' || !identity) return result === 'authenticated' ? 'unknown-page' : result;
  if (expected && !accountMatches(expected, identity)) { emit('account-mismatch'); return 'failed'; }
  if (!expected) {
    if (!submitted) return 'unknown-page';
    establishAccountBinding(directory, 'marriott', profile, subdir, identity, {passwordSubmitted: submitted, browserClosed: closed}); emit('account-bound');
  }
  emit('account-verified'); return 'authenticated';
}
