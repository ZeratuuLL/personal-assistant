import {ihgDirectResultsUrl} from './ihg-direct-results-query.js';
import type {IhgSearchFormQuery} from './ihg-search-page.js';
import {findIhgHumanOwnership,saveIhgHumanOwnership,saveIhgSessionAnchor,pruneIhgSessionAnchor,currentIhgHumanOwnership,includeIhgOwnedTab,clearIhgHumanOwnership,trackIhgHumanTabCreated,isIhgStaleAnchor,ihgStaleAnchorUnchanged,IhgOwnershipError,type IhgHumanOwnership,type IhgStaleAnchor} from './ihg-human-ownership.js';
import {ihgHomeURL,ihgAccountDocument,ihgAccountPage,validIhgAccountPageResult,ihgSiteInactiveIdentity,type IhgAccountInspection,type IhgAccountPageResult} from './ihg-account-page.js';
import {hyattRoomQuotesUrl,type HyattRoomQuotesQuery} from './hyatt-room-quotes-protocol.js';
import {classifyMarriottPriceUrlChange,marriottPublicPriceUrlsEquivalent,type MarriottPriceUrlChange} from './marriott-price-url-change.js';
import {hyattPublicResultsUrl,type HyattPublicQuery} from './hyatt-public-query.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
import {hyattAccountPage,validHyattAccountPageResult,hyattAccountReasonStage,hyattAccountReasonRetry,hyattAccountAnomalyDelayMs,type HyattAccountPageResult} from './hyatt-account-page.js';
import {hyattAccountUrl,hyattAccountRoute,hyattLoyaltyUrl} from './hyatt-account-protocol.js';
import {hyattAccountOverviewUrl} from './hyatt-bootstrap-protocol.js';
import {hyattRecoveryPage} from './hyatt-recovery-page.js';
import {hyattTraditionalLoginUrl,type HyattLoginPinReason} from './hyatt-recovery-protocol.js';
import type {AccountProof} from './protocol.js';
import type {HyattAccountInspection,HyattRecoveryPin} from './hyatt-recovery-flow.js';
import {buildMarriottDirectResultsUrl,buildMarriottRequestedUrl,matchesMarriottRequestedUrl,type MarriottPublicQuery} from './marriott-public-query.js';
import {marriottPublicPricePage} from './marriott-public-price-page.js';
import {marriottRateLinkHref} from './marriott-rate-link-page.js';
import {marriottPublicStaticShellCandidate,validMarriottPublicSelection,validMarriottPublicPricePage,validMarriottPriceHints,type MarriottPublicSelection,type MarriottPublicPricePage,type MarriottPriceReadDiagnostic,type MarriottPricePageRead,type MarriottPriceInitialRead,type MarriottPriceExecutionPart,type MarriottInjectionObservation} from './marriott-public-price-protocol.js';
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
import {hiltonDocument,hiltonDocumentComplete,hiltonPage,hiltonLoginShape,type HiltonInspection,type HiltonLoginShapeEvidence} from './page.js';
import {hotelAccountStages} from './protocol.js';
import type {HotelAccountFailure,HotelAccountRequest,HotelAccountStage,HiltonLoginObservation,HiltonLoginObservationRow,HiltonLoginGap} from './protocol.js';
import {marriottDestinationPage} from './marriott-destination-page.js';
import {validMarriottDestinationPageResult,type MarriottDestinationPageResult,type MarriottDestinationDiagnostic,type MarriottDestinationDiagnosticReason,type MarriottDestinationFailureContext} from './marriott-destination-protocol.js';
export const hiltonLoginURL='https://www.hilton.com/en/hilton-honors/login/';
// Account checks start on Hilton's authenticated account application. A signed-
// out visit may redirect to hiltonLoginURL; deliberate login and recovery keep
// using that separate fixed URL.
export const hiltonHomeURL='https://www.hilton.com/en/hilton-honors/guest/my-account/';
export type MarriottDestinationDocumentObservation='pending-navigation'|'document-loading'|'awaiting-stability'|'tab-unavailable';
export type HyattResponseObservation={state:'pending'}|{state:'traditional';pin:HyattRecoveryPin}|{state:'departed';documentId:string;href:string};
export interface HotelTab {active?:boolean;id?:number;windowId?:number;openerTabId?:number;url?:string;pendingUrl?:string;status?:string}
export interface HotelWindow {id?:number;type?:string;focused?:boolean;state?:string;tabs?:HotelTab[]}
export interface HotelSender {id?:string;url?:string;origin?:string;frameId?:number;documentId?:string;tab?:HotelTab}
export type HotelMessageListener=(message:unknown,sender:HotelSender,reply:(value:unknown)=>void)=>boolean|void;
export interface HotelBrowserApi {
 alarms?:{create(name:string,options:{when:number}):Promise<void>;clear(name:string):Promise<boolean>;onAlarm:{addListener(callback:(alarm:{name:string})=>void):void;removeListener(callback:(alarm:{name:string})=>void):void}};
 storage?:{local:{get(key:string):Promise<Record<string,unknown>>;set(value:Record<string,unknown>):Promise<void>};session:{get(key:string):Promise<Record<string,unknown>>;set(value:Record<string,unknown>):Promise<void>}};
 permissions:{contains(options:{permissions:string[];origins:string[]}):Promise<boolean>};
 windows:{getAll(options:{windowTypes:['normal']}):Promise<HotelWindow[]>;update(id:number,options:{focused:true}):Promise<unknown>;create?(options:{url:'about:blank';focused:false;state:'minimized'|'normal';type:'normal'}):Promise<HotelWindow>;remove?(id:number):Promise<void>};
 tabs:{onCreated:{addListener(callback:(tab:HotelTab)=>void):void;removeListener(callback:(tab:HotelTab)=>void):void};onUpdated?:{addListener(callback:(id:number,change:Record<string,unknown>,tab:HotelTab)=>void):void;removeListener(callback:(id:number,change:Record<string,unknown>,tab:HotelTab)=>void):void};onRemoved?:{addListener(callback:(id:number)=>void):void;removeListener(callback:(id:number)=>void):void};create(options:{windowId:number;url:string;active:false}):Promise<HotelTab>;update(id:number,options:{url?:string;active?:true}):Promise<HotelTab>;query(options:Record<string,never>|{windowId:number}):Promise<HotelTab[]>;get(id:number):Promise<HotelTab>;remove(id:number):Promise<void>};
 scripting:{executeScript<T>(options:{target:{tabId:number;documentIds?:string[];frameIds?:number[]};injectImmediately:true;world:'MAIN'|'ISOLATED';func:(...args:any[])=>T|Promise<T>;args:any[]}):Promise<{result?:T;documentId?:string}[]>};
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
export class HotelFlowError extends Error {constructor(readonly reason:HotelAccountFailure,readonly stage?:HotelAccountStage){super(reason);}}
export class MarriottDestinationFlowError extends HotelFlowError {constructor(readonly diagnostic:MarriottDestinationDiagnostic,readonly urlChange:MarriottPriceUrlChange|null=null){super('site-changed');}}
export class MarriottPriceInjectionFlowError extends HotelFlowError {constructor(readonly observation:MarriottInjectionObservation,readonly replacementPin?:HotelActivationPin){super('site-changed');}}
export function hotelPause(ms:number,signal:AbortSignal):Promise<void>{return hotelBounded(new Promise(resolve=>setTimeout(resolve,ms)),ms+1000,signal);}
let hiltonStabilityAlarmSequence=0;
export async function hiltonStabilityPause(api:HotelBrowserApi,ms:number,signal:AbortSignal):Promise<void>{
 const alarms=api.alarms;if(!alarms)return hotelPause(ms,signal);
 const name=`hotel-hilton-stability-${Date.now()}-${++hiltonStabilityAlarmSequence}`;
 let wake=()=>{},timer:ReturnType<typeof setTimeout>|undefined,scheduled=false;
 const fired=new Promise<void>(resolve=>{wake=resolve;});
 const listener=(alarm:{name:string})=>{if(alarm.name===name)wake();};
 alarms.onAlarm.addListener(listener);
 try{
  await alarms.create(name,{when:Date.now()+ms});scheduled=true;
  await hotelBounded(Promise.race([fired,new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);})]),ms+1000,signal);
 }finally{
  clearTimeout(timer);alarms.onAlarm.removeListener(listener);if(scheduled)await alarms.clear(name);
 }
}
export async function hotelBounded<T>(operation:Promise<T>,ms:number,signal?:AbortSignal):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;let abort=()=>{};
 try{return await Promise.race([operation,new Promise<never>((_,reject)=>{abort=()=>reject(new HotelFlowError('cancelled'));timer=setTimeout(()=>reject(new HotelFlowError('timeout')),Math.max(1,ms));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();})]);}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
export class HotelTabs {
 private readonly owned=new Set<number>();
 private readonly pending=new Set<Promise<unknown>>();
 private hyattActivation:{id:number;priorId:number;windowId:number;activation:Promise<HotelTab>;restoration?:Promise<HotelTab>}|undefined;
 // Latest member-profile `profile: null` read (no value, only identity of the document).
 private hyattSignedOut:{id:number;href:string;documentId:string;at:number}|undefined;
 // Tabs whose one overview navigation by `inspectHyatt` was used in this phase.
 private readonly hyattOverviewNavigated=new Set<number>();
 private readonly hyattProfileBudget=new Map<number,{documentId:string;at:number;anomaly:boolean;stage:string;stopped:boolean}>();
 private hyattCleanup:Promise<HotelActivationCleanup>|undefined;
 private closing=false;
 private ihgHumanRecord:IhgHumanOwnership|undefined;
 private ihgRetained=false;
 private ihgSessionAnchor=false;
 // Snapshot of an untouched stale-generation anchor; never adopted or rewritten.
 private ihgStaleAnchor:IhgStaleAnchor|undefined;
 private ihgPinStage:HotelAccountStage='document-changing';
 private windowId:number|undefined;
 private hiltonWindowId:number|undefined;
 private readonly nativeDocuments=new Set<string>();
 private humanNativeChecks=0;
 private readonly loginRows:HiltonLoginObservationRow[]=[];
 private loginTraceTruncated=false;
 private loginDocument:string|undefined;
 private loginEpoch=0;
 private loginObservedAt=0;
 private readonly marriottUpdateRevisions=new Map<number,number>();
 private readonly marriottUpdateWaiters=new Map<number,Set<()=>void>>();
 private marriottListeners=false;
 private readonly hiltonUpdateRevisions=new Map<number,number>();
 private readonly hiltonUpdateWaiters=new Map<number,Set<()=>void>>();
 private hiltonListeners=false;
 private readonly ihgUpdateRevisions=new Map<number,number>();
 private readonly ihgUpdateWaiters=new Map<number,Set<()=>void>>();
 private ihgListeners=false;
 private readonly created=(tab:HotelTab)=>{if(Number.isInteger(tab.id)&&this.owned.has(tab.openerTabId??-1)){this.owned.add(tab.id!);if(this.closing){void this.api.tabs.remove(tab.id!).catch(()=>{});return;}if(this.entrySource==='ihg'){void trackIhgHumanTabCreated(this.api,tab).catch(()=>{});return;}}};
 private readonly marriottUpdated=(id:number)=>{this.marriottWake(id);};
 private readonly marriottRemoved=(id:number)=>{this.marriottWake(id);};
 private readonly hiltonUpdated=(id:number)=>{this.hiltonWake(id);};
 private readonly hiltonRemoved=(id:number)=>{this.hiltonWake(id);};
 private readonly ihgUpdated=(id:number)=>{this.ihgWake(id);};
 private readonly ihgRemoved=(id:number)=>{this.ihgWake(id);};
 constructor(readonly api:HotelBrowserApi,readonly signal:AbortSignal,readonly entrySource:'hilton'|'ihg'|HotelDiscoverySource='hilton',private readonly legacyEntry=false,private readonly borrowedMarriottTabId?:number,private readonly hiltonWindowMode:'minimized'|'normal'|'existing'='existing'){
  if(borrowedMarriottTabId!==undefined&&(entrySource!=='marriott'||!Number.isSafeInteger(borrowedMarriottTabId)||borrowedMarriottTabId<1||borrowedMarriottTabId>2147483647))throw new HotelFlowError('site-changed');
  if(borrowedMarriottTabId===undefined)api.tabs.onCreated.addListener(this.created);
  if(entrySource==='marriott'&&(api.tabs.onUpdated||api.tabs.onRemoved)){api.tabs.onUpdated?.addListener(this.marriottUpdated);api.tabs.onRemoved?.addListener(this.marriottRemoved);this.marriottListeners=true;}
  if(entrySource==='hilton'&&(api.tabs.onUpdated||api.tabs.onRemoved)){api.tabs.onUpdated?.addListener(this.hiltonUpdated);api.tabs.onRemoved?.addListener(this.hiltonRemoved);this.hiltonListeners=true;}
  if(entrySource==='ihg'&&(api.tabs.onUpdated||api.tabs.onRemoved)){api.tabs.onUpdated?.addListener(this.ihgUpdated);api.tabs.onRemoved?.addListener(this.ihgRemoved);this.ihgListeners=true;}
 }
 private marriottTarget(id:number):boolean{return this.owned.has(id)||this.borrowedMarriottTabId===id;}
 private marriottWake(id:number):void{
  if(!this.marriottTarget(id))return;
  this.marriottUpdateRevisions.set(id,(this.marriottUpdateRevisions.get(id)??0)+1);
  for(const wake of this.marriottUpdateWaiters.get(id)??[])wake();
 }
 private releaseMarriottListeners():void{
  if(!this.marriottListeners)return;
  this.api.tabs.onUpdated?.removeListener(this.marriottUpdated);this.api.tabs.onRemoved?.removeListener(this.marriottRemoved);this.marriottListeners=false;
  for(const waiters of this.marriottUpdateWaiters.values())for(const wake of waiters)wake();
 }
 private hiltonWake(id:number):void{
  if(!this.owned.has(id))return;
  this.hiltonUpdateRevisions.set(id,(this.hiltonUpdateRevisions.get(id)??0)+1);
  for(const wake of this.hiltonUpdateWaiters.get(id)??[])wake();
 }
 private releaseHiltonListeners():void{
  if(!this.hiltonListeners)return;
  this.api.tabs.onUpdated?.removeListener(this.hiltonUpdated);this.api.tabs.onRemoved?.removeListener(this.hiltonRemoved);this.hiltonListeners=false;
  for(const waiters of this.hiltonUpdateWaiters.values())for(const wake of waiters)wake();
 }
 private async waitForHiltonUpdate(id:number,after:number,ms:number):Promise<number>{
  this.check();if(this.entrySource!=='hilton'||!this.owned.has(id)||!Number.isSafeInteger(after)||after<0||!Number.isFinite(ms)||ms<=0)throw new HotelFlowError('site-changed');
  const current=()=>this.hiltonUpdateRevisions.get(id)??0;if(current()!==after)return current();
  let timer:ReturnType<typeof setTimeout>|undefined,wake=()=>{},abort=()=>{};
  try{
   await new Promise<void>((resolve,reject)=>{
    let settled=false;const finish=()=>{if(settled)return;settled=true;resolve();};wake=finish;abort=()=>{if(settled)return;settled=true;reject(new HotelFlowError('cancelled'));};
    const waiters=this.hiltonUpdateWaiters.get(id)??new Set<()=>void>();waiters.add(wake);this.hiltonUpdateWaiters.set(id,waiters);
    timer=setTimeout(finish,Math.max(1,ms));this.signal.addEventListener('abort',abort,{once:true});if(this.signal.aborted)abort();
    if(current()!==after)finish();
   });
  }finally{
   clearTimeout(timer);this.signal.removeEventListener('abort',abort);const waiters=this.hiltonUpdateWaiters.get(id);waiters?.delete(wake);if(waiters?.size===0)this.hiltonUpdateWaiters.delete(id);
  }
  this.check();return current();
 }
 private ihgWake(id:number):void{
  if(!this.owned.has(id))return;
  this.ihgUpdateRevisions.set(id,(this.ihgUpdateRevisions.get(id)??0)+1);
  for(const wake of this.ihgUpdateWaiters.get(id)??[])wake();
 }
 private releaseIhgListeners():void{
  if(!this.ihgListeners)return;
  this.api.tabs.onUpdated?.removeListener(this.ihgUpdated);this.api.tabs.onRemoved?.removeListener(this.ihgRemoved);this.ihgListeners=false;
  for(const waiters of this.ihgUpdateWaiters.values())for(const wake of waiters)wake();
 }
 ihgUpdateRevision(id:number):number{
  this.check();if(this.entrySource!=='ihg'||!this.owned.has(id))throw new HotelFlowError('site-changed');return this.ihgUpdateRevisions.get(id)??0;
 }
 async waitForIhgUpdate(id:number,after:number,ms:number):Promise<number>{
  this.check();if(this.entrySource!=='ihg'||!this.owned.has(id)||!Number.isSafeInteger(after)||after<0||!Number.isFinite(ms)||ms<=0)throw new HotelFlowError('site-changed');
  const current=()=>this.ihgUpdateRevisions.get(id)??0;if(current()!==after)return current();
  let timer:ReturnType<typeof setTimeout>|undefined,wake=()=>{},abort=()=>{};
  try{
   await new Promise<void>((resolve,reject)=>{
    let settled=false;const finish=()=>{if(settled)return;settled=true;resolve();};wake=finish;abort=()=>{if(settled)return;settled=true;reject(new HotelFlowError('cancelled'));};
    const waiters=this.ihgUpdateWaiters.get(id)??new Set<()=>void>();waiters.add(wake);this.ihgUpdateWaiters.set(id,waiters);
    timer=setTimeout(finish,Math.max(1,ms));this.signal.addEventListener('abort',abort,{once:true});if(this.signal.aborted)abort();
    if(current()!==after)finish();
   });
  }finally{
   clearTimeout(timer);this.signal.removeEventListener('abort',abort);const waiters=this.ihgUpdateWaiters.get(id);waiters?.delete(wake);if(waiters?.size===0)this.ihgUpdateWaiters.delete(id);
  }
  this.check();return current();
 }
 marriottUpdateRevision(id:number):number{
  this.check();if(this.entrySource!=='marriott'||!this.marriottTarget(id))throw new HotelFlowError('site-changed');return this.marriottUpdateRevisions.get(id)??0;
 }
 async waitForMarriottUpdate(id:number,after:number,ms:number):Promise<number>{
  this.check();if(this.entrySource!=='marriott'||!this.marriottTarget(id)||!Number.isSafeInteger(after)||after<0||!Number.isFinite(ms)||ms<=0)throw new HotelFlowError('site-changed');
  const current=()=>this.marriottUpdateRevisions.get(id)??0;if(current()!==after)return current();
  let timer:ReturnType<typeof setTimeout>|undefined,wake=()=>{},abort=()=>{};
  try{
   await new Promise<void>((resolve,reject)=>{
    let settled=false;const finish=()=>{if(settled)return;settled=true;resolve();};wake=finish;abort=()=>{if(settled)return;settled=true;reject(new HotelFlowError('cancelled'));};
    const waiters=this.marriottUpdateWaiters.get(id)??new Set<()=>void>();waiters.add(wake);this.marriottUpdateWaiters.set(id,waiters);
    timer=setTimeout(finish,Math.max(1,ms));this.signal.addEventListener('abort',abort,{once:true});if(this.signal.aborted)abort();
    if(current()!==after)finish();
   });
  }finally{
   clearTimeout(timer);this.signal.removeEventListener('abort',abort);const waiters=this.marriottUpdateWaiters.get(id);waiters?.delete(wake);if(waiters?.size===0)this.marriottUpdateWaiters.delete(id);
  }
  this.check();return current();
 }
 private observeHiltonLogin(documentId:string,evidence:HiltonLoginShapeEvidence):void{
  if(this.entrySource!=='hilton')return;
  const now=Date.now(),first=this.loginRows.length===0,replacement=this.loginDocument!==undefined&&this.loginDocument!==documentId;
  if(this.loginDocument===undefined||replacement){this.loginEpoch++;this.loginDocument=documentId;}
  const transition=first?'initial':replacement?'replacement':'same-document';
  const elapsed=first?0:Math.max(0,now-this.loginObservedAt);
  const gap:HiltonLoginGap=first?'initial':elapsed<1000?'lt1s':elapsed<5000?'lt5s':'gte5s';
  const row:HiltonLoginObservationRow={epoch:this.loginEpoch,transition,shape:evidence.shape,submit:evidence.submit,settled:evidence.settled,gap};
  const previous=this.loginRows.at(-1);
  if(previous&&previous.epoch===row.epoch&&previous.shape===row.shape&&previous.submit===row.submit&&previous.settled===row.settled)return;
  if(this.loginRows.length>=12){this.loginTraceTruncated=true;return;}
  this.loginRows.push(row);this.loginObservedAt=now;
 }
 get loginObservation():HiltonLoginObservation{return {version:1,rows:this.loginRows.map(row=>({...row})),truncated:this.loginTraceTruncated};}
 private permissionOptions():{permissions:string[];origins:string[]}{
  return {permissions:['scripting'],origins:[this.entrySource==='hilton'?'https://www.hilton.com/*':this.entrySource==='ihg'?'https://www.ihg.com/*':new URL(discoveryEntries[this.entrySource]).origin+'/*']};
 }
 private async permissionGranted():Promise<boolean>{
  this.check();return hotelBounded(this.api.permissions.contains(this.permissionOptions()),5000,this.signal);
 }
 private async permission():Promise<void>{
  if(!await this.permissionGranted())throw new HotelFlowError('permission-required');
 }
 private async findWindow():Promise<void>{
  if(this.borrowedMarriottTabId!==undefined)return;
  const normal=(await hotelBounded(this.api.windows.getAll({windowTypes:['normal']}),5000,this.signal)).find(window=>window.type==='normal'&&Number.isInteger(window.id));
  if(!normal)throw new HotelFlowError('browser-required');this.windowId=normal.id;
 }

 async initialize():Promise<void>{
  await this.permission();await this.findWindow();
 }
 async initializeInteractivePermission():Promise<void>{
  if(this.entrySource!=='ihg'||this.borrowedMarriottTabId!==undefined)throw new HotelFlowError('site-changed');
  await this.findWindow();if(await this.permissionGranted())return;
  const id=await this.openOwnedBlank(),url=this.api.runtime.getURL('sites.html')+'?source=ihg';
  type Choice='granted'|'denied'|'closed';
  let choose:(choice:Choice)=>void=()=>{},settled=false;
  const choice=new Promise<Choice>(resolve=>{choose=value=>{if(!settled){settled=true;resolve(value);}};});
  const listener:HotelMessageListener=(message,sender)=>{
   if(sender.id!==this.api.runtime.id||sender.tab?.id!==id||sender.url!==url||sender.origin!=='chrome-extension://'+this.api.runtime.id||sender.frameId!==0||!message||typeof message!=='object'||Array.isArray(message))return;
   const value=message as Record<string,unknown>,keys=Object.keys(value);
   if(keys.length===3&&keys.includes('type')&&keys.includes('source')&&keys.includes('granted')&&value.type==='hotel-site-permission-result'&&value.source==='ihg'&&typeof value.granted==='boolean')choose(value.granted?'granted':'denied');
  };
  this.api.runtime.onMessage.addListener(listener);
  const watching=new AbortController();
  const observed=(async():Promise<Choice>=>{
   while(!watching.signal.aborted){
    await hotelPause(250,watching.signal);
    try{await this.api.tabs.get(id);}catch(error){
     if(error instanceof Error&&error.message===`No tab with id: ${id}.`)return 'closed';
     throw error;
    }
    if(await this.permissionGranted())return 'granted';
   }
   throw new HotelFlowError('cancelled');
  })();
  void observed.catch(()=>{});
  let outcome:Choice|undefined,failure:unknown;
  try{
   await hotelBounded(this.api.tabs.update(id,{url}),5000,this.signal);await this.show(id);
   outcome=await hotelBounded(Promise.race([choice,observed]),15*60*1000,this.signal);
  }catch(error){failure=error;}
  finally{
   watching.abort();this.api.runtime.onMessage.removeListener(listener);
   const cleanup=await this.closeOwned(id);
   if(cleanup==='failed')failure=new HotelFlowError('cleanup-failed');
   else if(outcome==='granted'&&cleanup==='already-closed')failure=new HotelFlowError('cancelled','site-permission-page-closed');
  }
  if(failure)throw failure;
  if(outcome==='closed')throw new HotelFlowError('cancelled','site-permission-page-closed');
  if(outcome==='denied')throw new HotelFlowError('permission-required','site-permission-denied');
  this.check();await this.permission();
 }
 check():void{if(this.signal.aborted||this.closing)throw new HotelFlowError('cancelled');}
 async open(kind:'home'|'confirmation',nonce?:string):Promise<number>{
  this.check();if(this.borrowedMarriottTabId!==undefined)throw new HotelFlowError('site-changed');if(this.windowId===undefined)throw new HotelFlowError('browser-required');
  if(kind==='confirmation'&&(!['hilton','ihg'].includes(this.entrySource)||!/^[a-f0-9]{64}$/.test(nonce??'')))throw new HotelFlowError('site-changed');
  const id=await this.openOwnedBlank();
  if(kind==='home')await this.navigate(id,'home');
  return id;
 }
 async openMarriottHome():Promise<number>{
  this.check();
  if(this.entrySource!=='marriott'||this.borrowedMarriottTabId!==undefined)throw new HotelFlowError('site-changed');
  return this.openOwnedMarriott(discoveryEntries.marriott);
 }
 async openMarriottLogin():Promise<number>{
  this.check();if(this.entrySource!=='marriott'||this.borrowedMarriottTabId!==undefined)throw new HotelFlowError('site-changed');
  return this.openOwnedMarriott('https://www.marriott.com/sign-in.mi');
 }
 private async openOwnedMarriott(href:string):Promise<number>{
  this.check();
  if(this.entrySource!=='marriott'||this.borrowedMarriottTabId!==undefined||this.windowId===undefined)throw new HotelFlowError('site-changed');
  let url:URL;
  try{url=new URL(href);}catch{throw new HotelFlowError('site-changed');}
  if(url.origin!=='https://www.marriott.com'||!(href===discoveryEntries.marriott||url.pathname==='/search/findHotels.mi'||url.pathname==='/sign-in.mi'))throw new HotelFlowError('site-changed');
  // Register ownership while the tab is still blank, then perform exactly one
  // fixed provider navigation. This matches the extension's ordinary owned-tab
  // lifecycle and keeps descendants and cleanup attributable to this request.
  const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:href}),5000,this.signal);this.check();return id;
 }
 private async openOwnedBlank():Promise<number>{
  this.check();if(this.borrowedMarriottTabId!==undefined||this.windowId===undefined)throw new HotelFlowError('site-changed');
  if(this.entrySource==='hilton'&&this.hiltonWindowMode!=='existing'&&this.api.windows.create&&this.api.windows.remove){
   const opening=this.api.windows.create({url:'about:blank',focused:false,state:this.hiltonWindowMode,type:'normal'}).then(async window=>{
    const tab=window.tabs?.length===1?window.tabs[0]:undefined,windowId=window.id,tabId=tab?.id;
    if(!Number.isInteger(windowId)||!Number.isInteger(tabId)||tab?.windowId!==windowId)throw new HotelFlowError('browser-required');
    this.hiltonWindowId=windowId!;this.owned.add(tabId!);
    if(this.closing){
     await this.api.windows.remove!(windowId!);this.hiltonWindowId=undefined;this.owned.delete(tabId!);
     throw new HotelFlowError('cancelled');
    }
    return tabId!;
   });
   this.pending.add(opening);void opening.finally(()=>this.pending.delete(opening)).catch(()=>{});
   const id=await hotelBounded(opening,5000,this.signal);this.check();return id;
  }
  // Register a blank tab before it can create any opener descendants.
  const opening=this.api.tabs.create({windowId:this.windowId,url:'about:blank',active:false}).then(async tab=>{
   if(!Number.isInteger(tab.id))throw new HotelFlowError('browser-required');
   this.owned.add(tab.id!);if(this.closing){await this.api.tabs.remove(tab.id!);throw new HotelFlowError('cancelled');}
   if(this.entrySource==='ihg'&&this.ihgHumanRecord)await includeIhgOwnedTab(this.api,this.ihgHumanRecord,tab.id!);return tab.id!;
  });
  this.pending.add(opening);void opening.finally(()=>this.pending.delete(opening)).catch(()=>{});
  const id=await hotelBounded(opening,5000,this.signal);this.check();
  return id;
 }
 private async closeOwned(id:number):Promise<'removed'|'already-closed'|'failed'>{
  if(!this.owned.has(id))return 'failed';
  try{await hotelBounded(this.api.tabs.get(id),2000);}
  catch(error){
   if(!(error instanceof Error&&error.message===`No tab with id: ${id}.`))return 'failed';
   this.owned.delete(id);return 'already-closed';
  }
  try{await hotelBounded(this.api.tabs.remove(id),5000);}catch{return 'failed';}
  try{await hotelBounded(this.api.tabs.get(id),2000);return 'failed';}
  catch(error){
   if(!(error instanceof Error&&error.message===`No tab with id: ${id}.`))return 'failed';
   this.owned.delete(id);return 'removed';
  }
 }
 // Developer diagnostic caller only; no ordinary capability dispatches here.
 async openIhgDirectResults(query:IhgSearchFormQuery):Promise<number>{
  this.check();const href=ihgDirectResultsUrl(query);
  if(this.entrySource!=='ihg'||this.borrowedMarriottTabId!==undefined||!href)throw new HotelFlowError('site-changed');
  const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:href}),5000,this.signal);this.check();return id;
 }
 async openHyattResults(query:HyattPublicQuery):Promise<number>{
  this.check();const href=hyattPublicResultsUrl(query);
  if(this.entrySource!=='hyatt'||this.borrowedMarriottTabId!==undefined||!href)throw new HotelFlowError('site-changed');
  const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:href}),5000,this.signal);this.check();return id;
 }
 async openHyattRooms(query:HyattRoomQuotesQuery):Promise<number>{
  this.check();const href=hyattRoomQuotesUrl(query);
  if(this.entrySource!=='hyatt'||this.borrowedMarriottTabId!==undefined||!href)throw new HotelFlowError('site-changed');
  const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:href}),5000,this.signal);this.check();return id;
 }
 async openMarriottResults(query:MarriottPublicQuery):Promise<number>{
  this.check();const href=buildMarriottDirectResultsUrl(query);
  if(this.entrySource!=='marriott'||this.borrowedMarriottTabId!==undefined||!href)throw new HotelFlowError('site-changed');
  return this.openOwnedMarriott(href);
 }
 async navigate(id:number,kind:'home'|'login'|'search-entry'):Promise<void>{
  this.check();if(!this.owned.has(id))throw new HotelFlowError('site-changed');
  if(this.entrySource==='ihg'){
   if(kind==='login'){await this.openIhgLogin(id);return;}
   if(kind!=='home')throw new HotelFlowError('site-changed');
   await hotelBounded(this.api.tabs.update(id,{url:ihgHomeURL}),5000,this.signal);return;
  }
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
 async confirmation(id:number,nonce:string):Promise<void>{this.check();if(!['hilton','ihg'].includes(this.entrySource)||!this.owned.has(id)||!/^[a-f0-9]{64}$/.test(nonce))throw new HotelFlowError('site-changed');await hotelBounded(this.api.tabs.update(id,{url:this.api.runtime.getURL('connect.html')+'?nonce='+nonce}),5000,this.signal);await this.show(id);}
 async show(id:number):Promise<void>{this.check();if(!['hilton','ihg','hyatt','marriott'].includes(this.entrySource)||!this.owned.has(id))throw new HotelFlowError('site-changed');
  // Showing a Hyatt tab to the human starts a new phase for its one overview navigation.
  this.hyattOverviewNavigated.delete(id);const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();if(!Number.isInteger(tab.windowId))throw new HotelFlowError('cancelled');await hotelBounded(this.api.tabs.update(id,{active:true}),5000,this.signal);this.check();await hotelBounded(this.api.windows.update(tab.windowId!,{focused:true}),5000,this.signal);}
 async inspect(id:number,options:{human?:boolean}={}):Promise<HiltonInspection>{
  if(this.entrySource==='ihg')return this.inspectIhg(id);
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
   const documentId=document.documentId;
   if(document.result==='loading')return {state:'pending',stage:'document-changing'};
   this.check();const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
   if(current.pendingUrl||current.url!==tab.url)return {state:'pending',stage:'document-changing'};
   const results=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:hiltonPage,args:[]}),4500,this.signal);
   this.check();if(results.length!==1||results[0]?.documentId!==documentId||!results[0].result)throw new HotelFlowError('site-changed','document-discovery');
   let inspection=results[0].result;
   if(inspection.state==='pending'&&['sdk-missing','sdk-missing-login-app','sdk-missing-login-page','sdk-missing-app-shell'].includes(inspection.stage)){
    const sdkInspection=inspection;
    const native=await this.nativeInspect(id,documentId,inspection,options.human===true);
    nativeAttempted=native.attempted;
    // Absence of JS-readable metadata is not positive signed-out evidence. Keep
    // the finite SDK stage so callers stop as unknown instead of authorizing
    // Keychain access or a visible human-login fallback.
   inspection=!native.attempted&&native.inspection.state==='pending'&&native.inspection.stage==='native-session-missing'?sdkInspection:native.inspection;
   if(!['pending','signed-out','authenticated'].includes(inspection.state))return inspection;
  }
   if(inspection.state==='pending'&&inspection.stage==='sdk-missing-login-app'){
    const sample=async():Promise<HiltonInspection|{state:'eligible';shape:'identifier-only'|'combined'|'password-only'}>=>{
     this.check();const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
     if(current.pendingUrl||current.url!==tab.url)return {state:'pending',stage:'document-changing'};
     const guard=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
     if(guard.length!==1||guard[0]?.documentId!==documentId||guard[0].result!=='ready')return {state:'pending',stage:'document-changing'};
     const [accountRows,evidenceRows]=await Promise.all([
      hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:hiltonPage,args:[]}),4500,this.signal),
      hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:hiltonLoginShape,args:[]}),2500,this.signal)
     ]);
     const account=accountRows.length===1&&accountRows[0]?.documentId===documentId?accountRows[0].result:undefined;
     const evidence=evidenceRows.length===1&&evidenceRows[0]?.documentId===documentId?evidenceRows[0].result:undefined;
     if(!account||!evidence)return {state:'pending',stage:'document-changing'};
     this.observeHiltonLogin(documentId,evidence);
     if(evidence.shape==='access-denied')return {state:'access-denied'};
     if(evidence.shape==='challenge')return {state:'challenge',stage:'sdk-missing-login-challenge'};
     if(account.state!=='pending'||account.stage!=='sdk-missing-login-app')return account;
     const shape=evidence.shape;
     return evidence.settled&&(shape==='identifier-only'||shape==='combined'||shape==='password-only')?{state:'eligible',shape}:{state:'pending',stage:'sdk-missing-login-app'};
    };
    // The first counted sample is deliberately delayed from the initial pin;
    // the second must remain the same complete document and URL.
    await hiltonStabilityPause(this.api,3000,this.signal);const first=await sample();
    if(first.state!=='eligible')return first;
    await hiltonStabilityPause(this.api,1500,this.signal);const second=await sample();
    if(second.state!=='eligible')return second;
    if(second.shape!==first.shape)return {state:'pending',stage:'sdk-missing-login-app'};
    inspection={state:'signed-out',stage:second.shape==='identifier-only'?'sdk-missing-stable-identifier-form':second.shape==='password-only'?'sdk-missing-stable-password-form':'sdk-missing-stable-login-form'};
   }
   // SDK `false` with visible sign-in evidence (a header "Sign In" may render
   // before the SDK settles) is signed-out only after two further samples, 1.5 s
   // and then 3 s later, each of the same committed URL and the same complete
   // document reading the same branch. An authenticated sample becomes the
   // inspection; uncertain samples retain a finite reason (nothing carries over).
   // Either way the final URL/document check below still runs.
   if(inspection.state==='signed-out'&&(inspection.stage==='sdk-false-password-field'||inspection.stage==='sdk-false-signin-control')){
    const branch=inspection.stage;
    const pending=(stage:HotelAccountStage):HiltonInspection=>({state:'pending',stage});
    const sample=async():Promise<HiltonInspection>=>{
     this.check();const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
     if(current.pendingUrl||current.url!==tab.url)return pending('document-changing');
     const guard=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
     if(guard.length!==1||!guard[0]?.documentId)return pending('document-discovery');
     if(guard[0].documentId!==documentId||guard[0].result==='loading')return pending('document-changing');
     if(guard[0].result!=='ready')return pending('document-discovery');
     const complete=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonDocumentComplete,args:[]}),2500,this.signal);
     if(complete.length!==1||complete[0]?.documentId!==documentId)return pending('document-discovery');
     if(complete[0].result==='incomplete')return pending('sdk-false-document-incomplete');
     if(complete[0].result!=='complete')return pending('document-discovery');
     const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'MAIN',func:hiltonPage,args:[]}),4500,this.signal);this.check();
     const next=rows.length===1&&rows[0]?.documentId===documentId?rows[0].result:undefined;
     if(!next||!['pending','signed-out','authenticated','challenge','access-denied','site-changed','network-error'].includes(next.state))return pending('document-discovery');
     if(next.state!=='authenticated'&&next.stage!==undefined&&!hotelAccountStages.includes(next.stage))return pending('document-discovery');
     if(next.state==='pending'&&!hotelAccountStages.includes(next.stage))return pending('document-discovery');
     return next;
    };
    let stable=true;
    for(const delay of [1500,3000]){
     await hiltonStabilityPause(this.api,delay,this.signal);const next=await sample();
     if(next.state!=='signed-out'){inspection=next;stable=false;break;}
     if(next.stage!==branch){inspection=pending('sdk-false-branch-changed');stable=false;break;}
    }
    if(stable)inspection={state:'signed-out',stage:branch==='sdk-false-password-field'?'sdk-false-stable-password-field':'sdk-false-stable-signin-control'};
   }
   const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();if(after.pendingUrl||after.url!==tab.url)return changed();
   // Re-probe the document ID: a same-URL reload can also invalidate the result.
   const final=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);
   if(final.length!==1||final[0]?.documentId!==documentId||final[0].result!=='ready')return changed();
   return inspection;
  }catch(error){
   if(error instanceof HotelFlowError)throw error;
   if(nativeAttempted)return {state:'network-error',stage:'native-request-failed'};
   // A lost document during human navigation is retried with a fresh origin/ID.
   return {state:'pending',stage:'scripting-failure'};
  }
 }
 async openHyattAccount():Promise<number>{
  this.check();if(this.entrySource!=='hyatt')throw new HotelFlowError('site-changed');const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:hyattAccountUrl}),5000,this.signal);return id;
 }
 // Developer loyalty `account-structure` probe only: one owned tab, one fixed navigation.
 async openHyattLoyalty():Promise<number>{
  this.check();if(this.entrySource!=='hyatt')throw new HotelFlowError('site-changed');const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:hyattLoyaltyUrl}),5000,this.signal);return id;
 }
 // Developer overview probe only: one owned tab, one fixed navigation.
 async openHyattAccountOverview():Promise<number>{
  this.check();if(this.entrySource!=='hyatt')throw new HotelFlowError('site-changed');const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:hyattAccountOverviewUrl}),5000,this.signal);return id;
 }
 // Developer `login-route` probe only: one owned tab, one fixed navigation, no account read.
 async openHyattTraditional():Promise<number>{
  this.check();if(this.entrySource!=='hyatt')throw new HotelFlowError('site-changed');const id=await this.openOwnedBlank();
  await hotelBounded(this.api.tabs.update(id,{url:hyattTraditionalLoginUrl}),5000,this.signal);return id;
 }
 async navigateHyattTraditional(id:number,url:typeof hyattTraditionalLoginUrl):Promise<void>{
  this.check();if(this.entrySource!=='hyatt'||!this.owned.has(id)||url!==hyattTraditionalLoginUrl)throw new HotelFlowError('site-changed');
  // A new phase: the post-submission check may use its one overview navigation.
  this.hyattOverviewNavigated.delete(id);
  await hotelBounded(this.api.tabs.update(id,{url}),5000,this.signal);
 }
 // `onReason` (optional, diagnostics only) receives one fixed reason whenever a
 // pin is not produced. Acceptance, the null results and the throws are exactly
 // as without it; a throwing callback is ignored and never masks the original
 // error. Bounded timeouts and cancellation report no reason.
 async hyattRecoveryPin(id:number,expected?:HyattRecoveryPin,onReason?:(reason:HyattLoginPinReason)=>void):Promise<HyattRecoveryPin|null>{
  const report=(reason:HyattLoginPinReason)=>{try{onReason?.(reason);}catch{}};
  // Classifies a rejected URL only; nothing about it is returned.
  const routeReason=(raw:string|undefined):HyattLoginPinReason=>{
   if(!raw)return 'url-missing';let url:URL;try{url=new URL(raw);}catch{return 'url-invalid';}
   const canonical=new URL(hyattTraditionalLoginUrl);
   return url.origin!==canonical.origin?'origin-mismatch':url.pathname!==canonical.pathname?'path-mismatch':url.search!==canonical.search?'query-mismatch':url.hash?'fragment-present':'route-noncanonical';
  };
  this.check();if(this.entrySource!=='hyatt'||!this.owned.has(id))throw new HotelFlowError('site-changed');const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);
  if(tab.pendingUrl){report('navigation-pending');return null;}
  if(tab.url==='about:blank'){report('blank');return null;}
  if(!tab.url&&tab.status!=='complete'){report('url-missing');return null;}
  if(tab.url!==hyattTraditionalLoginUrl){report(routeReason(tab.url));return null;}
  let rows:Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>;
  try{rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[hyattTraditionalLoginUrl]}),2500,this.signal);}
  catch(error){if(!(error instanceof HotelFlowError))report('script-failed');throw error;}
  const row=rows.length===1?rows[0]:undefined;
  if(expected&&row?.documentId!==expected.documentId){report('document-changed');return null;}
  if(!row?.documentId||!['ready','loading'].includes(String(row.result))){report('document-unavailable');throw new HotelFlowError('site-changed');}
  if(row.result!=='ready'){report('document-loading');return null;}
  const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);if(current.pendingUrl||current.url!==hyattTraditionalLoginUrl){report('context-changed');return null;}return {documentId:row.documentId,href:hyattTraditionalLoginUrl};
 }
 // Passive post-submission observation of the one owned tab. It never navigates
 // or reads page content. In-flight, loading, unreadable or changing documents
 // are pending; a committed non-Hyatt origin fails closed. A departure is only
 // lifecycle evidence that cleanup will not abort a navigation, never login proof.
 async hyattResponseObservation(id:number):Promise<HyattResponseObservation>{
  this.check();if(this.entrySource!=='hyatt'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  const pending={state:'pending'} as const;
  const before=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(before.pendingUrl||!before.url||before.url==='about:blank')return pending;
  let url:URL;try{url=new URL(before.url);}catch{throw new HotelFlowError('site-changed');}
  if(url.origin!=='https://www.hyatt.com'||url.username||url.password)throw new HotelFlowError('site-changed');
  let row:{documentId?:string;result?:unknown}|undefined;
  try{const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[before.url]}),2500,this.signal);row=rows.length===1?rows[0]:undefined;}
  catch(error){if(this.signal.aborted)throw error;return pending;}
  this.check();if(typeof row?.documentId!=='string'||!row.documentId||row.result!=='ready')return pending;
  const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(after.pendingUrl||after.url!==before.url)return pending;
  if(before.url===hyattTraditionalLoginUrl)return {state:'traditional',pin:{documentId:row.documentId,href:hyattTraditionalLoginUrl}};
  return {state:'departed',documentId:row.documentId,href:before.url};
 }
 // v12 member-profile request budget for one pinned document, shared by every
 // inspectHyatt caller (recovery, bootstrap, human completion). A `stop` reason
 // allows no further GET for that document: terminal in automatic modes, pending
 // in human mode. A `once` anomaly allows one more GET at least 3 s later; a
 // second anomaly is a stop. Only a verified new document resets the budget.
 private hyattProfileGate(id:number,documentId:string,value:HyattAccountPageResult,human:boolean):HyattAccountInspection|undefined{
  const anomaly=value.state==='context-changed'||value.state==='ready'&&value.candidates.length===0;if(!anomaly)return;
  const stage=value.state==='context-changed'?hyattAccountReasonStage(value.reason):'account-labels-missing';
  const retry=value.state==='context-changed'?hyattAccountReasonRetry(value.reason):'once';if(retry==='retry')return;
  const prior=this.hyattProfileBudget.get(id),stop=retry==='stop'||prior?.documentId===documentId&&prior.anomaly;
  this.hyattProfileBudget.set(id,{documentId,at:Date.now(),anomaly:true,stage,stopped:stop});
  return stop&&!human?{state:'site-changed',stage}:{state:'pending',stage};
 }
 async inspectHyatt(id:number,expected:AccountProof,options:{human?:boolean}={}):Promise<HyattAccountInspection>{
  // A first `profile: null` read survives only into the immediately following
  // inspection, and only if that one is a valid null read of the same pinned
  // document. Every other path, including early pending returns and exceptions,
  // discards it.
  const previous=this.hyattSignedOut;this.hyattSignedOut=undefined;
  this.check();if(this.entrySource!=='hyatt'||!this.owned.has(id))throw new HotelFlowError('site-changed');const tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);
  if(tab.pendingUrl||tab.url==='about:blank'||!tab.url&&tab.status!=='complete')return {state:'pending',stage:'document-changing'};
  let url:URL;try{url=new URL(tab.url??'');}catch{return {state:'site-changed',stage:'route-changed'};}if(url.origin!=='https://www.hyatt.com')return {state:'site-changed',stage:'route-changed'};
  if(tab.url===hyattTraditionalLoginUrl){
   const pin=await this.hyattRecoveryPin(id);if(!pin)return {state:'pending',stage:'document-changing'};const rows=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'MAIN',func:hyattRecoveryPage,args:['inspect']}),3000,this.signal),row=rows.length===1?rows[0]:undefined;
   if(row?.documentId!==pin.documentId)return {state:'pending',stage:'document-changing'};if(row.result==='challenge')return {state:'challenge'};if(row.result==='access-denied')return {state:'access-denied'};if(row.result==='ready'||row.result==='credential-rejected')return {state:'signed-out'};return {state:'pending',stage:'login-form-unavailable'};
  }
  // Only the exact overview and exact sign-in routes are read. Any other Hyatt
  // route gets at most one fixed overview navigation per tab and phase (recorded
  // before the update); a further unrecognized route is a finite failure, never
  // signed-out. `navigateHyattTraditional` and `show` start a new phase.
  const route=hyattAccountRoute(tab.url);
  if(!route){
   if(this.hyattOverviewNavigated.has(id))return {state:'site-changed',stage:'account-route-unrecognized'};
   this.hyattOverviewNavigated.add(id);await hotelBounded(this.api.tabs.update(id,{url:hyattAccountUrl}),5000,this.signal);return {state:'pending',stage:'account-navigation'};
  }
  const href=tab.url!;
  const pins=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[href]}),2500,this.signal),pin=pins.length===1?pins[0]:undefined;
  if(!pin?.documentId||pin.result!=='ready')return {state:'pending',stage:'document-changing'};
  // v12: no member-profile GET for a stopped document, or within 3 s of its one anomaly.
  const budget=this.hyattProfileBudget.get(id);
  if(budget?.documentId===pin.documentId){
   if(budget.stopped)return options.human?{state:'pending',stage:budget.stage}:{state:'site-changed',stage:budget.stage};
   if(budget.anomaly&&Date.now()-budget.at<hyattAccountAnomalyDelayMs)return {state:'pending',stage:budget.stage};
  }
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'MAIN',func:hyattAccountPage,args:[href,expected.salt,route]}),8000,this.signal),row=reads.length===1?reads[0]:undefined;
  if(row?.documentId!==pin.documentId||!validHyattAccountPageResult(row.result))return {state:'site-changed',stage:'identity-invalid'};const value=row.result;
  // Recorded before the continuity checks: the GET already happened.
  const gated=this.hyattProfileGate(id,pin.documentId,value,options.human===true);
  // Continuity after the asynchronous read: the same tab must still be committed
  // at the same exact URL with no pending navigation, showing the same ready
  // document, before any observation counts. Otherwise the read is discarded
  // (the null history was already cleared on entry) without navigating.
  const committed=async()=>{const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();return !current.pendingUrl&&current.url===href;};
  if(!await committed())return {state:'pending',stage:'document-changing'};
  const repins=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[href]}),2500,this.signal),repin=repins.length===1?repins[0]:undefined;
  if(repin?.documentId!==pin.documentId||repin.result!=='ready'||!await committed())return {state:'pending',stage:'document-changing'};
  if(gated)return gated;
  // Signed-out needs a second uninterrupted explicit `profile: null` read of the
  // same pinned document at least 1 s after the first. A confirmed document stays
  // confirmed while it keeps reading null (recovery inspects twice per poll).
  if(value.state==='signed-out'){
   const now=Date.now();
   if(previous&&previous.id===id&&previous.href===href&&previous.documentId===pin.documentId){this.hyattSignedOut=previous;return now-previous.at>=1000?{state:'signed-out'}:{state:'pending',stage:'account-signed-out-unconfirmed'};}
   this.hyattSignedOut={id,href,documentId:pin.documentId,at:now};return {state:'pending',stage:'account-signed-out-unconfirmed'};
  }
  if(value.state==='challenge')return {state:'challenge'};if(value.state==='access-denied')return {state:'access-denied'};
  // Finite, value-free reason for a document that is not one exact identity:
  // the page's own reason stage, or a ready page without exact identity labels.
  if(value.state==='ready'&&value.candidates.length>1)return {state:'pending',stage:'identity-ambiguous'};
  if(value.state==='context-changed')return {state:'pending',stage:hyattAccountReasonStage(value.reason)};
  if(value.state!=='ready'||value.candidates.length!==1)return {state:'pending',stage:'account-labels-missing'};
  return {state:'authenticated',proof:{salt:expected.salt,identityDigest:value.candidates[0]!}};
 }
 get hasIhgHumanOwnership():boolean{return this.entrySource==='ihg'&&this.ihgRetained;}
 private async ihgOwnership<T>(operation:Promise<T>):Promise<T>{
  try{return await hotelBounded(operation,5000,this.signal);}catch(error){
   if(error instanceof IhgOwnershipError){if(error.stage!=='ihg-ownership-storage-failed')this.ihgRetained=true;throw new HotelFlowError('site-changed',error.stage);}
   if(error instanceof HotelFlowError)throw error;
   throw new HotelFlowError('site-changed','ihg-ownership-storage-failed');
  }
 }
 async openIhgAccount(request:HotelAccountRequest,options:{staleAnchor?:'ephemeral'}={}):Promise<number>{
  this.check();if(this.entrySource!=='ihg'||request.source!=='ihg')throw new HotelFlowError('site-changed');
  const record=await this.ihgOwnership(findIhgHumanOwnership(this.api,request,options));
  // A stale anchor stays untouched: none of its IDs join this owner, nothing is
  // retained, and the check proceeds in one fresh owned tab closed at cleanup.
  if(isIhgStaleAnchor(record)){this.ihgStaleAnchor=record;return this.open('home');}
  if(!record)return this.open('home');
  this.ihgHumanRecord=record;this.ihgRetained=true;
  this.ihgSessionAnchor=record.version===2&&record.kind==='session-anchor';
  const read=async(id:number):Promise<HotelTab|null>=>{
   try{return await hotelBounded(this.api.tabs.get(id),2000,this.signal);}catch(error){
    if(error instanceof Error&&error.message===`No tab with id: ${id}.`)return null;
    throw new HotelFlowError('site-changed','ihg-owned-tab-unavailable');
   }
  };
  const root=await read(record.root);this.check();
  if(!root){
   // Only a fixed Chrome no-such-tab result proves absence. Unknown API errors
   // cannot erase a record or authorize a fresh tab. Never query user tabs.
   const current=await this.ihgOwnership(currentIhgHumanOwnership(this.api,record));
   for(const id of current.owned)if(id!==record.root&&await read(id))throw new HotelFlowError('site-changed','ihg-owned-tab-unavailable');
   await this.ihgOwnership(clearIhgHumanOwnership(this.api,current));this.ihgHumanRecord=undefined;this.ihgRetained=false;
   throw new HotelFlowError('signed-out','ihg-owned-tab-unavailable');
  }
  if(root.id!==record.root||!Number.isInteger(root.windowId))throw new HotelFlowError('site-changed','ihg-owned-tab-unavailable');
  for(const id of record.owned)this.owned.add(id);
  if(request.action!=='check')return record.root;
  // A completed Gigya login can leave the original owned root on a transient
  // callback document while authentication lands in a descendant. Prove the
  // shared everyday-Chrome cookies in a fresh inactive tab. Keep that tab out
  // of the durable human-ownership record so a failed probe can be discarded
  // without losing the original human login context.
  const retained=this.ihgHumanRecord;this.ihgHumanRecord=undefined;
  let probe:number;
  try{probe=await this.openOwnedBlank();}
  finally{this.ihgHumanRecord=retained;}
  await hotelBounded(this.api.tabs.update(probe,{url:ihgHomeURL}),5000,this.signal);
  return probe;
 }
 async ihgHumanHandoff(id:number,request:HotelAccountRequest):Promise<void>{
  this.check();if(this.entrySource!=='ihg'||request.source!=='ihg')return;
  const pin=await this.ihgAccountPin(id);if(!pin)throw new HotelFlowError('site-changed','document-changing');
  // Set before the write: a cancelled/unknown storage completion must never
  // cause a foreground login tab to be removed by generic cleanup.
  this.ihgRetained=true;
  this.ihgHumanRecord=await this.ihgOwnership(saveIhgHumanOwnership(this.api,request,id,pin.documentId,[...this.owned]));
 }
 async ensureIhgSessionAnchor(id:number,scope:{source:'ihg';profile:string;expected:AccountProof}):Promise<void>{
  this.check();if(this.entrySource!=='ihg'||scope.source!=='ihg'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  // Beside a stale anchor no new anchor or generation is written; only exact
  // continuity of the untouched record is confirmed.
  if(this.ihgStaleAnchor){await this.confirmIhgStaleAnchor();return;}
  if(this.ihgSessionAnchor){
   if(!this.ihgHumanRecord)throw new HotelFlowError('site-changed','ihg-owned-tab-unavailable');
   this.ihgHumanRecord=await this.ihgOwnership(currentIhgHumanOwnership(this.api,this.ihgHumanRecord));return;
  }
  const root=this.ihgHumanRecord?.root??id,pin=await this.ihgAccountPin(root);if(!pin)throw new HotelFlowError('site-changed','document-changing');
  this.ihgRetained=true;
  this.ihgHumanRecord=await this.ihgOwnership(saveIhgSessionAnchor(this.api,scope,root,pin.documentId,[...this.owned]));this.ihgSessionAnchor=true;
 }
 // No-op unless a stale anchor was observed. Any change to that stored record or
 // to the ownership generation fails closed; cleanup still closes only this
 // owner's fresh tabs because the stale anchor is never retained.
 async confirmIhgStaleAnchor():Promise<void>{
  this.check();const snapshot=this.ihgStaleAnchor;if(!snapshot)return;
  // Unreadable storage counts as changed; cancellation is reported by check().
  let unchanged=false;try{unchanged=await hotelBounded(ihgStaleAnchorUnchanged(this.api,snapshot),5000,this.signal);}catch{}
  this.check();if(!unchanged)throw new HotelFlowError('site-changed','ihg-anchor-stale-changed');
 }
 // After cleanup (the controller may already be aborted, so this never calls
 // check()): true outside stale mode; otherwise the read-only continuity check,
 // bounded by the caller's remaining cleanup allowance. No time left, an error or
 // any change is false, so no proof may be accepted.
 async confirmIhgStaleAnchorAfterClose(timeoutMs:number):Promise<boolean>{
  const snapshot=this.ihgStaleAnchor;if(!snapshot)return true;if(timeoutMs<=0)return false;
  try{return await hotelBounded(ihgStaleAnchorUnchanged(this.api,snapshot),timeoutMs);}catch{return false;}
 }
 async retainIhgHuman():Promise<void>{
  this.closing=true;this.api.tabs.onCreated.removeListener(this.created);
  const retained=new Set(this.ihgHumanRecord?.owned??[]);
  for(const id of [...this.owned])if(!retained.has(id))await this.closeOwned(id);
 }
 private async closeIhg(timeoutMs:number):Promise<boolean>{
  this.closing=true;this.releaseIhgListeners();const removed=new Set<number>(),deadline=Date.now()+timeoutMs;
  const confirmRemoved=async(id:number):Promise<boolean>=>{
   // Chrome can resolve tabs.remove before tabs.get observes the removal. Only
   // its fixed no-such-tab result proves absence; a still-present tab is polled
   // for a short bounded interval and every other API failure remains fatal.
   const end=Math.min(deadline,Date.now()+1000);let retryAt=Date.now()+200;
   for(;;){
    try{await this.api.tabs.get(id);}
    catch(error){if(error instanceof Error&&error.message===`No tab with id: ${id}.`)return true;throw error;}
    const remaining=end-Date.now();if(remaining<=0)return false;
    if(Date.now()>=retryAt){
     try{await this.api.tabs.remove(id);}catch(error){if(!(error instanceof Error&&error.message===`No tab with id: ${id}.`))throw error;}
     retryAt=Date.now()+200;
    }
    const pause=Math.min(50,remaining);
    // Cleanup must still finish after the search controller is cancelled.
    await hotelBounded(new Promise<void>(resolve=>setTimeout(resolve,pause)),pause+100);
   }
  };
  try{return await hotelBounded((async()=>{
   await Promise.allSettled([...this.pending]);
   for(let round=0;round<4;round++){
    if(this.ihgRetained&&!this.ihgHumanRecord)return false;
    if(this.ihgHumanRecord){const record=await currentIhgHumanOwnership(this.api,this.ihgHumanRecord);this.ihgHumanRecord=record;for(const id of record.owned)this.owned.add(id);}
    const anchor=this.ihgSessionAnchor?this.ihgHumanRecord?.root:undefined;
    const remaining=[...this.owned].filter(id=>id!==anchor&&!removed.has(id));
    if(!remaining.length){
     if(this.ihgSessionAnchor&&this.ihgHumanRecord){this.ihgHumanRecord=await pruneIhgSessionAnchor(this.api,this.ihgHumanRecord,this.ihgHumanRecord.documentId);this.api.tabs.onCreated.removeListener(this.created);return true;}
     if(this.ihgHumanRecord)await clearIhgHumanOwnership(this.api,this.ihgHumanRecord);
     this.ihgHumanRecord=undefined;this.ihgRetained=false;this.api.tabs.onCreated.removeListener(this.created);return true;
    }
    for(const id of remaining){
     if(this.ihgHumanRecord)await currentIhgHumanOwnership(this.api,this.ihgHumanRecord);
     try{await this.api.tabs.remove(id);}catch(error){if(!(error instanceof Error&&error.message===`No tab with id: ${id}.`))throw error;}
     if(!await confirmRemoved(id))return false;removed.add(id);
    }
   }
   return false;
  })(),timeoutMs);}catch{return false;}
  finally{this.api.tabs.onCreated.removeListener(this.created);}
 }
 private async ihgAccountPin(id:number,expected?:HotelActivationPin):Promise<HotelActivationPin|null>{
  this.check();if(this.entrySource!=='ihg'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  let tab:HotelTab;try{tab=await hotelBounded(this.api.tabs.get(id),2000,this.signal);}catch(error){if(error instanceof HotelFlowError)throw error;throw new HotelFlowError('cancelled');}
  this.check();
  this.ihgPinStage='document-changing';
  if(tab.pendingUrl){this.ihgPinStage='ihg-pending-navigation';return null;}
  if(tab.url==='about:blank'||!tab.url&&tab.status!=='complete'){this.ihgPinStage='ihg-document-blank';return null;}
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let url:URL;try{url=new URL(tab.url??'');}catch{throw new HotelFlowError('site-changed','origin-mismatch');}
  if(url.origin!=='https://www.ihg.com'||url.username||url.password)throw new HotelFlowError('site-changed','origin-mismatch');
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:ihgAccountDocument,args:[tab.url]}),2500,this.signal);
  this.check();const row=reads.length===1?reads[0]:undefined;
  if(expected&&row?.documentId!==expected.documentId){this.ihgPinStage='ihg-document-replacement-repeated';return null;}
  if(!row?.documentId||!['ready','loading'].includes(row.result??''))throw new HotelFlowError('site-changed','document-discovery');
  // A committed IHG document can remain in readyState=loading while optional
  // resources stream. The pinned account readers already classify incomplete
  // controls/SDK state as pending and the document/URL continuity checks below
  // still prevent accepting evidence across navigation or replacement.
  const current=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  if(current.pendingUrl){this.ihgPinStage='ihg-pending-navigation';return null;}
  if(current.url!==tab.url){this.ihgPinStage='ihg-same-document-href-churn';return null;}
  return {documentId:row.documentId,href:tab.url!};
 }
 async ihgRecoveryPin(id:number,expected?:HotelActivationPin):Promise<HotelActivationPin|null>{
  return this.ihgAccountPin(id,expected);
 }
 private async inspectIhg(id:number):Promise<IhgAccountInspection>{
  try{
   let pin=await this.ihgAccountPin(id);if(!pin)return {state:'pending',stage:this.ihgPinStage};
   const read=async(target:HotelActivationPin):Promise<IhgAccountInspection>=>{
    const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[target.documentId]},injectImmediately:true,world:'MAIN',func:ihgAccountPage,args:[target.href,'inspect']}),11500,this.signal);
    this.check();const row=reads.length===1?reads[0]:undefined;
    if(row?.documentId!==target.documentId||!validIhgAccountPageResult(row?.result,'inspect'))throw new HotelFlowError('site-changed','document-discovery');
    return row.result as IhgAccountInspection;
   };
   let first:IhgAccountInspection|undefined;
   for(let attempt=0;attempt<2&&!first;attempt++){
    const result=await read(pin);
    const current=await this.ihgAccountPin(id,pin);if(!current)return {state:'pending',stage:this.ihgPinStage};
    if(current.href===pin.href)first=result;else pin=current;
   }
   if(!first)return {state:'pending',stage:'ihg-same-document-href-churn'};
   if(first.state!=='signed-out')return first;
   // A signed-out read counts only if a second read of the same pinned document,
   // 1.5s later, gives the same fixed reason. Terminal refusals keep their
   // meaning; authenticated passes the same post-read continuity pin; pending, a
   // different reason or any document/URL change is uncertain.
   const unconfirmed:IhgAccountInspection={state:'pending',stage:'ihg-signed-out-unconfirmed'};
   await hotelPause(1500,this.signal);this.check();
   const before=await this.ihgAccountPin(id,pin);if(!before||before.href!==pin.href)return unconfirmed;
   const second=await read(pin);
   const after=await this.ihgAccountPin(id,pin);if(!after||after.href!==pin.href)return unconfirmed;
   // v12: an SDK-only answer also needs the same registered identity both times.
   if(second.state==='signed-out')return second.stage===first.stage&&ihgSiteInactiveIdentity(second)===ihgSiteInactiveIdentity(first)?second:unconfirmed;
   if(second.state==='pending')return unconfirmed;
   return second;
  }catch(error){
   if(error instanceof HotelFlowError)throw error;
   return {state:'pending',stage:'scripting-failure'};
  }
 }
 // One pinned `ihgAccountPage(href,'login')` injection: it clicks at most the one
 // observed native Sign In control. With `expected`, only that document is used.
 // `beforeDispatch` runs immediately before the injection is dispatched.
 private async ihgLoginOnce(id:number,expected?:HotelActivationPin,beforeDispatch?:()=>void):Promise<{pin:HotelActivationPin;result:IhgAccountPageResult}>{
  const pin=await this.ihgAccountPin(id,expected);
  if(!pin||expected&&(pin.documentId!==expected.documentId||pin.href!==expected.href))throw new HotelFlowError('site-changed','document-changing');
  beforeDispatch?.();
  const reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgAccountPage,args:[pin.href,'login']}),3500,this.signal);
  this.check();const row=reads.length===1?reads[0]:undefined;
  if(row?.documentId!==pin.documentId||!validIhgAccountPageResult(row?.result,'login'))throw new HotelFlowError('site-changed','document-discovery');
  return {pin,result:row.result as IhgAccountPageResult};
 }
 private async openIhgLogin(id:number):Promise<void>{
  const {pin,result}=await this.ihgLoginOnce(id);
  if(result.state==='login-opened')return; // Site-directed navigation may replace this document.
  if(!await this.ihgAccountPin(id,pin))throw new HotelFlowError('site-changed','document-changing');
  if(result.state==='login-ready')return;
  const inspection=result as IhgAccountInspection;
  throw new HotelFlowError(inspection.state==='access-denied'?'access-denied':'site-changed','stage' in inspection?inspection.stage:undefined);
 }
 // Developer IHG site-session activation: the same single native Sign In
 // injection on the caller's pinned document, returning the validated reply.
 async ihgSignIn(id:number,pin:HotelActivationPin,beforeDispatch:()=>void):Promise<IhgAccountPageResult>{
  this.check();if(this.entrySource!=='ihg'||!this.owned.has(id))throw new HotelFlowError('site-changed');
  return (await this.ihgLoginOnce(id,pin,beforeDispatch)).result;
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
  if(configuration.result!=='auth'&&configuration.result!=='guests'&&configuration.result!=='search')throw new HotelFlowError('site-changed','document-discovery');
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
  let found:{documentId?:string;result?:ReturnType<typeof hiltonDocument>}[];
  try{found=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected]}:{})},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,this.signal);}
  catch(error){
   if(error instanceof HotelFlowError)throw error;
   // Chrome rejects a documentIds injection when that exact committed document
   // has just been replaced. Normalize only a pinned read so callers can
   // rediscover the owned tab without treating the native error as success.
   if(expected)throw new HotelFlowError('site-changed','document-discovery');
   throw error;
  }
  this.check();const document=found.length===1?found[0]:undefined;
  if(!document?.documentId||expected&&expected!==document.documentId||!['ready','loading'].includes(document.result??''))throw new HotelFlowError('site-changed','document-discovery');
  if(document.result==='loading')return null;
  const after=await hotelBounded(this.api.tabs.get(id),2000,this.signal);this.check();
  return !after.pendingUrl&&after.url===tab.url?document.documentId:null;
 }
 async freshRecoveryDocument(id:number,previous:string,settlementDeadline:number,deadline:number):Promise<{documentId:string;natural:boolean}>{
  // The response observer runs before Hilton receives the original response.
  // Let the already-armed tab listener wake this loop while Hilton consumes it.
  // A wake never proves navigation; only a different committed document ID does.
  let revision=this.hiltonUpdateRevisions.get(id)??0;
  const candidate=async():Promise<string|null>=>{
   try{return await this.recoveryDocument(id,undefined,false);}
   catch(error){
    // A commit can briefly make an otherwise trusted document unavailable to
    // scripting. Neither that nor a cross-origin intermediate is evidence;
    // keep observing within the existing deadline.
    if(!(error instanceof HotelFlowError)||error.reason==='site-changed'&&(error.stage==='origin-mismatch'||error.stage==='document-discovery'))return null;
    throw error;
   }
  };
  while(Date.now()<settlementDeadline){
   const natural=await candidate();
   if(natural&&natural!==previous)return {documentId:natural,natural:true};
   const remaining=settlementDeadline-Date.now();if(remaining<=0)break;
   revision=await this.waitForHiltonUpdate(id,revision,Math.min(150,remaining));
  }
  // Cross-origin or unchanged documents never authorize success. Return to the
  // fixed Hilton origin and witness a distinct committed document before proof.
  const current=await candidate();
  if(current&&current!==previous)return {documentId:current,natural:true};
  if(Date.now()>=deadline)throw new HotelFlowError('timeout');
  await hotelBounded(this.api.tabs.update(id,{url:hiltonLoginURL}),Math.min(5000,deadline-Date.now()),this.signal);
  while(Date.now()<deadline){
   const fresh=await candidate();
   if(fresh&&fresh!==previous&&fresh!==current)return {documentId:fresh,natural:false};
   const remaining=deadline-Date.now();if(remaining<=0)break;
   revision=await this.waitForHiltonUpdate(id,revision,Math.min(150,remaining));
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
 async marriottDestinationDocument(id:number,expected?:{documentId:string;href:string},stage:'initial-pin'|'pre-fill-pin'|'final-pin'='initial-pin',observe?:(state:MarriottDestinationDocumentObservation)=>void,sameUrl:(expected:string,current:string|undefined)=>boolean=(expected,current)=>expected===current,deadline?:number):Promise<{documentId:string;href:string}|null>{
  const failure=(reason:MarriottDestinationDiagnosticReason,urlChange:MarriottPriceUrlChange|null=null)=>{if(reason==='document-unavailable'||reason==='script-failed')observe?.('tab-unavailable');return new MarriottDestinationFlowError({stage,reason},urlChange);};
  const check=()=>{this.check();if(deadline!==undefined&&Date.now()>=deadline)throw new HotelFlowError('timeout');};
  const budget=(ms:number)=>{this.check();if(deadline===undefined)return ms;const remaining=deadline-Date.now();if(remaining<=0)throw new HotelFlowError('timeout');return Math.min(ms,remaining);};
  try{
  check();if(this.entrySource!=='marriott'||!this.marriottTarget(id))throw failure('document-unavailable');
  const beforeBudget=budget(2000),tab=await hotelBounded(this.api.tabs.get(id),beforeBudget,this.signal);check();
  if(tab.pendingUrl||tab.url==='about:blank'||!tab.url&&tab.status!=='complete'){
   observe?.('pending-navigation');if(expected)throw failure('document-not-ready');return null;
  }
  if(tab.url?.startsWith('chrome-error:'))throw new HotelFlowError('network-error');
  let url:URL;try{url=new URL(tab.url??'');}catch{throw failure('origin-mismatch');}
  if(url.origin!=='https://www.marriott.com'||url.username||url.password)throw failure('origin-mismatch');
  if(expected&&!sameUrl(expected.href,tab.url))throw failure('url-changed',classifyMarriottPriceUrlChange(expected.href,tab.url));
  let reads:{result?:string;documentId?:string}[];
  try{const scriptBudget=budget(2500);reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,...(expected?{documentIds:[expected.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['marriott']}),scriptBudget,this.signal);}
  catch(error){if(error instanceof HotelFlowError)throw error;throw failure('script-failed');}
  check();const read=reads.length===1?reads[0]:undefined;
  if(!read?.documentId)throw failure('document-unavailable');
  if(expected&&read.documentId!==expected.documentId)throw failure('document-changed');
  if(read.result==='untrusted')throw failure('origin-mismatch');
  if(!['ready','loading'].includes(read.result??''))throw failure('document-unavailable');
  if(read.result==='loading'){observe?.('document-loading');if(expected)throw failure('document-not-ready');return null;}
  const afterBudget=budget(2000),after=await hotelBounded(this.api.tabs.get(id),afterBudget,this.signal);check();
  if(after.pendingUrl||!sameUrl(tab.url!,after.url)){
   if(after.pendingUrl||after.url==='about:blank'||!after.url)observe?.('pending-navigation');
   else {try{const next=new URL(after.url);if(next.origin==='https://www.marriott.com'&&!next.username&&!next.password&&['/','/default.mi','/search/findHotels.mi'].includes(next.pathname))observe?.('awaiting-stability');}catch{}}
   if(expected)throw failure(after.pendingUrl?'document-not-ready':'url-changed',after.pendingUrl?null:classifyMarriottPriceUrlChange(expected.href,after.url));return null;
  }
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
 // Ordinary navigation of the owned, inactive Marriott tab to exactly the rate link the
 // site displays on the pinned cash document (never constructed or altered here).
 async marriottRateNavigation(id:number,pin:HotelActivationPin,href:string,deadline:number):Promise<void>{
  this.check();if(this.entrySource!=='marriott'||!this.owned.has(id)||!marriottRateLinkHref(href))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,deadline);
  if(Date.now()>=deadline)throw new HotelFlowError('timeout');
  await hotelBounded(this.api.tabs.update(id,{url:href}),Math.min(5000,deadline-Date.now()),this.signal);this.check();
 }
 async marriottPublicPrices(id:number,pin:HotelActivationPin,label:string,q:MarriottPublicQuery,limit:number,deadline:number,observe?:(phase:MarriottPriceReadDiagnostic['phase'],pageRead?:MarriottPricePageRead|null,executionPart?:MarriottPriceExecutionPart|null,initialRead?:MarriottPriceInitialRead|null,documentRead?:'replacement')=>void,allowReplacement=false):Promise<{page:MarriottPublicPricePage;pin:HotelActivationPin}>{
  let initialRead:MarriottPriceInitialRead|null=null,replacementRead=false,replacementEligible=false;
  const notify=(phase:MarriottPriceReadDiagnostic['phase'],part:MarriottPriceExecutionPart|null=null,pageRead:MarriottPricePageRead|null=null)=>{try{observe?.(phase,pageRead,part,initialRead,replacementRead?'replacement':undefined);}catch{}};
  const check=(end:number)=>{this.check();if(Date.now()>=end)throw new HotelFlowError('timeout');};
  // The returned pin is the final verified capture document with its current
  // (presentation-equivalent) href, never the stale input after an adopted replacement.
  const verified=(current:HotelActivationPin|null):HotelActivationPin=>{if(!current||current.documentId!==pin.documentId||!marriottPublicPriceUrlsEquivalent(pin.href,current.href))throw new HotelFlowError('site-changed');return {documentId:current.documentId,href:current.href};};
  const projection=(page:MarriottPublicPricePage):MarriottPricePageRead=>({status:page.status,ratesParsed:page.ratesParsed,candidateCount:page.candidateCount,propertyCount:page.propertyCount,readiness:{...page.readiness},...(Object.hasOwn(page,'initialResponseStatus')?{initialResponseStatus:page.initialResponseStatus}:{}),...(page.documentRead?{documentRead:page.documentRead}:{})});
  notify('pre-pin');
  this.check();if(this.entrySource!=='marriott'||!this.owned.has(id)||!matchesMarriottRequestedUrl(pin.href,label,q))throw new HotelFlowError('site-changed');
  await this.marriottDestinationDocument(id,pin,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,deadline);check(deadline);
  const initialSnapshotMs=32000,finalSnapshotMs=8000,minimumSnapshotMs=4000,captureEnd=Math.min(Date.now()+40000,deadline-8500);
  const read=async(part:MarriottPriceExecutionPart,readEnd=captureEnd,freshNavigationStatus=part==='initial-snapshot')=>{
   this.check();if(part==='hints'&&Date.now()>=readEnd)return null;
   notify('execution',part);if(part!=='hints')check(readEnd);
   const mode=part==='hints'?'hints':'snapshot',readStarted=Date.now(),readBudget=Math.min(part==='hints'?2500:part==='initial-snapshot'?initialSnapshotMs:finalSnapshotMs,readEnd-readStarted);
   if(part==='hints'?readBudget<=0:readBudget<minimumSnapshotMs){if(part==='hints')return null;throw new HotelFlowError('timeout');}
   let reads:Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>;
   try{reads=await hotelBounded(this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottPublicPricePage,args:[pin.href,q,label,limit,mode,freshNavigationStatus]}),readBudget,this.signal);}
   catch(error){
    if(error instanceof HotelFlowError)throw error;
    if(replacementRead)throw new MarriottPriceInjectionFlowError('unavailable');
    let replacementPin:HotelActivationPin|undefined;
    const canRecover=allowReplacement&&replacementEligible&&!replacementRead&&part==='hints';
    const observation=await this.marriottInjectionObservation(id,pin,label,q,canRecover||replacementRead?Math.min(deadline,captureEnd):deadline,canRecover?candidate=>{replacementPin=candidate;}:undefined);
    throw new MarriottPriceInjectionFlowError(observation,replacementPin);
   }
   check(Math.min(readEnd,readStarted+readBudget));notify('page-invalid',part);
   if(reads.length!==1||reads[0]?.documentId!==pin.documentId)throw new HotelFlowError('site-changed');
   const value=reads[0].result;
   if(mode==='hints'?!validMarriottPriceHints(value):!validMarriottPublicPricePage(value)||Object.hasOwn(value,'documentRead'))throw new HotelFlowError('site-changed');
   return value!;
  };
  let page=await read('initial-snapshot') as MarriottPublicPricePage;
  const metadata=Object.hasOwn(page,'initialResponseStatus')?{initialResponseStatus:page.initialResponseStatus}:{};
  const waiting=Date.now(),eligible=page.status==='query-unverified'&&page.destinationProof==='missing'&&['absent','visible-empty'].includes(page.readiness.destination)||page.status==='pricing-unavailable'&&page.ratesParsed&&page.candidateCount===0;
  replacementEligible=page.status==='query-unverified'&&page.destinationProof==='missing'&&['absent','visible-empty'].includes(page.readiness.destination)&&!page.ratesParsed&&page.candidateCount===0&&page.propertyCount===0&&page.readiness.wait==='not-needed'&&page.readiness.passes===1&&typeof page.initialResponseStatus==='number'&&page.initialResponseStatus>=200&&page.initialResponseStatus<300;
  if(eligible){
   initialRead={...projection(page),destinationProof:page.destinationProof};
   // A successful static shell has remained unchanged for 120 seconds in the
   // bounded lifecycle diagnostic, while working Marriott results are dense at
   // their first sample. Give that exact sparse HTTP-success shape eight seconds
   // for hints, then return closed evidence instead of a 30-second lottery.
   const ordinaryCutoff=Math.min(waiting+30000,captureEnd-finalSnapshotMs),shortShellWindow=allowReplacement&&marriottPublicStaticShellCandidate(page);let cutoff=shortShellWindow?Math.min(waiting+8000,ordinaryCutoff):ordinaryCutoff,windowRestored=false;
   if(waiting>=cutoff){page={...page,readiness:{...page.readiness,wait:'budget-exhausted'}};}
   else{
	    let destinationHint:boolean|null=null,rateHint:boolean|null=null,ready=false,hintSamples=0,maxPauseOvershoot=0;
    try{
    for(let count=0;count<30&&Date.now()<cutoff;count++){
     notify('execution','hints');this.check();const pauseBudget=cutoff-Date.now();if(pauseBudget<=0)break;
     let pauseTimer:ReturnType<typeof setTimeout>|undefined;
	     const requestedPause=Math.min(1000,pauseBudget),pauseStarted=Date.now();
	     try{await hotelBounded(new Promise<void>(resolve=>{pauseTimer=setTimeout(resolve,requestedPause);}),pauseBudget,this.signal);}
	     catch(error){if(error instanceof HotelFlowError&&error.reason==='timeout'){this.check();break;}throw error;}
	     finally{clearTimeout(pauseTimer);maxPauseOvershoot=Math.max(maxPauseOvershoot,Math.max(0,Date.now()-pauseStarted-requestedPause));}
     this.check();
     if(Date.now()>=cutoff)break;
     if(cutoff-Date.now()<250)break;
     const hints=await read('hints',cutoff);
     if(hints===null)break;
	     if(!validMarriottPriceHints(hints)||hints.state==='context-changed')throw new HotelFlowError('site-changed');
	     hintSamples++;
     destinationHint=hints.destinationHint;rateHint=hints.rateHint;
     if(shortShellWindow&&(destinationHint||rateHint)){windowRestored=true;cutoff=ordinaryCutoff;}
     if(destinationHint&&rateHint){ready=true;break;}
    }
    }catch(error){
     if(!allowReplacement||!replacementEligible||replacementRead||!(error instanceof MarriottPriceInjectionFlowError)||error.observation!=='replaced'||!error.replacementPin)throw error;
     // Adopt only the exact ready replacement observed after the rejected hints
     // injection. All old-document evidence is discarded; no action is replayed.
     pin={...error.replacementPin};initialRead=null;replacementRead=true;replacementEligible=false;
     notify('pre-pin');check(captureEnd);
     for(let sample=0;sample<2;sample++){await this.marriottDestinationDocument(id,pin,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,captureEnd);check(captureEnd);}
     page={...await read('final-snapshot',captureEnd,true) as MarriottPublicPricePage,documentRead:'replacement'};
     if(!validMarriottPublicPricePage(page))throw new HotelFlowError('site-changed');
     notify('post-pin',null,projection(page));
     const final=verified(await this.marriottDestinationDocument(id,pin,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,captureEnd));check(captureEnd);return {page,pin:final};
    }
    const waitMs=Math.min(120000,Math.max(0,Date.now()-waiting));
    page=await read('final-snapshot') as MarriottPublicPricePage;
	    const pauseOvershootClass=maxPauseOvershoot===0?'none':maxPauseOvershoot<1000?'lt1s':maxPauseOvershoot<5000?'lt5s':maxPauseOvershoot<15000?'lt15s':'ge15s';
	    page={...page,...metadata,readiness:{...page.readiness,destinationHint,rateHint,wait:ready?'hints-ready':'expired',waitMs,passes:2,hintSamples,pauseOvershootClass,window:shortShellWindow&&!windowRestored?'short':'ordinary'}};
   }
  }
  notify('post-pin',null,projection(page));
  const final=verified(await this.marriottDestinationDocument(id,pin,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,deadline));return {page,pin:final};
 }
 private async marriottInjectionObservation(id:number,pin:HotelActivationPin,label:string,q:MarriottPublicQuery,deadline:number,observeReplacement?:(pin:HotelActivationPin)=>void):Promise<MarriottInjectionObservation>{
  this.check();
  if(this.entrySource!=='marriott'||!this.owned.has(id))return 'unavailable';
  const started=Date.now();if(deadline-started<4000)return 'budget-unavailable';const end=started+4000;
  const check=()=>{this.check();if(Date.now()>=end||Date.now()>=deadline)throw new HotelFlowError('timeout');};
  const read=async<T>(operation:()=>Promise<T>):Promise<T>=>{check();const budget=Math.min(end,deadline)-Date.now();if(budget<=0)throw new HotelFlowError('timeout');const value=await hotelBounded(operation(),budget,this.signal);check();return value;};
  let stage:'tab'|'probe'='tab';
  try{
   const before=await read(()=>this.api.tabs.get(id));
   if(!before||before.id!==id)return 'tab-unavailable';
   if(before.pendingUrl)return 'navigation-pending';
   if(typeof before.url!=='string'||!matchesMarriottRequestedUrl(before.url,label,q)||!marriottPublicPriceUrlsEquivalent(pin.href,before.url))return 'untrusted-or-query-changed';
   stage='probe';
   const rows=await read(()=>this.api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['marriott']}));
   stage='tab';const after=await read(()=>this.api.tabs.get(id));
   if(!after||after.id!==id)return 'tab-unavailable';
   if(after.pendingUrl||after.url!==before.url)return 'context-changed';
   const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
   if(typeof row?.documentId!=='string'||row.documentId.length===0||!['ready','loading'].includes(String(row.result)))return 'unavailable';
   if(row.documentId!==pin.documentId&&row.result==='ready')observeReplacement?.({documentId:row.documentId,href:before.url});
   return row.documentId===pin.documentId?'same':'replaced';
  }catch(error){if(this.signal.aborted||this.closing||error instanceof HotelFlowError&&error.reason==='cancelled')throw new HotelFlowError('cancelled');if(error instanceof HotelFlowError&&error.reason==='timeout'||Date.now()>=end||Date.now()>=deadline)return 'timeout';return stage==='tab'?'tab-unavailable':'probe-failed';}
 }
 // `rateLanding` captures a reached rate landing with the discovery reader's narrow
 // public room-selection link allowance; the guards and bounds are identical.
 async marriottFailureContext(id:number,pin:{documentId:string;href:string},deadline:number,sameUrl:(expected:string,current:string|undefined)=>boolean=(expected,current)=>expected===current,rateLanding=false):Promise<MarriottDestinationFailureContext>{
  const pinChanged={},empty=(status:Exclude<MarriottDestinationFailureContext['status'],'captured'>):MarriottDestinationFailureContext=>({status,page:null});
  const checkBudget=()=>{if(Date.now()>=deadline)throw new HotelFlowError('timeout');this.check();};
  const read=async<T>(operation:()=>Promise<T>,limit:number):Promise<T>=>{
   checkBudget();const result=await hotelBounded(operation(),Math.min(limit,deadline-Date.now()),this.signal);checkBudget();return result;
  };
  const guard=async()=>{
   checkBudget();if(this.entrySource!=='marriott'||!this.marriottTarget(id))throw new Error('failure-context-unavailable');
   const before=await read(()=>this.api.tabs.get(id),2000);
   if(before.pendingUrl||!sameUrl(pin.href,before.url))throw pinChanged;
   const pins=await read(()=>this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['marriott']}),2500);
   const current=pins.length===1?pins[0]:undefined;
   if(current?.documentId&&current.documentId!==pin.documentId||current?.result==='untrusted')throw pinChanged;
   if(current?.documentId!==pin.documentId||current.result!=='ready')throw new Error('failure-context-pin-unavailable');
   const after=await read(()=>this.api.tabs.get(id),2000);
   if(after.pendingUrl||!sameUrl(pin.href,after.url))throw pinChanged;
  };
  try{
   await guard();
   // The original document is the sole execution target. No navigation,
   // re-pinning, or second destination interaction is allowed on this path.
   const reads=await read(()=>this.api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hotelDiscoveryPage,args:rateLanding?['marriott',true]:['marriott']}),4000);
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
  this.check();if(this.entrySource==='hilton'||this.entrySource==='ihg'||!this.owned.has(id))throw new HotelFlowError('site-changed');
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
  if(this.entrySource==='ihg')return this.closeIhg(timeoutMs);
  this.closing=true;this.releaseMarriottListeners();this.releaseHiltonListeners();
  if(this.borrowedMarriottTabId!==undefined)return this.owned.size===0&&this.pending.size===0;
  try{return await hotelBounded((async()=>{
   await Promise.allSettled([...this.pending]);
   if(this.hiltonWindowId!==undefined){const id=this.hiltonWindowId;this.hiltonWindowId=undefined;try{await this.api.windows.remove?.(id);}catch{return false;}}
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
