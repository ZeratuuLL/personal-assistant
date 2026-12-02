import {hasBlockedPageData} from '../network-diagnostics.js';
import {airlineSessionState, type AirlineSessionState} from './session-evidence.js';
export {airlineSessionState, type AirlineSessionState} from './session-evidence.js';
import type {RecoveryEvent} from '../../../credential-worker/src/outcome.js';
import type { Page } from 'playwright-core';
import type { BrowserEngine } from '../browser.js';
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
