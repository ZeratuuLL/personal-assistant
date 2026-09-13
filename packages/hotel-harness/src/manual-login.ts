import {createInterface} from 'node:readline';
import type {Readable} from 'node:stream';
import type {BrowserContext, Page} from 'playwright-core';
import {HotelError} from './errors.js';

export interface LoginConfirmation {
  readonly closed:boolean;
  wait(signal:AbortSignal):Promise<void>;
  close():void;
}

// Completion belongs to the held login process. Ignore input while verification
// is running: several buffered newlines must never become automatic retries.
export function terminalLoginConfirmation(input:Readable & {isTTY?:boolean}):LoginConfirmation {
  if(!input.isTTY || input.destroyed || input.readableEnded)throw new HotelError('LOGIN_INPUT_UNAVAILABLE');
  const lines=createInterface({input,terminal:false});
  let closed=false;
  let pending:{resolve:()=>void;reject:(error:unknown)=>void}|undefined;
  lines.on('line',()=>pending?.resolve());
  const unavailable=()=>{closed=true;pending?.reject(new HotelError('LOGIN_INPUT_UNAVAILABLE'));};
  lines.on('close',unavailable);
  input.on('error',unavailable);
  return {
    get closed(){return closed;},
    wait(signal){
      if(closed)return Promise.reject(new HotelError('LOGIN_INPUT_UNAVAILABLE'));
      if(signal.aborted)return Promise.reject(signal.reason);
      if(pending)return Promise.reject(new HotelError('BROWSER_ERROR'));
      return new Promise<void>((resolve,reject)=>{
        const clear=()=>{pending=undefined;signal.removeEventListener('abort',abort);};
        const abort=()=>{clear();reject(signal.reason);};
        pending={resolve:()=>{clear();resolve();},reject:error=>{clear();reject(error);}};
        signal.addEventListener('abort',abort,{once:true});
      });
    },
    close(){lines.close();input.off('error',unavailable);input.pause();},
  };
}

async function bounded<T>(operation:Promise<T>,signal:AbortSignal,ms:number):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  let abort:(()=>void)|undefined;
  try{
    return await Promise.race([operation,new Promise<never>((_,reject)=>{
      abort=()=>reject(signal.reason);
      if(signal.aborted){abort();return;}
      signal.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>reject(new HotelError('NETWORK_ERROR')),ms);
    })]);
  }finally{clearTimeout(timer);if(abort)signal.removeEventListener('abort',abort);}
}

// Keep a manual page available even if the initial navigation is denied. There
// are no automatic navigation retries and no claim that access was successful.
export async function navigateManualLogin(page:Page,url:string,note:(message:string)=>void=console.error):Promise<void> {
  try{
    const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
    note(`Login page navigation: HTTP ${response?.status()??'unknown'}.`);
    if(response?.status()===403 || response?.status()===429)note('ACCESS_DENIED: The provider denied this page. The manual window remains open; no navigation retry was made.');
    else if(response && response.status()>=500)note('NETWORK_ERROR: The provider returned a server error. The manual window remains open.');
  }catch{
    if(page.isClosed())throw new HotelError('BROWSER_CLOSED');
    note('NETWORK_ERROR: Navigation did not finish. The manual window remains open; no navigation retry was made.');
  }
}

export async function waitForManualIdentity(context:BrowserContext,owned:()=>Page[],
  readIdentity:(page:Page)=>Promise<string|null>,confirmation:LoginConfirmation,
  validateIdentity:(identity:string)=>void=()=>{},note:(message:string)=>void=console.error):Promise<string> {
  const cancellation=new AbortController();
  const close=()=>cancellation.abort(new HotelError('BROWSER_CLOSED'));
  const observed=new Set<Page>();
  const livePages=()=>owned().filter(page=>!page.isClosed()).reverse();
  const pageClosed=()=>{if(!livePages().length)close();};
  const observe=(page:Page)=>{observed.add(page);page.on('close',pageClosed);};
  context.on('close',close);context.on('page',observe);
  for(const page of context.pages())observe(page);
  try{
    if(!livePages().length)close();
    while(true){
      cancellation.signal.throwIfAborted();
      note('Complete sign-in in the browser, then send Enter to this same login process to verify. The window stays open until verification or cancellation.');
      await confirmation.wait(cancellation.signal);
      cancellation.signal.throwIfAborted();
      const pages=livePages();
      if(!pages.length)throw new HotelError('BROWSER_CLOSED');
      const deadline=Date.now()+35000;
      let failure=new HotelError('LOGIN_UNCONFIRMED');
      for(const page of pages){
        if(confirmation.closed)throw new HotelError('LOGIN_INPUT_UNAVAILABLE');
        if(Date.now()>=deadline){failure=new HotelError('NETWORK_ERROR');break;}
        try{
          const identity=await bounded(readIdentity(page),cancellation.signal,deadline-Date.now());
          cancellation.signal.throwIfAborted();
          if(confirmation.closed)throw new HotelError('LOGIN_INPUT_UNAVAILABLE');
          if(identity){validateIdentity(identity);return identity;}
        }catch(error){
          cancellation.signal.throwIfAborted();
          if(error instanceof HotelError && error.code==='LOGIN_INPUT_UNAVAILABLE')throw error;
          failure=error instanceof HotelError?error:new HotelError('NETWORK_ERROR');
          if(failure.code==='IDENTITY_MISMATCH')break;
        }
      }
      note(`${failure.code}: Sign-in could not be verified. The window remains open. After correcting or completing the website step, send Enter for one new check, or close the login tab to cancel.`);
    }
  }finally{
    context.off('close',close);context.off('page',observe);
    for(const page of observed)page.off('close',pageClosed);
  }
}
