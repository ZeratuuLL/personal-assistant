import {navigateManualLogin,waitForManualIdentity,type LoginConfirmation} from './manual-login.js';
import {verifyHotelAccount,hotelBinding} from './account.js';
import {accountBrowserDirectory,accountMatches,newAccountCandidate,readAccountBinding,establishAccountBinding} from '../../flight-harness/src/account-binding.js';
import {hotelProvider} from './providers/registry.js';
import type {HotelAdapter} from './providers/provider.js';
import {hotelSourceCatalog,isHotelSource} from './sources.js';
import type {Page,BrowserContext} from 'playwright-core';
import {waitForSessionState} from './provider-session.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {withProfileLock} from '../../flight-harness/src/profile-lock.js';
import {FlightError} from '../../flight-harness/src/errors.js';
import {dataRoot} from './cache-config.js';
export {dataRoot} from './cache-config.js';
import {launchBrowser,closeBrowser,workingPage,ownPage,startupPages,requireCleanSession,resolveBackground} from './browser.js';
export {launchBrowser,closeBrowser,workingPage,withWorkingPage,browserOptions,requireCleanSession} from './browser.js';
import {hasCleanSession} from './quiet-session.js';

export const profilesRoot=path.join(os.userInfo().homedir,'Library','Application Support','Personal Assistant','browser-profiles');
export {homeURL,sessionState,waitForSession,type SessionState} from './ihg-session.js';
export {HotelError} from './errors.js';
import {HotelError} from './errors.js';
export function validate(source: string | undefined, profile: string | undefined): asserts profile is string {
  if (!isHotelSource(source) || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile)) throw new HotelError('INVALID_INPUT');
}
export class Sessions {
  constructor(readonly root = profilesRoot) {}
  directory(source: string, profile: string): string {
    validate(source, profile);
    return path.join(this.root, source, profile);
  }
  private safe(directory: string): void {
    for (let current = directory;; current = path.dirname(current)) {
      const stat = fs.lstatSync(current, {throwIfNoEntry: false});
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new HotelError('PROFILE_MISMATCH');
      if (current === this.root) break;
    }
  }
  ensure(source: string, profile: string, importing=false): string {
    const directory = this.directory(source, profile);
    this.safe(directory);
    if(!importing && this.root===profilesRoot && !fs.existsSync(path.join(directory,'browser')) && fs.existsSync(path.join(dataRoot,source,profile,'browser')))throw new HotelError('PROFILE_MIGRATION_REQUIRED');
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const item of [this.root, path.dirname(directory), directory]) fs.chmodSync(item, 0o700);
    const binding = path.join(directory, '.harness-profile.json');
    if (fs.existsSync(binding)) {
      try {
        if (fs.lstatSync(binding).isSymbolicLink()) throw Error();
        const value = JSON.parse(fs.readFileSync(binding, 'utf8'));
        if (value.source !== source || value.profile !== profile || value.version !== 1) throw Error();
      } catch { throw new HotelError('PROFILE_MISMATCH'); }
    } else fs.writeFileSync(binding, JSON.stringify({version: 1, source, profile}), {flag: 'wx', mode: 0o600});
    return directory;
  }
  list(source: string): string[] {
    if (!isHotelSource(source)) throw new HotelError('INVALID_INPUT');
    const directory = path.join(this.root, source);
    this.safe(directory);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, {withFileTypes: true})
      .filter(entry => entry.isDirectory() && /^[a-z0-9_-]{1,32}$/.test(entry.name)).map(entry => entry.name).sort();
  }
  async locked<T>(source: string, profile: string, work: (directory: string) => Promise<T>): Promise<T> {
    const directory = this.ensure(source, profile);
    try{return await withProfileLock(this.root,source,profile,async()=>{
      this.ensure(source,profile);
      return work(directory);
    });}catch(error){if(error instanceof FlightError)throw new HotelError(error.code==='PROFILE_BUSY'?'PROFILE_BUSY':error.code==='INVALID_INPUT'?'PROFILE_MISMATCH':'BROWSER_ERROR');throw error;}
  }
}
export async function connect(source: string, profile: string, login: boolean,
  store = new Sessions(), headed = false, background = resolveBackground(headed), clearSavedTabs = false, confirmation?:LoginConfirmation): Promise<void> {
  validate(source,profile);
  if(login && !confirmation)throw new HotelError('LOGIN_INPUT_UNAVAILABLE');
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  const provider=hotelProvider(source),label=hotelSourceCatalog[source].label;
  if(clearSavedTabs && !login)throw new HotelError('INVALID_INPUT');
  await store.locked(source, profile, async directory => {
    const expected=login?readAccountBinding(directory,source,profile):hotelBinding(directory,profile,source);
    const subdir=login?(expected?.browserSubdir??newAccountCandidate(directory)):expected!.browserSubdir;
    const selected=accountBrowserDirectory(directory,subdir);
    if(background && !login)requireCleanSession(selected);
    let identity:string|null=null;
    const context = await launchBrowser(selected, !(login || headed),!login && background);
    let stopObserving:(()=>void)|undefined;
    let closeOwned:ReturnType<typeof ownPage>|undefined;
    let interrupted = false;
    const interrupt = () => { interrupted = true; void closeBrowser(context).catch(()=>{process.exitCode=1;}); };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      const startup=context.pages();
      // A lone startup blank belongs to this dedicated browser invocation. Reuse
      // it for manual login so setup does not leave another blank tab to restore.
      const blank=login ? startupPages.get(context) ?? (startup.length===1 && ['about:blank','chrome://newtab/','chrome://new-tab-page/'].includes(startup[0]!.url()) ? startup[0] : undefined) : undefined;
      const page = blank ?? await workingPage(context);
      closeOwned=ownPage(page);
      stopObserving=provider.observePage?.(page);
      if(clearSavedTabs){
        // Explicit setup action only. Keep our login tab open while closing the
        // old session, so Chrome cannot trigger another zero-window restore.
        // Restoration can add tabs asynchronously after launch returns. Drain
        // that startup activity before navigating our tab to the login page.
        let stableSince=Date.now();const deadline=Date.now()+10000;
        while(Date.now()-stableSince<500){
          const old=context.pages().filter(candidate=>candidate!==page);
          if(old.length){for(const candidate of old)await candidate.close();stableSince=Date.now();}
          if(Date.now()>deadline)throw new HotelError('BROWSER_ERROR');
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        console.error(`Cleared saved tabs in the dedicated ${label} ${profile} profile; browser login data was preserved.`);
      }
      if (login || headed) {
        await page.bringToFront();
        console.error(`Opening ${label} in the dedicated ${profile} browser…`);
      }
      if(login){
        await navigateManualLogin(page,provider.loginURL);
        identity=await waitForManualIdentity(context,closeOwned.pages,current=>provider.readIdentity(current),confirmation!,value=>{
          if(expected && !accountMatches(expected,value))throw new HotelError('IDENTITY_MISMATCH');
        });
      }else{
        const response=await page.goto(provider.homeURL,{waitUntil:'domcontentloaded',timeout:45000})
          .catch(()=>{throw new HotelError(interrupted || page.isClosed()?'BROWSER_CLOSED':'NETWORK_ERROR');});
        if(headed)console.error(`${label} navigation completed: HTTP ${response?.status()??'unknown'}. Checking account controls…`);
        if(response?.status()===403 || response?.status()===429)throw new HotelError('ACCESS_DENIED');
        if(response && response.status()>=500)throw new HotelError('NETWORK_ERROR');
        await waitForHotelSession(provider,context,false,undefined,500,page);
        await verifyHotelAccount(page,directory,profile,undefined,source);
      }
    } finally {
      try{stopObserving?.();}finally{
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', interrupt);
        // Close only our tab, then the launched browser even if cleanup fails.
        try{await closeOwned?.();}finally{await closeBrowser(context);}
      }
    }
    if(login && identity && !expected)establishAccountBinding(directory,source,profile,subdir,identity,{passwordSubmitted:false,browserClosed:true,humanEnrollment:{freshCandidate:!expected,handoffRequested:true}},expected);
    if(login && !hasCleanSession(selected))throw new HotelError('SAVED_TABS_PRESENT');
  });
}

export async function waitForHotelSession(provider:HotelAdapter,context:BrowserContext,login:boolean,timeoutMs?:number,intervalMs=500,ownedPage?:Page):Promise<void> {
  return waitForSessionState(page=>provider.sessionState(page),context,login,timeoutMs,intervalMs,ownedPage);
}
