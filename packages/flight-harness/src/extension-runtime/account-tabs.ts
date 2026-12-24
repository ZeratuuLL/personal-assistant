import type {AccountSource,ReadinessDiagnostic} from '../../../flight-transport/src/account-protocol.js';
import type {InjectionFailure} from '../../../flight-transport/src/injection-diagnostic.js';
import type {DeltaResultsLocation} from '../providers/delta/results-page.js';
import type {DeltaSearchQuery} from '../providers/delta/search-protocol.js';
import type {UnitedSearchQuery} from '../providers/united/protocol.js';
import type {Destination,FixedDestinationId} from '../../../flight-transport/src/destination-urls.js';
import type {PageOperationId} from '../../../flight-transport/src/page-operations.js';
import {FlightTransportError} from '../../../flight-transport/src/client.js';
import type {Id,TabState} from '../../../flight-transport/src/wire.js';
import type {FlightPort,PageInitializer,PortKind,PortPageArgs,PortPageResult,PortParams,PortResults} from './port.js';
import {closedManualBrowserFailure,observeAccount,type AccountObserver} from './operation-observation.js';
import {flightTrace,errorSlug,elapsed} from '../flight-trace.js';
/** Observe an existing manual port refusal without changing dispatch or its error. */
export function observeManualPort(port:FlightPort,observer:AccountObserver):FlightPort {
 const failed=(stage:string,error:unknown)=>{
  try {
   if(!(error instanceof FlightTransportError))return;
   const field=Object.getOwnPropertyDescriptor(error,'code');
   if(!field||!('value' in field)||typeof field.value!=='string')return;
   const label=closedManualBrowserFailure(`${stage}/${field.value}`)??closedManualBrowserFailure(`other-request/${field.value}`);
   if(label)observeAccount(observer,'manual-browser','end','refused',label);
  } catch { /* Preserve the exact original transport error. */ }
 };
 return {...port,
  request:(async(kind,params,timeout)=>{try{return await port.request(kind,params,timeout);}catch(error){failed(kind,error);throw error;}}) as FlightPort['request'],
  run:(async(document,page,args,timeout)=>{try{return await port.run(document,page,args,timeout);}catch(error){failed('page-run',error);throw error;}}) as FlightPort['run'],
 };
}
export type ReadinessCause='pending-navigation'|'document-loading'|'probe-timeout'|'initializer-pending'|'unobserved';
/** Why a tab or its operation ended. The account status stays within the shared wire set,
 * but each cause is kept and traced (C2: a Delta recovery tab ended as "cancelled" after its
 * password submission, though nobody cancelled the request).
 * - request-cancelled: this workflow's own signal (the caller cancelled);
 * - tab-closed: the tab shown to the person disappeared (a real close);
 * - tab-gone: an automatic tab disappeared before any submission;
 * - tab-gone-after-submission: an automatic tab disappeared after a dispatched submission.
 *   Neither transport reports a browser replacement apart from a close, so this is never
 *   called cancelled;
 * - tab-unknown, operation-unknown, operation-expired: the browser no longer knows the tab
 *   handle or the operation;
 * - operation-ended: the browser stopped the step as its operation ended, without this
 *   workflow cancelling;
 * - tab-state-deadline: a tab metadata read did not answer within its step deadline. */
export type TabFailureCause='request-cancelled'|'tab-closed'|'tab-gone'|'tab-gone-after-submission'|'tab-unknown'|'operation-unknown'|'operation-expired'|'operation-ended'|'tab-state-deadline';
export class AccountTabError extends Error {
 constructor(readonly reason:'browser-required'|'cancelled'|'network-error'|'ready-timeout'|'flow-timeout'|'injection-failed'|'permission-required'|'contract-unobserved'|'identity-mismatch'|'access-blocked',readonly readinessCause?:ReadinessCause,readonly readiness?:ReadinessDiagnostic,readonly injection?:InjectionFailure,readonly tabCause?:TabFailureCause){super(reason);}
}
/** The caller's own cancellation. Besides a real close, the only automatic "cancelled". */
export const requestCancelled=()=>new AccountTabError('cancelled',undefined,undefined,undefined,'request-cancelled');
/** What decides a lost tab's meaning: whether the person was shown it, whether a submission
 * was dispatched in it, and whether this workflow itself was cancelled. */
export interface TabContext {human:boolean;submitted:boolean;aborted:boolean;source?:string}
/** A lost tab or operation as its finite cause: "cancelled" only for the caller's cancellation
 * or a real close of the person's page; otherwise the browser could not carry the step. */
export function tabEnded(cause:TabFailureCause,context?:TabContext):AccountTabError {
 const cancelled=cause==='tab-closed'||cause==='request-cancelled';
 flightTrace('sign-in','tab-failure','point',{...(context?.source?{source:context.source}:{}),outcome:cancelled?'cancelled':'failed',cause});
 return new AccountTabError(cancelled?'cancelled':'browser-required',undefined,undefined,undefined,cause);
}
export function pause(ms:number,signal:AbortSignal):Promise<void> {
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(requestCancelled());return;}
  const end=()=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);};
  const cancel=()=>{end();reject(requestCancelled());};
  const timer=setTimeout(()=>{end();resolve();},ms);signal.addEventListener('abort',cancel,{once:true});
 });
}
// The fixed pages each source's workflows open. The browser resolves each to its address.
const destinations:Record<'entry'|'home'|'login',Record<AccountSource,FixedDestinationId>>={
 // United's account page is both its sign-in entry and its account summary.
 entry:{delta:'delta-home',united:'united-account',alaska:'alaska-home'},
 home:{delta:'delta-home',united:'united-account',alaska:'alaska-login'},
 login:{delta:'delta-login',united:'united-account',alaska:'alaska-login'},
};
// Bounded browser requests. A step's own deadline also bounds its local wait.
const stepTimeoutMs=5000,navigationTimeoutMs=10000;
// A transport failure as the workflows' finite cause. Native text never arrives here.
export function tabFailure(error:FlightTransportError,point?:InjectionFailure['point'],context?:TabContext):AccountTabError {
 switch(error.code){
  // The browser stopped the step: this workflow's cancellation, or its operation ending.
  case 'cancelled':return tabEnded(context?.aborted?'request-cancelled':'operation-ended',context);
  case 'tab-gone':return tabEnded(context?.human?'tab-closed':context?.submitted?'tab-gone-after-submission':'tab-gone',context);
  case 'tab-unknown':case 'operation-unknown':case 'operation-expired':return tabEnded(error.code,context);
  case 'browser-required':case 'close-unconfirmed':case 'disconnected':return new AccountTabError('browser-required');
  case 'injection-failed':return new AccountTabError('injection-failed',undefined,undefined,{point,kind:error.injection?.kind??'native-error',native:error.injection?.native??'native-other'});
  // The pinned document was replaced: the browser refused before injecting.
  case 'document-unknown':return new AccountTabError('injection-failed',undefined,undefined,{point,kind:'native-rejected',native:'invalid-document'});
  default:return new AccountTabError('injection-failed',undefined,undefined,{point,kind:'native-error',native:'native-other'});
 }
}
// One tab this workflow opened: which document later actions may use, when it is
// ready, and its removal at every ending. The browser only carries out each step.
export class AccountTab {
 private closing:Promise<void>|undefined;
 private human=false;
 // A submission was dispatched in this tab: the site may now navigate it (also through
 // another origin), so a later loss is never read as the person's close.
 private submittedHere=false;
 markSubmitted():void{this.submittedHere=true;}
 private context():TabContext{return {human:this.human,submitted:this.submittedHere,aborted:this.signal.aborted,source:this.source};}
 // A step after this workflow's own cancellation or tab removal.
 private stopped():AccountTabError{return this.signal.aborted?requestCancelled():tabEnded('tab-unknown',this.context());}
 private watching=false;
 private humanInstallPending=false;
 private humanInstallAgain=false;
 private trustedHumanTab(tab:TabState):boolean{
  return this.human&&!this.closing&&!this.signal.aborted&&!tab.pending&&tab.page==='provider';
 }
 private readonly humanUpdate=(tab:Id):void=>{
  if(tab!==this.id||!this.human||this.closing||this.signal.aborted)return;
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
  if(!this.initializers.length||!this.trustedHumanTab(await this.step('tab.state',{tab:this.id})))return;
  // Local document state only: this event must never retarget a poll/form action.
  const probe=await this.bounded(this.port.request('document.probe',{tab:this.id},2500),2500,'injection-failed',false);
  if(probe.state!=='observed'||probe.readiness==='untrusted')return;
  for(const initialize of this.initializers){
   if(!this.trustedHumanTab(await this.step('tab.state',{tab:this.id})))return;
   await this.bounded(this.port.run(probe.document,initialize,[this.source,'install'] as never,2500),2500,'injection-failed',false);
  }
 }
 // Enabled only by the timed-observation mode of a search or Delta session check.
 private observingSearch=false;
 observeSearchTiming(enabled:boolean):void{this.observingSearch=enabled;}
 private documentId:Id|undefined;
 // Private authorization token for one remembered-target probe; never a page global.
 currentDocument():Id|undefined{return this.signal.aborted||this.closing?undefined:this.documentId;}
 private initializedDocument:Id|undefined;
 private initializationCount=0;
 private readonly initializers:readonly PageInitializer[];
 private readonly abort=()=>{void this.close().catch(()=>{});};
 private constructor(readonly port:FlightPort,readonly id:Id,readonly source:AccountSource,readonly signal:AbortSignal,initialize?:PageInitializer|readonly PageInitializer[]){
  this.initializers=initialize===undefined?[]:typeof initialize==='string'?[initialize]:initialize;
  signal.addEventListener('abort',this.abort,{once:true});
 }
 static async open(port:FlightPort,source:AccountSource,signal:AbortSignal,initialize?:PageInitializer|readonly PageInitializer[],entry:'default'|'united-summary'='default'):Promise<AccountTab> {
  if(entry==='united-summary'&&source!=='united')throw new AccountTabError('contract-unobserved');
  if(signal.aborted)throw requestCancelled();
  const request=async<K extends PortKind>(kind:K,params:PortParams[K]):Promise<PortResults[K]>=>{
   try{return await port.request(kind,params,stepTimeoutMs);}catch(error){throw error instanceof FlightTransportError?tabFailure(error,undefined,{human:false,submitted:false,aborted:signal.aborted,source}):error;}
  };
  // The check has no effect, so cancellation need not wait for its answer. The tab
  // request is awaited: the tab it opens must be known before it can be closed.
  let cancel=()=>{};
  const cancelled=new Promise<never>((_,reject)=>{cancel=()=>reject(requestCancelled());signal.addEventListener('abort',cancel,{once:true});});
  try{if(!(await Promise.race([request('permission.check',{}),cancelled])).granted)throw new AccountTabError('permission-required');}
  finally{signal.removeEventListener('abort',cancel);cancelled.catch(()=>{});}
  const {tab}=await request('tab.open',{});
  const owned=new AccountTab(port,tab,source,signal,initialize);
  try {
   if(signal.aborted)throw requestCancelled();
   await owned.step('tab.navigate',{tab,destination:{id:destinations.entry[source]}},navigationTimeoutMs);await owned.ready();return owned;
  }catch(error){await owned.close();throw error;}
 }
 // One browser request that changes or reads no page document. It ends with
 // the operation's signal, and a transport failure becomes a finite cause.
 private step<K extends PortKind>(kind:K,params:PortParams[K],timeout=stepTimeoutMs):Promise<PortResults[K]>{
  return this.bounded(this.port.request(kind,params,timeout),timeout,'injection-failed',false);
 }
 async diagnosticOrigin():Promise<'allowed'|'pending'|'other'|'unavailable'>{
  try{const tab=await this.step('tab.state',{tab:this.id});if(tab.pending)return 'pending';if(tab.page==='none')return 'unavailable';return tab.page==='provider'?'allowed':'other';}catch{return 'unavailable';}
 }
 async showForVerification():Promise<void>{
  if(this.signal.aborted||this.closing)throw this.stopped();
  await this.step('tab.present',{tab:this.id});
  this.human=true;
  if(!this.watching){this.watching=true;this.port.onTabChanged(this.humanUpdate);}
 }
 // Human navigation may temporarily leave our host permissions. Metadata only:
 // do not inject or close that page while it is at an identity provider.
 async humanPageReady():Promise<boolean>{
  if(this.signal.aborted||this.closing)throw this.stopped();
  const tab=await this.step('tab.state',{tab:this.id});
  if(tab.page==='error')throw new AccountTabError('network-error');
  if(tab.pending||tab.page!=='provider')return false;
  try{await this.ready(2000);return true;}catch(error){
   if(error instanceof AccountTabError&&['ready-timeout','injection-failed','contract-unobserved'].includes(error.reason))return false;
   throw error;
  }
 }
 async openHome():Promise<void>{await this.navigate({id:destinations.home[this.source]});}
 async openDeltaSearch(query:DeltaSearchQuery):Promise<void>{
  if(this.source!=='delta')throw new AccountTabError('contract-unobserved');
  await this.navigate({id:'delta-search',query});
 }
 async openUnitedSearch(query:UnitedSearchQuery):Promise<void>{
  if(this.source!=='united')throw new AccountTabError('contract-unobserved');
  await this.navigate({id:'united-search',query});
 }
 async openLogin():Promise<void>{await this.navigate({id:destinations.login[this.source]});}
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
     const limit=Math.max(1,Math.min(2500,end-Date.now()));
     const state=await this.bounded(this.port.run(documentId,'delta-results-location',[phase],limit),limit,'injection-failed',false,'readiness');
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
 private async navigate(destination:Destination):Promise<void>{
  if(this.signal.aborted||this.closing)throw this.stopped();
  const previousDocument=this.documentId;
  this.documentId=undefined;
  await this.step('tab.navigate',{tab:this.id,destination},navigationTimeoutMs);await this.ready(20000,previousDocument);
 }
 // Races one browser request with its local deadline and the operation's signal.
 // A request's deadline on the wire is capped by the transport's own limit.
 private async bounded<T>(operation:Promise<T>,timeout:number,reason:'ready-timeout'|'injection-failed',closeOnFailure=true,point?:InjectionFailure['point']):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  let cancel:()=>void=()=>{};
  // A late rejection after the local deadline is inert.
  operation.catch(()=>{});
  try {
   return await Promise.race([operation,new Promise<never>((_,reject)=>{
    cancel=()=>reject(requestCancelled());
    if(!this.observingSearch)timer=setTimeout(()=>reject(new AccountTabError(reason,undefined,undefined,{point,kind:'deadline',native:'none'})),timeout);
    this.signal.addEventListener('abort',cancel,{once:true});if(this.signal.aborted)cancel();
   })]);
  }catch(error){
   // Cancel the owned document before returning. No later command can use it,
   // including when a page operation outlives its deadline.
   if(closeOnFailure&&!this.human)await this.close();
   if(error instanceof AccountTabError){
    if(point&&error.injection)throw new AccountTabError(error.reason,error.readinessCause,error.readiness,{...error.injection,point});
    throw error;
   }
   if(error instanceof FlightTransportError){
    if(error.code==='deadline')throw new AccountTabError(reason,undefined,undefined,{point,kind:'deadline',native:'none'});
    throw tabFailure(error,point,this.context());
   }
   throw new AccountTabError('injection-failed',undefined,undefined,{point,kind:'native-error',native:'native-other'});
  }finally{clearTimeout(timer);this.signal.removeEventListener('abort',cancel);}
 }
 private async validateDeltaReadOnlyRetry(error:unknown):Promise<void> {
  if(error instanceof AccountTabError&&error.reason==='ready-timeout')return;
  const native=error instanceof AccountTabError?error.injection:undefined;
  if(!(error instanceof AccountTabError)||error.reason!=='injection-failed'||native?.kind!=='native-rejected'||!['host-permission','invalid-document'].includes(native.native))throw error;
  // A revoked grant is not navigation. Check all gate read-only boundaries,
  // including the general readiness probe and its document initializer.
  if(!(await this.step('permission.check',{})).granted)throw new AccountTabError('permission-required');
 }
 async ready(timeout=20000,previousDocument?:Id,policy?:'delta-results'|'alaska-identity'):Promise<void> {
  if(policy&&(policy==='delta-results'?this.source!=='delta':this.source!=='alaska'))throw new AccountTabError('contract-unobserved');
  this.documentId=undefined;
  const identityRefresh=policy==='alaska-identity';
  const began=Date.now(),end=this.observingSearch&&!identityRefresh?Infinity:began+timeout;
  const identityLive=()=>{if(identityRefresh){if(this.signal.aborted||this.closing)throw this.stopped();if(Date.now()>=end)throw new AccountTabError('ready-timeout');}};
  let readinessCause:ReadinessCause='unobserved';
  const readiness:ReadinessDiagnostic={status:'unobserved',frozen:null,discarded:null,autoDiscardable:null,attempts:0,probeTimeouts:0,loadingResults:0,readyResults:0,elapsedMs:0};
  const increment=(key:'attempts'|'probeTimeouts'|'loadingResults'|'readyResults')=>{readiness[key]++;};
  try {
   while(Date.now()<end){
    if(this.signal.aborted||this.closing)throw this.stopped();
    let tab:TabState;
    try{tab=await this.step('tab.state',{tab:this.id},identityRefresh?Math.max(1,end-Date.now()):stepTimeoutMs);identityLive();}catch(error){
     // An unanswered metadata read is a deadline, not a cancellation.
     if(error instanceof AccountTabError&&error.reason==='injection-failed'&&error.injection?.kind==='deadline'){
      if(this.signal.aborted)throw requestCancelled();
      throw new AccountTabError('ready-timeout',undefined,undefined,undefined,identityRefresh?undefined:'tab-state-deadline');
     }
     throw error;
    }
    readiness.status=tab.status==='other'?'other':tab.status;
    readiness.frozen=tab.frozen;readiness.discarded=tab.discarded;readiness.autoDiscardable=tab.autoDiscardable;
    if(tab.pending)readinessCause='pending-navigation';
    if(tab.page==='error')throw new AccountTabError('network-error');
    // After a submission the site may pass the tab through another origin (a sign-in
    // step): follow it within this readiness deadline instead of ending the workflow.
    if(this.submittedHere&&!tab.pending&&tab.page==='other'){
     readinessCause='pending-navigation';
     await pause(Math.max(1,Math.min(250,end-Date.now())),this.signal);continue;
    }
    // A pending navigation is uncommitted: never act on its old document.
    if(!tab.pending&&tab.page!=='none'&&tab.page!=='blank'){
     if(tab.page!=='provider')throw new AccountTabError('contract-unobserved');
     readinessCause='probe-timeout';
     let probe:PortResults['document.probe'];
     try{
      // A stalled read-only probe must not consume the whole readiness allowance.
      // Its late result is ignored; only this awaited attempt may adopt a document.
      increment('attempts');
      const limit=Math.max(1,Math.min(2500,end-Date.now()));
      probe=await this.bounded(this.port.request('document.probe',{tab:this.id},limit),limit,'ready-timeout',false,'readiness');identityLive();
     }catch(error){
      if(identityRefresh)throw error;
      if(policy==='delta-results')await this.validateDeltaReadOnlyRetry(error);
      if(!(error instanceof AccountTabError)||!['ready-timeout','injection-failed'].includes(error.reason))throw error;
      if(error.reason==='ready-timeout')increment('probeTimeouts');
      this.documentId=undefined;
      const remaining=end-Date.now();if(remaining<=0)break;
      await pause(Math.min(100,remaining),this.signal);continue;
     }
     // A document can disappear between the metadata read and this read-only
     // probe. No form action has run; re-observe within the same deadline.
     if(probe.state==='none'){
      await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);continue;
     }
     // A browser can accept a navigation before replacing the current document,
     // without reporting it as pending. A requested navigation must not adopt it.
     if(probe.document===previousDocument){
      readinessCause='pending-navigation';
      await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);continue;
     }
     if(probe.readiness==='untrusted')throw new AccountTabError('contract-unobserved');
     increment(probe.readiness==='ready'?'readyResults':'loadingResults');
     this.documentId=probe.document;
     if(this.initializedDocument!==this.documentId){this.initializedDocument=this.documentId;this.initializationCount=0;}
     if(this.initializationCount<this.initializers.length){
      // This initializer can only receive source/install, never credentials.
      // Try once per document; losing this read-only race must not close the tab.
      const initialize=this.initializers[this.initializationCount++]!;readinessCause='initializer-pending';
      try{
       const limit=Math.max(1,Math.min(2500,end-Date.now()));
       await this.bounded(this.port.run(this.documentId,initialize,[this.source,'install'] as never,limit),limit,'injection-failed',false,'initializer');identityLive();
      }catch(error){
       if(identityRefresh)throw error;
       this.documentId=undefined;
       if(policy==='delta-results')await this.validateDeltaReadOnlyRetry(error);
       if(!(error instanceof AccountTabError)||!['injection-failed','ready-timeout'].includes(error.reason))throw error;
       // Re-read metadata/readiness before adopting the page for later actions.
       await pause(Math.max(1,Math.min(100,end-Date.now())),this.signal);continue;
      }
     }
     if(this.initializationCount<this.initializers.length)continue;
     if(probe.readiness==='ready')return;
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
   const result=await this.bounded(this.port.run(documentId,'united-flight-observer',['united',action,phase],timeout),timeout,'injection-failed',false);
   return !this.signal.aborted&&!this.closing&&this.documentId===documentId?result??null:null;
  }catch{return null;}
 }
 // Runs one page operation in the document the last readiness check adopted.
 async run<I extends PageOperationId>(page:I,...args:PortPageArgs<I>):Promise<PortPageResult<I>> {
  return this.runPage(page,args,6000);
 }
 // A caller's absolute observation end may shorten, never renew, the page budget.
 async runBefore<I extends PageOperationId>(end:number,page:I,...args:PortPageArgs<I>):Promise<PortPageResult<I>> {
  if(this.signal.aborted||this.closing)throw this.stopped();
  const timeout=Math.min(6000,end-Date.now());
  const expired=(site:string)=>{flightTrace('sign-in','flow-timeout','point',{source:this.source,cause:site});return new AccountTabError('flow-timeout');};
  if(timeout<=0)throw expired('run-before-no-budget');
  const result=await this.runPage(page,args,timeout);
  if(this.signal.aborted)throw requestCancelled();
  if(Date.now()>=end)throw expired('run-before-past-end');
  return result;
 }
 private async runPage<I extends PageOperationId>(page:I,args:PortPageArgs<I>,timeout:number):Promise<PortPageResult<I>> {
  if(this.signal.aborted||this.closing)throw this.stopped();
  if(!this.documentId)throw new AccountTabError('injection-failed',undefined,undefined,{point:'run',kind:'missing-document',native:'none'});
  const values=[...args] as unknown[];
  while(values.length&&values[values.length-1]===undefined)values.pop();
  const result=await this.bounded(this.port.run(this.documentId,page,values as PortPageArgs<I>,timeout),timeout,'injection-failed',true,'run');
  if(result===undefined){if(!this.human)await this.close();throw new AccountTabError('injection-failed',undefined,undefined,{point:'run',kind:'missing-result',native:'none'});}
  return result;
 }
 // Compares this operation's identity handle with saved proofs, in the browser.
 async classify(identity:Id,primary:PortParams['identity.classify']['primary'],secondary?:PortParams['identity.classify']['primary']):Promise<PortResults['identity.classify']['outcome']>{
  if(this.signal.aborted||this.closing)throw this.stopped();
  return (await this.step('identity.classify',{identity,primary,...(secondary?{secondary}:{})})).outcome;
 }
 // A new proof of that account, or null when the browser's own record of this
 // operation does not permit one.
 async bind(identity:Id):Promise<PortResults['identity.bind']['proof']|null>{
  if(this.signal.aborted||this.closing)throw this.stopped();
  const refused=(error:unknown)=>{if(error instanceof FlightTransportError&&(error.code as string)==='identity-refused')return null;throw error;};
  const result=await this.bounded(this.port.request('identity.bind',{identity},stepTimeoutMs).catch(refused),stepTimeoutMs,'injection-failed',false);
  return result?.proof??null;
 }
 close():Promise<void>{
  this.human=false;this.humanInstallAgain=false;
  this.signal.removeEventListener('abort',this.abort);this.documentId=undefined;
  return this.closing??=(async()=>{
   const started=performance.now(),source=this.source;
   flightTrace('cleanup','tab-close','start',{source});
   try{await this.port.request('tab.close',{tab:this.id},stepTimeoutMs);flightTrace('cleanup','tab-close','end',{source,outcome:'completed',dur:elapsed(started)});}catch(error){
    // An already closed tab is not a cleanup failure; any other doubt is.
    if(error instanceof FlightTransportError&&error.code==='tab-gone'){flightTrace('cleanup','tab-close','end',{source,outcome:'completed',cause:'tab-gone',dur:elapsed(started)});return;}
    flightTrace('cleanup','tab-close','end',{source,outcome:'failed',error:'close-unconfirmed',cause:errorSlug(error),dur:elapsed(started)});
    throw new AccountTabError('browser-required');
   }
  })();
 }
}
