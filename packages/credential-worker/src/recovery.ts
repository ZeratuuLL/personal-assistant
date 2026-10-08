import type {Page, Locator} from 'playwright-core';
import {inspectSession} from '../../flight-harness/src/providers/alaska-session.js';

import {airlineSessionState} from '../../flight-harness/src/providers/session-evidence.js';
import type {RecoveryEvent, RecoveryResult} from './outcome.js';
export type {RecoveryResult} from './outcome.js';
export type Credential={username:string;password:string}|{username:string;lastName:string;password:string};
export interface RecoverySource {
  loginUrl:string; origins:ReadonlySet<string>;
  username:string; password:string; combinedForm?:boolean;
  inspect:(page:Page)=>Promise<string>;
}
export const recoverySources:Record<'alaska'|'delta',RecoverySource> = {
  alaska:{
    loginUrl:'https://www.alaskaair.com/account/login',
    origins:new Set(['https://www.alaskaair.com','https://auth0.alaskaair.com']),
    username:'input[autocomplete="username"]', password:'input[type="password"][autocomplete="current-password"]',
    inspect:inspectSession,
  },
  delta:{
    combinedForm:true,
    loginUrl:'https://www.delta.com/skymiles/login', origins:new Set(['https://www.delta.com']),
    username:'input#userId-input[autocomplete="username"]',
    password:'input#password-input[type="password"][autocomplete="current-password"]',
    inspect:page=>airlineSessionState(page,{origin:'https://www.delta.com'}),
  },
};
export const loginUrl = recoverySources.alaska.loginUrl;
export function validCredential(value: unknown,source:string): value is Credential {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const keys=Object.keys(v).sort(),expected=(source==='hyatt'?['lastName','password','username']:['password','username']);
  return keys.length===expected.length&&keys.every((key,index)=>key===expected[index])&&typeof v.username==='string'&&typeof v.password==='string'&&
    v.username.length>0&&v.username.length<=1024&&v.password.length>0&&v.password.length<=4096&&
    (source==='hyatt'?typeof v.lastName==='string'&&v.lastName.length>0&&v.lastName.length<=1024:!Object.hasOwn(v,'lastName'));
}
const pinned = (page: Page, source:RecoverySource) => {try {return source.origins.has(new URL(page.url()).origin);} catch {return false;}};
const visible = (l: Locator) => l.filter({visible:true});
async function challenge(page: Page): Promise<boolean> {
  return await visible(page.locator('#capInput, iframe[title*="captcha" i], iframe[title*="challenge" i]')).count() > 0 ||
    await visible(page.getByRole('img', {name:/captcha/i})).count() > 0 ||
    await visible(page.getByText(/verify (?:your identity|you(?:'|’)re human)|confirm you(?:'|’)re human|enter (?:the )?(?:verification|security) code/i)).count() > 0;
}
async function rejected(page: Page): Promise<boolean> {
  return await visible(page.getByText(/^(?:wrong (?:email|username) or password|incorrect (?:email|username) or password|invalid (?:email|username) or password|your password is incorrect)[.!]?$/i)).count() > 0;
}
// Require standardized credential semantics, a single visible form and a pinned
// main-frame origin. Unknown or changed form layouts are never guessed.
async function loginForm(page: Page, source:RecoverySource): Promise<{form:Locator; username:Locator; password:Locator; submit:Locator; kind:'identifier'|'password'} | undefined> {
  if (!pinned(page, source)) return;
  const forms = visible(page.locator('form'));
  const candidates: {form:Locator; username:Locator; password:Locator; submit:Locator; kind:'identifier'|'password'}[] = [];
  for (let i = 0; i < await forms.count(); i++) {
    const form = forms.nth(i);
    const target = await form.getAttribute('target');
    const action = await form.getAttribute('action');
    if (target && target !== '_self') continue;
    if (!source.origins.has(new URL(action || page.url(), page.url()).origin)) continue;
    const username = visible(form.locator(source.username));
    const password = visible(form.locator(source.password));
    const submit = visible(form.locator('button[type="submit"], input[type="submit"]'));
    const usernames = await username.count();
    const passwords = await password.count();
    if(source.combinedForm && (usernames!==1 || passwords!==1))continue;
    if (await submit.count() !== 1 || usernames > 1 || passwords > 1) continue;
    const loginSubmit = visible(form.getByRole('button', {name:/^(?:sign in|log in|continue)$/i}));
    if (await loginSubmit.count() !== 1 || !await submit.evaluate((button, expected) => button === expected, await loginSubmit.elementHandle())) continue;
    // Refuse registration/change-password and other ambiguous forms.
    if (await visible(form.locator('input[type="password"]')).count() !== passwords) continue;
    if (passwords === 1) candidates.push({form, username, password, submit, kind:'password'});
    else if (usernames === 1) candidates.push({form, username, password, submit, kind:'identifier'});
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}
export interface RecoveryOptions { source?:RecoverySource; onEvent?:(event:RecoveryEvent)=>void; waitForVerification?:boolean; onVerificationReady?:()=>void }
export async function recoverOnPage(page: Page, credential: Credential, timeoutMs = 45_000, options:RecoveryOptions = {}): Promise<RecoveryResult> {
  const source=options.source??recoverySources.alaska;
  const emit=options.onEvent??(()=>{});
  let end = Date.now() + timeoutMs;
  let verificationReported = false;
  let stableForm = 0;
  let previousKind = '';
  let stableAuth = 0;
  let identifierSubmitted = false;
  let passwordSubmitted = false;
  try {
    while (Date.now() < end) {
      try {
      if (page.isClosed()) return 'failed';
      if (!pinned(page, source)) return 'unknown-page';
      if (await challenge(page)) {
        emit('verification-ready');
        if (!options.waitForVerification) return 'verification-required';
        if (!verificationReported) {
          await page.bringToFront();
          options.onVerificationReady?.();
          verificationReported = true;
        }
        // Human verification is unbounded; unknown-page waiting becomes bounded
        // again once the visible verification step clears. Keep this same browser.
        end = Date.now() + timeoutMs;
        await new Promise(resolve => setTimeout(resolve, 300));
        continue;
      }
      if (await rejected(page)) {emit('credential-rejected');return 'credential-rejected';}
      if (await visible(page.getByText(/^(?:Sorry, )?(?:something went wrong|we(?:'|’)re unable to log you in)(?:[.!].*)?$/i)).count()>0) {emit('site-error');return 'unknown-page';}
      const authenticated = await source.inspect(page) === 'authenticated';
      stableAuth = authenticated ? stableAuth + 1 : 0;
      if (stableAuth >= 3) {emit('session-authenticated');return 'authenticated';}
      if (!authenticated && !passwordSubmitted) {
        const fields = await loginForm(page, source);
        stableForm = fields && fields.kind === previousKind ? stableForm + 1 : fields ? 1 : 0;
        previousKind = fields?.kind ?? '';
        if (fields && stableForm >= 3 && !(fields.kind === 'identifier' && identifierSubmitted)) {
          if (!pinned(page, source)) return 'unknown-page';
          emit(fields.kind==='password'?'form-password-recognized':'form-identifier-recognized');
          // Each phase is submitted at most once. No password retry loop.
          if (await fields.username.count()) await fields.username.fill(credential.username);
          if (!pinned(page, source)) return 'unknown-page';
          if (fields.kind === 'password') {
            await fields.password.fill(credential.password);
          }
          if (!pinned(page, source)) return 'unknown-page';
          const action = await fields.form.getAttribute('action');
          const target=await fields.form.getAttribute('target');
          if ((target && target!=='_self') || !source.origins.has(new URL(action || page.url(), page.url()).origin)) return 'unknown-page';
          if (await challenge(page)) { stableForm = 0; continue; }
          if (fields.kind === 'password') { passwordSubmitted = true; emit('password-form-action'); }
          else identifierSubmitted = true;
          await fields.submit.click();
          emit(fields.kind==='password'?'password-submitted':'identifier-submitted');
          stableForm = 0;
        }
      }
      } catch(error) {
        // Navigation can replace the document between semantic reads. Retry only
        // that transient read condition, retaining both submission guards.
        if(!/execution context was destroyed|cannot find context/i.test(String(error))) throw error;
        stableAuth=0;stableForm=0;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    return 'unknown-page';
  } catch {
    // Playwright exceptions may contain filled secrets. Never serialize them.
    return 'unknown-page';
  }
}
