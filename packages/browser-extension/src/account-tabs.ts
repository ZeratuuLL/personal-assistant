import {unitedFlightObserver} from './united-flight-observer.js';
import {unitedSearchUrl,type UnitedSearchQuery} from './united-search-protocol.js';
import {deltaSearchUrl,type DeltaSearchQuery} from './delta-search-protocol.js';
import type {AccountSource,ReadinessDiagnostic} from './account-protocol.js';
import {nativeInjectionKind,type InjectionFailure} from './injection-diagnostic.js';
import {deltaResultsLocation,type DeltaResultsLocation} from './delta-results-location.js';
export const loginUrls={delta:'https://www.delta.com/skymiles/login',united:'https://www.united.com/en/us/myunited',alaska:'https://www.alaskaair.com/account/login'} as const;
export const accountOrigins={delta:['https://www.delta.com','https://signin.delta.com'],united:['https://www.united.com'],alaska:['https://www.alaskaair.com','https://auth0.alaskaair.com']} as const;
// Alaska's account identity is read on its search page, the same page its search starts from.
export const alaskaHomeUrl='https://www.alaskaair.com/search/';
export interface BrowserTab {id?:number;windowId?:number;url?:string;pendingUrl?:string;status?:string;active?:boolean;frozen?:boolean;discarded?:boolean;autoDiscardable?:boolean}
type TabUpdateListener=(id:number,change:{url?:string;status?:string},tab:BrowserTab)=>void;
export interface TabsApi {
 permissions:{contains(options:{permissions:string[];origins:string[]}):Promise<boolean>};
 windows:{getAll(options:{windowTypes:['normal']}):Promise<{id?:number;type?:string}[]>;update(id:number,options:{focused:true}):Promise<unknown>};
 tabs:{onUpdated?:{addListener(listener:TabUpdateListener):void;removeListener(listener:TabUpdateListener):void};create(options:{windowId:number;url:string;active:false}):Promise<BrowserTab>;update(id:number,options:{url?:string;active?:true}):Promise<BrowserTab>;get(id:number):Promise<BrowserTab>;remove(id:number):Promise<void>};
 scripting:{executeScript<T>(options:{target:{tabId:number;documentIds?:string[]};injectImmediately:true;world:'MAIN'|'ISOLATED';func:(...args:any[])=>T|Promise<T>;args:any[]}):Promise<{result?:T;documentId?:string}[]>};
}
export type ReadinessCause='pending-navigation'|'document-loading'|'probe-timeout'|'initializer-pending'|'unobserved';
export class AccountTabError extends Error {
 constructor(readonly reason:'browser-required'|'cancelled'|'network-error'|'ready-timeout'|'flow-timeout'|'injection-failed'|'permission-required'|'contract-unobserved'|'identity-mismatch',readonly readinessCause?:ReadinessCause,readonly readiness?:ReadinessDiagnostic,readonly injection?:InjectionFailure){super(reason);}
}
export function pause(ms:number,signal:AbortSignal):Promise<void> {
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new AccountTabError('cancelled'));return;}
  const end=()=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);};
  const cancel=()=>{end();reject(new AccountTabError('cancelled'));};
  const timer=setTimeout(()=>{end();resolve();},ms);signal.addEventListener('abort',cancel,{once:true});
 });
}
// Fixed, value-free probe. Serialized by Chrome, so it has no module closure.
function documentReadiness(source:AccountSource):'ready'|'loading'|'untrusted' {
 const origins=source==='delta'?['https://www.delta.com','https://signin.delta.com']:source==='alaska'?['https://www.alaskaair.com','https://auth0.alaskaair.com']:['https://www.united.com'];
 if(!origins.includes(location.origin))return 'untrusted';
 return document.readyState==='interactive'||document.readyState==='complete'?'ready':'loading';
}
type DocumentInitializer=(source:AccountSource,action:'install')=>unknown|Promise<unknown>;
export class AccountTab {
 private closing:Promise<void>|undefined;
 private human=false;
 private humanInstallPending=false;
 private humanInstallAgain=false;
 private trustedHumanTab(tab:BrowserTab):boolean{
  if(!this.human||this.closing||this.signal.aborted||tab.id!==this.id||tab.pendingUrl||!tab.url)return false;
  try{return (accountOrigins[this.source] as readonly string[]).includes(new URL(tab.url).origin);}catch{return false;}
 }
 private readonly humanUpdate:TabUpdateListener=(id,change,tab)=>{
  if(id!==this.id||(!change.url&&!change.status)||!this.trustedHumanTab(tab))return;
  this.humanInstallAgain=true;if(this.humanInstallPending)return;
  this.humanInstallPending=true;
  void(async()=>{
   try{
    do{
     this.humanInstallAgain=false;
     try{await this.installHumanObserver();}catch{/* Best effort; never close the human page. */}
    }while(this.humanInstallAgain&&this.human&&!this.closing&&!this.signal.aborted);
   }finally{this.humanInstallPending=false;}
  })();
 };
 private async installHumanObserver():Promise<void>{
  if(!this.initialize||!this.trustedHumanTab(await this.api.tabs.get(this.id)))return;
  // Local document state only: this event must never retarget a poll/form action.
  const results=await this.bounded(this.api.scripting.executeScript({target:{tabId:this.id},injectImmediately:true,world:'ISOLATED',func:documentReadiness,args:[this.source]}),2500,'injection-failed',false);
  const probe=results.length===1?results[0]:undefined;
  if(!probe?.documentId||!['loading','ready'].includes(String(probe.result)))return;
  for(const initialize of Array.isArray(this.initialize)?this.initialize:[this.initialize]){
   if(!this.trustedHumanTab(await this.api.tabs.get(this.id)))return;
   await this.bounded(this.api.scripting.executeScript({target:{tabId:this.id,documentIds:[probe.documentId]},injectImmediately:true,world:'MAIN',func:initialize,args:[this.source,'install']}),2500,'injection-failed',false);
  }
 }
 // Enabled only by the timed-observation mode of a search or Delta session check; off on Chrome.
 private observingSearch=false;
 observeSearchTiming(enabled:boolean):void{this.observingSearch=enabled;}
 private documentId:string|undefined;
 // Private authorization token for one remembered-target probe; never a page global.
 currentDocument():string|undefined{return this.signal.aborted||this.closing?undefined:this.documentId;}
 private initializedDocument:string|undefined;
 private initializationCount=0;
 private readonly abort=()=>{void this.close().catch(()=>{});};
 private constructor(readonly api:TabsApi,readonly id:number,readonly source:AccountSource,readonly signal:AbortSignal,private readonly initialize?:DocumentInitializer|DocumentInitializer[]){signal.addEventListener('abort',this.abort,{once:true});}
 static async open(api:TabsApi,source:AccountSource,signal:AbortSignal,initialize?:DocumentInitializer|DocumentInitializer[],entry:'default'|'united-summary'='default'):Promise<AccountTab> {
  if(entry==='united-summary'&&source!=='united')throw new AccountTabError('contract-unobserved');
  if(signal.aborted)throw new AccountTabError('cancelled');
  if(!await api.permissions.contains({permissions:['scripting'],origins:accountOrigins[source].map(origin=>origin+'/*')}))throw new AccountTabError('permission-required');
  const window=(await api.windows.getAll({windowTypes:['normal']})).find(w=>w.type==='normal'&&Number.isInteger(w.id));
  if(!window?.id)throw new AccountTabError('browser-required');
  const tab=await api.tabs.create({windowId:window.id,url:'about:blank',active:false});
  if(!Number.isInteger(tab.id))throw new AccountTabError('browser-required');
  const owned=new AccountTab(api,tab.id!,source,signal,initialize);
  try {
   if(signal.aborted)throw new AccountTabError('cancelled');
   const url=entry==='united-summary'?'https://www.united.com/en/us/myunited':source==='delta'?'https://www.delta.com/':source==='alaska'?alaskaHomeUrl:loginUrls[source];
   if(!(accountOrigins[source] as readonly string[]).includes(new URL(url).origin))throw new AccountTabError('contract-unobserved');
   await api.tabs.update(owned.id,{url});await owned.ready();return owned;
  }catch(error){await owned.close();throw error;}
 }
 async diagnosticOrigin():Promise<'allowed'|'pending'|'other'|'unavailable'>{
  try{const tab=await this.api.tabs.get(this.id);if(tab.pendingUrl)return 'pending';if(!tab.url)return 'unavailable';return (accountOrigins[this.source] as readonly string[]).includes(new URL(tab.url).origin)?'allowed':'other';}catch{return 'unavailable';}
 }
 async showForVerification():Promise<void>{
  if(this.signal.aborted||this.closing)throw new AccountTabError('cancelled');
  const tab=await this.api.tabs.get(this.id).catch(()=>undefined);
  if(!tab||!Number.isInteger(tab.windowId))throw new AccountTabError('cancelled');
  await this.api.tabs.update(this.id,{active:true});
  await this.api.windows.update(tab.windowId!,{focused:true});
  this.human=true;this.api.tabs.onUpdated?.addListener(this.humanUpdate);
 }
 // Human navigation may temporarily leave our host permissions. Metadata only:
 // do not inject or close that page while it is at an identity provider.
 async humanPageReady():Promise<boolean>{
  if(this.signal.aborted||this.closing)throw new AccountTabError('cancelled');
  const tab=await this.api.tabs.get(this.id).catch(()=>undefined);
  if(!tab)throw new AccountTabError('cancelled');
  if(tab.url?.startsWith('chrome-error:'))throw new AccountTabError('network-error');
  let origin='';try{origin=new URL(tab.url??'').origin;}catch{}
  if(tab.pendingUrl||!(accountOrigins[this.source] as readonly string[]).includes(origin))return false;
  try{await this.ready(2000);return true;}catch(error){
   if(error instanceof AccountTabError&&['ready-timeout','injection-failed','contract-unobserved'].includes(error.reason))return false;
   throw error;
  }
 }
 async openHome():Promise<void>{await this.navigate(this.source==='delta'?'https://www.delta.com/':loginUrls[this.source]);}
 async openDeltaSearch(query:DeltaSearchQuery):Promise<void>{
  if(this.source!=='delta')throw new AccountTabError('contract-unobserved');
  await this.navigate(deltaSearchUrl(query));
 }
 async openUnitedSearch(query:UnitedSearchQuery):Promise<void>{
  if(this.source!=='united')throw new AccountTabError('contract-unobserved');
  await this.navigate(unitedSearchUrl(query));
 }
 async openLogin():Promise<void>{await this.navigate(loginUrls[this.source]);}
 // A submitted form can remain interactive while its navigation is pending.
 // Move only this read-only location probe across that race, never a UI action.
 async waitForDeltaResults(phase:'outbound'|'return',timeout=20000):Promise<Exclude<DeltaResultsLocation,'waiting'|'untrusted'>> {
  if(this.source!=='delta')throw new AccountTabError('contract-unobserved');
  const end=this.observingSearch?Infinity:Date.now()+timeout;
  try {
   while(Date.now()<end){
    await this.ready(Math.max(1,Math.min(20000,end-Date.now())),undefined,'delta-results');
    const documentId=this.documentId;
    if(!documentId)throw new AccountTabError('injection-failed');
    try {
     const values=await this.bounded(this.api.scripting.executeScript({target:{tabId:this.id,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:deltaResultsLocation,args:[phase]}),Math.max(1,Math.min(2500,end-Date.now())),'injection-failed',false,'readiness');
     if(values.length!==1||!values[0]?.documentId||values[0].documentId!==documentId||values[0].result===undefined)throw new AccountTabError('injection-failed',undefined,undefined,{point:'readiness',kind:values.length===0?'empty-results':values.length!==1?'multiple-results':!values[0]?.documentId?'missing-document':values[0].documentId!==documentId?'document-mismatch':'missing-result',native:'none'});
     const state=values[0].result;
     if(state==='untrusted')throw new AccountTabError('contract-unobserved');
     if(state==='ready'||state==='provider-error'||state==='unrecognized')return state;
     if(state!=='waiting')throw new AccountTabError('injection-failed',undefined,undefined,{point:'readiness',kind:'invalid-readiness',native:'none'});
    } catch(error) {
     await this.validateDeltaReadOnlyRetry(error);
    }
    this.documentId=undefined;
    await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);
   }
   throw new AccountTabError('ready-timeout');
  }catch(error){if(!this.human)await this.close();throw error;}
 }
 private async navigate(url:string):Promise<void>{
  if(this.signal.aborted||this.closing)throw new AccountTabError('cancelled');
  const previousDocument=this.documentId;
  this.documentId=undefined;
  await this.api.tabs.update(this.id,{url});await this.ready(20000,previousDocument);
 }
 private async bounded<T>(operation:Promise<T>,timeout:number,reason:'ready-timeout'|'injection-failed',closeOnFailure=true,point?:InjectionFailure['point']):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  let cancel:()=>void=()=>{};
  try {
   return await Promise.race([operation,new Promise<never>((_,reject)=>{
    cancel=()=>reject(new AccountTabError('cancelled'));
    if(!this.observingSearch)timer=setTimeout(()=>reject(new AccountTabError(reason,undefined,undefined,{point,kind:'deadline',native:'none'})),timeout);
    this.signal.addEventListener('abort',cancel,{once:true});if(this.signal.aborted)cancel();
   })]);
  }catch(error){
   // Cancel the owned document before returning. No later command can use it,
   // including when an executeScript promise outlives its deadline.
   if(closeOnFailure&&!this.human)await this.close();
   if(error instanceof AccountTabError){
    if(point&&error.injection)throw new AccountTabError(error.reason,error.readinessCause,error.readiness,{...error.injection,point});
    throw error;
   }
   throw new AccountTabError('injection-failed',undefined,undefined,{point,kind:'native-rejected',native:nativeInjectionKind(error)});
  }finally{clearTimeout(timer);this.signal.removeEventListener('abort',cancel);}
 }
 private async validateDeltaReadOnlyRetry(error:unknown):Promise<void> {
  if(error instanceof AccountTabError&&error.reason==='ready-timeout')return;
  const native=error instanceof AccountTabError?error.injection:undefined;
  if(!(error instanceof AccountTabError)||error.reason!=='injection-failed'||native?.kind!=='native-rejected'||!['host-permission','invalid-document'].includes(native.native))throw error;
  // A revoked grant is not navigation. Check all gate read-only boundaries,
  // including the general readiness probe and its document initializer.
  if(!await this.api.permissions.contains({permissions:['scripting'],origins:accountOrigins.delta.map(origin=>origin+'/*')}))throw new AccountTabError('permission-required');
 }
 async ready(timeout=20000,previousDocument?:string,policy?:'delta-results'):Promise<void> {
  if(policy&&this.source!=='delta')throw new AccountTabError('contract-unobserved');
  this.documentId=undefined;
  const began=Date.now(),end=this.observingSearch?Infinity:began+timeout;let readinessCause:ReadinessCause='unobserved';
  const readiness:ReadinessDiagnostic={status:'unobserved',frozen:null,discarded:null,autoDiscardable:null,attempts:0,probeTimeouts:0,loadingResults:0,readyResults:0,elapsedMs:0};
  const increment=(key:'attempts'|'probeTimeouts'|'loadingResults'|'readyResults')=>{readiness[key]++;};
  try {
   while(Date.now()<end){
    if(this.signal.aborted||this.closing)throw new AccountTabError('cancelled');
    let tab:BrowserTab;try{tab=await this.api.tabs.get(this.id);}catch{throw new AccountTabError('cancelled');}
    readiness.status=['loading','complete','unloaded'].includes(tab.status??'')?tab.status as ReadinessDiagnostic['status']:'other';
    for(const key of ['frozen','discarded','autoDiscardable'] as const)readiness[key]=typeof tab[key]==='boolean'?tab[key]!:null;
    const current=tab.url??'';if(tab.pendingUrl)readinessCause='pending-navigation';
    if(current.startsWith('chrome-error:'))throw new AccountTabError('network-error');
    // pendingUrl names an uncommitted navigation: never act on its old document.
    if(!tab.pendingUrl && current && current!=='about:blank'){
     let origin:string;try{origin=new URL(current).origin;}catch{origin='';}
     if(!(accountOrigins[this.source] as readonly string[]).includes(origin))throw new AccountTabError('contract-unobserved');
     readinessCause='probe-timeout';
     let results:{result?:'ready'|'loading'|'untrusted';documentId?:string}[];
     try{
      // A stalled read-only probe must not consume the whole readiness allowance.
      // Its late result is ignored; only this awaited attempt may adopt a document.
      increment('attempts');
      results=await this.bounded(this.api.scripting.executeScript({target:{tabId:this.id},injectImmediately:true,world:'ISOLATED',func:documentReadiness,args:[this.source]}),Math.max(1,Math.min(2500,end-Date.now())),'ready-timeout',false,'readiness');
     }catch(error){
      if(policy==='delta-results')await this.validateDeltaReadOnlyRetry(error);
      if(!(error instanceof AccountTabError)||!['ready-timeout','injection-failed'].includes(error.reason))throw error;
      if(error.reason==='ready-timeout')increment('probeTimeouts');
      this.documentId=undefined;
      const remaining=end-Date.now();if(remaining<=0)break;
      await pause(Math.min(100,remaining),this.signal);continue;
     }
     // A document can disappear between the metadata read and this read-only
     // probe. No form action has run; re-observe within the same deadline.
     if(results.length===0){
      await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);continue;
     }
     if(results.length!==1||!results[0]?.documentId)throw new AccountTabError('injection-failed',undefined,undefined,{point:'readiness',kind:results.length!==1?'multiple-results':'missing-document',native:'none'});
     // A browser can resolve tabs.update before replacing the current document,
     // without exposing pendingUrl. A requested navigation must not adopt it.
     if(results[0].documentId===previousDocument){
      readinessCause='pending-navigation';
      await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);continue;
     }
     if(results[0].result==='untrusted')throw new AccountTabError('contract-unobserved');
     if(results[0].result!=='ready'&&results[0].result!=='loading')throw new AccountTabError('injection-failed',undefined,undefined,{point:'readiness',kind:'invalid-readiness',native:'none'});
     increment(results[0].result==='ready'?'readyResults':'loadingResults');
     this.documentId=results[0].documentId;
     if(this.initializedDocument!==this.documentId){this.initializedDocument=this.documentId;this.initializationCount=0;}
     const initializers=this.initialize?(Array.isArray(this.initialize)?this.initialize:[this.initialize]):[];
     if(this.initializationCount<initializers.length){
      // This initializer can only receive source/install, never credentials.
      // Try once per document; losing this read-only race must not close the tab.
      const initialize=initializers[this.initializationCount++]!;readinessCause='initializer-pending';
      try{
       const initialized=await this.bounded(this.api.scripting.executeScript({target:{tabId:this.id,documentIds:[this.documentId]},injectImmediately:true,world:'MAIN',func:initialize,args:[this.source,'install']}),Math.max(1,Math.min(2500,end-Date.now())),'injection-failed',false,'initializer');
       if(initialized.length!==1||initialized[0]?.result===undefined||initialized[0].documentId!==this.documentId)throw new AccountTabError('injection-failed');
      }catch(error){
       this.documentId=undefined;
       if(policy==='delta-results')await this.validateDeltaReadOnlyRetry(error);
       if(!(error instanceof AccountTabError)||!['injection-failed','ready-timeout'].includes(error.reason))throw error;
       // Re-read metadata/readiness before adopting the page for later actions.
       await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);continue;
      }
     }
     if(this.initializationCount<initializers.length)continue;
     if(results[0].result==='ready')return;
     readinessCause='document-loading';this.documentId=undefined;
    }
    await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);
   }
   throw new AccountTabError('ready-timeout');
  }catch(error){readiness.elapsedMs=Math.max(0,Date.now()-began);if(!this.human)await this.close();if(error instanceof AccountTabError&&error.reason==='ready-timeout')throw new AccountTabError('ready-timeout',readinessCause,readiness);throw error;}
 }
 // Neither observation operation adopts a document or closes a healthy tab.
 async readUnitedFlightObservation(phase:'outbound'|'return'):Promise<unknown>{return this.unitedObservation(phase,'read',1500);}
 async snapshotUnitedFlightObservation(phase:'outbound'|'return',remainingMs:number):Promise<unknown>{return this.unitedObservation(phase,'snapshot',Math.min(1000,Math.max(1,remainingMs)));}
 private async unitedObservation(phase:'outbound'|'return',action:'read'|'snapshot',timeout:number):Promise<unknown>{
  const documentId=this.documentId;
  if(this.source!=='united'||!documentId||this.signal.aborted||this.closing)return null;
  try{
   const results=await this.bounded(this.api.scripting.executeScript({target:{tabId:this.id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:unitedFlightObserver,args:['united',action,phase]}),timeout,'injection-failed',false);
   return !this.signal.aborted&&!this.closing&&this.documentId===documentId&&results.length===1&&results[0]?.documentId===documentId?results[0].result??null:null;
  }catch{return null;}
 }
 async run<T,A extends unknown[]>(world:'MAIN'|'ISOLATED',func:(...args:A)=>T|Promise<T>,...args:A):Promise<T> {
  if(this.signal.aborted||this.closing)throw new AccountTabError('cancelled');
  if(!this.documentId)throw new AccountTabError('injection-failed',undefined,undefined,{point:'run',kind:'missing-document',native:'none'});
  while(args.length&&args[args.length-1]===undefined)args.pop();
  const results=await this.bounded(this.api.scripting.executeScript<T>({target:{tabId:this.id,documentIds:[this.documentId]},injectImmediately:true,world,func,args}),6000,'injection-failed',true,'run');
  if(results.length!==1||results[0]?.result===undefined||results[0].documentId!==this.documentId){
   const kind=results.length===0?'empty-results':results.length!==1?'multiple-results':results[0]?.result===undefined?'missing-result':'document-mismatch';
   if(!this.human)await this.close();throw new AccountTabError('injection-failed',undefined,undefined,{point:'run',kind,native:'none'});
  }
  return results[0].result;
 }
 close():Promise<void>{
  this.api.tabs.onUpdated?.removeListener(this.humanUpdate);this.human=false;this.humanInstallAgain=false;
  this.signal.removeEventListener('abort',this.abort);this.documentId=undefined;
  return this.closing??=(async()=>{
   try{await this.api.tabs.remove(this.id);}catch{
    const remaining=await this.api.tabs.get(this.id).catch(()=>undefined);
    if(remaining)throw new AccountTabError('browser-required');
   }
  })();
 }
}
