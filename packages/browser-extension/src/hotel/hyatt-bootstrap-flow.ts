import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HyattResponseObservation} from './tabs.js';
import {hyattRecoveryPage,type HyattRecoveryPageState} from './hyatt-recovery-page.js';
import {clearHyattRecoveryCredential,hyattTraditionalLoginUrl,type HyattRecoveryPhase,type HyattLoginPinReason} from './hyatt-recovery-protocol.js';
import {hyattRecoveryBudget,type HyattRecoveryDependencies,type HyattRecoveryPin,type HyattRecoveryTabs} from './hyatt-recovery-flow.js';
import {hyattOverviewResourcesPage} from './hyatt-overview-resources-page.js';
import {hyattLoginFetchPair} from './hyatt-login-fetch-page.js';
import {validHyattBootstrapRequest,validHyattFormProbeRequest,validHyattLoginFormShape,validHyattAccountStructure,validHyattAccountOverview,validHyattOverviewResources,validHyattLoginFetchPair,hyattStructureSampleLimit,hyattFormProbeStage,hyattAccountOverviewUrl,hyattOverviewRouteReason,type HyattAccountStructure,type HyattAccountOverview,type HyattOverviewResources,type HyattLoginFetchPair,type HyattBootstrapRequest,type HyattBootstrapResult,type HyattFormProbeRequest,type HyattFormProbeResult,type HyattLoginFormShape} from './hyatt-bootstrap-protocol.js';
import {hyattAccountStructurePage} from './hyatt-account-structure-page.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
// The structure probes keep the legacy loyalty URL as their `account-page` class.
import {hyattLoyaltyUrl} from './hyatt-account-protocol.js';

// Bootstrap adds one passive post-submission observation; bound recovery's
// dependency contract is unchanged.
// The developer probes add fixed-route openers (overview, legacy loyalty and the
// traditional login route).
export interface HyattBootstrapTabs extends HyattRecoveryTabs {observeResponse(id:number):Promise<HyattResponseObservation>;openAccountOverview():Promise<number>;openLoyalty():Promise<number>;openTraditional():Promise<number>}
export interface HyattBootstrapDependencies extends Omit<HyattRecoveryDependencies,'tabs'> {tabs:(api:HotelBrowserApi,signal:AbortSignal)=>HyattBootstrapTabs}
const defaults:HyattBootstrapDependencies={now:Date.now,pause:hotelPause,tabs:(api,signal)=>{const tabs=new HotelTabs(api,signal,'hyatt');return {initialize:()=>tabs.initialize(),openAccount:()=>tabs.openHyattAccount(),openAccountOverview:()=>tabs.openHyattAccountOverview(),openLoyalty:()=>tabs.openHyattLoyalty(),openTraditional:()=>tabs.openHyattTraditional(),inspect:(id,proof)=>tabs.inspectHyatt(id,proof),navigateTraditional:(id,url)=>tabs.navigateHyattTraditional(id,url),pinTraditional:(id,pin,onReason)=>tabs.hyattRecoveryPin(id,pin,onReason),observeResponse:id=>tabs.hyattResponseObservation(id),show:id=>tabs.show(id),close:timeout=>tabs.close(timeout)};}};

// Fixed, value-free stages for a form phase that ends without a recognized form.
export const hyattLoginFormStages=['login-form-unpinned','login-form-unrecognized'] as const;

interface Steps {
 api:HotelBrowserApi;tabs:HyattBootstrapTabs;now:()=>number;pause:(ms:number,signal:AbortSignal)=>Promise<void>;signal:AbortSignal;
 check:()=>void;bounded:<T>(operation:Promise<T>,ms:number)=>Promise<T>;at:(phase:HyattRecoveryPhase,stage?:string)=>void;workEnd:number;
}
// Owned-tab scaffolding shared by bootstrap and the form probe: one deadline,
// one abort controller and one bounded cleanup.
function scaffold(automaticTimeoutMs:number,api:HotelBrowserApi,signal:AbortSignal,dependencies:HyattBootstrapDependencies){
 const {now,pause}=dependencies,controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const workEnd=now()+automaticTimeoutMs-hyattRecoveryBudget.cleanup;
 const state={timedOut:false,phase:'initialization' as HyattRecoveryPhase,stage:undefined as string|undefined};
 const timer=setTimeout(()=>{state.timedOut=true;controller.abort();},Math.max(1,workEnd-now())),tabs=dependencies.tabs(api,controller.signal);
 const check=()=>{if(controller.signal.aborted||signal.aborted)throw new HotelFlowError(state.timedOut?'timeout':'cancelled');if(now()>=workEnd)throw new HotelFlowError('timeout');};
 const bounded=<T>(operation:Promise<T>,ms:number)=>hotelBounded(operation,Math.max(1,Math.min(ms,workEnd-now())),controller.signal);
 const steps:Steps={api,tabs,now,pause,signal:controller.signal,check,bounded,workEnd,at:(phase,stage)=>{state.phase=phase;state.stage=stage;}};
 const failure=(error:unknown)=>signal.aborted?'cancelled' as const:state.timedOut||now()>=workEnd?'timeout' as const:error instanceof HotelFlowError&&['site-changed','network-error','browser-required','permission-required','cancelled','timeout'].includes(error.reason)?error.reason as 'site-changed':'unknown-page' as const;
 const finish=async()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);controller.abort();return tabs.close(hyattRecoveryBudget.cleanup).catch(()=>false);};
 return {steps,state,failure,finish};
}

// Inspect-only read of the pinned traditional login document. No credential
// argument exists on this path.
async function inspectLoginForm(steps:Steps,tab:number,pin:HyattRecoveryPin):Promise<HyattRecoveryPageState>{
 steps.check();const current=await steps.bounded(steps.tabs.pinTraditional(tab,pin),3000);if(!current||current.documentId!==pin.documentId||current.href!==pin.href)throw new HotelFlowError('site-changed');
 const rows=await steps.bounded(steps.api.scripting.executeScript({target:{tabId:tab,documentIds:[pin.documentId]},injectImmediately:true,world:'MAIN',func:hyattRecoveryPage,args:['inspect']}),hyattRecoveryBudget.submission),row=rows.length===1?rows[0]:undefined;
 return row?.documentId===pin.documentId&&['ready','challenge','credential-rejected','access-denied','unknown-page'].includes(String(row.result))?row.result as HyattRecoveryPageState:'unknown-page';
}

// Shared credential-free path: a new owned account tab, a positive signed-out
// read, the fixed traditional route, then a pinned form inspection. It never
// fills. A form phase that ends unrecognized records whether a document was ever
// pinned, using fixed stage constants only.
async function reachLoginForm(steps:Steps):Promise<{kind:'result';result:HyattBootstrapResult}|{kind:'form';tab:number;pin:HyattRecoveryPin|null;shape:HyattRecoveryPageState}>{
 const {tabs,now,pause,check,bounded,signal,workEnd}=steps;
 // Local inspection only: this salt and any provisional digest are discarded.
 const inspection={salt:Array.from(crypto.getRandomValues(new Uint8Array(32)),value=>value.toString(16).padStart(2,'0')).join(''),identityDigest:'0'.repeat(64)};
 check();await bounded(tabs.initialize(),8000);check();const tab=await bounded(tabs.openAccount(),8000);steps.at('initial-account');
 const initialEnd=Math.min(workEnd,now()+hyattRecoveryBudget.initial);let signedOut=false;
 while(now()<initialEnd){check();const value=await bounded(tabs.inspect(tab,inspection),hyattRecoveryBudget.proof);steps.at('initial-account',value.state==='authenticated'?undefined:value.stage);
  if(value.state==='authenticated')return {kind:'result',result:{status:'session-present'}};
  if(value.state==='signed-out'){signedOut=true;break;}
  if(value.state!=='pending')return {kind:'result',result:{status:value.state}};await pause(200,signal);
 }
 if(!signedOut)return {kind:'result',result:{status:'unknown-page'}};
 steps.at('login-document');check();await bounded(tabs.navigateTraditional(tab,hyattTraditionalLoginUrl),6000);
 const formEnd=Math.min(workEnd,now()+hyattRecoveryBudget.form);let pin:HyattRecoveryPin|null=null,pinned=false,shape:HyattRecoveryPageState='unknown-page';
 // Diagnostics only: the latest fixed reason a pin attempt did not pin. It is
 // recorded at once (so a thrown pin attempt carries it) and cleared by a
 // successful pin, so a stale reason never describes a later outcome.
 let lastReason:HyattLoginPinReason|undefined;
 const onReason=(reason:HyattLoginPinReason)=>{lastReason=reason;steps.at('login-document',`login-pin-${reason}`);};
 while(now()<formEnd){check();pin=await bounded(tabs.pinTraditional(tab,undefined,onReason),3000);if(pin){pinned=true;lastReason=undefined;steps.at('login-document');shape=await inspectLoginForm(steps,tab,pin);if(shape!=='unknown-page')break;}await pause(200,signal);}
 steps.at('form',shape==='unknown-page'?(pinned?'login-form-unrecognized':lastReason?`login-pin-${lastReason}`:'login-form-unpinned'):undefined);
 return {kind:'form',tab,pin,shape};
}

// The worker explicitly selected bootstrap, has already observed signed-out in
// a separate attach command, and armed unbound replay suppression. This flow
// never shows a tab, returns identity, or retries a credential submission.
export async function performHyattBootstrap(request:HyattBootstrapRequest,api:HotelBrowserApi,signal:AbortSignal,dependencies:HyattBootstrapDependencies=defaults):Promise<{result:HyattBootstrapResult;cleanupComplete:boolean}> {
 if(!validHyattBootstrapRequest(request)){clearHyattRecoveryCredential(request);return {result:{status:'site-changed'},cleanupComplete:true};}
 const {steps,state,failure,finish}=scaffold(request.automaticTimeoutMs,api,signal,dependencies),{tabs,now,pause,check,bounded,workEnd}=steps;
 let dispatchStarted=false,result:HyattBootstrapResult={status:'unknown-page'};
 // The only credential path. It is reachable only after `reachLoginForm`
 // returned a ready, pinned form.
 async function fillSubmit(tab:number,pin:HyattRecoveryPin):Promise<HyattRecoveryPageState>{
  check();const current=await bounded(tabs.pinTraditional(tab,pin),3000);if(!current||current.documentId!==pin.documentId||current.href!==pin.href)throw new HotelFlowError('site-changed');
  let pending:ReturnType<HotelBrowserApi['scripting']['executeScript']>;
  try{dispatchStarted=true;pending=api.scripting.executeScript({target:{tabId:tab,documentIds:[pin.documentId]},injectImmediately:true,world:'MAIN',func:hyattRecoveryPage,args:['fill-submit',request.credential]});}
  finally{clearHyattRecoveryCredential(request);}
  const rows=await bounded(pending,hyattRecoveryBudget.submission),row=rows.length===1?rows[0]:undefined;
  return row?.documentId===pin.documentId&&['ready','submitted','submit-unavailable','challenge','credential-rejected','access-denied','unknown-page'].includes(String(row.result))?row.result as HyattRecoveryPageState:'unknown-page';
 }
 try{
  if(request.automaticTimeoutMs<=hyattRecoveryBudget.cleanup+1000)result={status:'budget-insufficient'};
  else{
   const reached=await reachLoginForm(steps);
   if(reached.kind==='result')result=reached.result;
   else{
    const {tab,pin,shape}=reached;
    if(shape==='challenge'||shape==='credential-rejected'||shape==='access-denied')result={status:shape};
    else if(shape==='ready'&&pin){
     steps.at('submission');const value=await fillSubmit(tab,pin);
     if(value==='challenge'||value==='credential-rejected'||value==='access-denied')result={status:value};
     // Filled, but the site's submit never became enabled: no click happened.
     else if(value==='submit-unavailable'){steps.at('submission','submit-still-disabled');result={status:'unknown-page'};}
     else if(value==='submitted'){
      steps.at('response');const responseEnd=Math.min(workEnd,now()+hyattRecoveryBudget.response);
      // Observe terminal page failures, never repeat the form action. Pending
      // navigation keeps the tab open. Only the same committed Hyatt document on
      // two polls ends the wait as `submitted`; that is lifecycle evidence for
      // safe cleanup, not login proof, and a separate attach is still required.
      // No stable departure within the budget leaves the effect unknown.
      result={status:'password-effect-unknown'};let departure:string|undefined;
      while(now()<responseEnd){check();const observed=await bounded(tabs.observeResponse(tab),7000);
       if(observed.state==='departed'){const key=observed.documentId+'\n'+observed.href;if(departure===key){result={status:'submitted'};break;}departure=key;}
       else{
        departure=undefined;
        if(observed.state==='traditional'){
         let current:HyattRecoveryPageState='unknown-page';
         // The document may begin navigating between observation and read.
         try{current=await inspectLoginForm(steps,tab,observed.pin);}catch(error){if(!(error instanceof HotelFlowError&&error.reason==='site-changed'))throw error;}
         if(current==='challenge'||current==='credential-rejected'||current==='access-denied'){result={status:current};break;}
        }
       }
       await pause(250,steps.signal);
      }
     }else result={status:'password-effect-unknown'};
    }
   }
  }
 }catch(error){result={status:dispatchStarted?'password-effect-unknown':failure(error)};}
 finally{clearHyattRecoveryCredential(request);}
 const cleanupComplete=await finish();
 if(result.status!=='submitted'&&result.status!=='session-present')result={...result,phase:state.phase,...(state.stage?{stage:state.stage}:{})};
 return {result:cleanupComplete?result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete};
}

// Credential-free investigation of the bootstrap form. It shares the exact
// pre-form path, then reads only value-free shape evidence. No credential exists
// in its request, and no fill or submit is reachable from it.
export async function performHyattFormProbe(request:HyattFormProbeRequest,api:HotelBrowserApi,signal:AbortSignal,dependencies:HyattBootstrapDependencies=defaults):Promise<{result:HyattFormProbeResult;cleanupComplete:boolean}> {
 if(!validHyattFormProbeRequest(request))return {result:{status:'site-changed'},cleanupComplete:true};
 const {steps,state,failure,finish}=scaffold(request.automaticTimeoutMs,api,signal,dependencies);
 let result:HyattFormProbeResult={status:'unknown-page'};
 try{
  if(request.automaticTimeoutMs<=hyattRecoveryBudget.cleanup+1000)result={status:'budget-insufficient'};
  else if(request.target==='account-structure')result={status:'account-structure',structure:(await readAccountStructure(steps,false)).structure};
  else if(request.target==='account-overview-structure'){const read=await readAccountStructure(steps,true);result={status:'account-overview-structure',structure:read.structure,overviews:read.overviews,resources:read.resources!};}
  else if(request.target==='login-route'){const read=await readLoginRoute(steps);result=read?{status:'login-route',shape:read.shape,resources:read.resources,fetches:read.fetches}:{status:'unknown-page'};}
  else{
   const reached=await reachLoginForm(steps);
   if(reached.kind==='result')result=reached.result.status==='submitted'?{status:'unknown-page'}:reached.result as HyattFormProbeResult;
   else if(reached.shape==='challenge'||reached.shape==='credential-rejected'||reached.shape==='access-denied')result={status:reached.shape};
   else if(reached.pin){
    const shape=await readFormShape(steps,reached.tab,reached.pin);
    result=shape?{status:reached.shape==='ready'?'form-ready':'form-unrecognized',shape}:{status:'unknown-page'};
   }
  }
 }catch(error){result={status:failure(error)};}
 const cleanupComplete=await finish();
 // Only failure results carry location; the stage is kept only if it is in the
 // explicit probe enum and is otherwise dropped, never echoed.
 const located=(value:HyattFormProbeResult):HyattFormProbeResult=>{
  if('shape' in value||'structure' in value||value.status==='session-present')return value;
  const stage=hyattFormProbeStage(state.stage);
  return {status:value.status,phase:state.phase,...(stage?{stage}:{})};
 };
 return {result:cleanupComplete?located(result):{status:'cleanup-failed',phase:'cleanup'},cleanupComplete};
}
// Account-structure target: the owned loyalty tab, a stable document pin, then
// two pinned structure reads 2s apart. It never runs the account reader or any
// account proof, opens no menu, never navigates to login and has no credential.
// It takes up to six finite readiness samples; see below.
// The overview target (v9) is identical except that the owned tab is opened
// directly at the fixed overview URL and each read adds finite overview evidence.
// A tab committed anywhere else ends with a fixed `overview-route-*` reason; that
// is never signed-out, login or account acceptance.
async function readAccountStructure(steps:Steps,overview:boolean):Promise<{structure:HyattAccountStructure;overviews:HyattAccountOverview[];resources?:HyattOverviewResources}>{
 const {api,tabs,now,pause,check,bounded,signal,workEnd}=steps,url=overview?hyattAccountOverviewUrl:hyattLoyaltyUrl;
 check();await bounded(tabs.initialize(),8000);check();const tab=await bounded(overview?tabs.openAccountOverview():tabs.openLoyalty(),8000);steps.at('initial-account');
 // Overview only: the last rejected committed URL is held locally (never
 // returned) so that a redirect is reported only once it has settled.
 let redirect:string|undefined,routeStage:string|undefined;
 // A pin is the committed account document, read only through fixed checks.
 const pin=async(expected?:string):Promise<string|null>=>{
  check();const before=await bounded(api.tabs.get(tab),2000);
  if(before.pendingUrl||!before.url||before.url==='about:blank'){if(expected){steps.at('initial-account','document-changing');throw new HotelFlowError('site-changed');}return null;}
  if(before.url!==url){
   if(!overview){steps.at('initial-account','route-changed');throw new HotelFlowError('site-changed');}
   routeStage=`overview-route-${hyattOverviewRouteReason(before.url)}`;
   if(expected||before.status==='complete'&&before.url===redirect){steps.at('initial-account',routeStage);throw new HotelFlowError('site-changed');}
   redirect=before.status==='complete'?before.url:undefined;return null;
  }
  redirect=undefined;routeStage=undefined;
  const rows=await bounded(api.scripting.executeScript({target:{tabId:tab,...(expected?{documentIds:[expected]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[url]}),2500),row=rows.length===1?rows[0]:undefined;
  const after=await bounded(api.tabs.get(tab),2000);
  if(typeof row?.documentId!=='string'||!row.documentId||row.result!=='ready'||after.pendingUrl||after.url!==before.url||expected&&row.documentId!==expected){if(expected){steps.at('initial-account','document-changing');throw new HotelFlowError('site-changed');}return null;}
  return row.documentId;
 };
 const settleEnd=Math.min(workEnd,now()+hyattRecoveryBudget.initial);let previous:string|null=null,documentId:string|null=null;
 while(now()<settleEnd){const current=await pin();if(current&&current===previous){documentId=current;break;}previous=current;await pause(250,signal);}
 if(!documentId){steps.at('initial-account',routeStage??'document-changing');throw new HotelFlowError('timeout');}
 const read=async(id:string)=>{
  await pin(id);const rows=await bounded(api.scripting.executeScript({target:{tabId:tab,documentIds:[id]},injectImmediately:true,world:'ISOLATED',func:hyattAccountStructurePage,args:overview?[url,hyattLoyaltyUrl,hyattTraditionalLoginUrl,url]:[hyattLoyaltyUrl,hyattLoyaltyUrl,hyattTraditionalLoginUrl]}),2500),row=rows.length===1?rows[0]:undefined;
  // The overview read carries one extra `overview` key, validated separately.
  let structure:unknown=row?.result,evidence:unknown;
  if(overview&&structure&&typeof structure==='object'&&!Array.isArray(structure)){const {overview:found,...rest}=structure as Record<string,unknown>;structure=rest;evidence=found;}
  if(row?.documentId!==id||!validHyattAccountStructure(structure,overview)||overview&&!validHyattAccountOverview(evidence)){steps.at('initial-account','document-changing');throw new HotelFlowError('site-changed');}
  await pin(id);return {structure:structure as HyattAccountStructure,overview:evidence as HyattAccountOverview};
 };
 // Readiness timeline: up to six pinned reads about 2s apart, all inside this
 // probe's existing deadline (a further read is skipped when it no longer fits).
 // Every read re-pins the same document. `stable` means the account-control
 // structure was identical in every read; it is never an authentication state.
 // Overview evidence is reported per read and is not part of `stable`.
 // The overview target reserves time for its one final resource read.
 const reads:{structure:HyattAccountStructure;overview:HyattAccountOverview}[]=[];
 for(let index=0;index<hyattStructureSampleLimit;index++){
  if(index>0&&workEnd-now()<2000+6000+(overview?9000:0))break;
  await pause(2000,signal);check();reads.push(await read(documentId));
 }
 // v10 overview only: one pinned component/resource summary of the same document.
 let resources:HyattOverviewResources|undefined;
 if(overview){
  await pin(documentId);const rows=await bounded(api.scripting.executeScript({target:{tabId:tab,documentIds:[documentId]},injectImmediately:true,world:'ISOLATED',func:hyattOverviewResourcesPage,args:[url]}),2500),row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==documentId||!validHyattOverviewResources(row.result)){steps.at('initial-account','document-changing');throw new HotelFlowError('site-changed');}
  await pin(documentId);resources=row.result as HyattOverviewResources;
 }
 const last=reads[reads.length-1]!.structure,shape=(value:HyattAccountStructure)=>JSON.stringify({...value,stable:false,samples:[]});
 return {structure:{...last,stable:reads.every(value=>shape(value.structure)===shape(last)),samples:reads.map(value=>value.structure.samples[0]!)},overviews:overview?reads.map(value=>value.overview):[],resources};
}
// v17 developer `login-route` target: one owned tab opened directly at the fixed
// traditional-login URL. There is no account read, signed-out preflight, route
// input, credential, click or fill. Pinned value-free shape reads repeat until the
// form is ready, a notice appears or the form budget ends; then one existing
// resource summary of that same document is read between two pins. A ready form
// proves route availability only, never signed-out state or login authorization.
// undefined means no valid shape was read (its fixed reason is the form stage).
async function readLoginRoute(steps:Steps):Promise<{shape:HyattLoginFormShape;resources:HyattOverviewResources;fetches:HyattLoginFetchPair}|undefined>{
 const {api,tabs,now,pause,check,bounded,signal,workEnd}=steps;
 check();await bounded(tabs.initialize(),8000);check();const tab=await bounded(tabs.openTraditional(),8000);steps.at('login-document');
 const formEnd=Math.min(workEnd,now()+hyattRecoveryBudget.form);
 let lastReason:HyattLoginPinReason|undefined,pinned=false,read:{pin:HyattRecoveryPin;shape:HyattLoginFormShape}|undefined;
 const onReason=(reason:HyattLoginPinReason)=>{lastReason=reason;steps.at('login-document',`login-pin-${reason}`);};
 while(now()<formEnd){
  check();const pin=await bounded(tabs.pinTraditional(tab,undefined,onReason),3000);
  if(pin){
   pinned=true;lastReason=undefined;steps.at('login-document');
   const shape=await readFormShape(steps,tab,pin);
   if(shape){read={pin,shape};if(shape.ready||shape.notice!=='none')break;}
  }
  await pause(pin?500:200,signal);
 }
 if(!read){steps.at('form',lastReason?`login-pin-${lastReason}`:pinned?'login-form-unrecognized':'login-form-unpinned');return;}
 steps.at('form');const {pin,shape}=read;
 // The resource summary must describe the same document as the returned shape.
 const same=async()=>{check();const current=await bounded(tabs.pinTraditional(tab,pin),3000);if(!current||current.documentId!==pin.documentId||current.href!==pin.href){steps.at('form','document-changing');throw new HotelFlowError('site-changed');}};
 await same();
 const rows=await bounded(api.scripting.executeScript({target:{tabId:tab,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hyattOverviewResourcesPage,args:[hyattTraditionalLoginUrl]}),2500),row=rows.length===1?rows[0]:undefined;
 if(row?.documentId!==pin.documentId||!validHyattOverviewResources(row.result)){steps.at('form','document-changing');throw new HotelFlowError('site-changed');}
 await same();
 // v18: one paired cookie-free/credentialed fetch summary of the same fixed URL
 // from the same document. Its difference is only an association, never a reason
 // to clear cookies or change account proof.
 const pairs=await bounded(api.scripting.executeScript({target:{tabId:tab,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hyattLoginFetchPair,args:[hyattTraditionalLoginUrl]}),12000),pair=pairs.length===1?pairs[0]:undefined;
 if(pair?.documentId!==pin.documentId||!validHyattLoginFetchPair(pair.result)){steps.at('form','document-changing');throw new HotelFlowError('site-changed');}
 await same();
 return {shape,resources:row.result as HyattOverviewResources,fetches:pair.result as HyattLoginFetchPair};
}
async function readFormShape(steps:Steps,tab:number,pin:HyattRecoveryPin):Promise<HyattLoginFormShape|undefined>{
 steps.check();const current=await steps.bounded(steps.tabs.pinTraditional(tab,pin),3000);if(!current||current.documentId!==pin.documentId)return;
 const rows=await steps.bounded(steps.api.scripting.executeScript({target:{tabId:tab,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hyattRecoveryPage,args:['shape']}),2500),row=rows.length===1?rows[0]:undefined;
 return row?.documentId===pin.documentId&&validHyattLoginFormShape(row.result)?row.result:undefined;
}
