import {extensionSession} from './extension-session.js';
import type { Page } from 'playwright-core';
import { diagnosticStep } from '../diagnostics.js';
import { airlineSessionState, type AirlineSessionState } from './airline-session.js';

const origin = 'https://www.united.com';
const loginUrl = origin + '/en/us/';
const checkUrl = origin + '/en/us/book-flight/united';
const evidence = {source: 'united' as const, origin, loginUrl, checkUrl};

export async function inspectUnitedSession(page: Page): Promise<AirlineSessionState> {
  if (new URL(page.url()).origin !== origin) return 'unknown';
  const direct = await airlineSessionState(page, evidence);
  if (direct !== 'unknown') return direct;
  // The greeting is only a menu trigger. Require explicit Sign out evidence.
  // Never read or return the account name used in the greeting.
  const menu = page.getByRole('button', {name: /^(hi|hello|welcome)\b/i})
    .filter({visible: true}).first();
  if (await menu.isVisible()) {
    if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
    // Let an asynchronously rendered menu expose its evidence before another poll.
    // Never toggle an already-open dropdown just because its contents are loading.
    await page.getByRole('link', {name: /^(?:sign|log)\s*out$/i})
      .or(page.getByRole('button', {name: /^(?:sign|log)\s*out$/i}))
      .filter({visible: true}).first().waitFor({timeout: 2000}).catch(() => {});
    return airlineSessionState(page, evidence);
  }
  return 'unknown';
}


const reportedLoginErrors = new WeakMap<Page, string>();
// Record a form failure without reading input values. Manual users may correct it.
// Scope to United's actual CIAM container, not unrelated page alerts or banners.
export async function inspectUnitedLogin(page: Page): Promise<AirlineSessionState> {
  if (new URL(page.url()).origin !== origin) return 'unknown';
  const container = page.locator('[class*="app-components-Ciam-styles__innerContainer"]')
    .filter({visible: true}).first();
  if (await container.isVisible()) {
    const error = container.getByText(/^(?:Sorry, )?something went wrong(?:\. Please try again\.)?\.?$/i)
      .filter({visible: true}).first();
    if (await error.isVisible()) {
      const password = await container.locator('input[type="password"]').filter({visible: true}).first().isVisible();
      const identifier = await container.locator('#MPIDEmailField').isVisible();
      const stage = password ? 'login-password-error' : identifier ? 'login-identifier-error' : 'login-form-error';
      if (reportedLoginErrors.get(page) !== stage) diagnosticStep(stage);
      reportedLoginErrors.set(page, stage);
      return 'login-error';
    }
  }
  reportedLoginErrors.delete(page);
  return inspectUnitedSession(page);
}

export const unitedSession = extensionSession('united');
