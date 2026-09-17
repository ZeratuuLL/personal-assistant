import {buildMarriottDirectResultsUrl,buildMarriottRequestedUrl,matchesMarriottRequestedUrl,type MarriottPublicQuery} from './marriott-public-query.js';
import {marriottPublicPricePage} from './marriott-public-price-page.js';
import {validMarriottPublicSelection,validMarriottPublicPricePage,type MarriottPublicSelection,type MarriottPublicPricePage} from './marriott-public-price-protocol.js';
import {validMarriottNativeSearchPageResult,type MarriottNativeSearchPageResult} from './marriott-native-search-protocol.js';
import {hotelStaticCachePage,type HotelStaticCachePageResult} from './static-cache-page.js';
import {staticCacheConfigurations} from './static-cache-protocol.js';
import {hotelDiscoveryPage as hotelDiscoveryPageV1,type HotelEntryPageResult as LegacyEntryPageResult} from './discovery-page-v1.js';
import {hotelDiscoveryPage,type HotelEntryPageResult} from './discovery-page.js';
import {discoveryEntries as legacyDiscoveryEntries} from './discovery-protocol-v1.js';
import {discoveryEntries,discoveryBytes,validHotelEntryPageResult,type HotelDiscoverySource} from './discovery-protocol.js';
import {hiltonNativeAccount,hiltonNativeConfig,type HiltonNativeResult} from './native-account.js';
import {hiltonObservationPage} from './observation-page.js';
import type {HiltonObservationPageResult,HiltonObservationStay} from './observation-protocol.js';
import {hiltonDocument,hiltonPage,type HiltonInspection} from './page.js';
import type {HotelAccountStage,HotelBrowserFailure} from './protocol.js';
import {marriottDestinationPage} from './marriott-destination-page.js';
import {validMarriottDestinationPageResult,type MarriottDestinationPageResult,type MarriottDestinationDiagnostic,type MarriottDestinationDiagnosticReason,type MarriottDestinationFailureContext} from './marriott-destination-protocol.js';
export const hiltonLoginURL='https://www.hilton.com/en/hilton-honors/login/';
// Account checks start in the previously observed SDK application.
export const hiltonHomeURL=hiltonLoginURL;
export interface HotelTab {active?:boolean;id?:number;windowId?:number;openerTabId?:number;url?:string;pendingUrl?:string;status?:string}
export interface HotelSender {id?:string;url?:string;origin?:string;frameId?:number;documentId?:string;tab?:HotelTab}
export type HotelMessageListener=(message:unknown,sender:HotelSender,reply:(value:unknown)=>void)=>boolean|void;
export interface HotelBrowserApi {
 permissions:{contains(options:{permissions:string[];origins:string[]}):Promise<boolean>};
 windows:{getAll(options:{windowTypes:['normal']}):Promise<{id?:number;type?:string}[]>;update(id:number,options:{focused:true}):Promise<unknown>};
 tabs:{onCreated:{addListener(callback:(tab:HotelTab)=>void):void;removeListener(callback:(tab:HotelTab)=>void):void};create(options:{windowId:number;url:string;active:false}):Promise<HotelTab>;update(id:number,options:{url?:string;active?:true}):Promise<HotelTab>;query(options:Record<string,never>):Promise<HotelTab[]>;get(id:number):Promise<HotelTab>;remove(id:number):Promise<void>};
 scripting:{executeScript<T>(options:{target:{tabId:number;documentIds?:string[]};injectImmediately:true;world:'MAIN'|'ISOLATED';func:(...args:any[])=>T|Promise<T>;args:any[]}):Promise<{result?:T;documentId?:string}[]>};
 runtime:{id:string;getURL(path:string):string;onMessage:{addListener(callback:HotelMessageListener):void;removeListener(callback:HotelMessageListener):void}};
}
export function hotelEntryDocument(source:HotelDiscoverySource):'ready'|'loading'|'untrusted' {
 const origin=source==='marriott'?'https://www.marriott.com':source==='hyatt'?'https://www.hyatt.com':null;
 if(!origin||location.origin!==origin)return 'untrusted';
 return document.readyState==='interactive'||document.readyState==='complete'?'ready':'loading';
}
export interface HotelActivationPin {documentId:string;href:string}
export interface HotelActivationSample {pin:HotelActivationPin;read:HotelEntryPageResult;visibility:'visible'|'hidden'}
export interface HotelActivationCleanup {restoration:'restored'|'user-switched'|'prior-tab-unavailable'|null;cleanupComplete:boolean}
// A separate tiny read leaves the serialized discovery collector unchanged.
export function hotelHyattVisibility(href:string):'visible'|'hidden'|'untrusted'{
 if(location.origin!=='https://www.hyatt.com'||location.href!==href)return 'untrusted';
 return document.visibilityState==='visible'?'visible':document.visibilityState==='hidden'?'hidden':'untrusted';
}
export class HotelFlowError extends Error {constructor(readonly reason:HotelBrowserFailure,readonly stage?:HotelAccountStage){super(reason);}}
export class MarriottDestinationFlowError extends HotelFlowError {constructor(readonly diagnostic:MarriottDestinationDiagnostic){super('site-changed');}}
export function hotelPause(ms:number,signal:AbortSignal):Promise<void>{return hotelBounded(new Promise(resolve=>setTimeout(resolve,ms)),ms+1000,signal);}
export async function hotelBounded<T>(operation:Promise<T>,ms:number,signal?:AbortSignal):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;let abort=()=>{};
 try{return await Promise.race([operation,new Promise<never>((_,reject)=>{abort=()=>reject(new HotelFlowError('cancelled'));timer=setTimeout(()=>reject(new HotelFlowError('timeout')),Math.max(1,ms));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();})]);}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
export class HotelTabs {
 private readonly owned=new Set<number>();
 private readonly pending=new Set<Promise<unknown>>();
 private hyattActivation:{id:number;priorId:number;windowId:number;activation:Promise<HotelTab>;restoration?:Promise<HotelTab>}|undefined;
 private hyattCleanup:Promise<HotelActivationCleanup>|undefined;
 private closing=false;
 private windowId:number|undefined;
 private readonly nativeDocuments=new Set<string>();
 private humanNativeChecks=0;
 private readonly created=(tab:HotelTab)=>{if(Number.isInteger(tab.id)&&this.owned.has(tab.openerTabId??-1)){this.owned.add(tab.id!);if(this.closing)void this.api.tabs.remove(tab.id!).catch(()=>{});}};
 constructor(readonly api:HotelBrowserApi,readonly signal:AbortSignal,readonly entrySource:'hilton'|HotelDiscoverySource='hilton',private readonly legacyEntry=false,private readonly borrowedMarriottTabId?:number){
  if(borrowedMarriottTabId!==undefined&&(entrySource!=='marriott'||!Number.isSafeInteger(borrowedMarriottTabId)||borrowedMarriottTabId<1||borrowedMarriottTabId>2147483647))throw new HotelFlowError('site-changed');
  if(borrowedMarriottTabId===undefined)api.tabs.onCreated.addListener(this.created);
 }
 private marriottTarget(id:number):boolean{return this.owned.has(id)||this.borrowedMarriottTabId===id;}
 private async permission():Promise<void>{
  this.check();
  if(!await hotelBounded(this.api.permissions.contains({permissions:['scripting'],origins:[this.entrySource==='hilton'?'https://www.hilton.com/*':new URL(discoveryEntries[this.entrySource]).origin+'/*']}),5000,this.signal))throw new HotelFlowError('permission-required');
 }

 async initialize():Promise<void>{
  await this.permission();if(this.borrowedMarriottTabId!==undefined)return;
  const normal=(await hotelBounded(this.api.windows.getAll({windowTypes:['normal']}),5000,this.signal)).find(window=>window.type==='normal'&&Number.isInteger(window.id));
  if(!normal)throw new HotelFlowError('browser-required');this.windowId=normal.id;
 }
 check():void{if(this.signal.aborted||this.closing)throw new HotelFlowError('cancelled');}
 async open(kind:'home'|'confirmation',nonce?:string):Promise<number>{
  this.check();if(this.borrowedMarriottTabId!==undefined)throw new HotelFlowError('site-changed');if(this.windowId===undefined)throw new HotelFlowError('browser-required');
  if(kind==='confirmation'&&(this.entrySource!=='hilton'||!/^[a-f0-9]{64}$/.test(nonce??'')))throw new HotelFlowError('site-changed');
  const id=await this.openOwnedBlank();
  if(kind==='home')await this.navigate(id,'home');
  return id;
 }
 private async openOwnedBlank():Promise<number>{
  this.check();if(this.borrowedMarriottTabId!==undefined||this.windowId===undefined)throw new HotelFlowError('site-changed');
  // Register a blank tab before it can create any opener descendants.
  const opening=this.api.tabs.create({windowId:this.windowId,url:'about:blank',active:false}).then(async tab=>{
   if(!Number.isInteger(tab.id))throw new HotelFlowError('browser-required');
   this.owned.add(tab.id!);if(this.closing){await this.api.tabs.remove(tab.id!);throw new HotelFlowError('cancelled');}return tab.id!;
  });
  this.pending.add(opening);void opening.finally(()=>this.pending.delete(opening)).catch(()=>{});
  const id=await hotelBounded(opening,5000,this.signal);this.check();
  return id;
 }
 async openMarriottResults(query:MarriottPublicQuery):Promise<number>{
  this.check();const href=buildMarriottDirectResultsUrl(query);
  if(this.entrySource!=='marriott'||this.borrowedMarriottTabId!==undefined||!href)throw new HotelFlowError('site-changed');
  const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:href}),5000,this.signal);this.check();return id;
 }
 async navigate(id:number,kind:'home'|'login'|'search-entry'):Promise<void>{
  this.check();if(!this.owned.has(id))throw new HotelFlowError('site-changed');
  if(this.entrySource!=='hilton'){
   if(kind!=='home')throw new HotelFlowError('site-changed');
   await hotelBounded(this.api.tabs.update(id,{url:(this.legacyEntry?legacyDiscoveryEntries:discoveryEntries)[this.entrySource]}),5000,this.signal);return;
  }
  if(kind==='login'){
   const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
   let current:URL|undefined;try{current=new URL(tab.url??'');}catch{}
   // Preserve the loaded form and any website-selected forward destination.
   if(!tab.pendingUrl&&current?.origin==='https://www.hilton.com'&&current.pathname==='/en/hilton-honors/login/')return;
  }
  await hotelBounded(this.api.tabs.update(id,{url:kind==='home'?hiltonHomeURL:kind==='login'?hiltonLoginURL:'https://www.hilton.com/en/locations/usa/florida/miami/'}),5000,this.signal);
 }
 async confirmation(id:number,nonce:string):Promise<void>{this.check();if(this.entrySource!=='hilton'||!this.owned.has(id)||!/^[a-f0-9]{64}$/.test(nonce))throw new HotelFlowError('site-changed');await hotelBounded(this.api.tabs.update(id,{url:this.api.runtime.getURL('connect.html')+'?nonce='+nonce}),5000,this.signal);await this.show(id);}
 async show(id:number):Promise<void>{this.check();if(this.entrySource!=='hilton'||!this.owned.has(id))throw new HotelFlowError('site-changed');const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();if(!Number.isInteger(tab.windowId))throw new HotelFlowError('cancelled');await hotelBounded(this.api.tabs.update(id,{active:true}),5000,this.signal);this.check();await hotelBounded(this.api.windows.update(tab.windowId!,{focused:true}),5000,this.signal);}
 async inspect(id:number,options:{human?:boolean}={}):Promise<HiltonInspection>{
  this.check();if(this.entrySource!=='hilton'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  let tab:HotelTab;try{tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);}catch(error){if(error instanceof HotelFlowError)throw error;throw new HotelFlowError('cancelled');}
  if(tab.pendingUrl||tab.url==='about:blank'||(!tab.url&&tab.status!=='complete'))return {state:'pending',stage:'document-changing'};
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let origin='';try{origin=new URL(tab.url??'').origin;}catch{}
  if(origin!=='https://www.hilton.com')throw new HotelFlowError('site-changed','origin-mismatch');
  let nativeAttempted=false;
  const changed=():HiltonInspection=>nativeAttempted&&!options.human?{state:'site-changed',stage:'native-session-changed'}:{state:'pending',stage:'document-changing'};
  try{
   const discovery=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
   const document=discovery.length===1?discovery[0]:undefined;
   if(!document?.documentId||!['ready','loading'].includes(document.result??''))throw new HotelFlowError('site-changed','document-discovery');
   if(document.result==='loading')return {state:'pending',stage:'document-changing'};
   this.check();const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
   if(current.pendingUrl||current.url!==tab.url)return {state:'pending',stage:'document-changing'};
   const results=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[document.documentId]},injectImmediately:true,world:'MAIN',func:hiltonPage,args:[]}),4500,this.signal);
   this.check();if(results.length!==1||results[0]?.documentId!==document.documentId||!results[0].result)throw new HotelFlowError('site-changed','document-discovery');
   let inspection=results[0].result;
   if(inspection.state==='pending'&&['sdk-missing','sdk-missing-login-app','sdk-missing-login-page','sdk-missing-app-shell'].includes(inspection.stage)){
    const native=await this.nativeInspect(id,document.documentId,inspection,options.human===true);
    nativeAttempted=native.attempted;inspection=native.inspection;
    if(!['pending','signed-out','authenticated'].includes(inspection.state))return inspection;
   }
   const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();if(after.pendingUrl||after.url!==tab.url)return changed();
   // Re-probe the document ID: a same-URL reload can also invalidate the result.
   const final=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[document.documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
   if(final.length!==1||final[0]?.documentId!==document.documentId||final[0].result!=='ready')return changed();
   return inspection;
  }catch(error){
   if(error instanceof HotelFlowError)throw error;
   if(nativeAttempted)return {state:'network-error',stage:'native-request-failed'};
   // A lost document during human navigation is retried with a fresh origin/ID.
   return {state:'pending',stage:'scripting-failure'};
  }
 }
 private async nativeInspect(id:number,documentId:string,original:HiltonInspection,human:boolean):Promise<HiltonNativeResult>{
  const passive=(inspection:HiltonInspection):HiltonNativeResult=>({inspection,attempted:false});
  if(human&&this.nativeDocuments.has(documentId))return passive({state:'pending',stage:'native-awaiting-login'});
  if(human&&this.humanNativeChecks>=2)return passive({state:'pending',stage:'native-human-check-limit'});
  const config=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:hiltonNativeConfig,args:[]}),2500,this.signal);
  this.check();
  const configuration=config.length===1?config[0]:undefined;
  if(configuration?.documentId!==documentId)throw new HotelFlowError('site-changed','document-discovery');
  if(configuration.result==='pending')return passive({state:'pending',stage:'native-config-pending'});
  if(configuration.result==='unsupported')return passive(human?original:{state:'site-changed',stage:'native-config-unsupported'});
  if(configuration.result!=='auth'&&configuration.result!=='search')throw new HotelFlowError('site-changed','document-discovery');
  let read:{result?:HiltonNativeResult;documentId?:string}[];
  try{read=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonNativeAccount,args:[configuration.result]}),18000,this.signal);}
  catch(error){
   // The request may already have reached Hilton. Never replay an unknown result.
   if(error instanceof HotelFlowError){if(error.reason==='timeout')throw new HotelFlowError('timeout','native-request-failed');throw error;}
   throw new HotelFlowError('network-error','native-request-failed');
  }
  this.check();
  const response=read.length===1?read[0]:undefined;
  if(response?.documentId!==documentId||!response.result||typeof response.result.attempted!=='boolean')throw new HotelFlowError('site-changed','document-discovery');
  if(response.result.attempted){this.nativeDocuments.add(documentId);if(human)this.humanNativeChecks++;}
  return response.result;
 }
 // Observation-only document pinning; no generic script/navigation primitive.
 async searchDocument(id:number,expected?:string):Promise<string>{
  this.check();if(this.entrySource!=='hilton'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  let url:URL;try{url=new URL(tab.url??'');}catch{throw new HotelFlowError('site-changed');}
  if(tab.pendingUrl||url.origin!=='https://www.hilton.com'||!['/en/locations/usa/florida/miami/','/en/search/'].includes(url.pathname))throw new HotelFlowError('site-changed');
  const found=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected]}:{})},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
  this.check();if(found.length!==1||!found[0]?.documentId||found[0].result!=='ready'||expected&&found[0].documentId!==expected)throw new HotelFlowError('site-changed');
  return found[0].documentId;
 }
 async observeSearch(id:number,documentId:string,stay:HiltonObservationStay,member:string,deadline:number):Promise<HiltonObservationPageResult>{
  await this.searchDocument(id,documentId);this.check();
  const pending=this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:hiltonObservationPage,args:[stay,member,deadline]});
  try{
   const found=await hotelBounded(pending,deadline-Date.now(),this.signal);this.check();
   if(found.length!==1||found[0]?.documentId!==documentId||!found[0]?.result)return {outcome:'capture-unavailable',evidence:null};
   await this.searchDocument(id,documentId);return found[0].result;
  }catch(error){if(error instanceof HotelFlowError&&['cancelled','timeout'].includes(error.reason))throw error;return {outcome:'capture-unavailable',evidence:null};}
 }
 // Fixed recovery pin: only owned top-level Hilton documents, with a stricter
 // login-path requirement whenever credentials or the login observer are used.
 async recoveryDocument(id:number,expected?:string,login=true):Promise<string|null>{
  this.check();if(this.entrySource!=='hilton'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  let tab:HotelTab;try{tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);}catch(error){if(error instanceof HotelFlowError)throw error;throw new HotelFlowError('cancelled');}
  if(tab.pendingUrl||tab.url==='about:blank'||!tab.url&&tab.status!=='complete')return null;
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let url:URL;try{url=new URL(tab.url??'');}catch{throw new HotelFlowError('site-changed');}
  if(url.origin!=='https://www.hilton.com'||url.username||url.password)throw new HotelFlowError('site-changed','origin-mismatch');
  if(login&&url.pathname!=='/en/hilton-honors/login/')throw new HotelFlowError('site-changed');
  const found=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected]}:{})},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
  this.check();const document=found.length===1?found[0]:undefined;
  if(!document?.documentId||expected&&expected!==document.documentId||!['ready','loading'].includes(document.result??''))throw new HotelFlowError('site-changed','document-discovery');
  if(document.result==='loading')return null;
  const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  return !after.pendingUrl&&after.url===tab.url?document.documentId:null;
 }
 async freshLoginDocument(id:number,previous:string,deadline:number):Promise<string>{
  // navigate('login') intentionally preserves an existing form. This separate
  // operation must issue navigation and witness a new committed document ID.
  const current=await this.recoveryDocument(id,undefined,false);
  await hotelBounded(this.api.tabs.update(id,{url:hiltonLoginURL}),Math.min(5000,deadline-Date.now()),this.signal);
  while(Date.now()<deadline){
   const fresh=await this.recoveryDocument(id);
   if(fresh&&fresh!==previous&&fresh!==current)return fresh;
   await hotelPause(150,this.signal);
  }
  throw new HotelFlowError('timeout');
 }
 // Fixed developer cache read. Never expose a general script/URL primitive.
 async readStaticCache(id:number):Promise<HotelStaticCachePageResult|{state:HotelEntryPageResult['state'];files:[]}>{
  this.check();if((this.entrySource!=='hyatt'&&this.entrySource!=='marriott')||!this.owned.has(id))throw new HotelFlowError('site-changed');
  const source=this.entrySource,configuration=staticCacheConfigurations[source];
  const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(tab.pendingUrl||tab.url==='about:blank'||(!tab.url&&tab.status!=='complete'))return {state:'pending',files:[]};
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let entry:URL;try{entry=new URL(tab.url??'');}catch{throw new HotelFlowError('site-changed');}
  if(entry.origin!==configuration.origin||entry.username||entry.password)throw new HotelFlowError('site-changed');
  const found=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:[source]}),2500,this.signal);
  this.check();const doc=found.length===1?found[0]:undefined;
  if(!doc?.documentId||!['ready','loading'].includes(doc.result??''))throw new HotelFlowError('site-changed');
  if(doc.result==='loading')return {state:'pending',files:[]};
  const inspect=async()=>{
   const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[doc.documentId!]},injectImmediately:true,world:'ISOLATED',func:hotelDiscoveryPage,args:[source]}),4000,this.signal);
   this.check();const read=reads.length===1?reads[0]:undefined;if(!read||read.documentId!==doc.documentId||!read.result)throw new HotelFlowError('site-changed');
   return read.result;
  };
  const before=await inspect();if(before.state!=='ready')return {state:before.state,files:[]};
  const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(current.pendingUrl||current.url!==tab.url)throw new HotelFlowError('site-changed');
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[doc.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelStaticCachePage,args:[configuration.urls,configuration.origin,configuration.pageTimeoutMs]}),34000,this.signal);
  this.check();if(reads.length!==1||reads[0]?.documentId!==doc.documentId||!reads[0].result)throw new HotelFlowError('site-changed');
  const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(after.pendingUrl||after.url!==tab.url)throw new HotelFlowError('site-changed');
  const final=await inspect();
  // A post-read navigation/pending state must never cause another cache attempt.
  if(final.state==='pending')throw new HotelFlowError('site-changed');
  if(final.state!=='ready')return {state:final.state,files:[]};
  return reads[0].result;
 }
 async marriottDestinationDocument(id:number,expected?:{documentId:string;href:string},stage:'initial-pin'|'pre-fill-pin'|'final-pin'='initial-pin'):Promise<{documentId:string;href:string}|null>{
  const failure=(reason:MarriottDestinationDiagnosticReason)=>new MarriottDestinationFlowError({stage,reason});
  try{
  this.check();if(this.entrySource!=='marriott'||!this.marriottTarget(id))throw failure('document-unavailable');
  const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(tab.pendingUrl||tab.url==='about:blank'||!tab.url&&tab.status!=='complete'){
   if(expected)throw failure('document-not-ready');return null;
  }
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let url:URL;try{url=new URL(tab.url??'');}catch{throw failure('origin-mismatch');}
  if(url.origin!=='https://www.marriott.com'||url.username||url.password)throw failure('origin-mismatch');
  if(expected&&tab.url!==expected.href)throw failure('url-changed');
  let reads:{result?:string;documentId?:string}[];
  try{reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['marriott']}),2500,this.signal);}
  catch(error){if(error instanceof HotelFlowError)throw error;throw failure('script-failed');}
  this.check();const read=reads.length===1?reads[0]:undefined;
  if(!read?.documentId)throw failure('document-unavailable');
  if(expected&&read.documentId!==expected.documentId)throw failure('document-changed');
  if(read.result==='untrusted')throw failure('origin-mismatch');
  if(!['ready','loading'].includes(read.result??''))throw failure('document-unavailable');
  if(read.result==='loading'){if(expected)throw failure('document-not-ready');return null;}
  const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(after.pendingUrl||after.url!==tab.url){if(expected)throw failure(after.pendingUrl?'document-not-ready':'url-changed');return null;}
  return {documentId:read.documentId,href:tab.url!};
  }catch(error){if(error instanceof HotelFlowError)throw error;throw failure('document-unavailable');}
 }
 async observeMarriottDestination(id:number,pin:{documentId:string;href:string},destination:string,deadline:number):Promise<MarriottDestinationPageResult>{
  this.check();if(!this.owned.has(id))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'pre-fill-pin');this.check();
  let reads:{result?:MarriottDestinationPageResult;documentId?:string}[];
  try{reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottDestinationPage as (destination:string,href:string,deadline:number)=>Promise<MarriottDestinationPageResult>,args:[destination,pin.href,deadline]}),Math.min(22000,deadline-Date.now()),this.signal);}
  catch(error){if(error instanceof HotelFlowError)throw error;throw new MarriottDestinationFlowError({stage:'page-execution',reason:'script-failed'});}
  this.check();
  if(reads.length!==1||!reads[0]?.documentId)throw new MarriottDestinationFlowError({stage:'page-execution',reason:'document-unavailable'});
  if(reads[0].documentId!==pin.documentId)throw new MarriottDestinationFlowError({stage:'page-execution',reason:'document-changed'});
  if(!validMarriottDestinationPageResult(reads[0].result))throw new MarriottDestinationFlowError({stage:'result-validation',reason:'page-result-invalid'});
  if(['site-changed','access-denied','challenge','rate-limited'].includes(reads[0].result.outcome)&&reads[0].result.evidence===null)return reads[0].result;
  await this.marriottDestinationDocument(id,pin,'final-pin');return reads[0].result;
 }
 // Finite modes share the existing serialized privacy kernel. The submit
 // caller completes its original-document preflight before issuing this method.
 async marriottNativePage(id:number,pin:{documentId:string;href:string},destination:string,label:string,deadline:number,mode:'select'|'submit'):Promise<MarriottNativeSearchPageResult|null>{
  this.check();if(this.entrySource!=='marriott'||!this.marriottTarget(id))throw new HotelFlowError('site-changed');
  if(mode==='select')await this.marriottDestinationDocument(id,pin,'pre-fill-pin');
  let reads:{result?:MarriottNativeSearchPageResult;documentId?:string}[];
  try{reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottDestinationPage,args:[destination,pin.href,deadline,mode,label]}),Math.min(mode==='select'?24000:8000,deadline-Date.now()),this.signal);}
  catch(error){if(error instanceof HotelFlowError&&error.reason==='cancelled')throw error;if(mode==='submit')return null;throw new MarriottDestinationFlowError({stage:'page-execution',reason:'script-failed'});}
  this.check();
  // A missing acknowledgement says zero or one click, never that navigation
  // happened or that a second click is safe. Malformed replies fail strictly.
  if(mode==='submit'&&(reads.length===0||reads.length===1&&reads[0]?.result===undefined))return null;
  if(reads.length!==1||reads[0]?.documentId!==pin.documentId||!validMarriottNativeSearchPageResult(reads[0]?.result,mode))throw new MarriottDestinationFlowError({stage:'result-validation',reason:'page-result-invalid'});
  if(mode==='select')await this.marriottDestinationDocument(id,pin,'final-pin');
  return reads[0]!.result!;
 }
 async marriottPublicSelect(id:number,pin:HotelActivationPin,destination:string,deadline:number):Promise<MarriottPublicSelection>{
  this.check();if(this.entrySource!=='marriott'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'pre-fill-pin');
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottDestinationPage,args:[destination,pin.href,deadline,'public-select']}),Math.min(24000,deadline-Date.now()),this.signal);
  this.check();if(reads.length!==1||reads[0]?.documentId!==pin.documentId||!validMarriottPublicSelection(reads[0].result))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'final-pin');return reads[0].result;
 }
 async marriottRequestedNavigation(id:number,pin:HotelActivationPin,label:string,q:MarriottPublicQuery,deadline:number):Promise<string>{
  this.check();if(this.entrySource!=='marriott'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  const href=buildMarriottRequestedUrl(pin.href,label,q);if(!href)throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'final-pin');
  if(Date.now()>=deadline)throw new HotelFlowError('timeout');
  await hotelBounded(this.api.tabs.update(id,{url:href}),Math.min(5000,deadline-Date.now()),this.signal);this.check();return href;
 }
 async marriottPublicPrices(id:number,pin:HotelActivationPin,label:string,q:MarriottPublicQuery,limit:number,deadline:number):Promise<MarriottPublicPricePage>{
  this.check();if(this.entrySource!=='marriott'||!this.owned.has(id)||!matchesMarriottRequestedUrl(pin.href,label,q))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'final-pin');if(Date.now()>=deadline)throw new HotelFlowError('timeout');
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottPublicPricePage,args:[pin.href,q,label,limit]}),Math.min(6000,deadline-Date.now()),this.signal);
  this.check();if(Date.now()>=deadline)throw new HotelFlowError('timeout');
  if(reads.length!==1||reads[0]?.documentId!==pin.documentId||!validMarriottPublicPricePage(reads[0].result))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'final-pin');return reads[0].result;
 }
 async marriottFailureContext(id:number,pin:{documentId:string;href:string},deadline:number):Promise<MarriottDestinationFailureContext>{
  const pinChanged={},empty=(status:Exclude<MarriottDestinationFailureContext['status'],'captured'>):MarriottDestinationFailureContext=>({status,page:null});
  const checkBudget=()=>{if(Date.now()>=deadline)throw new HotelFlowError('timeout');this.check();};
  const read=async<T>(operation:()=>Promise<T>,limit:number):Promise<T>=>{
   checkBudget();const result=await hotelBounded(operation(),Math.min(limit,deadline-Date.now()),this.signal);checkBudget();return result;
  };
  const guard=async()=>{
   checkBudget();if(this.entrySource!=='marriott'||!this.marriottTarget(id))throw new Error('failure-context-unavailable');
   const before=await read(()=>this.api.tabs.get(id),2000);
   if(before.pendingUrl||before.url!==pin.href)throw pinChanged;
   const pins=await read(()=>this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['marriott']}),2500);
   const current=pins.length===1?pins[0]:undefined;
   if(current?.documentId&&current.documentId!==pin.documentId||current?.result==='untrusted')throw pinChanged;
   if(current?.documentId!==pin.documentId||current.result!=='ready')throw new Error('failure-context-pin-unavailable');
   const after=await read(()=>this.api.tabs.get(id),2000);
   if(after.pendingUrl||after.url!==pin.href)throw pinChanged;
  };
  try{
   await guard();
   // The original document is the sole execution target. No navigation,
   // re-pinning, or second destination interaction is allowed on this path.
   const reads=await read(()=>this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelDiscoveryPage,args:['marriott']}),4000);
   const snapshot=reads.length===1?reads[0]:undefined;
   if(snapshot?.documentId&&snapshot.documentId!==pin.documentId)throw pinChanged;
   await guard();
   if(snapshot?.documentId!==pin.documentId)return empty('read-failed');
   const context={status:'captured' as const,page:snapshot.result};
   if(discoveryBytes(context)>23*1024)return empty('omitted-size');
   if(!validHotelEntryPageResult(snapshot.result,'marriott')||snapshot.result.state==='site-changed')return empty('read-failed');
   return {status:'captured',page:snapshot.result};
  }catch(error){
   if(Date.now()>=deadline||error instanceof HotelFlowError&&error.reason==='timeout')return empty('timeout');
   return empty(error===pinChanged?'pin-changed':'read-failed');
  }
 }
 private async hyattActivationDocument(id:number,expected?:HotelActivationPin):Promise<HotelActivationPin|null>{
  this.check();if(this.entrySource!=='hyatt'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  const changed=():null=>{if(expected)throw new HotelFlowError('site-changed');return null;};
  const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(tab.pendingUrl||tab.url==='about:blank'||!tab.url&&tab.status!=='complete')return changed();
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let url:URL;try{url=new URL(tab.url??'');}catch{throw new HotelFlowError('site-changed');}
  if(url.origin!=='https://www.hyatt.com'||url.username||url.password||expected&&tab.url!==expected.href)throw new HotelFlowError('site-changed');
  let reads:{result?:string;documentId?:string}[];
  try{reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['hyatt']}),2500,this.signal);}
  catch(error){if(error instanceof HotelFlowError)throw error;throw new HotelFlowError('site-changed');}
  this.check();const read=reads.length===1?reads[0]:undefined;
  if(!read?.documentId||expected&&read.documentId!==expected.documentId||!['ready','loading'].includes(read.result??''))throw new HotelFlowError('site-changed');
  if(read.result==='loading')return changed();
  const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(current.pendingUrl||current.url!==tab.url)return changed();
  return {documentId:read.documentId,href:tab.url!};
 }
 async readHyattActivationSample(id:number,expected?:HotelActivationPin):Promise<HotelActivationSample|null>{
  const pin=await this.hyattActivationDocument(id,expected);if(!pin)return null;
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelDiscoveryPage,args:['hyatt']}),4000,this.signal);
  this.check();const read=reads.length===1?reads[0]:undefined;
  if(!read?.result||read.documentId!==pin.documentId)throw new HotelFlowError('site-changed');
  const visibility=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelHyattVisibility,args:[pin.href]}),2500,this.signal);
  this.check();const observed=visibility.length===1?visibility[0]:undefined;
  if(observed?.documentId!==pin.documentId||!['visible','hidden'].includes(observed.result??''))throw new HotelFlowError('site-changed');
  // The final guard is strict even during initial settling: never bind an older
  // collector result to a newly discovered document or a changed full href.
  await this.hyattActivationDocument(id,pin);
  return {pin,read:read.result,visibility:observed.result as 'visible'|'hidden'};
 }
 async activateHyattComparison(id:number,pin:HotelActivationPin):Promise<boolean>{
  this.check();if(this.entrySource!=='hyatt'||!this.owned.has(id)||this.hyattActivation)throw new HotelFlowError('site-changed');
  await this.hyattActivationDocument(id,pin);
  const all=await hotelBounded(this.api.tabs.query({}),2000,this.signal);this.check();
  const owned=all.find(tab=>tab.id===id),prior=all.filter(tab=>tab.windowId===this.windowId&&tab.active===true&&Number.isInteger(tab.id)&&!this.owned.has(tab.id!));
  if(!Number.isInteger(this.windowId)||!owned||owned.windowId!==this.windowId||owned.active!==false||prior.length!==1)return false;
  // Register the raw promise before waiting on a cancellable timeout race. Keep
  // it outside creation's pending set so a hung update cannot prevent removal.
  const activation=Promise.resolve().then(()=>this.api.tabs.update(id,{active:true}));
  this.hyattActivation={id,priorId:prior[0]!.id!,windowId:this.windowId!,activation};
  void activation.catch(()=>{});
  await hotelBounded(activation,5000,this.signal);this.check();return true;
 }
 finishHyattComparison():Promise<HotelActivationCleanup>{
  // There is exactly one cleanup owner; repeated callers cannot restore twice.
  return this.hyattCleanup??=this.finishHyattComparisonOnce();
 }
 private async finishHyattComparisonOnce():Promise<HotelActivationCleanup>{
  const deadline=Date.now()+10000,state=this.hyattActivation;
  let settled=true,restoration:HotelActivationCleanup['restoration']=null;
  if(state){
   try{await hotelBounded(state.activation.then(()=>{},()=>{}),3000);}catch{settled=false;}
   if(settled){
    const restoreDeadline=Math.min(deadline-4000,Date.now()+3000);
    try{
     const all=await hotelBounded(this.api.tabs.query({}),restoreDeadline-Date.now());
     const prior=all.find(tab=>tab.id===state.priorId),owned=all.find(tab=>tab.id===state.id);
     if(!prior||prior.windowId!==state.windowId)restoration='prior-tab-unavailable';
     else if(!owned||owned.windowId!==state.windowId||owned.active!==true||all.some(tab=>tab.windowId===state.windowId&&tab.active===true&&tab.id!==state.id))restoration='user-switched';
     else{
      if(Date.now()>=restoreDeadline)throw new HotelFlowError('timeout');
      const restoring=Promise.resolve().then(()=>this.api.tabs.update(state.priorId,{active:true}));
      state.restoration=restoring;void restoring.catch(()=>{});
      await hotelBounded(restoring,restoreDeadline-Date.now());restoration='restored';
     }
    }catch{settled=false;restoration=null;}
   }
  }
  const removed=await this.close(Math.max(1,deadline-Date.now()));
  return {restoration,cleanupComplete:settled&&removed};
 }
 async discoverEntry(id:number):Promise<HotelEntryPageResult>{return this.readDiscoveryEntry(id,hotelDiscoveryPage);}
 async discoverEntryLegacy(id:number):Promise<LegacyEntryPageResult>{return this.readDiscoveryEntry(id,hotelDiscoveryPageV1);}
 private async readDiscoveryEntry<T extends HotelEntryPageResult|LegacyEntryPageResult>(id:number,inspect:(source:'marriott'|'hyatt')=>T):Promise<T>{
  this.check();if(this.entrySource==='hilton'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  const pending={state:'pending',evidence:null} as T;
  const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(tab.pendingUrl||tab.url==='about:blank'||(!tab.url&&tab.status!=='complete'))return pending;
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let origin='';try{origin=new URL(tab.url??'').origin;}catch{}
  if(origin!==new URL(discoveryEntries[this.entrySource]).origin)throw new HotelFlowError('site-changed');
  const found=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:[this.entrySource]}),2500,this.signal);
  const doc=found.length===1?found[0]:undefined;
  if(!doc?.documentId||!['ready','loading'].includes(doc.result??''))throw new HotelFlowError('site-changed');
  if(doc.result==='loading')return pending;
  const read=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[doc.documentId]},injectImmediately:true,world:'ISOLATED',func:inspect,args:[this.entrySource]}),4000,this.signal);
  this.check();if(read.length!==1||read[0]?.documentId!==doc.documentId||!read[0].result)throw new HotelFlowError('site-changed');
  const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(current.pendingUrl||current.url!==tab.url)return pending;
  const final=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[doc.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:[this.entrySource]}),2500,this.signal);
  if(final.length!==1||final[0]?.documentId!==doc.documentId||final[0].result!=='ready')return pending;
  return read[0].result;
 }
 async close(timeoutMs=10000):Promise<boolean>{
  this.closing=true;
  if(this.borrowedMarriottTabId!==undefined)return this.owned.size===0&&this.pending.size===0;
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
  })(),timeoutMs);}catch{return false;}
 }
}
