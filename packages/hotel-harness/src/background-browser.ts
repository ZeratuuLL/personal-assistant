import {refuseManagedHotelBrowser} from './ordinary-only.js';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium, type Browser, type BrowserContext, type CDPSession, type Page} from 'playwright-core';

const run=promisify(execFile);
const app='/Applications/Google Chrome.app';
const executable=app+'/Contents/MacOS/Google Chrome';
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
export class BackgroundBrowserError extends Error {
  constructor(readonly step:string) {super(`Background browser failed during ${step}.`);}
}

// Match only the main process using this exact profile, never another Chrome
// instance or a profile whose name happens to start with the same characters.
export function profileProcesses(list:string,directory:string):number[] {
  const argument=`--user-data-dir=${directory}`;
  return list.split('\n').flatMap(line=>{
    const match=/^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match || !match[2]!.startsWith(executable+' ') || match[2]!.includes(' --type=')) return [];
    return (match[2]!.includes(' '+argument+' ') || match[2]!.endsWith(' '+argument)) ? [Number(match[1])] : [];
  });
}
async function owners(directory:string):Promise<number[]> {
  return profileProcesses((await run('/bin/ps',['-axo','pid=,command='],{maxBuffer:4*1024*1024,timeout:3000})).stdout,directory);
}
export function debuggingEndpoint(contents:string):string {
  const [port,endpoint,...extra]=contents.trim().split('\n');
  if (extra.length || !port || !/^\d{1,5}$/.test(port) || Number(port)<1 || Number(port)>65535 ||
      !endpoint || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(endpoint)) throw new BackgroundBrowserError('debugging-endpoint');
  return `ws://127.0.0.1:${Number(port)}${endpoint}`;
}
async function bounded<T>(work:Promise<T>,ms:number,step:string):Promise<T> {
  let timer:ReturnType<typeof setTimeout> | undefined;
  try {return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new BackgroundBrowserError(step)),ms);})]);}
  finally {clearTimeout(timer);}
}
async function waitForExit(directory:string,pid:number,timeout:number):Promise<boolean> {
  const deadline=Date.now()+timeout;
  do {
    if (!(await owners(directory)).includes(pid)) return true;
    await pause(100);
  } while (Date.now()<deadline);
  return false;
}
async function waitUntilHidden(pid:number):Promise<void> {
  const deadline=Date.now()+5000;
  while (Date.now()<deadline) {
    const {stdout}=await run('/usr/bin/lsappinfo',['info','-only','hidden',String(pid)],{timeout:3000});
    if (/"Hidden"\s*=\s*true/.test(stdout)) return;
    await pause(100);
  }
  throw new BackgroundBrowserError('application-hidden');
}
interface BackgroundState {browser:Browser; cdp:CDPSession; close:()=>Promise<void>}
const backgrounds=new WeakMap<BrowserContext,BackgroundState>();

export async function launchBackgroundBrowser(inputDirectory:string):Promise<BrowserContext> {
  refuseManagedHotelBrowser('managed-launch-disabled');
  if (process.platform!=='darwin') throw new BackgroundBrowserError('platform');
  fs.mkdirSync(inputDirectory,{recursive:true,mode:0o700});
  const directory=fs.realpathSync(inputDirectory);
  if ((await owners(directory)).length) throw new BackgroundBrowserError('profile-in-use');
  const portFile=path.join(directory,'DevToolsActivePort');
  // Chrome leaves this file on exit. A fresh file must belong to this launch.
  const stale=fs.lstatSync(portFile,{throwIfNoEntry:false});
  if (stale && (!stale.isFile() || stale.isSymbolicLink())) throw new BackgroundBrowserError('debugging-endpoint');
  if (stale) fs.unlinkSync(portFile);
  let browser:Browser | undefined;
  let cdp:CDPSession | undefined;
  let pid:number | undefined;
  let step='launch';
  let interrupted=false;
  let ready=false;
  let startupDeadline:number | undefined;
  let closing:Promise<void> | undefined;
  const shutdown=():Promise<void>=>closing??=(async()=>{
    process.removeListener('SIGINT',interrupt);
    process.removeListener('SIGTERM',interrupt);
    let forcedStop=false;
    try {
      if (cdp && browser?.isConnected()) await bounded(cdp.send('Browser.close'),5000,'shutdown').catch(()=>undefined);
      await browser?.close().catch(()=>undefined); // disconnect after asking Chrome to exit
      let remaining=pid ? [pid] : await owners(directory);
      // LaunchServices may return before Chrome starts. On an early interrupt,
      // retain the profile lock through the startup observation window so a late
      // owned process is discovered and stopped before another operation starts.
      while (!pid && !remaining.length && startupDeadline && Date.now()<startupDeadline) {
        await pause(100);
        remaining=await owners(directory);
      }
      for (const owned of remaining) {
        if (await waitForExit(directory,owned,5000)) continue;
        // The process was absent before our launch and still uses our profile.
        if ((await owners(directory)).includes(owned)) {
          try {process.kill(owned,'SIGTERM');forcedStop=true;} catch(error) {if ((error as NodeJS.ErrnoException).code!=='ESRCH') throw error;}
        }
        if (!await waitForExit(directory,owned,3000)) throw new BackgroundBrowserError('shutdown');
      }
      fs.rmSync(portFile,{force:true});
      // Cleanup succeeded, but a forced stop cannot certify a clean saved session.
      if(forcedStop)throw new BackgroundBrowserError('shutdown');
    } catch {throw new BackgroundBrowserError('shutdown');}
  })();
  // During startup, let the bounded launch/connect finish before cleanup. Closing
  // before LaunchServices starts the process would leave that later process behind.
  const interrupt=()=>{
    interrupted=true;
    process.exitCode=1;
    if (ready) void shutdown().catch(()=>undefined);
  };
  try {
    process.once('SIGINT',interrupt);
    process.once('SIGTERM',interrupt);
    startupDeadline=Date.now()+15000;
    await run('/usr/bin/open',['-n','-g','-j','-a',app,'--args',`--user-data-dir=${directory}`,
      '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--no-startup-window',
      '--restore-last-session','--no-first-run','--no-default-browser-check'],{timeout:15000});
    step='debugging-endpoint';
    const deadline=Date.now()+15000;
    let endpoint:string | undefined;
    while (!endpoint) {
      if (interrupted) throw new BackgroundBrowserError('interrupted');
      const stat=fs.lstatSync(portFile,{throwIfNoEntry:false});
      if (stat) {
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size>4096) throw new BackgroundBrowserError(step);
        try {endpoint=debuggingEndpoint(fs.readFileSync(portFile,'utf8'));}
        catch { /* Chrome may still be writing the new file. */ }
      }
      if (Date.now()>=deadline) throw new BackgroundBrowserError(step);
      if (!endpoint) await pause(100);
    }
    step='connect';
    browser=await chromium.connectOverCDP(endpoint,{timeout:15000});
    cdp=await browser.newBrowserCDPSession();
    const processes=await cdp.send('SystemInfo.getProcessInfo');
    pid=processes.processInfo.find(process=>process.type==='browser')?.id;
    if (!pid || !(await owners(directory)).includes(pid)) throw new BackgroundBrowserError('process-ownership');
    // LaunchServices applies -j asynchronously. The debugging port being ready
    // does not yet mean the application is hidden; never create a window first.
    step='application-hidden';
    await waitUntilHidden(pid);
    if (interrupted) throw new BackgroundBrowserError('interrupted');
    const context=browser.contexts()[0];
    if (!context || context.pages().length) throw new BackgroundBrowserError('unexpected-startup-page');
    backgrounds.set(context,{browser,cdp,close:shutdown});
    ready=true;
    return context;
  } catch(error) {
    await shutdown();
    throw error instanceof BackgroundBrowserError ? error : new BackgroundBrowserError(step);
  }
}

export async function backgroundPage(context:BrowserContext):Promise<Page | undefined> {
  const state=backgrounds.get(context);
  if (!state) return undefined;
  let targetId:string | undefined;
  let identify!:(id:string | undefined)=>void;
  const identity=new Promise<string | undefined>(resolve=>{identify=resolve;});
  try {
    // A saved profile can create its own page concurrently with ours. Bind the
    // event to the requested target instead of accepting the first generic page.
    const pending=context.waitForEvent('page',{timeout:15000,predicate:async page=>{
      const expected=await identity;
      if (!expected || page.isClosed()) return false;
      let inspection:CDPSession | undefined;
      try {
        inspection=await context.newCDPSession(page);
        const {targetInfo}=await inspection.send('Target.getTargetInfo');
        return targetInfo.targetId===expected && targetInfo.type==='page';
      } catch {return false;}
      finally {await inspection?.detach().catch(()=>undefined);}
    }}).then(page=>({page}),error=>({error}));
    ({targetId}=await bounded(state.cdp.send('Target.createTarget',{
      url:'about:blank',background:true,newWindow:context.pages().length===0,
    }),15000,'create-page'));
    identify(targetId);
    const result=await pending;
    if ('error' in result) throw result.error;
    return result.page;
  } catch {
    if (targetId) await state.cdp.send('Target.closeTarget',{targetId}).catch(()=>undefined);
    throw new BackgroundBrowserError('create-page');
  } finally {identify(undefined);}
}

export async function closeBrowser(context:BrowserContext):Promise<void> {
  const state=backgrounds.get(context);
  if (state) await state.close();else await context.close();
}
