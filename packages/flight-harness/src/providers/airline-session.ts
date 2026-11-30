import {hasBlockedPageData} from '../network-diagnostics.js';
import {airlineSessionState, type AirlineSessionState} from './session-evidence.js';
export {airlineSessionState, type AirlineSessionState} from './session-evidence.js';
import type {RecoveryEvent} from '../../../credential-worker/src/outcome.js';
import fs from 'node:fs';
import path from 'node:path';
import { profiles, type ProfileStore } from '../profile.js';
import type { Page } from 'playwright-core';
import { navigate, withBrowser, type BrowserEngine } from '../browser.js';
import { diagnosticStep } from '../diagnostics.js';
import { FlightError, SignedOutError, humanLoginWindowMs } from '../errors.js';
import type { SourceName } from '../sources.js';

export interface AirlineSession {
  source: SourceName;
  engine?: BrowserEngine;
  headlessCheck?: boolean;
  inspect?: (page: Page) => Promise<AirlineSessionState>;
  inspectLogin?: (page: Page) => Promise<AirlineSessionState>;
  recover?: (profile:string, options:LoginOptions) => Promise<'authenticated'|'verification-required'>;
  prepareLogin?: (page: Page) => Promise<void>;
  origin: string;
  loginUrl: string;
  checkUrl: string;
}
export interface SessionWaitOptions {
  manual?: boolean;
  login?: boolean;
  timeoutMs?: number;
  intervalMs?: number;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}
export async function waitForAuthentication(page: Page,
  inspect: (page: Page) => Promise<AirlineSessionState>, options: SessionWaitOptions = {}): Promise<void> {
  const now = options.now ?? Date.now;
  const pause = options.pause ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const interval = options.intervalMs ?? 500;
  // A manual wait is one human-login window. It starts with the prompt the caller
  // has just shown, and no page change, form error or repeated poll extends it.
  const deadline = now() + (options.timeoutMs ?? (options.manual ? humanLoginWindowMs : 10_000));
  let previous: AirlineSessionState = 'unknown';
  let stable = 0;
  let state: AirlineSessionState = 'unknown';
  diagnosticStep('session-check');
  const read = async (): Promise<AirlineSessionState[]> => {
    const states: AirlineSessionState[] = [];
    // A restored signed-in tab must not falsely confirm this login flow.
    for (const candidate of page.context().pages()) {
      if (candidate.isClosed() || (candidate !== page && await candidate.opener() !== page)) continue;
      try { states.push(await inspect(candidate)); }
      catch (error) {
        if (candidate.isClosed() || /execution context was destroyed|cannot find context|target.*closed/i.test(String(error))) continue;
        throw error;
      }
    }
    return states;
  };
  for (;;) {
    if (!options.manual && now() >= deadline) break;
    if (page.isClosed()) throw new FlightError('BROWSER_CLOSED');
    let states: AirlineSessionState[];
    if (options.manual && !options.pause) {
      // The window is absolute. A reading still in flight when it ends is
      // abandoned there; the caller closes the page it was reading.
      const reading = read();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ended = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), Math.max(deadline - now(), 0)); });
      let finished: AirlineSessionState[] | undefined;
      try { finished = await Promise.race([reading, ended]); }
      finally { clearTimeout(timer); }
      if (!finished) { reading.catch(() => {}); break; }
      states = finished;
    } else states = await read();
    // A reading that finishes after the window has ended does not count,
    // whatever it shows, so slow readings can never extend the window.
    if (options.manual && now() > deadline) break;
    state = states.includes('challenge') ? 'challenge' :
      states.includes('login-error') ? 'login-error' :
      states.includes('authenticated') ? 'authenticated' :
      states.includes('signed-out') ? 'signed-out' : 'unknown';
    stable = state === previous ? stable + 1 : 1;
    previous = state;
    if (state === 'authenticated' && stable >= 3) {
      diagnosticStep('session-authenticated');
      return;
    }
    if (state === 'login-error' && stable === 3) {
      diagnosticStep('session-login-error');
      // A human may correct a typo. Automated recovery must stop after its failure.
      if (!options.manual) throw new FlightError('LOGIN_FLOW_FAILED');
    }
    if (!options.manual && state === 'challenge') {
      diagnosticStep('session-challenge');
      throw new FlightError('ACCESS_CHALLENGE');
    }
    // Manual MFA and sign-in last the whole window; closing this tab cancels. The
    // last reading is taken at the end of the window, where a sign-in that has
    // been visible long enough is confirmed above; nothing is read after it.
    if (options.manual && now() >= deadline) break;
    // During checks, even a signed-out control gets the full hydration interval.
    await pause(options.manual ? Math.min(interval, deadline - now()) : interval);
  }
  if (page.isClosed()) throw new FlightError('BROWSER_CLOSED');
  diagnosticStep(`session-${state}`);
  if (options.manual) throw new FlightError('LOGIN_TIMEOUT');
  if (state === 'signed-out' && stable >= 3) throw new SignedOutError();
  if(state==='unknown' && hasBlockedPageData(page)) throw new FlightError('PAGE_DATA_UNAVAILABLE');
  throw new FlightError('SITE_CHANGED');
}
export async function verifyAirlineSession(page: Page, config: AirlineSession,
  options: SessionWaitOptions = {}): Promise<void> {
  const inspect = ((options.manual || options.login) ? config.inspectLogin : undefined) ?? config.inspect ?? (page => airlineSessionState(page, config));
  await waitForAuthentication(page, inspect, options);
}
export interface LoginOptions { interactive?: boolean; allowEnrollment?: boolean; onRecoveryEvidence?: (events:RecoveryEvent[]) => void; onManualLoginReady?: () => void; onCredentialEnrollmentReady?: () => void; onVerificationReady?: () => void }
export function airlineSession(config: AirlineSession, store: ProfileStore = profiles, browser:typeof withBrowser = withBrowser) {
  const checkAuthentication = (profile: string) => browser(config.source, profile, config.headlessCheck ?? true, async page => {
    await navigate(page, config.checkUrl);
    await verifyAirlineSession(page, config);
  }, store, config.engine);
  const openLogin = async (page: Page) => {
    await navigate(page, config.loginUrl);
    await config.prepareLogin?.(page);
  };
  const verifyOrSignedOut = async (page: Page, login = false): Promise<boolean> => {
    try { await verifyAirlineSession(page, config, {login}); return true; }
    catch (error) { if (error instanceof SignedOutError) return false; throw error; }
  };
  return {
    checkAuthentication,
    login: async (profile: string, options: LoginOptions = {}) => {
      // Give a remembered-device token a chance to renew on the login page.
      // Reuse this browser and profile lock; no password or human prompt yet.
      if (!options.interactive) {
        const reused = await browser(config.source, profile, config.headlessCheck ?? true, async page => {
          await navigate(page, config.checkUrl);
          if (await verifyOrSignedOut(page)) return 'existing';
          diagnosticStep('session-renewal');
          await openLogin(page);
          return await verifyOrSignedOut(page, true) ? 'renewed' : 'signed-out';
        }, store, config.engine);
        if (reused !== 'signed-out') {
          if (reused === 'renewed') {
            diagnosticStep('session-reopen');
            await checkAuthentication(profile);
          }
          diagnosticStep('saved-session-reused');
          return;
        }
        if (config.recover) {
          const recovered = await config.recover(profile, options);
          if (recovered === 'authenticated') {
            diagnosticStep('session-reopen');
            await checkAuthentication(profile);
            return;
          }
          throw new FlightError('VERIFICATION_REQUIRED');
        }
        throw new FlightError('BACKGROUND_LOGIN_UNAVAILABLE');
      }
      // Explicit manual mode skips password recovery, including after pending MFA.
      await browser(config.source, profile, false, async page => {
        fs.rmSync(path.join(store.require(config.source, profile), '.flight-cache'), {recursive: true, force: true});
        await openLogin(page);
        let authenticated = false;
        try { authenticated = await verifyOrSignedOut(page, true); }
        catch (error) {
          if (!(error instanceof FlightError && error.code === 'ACCESS_CHALLENGE')) throw error;
        }
        if (!authenticated) {
          await page.bringToFront();
          diagnosticStep('manual-browser-ready');
          options.onManualLoginReady?.();
          await verifyAirlineSession(page, config, {manual: true});
          diagnosticStep('manual-login-confirmed');
        }
        await navigate(page, config.checkUrl);
        await verifyAirlineSession(page, config);
      }, store, config.engine);
      diagnosticStep('session-reopen');
      await checkAuthentication(profile);
    },
  };
}
