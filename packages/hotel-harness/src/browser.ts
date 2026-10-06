import {refuseManagedHotelBrowser} from './ordinary-only.js';
import fs from 'node:fs';
import path from 'node:path';
import {chromium,type BrowserContext,type Page} from 'playwright-core';
import {HotelError} from './errors.js';
import {offlineProxy} from './offline-proxy.js';
import {launchBackgroundBrowser,backgroundPage,closeBrowser as shutdownBrowser} from './background-browser.js';
import {hasCleanSession,forgetCleanSession,recordCleanSession} from './quiet-session.js';
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export function browserOptions(headless: boolean) {
  return {
    executablePath: chrome, headless, chromiumSandbox: true,
    // A persistent directory alone does not retain session cookies after a clean
    // Chrome exit. Use Chrome's normal session restore rather than exporting auth.
    args: ['--restore-last-session'],
    ignoreDefaultArgs: ['--password-store=basic', '--use-mock-keychain'],
  };
}
const browserDirectories=new WeakMap<BrowserContext,string>();
const browserClosures=new WeakMap<BrowserContext,Promise<void>>();
export const startupPages=new WeakMap<BrowserContext,Page>();

export function requireCleanSession(directory:string,previouslyReady=false):void {
  if(!previouslyReady&&!fs.existsSync(path.join(directory,'Default')))return;
  if(!hasCleanSession(directory))throw new HotelError(previouslyReady?'BACKGROUND_SESSION_DIRTY':'BACKGROUND_SETUP_REQUIRED');
}

function validateBrowserDirectory(directory:string):void {
  for(const component of [directory,path.join(directory,'Default')]){
    const stat=fs.lstatSync(component,{throwIfNoEntry:false});
    if(stat && (!stat.isDirectory() || stat.isSymbolicLink()))throw new HotelError('PROFILE_MISMATCH');
  }
}

export async function launchBrowser(directory: string, headless: boolean, background=false): Promise<BrowserContext> {
  refuseManagedHotelBrowser('managed-launch-disabled');
  validateBrowserDirectory(directory);
  // A verified empty or entirely fresh profile has no tabs to restore. Its sole
  // startup page belongs to this launch even before Chrome gives it a URL.
  const cleanBeforeLaunch=hasCleanSession(directory) || !fs.existsSync(path.join(directory,'Default'));
  forgetCleanSession(directory);
  const options = browserOptions(headless);
  const context=background ? await launchBackgroundBrowser(directory) : await chromium.launchPersistentContext(directory, {
    ...options,
    // Restore the existing session without Playwright appending another blank tab.
    ignoreDefaultArgs: [...options.ignoreDefaultArgs, 'about:blank'],
  });
  browserDirectories.set(context,directory);
  if(!background && cleanBeforeLaunch && context.pages().length===1)startupPages.set(context,context.pages()[0]!);
  return context;
}

export async function closeBrowser(context:BrowserContext):Promise<void> {
  let closing=browserClosures.get(context);
  if(!closing){
    closing=(async()=>{
      const directory=browserDirectories.get(context);
      const startup=startupPages.get(context);
      if(startup && !startup.isClosed())await startup.close().catch(()=>undefined);
      const empty=context.browser()?.isConnected() && context.pages().length===0;
      await shutdownBrowser(context);
      if(directory && empty)recordCleanSession(directory);
    })();
    browserClosures.set(context,closing);
  }
  await closing;
}

export async function workingPage(context: BrowserContext): Promise<Page> {
  return await backgroundPage(context) ?? context.newPage();
}

export async function withWorkingPage<T>(context: BrowserContext, work: (page: Page) => Promise<T>): Promise<T> {
  const page = await workingPage(context);
  const closeOwned=ownPage(page);
  try { return await work(page); }
  finally {await closeOwned();}
}

export function ownPage(page:Page):(()=>Promise<void>) & {pages:()=>Page[]} {
  const owned=new Set<Page>();
  const track=(created:Page)=>{owned.add(created);created.on('popup',track);};
  track(page);
  const close=async()=>{
    for (const created of [...owned].reverse()) {
      created.off('popup',track);
      await created.close().catch(()=>undefined);
    }
  };
  return Object.assign(close,{pages:()=>[...owned]});
}


// Explicit setup repair for a dedicated profile whose saved tabs may be closed.
// Local/offline only: no login, site navigation or credential operation.
export async function prepareQuietBrowser(directory:string):Promise<void>{
  refuseManagedHotelBrowser('managed-preparation-disabled');
  validateBrowserDirectory(directory);
  forgetCleanSession(directory);
  const proxy=await offlineProxy();
  let context:BrowserContext|undefined;
  try{
    // Keep the startup blank so a restored page cannot block persistent launch.
    // The rejecting proxy applies before restored navigation; DevTools offline
    // emulation alone is applied too late to prevent the initial request.
    context=await chromium.launchPersistentContext(directory,{
      ...browserOptions(true),offline:true,timeout:15000,
      proxy:{server:proxy.server,bypass:'<-loopback>'},
    });
    browserDirectories.set(context,directory);
    let stable=Date.now();const deadline=Date.now()+10000;
    while(Date.now()-stable<500){
      const pages=context.pages();if(pages.length){for(const page of pages)await page.close();stable=Date.now();}
      if(Date.now()>deadline)throw new HotelError('BROWSER_ERROR');
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }finally{
    try{if(context)await closeBrowser(context);}finally{await proxy.close();}
  }
  requireCleanSession(directory);
}

// Ordinary hotel reads stay off-screen on macOS; explicit flags remain available.
export function resolveBackground(headed=false,background?:boolean,platform:NodeJS.Platform=process.platform):boolean{
 return background??(platform==='darwin'&&!headed);
}
