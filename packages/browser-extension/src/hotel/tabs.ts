import {hiltonDocument,hiltonPage,type HiltonInspection} from './page.js';
import type {HotelBrowserFailure} from './protocol.js';
export const hiltonHomeURL='https://www.hilton.com/en/hilton-honors/';
export const hiltonLoginURL='https://www.hilton.com/en/hilton-honors/login/';
export interface HotelTab {id?:number;windowId?:number;openerTabId?:number;url?:string;pendingUrl?:string;status?:string}
export interface HotelSender {id?:string;url?:string;origin?:string;frameId?:number;documentId?:string;tab?:HotelTab}
export type HotelMessageListener=(message:unknown,sender:HotelSender,reply:(value:unknown)=>void)=>boolean|void;
export interface HotelBrowserApi {
 permissions:{contains(options:{permissions:string[];origins:string[]}):Promise<boolean>};
 windows:{getAll(options:{windowTypes:['normal']}):Promise<{id?:number;type?:string}[]>;update(id:number,options:{focused:true}):Promise<unknown>};
 tabs:{onCreated:{addListener(callback:(tab:HotelTab)=>void):void;removeListener(callback:(tab:HotelTab)=>void):void};create(options:{windowId:number;url:string;active:false}):Promise<HotelTab>;update(id:number,options:{url?:string;active?:true}):Promise<HotelTab>;query(options:Record<string,never>):Promise<HotelTab[]>;get(id:number):Promise<HotelTab>;remove(id:number):Promise<void>};
 scripting:{executeScript<T>(options:{target:{tabId:number;documentIds?:string[]};injectImmediately:true;world:'MAIN'|'ISOLATED';func:(...args:any[])=>T|Promise<T>;args:any[]}):Promise<{result?:T;documentId?:string}[]>};
 runtime:{id:string;getURL(path:string):string;onMessage:{addListener(callback:HotelMessageListener):void;removeListener(callback:HotelMessageListener):void}};
}
export class HotelFlowError extends Error {constructor(readonly reason:HotelBrowserFailure){super(reason);}}
export function hotelPause(ms:number,signal:AbortSignal):Promise<void>{return hotelBounded(new Promise(resolve=>setTimeout(resolve,ms)),ms+1000,signal);}
export async function hotelBounded<T>(operation:Promise<T>,ms:number,signal?:AbortSignal):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;let abort=()=>{};
 try{return await Promise.race([operation,new Promise<never>((_,reject)=>{abort=()=>reject(new HotelFlowError('cancelled'));timer=setTimeout(()=>reject(new HotelFlowError('timeout')),Math.max(1,ms));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();})]);}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
export class HotelTabs {
 private readonly owned=new Set<number>();
 private readonly pending=new Set<Promise<unknown>>();
 private closing=false;
 private windowId:number|undefined;
 private readonly created=(tab:HotelTab)=>{if(Number.isInteger(tab.id)&&this.owned.has(tab.openerTabId??-1)){this.owned.add(tab.id!);if(this.closing)void this.api.tabs.remove(tab.id!).catch(()=>{});}};
 constructor(readonly api:HotelBrowserApi,readonly signal:AbortSignal){api.tabs.onCreated.addListener(this.created);}
 async initialize():Promise<void>{
  this.check();
  if(!await hotelBounded(this.api.permissions.contains({permissions:['scripting'],origins:['https://www.hilton.com/*']}),5000,this.signal))throw new HotelFlowError('permission-required');
  const normal=(await hotelBounded(this.api.windows.getAll({windowTypes:['normal']}),5000,this.signal)).find(window=>window.type==='normal'&&Number.isInteger(window.id));
  if(!normal)throw new HotelFlowError('browser-required');this.windowId=normal.id;
 }
 check():void{if(this.signal.aborted||this.closing)throw new HotelFlowError('cancelled');}
 async open(kind:'home'|'confirmation',nonce?:string):Promise<number>{
  this.check();if(this.windowId===undefined)throw new HotelFlowError('browser-required');
  if(kind==='confirmation'&&!/^[a-f0-9]{64}$/.test(nonce??''))throw new HotelFlowError('site-changed');
  // Register a blank tab before it can create any opener descendants.
  const opening=this.api.tabs.create({windowId:this.windowId,url:'about:blank',active:false}).then(async tab=>{
   if(!Number.isInteger(tab.id))throw new HotelFlowError('browser-required');
   this.owned.add(tab.id!);if(this.closing){await this.api.tabs.remove(tab.id!);throw new HotelFlowError('cancelled');}return tab.id!;
  });
  this.pending.add(opening);void opening.finally(()=>this.pending.delete(opening)).catch(()=>{});
  const id=await hotelBounded(opening,5000,this.signal);this.check();
  if(kind==='home')await this.navigate(id,'home');
  return id;
 }
 async navigate(id:number,kind:'home'|'login'):Promise<void>{this.check();if(!this.owned.has(id))throw new HotelFlowError('site-changed');await hotelBounded(this.api.tabs.update(id,{url:kind==='home'?hiltonHomeURL:hiltonLoginURL}),5000,this.signal);}
 async confirmation(id:number,nonce:string):Promise<void>{this.check();if(!this.owned.has(id)||!/^[a-f0-9]{64}$/.test(nonce))throw new HotelFlowError('site-changed');await hotelBounded(this.api.tabs.update(id,{url:this.api.runtime.getURL('connect.html')+'?nonce='+nonce}),5000,this.signal);await this.show(id);}
 async show(id:number):Promise<void>{this.check();if(!this.owned.has(id))throw new HotelFlowError('site-changed');const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();if(!Number.isInteger(tab.windowId))throw new HotelFlowError('cancelled');await hotelBounded(this.api.tabs.update(id,{active:true}),5000,this.signal);this.check();await hotelBounded(this.api.windows.update(tab.windowId!,{focused:true}),5000,this.signal);}
 async inspect(id:number):Promise<HiltonInspection>{
  this.check();if(!this.owned.has(id))throw new HotelFlowError('site-changed');
  let tab:HotelTab;try{tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);}catch(error){if(error instanceof HotelFlowError)throw error;throw new HotelFlowError('cancelled');}
  if(tab.pendingUrl||tab.url==='about:blank'||(!tab.url&&tab.status!=='complete'))return {state:'pending'};
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let origin='';try{origin=new URL(tab.url??'').origin;}catch{}
  if(origin!=='https://www.hilton.com')throw new HotelFlowError('site-changed');
  try{
   const discovery=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
   const document=discovery.length===1?discovery[0]:undefined;
   if(!document?.documentId||!['ready','loading'].includes(document.result??''))throw new HotelFlowError('site-changed');
   if(document.result==='loading')return {state:'pending'};
   this.check();const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
   if(current.pendingUrl||current.url!==tab.url)return {state:'pending'};
   const results=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[document.documentId]},injectImmediately:true,world:'MAIN',func:hiltonPage,args:[]}),4500,this.signal);
   this.check();if(results.length!==1||results[0]?.documentId!==document.documentId||!results[0].result)throw new HotelFlowError('site-changed');
   const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();if(after.pendingUrl||after.url!==tab.url)return {state:'pending'};
   // Re-probe the document ID: a same-URL reload can also invalidate the result.
   const final=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[document.documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
   if(final.length!==1||final[0]?.documentId!==document.documentId||final[0].result!=='ready')return {state:'pending'};
   return results[0].result;
  }catch(error){
   if(error instanceof HotelFlowError)throw error;
   // A lost document during human navigation is retried with a fresh origin/ID.
   return {state:'pending'};
  }
 }
 async close():Promise<boolean>{
  this.closing=true;
  try{return await hotelBounded((async()=>{
   await Promise.allSettled([...this.pending]);
   for(let round=0;round<4;round++){
    const tabs=await this.api.tabs.query({});
    let changed=true;while(changed){changed=false;for(const tab of tabs)if(Number.isInteger(tab.id)&&this.owned.has(tab.openerTabId??-1)&&!this.owned.has(tab.id!)){this.owned.add(tab.id!);changed=true;}}
    const remaining=tabs.filter(tab=>this.owned.has(tab.id??-1));
    if(!remaining.length){this.api.tabs.onCreated.removeListener(this.created);return true;}
    await Promise.allSettled(remaining.map(tab=>this.api.tabs.remove(tab.id!)));
   }
   return false;
  })(),10000);}catch{return false;}
 }
}
